import { encryptSecret, decryptSecret, maskSecret } from './secret.js'
import { currentTenantId, withTenant } from './tenant.js'

/** 支持的机器人协议 */
export const IM_PROVIDERS = [
  { value: 'wecom', label: '企业微信机器人' },
  { value: 'feishu', label: '飞书机器人' },
  { value: 'dingtalk', label: '钉钉机器人' },
  { value: 'custom', label: '自定义 Webhook（JSON）' }
]

/** 可推送到 IM 的业务事件；comment 默认关闭，避免群消息过吵 */
export const IM_EVENTS = [
  { key: 'remind', label: '任务催办 / 临期' },
  { key: 'approval', label: '工时审批待办' },
  { key: 'review', label: '任务验收待办' },
  { key: 'overdue', label: '逾期提醒 / 汇总' },
  { key: 'daily', label: '每日未上报汇总' },
  { key: 'weekly', label: '每周项目周报' },
  { key: 'issue', label: '缺陷登记' },
  { key: 'comment', label: '评论与 @ 提及' }
]

export const IM_EVENT_LABELS = Object.fromEntries(IM_EVENTS.map(e => [e.key, e.label]))
export const IM_DEFAULT_EVENTS = IM_EVENTS.filter(e => e.key !== 'comment').map(e => e.key)

const PROVIDER_VALUES = IM_PROVIDERS.map(p => p.value)
const EVENT_KEYS = IM_EVENTS.map(e => e.key)
const TIMEOUT_MS = 5000

function put(db, key, value, userId) {
  db.prepare(`
    INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, datetime('now','localtime'))
    ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at
  `).run(key, String(value), userId ?? null)
}

function validUrl(raw) {
  const url = String(raw || '').trim().replace(/\/+$/, '')
  if (!/^https?:\/\/[^\s]+$/i.test(url)) throw new Error('Webhook 地址需为 http(s) URL')
  if (process.env.NODE_ENV === 'production' && !url.startsWith('https://')) throw new Error('生产环境请使用 HTTPS 地址')
  return url
}

/** 读取配置：Webhook 只返回掩码，绝不返回明文 */
export function getImSettings(db) {
  const map = Object.fromEntries(db.prepare('SELECT key, value FROM app_settings').all().map(r => [r.key, r.value]))
  const webhook = decryptSecret(map.im_webhook_enc || '')
  let events = IM_DEFAULT_EVENTS
  try {
    const parsed = JSON.parse(map.im_events || '')
    if (Array.isArray(parsed)) events = parsed.filter(k => EVENT_KEYS.includes(k))
  } catch { /* 使用默认事件 */ }
  const last = db.prepare("SELECT created_at, error FROM im_push_logs WHERE status = 'failed' ORDER BY id DESC LIMIT 1").get()
  const today = db.prepare("SELECT COUNT(*) c FROM im_push_logs WHERE date(created_at) = date('now','localtime')").get().c
  return {
    enabled: map.im_enabled === '1',
    provider: PROVIDER_VALUES.includes(map.im_provider) ? map.im_provider : 'wecom',
    has_webhook: !!webhook,
    webhook_mask: webhook ? maskSecret(webhook) : '',
    events,
    at_all: map.im_at_all === '1',
    base_url: map.im_base_url || '',
    providers: IM_PROVIDERS,
    all_events: IM_EVENTS,
    last_error: last || null,
    pushes_today: today
  }
}

/** 保存配置；webhook 为空表示不修改，clear_webhook=true 表示清除 */
export function saveImSettings(db, patch = {}, userId) {
  if (patch.provider !== undefined) {
    if (!PROVIDER_VALUES.includes(patch.provider)) throw new Error('不支持的机器人类型')
    put(db, 'im_provider', patch.provider, userId)
  }
  if (patch.events !== undefined) {
    if (!Array.isArray(patch.events)) throw new Error('推送事件必须是数组')
    put(db, 'im_events', JSON.stringify(patch.events.filter(k => EVENT_KEYS.includes(k))), userId)
  }
  if (patch.base_url !== undefined) {
    const url = String(patch.base_url || '').trim().replace(/\/+$/, '')
    if (url) put(db, 'im_base_url', validUrl(url), userId)
    else put(db, 'im_base_url', '', userId)
  }
  if (patch.enabled !== undefined) put(db, 'im_enabled', patch.enabled ? '1' : '0', userId)
  if (patch.at_all !== undefined) put(db, 'im_at_all', patch.at_all ? '1' : '0', userId)
  if (patch.clear_webhook) put(db, 'im_webhook_enc', '', userId)
  else if (patch.webhook !== undefined && String(patch.webhook).trim()) {
    put(db, 'im_webhook_enc', encryptSecret(validUrl(patch.webhook)), userId)
  }
  return getImSettings(db)
}

function buildBody(provider, event, title, text, atAll, projectId, taskId) {
  const prefix = atAll && provider === 'feishu' ? '【全体成员请注意】' : ''
  switch (provider) {
    case 'wecom':
      // 企业微信 markdown 不支持 mentioned_list，需 @all 时改用 text 消息
      return atAll
        ? { msgtype: 'text', text: { content: `${prefix}${title}\n${text}`, mentioned_list: ['@all'] } }
        : { msgtype: 'markdown', markdown: { content: `**${title}**\n${text}` } }
    case 'dingtalk':
      return { msgtype: 'markdown', markdown: { title, text: `${prefix}${title}\n\n${text}` }, ...(atAll ? { isAtAll: true } : {}) }
    case 'feishu':
      return { msg_type: 'text', content: { text: `${prefix}${title}\n${text}` } }
    default:
      return { title, text, event, project_id: projectId || null, task_id: taskId || null, sent_at: new Date().toISOString() }
  }
}

function checkResponse(provider, data) {
  if (provider === 'custom') return { ok: true, error: '' }
  if (provider === 'feishu') {
    const ok = data?.code === 0 || data?.StatusCode === 0
    return { ok, error: ok ? '' : String(data?.msg || data?.StatusMessage || '飞书返回失败') }
  }
  const ok = data?.errcode === 0
  return { ok, error: ok ? '' : String(data?.errmsg || '机器人返回失败') }
}

function logPush(db, { event, title, message, provider, status, error, projectId, taskId }) {
  try {
    db.prepare(`
      INSERT INTO im_push_logs (event, title, message, provider, status, error, project_id, task_id)
      VALUES (?,?,?,?,?,?,?,?)
    `).run(
      String(event || '').slice(0, 40), String(title || '').slice(0, 200), String(message || '').slice(0, 2000),
      String(provider || ''), status, String(error || '').slice(0, 500), projectId || null, taskId || null
    )
  } catch (e) {
    console.error('[im] 推送日志写入失败:', e.message)
  }
}

/** 实际发送一次 webhook；任何异常都吞掉并记录失败，绝不影响业务写操作 */
async function deliver(db, { webhook, provider, atAll, event, title, text, projectId, taskId }) {
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    let res, raw
    try {
      res = await fetch(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildBody(provider, event, title, text, atAll, projectId, taskId)),
        signal: controller.signal
      })
      raw = await res.text()
    } finally {
      clearTimeout(timer)
    }
    let data = null
    try { data = JSON.parse(raw) } catch { data = null }
    const checked = checkResponse(provider, res.ok ? data : null)
    const ok = res.ok && checked.ok
    const error = ok ? '' : (checked.error || `HTTP ${res.status} ${raw.slice(0, 200)}`)
    logPush(db, { event, title, message: text, provider, status: ok ? 'success' : 'failed', error, projectId, taskId })
    return { ok, error }
  } catch (e) {
    const error = e.name === 'AbortError' ? `请求超时（${TIMEOUT_MS}ms）` : e.message
    logPush(db, { event, title, message: text, provider, status: 'failed', error, projectId, taskId })
    return { ok: false, error }
  }
}

function deepLink(db, projectId, taskId) {
  const saved = db.prepare("SELECT value FROM app_settings WHERE key = 'im_base_url'").get()?.value || ''
  const base = String(process.env.APP_BASE_URL || saved).trim().replace(/\/+$/, '')
  if (!base || !projectId) return ''
  let prefix = base
  if (!/\/e\/[a-z0-9_-]+/i.test(prefix)) {
    let code = 'default'
    try {
      code = db.raw?.prepare('SELECT code FROM tenants WHERE id = ?').get(currentTenantId())?.code || 'default'
    } catch { /* 测试库可能没有 tenants 表 */ }
    prefix += `/e/${code}`
  }
  return `${prefix}/project/${projectId}${taskId ? `?tab=tasks&task=${taskId}` : ''}`
}

/**
 * 推送业务事件（非阻塞）。配置未开启或事件未勾选时静默跳过，不写日志。
 * 必须在当前企业的租户上下文中调用（请求中间件或 withTenant 内）。
 */
export function pushImEvent(db, event, { title, text, project_id = null, task_id = null } = {}) {
  if (!EVENT_KEYS.includes(event)) return { skipped: true, reason: 'unknown_event' }
  const tenantId = currentTenantId()
  // 在当前上下文同步读完配置并固定发送参数，避免异步回调脱离租户作用域
  let cfg
  try {
    cfg = getImSettings(db)
  } catch {
    return { skipped: true, reason: 'settings_error' }
  }
  if (!cfg.enabled || !cfg.has_webhook || !cfg.events.includes(event)) {
    return { skipped: true, reason: !cfg.enabled ? 'disabled' : !cfg.has_webhook ? 'no_webhook' : 'event_disabled' }
  }
  let message = String(text || '')
  const link = deepLink(db, project_id, task_id)
  if (link) message += `\n查看详情：${link}`
  const finalTitle = title || IM_EVENT_LABELS[event] || 'Vela 提醒'
  const webhook = decryptSecret(db.prepare("SELECT value FROM app_settings WHERE key = 'im_webhook_enc'").get()?.value || '')
  const params = { webhook, provider: cfg.provider, atAll: cfg.at_all, event, title: finalTitle, text: message, projectId: project_id, taskId: task_id }
  void withTenant(tenantId, () => deliver(db, params).catch(() => {}))
  return { queued: true }
}

/** 管理端「测试推送」：不受启用开关与事件配置限制 */
export async function sendImTest(db, patch = {}) {
  const saved = getImSettings(db)
  const provider = PROVIDER_VALUES.includes(patch.provider) ? patch.provider : saved.provider
  const atAll = patch.at_all === undefined ? saved.at_all : !!patch.at_all
  let webhook = ''
  if (patch.webhook !== undefined && String(patch.webhook).trim()) {
    webhook = validUrl(patch.webhook)
  } else {
    webhook = decryptSecret(db.prepare("SELECT value FROM app_settings WHERE key = 'im_webhook_enc'").get()?.value || '')
  }
  if (!webhook) throw new Error('请先填写 Webhook 地址')
  const result = await deliver(db, {
    webhook, provider, atAll, event: 'test', title: 'Vela 通知测试',
    text: `这是一条来自 Vela 的测试消息。\n时间：${new Date().toLocaleString('zh-CN')}`,
    projectId: null, taskId: null
  })
  return { ...result, message: result.ok ? '测试消息已发送' : result.error }
}

/** 推送日志（管理端展示） */
export function imPushLogs(db, limit = 20) {
  return db.prepare(`
    SELECT id, event, title, status, error, project_id, task_id, created_at
    FROM im_push_logs ORDER BY id DESC LIMIT ?
  `).all(limit)
}

export function clearImPushLogs(db) {
  return db.prepare('DELETE FROM im_push_logs').run().changes
}
