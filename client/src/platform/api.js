const TOKEN_KEY = 'pm_platform_token'
const USER_KEY = 'pm_platform_user'

export const getPlatformToken = () => localStorage.getItem(TOKEN_KEY) || ''
export const getPlatformUser = () => {
  try { return JSON.parse(localStorage.getItem(USER_KEY) || 'null') } catch { return null }
}
export function setPlatformAuth(token, user) {
  localStorage.setItem(TOKEN_KEY, token)
  localStorage.setItem(USER_KEY, JSON.stringify(user))
}
export function setPlatformUser(user) {
  localStorage.setItem(USER_KEY, JSON.stringify(user))
}
export function clearPlatformAuth() {
  localStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(USER_KEY)
}

export class PlatformApiError extends Error {
  constructor(message, status, data) {
    super(message)
    this.status = status
    this.data = data
  }
}

async function request(path, { method = 'GET', body, auth = true } = {}) {
  const headers = { 'Content-Type': 'application/json' }
  const token = getPlatformToken()
  if (auth && token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(`/api/platform${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  let data = null
  try { data = await res.json() } catch { /* 空响应 */ }
  if (res.status === 401 && auth) {
    clearPlatformAuth()
    if (location.pathname !== '/platform/login') location.href = '/platform/login'
  }
  if (!res.ok) throw new PlatformApiError(data?.message || '请求失败', res.status, data)
  return data
}

export const platformGet = path => request(path)
export const platformPost = (path, body) => request(path, { method: 'POST', body })
export const platformPut = (path, body) => request(path, { method: 'PUT', body })

/** 平台登录页复用的公开验证码 */
export async function getCaptcha() {
  const res = await fetch('/api/auth/captcha')
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new PlatformApiError(data?.message || '验证码获取失败', res.status, data)
  return data
}
