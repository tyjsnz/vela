import { Router } from 'express'
import { auth, adminOnly } from '../auth.js'
import { readAiSettings, saveAiSettings, getAiKey } from '../ai/settings.js'
import { buildProjectSnapshot } from '../ai/context.js'
import { callDeepseek, testDeepseek, mockAnalysis } from '../ai/deepseek.js'
import { logAudit } from '../audit.js'
import { createRateLimiter } from '../rate-limit.js'
import { listEnabledConnections, connectionTools, markUsed } from '../mcp/connections.js'
import { callMcpTool } from '../mcp/client.js'

const router = Router()
router.use(auth())

const analyzeLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 5, lockMs: 60 * 1000 })
const CACHE_HOURS = 12
const MAX_EXTERNAL_CALLS = 8

/** DeepSeek function name 只允许 [A-Za-z0-9_-]，用连接 ID 前缀避免跨服务重名 */
function toolAlias(connId, name) {
  return `mcp_${connId}_${String(name).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40)}`.slice(0, 64)
}

const isMock = () => process.env.AI_MOCK === '1'

function canUseAi(user, project) {
  return !!user && !!project && (user.role === 'admin' || project.owner_id === user.id)
}

function projectOf(db, id) {
  return db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
}

function usageToday(db, userId) {
  const row = db.prepare(`
    SELECT COUNT(*) calls, COALESCE(SUM(total_tokens),0) tokens
    FROM ai_analyses WHERE created_by = ? AND status = 'success' AND date(created_at) = date('now','localtime')
  `).get(userId)
  return { calls: row.calls, tokens: row.tokens }
}

function latestAnalysis(db, projectId) {
  return db.prepare(`
    SELECT a.*, u.name created_by_name FROM ai_analyses a LEFT JOIN users u ON u.id = a.created_by
    WHERE a.project_id = ? AND a.status = 'success' ORDER BY a.id DESC LIMIT 1
  `).get(projectId)
}

function parseResult(row) {
  if (!row) return null
  let result = null
  try { result = JSON.parse(row.result_json) } catch { result = null }
  return {
    id: row.id,
    model: row.model,
    created_at: row.created_at,
    created_by_name: row.created_by_name,
    tokens: row.total_tokens,
    duration_ms: row.duration_ms,
    result
  }
}

/* ================== 管理端配置 ================== */

router.get('/settings', adminOnly, (req, res) => {
  const db = req.app.locals.db
  const settings = readAiSettings(db)
  const usage = db.prepare(`
    SELECT COUNT(*) calls, COALESCE(SUM(total_tokens),0) tokens
    FROM ai_analyses WHERE status = 'success' AND date(created_at) = date('now','localtime')
  `).get()
  const last = db.prepare(`
    SELECT created_at, error FROM ai_analyses WHERE status = 'failed' ORDER BY id DESC LIMIT 1
  `).get()
  res.json({ ...settings, usage_today: { calls: usage.calls, tokens: usage.tokens }, last_error: last || null })
})

router.put('/settings', adminOnly, (req, res) => {
  const db = req.app.locals.db
  try {
    const before = readAiSettings(db)
    const settings = saveAiSettings(db, req.body || {}, req.user.id)
    logAudit(db, req, 'ai.settings_update', {
      target_type: 'settings', target_id: null, detail: '更新 AI 配置',
      before: { enabled: before.enabled, model: before.model, daily_limit: before.daily_limit, anonymize: before.anonymize, include_cost: before.include_cost, has_key: before.has_key },
      after: { enabled: settings.enabled, model: settings.model, daily_limit: settings.daily_limit, anonymize: settings.anonymize, include_cost: settings.include_cost, has_key: settings.has_key }
    })
    res.json({ message: 'AI 配置已保存', ...settings })
  } catch (e) {
    res.status(400).json({ message: e.message })
  }
})

router.post('/settings/test', adminOnly, async (req, res) => {
  const db = req.app.locals.db
  const settings = readAiSettings(db)
  const apiKey = String(req.body?.api_key || '').trim() || getAiKey(db)
  if (!apiKey) return res.status(400).json({ message: '请先填写 DeepSeek API Key' })
  const baseUrl = String(req.body?.base_url || settings.base_url).trim()
  const model = String(req.body?.model || settings.model)
  try {
    const result = isMock()
      ? { ok: true, latency_ms: 120, models: ['mock-deepseek'], mock: true }
      : await testDeepseek({ baseUrl, apiKey, model })
    logAudit(db, req, 'ai.settings_test', { target_type: 'settings', detail: `测试 DeepSeek 连接（${model}）` })
    res.json({ message: isMock() ? 'Mock 模式连接正常' : '连接成功', ...result })
  } catch (e) {
    res.status(400).json({ message: `连接失败：${e.message}` })
  }
})

router.get('/usage', adminOnly, (req, res) => {
  const db = req.app.locals.db
  const totals = db.prepare(`
    SELECT COUNT(*) calls, COALESCE(SUM(total_tokens),0) tokens,
           COALESCE(SUM(prompt_tokens),0) prompt_tokens, COALESCE(SUM(completion_tokens),0) completion_tokens
    FROM ai_analyses WHERE status = 'success'
  `).get()
  const today = db.prepare(`
    SELECT COUNT(*) calls, COALESCE(SUM(total_tokens),0) tokens
    FROM ai_analyses WHERE status = 'success' AND date(created_at) = date('now','localtime')
  `).get()
  const daily = db.prepare(`
    SELECT date(created_at) date, COUNT(*) calls, COALESCE(SUM(total_tokens),0) tokens
    FROM ai_analyses WHERE status = 'success' AND created_at >= datetime('now','localtime','-14 days')
    GROUP BY date(created_at) ORDER BY date
  `).all()
  const byProject = db.prepare(`
    SELECT p.id, p.name, COUNT(*) calls, COALESCE(SUM(a.total_tokens),0) tokens
    FROM ai_analyses a JOIN projects p ON p.id = a.project_id
    WHERE a.status = 'success' GROUP BY a.project_id ORDER BY calls DESC LIMIT 10
  `).all()
  const byUser = db.prepare(`
    SELECT u.id, u.name, COUNT(*) calls, COALESCE(SUM(a.total_tokens),0) tokens
    FROM ai_analyses a JOIN users u ON u.id = a.created_by
    WHERE a.status = 'success' GROUP BY a.created_by ORDER BY calls DESC LIMIT 10
  `).all()
  res.json({ totals, today, daily, by_project: byProject, by_user: byUser })
})

/* ================== 项目分析 ================== */

router.get('/projects/:id', (req, res) => {
  const db = req.app.locals.db
  const project = projectOf(db, req.params.id)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canUseAi(req.user, project)) return res.status(403).json({ message: 'AI 分析仅对管理员与项目负责人开放' })
  const settings = readAiSettings(db)
  const latest = latestAnalysis(db, project.id)
  res.json({
    enabled: settings.enabled,
    configured: settings.has_key || isMock(),
    model: settings.model,
    anonymize: settings.anonymize,
    include_cost: settings.include_cost,
    daily_limit: settings.daily_limit,
    usage_today: usageToday(db, req.user.id),
    latest: parseResult(latest),
    cached: latest ? true : false
  })
})

router.post('/projects/:id/analyze', async (req, res) => {
  const db = req.app.locals.db
  const project = projectOf(db, req.params.id)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canUseAi(req.user, project)) return res.status(403).json({ message: 'AI 分析仅对管理员与项目负责人开放' })

  const settings = readAiSettings(db)
  if (!settings.enabled) return res.status(400).json({ message: '管理员尚未开启 AI 分析功能' })
  const apiKey = getAiKey(db)
  if (!apiKey && !isMock()) return res.status(400).json({ message: '管理员尚未配置 DeepSeek API Key' })

  const force = req.body?.force === true
  const latest = latestAnalysis(db, project.id)
  if (!force && latest) {
    const ageHours = (Date.now() - new Date(String(latest.created_at).replace(' ', 'T')).getTime()) / 3600000
    if (ageHours >= 0 && ageHours < CACHE_HOURS) {
      return res.json({
        cached: true,
        analysis: parseResult(latest),
        meta: { cache_hours: CACHE_HOURS, expires_in_hours: Math.round((CACHE_HOURS - ageHours) * 10) / 10 }
      })
    }
  }

  const limited = analyzeLimiter.check(String(req.user.id))
  if (limited.limited) {
    res.set('Retry-After', String(limited.retryAfter))
    return res.status(429).json({ message: `分析过于频繁，请 ${limited.retryAfter} 秒后再试` })
  }
  const used = usageToday(db, req.user.id)
  if (used.calls >= settings.daily_limit) {
    return res.status(429).json({ message: `今日 AI 分析次数已达上限（${settings.daily_limit} 次），请明天再试` })
  }
  analyzeLimiter.fail(String(req.user.id))

  const { snapshot, meta } = buildProjectSnapshot(db, project, {
    anonymize: settings.anonymize,
    includeCost: settings.include_cost
  })

  // 外部 MCP 工具发现失败只记录告警，不影响主分析流程
  const external = { connections: 0, tools: [], calls: 0, failures: 0, warnings: [] }
  const bindings = new Map()
  const budgets = new Map()
  if (!isMock()) {
    for (const conn of listEnabledConnections(db)) {
      external.connections++
      try {
        const tools = await connectionTools(db, conn)
        budgets.set(conn.id, { limit: Number(conn.call_budget) || 3, used: 0 })
        for (const tool of tools) {
          const alias = toolAlias(conn.id, tool.name)
          if (bindings.has(alias)) continue
          bindings.set(alias, {
            conn,
            name: tool.name,
            schema: tool.inputSchema,
            description: `${conn.name}：${tool.description || tool.name}`.slice(0, 600)
          })
          external.tools.push(alias)
        }
      } catch (e) {
        external.warnings.push(`「${conn.name}」工具发现失败：${e.message}`.slice(0, 300))
      }
    }
  }
  const deepseekTools = [...bindings.entries()].map(([name, b]) => ({
    name, description: b.description, inputSchema: b.schema
  }))

  const callTool = async (name, args) => {
    const binding = bindings.get(name)
    const argSummary = JSON.stringify(args || {}).slice(0, 300)
    try {
      if (!binding) throw new Error('模型请求了未授权的外部工具，已拒绝')
      const budget = budgets.get(binding.conn.id) || { limit: 3, used: 0 }
      if (budget.used >= budget.limit) throw new Error(`「${binding.conn.name}」本次分析调用预算已用完`)
      if (external.calls >= MAX_EXTERNAL_CALLS) throw new Error('本次分析外部工具调用总数已达上限')
      budget.used++
      external.calls++
      const text = await callMcpTool(binding.conn, binding.name, args)
      markUsed(db, binding.conn.id)
      logAudit(db, req, 'mcp.external_call', {
        target_type: 'mcp_connection', target_id: binding.conn.id,
        detail: `AI 调用外部工具 ${binding.conn.name} / ${binding.name} 成功`,
        after: { alias: name, args: argSummary }
      })
      return text
    } catch (e) {
      external.failures++
      logAudit(db, req, 'mcp.external_call_fail', {
        target_type: 'mcp_connection', target_id: binding?.conn?.id || null,
        detail: `AI 调用外部工具失败：${binding ? `${binding.conn.name} / ${binding.name}` : name} · ${e.message}`.slice(0, 500),
        after: { alias: name, args: argSummary }
      })
      throw e
    }
  }

  let result
  try {
    result = isMock()
      ? mockAnalysis(snapshot, meta)
      : await callDeepseek({
        baseUrl: settings.base_url, apiKey, model: settings.model, snapshot,
        tools: deepseekTools,
        callTool: deepseekTools.length ? callTool : null
      })
  } catch (e) {
    db.prepare(`
      INSERT INTO ai_analyses (project_id, created_by, model, snapshot_json, result_json, status, error, duration_ms)
      VALUES (?,?,?,?,?,?,?,?)
    `).run(project.id, req.user.id, settings.model, JSON.stringify(snapshot), '', 'failed', String(e.message).slice(0, 500), 0)
    logAudit(db, req, 'ai.analyze_fail', { target_type: 'project', target_id: project.id, detail: `AI 分析失败：${e.message}` })
    return res.status(502).json({ message: `AI 分析失败：${e.message}` })
  }

  const info = db.prepare(`
    INSERT INTO ai_analyses (project_id, created_by, model, prompt_version, snapshot_json, result_json, status,
      prompt_tokens, completion_tokens, total_tokens, duration_ms)
    VALUES (?,?,?,?,?,?, 'success', ?,?,?,?)
  `).run(
    project.id, req.user.id, result.model || settings.model, 'v1',
    JSON.stringify(snapshot), JSON.stringify(result.result),
    result.usage?.prompt_tokens || 0, result.usage?.completion_tokens || 0,
    result.usage?.total_tokens || 0, result.duration_ms || 0
  )

  logAudit(db, req, 'ai.analyze', {
    target_type: 'project', target_id: project.id,
    detail: `AI 项目分析（${settings.model}，${result.usage?.total_tokens || 0} tokens）`,
    after: { analysis_id: info.lastInsertRowid, model: result.model, anonymize: settings.anonymize, include_cost: settings.include_cost }
  })

  const row = db.prepare('SELECT * FROM ai_analyses WHERE id = ?').get(info.lastInsertRowid)
  res.json({
    cached: false,
    analysis: parseResult(row),
    meta: {
      ...meta, cache_hours: CACHE_HOURS, usage_today: usageToday(db, req.user.id), mock: !!result.mock,
      mcp: {
        connections: external.connections,
        tools: external.tools.length,
        calls: external.calls,
        rounds: result.mcp?.rounds || 0,
        failures: external.failures,
        tools_degraded: !!result.mcp?.tools_degraded,
        warnings: external.warnings
      }
    }
  })
})

export default router
