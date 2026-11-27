/**
 * MCP Streamable HTTP Server（stateless）
 * - 单个 /mcp 端点处理 POST/GET/DELETE；每个请求新建 McpServer + Transport
 * - 鉴权在 mcpAuth 中完成：Token hash 校验 → 租户/用户状态 → withTenant
 * - 工具回调通过 extra.authInfo.extra.ctx 取得令牌上下文，scope 只做权限收窄
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { withTenant } from '../tenant.js'
import { clientIp, logAudit } from '../audit.js'
import { MCP_TOOLS } from './tools.js'
import { resolveMcpToken, touchMcpToken } from './token.js'

const MAX_CALLS_PER_MINUTE = 60
const calls = new Map()

setInterval(() => {
  const cutoff = Date.now() - 60000
  for (const [key, list] of calls) {
    const kept = list.filter(t => t > cutoff)
    if (kept.length) calls.set(key, kept)
    else calls.delete(key)
  }
}, 60000).unref()

function rateLimited(tokenId) {
  const now = Date.now()
  const list = (calls.get(tokenId) || []).filter(t => now - t < 60000)
  if (list.length >= MAX_CALLS_PER_MINUTE) {
    calls.set(tokenId, list)
    return true
  }
  list.push(now)
  calls.set(tokenId, list)
  return false
}

function jsonRpcError(message, code = -32001) {
  return { jsonrpc: '2.0', id: null, error: { code, message } }
}

/** Express 鉴权中间件：失败返回 JSON-RPC 风格 401 */
export function mcpAuth(db) {
  return (req, res, next) => {
    const header = String(req.headers.authorization || '')
    const raw = header.startsWith('Bearer ')
      ? header.slice(7).trim()
      : String(req.headers['x-mcp-token'] || '').trim()
    const ctx = resolveMcpToken(db, raw)
    if (!ctx) {
      return res.status(401).json(jsonRpcError('MCP Token 无效、已过期或已吊销'))
    }
    ctx.ip = clientIp(req)
    req.mcpAuth = ctx
    req.auth = {
      token: raw,
      clientId: `mcp-token-${ctx.tokenId}`,
      scopes: ctx.scopes,
      extra: { ctx }
    }
    withTenant(ctx.tenantId, () => touchMcpToken(db, ctx.tokenId, ctx.lastUsedAt))
    return withTenant(ctx.tenantId, next)
  }
}

function okResult(data) {
  let text = JSON.stringify(data, null, 2)
  if (text.length > 120000) text = text.slice(0, 120000) + '\n…（结果过长已截断，请使用过滤参数缩小范围）'
  return { content: [{ type: 'text', text }] }
}

function errorResult(message) {
  return { content: [{ type: 'text', text: `操作失败：${message}` }], isError: true }
}

/** Express 请求处理器：每次请求独立 server/transport，避免 stateless 复用串线 */
export function mcpHandler(db) {
  return async (req, res) => {
    const ctx = req.mcpAuth
    const server = new McpServer(
      { name: 'vela-mcp', version: '1.1.0' },
      {
        capabilities: { tools: {} },
        instructions: 'Vela 项目管理 MCP 服务。使用 vela_* 工具查询项目/任务/工时/缺陷，写操作会严格按令牌 scope 与用户权限校验。'
      }
    )

    for (const tool of MCP_TOOLS) {
      server.registerTool(tool.name, tool.config, async (args, extra) => {
        const auth = extra?.authInfo?.extra?.ctx || ctx
        if (!auth || !auth.scopes.includes(tool.scope)) {
          return errorResult(`当前令牌缺少「${tool.scope}」权限，请在 Vela「MCP 令牌」中重新签发`)
        }
        if (rateLimited(auth.tokenId)) {
          return errorResult('调用过于频繁，请稍后再试（每分钟最多 60 次）')
        }
        const started = Date.now()
        let status = 'success'
        let detail = ''
        try {
          const data = await withTenant(auth.tenantId, () => tool.handler(args || {}, auth, db))
          return okResult(data)
        } catch (e) {
          status = 'failed'
          detail = String(e?.message || e).slice(0, 300)
          return errorResult(detail)
        } finally {
          try {
            withTenant(auth.tenantId, () => logAudit(db, {
              user: { id: auth.userId, username: auth.username },
              ip: auth.ip || '',
              headers: {}
            }, 'mcp.tool.call', {
              target_type: 'mcp', target_id: auth.tokenId,
              detail: `${tool.name} · ${status} · ${Date.now() - started}ms${detail ? ' · ' + detail : ''}`
            }))
          } catch { /* 审计失败不影响工具结果 */ }
        }
      })
    }

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true
    })
    const cleanup = () => { transport.close().catch(() => {}); server.close().catch(() => {}) }
    res.on('close', cleanup)
    await server.connect(transport)
    await transport.handleRequest(req, res, req.body)
  }
}
