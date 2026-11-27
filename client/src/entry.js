/**
 * 企业专属入口
 * 平台创建企业后，把 /e/<企业代码>/login 发给该企业用户；
 * 该前缀决定登录时锁定的企业，登录页不再展示企业列表。
 * 未带前缀的旧链接（/、/login）仍按默认企业处理，保证历史书签可用。
 */
const matched = window.location.pathname.match(/^\/e\/([a-z0-9][a-z0-9_-]*)(\/|$)/i)

/** 平台超级后台独立入口：/platform/login、/platform，与任何企业入口无关 */
export const isPlatformEntry = /^\/platform(\/|$)/.test(window.location.pathname)

export const tenantCode = matched ? matched[1].toLowerCase() : 'default'
export const hasTenantPrefix = !!matched
export const basePath = hasTenantPrefix ? `/e/${tenantCode}` : ''
export const routerBase = hasTenantPrefix ? `${basePath}/` : '/'
export const loginPath = `${basePath}/login`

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
