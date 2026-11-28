/**
 * 外部 MCP 连接配置：管理员专用，Token 加密存储，工具白名单 + 调用预算。
 * 业务查询全部走租户视图 t_mcp_connections，天然隔离企业。
 */
import { encryptSecret, decryptSecret, maskSecret } from '../secret.js'
import { listMcpTools } from './client.js'

const MAX_CONNECTIONS = 10
const MAX_WHITELIST = 30
const TOOL_CACHE_MS = 120000
const toolCache = new Map()

function parseList(value) {
  try {
    const arr = JSON.parse(value || '[]')
    return Array.isArray(arr) ? arr.filter(x => typeof x === 'string' && x).slice(0, MAX_WHITELIST) : []
  } catch { return [] }
}

function validateUrl(input) {
  let url
  try { url = new URL(String(input || '').trim()) } catch { throw new Error('MCP 服务地址格式不正确') }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('仅支持 Streamable HTTP（HTTP/HTTPS）服务，不支持 stdio 或本地文件')
  }
  if (process.env.NODE_ENV === 'production' && url.protocol !== 'https:') {
    throw new Error('生产环境请使用 HTTPS 地址')
  }
  if (url.username || url.password) throw new Error('MCP 地址不能包含账号密码')
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const internal = host === 'localhost' || host === '::1' || host === '0.0.0.0' ||
    /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^169\.254\./.test(host) ||
    /^192\.0\.2\./.test(host) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)
  if (internal && process.env.NODE_ENV === 'production') {
    throw new Error('不允许连接本机或内网地址，请使用公网 HTTPS 服务')
  }
  return url.toString().replace(/\/$/, '')
}

export function getConnection(db, id) {
  return db.prepare('SELECT * FROM mcp_connections WHERE id = ?').get(id)
}

export function connectionView(row) {
  if (!row) return null
  const token = decryptSecret(row.token_enc)
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    enabled: !!row.enabled,
    has_token: !!token,
    token_mask: token ? maskSecret(token) : '',
    tool_whitelist: parseList(row.tool_whitelist),
    call_budget: Number(row.call_budget) || 3,
    last_test_at: row.last_test_at || null,
    last_test_status: row.last_test_status || '',
    last_test_error: row.last_test_error || '',
    last_used_at: row.last_used_at || null,
    created_at: row.created_at,
    updated_at: row.updated_at
  }
}

export function listConnections(db) {
  return db.prepare('SELECT * FROM mcp_connections ORDER BY id DESC').all().map(connectionView)
}

export function listEnabledConnections(db) {
  return db.prepare('SELECT * FROM mcp_connections WHERE enabled = 1 ORDER BY id').all()
}

export function saveConnection(db, patch, userId) {
  const existing = patch.id ? getConnection(db, patch.id) : null
  if (patch.id && !existing) throw new Error('连接不存在')
  if (!existing) {
    const count = db.prepare('SELECT COUNT(*) c FROM mcp_connections').get().c
    if (count >= MAX_CONNECTIONS) throw new Error(`最多配置 ${MAX_CONNECTIONS} 个外部 MCP 服务`)
  }
  const name = String(patch.name ?? existing?.name ?? '').trim().slice(0, 40)
  if (!name) throw new Error('请填写连接名称')
  const url = validateUrl(patch.url ?? existing?.url)

  let whitelist = existing ? parseList(existing.tool_whitelist) : []
  if (patch.tool_whitelist !== undefined) whitelist = parseList(JSON.stringify(patch.tool_whitelist))
  const budget = Number(patch.call_budget ?? existing?.call_budget ?? 3)
  if (!Number.isInteger(budget) || budget < 1 || budget > 10) throw new Error('单次分析调用预算需为 1–10')

  let tokenEnc = existing?.token_enc || ''
  let tokenPrefix = existing?.token_prefix || ''
  if (patch.clear_token) {
    tokenEnc = ''
    tokenPrefix = ''
  } else if (String(patch.token || '').trim()) {
    const token = String(patch.token).trim()
    tokenEnc = encryptSecret(token)
    tokenPrefix = maskSecret(token)
  }
  const enabled = patch.enabled === undefined ? (existing ? !!existing.enabled : false) : !!patch.enabled

  let id
  if (existing) {
    id = existing.id
    db.prepare(`UPDATE mcp_connections SET name=?, url=?, token_enc=?, token_prefix=?, enabled=?,
      tool_whitelist=?, call_budget=?, updated_at=datetime('now','localtime') WHERE id=?`)
      .run(name, url, tokenEnc, tokenPrefix, enabled ? 1 : 0, JSON.stringify(whitelist), budget, id)
  } else {
    const info = db.prepare(`INSERT INTO mcp_connections
      (name, url, token_enc, token_prefix, enabled, tool_whitelist, call_budget, created_by)
      VALUES (?,?,?,?,?,?,?,?)`)
      .run(name, url, tokenEnc, tokenPrefix, enabled ? 1 : 0, JSON.stringify(whitelist), budget, userId || null)
    id = Number(info.lastInsertRowid)
  }
  clearToolsCache(id)
  return connectionView(getConnection(db, id))
}

export function deleteConnection(db, id) {
  const row = getConnection(db, id)
  if (!row) throw new Error('连接不存在')
  db.prepare('DELETE FROM mcp_connections WHERE id = ?').run(id)
  clearToolsCache(id)
  return row
}

function markTest(db, id, status, error) {
  db.prepare(`UPDATE mcp_connections SET last_test_at=datetime('now','localtime'),
    last_test_status=?, last_test_error=? WHERE id=?`).run(status, String(error || '').slice(0, 300), id)
}

/** 测试已保存或待保存的配置；返回工具清单供前端勾选白名单 */
export async function testConnection(db, { id, url, token }) {
  const row = id ? getConnection(db, id) : null
  if (id && !row) throw new Error('连接不存在')
  const conn = {
    url: validateUrl(url ?? row?.url),
    token_enc: String(token || '').trim() ? encryptSecret(String(token).trim()) : (row?.token_enc || '')
  }
  const started = Date.now()
  try {
    const tools = await listMcpTools(conn)
    if (row) markTest(db, row.id, 'success', '')
    return { ok: true, tools, latency_ms: Date.now() - started }
  } catch (e) {
    if (row) markTest(db, row.id, 'failed', e.message)
    throw e
  }
}

function clearToolsCache(id) {
  for (const key of toolCache.keys()) if (key.startsWith(`${id}:`)) toolCache.delete(key)
}

/** AI 分析使用：工具元数据缓存 2 分钟，降低外部服务压力 */
export async function connectionTools(db, conn) {
  const key = `${conn.id}:${conn.updated_at}`
  const hit = toolCache.get(key)
  if (hit && Date.now() - hit.at < TOOL_CACHE_MS) return hit.tools
  const all = await listMcpTools(conn)
  const allowed = new Set(parseList(conn.tool_whitelist))
  const tools = allowed.size ? all.filter(t => allowed.has(t.name)) : []
  toolCache.set(key, { at: Date.now(), tools })
  return tools
}

export function markUsed(db, id) {
  db.prepare("UPDATE mcp_connections SET last_used_at = datetime('now','localtime') WHERE id = ?").run(id)
}
