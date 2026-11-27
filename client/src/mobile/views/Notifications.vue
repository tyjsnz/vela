<script setup>
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { get, post } from '../../api.js'
import { notificationTarget } from '../../notify.js'

const router = useRouter()
const list = ref([])
const unread = ref(0)
const loading = ref(false)

const TYPE = {
  remind: { icon: 'Bell', cls: '' },
  overdue: { icon: 'WarningFilled', cls: 'red' },
  issue: { icon: 'ChatDotRound', cls: 'orange' },
  mention: { icon: 'ChatLineRound', cls: 'green' },
  comment: { icon: 'ChatDotRound', cls: 'gray' }
}

async function load() {
  loading.value = true
  try {
    const data = await get('/notifications')
    list.value = data.list || []
    unread.value = data.unread || 0
  } catch (e) { ElMessage.error(e.message) } finally { loading.value = false }
}
async function readAll() {
  try {
    await post('/notifications/read')
    list.value.forEach(n => { n.is_read = 1 })
    unread.value = 0
    ElMessage.success('已全部标为已读')
  } catch (e) { ElMessage.error(e.message) }
}
async function open(n) {
  if (!n.is_read) {
    try { await post('/notifications/read', { ids: [n.id] }); n.is_read = 1; unread.value = Math.max(0, unread.value - 1) } catch { /* 忽略 */ }
  }
  const target = notificationTarget(n)
  router.push(target)
}
function fmt(t) {
  if (!t) return ''
  const d = new Date(String(t).replace(' ', 'T'))
  const diff = (Date.now() - d.getTime()) / 1000
  if (diff < 60) return '刚刚'
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`
  if (diff < 604800) return `${Math.floor(diff / 86400)} 天前`
  return `${d.getMonth() + 1}-${d.getDate()}`
}

onMounted(load)
</script>

<template>
  <div v-loading="loading">
    <div style="display:flex;align-items:center;justify-content:space-between;margin:2px 2px 12px">
      <div class="m-muted">{{ unread ? `${unread} 条未读消息` : '全部消息已读' }}</div>
      <el-button v-if="unread" size="small" @click="readAll">全部已读</el-button>
    </div>

    <div class="m-list">
      <div v-for="n in list" :key="n.id" class="m-item tap" :style="{ background: n.is_read ? '#fff' : '#f6f9ff' }" @click="open(n)">
        <div class="m-row" style="align-items:flex-start;gap:9px">
          <span class="m-tag" :class="TYPE[n.type]?.cls || ''" style="width:24px;height:24px;padding:0;justify-content:center;border-radius:7px">
            <el-icon><component :is="TYPE[n.type]?.icon || 'Bell'" /></el-icon>
          </span>
          <div class="grow">
            <div style="font-size:13px;line-height:1.6" :style="{ fontWeight: n.is_read ? 400 : 600 }">{{ n.message }}</div>
            <div class="m-tiny" style="margin-top:6px">{{ n.from_name || '系统' }} · {{ fmt(n.created_at) }}</div>
          </div>
          <i v-if="!n.is_read" style="width:7px;height:7px;background:#f56c6c;border-radius:50%;flex-shrink:0;margin-top:6px" />
        </div>
      </div>
      <div v-if="!list.length && !loading" class="m-empty">
        <el-icon><Bell /></el-icon>暂无消息
      </div>
    </div>
  </div>
</template>
