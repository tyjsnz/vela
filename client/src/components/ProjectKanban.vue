<script setup>
import { ref, computed } from 'vue'
import { ElMessage } from 'element-plus'
import { post } from '../api.js'
import { store } from '../store.js'

const props = defineProps({
  tasks: { type: Array, default: () => [] },
  projectOwnerId: { type: Number, default: null },
  readOnly: { type: Boolean, default: false },
  flow: { type: Object, default: null }
})
const emit = defineEmits(['saved', 'open'])

const keyword = ref('')
const ownerFilter = ref('')
const priorityFilter = ref('')
const dragging = ref(null)
const saving = ref(false)
const overKey = ref('')

const DEFAULT_COLUMNS = [
  { key: 'todo', label: '未开始', color: '#909399', visible: true, droppable: true },
  { key: 'in_progress', label: '进行中', color: '#2f6bff', visible: true, droppable: true },
  { key: 'blocked', label: '受阻', color: '#f56c6c', visible: true, droppable: true },
  { key: 'paused', label: '暂停', color: '#E6A23C', visible: true, droppable: true }
]
const STATUS_COLUMNS = computed(() => {
  const flow = props.flow
  const cols = (flow?.columns?.length ? [...flow.columns].sort((a, b) => a.order - b.order) : DEFAULT_COLUMNS)
    .filter(c => c.visible !== false)
    .map(c => ({ key: c.key, label: c.alias || c.label, color: c.color, droppable: c.droppable !== false }))
  return [
    ...cols,
    { key: 'review', label: flow?.systemAliases?.review || '待验收', color: '#b37feb', droppable: false },
    { key: 'done', label: flow?.systemAliases?.done || '已完成', color: '#34c07c', droppable: false }
  ]
})
const PRIORITY = { high: '高', medium: '中', low: '低' }

const leaves = computed(() => {
  const out = []
  const walk = nodes => (nodes || []).forEach(n => {
    if (n.children?.length) walk(n.children)
    else out.push(n)
  })
  walk(props.tasks)
  return out
})

const owners = computed(() => {
  const map = new Map()
  leaves.value.forEach(t => {
    if (t.owner) map.set(t.owner.id, t.owner)
    ;(t.members || []).forEach(m => map.set(m.id, m))
  })
  return [...map.values()]
})

const filtered = computed(() => leaves.value.filter(t => {
  if (keyword.value.trim() && !t.name.toLowerCase().includes(keyword.value.trim().toLowerCase())) return false
  if (ownerFilter.value) {
    const uid = Number(ownerFilter.value)
    if (t.owner_id !== uid && !(t.members || []).some(m => m.id === uid)) return false
  }
  if (priorityFilter.value && t.priority !== priorityFilter.value) return false
  return true
}))

function columnOf(t) {
  if (t.progress >= 100 || t.review_state === 'approved') return 'done'
  if (t.review_state === 'pending') return 'review'
  return t.status || 'todo'
}
const grouped = computed(() => {
  const map = Object.fromEntries(STATUS_COLUMNS.value.map(c => [c.key, []]))
  filtered.value.forEach(t => map[columnOf(t)].push(t))
  return map
})

function canChange(task) {
  if (props.readOnly) return false
  const uid = store.user?.id
  if (!uid) return false
  if (store.user?.role === 'admin') return true
  if (props.projectOwnerId === uid) return true
  if (task.owner_id === uid) return true
  return (task.members || []).some(m => m.id === uid)
}
function isDoneColumn(t) {
  return columnOf(t) === 'done' || columnOf(t) === 'review'
}

function dragStart(e, task) {
  if (!canChange(task) || isDoneColumn(task)) { e.preventDefault(); return }
  dragging.value = task
  e.dataTransfer.effectAllowed = 'move'
  e.dataTransfer.setData('text/plain', String(task.id))
  e.dataTransfer.setData('application/x-task-id', String(task.id))
}
function dragEnd() { dragging.value = null }
function onOver(col) {
  if (col.droppable && dragging.value) overKey.value = col.key
}
function onLeave(col) { if (overKey.value === col.key) overKey.value = '' }

async function drop(e, col) {
  overKey.value = ''
  if (!col.droppable) return
  const id = Number(e.dataTransfer.getData('application/x-task-id') || e.dataTransfer.getData('text/plain'))
  const task = leaves.value.find(t => t.id === id) || dragging.value
  dragging.value = null
  if (!task) return
  if (task.status === col.key) return
  if (!canChange(task)) return ElMessage.warning('只能调整自己负责或参与的任务')
  saving.value = true
  try {
    await post(`/tasks/${task.id}/status`, { status: col.key })
    task.status = col.key
    ElMessage.success(`「${task.name}」已移动到「${col.label}」`)
    emit('saved')
  } catch (err) {
    ElMessage.error(err.message)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="kanban">
    <div class="kanban-toolbar card">
      <div class="left">
        <el-input v-model="keyword" size="small" placeholder="搜索任务" clearable style="width:180px">
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-select v-model="ownerFilter" size="small" placeholder="全部负责人" clearable filterable style="width:130px">
          <el-option v-for="u in owners" :key="u.id" :label="u.name" :value="String(u.id)" />
        </el-select>
        <el-select v-model="priorityFilter" size="small" placeholder="全部优先级" clearable style="width:115px">
          <el-option label="高" value="high" />
          <el-option label="中" value="medium" />
          <el-option label="低" value="low" />
        </el-select>
        <span class="hint">共 {{ filtered.length }} 个叶子任务 · 拖拽卡片调整状态</span>
      </div>
      <div class="hint right-hint">
        <el-icon><InfoFilled /></el-icon>
        待验收 / 已完成列由工时与验收流程决定，不可直接拖入
      </div>
    </div>

    <div class="board" v-loading="saving">
      <div v-for="col in STATUS_COLUMNS" :key="col.key" class="column"
           :class="{ droppable: col.droppable, over: overKey === col.key }"
           @dragover.prevent="onOver(col)" @dragleave="onLeave(col)" @drop.prevent="drop($event, col)">
        <div class="col-head">
          <span class="col-dot" :style="{ background: col.color }"></span>
          <span class="col-name">{{ col.label }}</span>
          <span class="col-count">{{ grouped[col.key].length }}</span>
          <el-icon v-if="!col.droppable" class="lock" title="由验收流程控制"><Lock /></el-icon>
        </div>
        <div class="col-body">
          <div v-for="t in grouped[col.key]" :key="t.id" class="kanban-card" :data-task-id="t.id"
               :class="{ dragging: dragging?.id === t.id, locked: !canChange(t) || !col.droppable }"
               :draggable="canChange(t) && !isDoneColumn(t)"
               @dragstart="dragStart($event, t)" @dragend="dragEnd"
               @click="$emit('open', t)">
            <div class="card-top">
              <span class="card-name" :title="t.name">{{ t.name }}</span>
              <el-tag v-if="t.priority === 'high'" size="small" type="danger" effect="plain">高</el-tag>
            </div>
            <div class="card-meta">
              <span v-if="t.owner" class="owner">
                <span class="avatar" :style="{ background: t.owner.color, width: '18px', height: '18px', fontSize: '10px' }">{{ t.owner.name.slice(0, 1) }}</span>
                {{ t.owner.name }}
              </span>
              <span v-else class="muted">未指派</span>
              <span :class="{ 'danger-text': t.overdue }">{{ t.end_date }}</span>
            </div>
            <div class="pm-progress" style="margin-top:6px">
              <div class="bar"><i :style="{ width: t.progress + '%', background: t.progress >= 100 ? '#34c07c' : col.color }"></i></div>
              <span class="num">{{ t.progress }}%</span>
            </div>
            <div class="card-foot">
              <el-tag v-if="t.critical" size="small" type="danger" effect="plain">关键</el-tag>
              <el-tag v-if="t.overdue" size="small" type="danger" effect="plain">逾期</el-tag>
              <el-tag v-if="t.review_state === 'pending'" size="small" type="warning" effect="plain">待验收</el-tag>
              <span class="hours">{{ t.total_hours ?? 0 }}/{{ t.estimate_hours || 0 }}h</span>
            </div>
          </div>
          <div v-if="!grouped[col.key].length" class="col-empty">{{ col.droppable ? '暂无任务' : '—' }}</div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.kanban { display: flex; flex-direction: column; gap: 12px; }
.kanban-toolbar { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
.kanban-toolbar .left { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.hint { font-size: 11.5px; color: #9aa5b8; }
.right-hint { display: flex; align-items: center; gap: 4px; }
.board { display: grid; grid-template-columns: repeat(6, minmax(180px, 1fr)); gap: 10px; align-items: start; overflow-x: auto; padding-bottom: 8px; }
.column { background: #f7f9fc; border: 1px solid #eef0f5; border-radius: 10px; min-height: 320px; transition: background .15s, border-color .15s; }
.column.droppable.over { background: #eef4ff; border-color: #b9cdfb; }
.col-head { display: flex; align-items: center; gap: 7px; padding: 10px 12px; border-bottom: 1px solid #eef0f5; }
.col-dot { width: 8px; height: 8px; border-radius: 50%; }
.col-name { font-size: 13px; font-weight: 600; color: #1f2d3d; }
.col-count { font-size: 11px; color: #9aa5b8; background: #fff; border: 1px solid #e6eaf1; border-radius: 999px; padding: 0 7px; }
.lock { margin-left: auto; color: #c0c8d6; }
.col-body { padding: 9px; display: flex; flex-direction: column; gap: 8px; max-height: 620px; overflow: auto; }
.kanban-card { background: #fff; border: 1px solid #e8edf6; border-radius: 9px; padding: 10px 11px; cursor: pointer; box-shadow: 0 1px 2px rgba(31,45,61,.03); }
.kanban-card:hover { border-color: #b9cdfb; box-shadow: 0 3px 10px rgba(47,107,255,.08); }
.kanban-card.dragging { opacity: .45; }
.kanban-card.locked { cursor: default; }
.kanban-card.locked:hover { border-color: #e8edf6; box-shadow: none; }
.card-top { display: flex; align-items: flex-start; gap: 6px; }
.card-name { font-size: 12.5px; color: #1f2d3d; line-height: 1.5; flex: 1; word-break: break-word; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.card-meta { display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-top: 7px; font-size: 11px; color: #9aa5b8; }
.owner { display: flex; align-items: center; gap: 4px; color: #6b778c; }
.muted { color: #c0c8d6; }
.danger-text { color: #f56c6c; }
.card-foot { display: flex; align-items: center; gap: 4px; margin-top: 7px; flex-wrap: wrap; }
.hours { margin-left: auto; font-size: 10.5px; color: #9aa5b8; }
.col-empty { text-align: center; font-size: 11.5px; color: #c0c8d6; padding: 18px 0; }
@media (max-width: 1280px) { .board { grid-template-columns: repeat(3, minmax(200px, 1fr)); } }
</style>
