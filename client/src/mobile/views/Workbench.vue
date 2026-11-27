<script setup>
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { get } from '../../api.js'
import { store } from '../../store.js'

const router = useRouter()
const data = ref(null)
const loading = ref(false)

async function load() {
  loading.value = true
  try { data.value = await get('/workbench') } finally { loading.value = false }
}
function openTask(t) {
  router.push({ path: `/project/${t.project_id}`, query: { tab: 'tasks', task: String(t.id) } })
}
function openTimesheets(p) {
  router.push({ path: `/project/${p.project_id}`, query: { tab: 'timesheets' } })
}

const stats = computed(() => {
  const s = data.value?.summary || {}
  return [
    { label: '待我验收', value: s.pending_review || 0, color: s.pending_review ? '#E6A23C' : '#34c07c' },
    { label: '待审工时', value: s.pending_timesheets || 0, color: s.pending_timesheets ? '#E6A23C' : '#34c07c' },
    { label: '我的逾期', value: s.my_overdue || 0, color: s.my_overdue ? '#f56c6c' : '#34c07c' },
    { label: '今日未上报', value: s.unreported_today || 0, color: s.unreported_today ? '#E6A23C' : '#34c07c' },
    { label: '7 天内到期', value: s.due_soon || 0, color: '#2f6bff' },
    { label: '涉及项目', value: (data.value?.pending_timesheets || []).length, color: '#2f6bff' }
  ]
})

const groups = computed(() => data.value ? [
  { title: '待我验收', key: 'pending_review', action: '去验收', color: 'orange' },
  { title: '我的逾期', key: 'my_overdue', action: '去处理', color: 'red' },
  { title: '今日未上报', key: 'unreported_today', action: '去填报', color: 'blue' },
  { title: '7 天内到期', key: 'due_soon', action: '查看', color: 'gray' }
] : [])

onMounted(load)
</script>

<template>
  <div v-loading="loading">
    <div style="display:flex;align-items:center;justify-content:space-between;margin:2px 2px 12px">
      <div>
        <div style="font-size:17px;font-weight:650">{{ store.user?.name }}，你好</div>
        <div class="m-tiny" style="margin-top:3px">{{ data?.date || '' }} · 今日待办一览</div>
      </div>
      <el-button size="small" @click="load"><el-icon><Refresh /></el-icon>刷新</el-button>
    </div>

    <template v-if="data">
      <div class="m-stat-grid">
        <div v-for="s in stats" :key="s.label" class="m-stat">
          <div class="label">{{ s.label }}</div>
          <div class="value" :style="{ color: s.color }">{{ s.value }}<small>项</small></div>
        </div>
      </div>

      <div v-if="data.pending_timesheets.length" class="m-section-title">
        <span>待审工时</span><span class="more" @click="openTimesheets(data.pending_timesheets[0])">查看</span>
      </div>
      <div v-if="data.pending_timesheets.length" class="m-card tight">
        <div v-for="p in data.pending_timesheets" :key="p.project_id" class="m-row" @click="openTimesheets(p)">
          <div class="grow">
            <div class="m-ellipsis" style="font-size:13px;font-weight:600">{{ p.project_name }}</div>
            <div class="m-tiny" style="margin-top:3px">{{ p.count }} 条 · {{ p.hours }}h</div>
          </div>
          <el-icon><ArrowRight /></el-icon>
        </div>
      </div>

      <template v-for="g in groups" :key="g.key">
        <div class="m-section-title"><span>{{ g.title }}</span><span class="m-tiny">{{ data[g.key].length }}</span></div>
        <div v-if="!data[g.key].length" class="m-card m-empty" style="padding:22px">暂无事项</div>
        <div v-else class="m-list">
          <div v-for="t in data[g.key]" :key="g.key + t.id" class="m-item tap" @click="openTask(t)">
            <div class="m-ellipsis" style="font-size:13.5px;font-weight:600">{{ t.name }}</div>
            <div class="sub">{{ t.project_name }} · 负责人 {{ t.owner_name || '未指派' }} · 截止 {{ t.end_date }}</div>
            <div class="meta">
              <span class="m-tag" :class="g.color">{{ g.action }}</span>
              <span v-if="t.days_overdue" class="m-tag red">逾期 {{ t.days_overdue }} 天</span>
              <span class="m-tiny">进度 {{ t.progress }}%</span>
            </div>
          </div>
        </div>
      </template>
    </template>
    <div v-else-if="!loading" class="m-empty">暂无数据</div>
  </div>
</template>
