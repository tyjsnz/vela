<script setup>
import { ref, watch, computed } from 'vue'
import { ElMessage } from 'element-plus'
import { get, post, put } from '../../api.js'
import { store } from '../../store.js'
import { ensureStatusFlow, useStatusFlow } from '../../statusFlow.js'
import ReportSheet from './ReportSheet.vue'

const props = defineProps({ modelValue: Boolean, taskId: [Number, String], projectId: [Number, String] })
const emit = defineEmits(['update:modelValue', 'saved'])

const detail = ref(null)
const loading = ref(false)
const comment = ref('')
const posting = ref(false)
const reportOpen = ref(false)

const { statusMap: flowStatusMap, statusOptions: STATUS_OPTIONS } = useStatusFlow(() => props.projectId || detail.value?.project_id)
const STATUS = computed(() => {
  const m = {}
  Object.entries(flowStatusMap.value).forEach(([k, v]) => { m[k] = v.label })
  return m
})
const ISSUE_STATUS = { open: '待处理', in_progress: '处理中', resolved: '待验证', closed: '已关闭', rejected: '已拒绝' }
const SEVERITY = { critical: '致命', major: '严重', normal: '一般', minor: '建议' }
const PRIORITY = { high: '高', medium: '中', low: '低' }
const newIssue = ref({ content: '', severity: 'normal', priority: 'medium', assignee_id: null, due_date: '' })
const issueUsers = ref([])
const issueFormOpen = ref(false)

async function toggleIssueForm() {
  issueFormOpen.value = !issueFormOpen.value
  if (issueFormOpen.value && !issueUsers.value.length) {
    try { issueUsers.value = await get('/users/options') } catch { /* 处理人列表可选 */ }
  }
}
async function addIssue() {
  const content = String(newIssue.value.content || '').trim()
  if (!content) return ElMessage.warning('请描述缺陷/问题')
  try {
    await post(`/tasks/${detail.value.id}/issues`, { ...newIssue.value, content })
    newIssue.value = { content: '', severity: 'normal', priority: 'medium', assignee_id: null, due_date: '' }
    issueFormOpen.value = false
    await load()
    ElMessage.success('问题已登记')
    emit('saved')
  } catch (e) { ElMessage.error(e.message) }
}
async function issueAction(i, status) {
  try {
    await put(`/issues/${i.id}`, { status })
    await load()
    ElMessage.success('状态已更新')
    emit('saved')
  } catch (e) { ElMessage.error(e.message) }
}
function issueActions(i) {
  if (i.status === 'open') return [{ label: '开始处理', status: 'in_progress' }, { label: '拒绝', status: 'rejected' }]
  if (i.status === 'in_progress') return [{ label: '提交验证', status: 'resolved' }]
  if (i.status === 'resolved') return [{ label: '关闭', status: 'closed' }, { label: '重新打开', status: 'in_progress' }]
  return [{ label: '重新打开', status: 'open' }]
}

async function load() {
  if (!props.taskId) return
  loading.value = true
  try {
    detail.value = await get(`/tasks/${props.taskId}`)
    ensureStatusFlow(props.projectId || detail.value?.project_id)
  } catch (e) { ElMessage.error(e.message) }
  finally { loading.value = false }
}
watch(() => [props.modelValue, props.taskId], v => {
  if (v[0]) load()
})

async function changeStatus(s) {
  if (!detail.value || detail.value.status === s) return
  try {
    const res = await post(`/tasks/${detail.value.id}/status`, { status: s })
    ElMessage.success(res.message || '状态已更新')
    detail.value.status = s
    emit('saved')
  } catch (e) { ElMessage.error(e.message) }
}
async function addComment() {
  const content = comment.value.trim()
  if (!content) return ElMessage.warning('请输入评论内容')
  posting.value = true
  try {
    await post(`/tasks/${detail.value.id}/comments`, { content })
    comment.value = ''
    await load()
    ElMessage.success('评论已发送')
    emit('saved')
  } catch (e) { ElMessage.error(e.message) } finally { posting.value = false }
}
function fmt(t) {
  if (!t) return ''
  return String(t).replace('T', ' ').slice(5, 16)
}
</script>

<template>
  <el-drawer :model-value="modelValue" direction="btt" size="92%"
             @update:model-value="v => emit('update:modelValue', v)">
    <template #header>
      <div>
        <div class="m-sheet-title">任务详情</div>
        <div class="m-sheet-sub">{{ detail?.name || '' }}</div>
      </div>
    </template>

    <div v-if="detail" v-loading="loading">
      <div class="m-card tight">
        <div class="m-row" style="align-items:flex-start">
          <div class="grow">
            <div style="font-size:14px;font-weight:650;line-height:1.45">{{ detail.name }}</div>
            <div class="m-tiny" style="margin-top:4px">
              {{ detail.parent ? '父任务：' + detail.parent.name : '顶层任务' }}
            </div>
          </div>
          <span class="m-tag" :class="detail.progress >= 100 ? 'green' : detail.overdue ? 'red' : ''">
            {{ STATUS[detail.status] || detail.status }} · {{ detail.progress }}%
          </span>
        </div>
        <div class="m-row" style="margin-top:12px;gap:8px">
          <div class="m-progress"><i :style="{ width: detail.progress + '%' }" /></div>
        </div>
        <div class="m-tiny" style="margin-top:9px;line-height:1.8">
          负责人：{{ detail.owner?.name || '未指派' }} ·
          参与：{{ (detail.members || []).map(m => m.name).join('、') || '无' }}<br />
          周期：{{ detail.start_date }} ~ {{ detail.end_date }} ·
          预估 {{ detail.estimate_hours || 0 }}h / 累计 {{ detail.total_hours || 0 }}h
        </div>
        <div v-if="detail.description" class="m-sheet-box" style="margin-top:10px;white-space:pre-wrap;font-size:12.5px;line-height:1.7">
          {{ detail.description }}
        </div>
        <div class="m-form-actions" style="margin-top:14px">
          <el-button type="primary" @click="reportOpen = true"><el-icon><EditPen /></el-icon>今日上报</el-button>
        </div>
        <div v-if="!['pending', 'approved'].includes(detail.review_state)" style="margin-top:10px">
          <div class="m-tiny" style="margin-bottom:6px">快捷切换状态</div>
          <div class="m-chips" style="padding-bottom:0">
            <button v-for="s in STATUS_OPTIONS" :key="s.value" class="m-chip"
                    :class="{ active: detail.status === s.value }" @click="changeStatus(s.value)">{{ s.label }}</button>
          </div>
        </div>
        <div v-else class="m-tiny" style="margin-top:10px;color:#E6A23C">
          任务{{ detail.review_state === 'approved' ? '已验收完成' : '已提交验收' }}，状态不可修改。
        </div>
      </div>

      <div class="m-sheet-section">
        <h4>缺陷 / 问题（{{ (detail.issues || []).filter(i => i.status !== 'closed').length }}）</h4>
        <div v-if="!(detail.issues || []).length" class="m-tiny">暂无登记问题</div>
        <div v-else class="m-list">
          <div v-for="i in detail.issues" :key="i.id" class="m-card tight" style="margin:0">
            <div class="m-row">
              <span class="m-tag" :class="i.status === 'open' ? 'red' : i.status === 'resolved' ? 'blue' : 'orange'">{{ SEVERITY[i.severity] || '问题' }} · {{ PRIORITY[i.priority] || '中' }}</span>
              <span class="m-tiny">{{ ISSUE_STATUS[i.status] || i.status }}</span>
            </div>
            <div style="font-size:13px;margin-top:7px;line-height:1.5">{{ i.content || '问题记录' }}</div>
            <div v-if="i.impact" class="m-tiny" style="margin-top:4px;color:#E6A23C">影响：{{ i.impact }}</div>
            <div class="m-row" style="margin-top:6px;gap:8px">
              <span class="m-tiny">{{ i.reporter || '系统' }} · {{ fmt(i.created_at) }}</span>
              <span v-if="i.assignee_name" class="m-tiny">处理人 {{ i.assignee_name }}</span>
            </div>
            <div class="m-form-actions" style="margin-top:8px">
              <el-button v-for="a in issueActions(i)" :key="a.status" size="small" link type="primary" @click="issueAction(i, a.status)">{{ a.label }}</el-button>
            </div>
          </div>
        </div>
        <el-button size="small" style="width:100%;margin-top:10px" @click="toggleIssueForm">{{ issueFormOpen ? '收起登记表单' : '+ 登记缺陷/问题' }}</el-button>
        <div v-if="issueFormOpen" class="m-card tight" style="margin:8px 0 0">
          <el-input v-model="newIssue.content" type="textarea" :rows="2" maxlength="300" placeholder="描述缺陷现象或问题" />
          <div class="m-row" style="margin-top:8px;gap:8px">
            <el-select v-model="newIssue.severity" size="small" placeholder="严重程度">
              <el-option v-for="(label, key) in SEVERITY" :key="key" :label="label" :value="key" />
            </el-select>
            <el-select v-model="newIssue.priority" size="small" placeholder="优先级">
              <el-option v-for="(label, key) in PRIORITY" :key="key" :label="label" :value="key" />
            </el-select>
          </div>
          <el-select v-model="newIssue.assignee_id" size="small" clearable filterable placeholder="处理人" style="width:100%;margin-top:8px">
            <el-option v-for="u in issueUsers" :key="u.id" :label="u.name" :value="u.id" />
          </el-select>
          <el-date-picker v-model="newIssue.due_date" type="date" value-format="YYYY-MM-DD" size="small" placeholder="截止日期" style="width:100%;margin-top:8px" />
          <el-button type="primary" size="small" style="width:100%;margin-top:10px" @click="addIssue">提交</el-button>
        </div>
      </div>

      <div class="m-sheet-section">
        <h4>评论（{{ (detail.comments || []).length }}）</h4>
        <div v-if="!(detail.comments || []).length" class="m-tiny">暂无评论，来说两句吧</div>
        <div v-for="c in detail.comments" :key="c.id" class="m-card tight" style="margin:0 0 8px">
          <div class="m-row">
            <span class="m-tag gray">{{ c.name || '成员' }}</span>
            <span class="m-tiny">{{ fmt(c.created_at) }}</span>
          </div>
          <div style="font-size:13px;line-height:1.6;margin-top:7px;white-space:pre-wrap">{{ c.content }}</div>
        </div>
        <div style="margin-top:10px">
          <el-input v-model="comment" type="textarea" :rows="2" maxlength="500" show-word-limit
                    placeholder="输入评论，@姓名 可提及同事" />
          <el-button type="primary" size="small" style="margin-top:8px;width:100%" :loading="posting" @click="addComment">发送评论</el-button>
        </div>
      </div>
    </div>
    <div v-else-if="!loading" class="m-empty">任务不存在或无权访问</div>

    <ReportSheet v-model="reportOpen" :task="detail" @saved="() => { load(); emit('saved') }" />
  </el-drawer>
</template>
