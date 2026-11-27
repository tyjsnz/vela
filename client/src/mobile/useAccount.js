import { ref, computed } from 'vue'
import { ElMessage } from 'element-plus'
import { store, logout, updateUser } from '../store.js'
import { put, post } from '../api.js'
import { loginPath } from '../entry.js'
import {
  desktopNotificationsSupported, notificationPermission as getNotifyPermission,
  isNotifyEnabled, enableNotifications, disableNotifications,
  hideNotifyPrompt, showNativeNotification
} from '../notify.js'

/* 模块级单例：移动端各页面共享同一份通知/安装状态 */
const notifySupported = ref(desktopNotificationsSupported())
const notifyOn = ref(false)
const notifyPermission = ref(getNotifyPermission())
const installPrompt = ref(null)
const installedApp = ref(false)
const isStandalone = ref(typeof window !== 'undefined' &&
  (window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true))

function syncNotifyState() {
  notifyPermission.value = getNotifyPermission()
  notifyOn.value = isNotifyEnabled(store.user?.id)
}

async function toggleNotify(value) {
  if (!store.user?.id) return
  if (!value) {
    disableNotifications(store.user.id)
    notifyOn.value = false
    return
  }
  const permission = await enableNotifications(store.user.id)
  notifyPermission.value = permission
  if (permission === 'granted') {
    notifyOn.value = true
    ElMessage.success('桌面通知已开启')
  } else {
    notifyOn.value = false
    ElMessage.warning(permission === 'denied' ? '浏览器已拒绝通知权限，请在浏览器设置中允许后重试' : '未获得通知权限')
  }
}

async function sendTestNotification() {
  if (!notifyOn.value) return ElMessage.warning('请先开启桌面通知')
  const n = showNativeNotification({ id: 'test-' + Date.now(), type: 'remind', message: '桌面通知已开启，之后会在这里收到项目提醒。' })
  if (!n) ElMessage.warning('通知发送失败，请检查浏览器权限')
  else ElMessage.success('已发送测试通知')
}

async function installPwa() {
  if (installedApp.value || isStandalone.value) return ElMessage.info('当前已是安装应用模式')
  if (!installPrompt.value) {
    return ElMessage.info('请使用浏览器菜单「安装应用 / 添加到主屏幕」')
  }
  installPrompt.value.prompt()
  const { outcome } = await installPrompt.value.userChoice
  installPrompt.value = null
  if (outcome === 'accepted') {
    installedApp.value = true
    ElMessage.success('已开始安装')
  }
}

function onBeforeInstall(e) {
  e.preventDefault()
  installPrompt.value = e
}
function onInstalled() {
  installedApp.value = true
  installPrompt.value = null
  ElMessage.success('已安装到桌面')
}

async function saveProfile(form) {
  if (!form.name?.trim()) return ElMessage.warning('请输入姓名')
  try {
    const res = await put('/auth/profile', form)
    updateUser(res.user)
    ElMessage.success('个人资料已更新')
    return true
  } catch (e) {
    ElMessage.error(e.message)
    return false
  }
}

async function changePassword(form) {
  if (!form.oldPassword) return ElMessage.warning('请输入原密码')
  if (!form.newPassword || form.newPassword.length < 8) return ElMessage.warning('新密码至少 8 位')
  if (!/[A-Za-z]/.test(form.newPassword) || !/[0-9]/.test(form.newPassword)) return ElMessage.warning('新密码必须同时包含字母和数字')
  if (form.newPassword !== form.confirm) return ElMessage.warning('两次输入的新密码不一致')
  try {
    const res = await post('/auth/change-password', { oldPassword: form.oldPassword, newPassword: form.newPassword })
    ElMessage.success(res.message || '密码修改成功，请重新登录')
    logout()
    location.href = loginPath
    return true
  } catch (e) {
    ElMessage.error(e.message)
    return false
  }
}

function doLogout() {
  logout()
  location.href = loginPath
}

export function useAccount() {
  return {
    notifySupported, notifyOn, notifyPermission, installPrompt, installedApp, isStandalone,
    forcePwdOpen: computed(() => !!store.user?.must_change_password),
    syncNotifyState, toggleNotify, sendTestNotification, installPwa,
    onBeforeInstall, onInstalled, hideNotifyPrompt,
    saveProfile, changePassword, doLogout
  }
}
