import { reactive } from 'vue'
import { getStoredUser, setAuth, clearAuth, getToken } from './api.js'

export const store = reactive({
  token: getToken(),
  user: getStoredUser()
})

export function loginSuccess(token, user) {
  setAuth(token, user)
  store.token = token
  store.user = user
}

export function logout() {
  clearAuth()
  store.token = ''
  store.user = null
}

/** 个人资料更新后同步 localStorage 与响应式状态 */
export function updateUser(user) {
  if (!user) return
  setAuth(store.token, user)
  store.user = user
}

export const isManager = () => ['admin', 'manager'].includes(store.user?.role)
export const isAdmin = () => store.user?.role === 'admin'
