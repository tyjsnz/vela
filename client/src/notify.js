import { get } from './api.js'

const prefKey = uid => `pm_notify_enabled_${uid}`
const lastKey = uid => `pm_last_notified_${uid}`
const promptKey = uid => `pm_notify_prompt_hidden_${uid}`

export function desktopNotificationsSupported() {
  return typeof window !== 'undefined' && 'Notification' in window
}

export function notificationPermission() {
  if (!desktopNotificationsSupported()) return 'unsupported'
  return window.Notification.permission
}

export function isNotifyEnabled(uid) {
  if (!uid || !desktopNotificationsSupported()) return false
  return localStorage.getItem(prefKey(uid)) === '1' && window.Notification.permission === 'granted'
}

export function disableNotifications(uid) {
  if (uid) localStorage.removeItem(prefKey(uid))
  window.dispatchEvent(new CustomEvent('pm-notify-changed'))
}

export function notifyPromptHidden(uid) {
  return localStorage.getItem(promptKey(uid)) === '1'
}
export function hideNotifyPrompt(uid) {
  if (uid) localStorage.setItem(promptKey(uid), '1')
}

export function getLastNotifiedId(uid) {
  const raw = localStorage.getItem(lastKey(uid))
  return raw === null ? null : Number(raw)
}
export function setLastNotifiedId(uid, id) {
  if (uid) localStorage.setItem(lastKey(uid), String(Number(id) || 0))
}

/** 第一次开启时把游标定位到当前最新通知，避免一次性弹出历史消息 */
export async function primeLastNotifiedId(uid) {
  try {
    const data = await get('/notifications')
    const max = Math.max(0, ...(data.list || []).map(n => Number(n.id) || 0))
    setLastNotifiedId(uid, max)
    return max
  } catch {
    setLastNotifiedId(uid, 0)
    return 0
  }
}

/** 请求浏览器通知权限并开启；返回最终权限状态 */
export async function enableNotifications(uid) {
  if (!desktopNotificationsSupported()) return 'unsupported'
  let permission = window.Notification.permission
  if (permission === 'default') permission = await window.Notification.requestPermission()
  if (permission !== 'granted') return permission
  localStorage.setItem(prefKey(uid), '1')
  await primeLastNotifiedId(uid)
  window.dispatchEvent(new CustomEvent('pm-notify-changed'))
  return 'granted'
}

const TYPE_TITLE = {
  remind: '项目提醒',
  overdue: '逾期提醒',
  issue: '缺陷 / 问题',
  mention: '有人 @ 了你',
  comment: '任务评论'
}

export function notificationTarget(n) {
  if (n.project_id && n.task_id) {
    return { path: `/project/${n.project_id}`, query: { tab: 'tasks', task: String(n.task_id) } }
  }
  if (n.project_id) return { path: `/project/${n.project_id}` }
  return { path: '/' }
}

/** 创建原生通知；失败时静默返回 null */
export function showNativeNotification(n) {
  if (!desktopNotificationsSupported() || window.Notification.permission !== 'granted') return null
  try {
    return new window.Notification(TYPE_TITLE[n.type] || '项目管理系统', {
      body: String(n.message || '').slice(0, 160),
      icon: '/pwa-192.png',
      badge: '/pwa-192.png',
      tag: 'pm-notify-' + n.id,
      data: { id: n.id, url: notificationTarget(n) }
    })
  } catch {
    return null
  }
}
