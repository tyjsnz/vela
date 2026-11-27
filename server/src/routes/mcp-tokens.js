/** MCP 令牌管理（普通登录态下使用，仅能管理自己的令牌） */
import { Router } from 'express'
import { auth } from '../auth.js'
import { logAudit } from '../audit.js'
import {
  MCP_SCOPES,
  createMcpToken,
  listMcpTokens,
  revokeMcpToken,
  rotateMcpToken
} from '../mcp/token.js'

const router = Router()
router.use(auth())

router.get('/scopes', (_req, res) => res.json(MCP_SCOPES))

router.get('/tokens', (req, res) => {
  const db = req.app.locals.db
  res.json(listMcpTokens(db, req.user.id))
})

router.post('/tokens', (req, res) => {
  const db = req.app.locals.db
  try {
    const created = createMcpToken(db, {
      userId: req.user.id,
      name: req.body?.name,
      scopes: req.body?.scopes,
      expiresInDays: req.body?.expires_in_days,
      createdBy: req.user.id
    })
    logAudit(db, req, 'mcp.token.create', {
      target_type: 'mcp_token', target_id: null,
      detail: `创建 MCP 令牌「${created.name}」`,
      after: { scopes: created.scopes, expires_at: created.expires_at }
    })
    res.status(201).json(created)
  } catch (e) {
    res.status(400).json({ message: e.message })
  }
})

router.post('/tokens/:id/rotate', (req, res) => {
  const db = req.app.locals.db
  try {
    const result = rotateMcpToken(db, Number(req.params.id), req.user.id)
    logAudit(db, req, 'mcp.token.rotate', {
      target_type: 'mcp_token', target_id: Number(req.params.id), detail: '轮换 MCP 令牌'
    })
    res.json(result)
  } catch (e) {
    res.status(400).json({ message: e.message })
  }
})

router.delete('/tokens/:id', (req, res) => {
  const db = req.app.locals.db
  try {
    revokeMcpToken(db, Number(req.params.id), req.user.id)
    logAudit(db, req, 'mcp.token.revoke', {
      target_type: 'mcp_token', target_id: Number(req.params.id), detail: '吊销 MCP 令牌'
    })
    res.json({ message: '令牌已吊销' })
  } catch (e) {
    res.status(400).json({ message: e.message })
  }
})

export default router
