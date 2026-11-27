<script setup>
import { ref, computed } from 'vue'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import { post, put, del } from '../api.js'

const props = defineProps({
  projectId: { type: Number, required: true },
  milestones: { type: Array, default: () => [] },
  canManage: { type: Boolean, default: false },
  readOnly: { type: Boolean, default: false },
  users: { type: Array, default: () => [] }
})
const emit = defineEmits(['changed'])

const dialog = ref(false)
const saving = ref(false)
const editingId = ref(null)
const form = ref({ name: '', due_date: '', owner_id: null, description: '' })

const today = dayjs().format('YYYY-MM-DD')
const sorted = computed(() => [...props.milestones].sort((a, b) => a.due_date.localeCompare(b.due_date)))

function statusOf(m) {
  if (m.status === 'achieved') return { label: '已达成', type: 'success', cls: 'done' }
  if (m.due_date < today) return { label: '已逾期', type: 'danger', cls: 'overdue' }
  return { label: '待达成', type: 'primary', cls: 'pending' }
}
function daysText(m) {
  const d = dayjs(m.due_date).diff(dayjs(today), 'day')
  if (m.status === 'achieved') return `达成于 ${(m.achieved_at || '').slice(0, 10)}`
  if (d < 0) return `逾期 ${-d} 天`
  if (d === 0) return '今天到期'
  return `剩余 ${d} 天`
}

function openCreate() {
  editingId.value = null
  form.value = { name: '', due_date: dayjs().add(14, 'day').format('YYYY-MM-DD'), owner_id: null, description: '' }
  dialog.value = true
}
function openEdit(m) {
  editingId.value = m.id
  form.value = { name: m.name, due_date: m.due_date, owner_id: m.owner_id, description: m.description || '' }
  dialog.value = true
}
async function save() {
  if (!form.value.name.trim()) return ElMessage.warning('请输入里程碑名称')
  if (!form.value.due_date) return ElMessage.warning('请选择日期')
  saving.value = true
  try {
    if (editingId.value) await put(`/milestones/${editingId.value}`, form.value)
    else await post(`/projects/${props.projectId}/milestones`, form.value)
    ElMessage.success(editingId.value ? '里程碑已更新' : '里程碑已创建')
    dialog.value = false
    emit('changed')
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    saving.value = false
  }
}
async function toggleAchieved(m) {
  try {
    const next = m.status === 'achieved' ? 'pending' : 'achieved'
    await put(`/milestones/${m.id}`, { status: next })
    ElMessage.success(next === 'achieved' ? '已标记为达成' : '已重新打开')
    emit('changed')
  } catch (e) {
    ElMessage.error(e.message)
  }
}
async function remove(m) {
  try {
    await ElMessageBox.confirm(`删除里程碑「${m.name}」？关联任务会保留，仅解除关联。`, '删除里程碑', { type: 'warning' })
    await del(`/milestones/${m.id}`)
    ElMessage.success('里程碑已删除')
    emit('changed')
  } catch (e) {
    if (e !== 'cancel') ElMessage.error(e.message || '操作失败')
  }
}
</script>

<template>
  <div class="milestones">
    <div class="card">
      <div class="card-title">
        <span>里程碑（{{ milestones.length }}）</span>
        <div style="display:flex;gap:8px;align-items:center">
          <span class="sub">里程碑是项目的关键交付节点，可关联任务并跟踪达成情况</span>
          <el-button v-if="canManage && !readOnly" type="primary" size="small" @click="openCreate">
            <el-icon><Plus /></el-icon>新建里程碑
          </el-button>
        </div>
      </div>

      <div v-if="!sorted.length" class="empty">暂无里程碑，点击「新建里程碑」建立关键交付节点</div>
      <div v-else class="ms-grid">
        <div v-for="m in sorted" :key="m.id" class="ms-card" :class="statusOf(m).cls">
          <div class="ms-head">
            <div class="ms-title-wrap">
              <span class="ms-diamond">◆</span>
              <span class="ms-title">{{ m.name }}</span>
            </div>
            <el-tag size="small" :type="statusOf(m).type" effect="dark">{{ statusOf(m).label }}</el-tag>
          </div>
          <div class="ms-date" :class="{ danger: statusOf(m).cls === 'overdue' }">
            <el-icon><Calendar /></el-icon>{{ m.due_date }}
            <span class="ms-days">{{ daysText(m) }}</span>
          </div>
          <div v-if="m.owner_name" class="ms-owner">
            <span class="avatar" :style="{ background: m.owner_color || '#409EFF', width: '20px', height: '20px', fontSize: '10px' }">
              {{ m.owner_name.slice(0, 1) }}
            </span>
            {{ m.owner_name }}
          </div>
          <div v-if="m.description" class="ms-desc">{{ m.description }}</div>

          <div class="ms-progress">
            <div class="ms-progress-head">
              <span>关联任务 {{ m.done_count }}/{{ m.task_count }}</span>
              <span>{{ m.progress }}%</span>
            </div>
            <div class="pm-progress">
              <div class="bar"><i :style="{ width: m.progress + '%', background: m.status === 'achieved' ? '#34c07c' : '#2f6bff' }"></i></div>
            </div>
          </div>

          <div v-if="m.tasks.length" class="ms-tasks">
            <div v-for="t in m.tasks" :key="t.id" class="ms-task">
              <span class="dot" :style="{ background: t.progress >= 100 ? '#34c07c' : '#2f6bff' }"></span>
              <span class="truncate" :title="t.name">{{ t.name }}</span>
              <span class="pct">{{ t.progress }}%</span>
            </div>
          </div>
          <div v-else class="ms-tasks muted">尚未关联任务，可在编辑任务时选择该里程碑</div>

          <div v-if="canManage && !readOnly" class="ms-actions">
            <el-button size="small" :type="m.status === 'achieved' ? 'info' : 'success'" plain @click="toggleAchieved(m)">
              {{ m.status === 'achieved' ? '重新打开' : '标记达成' }}
            </el-button>
            <el-button size="small" text @click="openEdit(m)">编辑</el-button>
            <el-button size="small" text type="danger" @click="remove(m)">删除</el-button>
          </div>
        </div>
      </div>
    </div>

    <el-dialog v-model="dialog" :title="editingId ? '编辑里程碑' : '新建里程碑'" width="480px" append-to-body>
      <el-form label-width="80px">
        <el-form-item label="名称" required>
          <el-input v-model="form.name" maxlength="60" placeholder="如：V1.0 上线、需求评审通过" />
        </el-form-item>
        <el-form-item label="日期" required>
          <el-date-picker v-model="form.due_date" type="date" value-format="YYYY-MM-DD" style="width:100%" />
        </el-form-item>
        <el-form-item label="负责人">
          <el-select v-model="form.owner_id" clearable filterable style="width:100%" placeholder="选择负责人">
            <el-option v-for="u in users" :key="u.id" :label="`${u.name}${u.title ? ' · ' + u.title : ''}`" :value="u.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="说明">
          <el-input v-model="form.description" type="textarea" :rows="3" maxlength="500" show-word-limit placeholder="交付标准、验收条件等" />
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
.milestones { display: flex; flex-direction: column; gap: 12px; }
.ms-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 14px; }
.ms-card { border: 1px solid #e8edf6; border-radius: 12px; padding: 14px 16px; background: #fff; position: relative; }
.ms-card.pending { border-left: 3px solid #2f6bff; }
.ms-card.overdue { border-left: 3px solid #f56c6c; background: #fffafa; }
.ms-card.done { border-left: 3px solid #34c07c; background: #fbfffd; }
.ms-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
.ms-title-wrap { display: flex; align-items: center; gap: 7px; min-width: 0; }
.ms-diamond { color: #b37feb; font-size: 13px; }
.ms-title { font-size: 14px; font-weight: 650; color: #1f2d3d; line-height: 1.4; }
.ms-date { display: flex; align-items: center; gap: 5px; font-size: 12px; color: #6b778c; margin-top: 8px; }
.ms-date.danger { color: #f56c6c; }
.ms-days { margin-left: 6px; color: #9aa5b8; }
.ms-owner { display: flex; align-items: center; gap: 6px; font-size: 12px; color: #6b778c; margin-top: 8px; }
.ms-desc { font-size: 12px; color: #6b778c; line-height: 1.7; margin-top: 8px; }
.ms-progress { margin-top: 12px; }
.ms-progress-head { display: flex; justify-content: space-between; font-size: 11.5px; color: #9aa5b8; margin-bottom: 4px; }
.ms-tasks { margin-top: 10px; border-top: 1px dashed #eef0f5; padding-top: 8px; display: flex; flex-direction: column; gap: 5px; }
.ms-task { display: flex; align-items: center; gap: 7px; font-size: 11.5px; color: #4a5568; }
.ms-task .dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }
.ms-task .pct { margin-left: auto; color: #9aa5b8; }
.ms-tasks.muted { color: #b8c1d1; font-size: 11.5px; }
.ms-actions { display: flex; justify-content: flex-end; gap: 4px; margin-top: 12px; }
.empty { color: #b8c1d1; font-size: 12.5px; padding: 26px; text-align: center; }
</style>
