/**
 * MCP 专用访问令牌
 * - 明文只在创建/轮换时返回一次，库内只存 SHA-256
 * - 查询鉴权时走 raw（尚未确定租户），随后由中间件 withTenant 注入租户上下文
 * - Token 权限是用户既有权限的子集：scope 只做收窄，永远不提权
 */
import { createHash, randomBytes } from 'node:crypto'
import { withTenant } from '../tenant.js'

export const TOKEN_PREFIX = 'vlcp_'

/** 可授予的 scope 及说明（前端直接展示） */
export const MCP_SCOPES = [
  { key: 'read', label: '只读数据', description: '项目/任务/工时/缺陷/周报等查询（不含成本金额）' },
  { key: 'read:cost', label: '成本金额', description: '读取工时成本；仍受项目成本权限限制' },
  { key: 'write:hours', label: '填报工时', description: '为有权限的任务登记今日工时' },
  { key: 'write:tasks', label: '更新任务状态', description: '按项目状态流更新执行状态（完成需走验收）' },
  { key: 'write:issues', label: '缺陷管理', description: '登记缺陷、按状态流更新缺陷状态' },
  { key: 'write:comments', label: '发表评论', description: '在有权限的任务下发表评论' }
]

export const SCOPE_KEYS = MCP_SCOPES.map(s => s.key)

/** 写操作 → 需要的 scope */
export const TOOL_SCOPES = {
  vela_report_hours: 'write:hours',
  vela_update_task_status: 'write:tasks',
  vela_report_issue: 'write:issues',
  vela_update_issue_status: 'write:issues',
  vela_add_comment: 'write:comments'
}

export function normalizeScopes(input) {
  const list = Array.isArray(input) ? input : []
  const set = new Set(list.filter(s => SCOPE_KEYS.includes(s)))
  // 授予写权限时自动补全只读，避免「能写却不能读」的割裂体验
  if ([...set].some(s => s.startsWith('write:'))) set.add('read')
  return [...set]
}

function hashOf(token) {
  return createHash('sha256').update(token).digest('hex')
}

function maskDate(value) {
  return value || null
}

/** 与 SQLite datetime('now','localtime') 保持同一时区口径 */
function localDateTime(date = new Date()) {
  const p = n => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`
}

/** 创建令牌，返回含明文的单次结果 */
export function createMcpToken(db, { userId, name, scopes, expiresInDays, createdBy }) {
  const label = String(name || '').trim().slice(0, 40) || 'MCP 客户端'
  const granted = normalizeScopes(scopes)
  if (!granted.length) throw new Error('请至少选择一个权限范围')
  let expiresAt = null
  if (expiresInDays !== null && expiresInDays !== undefined && expiresInDays !== '') {
    const days = Number(expiresInDays)
    if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error('有效期需为 1–365 天，或留空表示永不过期')
    expiresAt = localDateTime(new Date(Date.now() + days * 86400000))
  }
  const token = TOKEN_PREFIX + randomBytes(32).toString('base64url')
  const prefix = token.slice(0, TOKEN_PREFIX.length + 8)
  const user = db.prepare('SELECT token_version FROM users WHERE id = ?').get(userId)
  db.prepare(`
    INSERT INTO mcp_tokens (user_id, name, token_prefix, token_hash, scopes, token_version, expires_at)
    VALUES (?,?,?,?,?,?,?)
  `).run(userId, label, prefix, hashOf(token), JSON.stringify(granted), Number(user?.token_version || 0), expiresAt)
  return {
    token,
    token_prefix: prefix,
    name: label,
    scopes: granted,
    expires_at: maskDate(expiresAt)
  }
}

/** 轮换令牌：作废旧 hash，生成新明文 */
export function rotateMcpToken(db, tokenId, userId) {
  const row = db.prepare('SELECT * FROM mcp_tokens WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
    .get(tokenId, userId)
  if (!row) throw new Error('令牌不存在或已吊销')
  const token = TOKEN_PREFIX + randomBytes(32).toString('base64url')
  const prefix = token.slice(0, TOKEN_PREFIX.length + 8)
  const user = db.prepare('SELECT token_version FROM users WHERE id = ?').get(userId)
  db.prepare(`
    UPDATE mcp_tokens SET token_hash = ?, token_prefix = ?, token_version = ?, last_used_at = NULL,
      created_at = datetime('now','localtime') WHERE id = ?
  `).run(hashOf(token), prefix, Number(user?.token_version || 0), row.id)
  return { token, token_prefix: prefix }
}

/** 列表：仅展示前缀与掩码，绝不返回 hash */
export function listMcpTokens(db, userId) {
  return db.prepare(`
    SELECT id, name, token_prefix, scopes, expires_at, last_used_at, created_at, revoked_at
    FROM mcp_tokens WHERE user_id = ? ORDER BY id DESC
  `).all(userId).map(row => ({
    ...row,
    scopes: (() => { try { return JSON.parse(row.scopes) } catch { return [] } })(),
    active: !row.revoked_at && (!row.expires_at || row.expires_at > localDateTime())
  }))
}

/** 吊销令牌（只能吊销自己的） */
export function revokeMcpToken(db, tokenId, userId) {
  const info = db.prepare(`
    UPDATE mcp_tokens SET revoked_at = datetime('now','localtime')
    WHERE id = ? AND user_id = ? AND revoked_at IS NULL
  `).run(tokenId, userId)
  if (!info.changes) throw new Error('令牌不存在或已吊销')
}

/**
 * 根据明文解析令牌上下文；返回 null 表示无效。
 * 用 raw 表查询（鉴权前尚无租户上下文），校验租户与用户状态后交由中间件进入租户。
 */
export function resolveMcpToken(db, rawToken) {
  if (!rawToken || typeof rawToken !== 'string' || !rawToken.startsWith(TOKEN_PREFIX)) return null
  const row = db.raw.prepare(`
    SELECT t.*, u.role, u.name, u.username, u.token_version AS current_tv,
           u.must_change_password, ten.status AS tenant_status, ten.name AS tenant_name
    FROM mcp_tokens t
    JOIN users u ON u.id = t.user_id
    JOIN tenants ten ON ten.id = t.tenant_id
    WHERE t.token_hash = ? AND t.revoked_at IS NULL
  `).get(hashOf(rawToken))
  if (!row) return null
  const now = localDateTime()
  if (row.expires_at && row.expires_at <= now) return null
  if (row.tenant_status !== 'active') return null
  if (row.must_change_password) return null
  // 用户改密后 token_version 递增，旧 MCP 令牌同步失效
  if (Number(row.current_tv) !== Number(row.token_version || 0)) return null
  let scopes = []
  try { scopes = JSON.parse(row.scopes) } catch { scopes = [] }
  scopes = scopes.filter(s => SCOPE_KEYS.includes(s))
  if (!scopes.length) return null
  return {
    tokenId: row.id,
    tenantId: row.tenant_id,
    userId: row.user_id,
    name: row.name,
    username: row.username,
    role: row.role,
    scopes,
    lastUsedAt: row.last_used_at
  }
}

/** 更新最近使用时间（每分钟最多写一次，避免高频请求每次写库） */
export function touchMcpToken(db, tokenId, lastUsedAt) {
  const now = Date.now()
  if (lastUsedAt && now - new Date(lastUsedAt.replace(' ', 'T')).getTime() < 60000) return
  db.prepare("UPDATE mcp_tokens SET last_used_at = datetime('now','localtime') WHERE id = ?").run(tokenId)
}

/** 在租户上下文中执行，供 MCP 工具回调使用 */
export function withMcpContext(ctx, fn) {
  return withTenant(ctx.tenantId, fn)
}
