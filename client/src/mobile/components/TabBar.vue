<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { useRoute } from 'vue-router'
import { get } from '../../api.js'

const route = useRoute()
const unread = ref(0)
let timer = null

const tabs = [
  { path: '/workbench', icon: 'Monitor', label: '工作台' },
  { path: '/', icon: 'FolderOpened', label: '项目' },
  { path: '/my-tasks', icon: 'Tickets', label: '我的任务' },
  { path: '/notifications', icon: 'Bell', label: '消息' },
  { path: '/me', icon: 'User', label: '我的' }
]

async function load() {
  try {
    const data = await get('/notifications')
    unread.value = data.unread || 0
  } catch { /* 忽略 */ }
}
function onVisible() {
  if (document.visibilityState === 'visible') load()
}

onMounted(() => {
  load()
  timer = setInterval(load, 45000)
  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('pm-notify-changed', load)
})
onBeforeUnmount(() => {
  clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisible)
  window.removeEventListener('pm-notify-changed', load)
})
</script>

<template>
  <nav class="m-tabbar">
    <router-link v-for="t in tabs" :key="t.path" :to="t.path"
                 :class="{ active: t.path === '/' ? route.path === '/' || route.path.startsWith('/project/') : route.path === t.path }">
      <el-icon><component :is="t.icon" /></el-icon>
      <span>{{ t.label }}</span>
      <i v-if="t.path === '/notifications' && unread" class="m-tab-badge">{{ unread > 99 ? '99+' : unread }}</i>
    </router-link>
  </nav>
</template>
