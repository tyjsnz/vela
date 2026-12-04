/**
 * 企业专属入口
 * 平台创建企业后，把 /e/<企业代码>/login 发给该企业用户；
 * 该前缀决定登录时锁定的企业。
 * 未带前缀的旧链接（/、/login）仍按默认企业处理，保证历史书签可用。
 *
 * app.<域名> 为“应用门户”模式：登录页允许用户输入企业代码并记住，
 * 登录成功后跳转到 /e/<code>/ 进入对应企业。
 */
const LAST_TENANT_KEY = 'pm_last_tenant_code'
const matched = window.location.pathname.match(/^\/e\/([a-z0-9][a-z0-9_-]*)(\/|$)/i)

/** 平台超级后台独立入口：/platform/login、/platform，与任何企业入口无关 */
export const isPlatformEntry = /^\/platform(\/|$)/.test(window.location.pathname)
export const hasTenantPrefix = !!matched
/** app 子域名（如 app.prj.flacn.net）作为便捷登录入口 */
export const isAppPortalHost = /^app\./i.test(window.location.hostname)
/** 门户模式：无 /e/ 前缀，需用户自行输入企业代码 */
export const isAppPortal = isAppPortalHost && !hasTenantPrefix && !isPlatformEntry

export function getLastTenantCode() {
  try { return String(localStorage.getItem(LAST_TENANT_KEY) || '').trim().toLowerCase() } catch { return '' }
}
export function rememberTenantCode(code) {
  const v = String(code || '').trim().toLowerCase()
  if (!v) return
  try { localStorage.setItem(LAST_TENANT_KEY, v) } catch { /* 忽略存储失败 */ }
}

export const tenantCode = matched
  ? matched[1].toLowerCase()
  : (isAppPortal ? getLastTenantCode() : 'default')
export const basePath = hasTenantPrefix ? `/e/${tenantCode}` : ''
export const routerBase = hasTenantPrefix ? `${basePath}/` : '/'
export const loginPath = `${basePath}/login`

/* ---------- app 门户 → 企业域名：登录态一次性交接 ----------
 * 登录发生在 app.<域名>，而企业应用运行在 <域名>/e/<code>/，两者 localStorage 不共享。
 * 登录成功后把 token/user 放进 URL fragment（不会发送给服务器、不进 Referer），
 * 目标页加载时立即读取并清除，避免令牌停留在历史记录中。
 */
export function canonicalHost() {
  return window.location.hostname.replace(/^app\./i, '')
}
export function tenantHome(code) {
  const v = String(code || '').trim().toLowerCase()
  const port = window.location.port ? `:${window.location.port}` : ''
  const origin = `${window.location.protocol}//${canonicalHost()}${port}`
  return v ? `${origin}/e/${encodeURIComponent(v)}/` : `${origin}/`
}
function b64urlEncode(text) {
  const bytes = new TextEncoder().encode(text)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}
function b64urlDecode(text) {
  const b64 = String(text).replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(b64)
  return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)))
}
export function buildPortalAuthUrl(code, token, user) {
  const hash = b64urlEncode(JSON.stringify({ token, user }))
  return `${tenantHome(code)}#auth=${hash}`
}
export function consumeAuthHandoff() {
  const m = window.location.hash.match(/^#auth=([A-Za-z0-9_-]+)$/)
  if (!m) return null
  try {
    const data = JSON.parse(b64urlDecode(m[1]))
    window.history.replaceState(null, '', window.location.pathname + window.location.search)
    return data?.token && data?.user ? data : null
  } catch {
    window.history.replaceState(null, '', window.location.pathname + window.location.search)
    return null
  }
}

/** 平台后台用：生成企业的专属登录入口 */
export function entryUrlFor(code) {
  return `/e/${String(code || '').trim().toLowerCase()}/login`
}

/** 带企业前缀时，PWA 安装/启动应停留在该企业入口 */
export function useTenantManifest() {
  if (!hasTenantPrefix) return
  const link = document.querySelector('link[rel="manifest"]')
  if (link) link.href = `/api/auth/manifest?tenant=${encodeURIComponent(tenantCode)}`
}

// 统一小写代码，并把 /e/acme 补成 /e/acme/，让 Vue Router 正确识别企业首页
if (hasTenantPrefix) {
  const suffix = window.location.pathname.slice(matched[0].length)
  const canonical = `${basePath}/${suffix.replace(/^\//, '')}`
  if (window.location.pathname !== canonical) {
    window.history.replaceState(null, '', `${canonical}${window.location.search}${window.location.hash}`)
  }
}
