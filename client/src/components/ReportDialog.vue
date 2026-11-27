<script setup>
import { ref, watch, computed } from 'vue'
import dayjs from 'dayjs'
import { ElMessage } from 'element-plus'
import { get, post } from '../api.js'
import { store } from '../store.js'

const props = defineProps({
  modelValue: Boolean,
  task: Object
})
const emit = defineEmits(['update:modelValue', 'saved'])

const detail = ref(null)
const todayLogs = ref([])
const hours = ref(0)
const status = ref('in_progress')
const note = ref('')
const saving = ref(false)
const loading = ref(false)

const today = dayjs().format('YYYY-MM-DD')
const STATUS_OPTIONS = [
  { value: 'todo', label: '未开始' },
  { value: 'in_progress', label: '进行中' },
  { value: 'blocked', label: '受阻' },
  { value: 'paused', label: '暂停' }
]

const myTodayHours = computed(() => {
  const uid = store.user?.id
  return (detail.value?.logs || [])
    .filter(l => l.date === today && l.user_id === uid)
    .reduce((s, l) => s + (l.hours || 0), 0)
})
const totalHours = computed(() => Math.round((detail.value?.total_hours || 0) * 10) / 10)
const estimateHours = computed(() => Number(detail.value?.estimate_hours) || 0)
const suggested = computed(() => Number(detail.value?.suggested_hours ?? props.task?.suggested_hours) || 0)
const nextTotal = computed(() => Math.max(0, Math.round((totalHours.value - myTodayHours.value + Number(hours.value || 0)) * 10) / 10))
const preview = computed(() => {
  if (detail.value?.review_state === 'approved') return 100
  if (!estimateHours.value) return 0
  return Math.min(99, Math.round((nextTotal.value / estimateHours.value) * 100))
})
const willSubmit = computed(() => detail.value?.review_state !== 'approved' && estimateHours.value > 0 && nextTotal.value >= estimateHours.value)
const statusLocked = computed(() => ['pending', 'approved'].includes(detail.value?.review_state))

const myCapacity = computed(() => Number(store.user?.daily_capacity) || 8)
const otherTodayHours = computed(() => {
  const uid = store.user?.id
  return Math.round(todayLogs.value
    .filter(l => l.task_id !== props.task?.id && (!uid || l.user_id === uid) && l.approval !== 'rejected')
    .reduce((s, l) => s + (l.hours || 0), 0) * 10) / 10
})
const dayTotal = computed(() => Math.round((otherTodayHours.value + Number(hours.value || 0)) * 10) / 10)
const overCapacity = computed(() => dayTotal.value > myCapacity.value)

watch(() => props.modelValue, async v => {
  if (!v || !props.task) return
  note.value = ''
  hours.value = 0
  status.value = 'in_progress'
  loading.value = true
  try {
    const [d, logs] = await Promise.all([
      get(`/tasks/${props.task.id}`),
      get('/me/daily/me').catch(() => [])
    ])
    detail.value = d
    todayLogs.value = logs || []
    status.value = d.status === 'done' ? 'in_progress' : d.status
    const mine = myTodayHours.value
    hours.value = mine > 0 ? mine : (Number(d.suggested_hours) || Number(props.task.suggested_hours) || 1)
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    loading.value = false
  }
})

async function submit() {
  if (hours.value === null || hours.value === undefined || Number(hours.value) < 0 || Number(hours.value) > 24) {
    return ElMessage.warning('今日投入工时需在 0–24 小时之间')
  }
  saving.value = true
  try {
    if (!statusLocked.value && status.value !== detail.value?.status) {
      await post(`/tasks/${props.task.id}/status`, { status: status.value })
    }
    const res = await post(`/tasks/${props.task.id}/progress`, { hours: Number(hours.value), note: note.value })
    ElMessage.success(res.message)
    if (overCapacity.value) ElMessage.warning(`今日累计填报 ${dayTotal.value}h，已超过日容量 ${myCapacity.value}h`)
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
    :model-value="modelValue" title="今日工作上报" width="560px"
    @update:model-value="v => emit('update:modelValue', v)" destroy-on-close
  >
    <div v-if="task" v-loading="loading">
      <div style="background:#f6f9ff;border-radius:8px;padding:13px 15px;margin-bottom:16px">
        <div style="font-size:14px;font-weight:600;margin-bottom:4px">{{ task.name }}</div>
        <div style="font-size:12px;color:var(--pm-text-2);display:flex;gap:14px;flex-wrap:wrap">
          <span>计划 {{ task.start_date }} ~ {{ task.end_date }}</span>
          <span v-if="detail">累计 <b style="color:#1f2d3d">{{ totalHours }}h</b> / 预估 <b style="color:#1f2d3d">{{ estimateHours }}h</b></span>
          <span :style="{ color: task.overdue ? '#f56c6c' : '#6b778c' }">
            {{ task.overdue ? '已逾期' : '距截止 ' + Math.ceil((new Date(task.end_date) - Date.now()) / 86400000) + ' 天' }}
          </span>
        </div>
      </div>

      <div v-if="!statusLocked" style="margin-bottom:14px">
        <div style="font-size:13px;margin-bottom:6px">今日任务状态</div>
        <el-radio-group v-model="status" :disabled="saving">
          <el-radio-button v-for="s in STATUS_OPTIONS" :key="s.value" :value="s.value">{{ s.label }}</el-radio-button>
        </el-radio-group>
        <div style="font-size:11.5px;color:var(--pm-text-2);margin-top:5px">
          完成不需要手动选择：工时达到预估后自动提交项目经理验收。
        </div>
      </div>
      <div v-else style="margin-bottom:14px;font-size:12.5px;color:#E6A23C">
        任务{{ detail.review_state === 'approved' ? '已验收完成' : '已提交验收' }}，状态不可修改；仍可修正今日工时。
      </div>

      <div style="display:flex;align-items:baseline;justify-content:space-between;margin-bottom:6px">
        <span style="font-size:13px">今日投入工时（小时）</span>
        <span v-if="myTodayHours > 0" style="font-size:11.5px;color:#E6A23C">今日已填报 {{ myTodayHours }}h，修改将覆盖</span>
      </div>
      <el-input-number v-model="hours" :min="0" :max="24" :step="0.5" :precision="1" style="width:170px" :disabled="saving" />
      <span style="font-size:12px;color:var(--pm-text-2);margin-left:10px">
        1 人天 = 8h<template v-if="suggested > 0"> · 系统建议 <b style="color:#2f6bff">{{ suggested }}h</b></template>
      </span>
      <div style="font-size:11.5px;color:var(--pm-text-2);margin-top:5px">
        建议值 = 剩余工作量 ÷ 剩余工作日 ÷ 参与人数，可手动调整。
      </div>

      <div style="margin-top:10px;font-size:11.5px;color:var(--pm-text-2)">
        今日其他任务 {{ otherTodayHours }}h · 本任务 {{ hours || 0 }}h · 合计
        <b :style="{ color: overCapacity ? '#f56c6c' : '#1f2d3d' }">{{ dayTotal }}h</b> / 日容量 {{ myCapacity }}h
        <span v-if="overCapacity" style="color:#f56c6c">（已超出，请确认是否加班）</span>
      </div>

      <div style="margin-top:14px;background:#f8fafc;border:1px solid #eef0f5;border-radius:8px;padding:11px 13px">
        <div style="display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:6px">
          <span>提交后预计进度</span>
          <span>
            <b style="color:var(--pm-primary);font-size:16px">{{ preview }}%</b>
            <span style="color:var(--pm-text-2);margin-left:6px">（累计 {{ nextTotal }}h / {{ estimateHours }}h）</span>
          </span>
        </div>
        <el-progress :percentage="preview" :stroke-width="8" :status="preview >= 99 ? 'warning' : ''" :show-text="false" />
        <div style="font-size:11.5px;color:var(--pm-text-2);margin-top:6px">
          进度由系统按「累计工时 ÷ 预估工时」自动计算，不可手动修改。
          <span v-if="willSubmit" style="color:#E6A23C">填满预估工时后将提交项目经理验收。</span>
          <br />成员填报的工时需项目经理审批后计入成本；进度即时计入。
        </div>
      </div>

      <div style="font-size:13px;margin:14px 0 6px">今日工作说明</div>
      <el-input
        v-model="note" type="textarea" :rows="3" maxlength="300" show-word-limit
        placeholder="例如：完成订单接口联调；下午排查支付回调超时问题"
      />
    </div>
    <template #footer>
      <el-button @click="emit('update:modelValue', false)">取消</el-button>
      <el-button type="primary" :loading="saving" @click="submit">提交工作报告</el-button>
    </template>
  </el-dialog>
</template>
