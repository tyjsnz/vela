<script setup>
import { ref, watch } from 'vue'
import dayjs from 'dayjs'
import { ElMessage } from 'element-plus'
import { get, post, put } from '../api.js'

const props = defineProps({
  modelValue: Boolean,
  task: Object
})
const emit = defineEmits(['update:modelValue', 'saved'])

const issues = ref([])
const users = ref([])
const loading = ref(false)
const adding = ref(false)
const editingId = ref(null)
const form = ref({
  content: '', impact: '', severity: 'normal', priority: 'medium', assignee_id: null, due_date: ''
})

const STATUS = {
  open: { label: '待处理', type: 'danger' },
  in_progress: { label: '处理中', type: 'warning' },
  resolved: { label: '待验证', type: 'primary' },
  closed: { label: '已关闭', type: 'success' },
  rejected: { label: '已拒绝', type: 'info' }
}
const SEVERITY = {
  critical: { label: '致命', type: 'danger' },
  major: { label: '严重', type: 'warning' },
  normal: { label: '一般', type: 'info' },
  minor: { label: '建议', type: 'info' }
}
const PRIORITY = {
  high: { label: '高', type: 'danger' },
  medium: { label: '中', type: 'warning' },
  low: { label: '低', type: 'info' }
}

async function load() {
  if (!props.task?.id) return
  loading.value = true
  try {
    const [data, opts] = await Promise.all([
      get(`/tasks/${props.task.id}`),
      users.value.length ? Promise.resolve(users.value) : get('/users/options')
    ])
    issues.value = data.issues || []
    users.value = opts || []
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    loading.value = false
  }
}

watch(() => props.modelValue, v => {
  if (v) {
    form.value = { content: '', impact: '', severity: 'normal', priority: 'medium', assignee_id: null, due_date: '' }
    editingId.value = null
    load()
  }
})

function resetForm() {
  form.value = { content: '', impact: '', severity: 'normal', priority: 'medium', assignee_id: null, due_date: '' }
  editingId.value = null
}

function startEdit(i) {
  editingId.value = i.id
  form.value = {
    content: i.content || '', impact: i.impact || '', severity: i.severity || 'normal',
    priority: i.priority || 'medium', assignee_id: i.assignee_id || null, due_date: i.due_date || ''
  }
}

async function save() {
  if (!form.value.content.trim()) return ElMessage.warning('请描述缺陷/问题')
  if (editingId.value) {
    await update({ id: editingId.value }, { ...form.value })
    resetForm()
    return
  }
  await add()
}

async function add() {
  if (!form.value.content.trim()) return ElMessage.warning('请描述缺陷/问题')
  adding.value = true
  try {
    await post(`/tasks/${props.task.id}/issues`, form.value)
    ElMessage.success('缺陷已登记，已通知处理人与负责人')
    resetForm()
    await load()
    emit('saved')
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    adding.value = false
  }
}

async function update(issue, payload) {
  try {
    await put(`/issues/${issue.id}`, payload)
    ElMessage.success('缺陷已更新')
    await load()
    emit('saved')
  } catch (e) {
    ElMessage.error(e.message)
  }
}

function actionsOf(i) {
  if (i.status === 'open') return [{ label: '开始处理', status: 'in_progress', type: 'primary' }, { label: '拒绝', status: 'rejected' }]
  if (i.status === 'in_progress') return [{ label: '提交验证', status: 'resolved', type: 'primary' }]
  if (i.status === 'resolved') return [{ label: '关闭', status: 'closed', type: 'success' }, { label: '重新打开', status: 'in_progress' }]
  return [{ label: '重新打开', status: 'open' }]
}

function time(t) {
  if (!t) return ''
  const d = new Date(String(t).replace(' ', 'T'))
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
const today = () => dayjs().format('YYYY-MM-DD')
</script>

<template>
  <el-drawer
    :model-value="modelValue" title="缺陷 / 问题记录" size="560px"
    @update:model-value="v => emit('update:modelValue', v)"
  >
    <div v-if="task" style="display:flex;flex-direction:column;height:100%">
      <div style="background:#f6f9ff;border-radius:8px;padding:12px 14px;margin-bottom:14px">
        <div style="font-weight:600;margin-bottom:3px">{{ task.name }}</div>
        <div style="font-size:12px;color:var(--pm-text-2)">
          负责人 {{ task.owner?.name || '未指派' }} · 进度 {{ task.progress }}% · 计划截止 {{ task.end_date }}
        </div>
      </div>

      <div style="flex:1;overflow:auto">
        <el-empty v-if="!issues.length && !loading" description="暂无缺陷记录" :image-size="70" />
        <div v-for="i in issues" :key="i.id" class="issue-card" :class="{ closed: ['closed', 'rejected'].includes(i.status) }">
          <div class="issue-head">
            <div class="issue-title">{{ i.content }}</div>
            <el-tag :type="STATUS[i.status]?.type || 'info'" size="small" style="flex-shrink:0">
              {{ STATUS[i.status]?.label || i.status }}
            </el-tag>
          </div>
          <div class="issue-tags">
            <el-tag size="small" :type="SEVERITY[i.severity]?.type || 'info'" effect="plain">{{ SEVERITY[i.severity]?.label || '一般' }}</el-tag>
            <el-tag size="small" :type="PRIORITY[i.priority]?.type || 'info'" effect="plain">优先级 {{ PRIORITY[i.priority]?.label || '中' }}</el-tag>
            <span v-if="i.assignee_name" class="issue-assignee">
              <span class="avatar" :style="{ background: i.assignee_color || '#409EFF', width: '18px', height: '18px', fontSize: '10px' }">
                {{ i.assignee_name.slice(0, 1) }}
              </span>
              {{ i.assignee_name }}
            </span>
            <span v-else class="muted">未指派</span>
            <span v-if="i.due_date" :class="{ danger: i.due_date < today() && !['closed', 'rejected'].includes(i.status) }">
              截止 {{ i.due_date }}
            </span>
          </div>
          <div v-if="i.impact" class="issue-impact">影响：{{ i.impact }}</div>
          <div class="issue-foot">
            <span>{{ i.reporter || '匿名' }} · {{ time(i.created_at) }}</span>
            <div class="issue-actions">
              <el-button link size="small" @click="startEdit(i)">编辑</el-button>
              <el-button v-for="a in actionsOf(i)" :key="a.status" link :type="a.type || 'primary'" size="small"
                         @click="update(i, { status: a.status })">{{ a.label }}</el-button>
            </div>
          </div>
        </div>
      </div>

      <div class="issue-form">
        <el-input v-model="form.content" type="textarea" :rows="2" placeholder="描述缺陷现象、复现步骤或问题" maxlength="300" show-word-limit />
        <div class="form-grid">
          <el-select v-model="form.severity" size="small" placeholder="严重程度">
            <el-option label="致命" value="critical" />
            <el-option label="严重" value="major" />
            <el-option label="一般" value="normal" />
            <el-option label="建议" value="minor" />
          </el-select>
          <el-select v-model="form.priority" size="small" placeholder="优先级">
            <el-option label="高" value="high" />
            <el-option label="中" value="medium" />
            <el-option label="低" value="low" />
          </el-select>
          <el-select v-model="form.assignee_id" size="small" placeholder="处理人" clearable filterable>
            <el-option v-for="u in users" :key="u.id" :label="u.name" :value="u.id" />
          </el-select>
          <el-date-picker v-model="form.due_date" type="date" value-format="YYYY-MM-DD" size="small" placeholder="截止日期" style="width:100%" />
        </div>
        <el-input v-model="form.impact" style="margin-top:8px" placeholder="对进度/质量的影响（选填）" maxlength="100" />
        <div style="display:flex;gap:8px;margin-top:10px">
          <el-button type="primary" style="flex:1" :loading="adding" @click="save">{{ editingId ? '保存修改' : '登记缺陷' }}</el-button>
          <el-button v-if="editingId" @click="resetForm">取消编辑</el-button>
        </div>
      </div>
    </div>
  </el-drawer>
</template>

<style scoped>
.issue-card { border: 1px solid #eef0f5; border-radius: 9px; padding: 11px 13px; margin-bottom: 10px; background: #fff; }
.issue-card.closed { opacity: .72; background: #fafbfc; }
.issue-head { display: flex; justify-content: space-between; gap: 8px; align-items: flex-start; }
.issue-title { font-size: 13px; line-height: 1.6; color: #1f2d3d; }
.issue-tags { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; margin-top: 8px; font-size: 11px; color: #9aa5b8; }
.issue-assignee { display: flex; align-items: center; gap: 4px; color: #6b778c; }
.muted { color: #c0c8d6; }
.danger { color: #f56c6c; }
.issue-impact { font-size: 12px; color: #E6A23C; margin-top: 6px; }
.issue-foot { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: 8px; font-size: 11px; color: #9aa5b8; }
.issue-actions { display: flex; gap: 2px; flex-wrap: wrap; justify-content: flex-end; }
.issue-form { border-top: 1px solid #eef0f5; padding-top: 12px; margin-top: 8px; }
.form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 8px; }
</style>
