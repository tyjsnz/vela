<script setup>
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { get, post } from '../../api.js'
import { store } from '../../store.js'
import TaskSheet from '../components/TaskSheet.vue'
import ReportSheet from '../components/ReportSheet.vue'

const router = useRouter()
const groups = ref([])
const todayLogs = ref([])
const loading = ref(false)
const filter = ref('all')

const sheetOpen = ref(false)
const reportOpen = ref(false)
const currentTask = ref(null)

const allTasks = computed(() => groups.value.flatMap(g => (g.my_tasks || []).map(t => ({ ...t, project_name: g.project?.name, project_id: g.project?.id }))))
const summary = computed(() => ({
  total: allTasks.value.length,
  done: allTasks.value.filter(t => t.progress >= 100).length,
  overdue: allTasks.value.filter(t => t.overdue).length,
  hours: Math.round(todayLogs.value.reduce((s, l) => s + (l.hours || 0), 0) * 10) / 10
}))
const visibleGroups = computed(() => {
  return groups.value.map(g => ({
    ...g,
    my_tasks: (g.my_tasks || []).filter(t => {
      if (filter.value === 'active') return t.progress < 100
      if (filter.value === 'overdue') return t.overdue
      if (filter.value === 'done') return t.progress >= 100
      return true
    })
  })).filter(g => g.my_tasks.length)
})

async function load() {
  loading.value = true
  try {
    const [g, logs] = await Promise.all([get('/me/tasks'), get('/me/daily/me')])
    groups.value = g
    todayLogs.value = logs || []
  } catch (e) { ElMessage.error(e.message) } finally { loading.value = false }
}
function openTask(t) {
  currentTask.value = t
  sheetOpen.value = true
}
function openReport(t) {
  currentTask.value = t
  reportOpen.value = true
}
async function changeStatus(t, status) {
  try {
    const res = await post(`/tasks/${t.id}/status`, { status })
    ElMessage.success(res.message || '状态已更新')
    t.status = status
  } catch (e) { ElMessage.error(e.message); load() }
}
function goProject(p) {
  router.push(`/project/${p.project?.id || p.id}`)
}
const statusTag = t => {
  if (t.progress >= 100) return { text: '已完成', cls: 'green' }
  if (t.overdue) return { text: '逾期', cls: 'red' }
  return { text: { todo: '未开始', in_progress: '进行中', blocked: '受阻', paused: '暂停' }[t.status] || t.status, cls: t.status === 'blocked' ? 'red' : '' }
}

onMounted(load)
</script>

<template>
  <div v-loading="loading">
    <div class="m-stat-grid" style="margin-bottom:12px">
      <div class="m-stat"><div class="label">我的任务</div><div class="value">{{ summary.total }}<small>项</small></div></div>
      <div class="m-stat"><div class="label">已完成</div><div class="value" style="color:#34c07c">{{ summary.done }}<small>项</small></div></div>
      <div class="m-stat"><div class="label">逾期</div><div class="value" :style="{ color: summary.overdue ? '#f56c6c' : '#34c07c' }">{{ summary.overdue }}<small>项</small></div></div>
      <div class="m-stat"><div class="label">今日已填报</div><div class="value" :style="{ color: summary.hours ? '#2f6bff' : '#9aa5b8' }">{{ summary.hours }}<small>h</small></div></div>
    </div>

    <div class="m-chips">
      <button v-for="f in [{v:'all',l:'全部'},{v:'active',l:'进行中'},{v:'overdue',l:'逾期'},{v:'done',l:'已完成'}]" :key="f.v"
              class="m-chip" :class="{ active: filter === f.v }" @click="filter = f.v">{{ f.l }}</button>
    </div>

    <template v-for="g in visibleGroups" :key="g.project?.id">
      <div class="m-section-title">
        <span class="m-ellipsis" style="max-width:70%" @click="goProject(g)">{{ g.project?.name }}</span>
        <span class="more" @click="goProject(g)">进项目</span>
      </div>
      <div class="m-list">
        <div v-for="t in g.my_tasks" :key="t.id" class="m-item tap" @click="openTask(t)">
          <div class="m-row" style="align-items:flex-start">
            <div class="grow">
              <div class="m-ellipsis" style="font-size:13.5px;font-weight:600">{{ t.name }}</div>
              <div class="m-tiny" style="margin-top:4px">
                {{ t.owner_id === store.user?.id ? '我负责' : '我参与' }} · 截止 {{ t.end_date }} · {{ t.total_hours || 0 }}h
              </div>
            </div>
            <span class="m-tag" :class="statusTag(t).cls">{{ statusTag(t).text }}</span>
          </div>
          <div class="m-row" style="margin-top:10px;gap:8px">
            <div class="m-progress"><i :style="{ width: t.progress + '%' }" /></div>
            <span class="m-tiny" style="min-width:34px;text-align:right">{{ t.progress }}%</span>
          </div>
          <div class="m-row" style="margin-top:10px;gap:8px" @click.stop>
            <el-button v-if="t.is_leaf && t.progress < 100 && !['pending','approved'].includes(t.review_state)"
                       size="small" type="primary" plain @click="openReport(t)">今日上报</el-button>
            <el-select v-if="t.is_leaf && t.progress < 100 && !['pending','approved'].includes(t.review_state)"
                       :model-value="t.status" size="small" placeholder="状态" style="width:104px"
                       @change="v => changeStatus(t, v)">
              <el-option v-for="s in [{v:'todo',l:'未开始'},{v:'in_progress',l:'进行中'},{v:'blocked',l:'受阻'},{v:'paused',l:'暂停'}]" :key="s.v" :label="s.l" :value="s.v" />
            </el-select>
            <span v-if="t.open_issues" class="m-tag red">{{ t.open_issues }} 缺陷</span>
          </div>
        </div>
      </div>
    </template>
    <div v-if="!visibleGroups.length && !loading" class="m-empty">
      <el-icon><Tickets /></el-icon>暂无任务
    </div>

    <TaskSheet v-model="sheetOpen" :task-id="currentTask?.id" :project-id="currentTask?.project_id" @saved="load" />
    <ReportSheet v-model="reportOpen" :task="currentTask" @saved="load" />
  </div>
</template>
