/** 外部 MCP 服务连接管理（仅企业管理员） */
import { Router } from 'express'
import { auth, adminOnly } from '../auth.js'
import { logAudit } from '../audit.js'
import {
  listConnections, getConnection, connectionView, saveConnection,
  deleteConnection, testConnection
} from '../mcp/connections.js'

const router = Router()
router.use(auth(), adminOnly)

router.get('/', (_req, res) => {
  res.json(listConnections(res.app.locals.db))
})

router.post('/', (req, res) => {
  const db = req.app.locals.db
  try {
    const created = saveConnection(db, req.body || {}, req.user.id)
    logAudit(db, req, 'mcp.conn.create', {
      target_type: 'mcp_connection', target_id: created.id,
      detail: `新增外部 MCP 服务「${created.name}」`,
      after: { url: created.url, enabled: created.enabled, tools: created.tool_whitelist.length }
    })
    res.status(201).json({ message: '外部 MCP 服务已添加', ...created })
  } catch (e) {
    res.status(400).json({ message: e.message })
  }
})

router.put('/:id', (req, res) => {
  const db = req.app.locals.db
  const id = Number(req.params.id)
  try {
    const before = connectionView(getConnection(db, id))
    const updated = saveConnection(db, { ...(req.body || {}), id }, req.user.id)
    logAudit(db, req, 'mcp.conn.update', {
      target_type: 'mcp_connection', target_id: id, detail: `更新外部 MCP 服务「${updated.name}」`,
      before: { url: before?.url, enabled: before?.enabled, tools: before?.tool_whitelist || [] },
      after: { url: updated.url, enabled: updated.enabled, tools: updated.tool_whitelist }
    })
    res.json({ message: '配置已保存', ...updated })
  } catch (e) {
    res.status(400).json({ message: e.message })
  }
})

router.post('/test', async (req, res) => {
  const db = req.app.locals.db
  const id = req.body?.id ? Number(req.body.id) : null
  try {
    const result = await testConnection(db, { id, url: req.body?.url, token: req.body?.token })
    logAudit(db, req, 'mcp.conn.test', {
      target_type: 'mcp_connection', target_id: id,
      detail: `测试外部 MCP 服务成功，发现 ${result.tools.length} 个工具`
    })
    res.json(result)
  } catch (e) {
    logAudit(db, req, 'mcp.conn.test_fail', {
      target_type: 'mcp_connection', target_id: id, detail: `测试外部 MCP 服务失败：${e.message}`
    })
    res.status(400).json({ ok: false, message: e.message })
  }
})

router.delete('/:id', (req, res) => {
  const db = req.app.locals.db
  const id = Number(req.params.id)
  try {
    const removed = deleteConnection(db, id)
    logAudit(db, req, 'mcp.conn.delete', {
      target_type: 'mcp_connection', target_id: id, detail: `删除外部 MCP 服务「${removed.name}」`,
      before: { url: removed.url, enabled: !!removed.enabled }
    })
    res.json({ message: '连接已删除' })
  } catch (e) {
    res.status(400).json({ message: e.message })
  }
})

export default router
