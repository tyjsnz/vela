/**
 * MCP Client（对内）：连接管理员配置的外部 MCP 服务。
 * 只支持 Streamable HTTP；每次调用新建连接，10 秒超时，结果截断并脱敏后再进 Prompt。
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { decryptSecret } from '../secret.js'

const CONNECT_TIMEOUT = 10000
const CALL_TIMEOUT = 10000
const CLOSE_TIMEOUT = 2000
const MAX_RESULT_CHARS = 8000
const MAX_SCHEMA_CHARS = 4000

function withTimeout(promise, ms, label) {
  let timer
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}超时（${Math.round(ms / 1000)} 秒）`)), ms)
  })
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer))
}

/** 明文 Token 只存在于内存中，从不写入日志或返回给前端 */
function authHeaders(conn) {
  const token = decryptSecret(conn.token_enc)
  return token ? { Authorization: `Bearer ${token}` } : {}
}

async function withClient(conn, fn, label = '外部 MCP 调用') {
  const url = new URL(conn.url)
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: {
      headers: { Accept: 'application/json, text/event-stream', ...authHeaders(conn) }
    }
  })
  const client = new Client({ name: 'vela-mcp-client', version: '1.1.0' })
  try {
    await withTimeout(client.connect(transport), CONNECT_TIMEOUT, '连接外部 MCP 服务')
    return await withTimeout(fn(client), CALL_TIMEOUT, label)
  } finally {
    try { await withTimeout(client.close(), CLOSE_TIMEOUT, '关闭外部 MCP 连接') } catch { /* 忽略关闭异常 */ }
  }
}

function jsonSchemaOf(schema) {
  try {
    const plain = JSON.parse(JSON.stringify(schema || {}))
    if (plain && typeof plain === 'object' && plain.type === 'object') {
      if (JSON.stringify(plain).length <= MAX_SCHEMA_CHARS) return plain
    }
  } catch { /* 无法序列化时使用最小结构 */ }
  return { type: 'object', properties: {} }
}

/** 外部工具返回的内容视为不可信数据：去控制字符、脱敏常见密钥、统一截断 */
export function sanitizeToolText(text) {
  let s = String(text ?? '')
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  s = s.replace(/(sk-[A-Za-z0-9_-]{12,}|vlcp_[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._~-]{8,})/gi, '[已脱敏]')
  return s.slice(0, MAX_RESULT_CHARS)
}

function serializeResult(result) {
  const parts = (Array.isArray(result?.content) ? result.content : []).map(item => {
    if (item?.type === 'text') return String(item.text ?? '')
    return `[${item?.type || 'unknown'} 内容已省略${item?.mimeType ? '（' + item.mimeType + '）' : ''}]`
  })
  if (result?.structuredContent) {
    try { parts.push(JSON.stringify(result.structuredContent)) } catch { /* 忽略无法序列化内容 */ }
  }
  const text = parts.filter(Boolean).join('\n').trim()
  if (result?.isError) return `外部工具执行失败：${sanitizeToolText(text || '未知错误')}`
  return sanitizeToolText(text || '外部工具未返回内容')
}

/** 发现工具：只返回基础元数据，白名单过滤由调用方负责 */
export async function listMcpTools(conn) {
  const { tools } = await withClient(conn, client => client.listTools(), '列出外部 MCP 工具')
  return (Array.isArray(tools) ? tools : []).map(t => ({
    name: String(t.name || ''),
    description: String(t.description || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 600),
    inputSchema: jsonSchemaOf(t.inputSchema)
  })).filter(t => t.name)
}

/** 调用工具：参数与结果都限长，避免把外部数据整包塞进 Prompt */
export async function callMcpTool(conn, toolName, args) {
  const safeArgs = (() => {
    try { return JSON.parse(JSON.stringify(args || {})) } catch { return {} }
  })()
  const payload = JSON.stringify(safeArgs)
  if (payload.length > MAX_SCHEMA_CHARS) throw new Error('工具参数过长，已拒绝调用')
  const result = await withClient(conn, client => client.callTool({ name: toolName, arguments: safeArgs }), '调用外部 MCP 工具')
  return serializeResult(result)
}
