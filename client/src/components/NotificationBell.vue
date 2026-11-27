<script setup>
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { get, post } from '../api.js'

const router = useRouter()
const list = ref([])
const unread = ref(0)
const loading = ref(false)

async function load() {
  try {
    const data = await get('/notifications')
    list.value = data.list
    unread.value = data.unread
  } catch { /* 忽略 */ }
}

async function open() {
  if (!unread.value) return
  await post('/notifications/read')
  unread.value = 0
}

function go(n) {
  open()
  if (n.project_id) router.push(`/project/${n.project_id}`)
}

function fmt(t) {
  if (!t) return ''
  const d = new Date(t.replace(' ', 'T'))
  const diff = (Date.now() - d.getTime()) / 1000
  if (diff < 60) return '刚刚'
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)} 天前`
  return `${d.getMonth() + 1}-${d.getDate()}`
}

const typeIcon = { remind: 'Bell', overdue: 'WarningFilled', issue: 'ChatDotRound', mention: 'ChatLineRound', comment: 'ChatDotRound' }
const typeColor = { remind: '#2f6bff', overdue: '#f56c6c', issue: '#E6A23C', mention: '#34c07c', comment: '#909399' }

onMounted(load)
defineExpose({ reload: load })
</script>

<template>
  <el-dropdown trigger="click" placement="bottom-end" @visible-change="v => v && load()" @command="go">
    <span :class="{ 'notif-dot': unread > 0 }" style="display:flex;align-items:center;cursor:pointer;color:#6b778c">
      <el-icon :size="19"><Bell /></el-icon>
      <el-badge v-if="unread" :value="unread" :max="99" style="margin-left:-6px;margin-top:-12px" />
    </span>
    <template #dropdown>
      <el-dropdown-menu style="width:340px;padding:0">
        <div style="padding:11px 15px;border-bottom:1px solid #eef0f5;display:flex;justify-content:space-between;align-items:center">
          <b style="font-size:13px">消息提醒</b>
          <el-button link type="primary" size="small" @click.stop="post('/notifications/read').then(load)">全部已读</el-button>
        </div>
        <div style="max-height:380px;overflow:auto">
          <div
            v-for="n in list" :key="n.id"
            style="padding:11px 15px;border-bottom:1px solid #f5f6fa;cursor:pointer;display:flex;gap:10px"
            :style="{ background: n.is_read ? '#fff' : '#f6f9ff' }"
            @click.stop="go(n)"
          >
            <el-icon :size="15" :style="{ color: typeColor[n.type], marginTop: '2px' }">
              <component :is="typeIcon[n.type] || 'Bell'" />
            </el-icon>
            <div style="flex:1;min-width:0">
              <div style="font-size:12.5px;line-height:1.5" :style="{ fontWeight: n.is_read ? 400 : 600 }">{{ n.message }}</div>
              <div style="font-size:11px;color:#9aa5b8;margin-top:3px">
                {{ n.from_name || '系统' }} · {{ fmt(n.created_at) }}
              </div>
            </div>
          </div>
          <div v-if="!list.length" class="empty" style="padding:26px 0">暂无消息</div>
        </div>
      </el-dropdown-menu>
    </template>
  </el-dropdown>
</template>
