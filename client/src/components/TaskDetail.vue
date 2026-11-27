<script setup>
import { ref, watch, computed, nextTick } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { get, post, upload, downloadFile, downloadBlob, del } from '../api.js'
import { store } from '../store.js'
import { ensureStatusFlow, useStatusFlow } from '../statusFlow.js'
import MarkdownView from './MarkdownView.vue'

const props = defineProps({
  modelValue: Boolean,
  task: Object,
  editable: { type: Boolean, default: true },
  readOnly: { type: Boolean, default: false }
})
const emit = defineEmits(['update:modelValue', 'saved', 'open-issues'])

const detail = ref(null)
const impact = ref(null)
const activities = ref([])
const comment = ref('')
const sending = ref(false)
const loading = ref(false)
const uploading = ref(false)
const fileInput = ref(null)
const imgViewer = ref({ show: false, url: '', name: '' })
const taskDocs = ref([])
const docFileInput = ref(null)
const docVersionInput = ref(null)
const docVersionTarget = ref(null)
const docVersionNote = ref('')
const docUploading = ref(false)
const docPreview = ref({ show: false, title: '', content: '' })
const docHistory = ref({ show: false, title: '', versions: [] })
const descVersions = ref([])
const descHistoryDialog = ref(false)

const { statusMap: flowStatusMap, statusOptions: STATUS_OPTIONS } = useStatusFlow(() => detail.value?.project_id || props.task?.project_id)
const statusMap = computed(() => {
  const m = {}
  Object.entries(flowStatusMap.value).forEach(([k, v]) => { m[k] = [v.label, v.type] })
  return m
})
const priorityMap = { low: ['低', 'info'], medium: ['中', 'primary'], high: ['高', 'warning'], urgent: ['紧急', 'danger'] }
const issueStatusMap = {
  open: ['待处理', 'danger'], in_progress: ['处理中', 'warning'], resolved: ['待验证', 'primary'],
  closed: ['已关闭', 'success'], rejected: ['已拒绝', 'info']
}
const issueSeverityMap = {
  critical: ['致命', 'danger'], major: ['严重', 'warning'], normal: ['一般', 'info'], minor: ['建议', 'info']
}

const statusLabel = computed(() => detail.value ? statusMap.value[detail.value.status] || ['未知', 'info'] : ['', ''])
const priorityLabel = computed(() => detail.value ? priorityMap[detail.value.priority] || ['中', 'primary'] : ['', ''])

const canEditStatus = computed(() => {
  const d = detail.value
  if (!d || props.readOnly) return false
  const uid = store.user?.id
  const involved = props.editable || d.owner_id === uid || (d.members || []).some(m => m.id === uid)
  return involved && d.is_leaf && d.progress < 100 && !['pending', 'approved'].includes(d.review_state)
})

async function changeStatus(status) {
  try {
    const res = await post(`/tasks/${props.task.id}/status`, { status })
    ElMessage.success(res.message)
    detail.value.status = status
    emit('saved')
  } catch (e) {
    ElMessage.error(e.message)
    await load()
  }
}

/** 基线延迟天数：正数表示比基线晚 */
const baselineDelay = computed(() => {
  const d = detail.value
  if (!d?.baseline_end) return null
  const a = new Date(d.baseline_end + 'T00:00:00')
  const b = new Date(d.end_date + 'T00:00:00')
  return Math.round((b - a) / 86400000)
})

watch(() => props.modelValue, v => { if (v) { comment.value = ''; mentionShow.value = false; loadMentionUsers(); load() } })

async function load() {
  if (!props.task?.id) return
  loading.value = true
  try {
    const [d, im, acts] = await Promise.all([
      get(`/tasks/${props.task.id}`),
      get(`/tasks/${props.task.id}/impact`).catch(() => null),
      get(`/tasks/${props.task.id}/activities`).catch(() => [])
    ])
    detail.value = d
    ensureStatusFlow(d.project_id || props.task?.project_id)
    impact.value = im
    activities.value = acts || []
    await Promise.all([loadTaskDocs(), loadDescVersions()])
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    loading.value = false
  }
}

/* ---------- 任务文档（统一文档模型） ---------- */
async function loadTaskDocs() {
  if (!detail.value?.project_id) return
  try {
    taskDocs.value = await get(`/projects/${detail.value.project_id}/documents?task_id=${props.task.id}`)
  } catch { taskDocs.value = [] }
}

async function loadDescVersions() {
  try {
    descVersions.value = await get(`/tasks/${props.task.id}/description-versions`)
  } catch { descVersions.value = [] }
}

const isMdDoc = d => d.doc_type === 'markdown'
const isImgDoc = d => /\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(d.file_name || '')
const isPdfDoc = d => /\.pdf$/i.test(d.file_name || '')

function pickDocFile() {
  docFileInput.value?.click()
}

async function onDocFileChange(e) {
  const files = [...(e.target.files || [])]
  e.target.value = ''
  if (!files.length) return
  const tooBig = files.find(f => f.size > 50 * 1024 * 1024)
  if (tooBig) return ElMessage.warning(`文件「${tooBig.name}」超过 50MB`)
  docUploading.value = true
  try {
    for (const file of files) {
      await upload(`/projects/${detail.value.project_id}/documents`, file, {
        title: file.name.replace(/\.[^.]+$/, ''),
        category: 'task-attachment',
        task_id: props.task.id,
        change_note: '任务附件上传'
      })
    }
    ElMessage.success('任务文档已上传')
    await loadTaskDocs()
    await load()
    emit('saved')
  } catch (err) {
    ElMessage.error(err.message)
  } finally {
    docUploading.value = false
  }
}

async function pickDocVersion(doc) {
  try {
    const { value } = await ElMessageBox.prompt(`为「${doc.title}」上传新版本，请填写变更说明`, '更新文档版本', {
      confirmButtonText: '选择文件', cancelButtonText: '取消',
      inputValidator: v => !!String(v || '').trim() || '请填写变更说明'
    })
    docVersionNote.value = value
    docVersionTarget.value = doc
    docVersionInput.value?.click()
  } catch { /* 取消 */ }
}

async function onDocVersionChange(e) {
  const file = e.target.files?.[0]
  e.target.value = ''
  if (!file || !docVersionTarget.value) return
  if (file.size > 50 * 1024 * 1024) return ElMessage.warning('文件超过 50MB')
  docUploading.value = true
  try {
    await upload(`/documents/${docVersionTarget.value.id}/versions`, file, { change_note: docVersionNote.value })
    ElMessage.success('新版本已上传')
    await loadTaskDocs()
    emit('saved')
  } catch (err) {
    ElMessage.error(err.message)
  } finally {
    docUploading.value = false
  }
}

async function downloadTaskDoc(doc) {
  try {
    await downloadFile(`/document-versions/${doc.current_version_id}/download`, doc.file_name || doc.title)
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function previewTaskDoc(doc) {
  try {
    const detailDoc = await get(`/documents/${doc.id}`)
    if (doc.doc_type === 'markdown') {
      docPreview.value = { show: true, title: doc.title, content: detailDoc.current?.content || '' }
    } else if (isImgDoc(doc)) {
      const { blob } = await downloadBlob(`/document-versions/${doc.current_version_id}/download`)
      if (imgViewer.value.url) URL.revokeObjectURL(imgViewer.value.url)
      imgViewer.value = { show: true, url: URL.createObjectURL(blob), name: doc.title }
    } else if (isPdfDoc(doc)) {
      await downloadFile(`/document-versions/${doc.current_version_id}/download`, doc.file_name || doc.title)
    } else {
      await downloadFile(`/document-versions/${doc.current_version_id}/download`, doc.file_name || doc.title)
    }
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function removeTaskDoc(doc) {
  try {
    await ElMessageBox.confirm(`删除任务文档「${doc.title}」？`, '删除文档', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' })
    await del(`/documents/${doc.id}`)
    ElMessage.success('文档已删除')
    await loadTaskDocs()
    emit('saved')
  } catch (e) {
    if (e !== 'cancel' && e?.message) ElMessage.error(e.message)
  }
}

async function showDocHistory(doc) {
  try {
    const d = await get(`/documents/${doc.id}`)
    docHistory.value = { show: true, title: doc.title, versions: d.versions || [] }
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function downloadDocVersion(v) {
  try {
    await downloadFile(`/document-versions/${v.id}/download`, v.file_name || '版本文件')
  } catch (e) {
    ElMessage.error(e.message)
  }
}

function previewDocVersion(v) {
  docPreview.value = { show: true, title: `${docHistory.value.title} · v${v.version}`, content: v.content || '' }
}

/* ---------- 验收（DoD） ---------- */
async function review(approve) {
  let text = ''
  try {
    const r = await ElMessageBox.prompt(
      approve ? '确认该任务已完成并符合验收标准？可填写验收意见。' : '请填写驳回原因，任务将退回继续完善。',
      approve ? '验收通过' : '验收驳回',
      {
        confirmButtonText: approve ? '通过验收' : '确认驳回',
        cancelButtonText: '取消',
        inputPlaceholder: approve ? '验收意见（可选）' : '驳回原因（建议填写）',
        inputValidator: v => approve || !!String(v || '').trim() || '请填写驳回原因'
      }
    )
    text = r.value || ''
  } catch { return }
  try {
    const res = await post(`/tasks/${props.task.id}/review`, { approve, comment: text })
    ElMessage.success(res.message)
    await load()
    emit('saved')
  } catch (e) {
    ElMessage.error(e.message)
  }
}

/* ---------- 评论 ---------- */
const commentInput = ref(null)
const mentionShow = ref(false)
const mentionQuery = ref('')
const mentionIndex = ref(0)
const mentionUsers = ref([])
let mentionStart = -1   // 光标前 '@' 的下标

async function loadMentionUsers() {
  if (mentionUsers.value.length) return
  try { mentionUsers.value = await get('/users/options') } catch { /* 忽略 */ }
}

const mentionList = computed(() => {
  const q = mentionQuery.value
  const list = mentionUsers.value.filter(u => !q || u.name.includes(q) || (u.title || '').includes(q))
  return list.slice(0, 8)
})

/** 输入时检测光标前的 @关键字，弹出同事列表（兼容 el-input 回调传值/原生事件） */
function onCommentInput(e) {
  const el = (e && e.target) || commentInput.value?.$el?.querySelector?.('textarea') || commentInput.value?.textarea
  if (!el) return
  const pos = el.selectionStart ?? comment.value.length
  const before = comment.value.slice(0, pos)
  const m = before.match(/@([^\s@]*)$/)
  if (m) {
    mentionStart = pos - m[0].length
    mentionQuery.value = m[1]
    mentionIndex.value = 0
    mentionShow.value = true
    loadMentionUsers()
  } else {
    mentionShow.value = false
  }
}

function pickMention(u) {
  const before = comment.value.slice(0, mentionStart)
  const after = comment.value.slice(mentionStart + 1 + mentionQuery.value.length)
  comment.value = `${before}@${u.name} ${after}`
  mentionShow.value = false
  nextTick(() => {
    const el = commentInput.value?.textarea
      || commentInput.value?.$el?.querySelector?.('textarea')
    if (!el) return
    const p = mentionStart + u.name.length + 2
    el.focus()
    if (typeof el.setSelectionRange === 'function') el.setSelectionRange(p, p)
  })
}

function onCommentKeydown(e) {
  if (!mentionShow.value || !mentionList.value.length) return
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    mentionIndex.value = (mentionIndex.value + 1) % mentionList.value.length
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    mentionIndex.value = (mentionIndex.value - 1 + mentionList.value.length) % mentionList.value.length
  } else if (e.key === 'Enter' || e.key === 'Tab') {
    e.preventDefault()
    pickMention(mentionList.value[mentionIndex.value])
  } else if (e.key === 'Escape') {
    mentionShow.value = false
  }
}

/** 评论内容中高亮 @同事 */
function renderComment(text) {
  const esc = String(text || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  if (!mentionUsers.value.length) return esc
  let html = esc
  mentionUsers.value.forEach(u => {
    html = html.split(`@${u.name}`).join(`<span class="mention-tag">@${u.name}</span>`)
  })
  return html
}

async function sendComment() {
  const content = comment.value.trim()
  if (!content) return
  sending.value = true
  try {
    await post(`/tasks/${props.task.id}/comments`, { content })
    comment.value = ''
    mentionShow.value = false
    await load()
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    sending.value = false
  }
}

function fmtSize(n) {
  if (n == null) return ''
  if (n < 1024) return n + ' B'
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
  return (n / 1024 / 1024).toFixed(1) + ' MB'
}

function time(t) {
  if (!t) return ''
  const d = new Date(String(t).replace(' ', 'T'))
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function isImage(name) {
  return /\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(name || '')
}

const money = v => '¥' + Number(v || 0).toLocaleString('zh-CN', { maximumFractionDigits: 0 })

function pickFile() {
  fileInput.value?.click()
}

async function onFileChange(e) {
  const files = [...(e.target.files || [])]
  e.target.value = ''
  if (!files.length) return
  const tooBig = files.find(f => f.size > 20 * 1024 * 1024)
  if (tooBig) return ElMessage.warning(`文件「${tooBig.name}」超过 20MB，未上传`)
  uploading.value = true
  try {
    for (const file of files) await upload(`/tasks/${props.task.id}/attachments`, file)
    ElMessage.success(files.length > 1 ? `${files.length} 个附件已上传` : '附件已上传')
    await load()
    emit('saved')
  } catch (err) {
    ElMessage.error(err.message)
  } finally {
    uploading.value = false
  }
}

async function preview(att) {
  if (isImage(att.name)) {
    try {
      const { blob } = await downloadBlob(`/attachments/${att.id}`)
      if (imgViewer.value.url) URL.revokeObjectURL(imgViewer.value.url)
      imgViewer.value = { show: true, url: URL.createObjectURL(blob), name: att.name }
    } catch (e) {
      ElMessage.error(e.message)
    }
  } else {
    downloadFile(`/attachments/${att.id}`, att.name)
  }
}

async function removeAtt(att) {
  try {
    await ElMessageBox.confirm(`确定删除附件「${att.name}」吗？`, '删除附件', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' })
  } catch { return }
  try {
    await del(`/attachments/${att.id}`)
    ElMessage.success('附件已删除')
    await load()
    emit('saved')
  } catch (e) {
    ElMessage.error(e.message)
  }
}
</script>

<template>
  <el-drawer
    :model-value="modelValue" title="任务详情" size="640px"
    @update:model-value="v => emit('update:modelValue', v)"
  >
    <div v-if="detail" v-loading="loading" style="display:flex;flex-direction:column;height:100%;margin:-20px">
      <!-- 头部 -->
      <div style="background:#f6f9ff;border-radius:0;padding:16px 20px;border-bottom:1px solid #eef0f5">
        <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start">
          <div style="font-size:16px;font-weight:600;line-height:1.4">{{ detail.name }}</div>
          <div style="display:flex;gap:6px;flex-shrink:0;flex-wrap:wrap;justify-content:flex-end">
            <el-tag v-if="detail.critical" type="danger" size="small" effect="dark">关键路径</el-tag>
            <el-tag v-if="detail.review_state === 'pending'" type="warning" size="small">待验收</el-tag>
            <el-tag v-else-if="detail.review_state === 'approved'" type="success" size="small">已验收</el-tag>
            <el-tag :type="statusLabel[1]" size="small">{{ statusLabel[0] }}</el-tag>
            <el-tag :type="priorityLabel[1]" size="small">优先级 {{ priorityLabel[0] }}</el-tag>
          </div>
        </div>
        <div v-if="detail.parent" style="font-size:12px;color:var(--pm-text-2);margin-top:5px">
          父任务：{{ detail.parent.name }}
        </div>
        <div v-if="detail.critical" style="font-size:12px;color:#f56c6c;margin-top:5px">
          ⚠ 关键路径任务：浮动时间 {{ detail.float_days }} 天，延期将直接顺延项目完工日
        </div>
      </div>

      <div style="flex:1;overflow:auto;padding:16px 20px">
        <!-- 说明 -->
        <div class="sec-title" style="display:flex;justify-content:space-between;align-items:center">
          <span>任务说明</span>
          <el-button v-if="descVersions.length" size="small" text type="primary" @click="descHistoryDialog = true">
            历史版本（{{ descVersions.length }}）
          </el-button>
        </div>
        <div class="desc-box">
          <MarkdownView :content="detail.description" empty-text="暂无说明，可在「编辑」中补充任务背景、交付标准、验收清单等（支持 Markdown）" />
        </div>

        <!-- 完成定义（DoD） -->
        <div v-if="detail.review_state === 'pending'" class="review-box">
          <div>
            <b>完成待验收</b>
            <div class="sub2">累计工时已达预估（{{ detail.total_hours }}/{{ detail.estimate_hours }}h），进度暂按 99% 计，等待项目经理验收。</div>
          </div>
          <div v-if="editable" style="display:flex;gap:8px;flex-shrink:0">
            <el-button size="small" type="success" @click="review(true)">通过验收</el-button>
            <el-button size="small" type="danger" plain @click="review(false)">驳回</el-button>
          </div>
        </div>
        <div v-else-if="detail.review_state === 'approved'" class="review-box ok">
          <div>
            <b>已完成并验收通过</b>
            <div class="sub2">验收人 {{ detail.reviewer?.name || '—' }} · {{ (detail.confirmed_at || '').slice(0, 16) }}</div>
          </div>
        </div>

        <!-- 基本信息 -->
        <div class="sec-title">基本信息</div>
        <div class="info-grid">
          <div class="info-item"><span class="k">负责人</span>
            <span class="v" v-if="detail.owner">
              <i class="dot" :style="{ background: detail.owner.color }" />{{ detail.owner.name }}
            </span>
            <span class="v" v-else style="color:#b8c1d1">未指派</span>
          </div>
          <div class="info-item"><span class="k">计划时间</span>
            <span class="v" :style="{ color: detail.overdue ? '#f56c6c' : '' }">{{ detail.start_date }} ~ {{ detail.end_date }}</span>
          </div>
          <div class="info-item"><span class="k">当前进度</span>
            <span class="v">
              <el-progress :percentage="detail.progress" :stroke-width="8" style="width:110px" :status="detail.progress >= 100 ? 'success' : ''" />
              <el-tooltip content="进度 = 累计投入工时 ÷ 预估工时，由系统自动计算；完成需验收" placement="top">
                <span style="font-size:11px;color:#9aa5b8;margin-left:6px">系统计算</span>
              </el-tooltip>
            </span>
          </div>
          <div class="info-item"><span class="k">任务状态</span>
            <span class="v">
              <el-select v-if="canEditStatus" :model-value="detail.status" size="small" style="width:110px"
                         @change="changeStatus">
                <el-option v-for="s in STATUS_OPTIONS" :key="s.value" :label="s.label" :value="s.value" />
              </el-select>
              <el-tag v-else size="small" :type="statusLabel[1]">{{ statusLabel[0] }}</el-tag>
              <span v-if="canEditStatus" style="font-size:11px;color:#9aa5b8;margin-left:6px">完成需工时达标后自动提交验收</span>
            </span>
          </div>
          <div class="info-item wide" v-if="detail.is_leaf"><span class="k">工时</span>
            <span class="v" v-if="detail.is_leaf">
              <span class="hour-pill">累计 <b>{{ detail.total_hours ?? 0 }}h</b></span>
              <span class="hour-pill">预估 <b>{{ detail.estimate_hours || 0 }}h</b></span>
              <span class="hour-pill muted">剩余 {{ Math.max(0, Math.round(((detail.estimate_hours || 0) - (detail.total_hours || 0)) * 10) / 10) }}h</span>
              <span class="hour-pill muted">今日 {{ detail.today_hours || 0 }}h</span>
            </span>
            <span class="v" v-else style="color:#9aa5b8">父任务进度由子任务汇总，预估合计 {{ detail.estimate_hours || 0 }}h</span>
          </div>
          <div class="info-item wide" v-if="detail.is_leaf && detail.cost_visible && detail.hours_breakdown?.approved">
            <span class="k">工时成本</span>
            <span class="v">
              <span class="hour-pill">已审 <b>{{ money(detail.hours_breakdown.approved.cost) }}</b>（{{ detail.hours_breakdown.approved.hours }}h）</span>
              <span class="hour-pill warn" v-if="detail.hours_breakdown.pending.hours">待审 {{ detail.hours_breakdown.pending.hours }}h</span>
              <span class="hour-pill danger" v-if="detail.hours_breakdown.rejected.hours">驳回 {{ detail.hours_breakdown.rejected.hours }}h</span>
            </span>
          </div>
          <div class="info-item wide" v-if="impact"><span class="k">对项目贡献</span>
            <span class="v">已贡献 {{ impact.contribution }}% · 完成可提升 {{ impact.potential }}%（工期占比 {{ impact.weight_share }}%）</span>
          </div>
          <div class="info-item wide" v-if="detail.baseline_end"><span class="k">计划基线</span>
            <span class="v">
              {{ detail.baseline_start }} ~ {{ detail.baseline_end }}
              <el-tag v-if="baselineDelay > 0" type="danger" size="small" effect="plain" style="margin-left:6px">晚 {{ baselineDelay }} 天</el-tag>
              <el-tag v-else-if="baselineDelay < 0" type="success" size="small" effect="plain" style="margin-left:6px">提前 {{ -baselineDelay }} 天</el-tag>
            </span>
          </div>
          <div class="info-item"><span class="k">浮动时间</span>
            <span class="v">
              <template v-if="detail.float_days == null">—</template>
              <el-tag v-else :type="detail.critical ? 'danger' : 'success'" size="small" effect="plain">
                {{ detail.float_days }} 天{{ detail.critical ? '（关键）' : '' }}
              </el-tag>
            </span>
          </div>
          <div class="info-item"><span class="k">前置任务</span>
            <span class="v" v-if="detail.pred">{{ detail.pred.name }}（进度 {{ detail.pred.progress }}%）</span>
            <span class="v" v-else style="color:#b8c1d1">无</span>
          </div>
          <div class="info-item" v-if="detail.requirement"><span class="k">所属需求</span>
            <span class="v">{{ detail.requirement.title }}</span>
          </div>
          <div class="info-item" v-if="detail.milestone"><span class="k">所属里程碑</span>
            <span class="v">{{ detail.milestone.name }}（{{ detail.milestone.due_date }}）</span>
          </div>
          <div class="info-item"><span class="k">所属迭代</span>
            <span class="v" v-if="detail.sprint">{{ detail.sprint.name }}</span>
            <span class="v" v-else style="color:#b8c1d1">待规划</span>
          </div>
          <div class="info-item" style="grid-column:1/-1"><span class="k">参与人</span>
            <span class="v" v-if="detail.members?.length" style="flex-wrap:wrap">
              <el-tag v-for="m in detail.members" :key="m.id" size="small" effect="plain" style="margin:0 6px 4px 0">
                {{ m.name }}<template v-if="m.title"> · {{ m.title }}</template>
              </el-tag>
            </span>
            <span class="v" v-else style="color:#b8c1d1">无</span>
          </div>
        </div>

        <el-alert v-if="detail.dep_conflicts?.length" type="warning" :closable="false" show-icon style="margin-top:10px"
                  :title="`依赖冲突：最早可于 ${detail.dep_conflicts[0].earliest_start} 开始（前置任务「${detail.dep_conflicts[0].pred_name}」尚未结束）`" />

        <!-- 任务文档 -->
        <div class="sec-title" style="display:flex;justify-content:space-between;align-items:center">
          <span>任务文档（{{ taskDocs.length }}）</span>
          <el-button v-if="!readOnly" size="small" type="primary" plain :loading="docUploading" @click="pickDocFile">上传文档</el-button>
        </div>
        <div v-if="docUploading" style="font-size:12px;color:#409eff;margin:6px 0">正在上传，请稍候…</div>
        <input ref="docFileInput" type="file" multiple style="display:none" @change="onDocFileChange" />
        <input ref="docVersionInput" type="file" style="display:none" @change="onDocVersionChange" />
        <div v-if="taskDocs.length" class="att-list">
          <div v-for="d in taskDocs" :key="d.id" class="att-item">
            <div class="att-icon" :class="{ img: isImgDoc(d) }">
              <span style="font-size:10px;font-weight:700">{{ isMdDoc(d) ? 'MD' : (isImgDoc(d) ? 'IMG' : (isPdfDoc(d) ? 'PDF' : 'DOC')) }}</span>
            </div>
            <div class="att-meta" @click="previewTaskDoc(d)" title="点击预览/下载">
              <div class="att-name">{{ d.title }}</div>
              <div class="att-sub">v{{ d.version }} · {{ fmtSize(d.size) }} · {{ d.version_user || '—' }} · {{ time(d.version_at || d.updated_at) }}</div>
            </div>
            <div class="att-ops">
              <el-button link type="primary" size="small" @click="previewTaskDoc(d)">预览</el-button>
              <el-button link size="small" @click="downloadTaskDoc(d)">下载</el-button>
              <el-button link size="small" @click="showDocHistory(d)">历史</el-button>
              <el-button v-if="!readOnly" link type="success" size="small" @click="pickDocVersion(d)">更新</el-button>
              <el-button v-if="!readOnly" link type="danger" size="small" @click="removeTaskDoc(d)">删除</el-button>
            </div>
          </div>
        </div>
        <div v-else class="att-empty">暂无任务文档，支持上传需求、设计、测试报告等（单个 ≤ 50MB）</div>

        <!-- 进度日志 -->
        <div class="sec-title">进度日志（{{ detail.logs?.length || 0 }}）</div>
        <div v-if="detail.logs?.length" class="log-list">
          <div v-for="l in detail.logs" :key="l.id" class="log-item">
            <div class="log-dot" :style="{ background: l.progress >= 100 ? '#67c23a' : (l.progress > 0 ? '#409eff' : '#c0c4cc') }" />
            <div class="log-body">
              <div class="log-line">
                <b>{{ l.progress }}%</b>
                <span class="tag-soft" v-if="l.hours">+{{ l.hours }}h</span>
                <el-tag v-if="l.approval === 'pending'" size="small" type="warning" effect="plain">待审批</el-tag>
                <el-tag v-else-if="l.approval === 'rejected'" size="small" type="danger" effect="plain">已驳回</el-tag>
                <span class="log-user">{{ l.user_name || '匿名' }}</span>
                <span class="log-date">{{ l.date }}</span>
              </div>
              <div v-if="l.note" class="log-note">{{ l.note }}</div>
            </div>
          </div>
        </div>
        <div v-else class="att-empty">暂无进度日志</div>

        <!-- 问题 -->
        <div class="sec-title" style="display:flex;justify-content:space-between;align-items:center">
          <span>问题记录（{{ detail.issues?.length || 0 }}）</span>
          <el-button v-if="!readOnly" size="small" plain type="warning" @click="emit('open-issues', detail)">查看 / 登记缺陷</el-button>
        </div>
        <div v-if="detail.issues?.length" class="issue-brief">
          <div v-for="i in detail.issues.slice(0, 3)" :key="i.id" class="issue-line">
            <el-tag v-if="i.severity" :type="issueSeverityMap[i.severity]?.[1] || 'info'" size="small" effect="plain" style="flex-shrink:0">
              {{ issueSeverityMap[i.severity]?.[0] || '一般' }}
            </el-tag>
            <el-tag :type="issueStatusMap[i.status]?.[1] || 'info'" size="small" style="flex-shrink:0">
              {{ issueStatusMap[i.status]?.[0] || i.status }}
            </el-tag>
            <span :style="{ textDecoration: ['closed','rejected'].includes(i.status) ? 'line-through' : 'none', color: ['closed','rejected'].includes(i.status) ? '#9aa5b8' : '#1f2d3d' }">
              {{ i.content }}
            </span>
          </div>
          <div v-if="detail.issues.length > 3" style="font-size:12px;color:#9aa5b8;margin-top:6px">
            另有 {{ detail.issues.length - 3 }} 条，点击上方按钮查看全部
          </div>
        </div>
        <div v-else class="att-empty">暂无问题记录</div>

        <!-- 评论 -->
        <div class="sec-title">评论（{{ detail.comments?.length || 0 }}）</div>
        <div v-if="detail.comments?.length" class="comment-list">
          <div v-for="c in detail.comments" :key="c.id" class="comment-item">
            <span class="avatar" :style="{ background: c.color || '#409EFF' }">{{ (c.name || '?').slice(0, 1) }}</span>
            <div style="flex:1;min-width:0">
              <div class="comment-head"><b>{{ c.name || '匿名' }}</b><span class="log-date">{{ (c.created_at || '').slice(0, 16) }}</span></div>
              <div class="comment-body" v-html="renderComment(c.content)"></div>
            </div>
          </div>
        </div>
        <div v-else class="att-empty">暂无评论，发第一条讨论吧</div>
        <div v-if="!readOnly" style="margin-top:10px">
          <div class="comment-input-wrap">
            <div v-if="mentionShow && mentionList.length" class="mention-popup">
              <div class="mention-title">选择要 @ 的同事</div>
              <div v-for="(u, i) in mentionList" :key="u.id" class="mention-item"
                   :class="{ active: i === mentionIndex }"
                   @mousedown.prevent="pickMention(u)"
                   @mouseenter="mentionIndex = i">
                <span class="avatar" :style="{ background: u.color || '#409EFF', width: '20px', height: '20px', fontSize: '10px' }">
                  {{ (u.name || '?').slice(0, 1) }}
                </span>
                <span class="mention-name">{{ u.name }}</span>
                <span class="mention-title-txt">{{ u.title || u.role }}</span>
              </div>
            </div>
            <el-input ref="commentInput" v-model="comment" type="textarea" :rows="2" maxlength="1000" show-word-limit
                      placeholder="补充进展、讨论方案，输入 @ 选择同事…（发布后会通知任务负责人）"
                      @input="onCommentInput" @keydown="onCommentKeydown"
                      @click="onCommentInput" @blur="() => setTimeout(() => mentionShow = false, 150)" />
          </div>
          <div style="text-align:right;margin-top:8px">
            <el-button type="primary" size="small" :loading="sending" :disabled="!comment.trim()" @click="sendComment">发表评论</el-button>
          </div>
        </div>

        <!-- 活动动态 -->
        <div class="sec-title">活动动态（{{ activities.length }}）</div>
        <div v-if="activities.length" class="act-list">
          <div v-for="a in activities" :key="a.id" class="act-item">
            <span class="act-dot"></span>
            <div style="flex:1;min-width:0">
              <div style="font-size:12.5px;line-height:1.5"><b>{{ a.user_name || '系统' }}</b> {{ a.detail }}</div>
              <div class="sub2">{{ (a.created_at || '').slice(0, 16) }}</div>
            </div>
          </div>
        </div>
        <div v-else class="att-empty">暂无动态</div>
      </div>

      <!-- 底部 -->
      <div style="border-top:1px solid #eef0f5;padding:12px 20px;display:flex;justify-content:flex-end;gap:8px;flex-shrink:0">
        <el-button @click="emit('update:modelValue', false)">关闭</el-button>
        <el-button v-if="editable" type="primary" @click="emit('update:modelValue', false); emit('edit', detail)">编辑任务</el-button>
      </div>

      <el-dialog v-model="descHistoryDialog" title="任务说明历史" width="720px" append-to-body>
        <div v-for="v in descVersions" :key="v.id" class="version-item">
          <div><b>{{ (v.created_at || '').slice(0, 16) }}</b> · {{ v.user_name || '—' }} · {{ v.change_note || '更新任务说明' }}</div>
          <el-collapse style="margin-top:6px">
            <el-collapse-item title="查看内容"><MarkdownView :content="v.content" /></el-collapse-item>
          </el-collapse>
        </div>
        <div v-if="!descVersions.length" class="att-empty">暂无历史版本</div>
      </el-dialog>

      <el-dialog v-model="docPreview.show" :title="docPreview.title" width="760px" append-to-body>
        <MarkdownView :content="docPreview.content" />
      </el-dialog>

      <el-dialog v-model="docHistory.show" :title="`版本历史 · ${docHistory.title}`" width="720px" append-to-body>
        <div v-for="v in docHistory.versions" :key="v.id" class="version-item">
          <div style="display:flex;justify-content:space-between;gap:12px">
            <div style="min-width:0">
              <div><b>v{{ v.version }}</b></div>
              <div style="font-size:12px;color:#6b778c;margin-top:2px">{{ v.change_note || '无变更说明' }}</div>
              <div style="font-size:11px;color:#9aa5b8;margin-top:2px">{{ v.uploaded_by_name || '—' }} · {{ (v.created_at || '').slice(0, 16) }}</div>
            </div>
            <div style="display:flex;gap:4px;flex-shrink:0">
              <el-button v-if="v.content" size="small" text type="primary" @click="previewDocVersion(v)">查看</el-button>
              <el-button size="small" text @click="downloadDocVersion(v)">下载</el-button>
            </div>
          </div>
        </div>
        <div v-if="!docHistory.versions.length" class="att-empty">暂无版本记录</div>
      </el-dialog>

      <el-image-viewer
        v-if="imgViewer.show" :url-list="[imgViewer.url]" :initial-index="0" teleported
        @close="imgViewer.show = false"
      />
    </div>
  </el-drawer>
</template>

<style scoped>
.sec-title { font-size:13px;font-weight:600;color:#4a5568;margin:16px 0 8px; }
.sec-title:first-child { margin-top:0; }
.desc-box { background:#f8fafc;border:1px solid #eef0f5;border-radius:8px;padding:11px 13px;font-size:13px;line-height:1.7;white-space:pre-wrap;min-height:44px;color:#3a4556; }
.info-grid { display:grid;grid-template-columns:1fr 1fr;gap:8px 16px;background:#f8fafc;border:1px solid #eef0f5;border-radius:8px;padding:11px 13px; }
.info-item { display:flex;gap:8px;align-items:center;font-size:12.5px;min-width:0; }
.info-item.wide { grid-column:1 / -1;align-items:flex-start;padding-top:1px;border-top:1px dashed #eef0f5; }
.info-item.wide:first-child { border-top:0;padding-top:0; }
.info-item .k { color:#9aa5b8;flex-shrink:0;width:64px;line-height:22px; }
.info-item.wide .k { padding-top:0; }
.info-item .v { color:#1f2d3d;display:flex;align-items:center;min-width:0;flex-wrap:wrap;line-height:1.7; }
/* 工时/成本胶囊：避免长文本在半列内挤压换行 */
.hour-pill {
  display:inline-flex;align-items:center;white-space:nowrap;
  background:#fff;border:1px solid #e6ebf3;border-radius:6px;
  padding:1px 8px;margin:2px 6px 2px 0;font-size:12px;color:#4a5568;line-height:20px;
}
.hour-pill b { color:#1f2d3d;font-weight:600;margin-left:3px; }
.hour-pill.muted { background:transparent;border-color:transparent;color:#9aa5b8;padding-left:0; }
.hour-pill.warn { background:#fff7e8;border-color:#f5e3c0;color:#b8801f; }
.hour-pill.danger { background:#fdeeee;border-color:#f6d5d5;color:#c0453f; }
.dot { width:8px;height:8px;border-radius:50%;display:inline-block;margin-right:5px; }
.att-list { display:flex;flex-direction:column;gap:7px; }
.att-item { display:flex;align-items:center;gap:10px;border:1px solid #eef0f5;border-radius:8px;padding:8px 11px;background:#fff;transition:.15s; }
.att-item:hover { border-color:#c6dcff;background:#fafcff; }
.att-icon { width:32px;height:32px;border-radius:7px;background:#eef3ff;color:#409eff;display:flex;align-items:center;justify-content:center;flex-shrink:0; }
.att-icon.img { background:#eefaf3;color:#67c23a; }
.version-item { padding:9px 0; border-bottom:1px dashed #eef0f5; font-size:12.5px; }
.version-item:last-child { border-bottom:0; }
.att-meta { flex:1;min-width:0;cursor:pointer; }
.att-name { font-size:13px;color:#1f2d3d;overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
.att-sub { font-size:11px;color:#9aa5b8;margin-top:2px; }
.att-ops { flex-shrink:0; }
.att-empty { font-size:12.5px;color:#b8c1d1;background:#f8fafc;border:1px dashed #e3e8f0;border-radius:8px;padding:12px;text-align:center; }
.comment-input-wrap { position:relative; }
.mention-popup {
  position:absolute; left:0; right:0; bottom:calc(100% + 6px); z-index:20;
  background:#fff; border:1px solid #e6ebf3; border-radius:10px;
  box-shadow:0 8px 24px rgba(31,45,61,.14); padding:6px; max-height:240px; overflow:auto;
}
.mention-title { font-size:11px;color:#9aa5b8;padding:3px 8px 6px; }
.mention-item { display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:7px;cursor:pointer;font-size:13px; }
.mention-item.active { background:#eef2ff; }
.mention-item:hover { background:#f6f9ff; }
.mention-name { font-weight:600;color:#1f2d3d; }
.mention-title-txt { font-size:11.5px;color:#9aa5b8;margin-left:auto; }
.comment-body :deep(.mention-tag), .comment-body .mention-tag {
  color:#2f6bff;background:#eef2ff;border-radius:4px;padding:0 4px;font-weight:600;
}
.log-list { display:flex;flex-direction:column; }
.log-item { display:flex;gap:10px;padding-bottom:12px;position:relative; }
.log-item:not(:last-child)::before { content:'';position:absolute;left:4px;top:14px;bottom:0;width:1px;background:#e8edf5; }
.log-dot { width:9px;height:9px;border-radius:50%;flex-shrink:0;margin-top:4px;position:relative;z-index:1; }
.log-body { flex:1;min-width:0; }
.log-line { font-size:13px;display:flex;gap:10px;align-items:baseline; }
.log-line b { color:#409eff;font-size:13.5px; }
.log-user { color:#6b778c;font-size:12px; }
.log-date { color:#b8c1d1;font-size:11.5px;margin-left:auto; }
.log-note { font-size:12.5px;color:#5a6478;background:#f8fafc;border-radius:6px;padding:6px 9px;margin-top:5px;line-height:1.6; }
.issue-brief { display:flex;flex-direction:column;gap:7px; }
.issue-line { display:flex;gap:8px;align-items:flex-start;font-size:12.5px;line-height:1.6;border:1px solid #eef0f5;border-radius:8px;padding:8px 11px; }
.review-box {
  display:flex;justify-content:space-between;align-items:center;gap:12px;margin-top:12px;
  background:#fdf6ec;border:1px solid #f5dab1;border-radius:8px;padding:10px 13px;font-size:13px;
}
.review-box.ok { background:#f0f9eb;border-color:#c2e7b0; }
.review-box .sub2 { font-size:11.5px;color:#8a94a6;margin-top:3px; }
.sub2 { font-size:11.5px;color:#9aa5b8;margin-top:3px; }
.comment-list { display:flex;flex-direction:column;gap:10px; }
.comment-item { display:flex;gap:9px;align-items:flex-start;padding:9px 11px;background:#f8fafc;border:1px solid #eef0f5;border-radius:8px; }
.comment-head { display:flex;align-items:baseline;gap:8px;font-size:12.5px; }
.comment-head .log-date { margin-left:auto; }
.comment-body { font-size:12.5px;line-height:1.65;color:#3a4556;margin-top:3px;white-space:pre-wrap;word-break:break-word; }
.act-list { display:flex;flex-direction:column; }
.act-item { display:flex;gap:9px;align-items:flex-start;padding:7px 0;border-bottom:1px dashed #f0f2f7; }
.act-item:last-child { border-bottom:0; }
.act-dot { width:7px;height:7px;border-radius:50%;background:#c6d4ee;margin-top:6px;flex-shrink:0; }
</style>
