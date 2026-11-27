import { loginPath } from './entry.js'

const TOKEN_KEY = 'pm_token'
const USER_KEY = 'pm_user'

export const getToken = () => localStorage.getItem(TOKEN_KEY) || ''
export const getStoredUser = () => {
  try { return JSON.parse(localStorage.getItem(USER_KEY) || 'null') } catch { return null }
}

export function setAuth(token, user) {
  localStorage.setItem(TOKEN_KEY, token)
  localStorage.setItem(USER_KEY, JSON.stringify(user))
}

export function clearAuth() {
  localStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(USER_KEY)
}

export class ApiError extends Error {
  constructor(message, status, data) {
    super(message)
    this.status = status
    this.data = data
  }
}

export async function api(path, { method = 'GET', body } = {}) {
  const headers = { 'Content-Type': 'application/json' }
  const token = getToken()
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(`/api${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  let data = null
  try { data = await res.json() } catch { /* 空响应 */ }
  // 管理员/新账号被要求先改密：同步本地标记并触发强制改密弹窗
  if (res.status === 403 && data?.code === 'MUST_CHANGE_PASSWORD') {
    const u = getStoredUser()
    if (u) {
      localStorage.setItem(USER_KEY, JSON.stringify({ ...u, must_change_password: 1 }))
      if (!document.querySelector('.el-dialog__title')) location.reload()
    }
  }
  if (res.status === 401) {
    clearAuth()
    if (location.pathname !== loginPath) location.href = loginPath
    throw new ApiError(data?.message || '登录已过期', 401)
  }
  if (!res.ok) throw new ApiError(data?.message || '请求失败', res.status, data)
  return data
}

export const get = path => api(path)
export const post = (path, body) => api(path, { method: 'POST', body })
export const put = (path, body) => api(path, { method: 'PUT', body })
export const del = path => api(path, { method: 'DELETE' })

/** 上传文件（FormData，可附带额外字段） */
export async function upload(path, file, fields = {}) {
  const fd = new FormData()
  fd.append('file', file)
  Object.entries(fields).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') fd.append(k, v)
  })
  const headers = {}
  const token = getToken()
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(`/api${path}`, { method: 'POST', headers, body: fd })
  const data = await res.json().catch(() => null)
  // 管理员/新账号被要求先改密：同步本地标记并触发强制改密弹窗
  if (res.status === 403 && data?.code === 'MUST_CHANGE_PASSWORD') {
    const u = getStoredUser()
    if (u) {
      localStorage.setItem(USER_KEY, JSON.stringify({ ...u, must_change_password: 1 }))
      if (!document.querySelector('.el-dialog__title')) location.reload()
    }
  }
  if (res.status === 401) {
    clearAuth()
    if (location.pathname !== loginPath) location.href = loginPath
    throw new ApiError(data?.message || '登录已过期', 401)
  }
  if (!res.ok) throw new ApiError(data?.message || '上传失败', res.status, data)
  return data
}

/** 带鉴权下载文件，返回 Blob */
export async function downloadBlob(path) {
  const headers = {}
  const token = getToken()
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(`/api${path}`, { headers })
  if (!res.ok) {
    const data = await res.json().catch(() => null)
    throw new ApiError(data?.message || '下载失败', res.status)
  }
  return { blob: await res.blob(), disposition: res.headers.get('Content-Disposition') || '' }
}

/** 触发浏览器下载 */
export async function downloadFile(path, fallbackName) {
  const { blob, disposition } = await downloadBlob(path)
  const match = /filename\*=UTF-8''([^;]+)/.exec(decodeURIComponent(disposition))
    || /filename="?([^";]+)"?/.exec(disposition)
  let name = fallbackName
  if (match) {
    try { name = decodeURIComponent(match[1]) } catch { name = match[1] }
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
  return blob
}
