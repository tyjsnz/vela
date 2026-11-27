<script setup>
import { ref, watch, computed } from 'vue'
import dayjs from 'dayjs'
import { ElMessage } from 'element-plus'
import { post, put } from '../api.js'
import { HOURS_PER_DAY } from '../constants.js'
import { ensureStatusFlow, useStatusFlow } from '../statusFlow.js'

const props = defineProps({
  modelValue: Boolean,
  project: Object,
  task: Object,          // null = 新建
  tasks: { type: Array, default: () => [] },   // 任务树（用于选择父任务）
  users: { type: Array, default: () => [] },
  sprints: { type: Array, default: () => [] },
  milestones: { type: Array, default: () => [] },
  requirements: { type: Array, default: () => [] },
  presetRequirement: Object,
  presetParent: Object,  // 快捷“添加子任务”时的父任务
  canManage: { type: Boolean, default: true }  // 非管理者隐藏指派类字段
})
const emit = defineEmits(['update:modelValue', 'saved'])

const form = ref({})
const saving = ref(false)
const estimateTouched = ref(false)

const { statusOptions, flow: taskFlow } = useStatusFlow(() => props.project?.id)
const doneLabel = computed(() => taskFlow.value.systemAliases.done)

const isEdit = computed(() => !!props.task?.id)

/** 参与人数（负责人 + 参与人，去重，至少 1） */
const peopleCount = computed(() => {
  const set = new Set()
  if (form.value.owner_id) set.add(form.value.owner_id)
  ;(form.value.member_ids || []).forEach(id => set.add(id))
  return Math.max(1, set.size)
})

/** 工期信息：自然日天数 + 工作日天数（跳过周末） */
const durationInfo = computed(() => {
  const s = form.value.start_date
  const e = form.value.end_date
  if (!s || !e) return null
  const total = dayjs(e).diff(dayjs(s), 'day') + 1
  if (total <= 0) return { total: 0, workdays: 0, invalid: true }
  let workdays = 0
  for (let i = 0; i < total; i++) {
    const wd = dayjs(s).add(i, 'day').day()
    if (wd !== 0 && wd !== 6) workdays++
  }
  return { total, workdays, weekend: total - workdays, invalid: false }
})

/** 建议预估工时 = 工期天数 × 8h × 参与人数 */
const suggestedEstimate = computed(() => {
  const s = form.value.start_date
  const e = form.value.end_date
  if (!s || !e) return HOURS_PER_DAY
  const days = Math.max(1, dayjs(e).diff(dayjs(s), 'day') + 1)
  return days * HOURS_PER_DAY * peopleCount.value
})

watch(
  () => [form.value.start_date, form.value.end_date, form.value.owner_id, (form.value.member_ids || []).join(',')],
  () => {
    if (!estimateTouched.value) form.value.estimate_hours = suggestedEstimate.value
  }
)

function flatten(list, depth = 0, out = []) {
  list.forEach(n => {
    out.push({ ...n, label: '　'.repeat(depth) + (depth ? '└ ' : '') + n.name })
    flatten(n.children || [], depth + 1, out)
  })
  return out
}

const parentOptions = computed(() => {
  const exclude = new Set()
  const collect = id => {
    exclude.add(id)
    const t = find(props.tasks, id)
    t?.children?.forEach(c => collect(c.id))
  }
  if (props.task?.id) collect(props.task.id)
  return [{ id: '', label: '（作为顶级任务）' }, ...flatten(props.tasks).filter(t => !exclude.has(t.id))]
})

function find(list, id) {
  for (const n of list) {
    if (n.id === id) return n
    const hit = find(n.children || [], id)
    if (hit) return hit
  }
  return null
}

/** 可选的前置任务：排除自身及其子孙（避免自依赖/环） */
const depOptions = computed(() => {
  const exclude = new Set()
  const collect = id => {
    exclude.add(id)
    find(props.tasks, id)?.children?.forEach(c => collect(c.id))
  }
  if (props.task?.id) collect(props.task.id)
  return flatten(props.tasks).filter(t => !exclude.has(t.id))
})

/** 选择前置任务后，自动把开始日期推到前置结束的次日 */
function onDepChange(id) {
  if (!id) return
  const pred = find(props.tasks, id)
  if (!pred?.end_date) return
  const earliest = dayjs(pred.end_date).add(1, 'day').format('YYYY-MM-DD')
  if (form.value.start_date < earliest) {
    form.value.start_date = earliest
    if (form.value.end_date < earliest) form.value.end_date = dayjs(earliest).add(1, 'day').format('YYYY-MM-DD')
    ElMessage.info(`已按前置任务「${pred.name}」自动调整为 ${earliest} 开始`)
  }
}

function reset() {
  estimateTouched.value = false
  if (props.task?.id) {
    form.value = {
      ...props.task,
      depends_on: props.task.depends_on ?? '',
      sprint_id: props.task.sprint_id ?? '',
      milestone_id: props.task.milestone_id ?? '',
      requirement_id: props.task.requirement_id ?? '',
      estimate_hours: Number(props.task.estimate_hours) || 0,
      description_note: '',
      member_ids: (props.task.members || []).map(m => m.id)
    }
    estimateTouched.value = true // 编辑时保留原预估，不随参与人变化自动覆盖
  } else {
    const start = props.presetParent?.start_date || dayjs().format('YYYY-MM-DD')
    form.value = {
      name: '',
      parent_id: props.presetParent?.id ?? '',
      description: '',
      owner_id: null,
      member_ids: [],
      depends_on: '',
      sprint_id: '',
      milestone_id: '',
      requirement_id: props.presetRequirement?.id ?? '',
      start_date: start,
      end_date: props.presetParent?.end_date || dayjs().add(7, 'day').format('YYYY-MM-DD'),
      priority: 'medium',
      status: 'todo',
      estimate_hours: 0,
      description_note: ''
    }
    form.value.estimate_hours = suggestedEstimate.value
  }
}

watch(() => props.modelValue, v => {
  if (v) {
    ensureStatusFlow(props.project?.id, props.project?.status_flow)
    reset()
  }
})

async function save() {
  if (!form.value.name?.trim()) return ElMessage.warning('请输入任务名称')
  if (!form.value.start_date || !form.value.end_date) return ElMessage.warning('请选择起止日期')
  if (form.value.end_date < form.value.start_date) return ElMessage.warning('结束日期不能早于开始日期')
  if (props.canManage && !(Number(form.value.estimate_hours) > 0)) return ElMessage.warning('请填写大于 0 的预估工时')
  saving.value = true
  try {
    const payload = {
      ...form.value,
      parent_id: form.value.parent_id || null,
      depends_on: form.value.depends_on || null,
      sprint_id: form.value.sprint_id || null,
      estimate_hours: Number(form.value.estimate_hours) || undefined
    }
    // 非管理者不允许改指派：剔除相关字段，避免越权提交
    if (!props.canManage) delete payload.owner_id
    if (!props.canManage) delete payload.member_ids
    const res = isEdit.value
      ? await put(`/tasks/${props.task.id}`, payload)
      : await post(`/projects/${props.project.id}/tasks`, payload)
    if (res?.conflicts?.length) {
      const c = res.conflicts[0]
      ElMessage.warning(`依赖提示：「${c.task_name}」应不早于 ${c.earliest_start} 开始（前置任务 ${c.pred_name}）`)
    }
    emit('update:modelValue', false)
    emit('saved')
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <el-dialog
    :model-value="modelValue" :title="isEdit ? '编辑任务' : (presetParent ? `新建子任务（${presetParent.name}）` : '新建任务')"
    width="620px" @update:model-value="v => emit('update:modelValue', v)" destroy-on-close
  >
    <el-form :model="form" label-width="82px" label-position="right">
      <el-form-item label="任务名称" required>
        <el-input v-model="form.name" placeholder="请输入任务名称" maxlength="60" show-word-limit />
      </el-form-item>
      <el-form-item label="父任务" v-if="canManage">
        <el-select v-model="form.parent_id" style="width:100%" filterable>
          <el-option v-for="p in parentOptions" :key="String(p.id)" :label="p.label" :value="p.id" />
        </el-select>
      </el-form-item>
      <el-form-item label="负责人" v-if="canManage">
        <el-select v-model="form.owner_id" clearable placeholder="请选择负责人" style="width:100%">
          <el-option v-for="u in users" :key="u.id" :label="`${u.name}${u.title ? ' · ' + u.title : ''}`" :value="u.id" />
        </el-select>
      </el-form-item>
      <el-form-item label="参与人" v-if="canManage">
        <el-select v-model="form.member_ids" multiple collapse-tags collapse-tags-tooltip placeholder="请选择参与人" style="width:100%">
          <el-option v-for="u in users" :key="u.id" :label="`${u.name}${u.title ? ' · ' + u.title : ''}`" :value="u.id" />
        </el-select>
      </el-form-item>
      <el-form-item label="前置任务" v-if="canManage">
        <el-select v-model="form.depends_on" clearable placeholder="无前置任务（FS：前置完成后才能开始）" style="width:100%"
                   @change="onDepChange">
          <el-option v-for="t in depOptions" :key="t.id" :label="t.label" :value="t.id" />
        </el-select>
      </el-form-item>
      <el-form-item label="所属迭代" v-if="canManage">
        <el-select v-model="form.sprint_id" clearable placeholder="待规划（未进入迭代）" style="width:100%">
          <el-option v-for="s in sprints" :key="s.id" :label="`${s.name}（${s.start_date} ~ ${s.end_date}）`" :value="s.id" />
        </el-select>
      </el-form-item>
      <el-form-item label="所属里程碑" v-if="canManage">
        <el-select v-model="form.milestone_id" clearable placeholder="不关联里程碑" style="width:100%">
          <el-option v-for="m in milestones" :key="m.id" :label="`${m.name}（${m.due_date}）`" :value="m.id" />
        </el-select>
      </el-form-item>
      <el-form-item label="所属需求" v-if="canManage">
        <el-select v-model="form.requirement_id" clearable filterable placeholder="不关联需求" style="width:100%">
          <el-option v-for="r in requirements" :key="r.id" :label="r.title" :value="r.id" />
        </el-select>
      </el-form-item>
      <el-form-item label="起止日期" required>
        <el-date-picker
          v-model="form.start_date" type="date" value-format="YYYY-MM-DD" placeholder="开始日期" style="width:46%"
        />
        <span style="width:8%;text-align:center;color:var(--pm-text-2)">至</span>
        <el-date-picker
          v-model="form.end_date" type="date" value-format="YYYY-MM-DD" placeholder="结束日期" style="width:46%"
        />
        <div v-if="durationInfo && !durationInfo.invalid" class="duration-hint">
          共 <b>{{ durationInfo.total }}</b> 个自然日 · 工作日 <b>{{ durationInfo.workdays }}</b> 天
          <template v-if="durationInfo.weekend">（含周末 {{ durationInfo.weekend }} 天）</template>
        </div>
        <div v-else-if="durationInfo?.invalid" class="duration-hint" style="color:#f56c6c">
          结束日期不能早于开始日期
        </div>
      </el-form-item>
      <el-form-item label="优先级">
        <el-radio-group v-model="form.priority">
          <el-radio-button value="high">高</el-radio-button>
          <el-radio-button value="medium">中</el-radio-button>
          <el-radio-button value="low">低</el-radio-button>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="预估工时" v-if="canManage">
        <el-input-number v-model="form.estimate_hours" :min="0.5" :step="8" :precision="1" style="width:170px"
                         @change="estimateTouched = true" />
        <span style="font-size:12px;color:var(--pm-text-2);margin-left:10px">
          小时 · 建议 {{ suggestedEstimate }}h（{{ durationInfo ? `工期 ${durationInfo.total} 天` : '选日期后自动计算' }} × 8h × {{ peopleCount }} 人）
        </span>
      </el-form-item>
      <el-form-item label="状态">
        <el-select v-model="form.status" style="width:100%">
          <el-option v-for="s in statusOptions" :key="s.value" :label="s.label" :value="s.value" />
          <el-option :label="`${doneLabel}（需通过验收）`" value="done" disabled />
        </el-select>
      </el-form-item>
      <el-form-item v-if="isEdit" label="当前进度">
        <div style="display:flex;align-items:center;gap:10px;width:100%">
          <el-progress :percentage="form.progress || 0" :stroke-width="8" style="flex:1"
                       :status="form.progress >= 100 ? 'success' : ''" />
          <span style="font-size:12px;color:var(--pm-text-2);white-space:nowrap">
            累计 {{ form.total_hours ?? 0 }}h / {{ form.estimate_hours || 0 }}h
          </span>
        </div>
        <div style="font-size:11.5px;color:var(--pm-text-2);margin-top:2px">
          进度由系统计算，不能手动调整；完成需通过验收。
        </div>
      </el-form-item>
      <el-form-item label="任务说明">
        <el-input v-model="form.description" type="textarea" :rows="6" maxlength="5000" show-word-limit
                  placeholder="支持 Markdown：背景、目标、交付物、验收标准、依赖等" />
        <div style="font-size:11.5px;color:var(--pm-text-2);margin-top:3px">
          支持 Markdown，保存后自动记录说明版本。
        </div>
      </el-form-item>
      <el-form-item v-if="isEdit" label="说明变更">
        <el-input v-model="form.description_note" maxlength="200" placeholder="本次说明修改了什么（选填，会记录到历史版本）" />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="emit('update:modelValue', false)">取消</el-button>
      <el-button type="primary" :loading="saving" @click="save">保存</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.duration-hint {
  width: 100%;
  font-size: 12px;
  color: var(--pm-text-2);
  background: #f8fafd;
  border: 1px dashed #dfe6f2;
  border-radius: 6px;
  padding: 5px 10px;
  margin-top: 6px;
  line-height: 1.6;
}
.duration-hint b { color: #2f6bff; font-weight: 600; }
</style>
