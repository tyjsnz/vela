<script setup>
import { onMounted, onBeforeUnmount, watch } from 'vue'
import { useRouter } from 'vue-router'
import { get } from '../api.js'
import { store } from '../store.js'
import {
  isNotifyEnabled, getLastNotifiedId, setLastNotifiedId, primeLastNotifiedId,
  showNativeNotification, notificationTarget
} from '../notify.js'

const router = useRouter()
let timer = null
let polling = false

async function poll() {
  const user = store.user
  if (!user?.id || !isNotifyEnabled(user.id) || polling) return
  polling = true
  try {
    const data = await get('/notifications')
    const list = data.list || []
    if (!list.length) return
    let last = getLastNotifiedId(user.id)
    if (last === null) {
      // 没有游标时先定位到最新一条，避免首次开启弹出全部历史（0 是合法游标）
      await primeLastNotifiedId(user.id)
      return
    }
    const fresh = list
      .filter(n => Number(n.id) > last && !n.is_read)
      .sort((a, b) => Number(a.id) - Number(b.id))
      .slice(-3)
    for (const n of fresh) {
      const native = showNativeNotification(n)
      if (native) {
        native.onclick = () => {
          try { window.focus() } catch { /* 忽略 */ }
          router.push(notificationTarget(n))
          native.close()
        }
      }
    }
    const maxId = Math.max(last, ...list.map(n => Number(n.id) || 0))
    setLastNotifiedId(user.id, maxId)
  } catch {
    // 网络失败或登录过期时静默，下一次继续
  } finally {
    polling = false
  }
}

function start() {
  stop()
  poll()
  timer = setInterval(poll, 45000)
  window.addEventListener('focus', poll)
  document.addEventListener('visibilitychange', onVisible)
}
function stop() {
  if (timer) clearInterval(timer)
  timer = null
  window.removeEventListener('focus', poll)
  document.removeEventListener('visibilitychange', onVisible)
}
function onVisible() {
  if (document.visibilityState === 'visible') poll()
}
function onNotifyChanged() {
  const uid = store.user?.id
  if (uid && isNotifyEnabled(uid)) start()
  else stop()
}

watch(() => store.user?.id, () => {
  const uid = store.user?.id
  if (uid && isNotifyEnabled(uid)) start()
  else stop()
})
onMounted(() => {
  const uid = store.user?.id
  window.addEventListener('pm-notify-changed', onNotifyChanged)
  if (uid && isNotifyEnabled(uid)) start()
})
onBeforeUnmount(() => {
  stop()
  window.removeEventListener('pm-notify-changed', onNotifyChanged)
})
</script>

<template><span style="display:none" /></template>
