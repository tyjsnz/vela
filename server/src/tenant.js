import { AsyncLocalStorage } from 'node:async_hooks'

/** 默认企业（存量数据全部归属它）；0 保留给平台级操作 */
export const DEFAULT_TENANT_ID = 1
export const PLATFORM_TENANT_ID = 0

const als = new AsyncLocalStorage()

/** 当前请求/任务所处的企业；未显式设置时按默认企业处理，保证旧代码与定时任务兼容 */
export function currentTenantId() {
  const v = als.getStore()
  return Number.isInteger(v) ? v : DEFAULT_TENANT_ID
}

export function withTenant(tenantId, fn) {
  const id = Number(tenantId)
  return als.run(Number.isInteger(id) && id > 0 ? id : DEFAULT_TENANT_ID, fn)
}

export function isPlatformScope() {
  return currentTenantId() === PLATFORM_TENANT_ID
}

/* ===================================================================
 * SQL 租户视图重写
 * 基础表保留原名与外键；业务 SQL 中的表名自动改为 t_xxx 视图，
 * 视图只暴露当前企业数据。INSERT 仍写基础表并自动补 tenant_id。
 * =================================================================== */

const quoteIdent = name => `"${String(name).replace(/"/g, '""')}"`
const isIdentStart = c => /[A-Za-z_]/.test(c)
const isIdentPart = c => /[A-Za-z0-9_]/.test(c)

/** 把 SQL 中的业务表引用替换为租户视图；跳过字符串、注释与 INSERT 目标表 */
export function rewriteTenantSql(sql, tableMap) {
  const s = String(sql)
  let out = ''
  let i = 0
  let prevWord = ''
  while (i < s.length) {
    const c = s[i]
    const n = s[i + 1]

    // 字符串字面量（含 SQLite 的 '' 转义）
    if (c === "'") {
      let j = i + 1
      out += c
      while (j < s.length) {
        out += s[j]
        if (s[j] === "'" && s[j + 1] === "'") { out += s[j + 1]; j += 2; continue }
        if (s[j] === "'") { j++; break }
        j++
      }
      i = j
      prevWord = ''
      continue
    }
    // 引号标识符 / 反引号标识符 / 方括号标识符：原样保留
    if (c === '"' || c === '`') {
      const close = c
      let j = i + 1
      out += c
      while (j < s.length) {
        out += s[j]
        if (s[j] === close) { j++; break }
        j++
      }
      i = j
      prevWord = ''
      continue
    }
    if (c === '[') {
      let j = i + 1
      out += c
      while (j < s.length && s[j] !== ']') { out += s[j]; j++ }
      if (j < s.length) { out += s[j]; j++ }
      i = j
      prevWord = ''
      continue
    }
    // 注释
    if (c === '-' && n === '-') {
      let j = s.indexOf('\n', i + 2)
      if (j < 0) j = s.length
      out += s.slice(i, j)
      i = j
      continue
    }
    if (c === '/' && n === '*') {
      let j = s.indexOf('*/', i + 2)
      j = j < 0 ? s.length : j + 2
      out += s.slice(i, j)
      i = j
      continue
    }
    if (isIdentStart(c)) {
      let j = i + 1
      while (j < s.length && isIdentPart(s[j])) j++
      const word = s.slice(i, j)
      const lower = word.toLowerCase()
      const upper = word.toUpperCase()
      // INSERT INTO xxx：目标表必须保持基础表名，才能拿到正确的 lastInsertRowid
      out += (tableMap[lower] && prevWord !== 'INTO') ? tableMap[lower] : word
      prevWord = upper
      i = j
      continue
    }
    out += c
    prevWord = /\s/.test(c) ? prevWord : ''
    i++
  }
  return out
}

/** 在每个顶层 VALUES 元组首位插入 pm_tenant()，不改绑定参数顺序 */
function injectValueTuples(sql) {
  let out = ''
  let i = 0
  let depth = 0
  while (i < sql.length) {
    // ON CONFLICT / RETURNING 的括号不是 VALUES 元组
    if (depth === 0 && /^ON\s+CONFLICT\b|^RETURNING\b/i.test(sql.slice(i))) {
      out += sql.slice(i)
      break
    }
    const c = sql[i]
    if (c === "'") {
      let j = i + 1
      out += c
      while (j < sql.length) {
        out += sql[j]
        if (sql[j] === "'" && sql[j + 1] === "'") { out += sql[j + 1]; j += 2; continue }
        if (sql[j] === "'") { j++; break }
        j++
      }
      i = j
      continue
    }
    if (c === '(' && depth === 0) {
      out += '(pm_tenant(), '
      depth = 1
      i++
      continue
    }
    if (c === '(') { depth++; out += c; i++; continue }
    if (c === ')' && depth > 0) { depth--; out += c; i++; continue }
    out += c
    i++
  }
  return out
}

/** INSERT 注入 tenant_id 列与值；调用方已显式传 tenant_id 时不重复注入 */
export function injectTenantInsert(sql) {
  const s = String(sql)
  const m = s.match(/^\s*(INSERT(?:\s+OR\s+\w+)?\s+INTO\s+)([A-Za-z_][\w]*)\s*\(([^)]*)\)\s*(VALUES\b|SELECT\b)/i)
  if (!m) return s
  const cols = m[3].split(',').map(x => x.trim().toLowerCase())
  if (cols.includes('tenant_id')) return s
  const prefix = `${m[1]}${m[2]} (tenant_id, ${m[3]}) ${m[4]}`
  if (m[4].toUpperCase() === 'VALUES') {
    return prefix + injectValueTuples(s.slice(m[0].length))
  }
  // INSERT ... SELECT：在 SELECT 列表首位补 pm_tenant()，保留 DISTINCT / ALL 修饰
  const rest = s.slice(m[0].length).replace(
    /^(\s*(?:DISTINCT\s+|ALL\s+)?)/i,
    (_full, head) => `${head}pm_tenant(), `
  )
  return prefix + rest
}

/** 统一重写：SELECT/UPDATE/DELETE 走视图，INSERT 写基础表并自动补租户号 */
export function tenantSql(sql, tableMap) {
  const rewritten = rewriteTenantSql(sql, tableMap)
  return /^\s*INSERT\b/i.test(rewritten) ? injectTenantInsert(rewritten) : rewritten
}
