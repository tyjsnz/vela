<script setup>
import { ref, computed, watch } from 'vue'
import { ElMessage } from 'element-plus'
import dayjs from 'dayjs'
import { get, post } from '../../api.js'
import { store } from '../../store.js'

const props = defineProps({ modelValue: Boolean, task: Object })
const emit = defineEmits(['update:modelValue', 'saved'])

const detail = ref(null)
const todayLogs = ref([])
const hours = ref(1)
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

const myTodayHours = computed(() => (detail.value?.logs || [])
  .filter(l => l.date === today && l.user_id === store.user?.id)
  .reduce((s, l) => s + (l.hours || 0), 0))
const totalHours = computed(() => Number(detail.value?.total_hours || 0))
const estimate = computed(() => Number(detail.value?.estimate_hours || 0))
const nextTotal = computed(() => Math.max(0, Math.round((totalHours.value - myTodayHours.value + Number(hours.value || 0)) * 10) / 10))
const preview = computed(() => {
  if (detail.value?.review_state === 'approved') return 100
  if (!estimate.value) return 0
  return Math.min(99, Math.round(nextTotal.value / estimate.value * 100))
})
const statusLocked = computed(() => ['pending', 'approved'].includes(detail.value?.review_state))

watch(() => props.modelValue, async v => {
  if (!v || !props.task) return
  note.value = ''
  loading.value = true
  try {
    const [d, logs] = await Promise.all([
      get(`/tasks/${props.task.id}`),
      get('/me/daily/me').catch(() => [])
    ])
    detail.value = d
    todayLogs.value = logs || []
    status.value = d.status === 'done' ? 'in_progress' : (d.status || 'in_progress')
    hours.value = myTodayHours.value || Number(d.suggested_hours) || Number(props.task.suggested_hours) || 1
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    loading.value = false
  }
})

async function submit() {
  const h = Number(hours.value)
  if (isNaN(h) || h < 0 || h > 24) return ElMessage.warning('投入工时需在 0–24 小时之间')
  saving.value = true
  try {
    if (!statusLocked.value && status.value !== detail.value?.status) {
      await post(`/tasks/${props.task.id}/status`, { status: status.value })
    }
    const res = await post(`/tasks/${props.task.id}/progress`, { hours: h, note: note.value })
    ElMessage.success(res.message)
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
  <el-drawer :model-value="modelValue" title="今日工作上报" direction="btt" size="88%"
             @update:model-value="v => emit('update:modelValue', v)">
    <div v-if="task" v-loading="loading">
      <div class="m-sheet-box">
        <div style="font-size:14px;font-weight:600">{{ task.name }}</div>
        <div class="m-sheet-sub">
          累计 {{ totalHours }}h / 预估 {{ estimate }}h · 计划 {{ task.start_date }} ~ {{ task.end_date }}
        </div>
      </div>

      <div v-if="!statusLocked" class="m-sheet-section">
        <h4>今日任务状态</h4>
        <el-radio-group v-model="status" size="small">
          <el-radio-button v-for="s in STATUS_OPTIONS" :key="s.value" :value="s.value">{{ s.label }}</el-radio-button>
        </el-radio-group>
        <div class="m-tiny" style="margin-top:6px">工时达到预估后自动提交项目经理验收，无需手动选择完成。</div>
      </div>

      <div class="m-sheet-section">
        <h4>今日投入工时（小时）</h4>
        <el-input-number v-model="hours" :min="0" :max="24" :step="0.5" :precision="1" style="width:150px" />
        <span v-if="myTodayHours > 0" class="m-tiny" style="margin-left:10px">今日已填 {{ myTodayHours }}h，提交将覆盖</span>
        <div class="m-tiny" style="margin-top:6px">
          日容量 {{ store.user?.daily_capacity || 8 }}h · 系统建议
          <b style="color:#2f6bff">{{ detail?.suggested_hours || 0 }}h</b>
        </div>
      </div>

      <div class="m-sheet-section">
        <h4>提交后预计进度 <span style="color:#2f6bff">{{ preview }}%</span></h4>
        <div class="m-progress" style="height:9px"><i :style="{ width: preview + '%' }" /></div>
        <div class="m-tiny" style="margin-top:6px">累计 {{ nextTotal }}h / {{ estimate }}h，进度按工时占比自动计算。</div>
      </div>

      <div class="m-sheet-section">
        <h4>今日工作说明</h4>
        <el-input v-model="note" type="textarea" :rows="3" maxlength="300" show-word-limit
                  placeholder="例如：完成订单接口联调；排查支付回调超时问题" />
      </div>

      <div class="m-form-actions">
        <el-button @click="emit('update:modelValue', false)">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submit">提交上报</el-button>
      </div>
    </div>
  </el-drawer>
</template>
