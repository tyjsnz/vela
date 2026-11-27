<script setup>
import { ref, computed, watch, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import dayjs from 'dayjs'
import { get, post } from '../../api.js'
import { store } from '../../store.js'
import TaskSheet from '../components/TaskSheet.vue'

const route = useRoute()
const router = useRouter()
const projectId = computed(() => route.params.id)
const loading = ref(false)
const project = ref(null)
const tree = ref([])
const tab = ref('tasks')
const users = ref([])
const timesheets = ref(null)

const sheetOpen = ref(false)
const currentTask = ref(null)
const createOpen = ref(false)
const creating = ref(false)
const form = ref({ name: '', owner_id: null, start_date: dayjs().format('YYYY-MM-DD'), end_date: dayjs().add(7, 'day').format('YYYY-MM-DD'), estimate_hours: 8, priority: 'medium' })

const tabs = [
  { key: 'tasks', label: '任务' },
  { key: 'kanban', label: '看板' },
  { key: 'issues', label: '缺陷' },
  { key: 'timesheets', label: '工时' }
]

const ST = {
  todo: { text: '未开始', cls: 'gray' },
  in_progress: { text: '进行中', cls: '' },
  blocked: { text: '受阻', cls: 'red' },
  paused: { text: '暂停', cls: 'orange' },
  done: { text: '已完成', cls: 'green' }
}
const KANBAN = [
  { key: 'todo', label: '未开始', color: '#9aa5b8' },
  { key: 'in_progress', label: '进行中', color: '#2f6bff' },
  { key: 'blocked', label: '受阻', color: '#f56c6c' },
  { key: 'paused', label: '暂停', color: '#E6A23C' },
  { key: 'review', label: '待验收', color: '#b37feb' },
  { key: 'done', label: '已完成', color: '#34c07c' }
]

const flatTasks = computed(() => {
  const out = []
  const walk = (nodes, depth = 0) => (nodes || []).forEach(n => {
    out.push({ ...n, _depth: depth })
    walk(n.children, depth + 1)
  })
  walk(tree.value)
  return out
})
const leaves = computed(() => flatTasks.value.filter(t => t.is_leaf || !t.children?.length))
const issueTasks = computed(() => flatTasks.value.filter(t => t.open_issues > 0))
const kanbanGrouped = computed(() => {
  const map = Object.fromEntries(KANBAN.map(c => [c.key, []]))
  leaves.value.forEach(t => {
    let key = t.status || 'todo'
    if (t.progress >= 100 || t.review_state === 'approved') key = 'done'
    else if (t.review_state === 'pending') key = 'review'
    ;(map[key] || map.todo).push(t)
  })
  return map
})

const canCreate = computed(() => {
  const u = store.user
  if (!u || project.value?.read_only) return false
  return ['admin', 'manager'].includes(u.role) || project.value?.owner_id === u.id
})
const canApprove = computed(() => {
  const u = store.user
  if (!u) return false
  return ['admin', 'manager'].includes(u.role) || project.value?.owner_id === u.id
})
const myLogs = ref([])

async function load() {
  loading.value = true
  try {
    const [p, t] = await Promise.all([
      get(`/projects/${projectId.value}`),
      get(`/projects/${projectId.value}/tasks`)
    ])
    project.value = p
    tree.value = t.tree || []
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    loading.value = false
  }
  if (route.query.tab) tab.value = route.query.tab
  if (route.query.task) openTask(Number(route.query.task))
  if (tab.value === 'timesheets') loadTimesheets()
}
async function loadTimesheets() {
  if (!canApprove.value) {
    try { myLogs.value = await get('/me/daily/me') } catch { /* 忽略 */ }
    return
  }
  try { timesheets.value = await get(`/projects/${projectId.value}/timesheets?approval=pending`) }
  catch (e) { ElMessage.error(e.message) }
}
watch(tab, v => {
  if (v === 'timesheets' && !timesheets.value && !myLogs.value.length) loadTimesheets()
})

function openTask(id) {
  const t = flatTasks.value.find(x => x.id === id)
  if (!t) return
  currentTask.value = t
  sheetOpen.value = true
}
function statusOf(t) {
  if (t.progress >= 100 || t.review_state === 'approved') return { text: '已完成', cls: 'green' }
  if (t.review_state === 'pending') return { text: '待验收', cls: 'purple' }
  return ST[t.status] || { text: t.status || '未开始', cls: 'gray' }
}
async function openCreate() {
  form.value = {
    name: '', owner_id: null,
    start_date: dayjs().format('YYYY-MM-DD'),
    end_date: dayjs().add(7, 'day').format('YYYY-MM-DD'),
    estimate_hours: 8, priority: 'medium'
  }
  try { users.value = await get('/users/options') } catch { users.value = [] }
  createOpen.value = true
}
async function submitCreate() {
  if (!form.value.name.trim()) return ElMessage.warning('请输入任务名称')
  creating.value = true
  try {
    await post(`/projects/${projectId.value}/tasks`, {
      ...form.value,
      owner_id: form.value.owner_id || null,
      estimate_hours: Number(form.value.estimate_hours) || 0
    })
    ElMessage.success('任务已创建')
    createOpen.value = false
    await load()
  } catch (e) { ElMessage.error(e.message) } finally { creating.value = false }
}
async function reviewLog(log, approve) {
  try {
    await post(`/timesheets/${log.id}/review`, { approve, comment: '' })
    ElMessage.success(approve ? '已通过' : '已驳回')
    await loadTimesheets()
  } catch (e) { ElMessage.error(e.message) }
}

onMounted(load)
</script>

<template>
  <div v-loading="loading">
    <template v-if="project">
      <div class="m-card">
        <div class="m-row" style="align-items:flex-start">
          <div class="grow">
            <div style="font-size:15px;font-weight:650;line-height:1.4">{{ project.name }}</div>
            <div class="m-tiny" style="margin-top:4px">{{ project.code }} · {{ project.lifecycle_label || '' }}</div>
          </div>
          <span class="m-tag" :class="project.status === 'completed' ? 'green' : ''">
            {{ project.status === 'completed' ? '已完成' : project.read_only ? '只读' : '进行中' }}
          </span>
        </div>
        <div class="m-row" style="margin-top:12px;gap:9px">
          <div class="m-progress"><i :style="{ width: project.progress + '%' }" /></div>
          <span style="font-size:13px;font-weight:700;color:#2f6bff;min-width:40px;text-align:right">{{ project.progress }}%</span>
        </div>
        <div class="m-tiny" style="margin-top:9px;line-height:1.8">
          负责人 {{ project.owner_name || '未指派' }} · {{ project.start_date }} ~ {{ project.end_date }}<br />
          {{ project.done_tasks }}/{{ project.total_tasks }} 任务完成
          <span v-if="project.overdue_tasks" style="color:#f56c6c"> · {{ project.overdue_tasks }} 项逾期</span>
          <span v-if="project.open_issues" style="color:#E6A23C"> · {{ project.open_issues }} 个缺陷</span>
        </div>
      </div>

      <div class="m-tabs-scroll">
        <button v-for="t in tabs" :key="t.key" :class="{ active: tab === t.key }" @click="tab = t.key">{{ t.label }}</button>
      </div>

      <!-- 任务 -->
      <div v-if="tab === 'tasks'" class="m-list">
        <div v-for="t in flatTasks" :key="t.id" class="m-item tap"
             :style="{ marginLeft: Math.min(t._depth, 3) * 10 + 'px' }" @click="openTask(t.id)">
          <div class="m-row" style="align-items:flex-start;gap:7px">
            <el-icon v-if="t.children?.length" style="color:#9aa5b8;margin-top:2px"><FolderOpened /></el-icon>
            <div class="grow">
              <div class="m-ellipsis" style="font-size:13.5px;font-weight:600">{{ t.name }}</div>
              <div class="m-tiny" style="margin-top:4px">
                {{ t.owner?.name || '未指派' }} · 截止 {{ t.end_date }} · {{ t.total_hours || 0 }}h
              </div>
            </div>
            <span class="m-tag" :class="statusOf(t).cls">{{ statusOf(t).text }}</span>
          </div>
          <div class="m-row" style="margin-top:10px;gap:8px">
            <div class="m-progress"><i :style="{ width: t.progress + '%' }" /></div>
            <span class="m-tiny" style="min-width:34px;text-align:right">{{ t.progress }}%</span>
          </div>
          <div v-if="t.open_issues" class="meta"><span class="m-tag red">{{ t.open_issues }} 个缺陷</span></div>
        </div>
        <div v-if="!flatTasks.length" class="m-empty">暂无任务</div>
      </div>

      <!-- 看板 -->
      <div v-if="tab === 'kanban'" class="m-kanban">
        <div v-for="c in KANBAN" :key="c.key" class="m-kanban-col">
          <div class="m-kanban-head"><i :style="{ background: c.color }" />{{ c.label }}<span class="n">{{ kanbanGrouped[c.key].length }}</span></div>
          <div class="m-list" style="gap:8px">
            <div v-for="t in kanbanGrouped[c.key]" :key="t.id" class="m-item tap" style="padding:10px 11px" @click="openTask(t.id)">
              <div style="font-size:12.5px;font-weight:600;line-height:1.5">{{ t.name }}</div>
              <div class="m-tiny" style="margin-top:6px">{{ t.owner?.name || '未指派' }} · {{ t.end_date }}</div>
              <div class="m-progress" style="margin-top:8px"><i :style="{ width: t.progress + '%' }" /></div>
            </div>
            <div v-if="!kanbanGrouped[c.key].length" class="m-tiny" style="padding:14px;text-align:center">空</div>
          </div>
        </div>
      </div>

      <!-- 缺陷 -->
      <div v-if="tab === 'issues'" class="m-list">
        <div v-for="t in issueTasks" :key="t.id" class="m-item tap" @click="openTask(t.id)">
          <div class="m-row">
            <span class="m-tag red">{{ t.open_issues }} 个待处理</span>
            <span class="m-tiny">{{ t.owner?.name || '未指派' }}</span>
          </div>
          <div style="font-size:13.5px;font-weight:600;margin-top:8px">{{ t.name }}</div>
          <div class="m-tiny" style="margin-top:4px">截止 {{ t.end_date }} · 进度 {{ t.progress }}%</div>
        </div>
        <div v-if="!issueTasks.length" class="m-empty">
          <el-icon><CircleCheck /></el-icon>暂无待处理缺陷
        </div>
      </div>

      <!-- 工时 -->
      <div v-if="tab === 'timesheets'">
        <template v-if="canApprove">
          <div v-if="!timesheets?.list?.length" class="m-empty">暂无待审批工时</div>
          <div v-for="l in timesheets?.list || []" :key="l.id" class="m-item">
            <div class="m-row">
              <span class="m-tag">{{ l.user_name }}</span>
              <span class="m-tiny">{{ l.date }}</span>
              <span style="margin-left:auto;font-weight:650">{{ l.hours }}h</span>
            </div>
            <div style="font-size:13px;margin-top:7px">{{ l.task_name }}</div>
            <div v-if="l.note" class="m-tiny" style="margin-top:4px">{{ l.note }}</div>
            <div class="m-form-actions" style="margin-top:10px">
              <el-button size="small" @click="reviewLog(l, false)">驳回</el-button>
              <el-button size="small" type="primary" @click="reviewLog(l, true)">通过</el-button>
            </div>
          </div>
        </template>
        <template v-else>
          <div class="m-section-title">我的今日上报</div>
          <div v-if="!myLogs.length" class="m-empty">今天还没有上报工时</div>
          <div v-for="l in myLogs" :key="l.id" class="m-item">
            <div class="m-row"><span class="m-tag">{{ l.hours }}h</span><span class="m-tiny">{{ l.task_name }}</span></div>
            <div v-if="l.note" class="m-tiny" style="margin-top:6px">{{ l.note }}</div>
          </div>
        </template>
      </div>
    </template>

    <button v-if="canCreate" class="m-fab" @click="openCreate"><el-icon><Plus /></el-icon></button>

    <TaskSheet v-model="sheetOpen" :task-id="currentTask?.id" :project-id="projectId" @saved="load" />

    <el-drawer v-model="createOpen" title="新建任务" direction="btt" size="80%">
      <div class="m-form-row">
        <label>任务名称</label>
        <el-input v-model="form.name" placeholder="请输入任务名称" maxlength="100" />
      </div>
      <div class="m-form-row">
        <label>负责人</label>
        <el-select v-model="form.owner_id" clearable placeholder="请选择负责人" style="width:100%">
          <el-option v-for="u in users" :key="u.id" :label="u.name" :value="u.id" />
        </el-select>
      </div>
      <div class="m-row" style="gap:10px">
        <div class="grow m-form-row"><label>开始日期</label><el-date-picker v-model="form.start_date" type="date" value-format="YYYY-MM-DD" style="width:100%" /></div>
        <div class="grow m-form-row"><label>结束日期</label><el-date-picker v-model="form.end_date" type="date" value-format="YYYY-MM-DD" style="width:100%" /></div>
      </div>
      <div class="m-form-row">
        <label>预估工时（小时）</label>
        <el-input-number v-model="form.estimate_hours" :min="0" :max="9999" :step="1" style="width:150px" />
      </div>
      <div class="m-form-row">
        <label>优先级</label>
        <el-radio-group v-model="form.priority" size="small">
          <el-radio-button value="high">高</el-radio-button>
          <el-radio-button value="medium">中</el-radio-button>
          <el-radio-button value="low">低</el-radio-button>
        </el-radio-group>
      </div>
      <div class="m-form-actions">
        <el-button @click="createOpen = false">取消</el-button>
        <el-button type="primary" :loading="creating" @click="submitCreate">创建任务</el-button>
      </div>
    </el-drawer>
  </div>
</template>
