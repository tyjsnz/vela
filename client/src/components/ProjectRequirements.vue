<script setup>
import { ref, computed } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { post, put, del } from '../api.js'

const props = defineProps({
  projectId: { type: Number, required: true },
  requirements: { type: Array, default: () => [] },
  canManage: { type: Boolean, default: false },
  readOnly: { type: Boolean, default: false },
  users: { type: Array, default: () => [] }
})
const emit = defineEmits(['changed', 'create-task'])

const STATUS = {
  draft: { label: '待评审', type: 'info' },
  approved: { label: '已确认', type: 'primary' },
  in_progress: { label: '开发中', type: 'warning' },
  done: { label: '已完成', type: 'success' },
  rejected: { label: '已拒绝', type: 'danger' }
}
const PRIORITY = {
  high: { label: '高', type: 'danger' },
  medium: { label: '中', type: 'warning' },
  low: { label: '低', type: 'info' }
}

const filters = ref({ keyword: '', status: '', priority: '' })
const dialog = ref(false)
const saving = ref(false)
const editingId = ref(null)
const form = ref({ title: '', description: '', status: 'draft', priority: 'medium', owner_id: null, source: '' })

const filtered = computed(() => props.requirements.filter(r => {
  if (filters.value.status && r.status !== filters.value.status) return false
  if (filters.value.priority && r.priority !== filters.value.priority) return false
  if (filters.value.keyword.trim()) {
    const k = filters.value.keyword.trim().toLowerCase()
    if (!String(r.title).toLowerCase().includes(k) && !String(r.description).toLowerCase().includes(k)) return false
  }
  return true
}))
const counts = computed(() => {
  const list = props.requirements
  return {
    total: list.length,
    draft: list.filter(r => r.status === 'draft').length,
    approved: list.filter(r => r.status === 'approved').length,
    in_progress: list.filter(r => r.status === 'in_progress').length,
    done: list.filter(r => r.status === 'done').length
  }
})

function openCreate() {
  editingId.value = null
  form.value = { title: '', description: '', status: 'draft', priority: 'medium', owner_id: null, source: '' }
  dialog.value = true
}
function openEdit(r) {
  editingId.value = r.id
  form.value = {
    title: r.title, description: r.description || '', status: r.status,
    priority: r.priority, owner_id: r.owner_id, source: r.source || ''
  }
  dialog.value = true
}
async function save() {
  if (!form.value.title.trim()) return ElMessage.warning('请输入需求标题')
  saving.value = true
  try {
    if (editingId.value) await put(`/requirements/${editingId.value}`, form.value)
    else await post(`/projects/${props.projectId}/requirements`, form.value)
    ElMessage.success(editingId.value ? '需求已更新' : '需求已创建')
    dialog.value = false
    emit('changed')
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    saving.value = false
  }
}
async function remove(r) {
  try {
    await ElMessageBox.confirm(`删除需求「${r.title}」？关联任务会保留，仅解除关联。`, '删除需求', { type: 'warning' })
    await del(`/requirements/${r.id}`)
    ElMessage.success('需求已删除')
    emit('changed')
  } catch (e) {
    if (e !== 'cancel') ElMessage.error(e.message || '操作失败')
  }
}
function createTask(r) {
  emit('create-task', r)
}
</script>

<template>
  <div class="requirements">
    <div class="card">
      <div class="card-title">
        <span>需求池（{{ counts.total }}）</span>
        <div style="display:flex;gap:8px;align-items:center">
          <span class="sub">需求 → 任务的可追溯链；拆任务后自动汇总进度</span>
          <el-button v-if="canManage && !readOnly" type="primary" size="small" @click="openCreate">
            <el-icon><Plus /></el-icon>新增需求
          </el-button>
        </div>
      </div>

      <div class="stat-grid cols-4" style="margin-bottom:14px">
        <div class="stat"><div class="label">待评审</div><div class="value">{{ counts.draft }}<small>个</small></div></div>
        <div class="stat"><div class="label">已确认</div><div class="value">{{ counts.approved }}<small>个</small></div></div>
        <div class="stat"><div class="label">开发中</div><div class="value" style="color:#E6A23C">{{ counts.in_progress }}<small>个</small></div></div>
        <div class="stat"><div class="label">已完成</div><div class="value" style="color:#34c07c">{{ counts.done }}<small>个</small></div></div>
      </div>

      <div class="req-toolbar">
        <el-input v-model="filters.keyword" size="small" clearable placeholder="搜索需求标题 / 描述" style="width:200px">
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-select v-model="filters.status" size="small" clearable placeholder="全部状态" style="width:115px">
          <el-option v-for="(v, k) in STATUS" :key="k" :label="v.label" :value="k" />
        </el-select>
        <el-select v-model="filters.priority" size="small" clearable placeholder="全部优先级" style="width:115px">
          <el-option v-for="(v, k) in PRIORITY" :key="k" :label="v.label" :value="k" />
        </el-select>
        <span class="sub" style="margin-left:auto">共 {{ filtered.length }} 条</span>
      </div>

      <div v-if="!filtered.length" class="empty">暂无需求，点击「新增需求」建立需求池</div>
      <div v-else class="req-list">
        <div v-for="r in filtered" :key="r.id" class="req-card">
          <div class="req-head">
            <div class="req-title-wrap">
              <el-tag size="small" :type="PRIORITY[r.priority]?.type" effect="plain">{{ PRIORITY[r.priority]?.label }}</el-tag>
              <span class="req-title">{{ r.title }}</span>
              <el-tag size="small" :type="STATUS[r.status]?.type">{{ STATUS[r.status]?.label }}</el-tag>
            </div>
            <div class="req-actions" v-if="canManage && !readOnly">
              <el-button size="small" type="primary" plain @click="createTask(r)">拆任务</el-button>
              <el-button size="small" text @click="openEdit(r)">编辑</el-button>
              <el-button size="small" text type="danger" @click="remove(r)">删除</el-button>
            </div>
          </div>
          <div v-if="r.description" class="req-desc">{{ r.description }}</div>
          <div class="req-meta">
            <span v-if="r.owner_name" class="owner">
              <span class="avatar" :style="{ background: r.owner_color || '#409EFF', width: '18px', height: '18px', fontSize: '10px' }">{{ r.owner_name.slice(0, 1) }}</span>
              {{ r.owner_name }}
            </span>
            <span v-else class="muted">未指定负责人</span>
            <span v-if="r.source">来源：{{ r.source }}</span>
            <span>关联任务 {{ r.done_count }}/{{ r.task_count }}</span>
          </div>
          <div class="req-progress">
            <div class="pm-progress">
              <div class="bar"><i :style="{ width: r.progress + '%', background: r.status === 'done' ? '#34c07c' : '#2f6bff' }"></i></div>
              <span class="num">{{ r.progress }}%</span>
            </div>
          </div>
          <div v-if="r.tasks.length" class="req-tasks">
            <span v-for="t in r.tasks" :key="t.id" class="task-chip">
              <span class="dot" :style="{ background: t.progress >= 100 ? '#34c07c' : '#2f6bff' }"></span>
              {{ t.name }} <b>{{ t.progress }}%</b>
            </span>
          </div>
        </div>
      </div>
    </div>

    <el-dialog v-model="dialog" :title="editingId ? '编辑需求' : '新增需求'" width="520px" append-to-body>
      <el-form label-width="80px">
        <el-form-item label="需求标题" required>
          <el-input v-model="form.title" maxlength="100" placeholder="如：支持微信小程序下单" />
        </el-form-item>
        <el-form-item label="描述">
          <el-input v-model="form.description" type="textarea" :rows="3" maxlength="2000" placeholder="背景、目标与验收口径" />
        </el-form-item>
        <el-form-item label="状态">
          <el-select v-model="form.status" style="width:100%">
            <el-option v-for="(v, k) in STATUS" :key="k" :label="v.label" :value="k" />
          </el-select>
        </el-form-item>
        <el-form-item label="优先级">
          <el-radio-group v-model="form.priority">
            <el-radio-button value="high">高</el-radio-button>
            <el-radio-button value="medium">中</el-radio-button>
            <el-radio-button value="low">低</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="负责人">
          <el-select v-model="form.owner_id" clearable filterable style="width:100%" placeholder="选择需求负责人">
            <el-option v-for="u in users" :key="u.id" :label="`${u.name}${u.title ? ' · ' + u.title : ''}`" :value="u.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="来源">
          <el-input v-model="form.source" maxlength="100" placeholder="如：客户反馈、运营需求、内部规划" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialog = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.requirements { display: flex; flex-direction: column; gap: 12px; }
.req-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
.req-list { display: flex; flex-direction: column; gap: 10px; }
.req-card { border: 1px solid #e8edf6; border-radius: 10px; padding: 12px 14px; background: #fff; }
.req-head { display: flex; justify-content: space-between; gap: 10px; align-items: flex-start; }
.req-title-wrap { display: flex; align-items: center; gap: 7px; min-width: 0; flex-wrap: wrap; }
.req-title { font-size: 14px; font-weight: 600; color: #1f2d3d; }
.req-actions { display: flex; gap: 4px; flex-shrink: 0; }
.req-desc { font-size: 12.5px; color: #6b778c; line-height: 1.7; margin-top: 7px; }
.req-meta { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; font-size: 11.5px; color: #9aa5b8; margin-top: 8px; }
.owner { display: flex; align-items: center; gap: 5px; color: #6b778c; }
.muted { color: #c0c8d6; }
.req-progress { margin-top: 9px; }
.req-tasks { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
.task-chip { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; color: #5a6478; background: #f7f9fd; border: 1px solid #eef0f5; border-radius: 999px; padding: 2px 9px; }
.task-chip .dot { width: 6px; height: 6px; border-radius: 50%; }
.task-chip b { color: #2f6bff; font-weight: 600; }
.empty { color: #b8c1d1; font-size: 12.5px; padding: 26px; text-align: center; }
</style>
