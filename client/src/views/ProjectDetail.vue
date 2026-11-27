<script setup>
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import dayjs from 'dayjs'
import { get, post, put, del, upload, downloadFile } from '../api.js'
import { ensureStatusFlow, useStatusFlow, saveStatusFlow, resetStatusFlow } from '../statusFlow.js'
import { store, isManager, isAdmin } from '../store.js'
import GanttChart from '../components/GanttChart.vue'
import TaskDialog from '../components/TaskDialog.vue'
import ReportDialog from '../components/ReportDialog.vue'
import IssueDrawer from '../components/IssueDrawer.vue'
import TaskDetail from '../components/TaskDetail.vue'
import BaseChart from '../components/BaseChart.vue'
import ProjectDocuments from '../components/ProjectDocuments.vue'
import ProjectAiPanel from '../components/ProjectAiPanel.vue'
import ProjectKanban from '../components/ProjectKanban.vue'
import ProjectMilestones from '../components/ProjectMilestones.vue'
import ProjectRequirements from '../components/ProjectRequirements.vue'
import ProjectContribution from '../components/ProjectContribution.vue'

const route = useRoute()
const router = useRouter()
const projectId = computed(() => Number(route.params.id))

const project = ref(null)
const tree = ref([])
const treeTableRef = ref(null)
const users = ref([])
const stats = ref(null)
const daily = ref(null)
const tab = ref('tasks')

/* ---------- WBS 筛选 / 列设置 / 保存视图 / 导入导出 ---------- */
const defaultFilters = () => ({ keyword: '', status: '', priority: '', owner: '', overdue: false, sort: 'default', groupBy: 'none' })
const defaultColumns = () => ({ owner: true, members: true, dates: true, deps: true, status: true, impact: true })
const taskFilters = ref(defaultFilters())
const columnPrefs = ref(defaultColumns())
const savedViews = ref([])
const currentViewId = ref(null)
const saveViewOpen = ref(false)
const viewForm = ref({ name: '', shared: false })
const importInput = ref(null)
const importing = ref(false)

const hasFilters = computed(() => {
  const f = taskFilters.value
  return !!(f.keyword.trim() || f.status || f.priority || f.owner || f.overdue)
})
const activeFilterCount = computed(() => {
  const f = taskFilters.value
  return [f.keyword.trim(), f.status, f.priority, f.owner, f.overdue].filter(Boolean).length
})
const PRIORITY_ORDER = { high: 0, medium: 1, low: 2 }

function taskMatches(row) {
  const f = taskFilters.value
  if (f.keyword.trim()) {
    const k = f.keyword.trim().toLowerCase()
    if (!String(row.name || '').toLowerCase().includes(k) && !String(row.description || '').toLowerCase().includes(k)) return false
  }
  if (f.status && row.status !== f.status) return false
  if (f.priority && row.priority !== f.priority) return false
  if (f.owner) {
    const uid = Number(f.owner)
    if (row.owner_id !== uid && !(row.members || []).some(m => m.id === uid)) return false
  }
  if (f.overdue && !(row.progress < 100 && row.end_date < dayjs().format('YYYY-MM-DD'))) return false
  return true
}
function filterNodes(nodes) {
  return (nodes || []).map(n => ({ ...n, children: filterNodes(n.children || []) }))
    .filter(n => taskMatches(n) || n.children.length)
}
function sortNodes(nodes) {
  const sort = taskFilters.value.sort
  if (sort === 'default') return nodes
  const arr = [...nodes].sort((a, b) => {
    if (sort === 'end_date') return String(a.end_date).localeCompare(String(b.end_date))
    if (sort === 'priority') return (PRIORITY_ORDER[a.priority] ?? 9) - (PRIORITY_ORDER[b.priority] ?? 9)
    if (sort === 'progress') return (a.progress || 0) - (b.progress || 0)
    if (sort === 'name') return String(a.name).localeCompare(String(b.name), 'zh-CN')
    return 0
  })
  return arr.map(n => ({ ...n, children: sortNodes(n.children || []) }))
}
const displayTree = computed(() => sortNodes(filterNodes(tree.value)))

/* WBS 分组：仅对顶层任务分桶，保留各任务原有子树；分组行是展示用的合成节点 */
const groupedDisplayTree = computed(() => {
  const mode = taskFilters.value.groupBy || 'none'
  if (mode === 'none') return displayTree.value
  const buckets = new Map()
  const put = (key, node) => {
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push(node)
  }
  ;(displayTree.value || []).forEach(n => {
    if (mode === 'status') put(n.status || 'unknown', n)
    else if (mode === 'priority') put(n.priority || 'unknown', n)
    else if (mode === 'owner') put(n.owner_id ? String(n.owner_id) : 'unassigned', n)
  })
  let keys = []
  if (mode === 'status') keys = [...Object.keys(STATUS.value), 'unknown']
  else if (mode === 'priority') keys = ['high', 'medium', 'low', 'unknown']
  else if (mode === 'owner') keys = [...users.value.map(u => String(u.id)), 'unassigned']
  const label = key => {
    if (mode === 'status') return STATUS.value[key]?.label || '未知状态'
    if (mode === 'priority') return PRIORITY[key] || '未设置优先级'
    if (key === 'unassigned') return '未指派'
    return users.value.find(u => String(u.id) === key)?.name || '未知成员'
  }
  return [...keys, ...[...buckets.keys()].filter(k => !keys.includes(k))]
    .filter(k => buckets.has(k) && buckets.get(k).length)
    .map(key => ({
      id: `group-${mode}-${key}`,
      is_group: true,
      name: `${label(key)}（${buckets.get(key).length} 项顶层任务）`,
      children: buckets.get(key)
    }))
})

function expandParentRows(nodes) {
  for (const n of nodes || []) {
    if (n.children?.length) {
      treeTableRef.value?.toggleRowExpansion(n, true)
      expandParentRows(n.children)
    }
  }
}
watch(taskFilters, async () => {
  if (!hasFilters.value) return
  await nextTick()
  expandParentRows(groupedDisplayTree.value)
}, { deep: true })

function resetFilters() {
  taskFilters.value = defaultFilters()
  currentViewId.value = null
}

/* 列偏好按用户/项目持久化 */
const columnStorageKey = computed(() => `pm_wbs_cols_${projectId.value}_${store.user?.id || 0}`)
function loadColumnPrefs() {
  try {
    const raw = localStorage.getItem(columnStorageKey.value)
    if (raw) columnPrefs.value = { ...defaultColumns(), ...JSON.parse(raw) }
  } catch { /* 忽略 */ }
}
watch(columnPrefs, v => {
  try { localStorage.setItem(columnStorageKey.value, JSON.stringify(v)) } catch { /* 忽略 */ }
}, { deep: true })

async function loadViews() {
  try { savedViews.value = await get(`/projects/${projectId.value}/views`) } catch { savedViews.value = [] }
}
function applyView(id) {
  currentViewId.value = id
  if (!id) { resetFilters(); return }
  const v = savedViews.value.find(x => x.id === id)
  if (!v) return
  const cfg = v.config || {}
  taskFilters.value = { ...defaultFilters(), ...(cfg.filters || {}) }
  columnPrefs.value = { ...defaultColumns(), ...(cfg.columns || {}) }
}
function openSaveView() {
  viewForm.value = { name: '', shared: false }
  saveViewOpen.value = true
}
async function saveView() {
  const name = viewForm.value.name.trim()
  if (!name) return ElMessage.warning('请输入视图名称')
  try {
    const res = await post(`/projects/${projectId.value}/views`, {
      name,
      shared: viewForm.value.shared && canManage.value,
      config: { filters: taskFilters.value, columns: columnPrefs.value }
    })
    ElMessage.success(res.message || '视图已保存')
    saveViewOpen.value = false
    await loadViews()
    currentViewId.value = res.id
  } catch (e) { ElMessage.error(e.message) }
}
async function deleteCurrentView() {
  if (!currentViewId.value) return
  const v = savedViews.value.find(x => x.id === currentViewId.value)
  if (!v) return
  if (v.user_id !== store.user?.id && !isAdmin()) return ElMessage.warning('只能删除自己的视图')
  try {
    await ElMessageBox.confirm(`删除视图「${v.name}」？`, '删除视图', { type: 'warning' })
    await del('/views/' + v.id)
    ElMessage.success('视图已删除')
    currentViewId.value = null
    await loadViews()
  } catch (e) { if (e !== 'cancel') ElMessage.error(e.message || '操作失败') }
}

function exportTasks() {
  downloadFile(`/projects/${projectId.value}/tasks/export.xlsx`, '任务清单.xlsx').catch(e => ElMessage.error(e.message))
}
function exportCsv() {
  downloadFile(`/projects/${projectId.value}/tasks/export.csv`, '任务清单.csv').catch(e => ElMessage.error(e.message))
}
function downloadTemplate() {
  downloadFile(`/projects/${projectId.value}/tasks/import-template.xlsx`, '任务导入模板.xlsx').catch(e => ElMessage.error(e.message))
}
function openImport() { importInput.value?.click() }
async function onImportFile(e) {
  const file = e.target.files?.[0]
  e.target.value = ''
  if (!file) return
  importing.value = true
  try {
    const res = await upload(`/projects/${projectId.value}/tasks/import`, file)
    ElMessage.success(res.message || '导入成功')
    await load()
    await loadStats()
  } catch (err) {
    if (err.data?.errors?.length) {
      ElMessageBox.alert(err.data.errors.map(x => `<div>${x}</div>`).join(''), '导入校验失败', { dangerouslyUseHTMLString: true })
    } else {
      ElMessage.error(err.message)
    }
  } finally {
    importing.value = false
  }
}

/* 从全局搜索进入时定位页签/任务 */
const ALLOWED_TABS = ['tasks', 'kanban', 'requirements', 'gantt', 'milestones', 'baseline', 'sprints', 'stats', 'contribution', 'weekly', 'documents', 'risks', 'timesheets', 'issues', 'daily', 'ai']
function findTaskById(nodes, id) {
  for (const n of nodes || []) {
    if (Number(n.id) === Number(id)) return n
    const hit = findTaskById(n.children, id)
    if (hit) return hit
  }
  return null
}
function applyRouteQuery() {
  const q = route.query
  if (q.tab && ALLOWED_TABS.includes(String(q.tab))) {
    const t = String(q.tab)
    if (t === 'timesheets' && !canApprove.value) return
    if (t === 'ai' && !canUseAi.value) return
    if (t === 'contribution' && !canViewContribution.value) return
    tab.value = t
  }
  if (q.task) {
    const task = findTaskById(tree.value, Number(q.task))
    if (task) { tab.value = 'tasks'; openDetail(task) }
  }
}
watch(() => route.query, () => applyRouteQuery())
const statsLoaded = ref(false)
const dailyDate = ref(dayjs().format('YYYY-MM-DD'))
const ganttRef = ref(null)
const tabsRef = ref(null)
const tabOverflow = ref(false)
const canScrollLeft = ref(false)
const canScrollRight = ref(false)
const milestones = ref([])
const requirements = ref([])
const templateSaveOpen = ref(false)
const templateSaving = ref(false)
const templateForm = ref({ name: '', description: '' })

async function loadRequirements() {
  try { requirements.value = await get(`/projects/${projectId.value}/requirements`) } catch { requirements.value = [] }
}

async function loadMilestones() {
  try { milestones.value = await get(`/projects/${projectId.value}/milestones`) } catch { milestones.value = [] }
}
function updateTabOverflow() {
  const el = tabsRef.value
  if (!el) return
  tabOverflow.value = el.scrollWidth > el.clientWidth + 1
  canScrollLeft.value = el.scrollLeft > 2
  canScrollRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 2
}
function scrollTabs(dx) {
  tabsRef.value?.scrollBy({ left: dx, behavior: 'smooth' })
  setTimeout(updateTabOverflow, 320)
}
function onTabsWheel(e) {
  const el = tabsRef.value
  if (!el || !tabOverflow.value) return
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
    e.preventDefault()
    el.scrollLeft += e.deltaY
  }
}

const nextMilestone = computed(() => {
  const list = milestones.value.filter(m => m.status === 'pending').sort((a, b) => a.due_date.localeCompare(b.due_date))
  return list[0] || null
})
function milestoneDaysText(m) {
  const d = dayjs(m.due_date).diff(dayjs(dayjs().format('YYYY-MM-DD')), 'day')
  if (m.due_date < dayjs().format('YYYY-MM-DD')) return `已逾期 ${-d} 天`
  if (d === 0) return '今天到期'
  return `剩余 ${d} 天`
}

const taskDialog = ref(false)
const reportDialog = ref(false)
const issueDrawer = ref(false)
const detailDrawer = ref(false)
const currentTask = ref(null)
const presetParent = ref(null)
const presetRequirement = ref(null)

/* ---------- P0 / 敏捷状态 ---------- */
const sprints = ref([])
const baseline = ref(null)
const weekly = ref(null)
const weeklyDate = ref(dayjs().format('YYYY-MM-DD'))
const selectedSprintId = ref(null)
const burndown = ref(null)
const sprintDialog = ref(false)
const sprintEditing = ref(null)
const sprintForm = ref({})
const sprintSaving = ref(false)

/* ---------- 风险 / 工时审批 / 洞察 ---------- */
const risks = ref([])
const riskDialog = ref(false)
const riskEditing = ref(null)
const riskForm = ref({})
const riskSaving = ref(false)
const timesheets = ref(null)
const tsFilter = ref('pending')
const tsLoading = ref(false)

/* ---------- 结项 / 归档 / 回收站 ---------- */
const completionDialog = ref(false)
const completionForm = ref({ summary: '', score: 5, lessons_learned: '', force: false, reason: '' })
const closure = ref(null)
const closureLoading = ref(false)
const completing = ref(false)

const readOnly = computed(() => !!project.value?.read_only)
const writable = computed(() => canManage.value && !readOnly.value)
const lifecycle = computed(() => project.value?.lifecycle || project.value?.status)

const LIFECYCLE_TAG = {
  planning: { label: '规划中', type: 'info' },
  active: { label: '进行中', type: 'primary' },
  paused: { label: '已暂停', type: 'warning' },
  completed: { label: '已完成', type: 'success' },
  archived: { label: '已归档', type: 'info' },
  trash: { label: '回收站', type: 'danger' }
}

const HEALTH = {
  healthy: { label: '健康', type: 'success', color: '#34c07c' },
  watch: { label: '关注', type: 'warning', color: '#E6A23C' },
  risk: { label: '风险', type: 'danger', color: '#f56c6c' }
}
const RISK_CATEGORY = {
  technical: '技术', schedule: '进度', resource: '资源', scope: '范围',
  quality: '质量', cost: '成本', data: '数据', other: '其他'
}
const RISK_STRATEGY = { avoid: '规避', mitigate: '减轻', transfer: '转移', accept: '接受' }
const RISK_STATUS = {
  open: { label: '待应对', type: 'danger' },
  mitigated: { label: '已缓解', type: 'warning' },
  closed: { label: '已关闭', type: 'info' }
}

const insights = computed(() => project.value?.insights || null)

const riskSummary = computed(() => {
  const list = risks.value
  const open = list.filter(r => r.status === 'open')
  return {
    total: list.length,
    open: open.length,
    high: open.filter(r => r.score >= 15).length,
    closed: list.filter(r => r.status === 'closed').length
  }
})

function riskColor(p, i) {
  const s = p * i
  if (s >= 16) return '#f56c6c'
  if (s >= 10) return '#f0a020'
  if (s >= 5) return '#f5d878'
  return '#a8d9a0'
}

const riskHeatOption = computed(() => {
  const active = risks.value.filter(r => r.status !== 'closed')
  const cells = []
  for (let p = 5; p >= 1; p--) {
    for (let i = 1; i <= 5; i++) {
      const list = active.filter(r => r.probability === p && r.impact === i)
      cells.push({
        value: [i - 1, 5 - p, list.length ? p * i : 0],
        count: list.length
      })
    }
  }
  return {
    tooltip: {
      formatter: params => {
        const [i, y] = params.value
        return `影响 ${i + 1} × 概率 ${5 - y} = ${(i + 1) * (5 - y)}<br/>${params.data.count ? params.data.count + ' 个风险' : '暂无风险'}`
      }
    },
    grid: { left: 56, right: 24, top: 24, bottom: 58 },
    xAxis: {
      type: 'category', data: ['1', '2', '3', '4', '5'], name: '影响程度',
      nameLocation: 'middle', nameGap: 30, splitArea: { show: true }, axisTick: { show: false }
    },
    yAxis: {
      type: 'category', data: ['5', '4', '3', '2', '1'], name: '发生概率',
      nameLocation: 'middle', nameGap: 36, splitArea: { show: true }, axisTick: { show: false }
    },
    visualMap: {
      show: false, min: 0, max: 25,
      inRange: { color: ['#f7f9fc', '#cdeccb', '#f5e08a', '#f0a020', '#f56c6c'] }
    },
    series: [{
      type: 'heatmap', data: cells,
      itemStyle: { borderColor: '#fff', borderWidth: 2, borderRadius: 4 },
      label: { show: true, formatter: p => p.data.count || '', fontSize: 12, fontWeight: 600 },
      emphasis: { itemStyle: { shadowBlur: 8, shadowColor: 'rgba(0,0,0,.2)' } }
    }]
  }
})

async function loadRisks() {
  try { risks.value = await get(`/projects/${projectId.value}/risks`) } catch (e) { ElMessage.error(e.message) }
}

function openRiskCreate() {
  if (readOnly.value) return ElMessage.warning('项目已结项、归档或进入回收站，处于只读状态')
  riskEditing.value = null
  riskForm.value = {
    title: '', description: '', category: 'technical', probability: 3, impact: 3,
    strategy: 'mitigate', owner_id: null, status: 'open', due_date: ''
  }
  riskDialog.value = true
}

function openRiskEdit(r) {
  if (readOnly.value || !canManage.value) return
  riskEditing.value = r
  riskForm.value = {
    title: r.title, description: r.description, category: r.category,
    probability: r.probability, impact: r.impact, strategy: r.strategy,
    owner_id: r.owner_id, status: r.status, due_date: r.due_date || ''
  }
  riskDialog.value = true
}

async function saveRisk() {
  const f = riskForm.value
  if (!f.title?.trim()) return ElMessage.warning('请填写风险标题')
  riskSaving.value = true
  try {
    const payload = { ...f, due_date: f.due_date || null, owner_id: f.owner_id || null }
    if (riskEditing.value) await put(`/projects/${projectId.value}/risks/${riskEditing.value.id}`, payload)
    else await post(`/projects/${projectId.value}/risks`, payload)
    ElMessage.success(riskEditing.value ? '风险已更新' : '风险已登记')
    riskDialog.value = false
    await loadRisks()
    await loadStats()
    await load()
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    riskSaving.value = false
  }
}

async function closeRisk(r) {
  if (readOnly.value || !canManage.value) return
  try { await put(`/projects/${projectId.value}/risks/${r.id}`, { status: 'closed' }) } catch (e) { return ElMessage.error(e.message) }
  ElMessage.success('风险已关闭')
  await loadRisks()
  await loadStats()
  await load()
}

async function removeRisk(r) {
  if (readOnly.value || !canManage.value) return
  try {
    await ElMessageBox.confirm(`删除风险「${r.title}」？该操作不可恢复。`, '删除风险', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' })
  } catch { return }
  try {
    await del(`/projects/${projectId.value}/risks/${r.id}`)
    ElMessage.success('风险已删除')
    await loadRisks()
    await loadStats()
    await load()
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function loadTimesheets() {
  if (!canApprove.value) return
  tsLoading.value = true
  try {
    const q = tsFilter.value === 'all' ? '' : `?approval=${tsFilter.value}`
    timesheets.value = await get(`/projects/${projectId.value}/timesheets${q}`)
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    tsLoading.value = false
  }
}

async function reviewHours(row, approve) {
  if (readOnly.value || !canManage.value) return
  let comment = ''
  if (!approve) {
    try {
      const r = await ElMessageBox.prompt('请填写驳回原因（成员会收到通知）', '驳回工时', {
        confirmButtonText: '确认驳回', cancelButtonText: '取消', inputPlaceholder: '如：工时与任务进展不符',
        inputValidator: v => !!String(v || '').trim() || '请填写驳回原因'
      })
      comment = r.value
    } catch { return }
  }
  try {
    const res = await post(`/timesheets/${row.id}/review`, { approve, comment })
    ElMessage.success(res.message)
    await loadTimesheets()
    await loadStats()
    await load()
    if (tab.value === 'stats') loadStats()
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function approveAllHours() {
  if (readOnly.value || !canManage.value) return
  try {
    await ElMessageBox.confirm(
      `将审批通过全部待审工时（${timesheets.value?.summary.pending.count || 0} 条，${timesheets.value?.summary.pending.hours || 0}h），是否继续？`,
      '批量审批工时', { type: 'info', confirmButtonText: '全部通过', cancelButtonText: '取消' }
    )
  } catch { return }
  try {
    const res = await post(`/projects/${projectId.value}/timesheets/approve-all`)
    ElMessage.success(res.message)
    await loadTimesheets()
    await loadStats()
    await load()
  } catch (e) {
    ElMessage.error(e.message)
  }
}

const money = v => '¥' + Number(v || 0).toLocaleString('zh-CN', { maximumFractionDigits: 0 })

watch(tsFilter, () => { if (tab.value === 'timesheets') loadTimesheets() })

const { statusMap: STATUS, statusOptions: STATUS_OPTIONS, flow: statusFlow } = useStatusFlow(projectId.value)
const statusFlowDialog = ref(false)
const statusFlowDraft = ref(null)
const statusFlowSaving = ref(false)

function openStatusFlowConfig() {
  if (!canManage.value) return
  statusFlowDraft.value = JSON.parse(JSON.stringify(statusFlow.value))
  statusFlowDialog.value = true
}
async function saveStatusFlowConfig() {
  statusFlowSaving.value = true
  try {
    await saveStatusFlow(projectId.value, statusFlowDraft.value)
    statusFlowDialog.value = false
    ElMessage.success('状态流配置已保存')
  } catch (e) { ElMessage.error(e.message) } finally { statusFlowSaving.value = false }
}
async function resetStatusFlowConfig() {
  try {
    await resetStatusFlow(projectId.value)
    statusFlowDialog.value = false
    ElMessage.success('已恢复默认状态流')
  } catch (e) { ElMessage.error(e.message) }
}
const PRIORITY = { high: '高', medium: '中', low: '低' }

const isEditor = computed(() => members.value.some(m => m.id === store.user?.id && m.role === 'editor'))
const canManage = computed(() => isAdmin() || project.value?.owner_id === store.user?.id || isEditor.value)

/** 工时审批权限：与后端 canEdit 一致（管理员/项目经理/项目负责人），普通成员不可见审批入口 */
const canApprove = computed(() => isAdmin() || project.value?.owner_id === store.user?.id)
const canViewCost = computed(() => isAdmin() || project.value?.owner_id === store.user?.id)
const canUseAi = computed(() => isAdmin() || project.value?.owner_id === store.user?.id)
const canViewContribution = computed(() => isAdmin() || project.value?.owner_id === store.user?.id)
const isParticipant = computed(() => canManage.value || members.value.some(m => m.id === store.user?.id))

/* ---------- 缺陷 / 问题 ---------- */
const ISSUE_STATUS = {
  open: { label: '待处理', type: 'danger' },
  in_progress: { label: '处理中', type: 'warning' },
  resolved: { label: '待验证', type: 'primary' },
  closed: { label: '已关闭', type: 'success' },
  rejected: { label: '已拒绝', type: 'info' }
}
const ISSUE_SEVERITY = {
  critical: { label: '致命', type: 'danger' },
  major: { label: '严重', type: 'warning' },
  normal: { label: '一般', type: 'info' },
  minor: { label: '建议', type: 'info' }
}
const ISSUE_PRIORITY = {
  high: { label: '高', type: 'danger' },
  medium: { label: '中', type: 'warning' },
  low: { label: '低', type: 'info' }
}
const issueFilters = ref({ status: '', severity: '', priority: '', assignee: '', sprint: '', keyword: '' })
const issueAssigneeOptions = computed(() => {
  const map = new Map()
  ;(stats.value?.issues || []).forEach(i => {
    if (i.assignee_id && !map.has(i.assignee_id)) map.set(i.assignee_id, { id: i.assignee_id, name: i.assignee_name || '未知成员' })
  })
  return [...map.values()]
})
const issueSprintOptions = computed(() => {
  const map = new Map()
  ;(stats.value?.issues || []).forEach(i => {
    if (i.sprint_id && !map.has(i.sprint_id)) map.set(i.sprint_id, { id: i.sprint_id, name: i.sprint_name || `迭代 ${i.sprint_id}` })
  })
  return [...map.values()]
})
const filteredIssues = computed(() => (stats.value?.issues || []).filter(i => {
  if (issueFilters.value.status && i.status !== issueFilters.value.status) return false
  if (issueFilters.value.severity && i.severity !== issueFilters.value.severity) return false
  if (issueFilters.value.priority && i.priority !== issueFilters.value.priority) return false
  if (issueFilters.value.assignee && String(i.assignee_id || '') !== String(issueFilters.value.assignee)) return false
  if (issueFilters.value.sprint && String(i.sprint_id || '') !== String(issueFilters.value.sprint)) return false
  if (issueFilters.value.keyword.trim()) {
    const k = issueFilters.value.keyword.trim().toLowerCase()
    if (!String(i.content).toLowerCase().includes(k) && !String(i.task_name).toLowerCase().includes(k)) return false
  }
  return true
}))
const issueCounts = computed(() => {
  const list = stats.value?.issues || []
  return {
    open: list.filter(i => i.status === 'open').length,
    in_progress: list.filter(i => i.status === 'in_progress').length,
    resolved: list.filter(i => i.status === 'resolved').length,
    closed: list.filter(i => ['closed', 'rejected'].includes(i.status)).length,
    critical: list.filter(i => i.severity === 'critical' && !['closed', 'rejected'].includes(i.status)).length
  }
})
function canActOnIssue(i) {
  return !readOnly.value && (canManage.value || isParticipant.value || i.user_id === store.user?.id || i.assignee_id === store.user?.id)
}
function issueActions(i) {
  if (i.status === 'open') return [{ label: '开始处理', status: 'in_progress', type: 'primary' }, { label: '拒绝', status: 'rejected' }]
  if (i.status === 'in_progress') return [{ label: '提交验证', status: 'resolved', type: 'primary' }]
  if (i.status === 'resolved') return [{ label: '关闭', status: 'closed', type: 'success' }, { label: '重新打开', status: 'in_progress' }]
  return [{ label: '重新打开', status: 'open' }]
}
async function changeIssueStatus(i, status) {
  try {
    await put(`/issues/${i.id}`, { status })
    ElMessage.success('缺陷状态已更新')
    loadStats()
    load()
  } catch (e) { ElMessage.error(e.message) }
}
function openIssueTask(i) {
  const t = findTaskById(tree.value, i.task_id)
  if (t) openDetail(t)
}
function editIssue(i) {
  const t = findTaskById(tree.value, i.task_id)
  if (t) openIssues(t)
}

function canReport(task) {
  if (canManage.value) return true
  if (task.owner_id === store.user?.id) return true
  return (task.members || []).some(m => m.id === store.user?.id)
}

function canChangeTaskStatus(row) {
  return !readOnly.value && canReport(row) && row.is_leaf && row.progress < 100 &&
    !['pending', 'approved'].includes(row.review_state)
}

async function changeTaskStatus(row, status) {
  try {
    const res = await post(`/tasks/${row.id}/status`, { status })
    ElMessage.success(res.message)
    row.status = status
  } catch (e) {
    ElMessage.error(e.message)
    load()
  }
}

/* ---------- 项目生命周期操作 ---------- */
async function openComplete() {
  if (!canManage.value) return ElMessage.warning('仅管理员/项目经理/项目负责人可结项')
  if (readOnly.value) return ElMessage.warning('项目已结项或归档，无需重复结项')
  completionDialog.value = true
  closureLoading.value = true
  completionForm.value = {
    summary: project.value?.completion_summary || '',
    score: project.value?.completion_score || 5,
    lessons_learned: project.value?.lessons_learned || '',
    force: false,
    reason: ''
  }
  try {
    closure.value = await get(`/projects/${projectId.value}/closure-preview`)
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    closureLoading.value = false
  }
}

async function submitComplete() {
  if (closure.value && !closure.value.can_complete && !completionForm.value.force) {
    return ElMessage.warning('仍有阻断项未处理；请联系管理员强制结项')
  }
  if (completionForm.value.force && !completionForm.value.reason.trim()) {
    return ElMessage.warning('强制结项必须填写原因')
  }
  completing.value = true
  try {
    const res = await post(`/projects/${projectId.value}/complete`, {
      summary: completionForm.value.summary,
      score: completionForm.value.score,
      lessons_learned: completionForm.value.lessons_learned,
      force: completionForm.value.force,
      reason: completionForm.value.reason
    })
    ElMessage.success(res.message)
    completionDialog.value = false
    await load()
    await loadStats()
    await loadBaseline()
  } catch (e) {
    if (e.data?.checks) closure.value = e.data.checks
    ElMessage.error(e.message)
  } finally {
    completing.value = false
  }
}

async function archiveCurrent() {
  try {
    await ElMessageBox.confirm('归档后项目默认列表隐藏，保持只读，可随时取消归档。是否继续？', '归档项目', { type: 'info', confirmButtonText: '归档', cancelButtonText: '取消' })
    await post(`/projects/${projectId.value}/archive`)
    ElMessage.success('项目已归档')
    await load()
  } catch (e) {
    if (e !== 'cancel' && e?.message) ElMessage.error(e.message)
  }
}

async function unarchiveCurrent() {
  try {
    await post(`/projects/${projectId.value}/unarchive`)
    ElMessage.success('已取消归档')
    await load()
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function reopenCurrent() {
  try {
    const { value } = await ElMessageBox.prompt(
      `重新打开「${project.value.name}」后恢复为进行中，可继续编辑。请填写原因：`,
      '重新打开项目',
      { inputPattern: /.{2,}/, inputErrorMessage: '请至少填写 2 个字', confirmButtonText: '重新打开', cancelButtonText: '取消' }
    )
    await post(`/projects/${projectId.value}/reopen`, { reason: value })
    ElMessage.success('项目已重新打开')
    await load()
  } catch (e) {
    if (e !== 'cancel' && e?.message) ElMessage.error(e.message)
  }
}

async function trashCurrent() {
  try {
    await ElMessageBox.confirm('将项目移入回收站？可在项目总览的「回收站」中恢复。', '移入回收站', { type: 'warning', confirmButtonText: '移入回收站', cancelButtonText: '取消' })
    await del(`/projects/${projectId.value}`)
    ElMessage.success('已移入回收站')
    router.push('/')
  } catch (e) {
    if (e !== 'cancel' && e?.message) ElMessage.error(e.message)
  }
}

function onProjectCommand(cmd) {
  if (cmd === 'complete') openComplete()
  else if (cmd === 'archive') archiveCurrent()
  else if (cmd === 'unarchive') unarchiveCurrent()
  else if (cmd === 'reopen') reopenCurrent()
  else if (cmd === 'delete') trashCurrent()
  else if (cmd === 'save-template') openSaveTemplate()
  else if (cmd === 'status-flow') openStatusFlowConfig()
}

function openSaveTemplate() {
  templateForm.value = { name: `${project.value?.name || '项目'}模板`, description: '' }
  templateSaveOpen.value = true
}
async function saveAsTemplate() {
  if (!templateForm.value.name.trim()) return ElMessage.warning('请输入模板名称')
  templateSaving.value = true
  try {
    const res = await post(`/projects/${projectId.value}/templates`, templateForm.value)
    ElMessage.success(res.message || '模板已保存')
    templateSaveOpen.value = false
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    templateSaving.value = false
  }
}

async function load() {
  try {
    const [p, t] = await Promise.all([
      get(`/projects/${projectId.value}`),
      get(`/projects/${projectId.value}/tasks`)
    ])
    project.value = p
    ensureStatusFlow(projectId.value, p.status_flow)
    tree.value = t.tree
    try { members.value = await get(`/projects/${projectId.value}/members`) } catch { /* 仅用于判断参与身份 */ }
  } catch (e) {
    ElMessage.error(e.message)
  }
}

/* ---------- WBS 展开/收起 ---------- */
const parentRows = computed(() => {
  const out = []
  const walk = list => list.forEach(n => {
    if (n.children?.length) {
      out.push(n)
      walk(n.children)
    }
  })
  walk(groupedDisplayTree.value)
  return out
})

function expandAllRows() {
  parentRows.value.forEach(r => treeTableRef.value?.toggleRowExpansion(r, true))
}

function collapseAllRows() {
  ;[...parentRows.value].reverse().forEach(r => treeTableRef.value?.toggleRowExpansion(r, false))
}

/* ---------- WBS 拖拽排序 / 调整层级 ---------- */
const dragTask = ref(null)
const dropTarget = ref(null)
const dragSaving = ref(false)
// 筛选或自定义排序会改变展示顺序，此时拖拽无法准确映射回真实顺序
const dragEnabled = computed(() => writable.value && !hasFilters.value && taskFilters.value.sort === 'default' && (taskFilters.value.groupBy || 'none') === 'none')

function findNodeInfo(nodes, id, parent = null) {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]
    if (n.id === id) return { node: n, siblings: nodes, index: i, parent }
    if (n.children?.length) {
      const hit = findNodeInfo(n.children, id, n)
      if (hit) return hit
    }
  }
  return null
}
function containsId(node, id) {
  return node?.id === id || (node?.children || []).some(c => containsId(c, id))
}
function rowIdFromEvent(e) {
  const tr = e.target?.closest?.('tr.el-table__row')
  if (!tr) return null
  const m = /(?:^|\s)wbs-row-(\d+)(?:\s|$)/.exec(tr.className || '')
  return m ? Number(m[1]) : null
}
function onDragStart(e, row) {
  if (!dragEnabled.value || dragSaving.value) { e.preventDefault(); return }
  dragTask.value = { id: row.id, name: row.name }
  e.dataTransfer.effectAllowed = 'move'
  e.dataTransfer.setData('text/plain', String(row.id))
}
function onDragOver(e) {
  if (!dragTask.value || dragSaving.value) return
  const tr = e.target?.closest?.('tr.el-table__row')
  const targetId = rowIdFromEvent(e)
  if (!tr || !targetId || targetId === dragTask.value.id) {
    dropTarget.value = null
    return
  }
  const target = findNodeInfo(tree.value, targetId)
  if (!target) { dropTarget.value = null; return }
  const rect = tr.getBoundingClientRect()
  const ratio = (e.clientY - rect.top) / (rect.height || 1)
  const position = ratio < 0.3 ? 'before' : ratio > 0.7 ? 'after' : 'inside'
  const newParentId = position === 'inside' ? targetId : (target.parent?.id ?? null)
  const dragNode = findNodeInfo(tree.value, dragTask.value.id)?.node
  if (newParentId === dragTask.value.id || containsId(dragNode, newParentId)) {
    dropTarget.value = null
    e.dataTransfer.dropEffect = 'none'
    return
  }
  dropTarget.value = { id: targetId, position }
  e.dataTransfer.dropEffect = 'move'
}
function onRootDragOver(e) {
  if (!dragTask.value || dragSaving.value) return
  dropTarget.value = { id: '__root__' }
  e.dataTransfer.dropEffect = 'move'
}
function onDragLeave(e) {
  if (e.currentTarget?.contains?.(e.relatedTarget)) return
  dropTarget.value = null
}
function onDragEnd() {
  dragTask.value = null
  dropTarget.value = null
}
async function onDrop() {
  const task = dragTask.value
  const target = dropTarget.value
  if (!task || !target || dragSaving.value) { onDragEnd(); return }
  dragSaving.value = true
  const dragInfo = findNodeInfo(tree.value, task.id)
  if (!dragInfo) { onDragEnd(); dragSaving.value = false; return }
  const targetInfo = target.id === '__root__' ? null : findNodeInfo(tree.value, target.id)
  const newParentId = target.id === '__root__' ? null
    : target.position === 'inside' ? target.id : (targetInfo?.parent?.id ?? null)
  const targetName = target.id === '__root__' ? '顶层' : (targetInfo?.node.name || '')
  try {
    // 先本地移动给出即时反馈；保存失败时由 load() 回滚
    const [moved] = dragInfo.siblings.splice(dragInfo.index, 1)
    if (target.id === '__root__') {
      tree.value.push(moved)
    } else if (target.position === 'inside') {
      if (!targetInfo.node.children) targetInfo.node.children = []
      targetInfo.node.children.push(moved)
    } else {
      targetInfo.siblings.splice(targetInfo.index + (target.position === 'after' ? 1 : 0), 0, moved)
    }
    moved.parent_id = newParentId
    const items = []
    const walk = (nodes, parentId) => nodes.forEach(n => {
      items.push({ id: n.id, parent_id: parentId })
      walk(n.children || [], n.id)
    })
    walk(tree.value, null)
    await post(`/projects/${projectId.value}/tasks/reorder`, { items })
    ElMessage.success(target.id === '__root__' ? `已将「${task.name}」移到顶层`
      : target.position === 'inside' ? `已将「${task.name}」移到「${targetName}」下`
        : `已调整「${task.name}」的顺序`)
    onDragEnd()
    await refreshAll()
    await nextTick()
    expandAllRows()
  } catch (e) {
    ElMessage.error(e.message || '保存排序失败')
    await load()
    onDragEnd()
    await nextTick()
    expandAllRows()
  } finally {
    dragSaving.value = false
  }
}

const wbsRowClass = ({ row }) => {
  const classes = [row.is_group ? 'wbs-group-row' : (row.children?.length ? 'wbs-parent-row' : 'wbs-leaf-row'), `wbs-row-${row.id}`]
  if (dragTask.value?.id === row.id) classes.push('wbs-dragging-row')
  if (dropTarget.value?.id === row.id) classes.push(`wbs-drop-${dropTarget.value.position}`)
  return classes.join(' ')
}

async function loadUsers() {
  try { users.value = await get('/users/options') } catch { /* 忽略 */ }
}

/* ---------- 项目成员 ---------- */
const membersOpen = ref(false)
const members = ref([])
const memberForm = ref({ user_id: null, role: 'viewer' })
const memberSaving = ref(false)
const memberCandidates = computed(() => {
  const ids = new Set(members.value.map(m => m.id))
  return users.value.filter(u => !ids.has(u.id))
})

async function openMembers() {
  membersOpen.value = true
  await loadMembers()
}

async function loadMembers() {
  try {
    members.value = await get(`/projects/${projectId.value}/members`)
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function addMember() {
  if (!memberForm.value.user_id) return ElMessage.warning('请选择成员')
  memberSaving.value = true
  try {
    members.value = await post(`/projects/${projectId.value}/members`, memberForm.value)
    memberForm.value = { user_id: null, role: 'viewer' }
    ElMessage.success('已添加项目成员')
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    memberSaving.value = false
  }
}

async function changeMemberRole(row, role) {
  try {
    members.value = await put(`/projects/${projectId.value}/members/${row.id}`, { role })
    ElMessage.success('成员角色已更新')
  } catch (e) {
    ElMessage.error(e.message)
    loadMembers()
  }
}

async function removeMember(row) {
  try {
    await ElMessageBox.confirm(`将「${row.name}」移出项目？移出后其将无法查看私有项目。`, '移除项目成员', { type: 'warning' })
    members.value = await del(`/projects/${projectId.value}/members/${row.id}`)
    ElMessage.success('已移除')
  } catch (e) {
    if (e !== 'cancel') ElMessage.error(e.message || '操作失败')
  }
}

async function loadStats() {
  try {
    stats.value = await get(`/projects/${projectId.value}/stats`)
    statsLoaded.value = true
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function loadDaily() {
  try {
    daily.value = await get(`/projects/${projectId.value}/daily?date=${dailyDate.value}`)
  } catch (e) {
    ElMessage.error(e.message)
  }
}

/* ---------- 计划基线 ---------- */
async function loadBaseline() {
  try {
    baseline.value = await get(`/projects/${projectId.value}/baseline`)
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function lockBaseline() {
  if (readOnly.value) return ElMessage.warning('项目已结项、归档或进入回收站，不能调整基线')
  try {
    await ElMessageBox.confirm(
      baseline.value?.baseline_at
        ? '将以当前排期覆盖现有基线，历史偏差对比将基于新基线重新计算。是否继续？'
        : '锁定后将以当前任务排期作为计划基线，用于「计划 vs 实际」偏差分析。是否继续？',
      baseline.value?.baseline_at ? '更新计划基线' : '锁定计划基线',
      { type: 'warning', confirmButtonText: '锁定', cancelButtonText: '取消' }
    )
  } catch { return }
  try {
    const res = await post(`/projects/${projectId.value}/baseline`, {})
    ElMessage.success(res.message)
    await loadBaseline()
    await load()
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function resetBaseline() {
  if (readOnly.value) return ElMessage.warning('项目已结项、归档或进入回收站，不能重置基线')
  try {
    await ElMessageBox.confirm('重置后基线数据将被清除，无法恢复。是否继续？', '重置基线', { type: 'warning', confirmButtonText: '重置', cancelButtonText: '取消' })
  } catch { return }
  try {
    const res = await post(`/projects/${projectId.value}/baseline`, { reset: true })
    ElMessage.success(res.message)
    await loadBaseline()
    await load()
  } catch (e) {
    ElMessage.error(e.message)
  }
}

/* ---------- 迭代 ---------- */
async function loadSprints() {
  try {
    sprints.value = await get(`/projects/${projectId.value}/sprints`)
    if (!selectedSprintId.value && sprints.value.length) {
      const active = sprints.value.find(s => s.status === 'active') || sprints.value[0]
      selectedSprintId.value = active.id
    }
    if (selectedSprintId.value) loadBurndown()
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function loadBurndown() {
  if (!selectedSprintId.value) return
  try {
    burndown.value = await get(`/projects/${projectId.value}/sprints/${selectedSprintId.value}/burndown`)
  } catch (e) {
    ElMessage.error(e.message)
  }
}

const selectedSprint = computed(() => sprints.value.find(s => s.id === selectedSprintId.value) || null)

function selectSprint(id) {
  selectedSprintId.value = id
  loadBurndown()
}

function openSprintCreate() {
  if (readOnly.value) return ElMessage.warning('项目已结项、归档或进入回收站，处于只读状态')
  if (!canManage.value) return ElMessage.warning('仅管理员/项目经理可创建迭代')
  sprintEditing.value = null
  sprintForm.value = {
    name: `Sprint ${sprints.value.length + 1}`,
    goal: '',
    start_date: dayjs().format('YYYY-MM-DD'),
    end_date: dayjs().add(14, 'day').format('YYYY-MM-DD'),
    status: 'planning'
  }
  sprintDialog.value = true
}

function openSprintEdit(s) {
  if (readOnly.value || !canManage.value) return
  sprintEditing.value = s
  sprintForm.value = { name: s.name, goal: s.goal, start_date: s.start_date, end_date: s.end_date, status: s.status }
  sprintDialog.value = true
}

async function saveSprint() {
  const f = sprintForm.value
  if (!f.name?.trim()) return ElMessage.warning('请输入迭代名称')
  if (!f.start_date || !f.end_date) return ElMessage.warning('请选择起止日期')
  if (f.end_date < f.start_date) return ElMessage.warning('结束日期不能早于开始日期')
  sprintSaving.value = true
  try {
    if (sprintEditing.value) await put(`/projects/sprints/${sprintEditing.value.id}`, f)
    else await post(`/projects/${projectId.value}/sprints`, f)
    ElMessage.success(sprintEditing.value ? '迭代已更新' : '迭代已创建')
    sprintDialog.value = false
    await loadSprints()
    await load()
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    sprintSaving.value = false
  }
}

async function setSprintStatus(s, status) {
  if (readOnly.value) return
  try {
    await put(`/projects/sprints/${s.id}`, { status })
    ElMessage.success('迭代状态已更新')
    await loadSprints()
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function removeSprint(s) {
  if (readOnly.value) return
  try {
    await ElMessageBox.confirm(`删除迭代「${s.name}」？其中的任务将回到「待规划」，任务本身不会删除。`, '删除迭代', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' })
  } catch { return }
  try {
    await del(`/projects/sprints/${s.id}`)
    ElMessage.success('迭代已删除')
    if (selectedSprintId.value === s.id) selectedSprintId.value = null
    await loadSprints()
    await load()
  } catch (e) {
    ElMessage.error(e.message)
  }
}

/* ---------- 周报 ---------- */
async function loadWeekly() {
  try {
    weekly.value = await get(`/projects/${projectId.value}/weekly?date=${weeklyDate.value}`)
  } catch (e) {
    ElMessage.error(e.message)
  }
}

const weeklyMarkdown = computed(() => {
  const w = weekly.value
  if (!w) return ''
  const wrap = (title, items, fmt) => {
    if (!items?.length) return `\n### ${title}\n\n无\n`
    return `\n### ${title}\n\n${items.map((x, i) => `${i + 1}. ${fmt(x)}`).join('\n')}\n`
  }
  const person = x => x.owner_name || '未指派'
  return `# ${w.project.name} · 项目周报\n\n` +
    `- 周期：${w.week_start} ~ ${w.week_end}\n` +
    `- 项目负责人：${w.project.owner_name || '未指派'}\n` +
    `- 整体进度：${w.progress_end}%（本周 ${w.progress_delta >= 0 ? '+' : ''}${w.progress_delta}%）\n` +
    `- 任务完成：${w.done_total}/${w.total_tasks}\n\n` +
    `## 一、本周概览\n\n` +
    `| 指标 | 数值 |\n| --- | --- |\n` +
    `| 周初 / 周末进度 | ${w.progress_start}% → ${w.progress_end}% |\n` +
    `| 本周完成 | ${w.done_this_week.length} 项 |\n` +
    `| 上报任务 / 人数 | ${w.reported.tasks} 项 / ${w.reported.users} 人 |\n` +
    `| 本周工时${w.cost_visible ? ' / 已审成本' : ''} | ${w.hours || 0}h${w.cost_visible ? ' / ¥' + Number(w.cost || 0).toLocaleString('zh-CN') : ''} |\n` +
    `| 新增 / 解决问题 | ${w.new_issues} / ${w.resolved_issues} |\n` +
    `| 逾期任务 | ${w.overdue.length} 项 |\n` +
    `| 未解决问题 | ${w.open_issues.length} 个 |\n` +
    `\n## 二、本周完成\n` + (w.done_this_week.length
      ? w.done_this_week.map(t => `- ${t.name}（${person(t)}）`).join('\n') : '无') + '\n' +
    wrap('⚠ 逾期任务', w.overdue, t => `${t.name}（${person(t)}）— 截止 ${t.end_date}，已逾期 ${t.days_overdue} 天，进度 ${t.progress}%`) +
    wrap('三、下周计划', w.next_week, t => `${t.name}（${person(t)}）— ${t.start_date} ~ ${t.end_date}，当前 ${t.progress}%`) +
    wrap('四、关键路径风险', w.critical_risks, t => `${t.name}（${person(t)}）— 截止 ${t.end_date}，进度 ${t.progress}%`) +
    wrap('五、高风险', w.high_risks, r => `${r.title} — 风险值 ${r.score}，${RISK_STRATEGY[r.strategy] || r.strategy}`) +
    wrap('六、未解决问题', w.open_issues, i => `[${i.task_name}] ${i.content}（记录人 ${i.reporter || '匿名'}）`) +
    `\n---\n生成时间：${dayjs().format('YYYY-MM-DD HH:mm')}\n`
})

async function copyWeekly() {
  const md = weeklyMarkdown.value
  if (!md) return
  try {
    await navigator.clipboard.writeText(md)
    ElMessage.success('周报 Markdown 已复制到剪贴板')
  } catch {
    ElMessage.warning('复制失败，请检查浏览器权限，或使用「下载」')
  }
}

function downloadWeekly() {
  const md = weeklyMarkdown.value
  if (!md) return
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${project.value?.name || '项目'}-周报-${weekly.value.week_start}.md`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 3000)
  ElMessage.success('周报已下载')
}

watch(tab, t => {
  if (t === 'stats' || t === 'issues') loadStats()
  if (t === 'daily') loadDaily()
  if (t === 'baseline') loadBaseline()
  if (t === 'sprints') loadSprints()
  if (t === 'weekly') loadWeekly()
  if (t === 'risks') loadRisks()
  if (t === 'timesheets') loadTimesheets()
})
watch(dailyDate, () => { if (tab.value === 'daily') loadDaily() })
watch(weeklyDate, () => { if (tab.value === 'weekly') loadWeekly() })

/* ---------- 任务操作 ---------- */
function openCreate(parent = null) {
  if (readOnly.value) return ElMessage.warning('项目已结项、归档或进入回收站，处于只读状态')
  if (!canManage.value) return ElMessage.warning('仅管理员/项目经理可在项目中拆分任务')
  presetParent.value = parent
  presetRequirement.value = null
  currentTask.value = null
  taskDialog.value = true
}

function openCreateForRequirement(req) {
  if (readOnly.value) return ElMessage.warning('项目已结项、归档或进入回收站，处于只读状态')
  if (!canManage.value) return ElMessage.warning('仅管理员/项目经理可在项目中拆分任务')
  presetParent.value = null
  presetRequirement.value = req
  currentTask.value = null
  taskDialog.value = true
}

function openEdit(task) {
  if (readOnly.value || !canManage.value) return openDetail(task)
  presetParent.value = null
  presetRequirement.value = null
  currentTask.value = task
  taskDialog.value = true
}

function openReport(task) {
  if (readOnly.value) return ElMessage.warning('项目已结项、归档或进入回收站，不能填报工时')
  currentTask.value = task
  reportDialog.value = true
}

function openIssues(task) {
  if (readOnly.value) return openDetail(task)
  currentTask.value = task
  issueDrawer.value = true
}

function openDetail(task) {
  currentTask.value = task
  detailDrawer.value = true
}

async function removeTask(task) {
  if (readOnly.value) return ElMessage.warning('项目已结项、归档或进入回收站，不能删除任务')
  try {
    await ElMessageBox.confirm(
      `删除任务「${task.name}」${task.children?.length ? ` 及其 ${task.children.length} 个子任务` : ''}？该操作不可恢复。`,
      '删除确认', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' }
    )
    await del(`/tasks/${task.id}`)
    ElMessage.success('已删除')
    refreshAll()
  } catch (e) {
    if (e !== 'cancel' && e?.message) ElMessage.error(e.message)
  }
}

async function remind(task) {
  if (readOnly.value) return ElMessage.warning('项目已结项、归档或进入回收站，不能催办')
  try {
    const res = await post(`/tasks/${task.id}/remind`)
    ElMessage.success(res.message)
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function onGanttRange({ task, start_date, end_date }) {
  if (readOnly.value) return
  try {
    const res = await put(`/tasks/${task.id}`, { start_date, end_date })
    const base = `「${task.name}」已调整为 ${start_date} ~ ${end_date}`
    const hint = task.critical ? '（关键路径任务，项目完工日可能顺延）' : ''
    if (res?.conflicts?.length) {
      const c = res.conflicts[0]
      ElMessage.warning(`${base}${hint}；依赖冲突：应不早于 ${c.earliest_start} 开始（前置「${c.pred_name}」）`)
    } else {
      ElMessage.success(base + hint)
    }
    refreshAll()
    if (tab.value === 'sprints') loadSprints()
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function refreshAll() {
  await load()
  loadMilestones()
  loadRequirements()
  if (statsLoaded.value) loadStats()
  if (tab.value === 'daily') loadDaily()
  if (tab.value === 'baseline') loadBaseline()
  if (tab.value === 'weekly') loadWeekly()
  if (tab.value === 'risks') loadRisks()
  if (tab.value === 'timesheets') loadTimesheets()
}

/* ---------- 统计图表 ---------- */
const trendOption = computed(() => {
  if (!stats.value) return {}
  return {
    tooltip: { trigger: 'axis', valueFormatter: v => v + '%' },
    grid: { left: 42, right: 16, top: 26, bottom: 30 },
    xAxis: { type: 'category', data: stats.value.trend.map(t => t.date.slice(5)), axisLabel: { fontSize: 11 } },
    yAxis: { type: 'value', max: 100, axisLabel: { formatter: '{value}%' } },
    series: [{
      type: 'line', smooth: true, name: '项目进度',
      data: stats.value.trend.map(t => t.progress),
      areaStyle: { opacity: .18 }, itemStyle: { color: '#2f6bff' },
      markLine: { symbol: 'none', lineStyle: { color: '#f56c6c', type: 'dashed' }, data: [{ yAxis: 100, label: { formatter: '100% 完成', position: 'insideEndTop' } }] }
    }]
  }
})

const statusOption = computed(() => {
  if (!stats.value) return {}
  const c = stats.value.status_count
  const map = { todo: '未开始', in_progress: '进行中', blocked: '受阻', paused: '暂停', done: '已完成' }
  const color = { todo: '#c0c6d1', in_progress: '#2f6bff', blocked: '#f56c6c', paused: '#E6A23C', done: '#34c07c' }
  return {
    tooltip: { trigger: 'item' },
    legend: { bottom: 0, itemWidth: 12, itemHeight: 12, textStyle: { fontSize: 12 } },
    series: [{
      type: 'pie', radius: ['46%', '68%'], center: ['50%', '44%'],
      label: { formatter: '{b}\n{c} 项', fontSize: 11 },
      data: Object.keys(map).map(k => ({ name: map[k], value: c[k] || 0, itemStyle: { color: color[k] } })).filter(d => d.value > 0)
    }]
  }
})

const workloadOption = computed(() => {
  if (!stats.value) return {}
  const w = stats.value.workload
  return {
    tooltip: { trigger: 'axis' },
    legend: { top: 0, textStyle: { fontSize: 12 } },
    grid: { left: 46, right: 46, top: 34, bottom: 30 },
    xAxis: { type: 'category', data: w.map(x => x.name), axisLabel: { fontSize: 11 } },
    yAxis: [
      { type: 'value', max: 100, axisLabel: { formatter: '{value}%' } },
      { type: 'value', axisLabel: { formatter: '{value} 项' } }
    ],
    series: [
      { name: '工作量占比', type: 'bar', data: w.map(x => x.weight_share), itemStyle: { color: '#2f6bff' }, barWidth: 22 },
      { name: '平均进度', type: 'bar', data: w.map(x => x.avg_progress), itemStyle: { color: '#34c07c' }, barWidth: 22 },
      { name: '负责任务数', type: 'line', yAxisIndex: 1, data: w.map(x => x.owned_count + x.joined_count), itemStyle: { color: '#E6A23C' } }
    ]
  }
})

const dailyReportOption = computed(() => {
  if (!stats.value) return {}
  return {
    tooltip: { trigger: 'axis' },
    legend: { top: 0, textStyle: { fontSize: 12 } },
    grid: { left: 40, right: 40, top: 32, bottom: 30 },
    xAxis: { type: 'category', data: stats.value.daily.map(d => d.date.slice(5)), axisLabel: { fontSize: 11 } },
    yAxis: [
      { type: 'value', name: '条' },
      { type: 'value', name: '人' }
    ],
    series: [
      { name: '上报条数', type: 'bar', data: stats.value.daily.map(d => d.reports), itemStyle: { color: '#53a6ff' }, barWidth: '55%' },
      { name: '上报人数', type: 'line', yAxisIndex: 1, data: stats.value.daily.map(d => d.users), itemStyle: { color: '#9B59B6' } }
    ]
  }
})

const baselineOption = computed(() => {
  const t = baseline.value?.trend || []
  return {
    tooltip: { trigger: 'axis', valueFormatter: v => v + '%' },
    legend: { top: 0, textStyle: { fontSize: 12 } },
    grid: { left: 44, right: 18, top: 34, bottom: 30 },
    xAxis: { type: 'category', data: t.map(x => x.date.slice(5)), axisLabel: { fontSize: 11 } },
    yAxis: { type: 'value', max: 100, axisLabel: { formatter: '{value}%' } },
    series: [
      {
        name: '计划进度（基线）', type: 'line', data: t.map(x => x.planned),
        itemStyle: { color: '#909399' }, lineStyle: { type: 'dashed', width: 2 }, symbol: 'none'
      },
      {
        name: '实际进度', type: 'line', smooth: true, data: t.map(x => x.actual),
        itemStyle: { color: '#2f6bff' }, areaStyle: { opacity: .15 }
      }
    ]
  }
})

const burndownOption = computed(() => {
  const b = burndown.value
  if (!b) return {}
  const dates = [...new Set([...(b.ideal || []).map(x => x.date), ...(b.actual || []).map(x => x.date)])]
  const idealMap = new Map((b.ideal || []).map(x => [x.date, x.remaining]))
  const actualMap = new Map((b.actual || []).map(x => [x.date, x.remaining]))
  return {
    tooltip: { trigger: 'axis', valueFormatter: v => v + '%' },
    legend: { top: 0, textStyle: { fontSize: 12 } },
    grid: { left: 44, right: 18, top: 34, bottom: 30 },
    xAxis: { type: 'category', data: dates.map(d => d.slice(5)), axisLabel: { fontSize: 11 } },
    yAxis: { type: 'value', max: 100, axisLabel: { formatter: '{value}%' } },
    series: [
      { name: '理想燃尽', type: 'line', symbol: 'none', data: dates.map(d => idealMap.has(d) ? idealMap.get(d) : null), itemStyle: { color: '#c0c6d1' }, lineStyle: { type: 'dashed' } },
      { name: '实际剩余', type: 'line', smooth: true, data: dates.map(d => actualMap.has(d) ? actualMap.get(d) : null), itemStyle: { color: '#2f6bff' }, areaStyle: { opacity: .12 } }
    ]
  }
})

const sprintNameMap = computed(() => {
  const m = new Map()
  sprints.value.forEach(s => m.set(s.id, s.name))
  return m
})

const SPRINT_STATUS = {
  planning: { label: '待开始', type: 'info' },
  active: { label: '进行中', type: 'primary' },
  done: { label: '已完成', type: 'success' }
}

/** 看板三列：未开始 / 进行中 / 已完成（按进度划分） */
const sprintBoard = computed(() => {
  const s = selectedSprint.value
  if (!s) return []
  const cols = [
    { key: 'todo', title: '未开始', color: '#c0c6d1', tasks: [] },
    { key: 'doing', title: '进行中', color: '#2f6bff', tasks: [] },
    { key: 'done', title: '已完成', color: '#34c07c', tasks: [] }
  ]
  for (const t of s.tasks || []) {
    const col = t.progress >= 100 ? cols[2] : (t.progress > 0 ? cols[1] : cols[0])
    col.tasks.push(t)
  }
  return cols
})

onMounted(async () => {
  await load()
  await nextTick()
  updateTabOverflow()
  tabsRef.value?.addEventListener('wheel', onTabsWheel, { passive: false })
  window.addEventListener('resize', updateTabOverflow)
  applyRouteQuery()
  loadMilestones()
  loadRequirements()
  loadViews()
  loadColumnPrefs()
  loadUsers()
  loadSprints()
  loadBaseline()
  loadStats()
  loadRisks()
  if (route.query.complete === '1' && canManage.value && !readOnly.value) openComplete()
})
onBeforeUnmount(() => {
  tabsRef.value?.removeEventListener('wheel', onTabsWheel)
  window.removeEventListener('resize', updateTabOverflow)
})
</script>

<template>
  <div v-if="project">
    <!-- 项目头 -->
    <div class="card" style="padding:18px 22px">
      <div class="project-head-main">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
            <h2 style="font-size:18px;margin:0">{{ project.name }}</h2>
            <span class="tag-soft">{{ project.code || '无编号' }}</span>
            <el-tag v-if="project.visibility === 'private'" size="small" type="warning" effect="plain">私有项目</el-tag>
            <el-tag size="small" :type="LIFECYCLE_TAG[lifecycle]?.type">
              {{ LIFECYCLE_TAG[lifecycle]?.label }}
            </el-tag>
          </div>
          <div style="font-size:12.5px;color:var(--pm-text-2);margin-top:9px;display:flex;gap:16px;flex-wrap:wrap">
            <span>负责人：<span class="avatar" style="vertical-align:middle;margin-right:4px"
              :style="{ background: project.owner_color || '#409EFF' }">{{ (project.owner_name || '?').slice(0, 1) }}</span>{{ project.owner_name || '未指派' }}</span>
            <span>📅 {{ project.start_date }} ~ {{ project.end_date }}</span>
            <span :style="{ color: project.days_left < 0 ? '#f56c6c' : '#6b778c' }" v-if="['completed','archived'].includes(lifecycle)">
              ✅ 实际完成 {{ project.actual_end_date || '—' }}
            </span>
            <span v-else :style="{ color: project.days_left < 0 ? '#f56c6c' : '#6b778c' }">
              {{ project.days_left < 0 ? `已超期 ${-project.days_left} 天` : `剩余 ${project.days_left} 天` }}
            </span>
            <span>任务 {{ project.done_tasks }}/{{ project.total_tasks }}</span>
            <span :style="{ color: project.overdue_tasks ? '#f56c6c' : '#6b778c' }">逾期 {{ project.overdue_tasks }}</span>
            <span :style="{ color: project.open_issues ? '#E6A23C' : '#6b778c' }">待解决问题 {{ project.open_issues }}</span>
            <span v-if="baseline?.baseline_at" :style="{ color: baseline.variance < 0 ? '#f56c6c' : (baseline.variance > 0 ? '#34c07c' : '#6b778c') }">
              基线偏差 {{ baseline.variance > 0 ? '+' : '' }}{{ baseline.variance }}%
            </span>
            <span v-if="nextMilestone" :style="{ color: nextMilestone.due_date < dayjs().format('YYYY-MM-DD') ? '#f56c6c' : '#b37feb' }">
              🎯 {{ nextMilestone.name }} · {{ nextMilestone.due_date }} · {{ milestoneDaysText(nextMilestone) }}
            </span>
            <span v-if="insights && !readOnly">
              健康度
              <b :style="{ color: HEALTH[insights.grade]?.color }">{{ insights.score }}</b>
              <el-tag size="small" :type="HEALTH[insights.grade]?.type" effect="plain" style="margin-left:2px">{{ HEALTH[insights.grade]?.label }}</el-tag>
            </span>
            <span v-if="insights?.forecast_finish && !readOnly" :style="{ color: insights.forecast_delay > 0 ? '#f56c6c' : '#6b778c' }">
              预计完工 {{ insights.forecast_finish }}
              <template v-if="insights.forecast_delay > 0">（晚 {{ insights.forecast_delay }} 天）</template>
              <template v-else-if="insights.forecast_delay < 0">（早 {{ -insights.forecast_delay }} 天）</template>
            </span>
            <span v-if="insights?.cost && canViewCost">已审成本 {{ money(insights.cost.cost) }}</span>
          </div>
          <div v-if="project.description" style="font-size:12.5px;color:var(--pm-text-2);margin-top:8px;max-width:640px">
            {{ project.description }}
          </div>
        </div>

        <div class="project-head-bottom">
          <div class="head-stats">
          <div style="text-align:center">
            <div style="font-size:12px;color:var(--pm-text-2)">整体进度</div>
            <div style="font-size:32px;font-weight:700;color:var(--pm-primary);line-height:1.2">{{ project.progress }}%</div>
            <div style="font-size:12px" :class="project.delta_today > 0 ? 'delta-up' : 'delta-none'">
              今日 {{ project.delta_today > 0 ? '+' + project.delta_today : '±0' }}%
            </div>
          </div>
          <div style="text-align:center">
            <div style="font-size:12px;color:var(--pm-text-2)">{{ readOnly ? '项目状态' : '今日上报' }}</div>
            <div :style="{ fontSize: readOnly ? '22px' : '32px' }" style="font-weight:700;line-height:1.2">
              {{ readOnly ? (LIFECYCLE_TAG[lifecycle]?.label || '—') : project.reports_today }}
              <small v-if="!readOnly" style="font-size:13px;color:#6b778c"> 条</small>
            </div>
            <div style="font-size:12px;color:var(--pm-text-2)">
              {{ readOnly ? (project.actual_end_date || project.archived_at?.slice(0,10) || '') : `参与人 ${project.member_count} 人 · ${project.hours_today ?? 0}h` }}
            </div>
          </div>
          </div>
          <div class="project-actions" v-if="canManage">
            <el-button v-if="writable" type="primary" size="small" @click="openCreate()"><el-icon style="margin-right:4px"><Plus /></el-icon>新建任务</el-button>
            <el-button size="small" @click="ganttRef?.scrollToToday()"><el-icon style="margin-right:4px"><Aim /></el-icon>甘特图定位今天</el-button>
            <el-button size="small" @click="openMembers"><el-icon style="margin-right:4px"><User /></el-icon>项目成员</el-button>
            <el-dropdown trigger="click" @command="onProjectCommand">
              <el-button size="small">
                项目操作<el-icon style="margin-left:4px"><ArrowDown /></el-icon>
              </el-button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item v-if="!readOnly" command="complete">完成项目（结项）</el-dropdown-item>
                  <el-dropdown-item v-if="lifecycle === 'completed'" command="archive">归档项目</el-dropdown-item>
                  <el-dropdown-item v-if="lifecycle === 'archived'" command="unarchive">取消归档</el-dropdown-item>
                  <el-dropdown-item v-if="['completed','archived'].includes(lifecycle)" command="reopen">重新打开</el-dropdown-item>
                  <el-dropdown-item command="status-flow" divided>任务状态流配置</el-dropdown-item>
                  <el-dropdown-item command="save-template">另存为模板</el-dropdown-item>
                  <el-dropdown-item v-if="lifecycle !== 'trash'" command="delete">移入回收站</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </div>
        </div>
    </div>

    <!-- 只读提示 -->
    <div v-if="readOnly" class="readonly-banner">
      <div style="display:flex;align-items:flex-start;gap:10px">
        <el-icon :size="18" style="margin-top:2px"><Lock /></el-icon>
        <div>
          <b v-if="lifecycle === 'archived'">项目已归档，当前为只读状态</b>
          <b v-else-if="lifecycle === 'trash'">项目在回收站中，当前为只读状态</b>
          <b v-else>项目已于 {{ (project.completed_at || '').slice(0, 10) }} 结项，当前为只读状态</b>
          <div style="font-size:12.5px;color:#6b778c;margin-top:3px">
            <template v-if="lifecycle === 'archived'">归档项目默认不在项目列表中展示；可取消归档或重新打开后继续维护。</template>
            <template v-else-if="lifecycle === 'trash'">请到项目总览的「回收站」恢复项目后再编辑。</template>
            <template v-else>如需继续修改，请使用「重新打开」恢复为进行中。</template>
          </div>
        </div>
      </div>
      <div v-if="canManage" style="display:flex;gap:8px;flex-shrink:0">
        <el-button v-if="lifecycle === 'archived'" size="small" @click="unarchiveCurrent">取消归档</el-button>
        <el-button v-if="['completed','archived'].includes(lifecycle)" size="small" type="warning" @click="reopenCurrent">重新打开</el-button>
        <el-button v-if="lifecycle === 'trash'" size="small" type="primary" @click="router.push({ path: '/', query: { scope: 'trash' } })">去回收站</el-button>
      </div>
    </div>

    <!-- 结项信息 -->
    <div v-if="project.completed_at" class="card completion-card">
      <div class="card-title">
        <span>结项信息</span>
        <span class="sub">
          结项时间 {{ (project.completed_at || '').slice(0, 16) }}
        </span>
      </div>
      <div class="completion-grid">
        <div><span class="k">实际起止</span><span class="v">{{ project.actual_start_date || '—' }} ~ {{ project.actual_end_date || '—' }}</span></div>
        <div><span class="k">项目自评</span><span class="v">
          <el-rate :model-value="project.completion_score || 0" disabled size="small" />
        </span></div>
        <div v-if="project.reopen_reason"><span class="k">重开记录</span><span class="v">{{ project.reopen_reason }}</span></div>
        <div class="wide"><span class="k">结项总结</span><span class="v">{{ project.completion_summary || '—' }}</span></div>
        <div class="wide"><span class="k">经验教训</span><span class="v">{{ project.lessons_learned || '—' }}</span></div>
      </div>
    </div>

    <!-- 分区 -->
    <div class="section-tabs-shell">
      <button v-if="tabOverflow" class="tab-nav left" :disabled="!canScrollLeft" title="向左滚动" @click="scrollTabs(-240)">
        <el-icon><ArrowLeft /></el-icon>
      </button>
      <div ref="tabsRef" class="section-tabs" :class="{ 'has-overflow': tabOverflow }" @scroll="updateTabOverflow">
      <div class="tab" :class="{ active: tab === 'tasks' }" @click="tab = 'tasks'">任务分解</div>
      <div class="tab" :class="{ active: tab === 'kanban' }" @click="tab = 'kanban'">看板</div>
      <div class="tab" :class="{ active: tab === 'requirements' }" @click="tab = 'requirements'">需求</div>
      <div class="tab" :class="{ active: tab === 'gantt' }" @click="tab = 'gantt'">甘特图</div>
      <div class="tab" :class="{ active: tab === 'milestones' }" @click="tab = 'milestones'">里程碑</div>
      <div class="tab" :class="{ active: tab === 'baseline' }" @click="tab = 'baseline'">计划基线</div>
      <div class="tab" :class="{ active: tab === 'sprints' }" @click="tab = 'sprints'">迭代看板</div>
      <div class="tab" :class="{ active: tab === 'stats' }" @click="tab = 'stats'">进度统计</div>
      <div v-if="canViewContribution" class="tab" :class="{ active: tab === 'contribution' }" @click="tab = 'contribution'">团队贡献</div>
      <div v-if="canUseAi" class="tab" :class="{ active: tab === 'ai' }" @click="tab = 'ai'">AI 分析</div>
      <div class="tab" :class="{ active: tab === 'weekly' }" @click="tab = 'weekly'">项目周报</div>
      <div class="tab" :class="{ active: tab === 'documents' }" @click="tab = 'documents'">项目文档</div>
      <div class="tab" :class="{ active: tab === 'risks' }" @click="tab = 'risks'">
        风险<template v-if="stats?.risks?.open">（{{ stats.risks.open }}）</template>
      </div>
      <div v-if="canApprove" class="tab" :class="{ active: tab === 'timesheets' }" @click="tab = 'timesheets'">
        工时审批<template v-if="stats?.cost?.pending?.hours">（{{ stats.cost.pending.hours }}h）</template>
      </div>
      <div class="tab" :class="{ active: tab === 'issues' }" @click="tab = 'issues'">
        问题记录<template v-if="project.open_issues">（{{ project.open_issues }}）</template>
      </div>
      <div class="tab" :class="{ active: tab === 'daily' }" @click="tab = 'daily'">每日进度</div>
      </div>
      <button v-if="tabOverflow" class="tab-nav right" :disabled="!canScrollRight" title="向右滚动" @click="scrollTabs(240)">
        <el-icon><ArrowRight /></el-icon>
      </button>
    </div>

    <!-- 任务分解 -->
    <div v-show="tab === 'tasks'" class="card">
      <div class="card-title">
        <span>任务分解（WBS）</span>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <span class="sub">父任务进度由子任务按工期加权自动计算 · 点击左侧箭头展开/收起<template v-if="dragEnabled"> · 按住任务名称拖拽：上/下边缘同级排序，中间放入子任务</template><template v-else-if="writable && !readOnly"> · 清除筛选、取消分组并选择「默认排序」后可拖拽排序/调整层级</template></span>
          <el-button-group size="small">
            <el-button @click="expandAllRows">展开全部</el-button>
            <el-button @click="collapseAllRows">收起全部</el-button>
          </el-button-group>
        </div>
      </div>
      <div class="wbs-toolbar">
        <el-input v-model="taskFilters.keyword" size="small" placeholder="搜索任务名称/说明" clearable style="width:190px">
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-select v-model="taskFilters.status" size="small" placeholder="全部状态" clearable style="width:105px">
          <el-option v-for="(v, k) in STATUS" :key="k" :label="v.label" :value="k" />
        </el-select>
        <el-select v-model="taskFilters.priority" size="small" placeholder="全部优先级" clearable style="width:110px">
          <el-option label="高" value="high" />
          <el-option label="中" value="medium" />
          <el-option label="低" value="low" />
        </el-select>
        <el-select v-model="taskFilters.owner" size="small" placeholder="全部负责人" clearable filterable style="width:130px">
          <el-option v-for="u in users" :key="u.id" :label="u.name" :value="String(u.id)" />
        </el-select>
        <el-checkbox v-model="taskFilters.overdue" size="small">仅逾期</el-checkbox>
        <el-select v-model="taskFilters.sort" size="small" style="width:120px">
          <el-option label="默认排序" value="default" />
          <el-option label="按截止日期" value="end_date" />
          <el-option label="按优先级" value="priority" />
          <el-option label="按进度" value="progress" />
          <el-option label="按名称" value="name" />
        </el-select>
        <el-select v-model="taskFilters.groupBy" size="small" placeholder="不分组" clearable style="width:112px">
          <el-option label="不分组" value="none" />
          <el-option label="按状态分组" value="status" />
          <el-option label="按负责人分组" value="owner" />
          <el-option label="按优先级分组" value="priority" />
        </el-select>
        <el-popover placement="bottom" :width="170" trigger="click">
          <template #reference><el-button size="small">列设置</el-button></template>
          <div class="col-prefs">
            <el-checkbox v-model="columnPrefs.owner">负责人</el-checkbox>
            <el-checkbox v-model="columnPrefs.members">参与人</el-checkbox>
            <el-checkbox v-model="columnPrefs.dates">计划时间</el-checkbox>
            <el-checkbox v-model="columnPrefs.deps">依赖 / 迭代</el-checkbox>
            <el-checkbox v-model="columnPrefs.status">状态</el-checkbox>
            <el-checkbox v-model="columnPrefs.impact">进度影响</el-checkbox>
          </div>
        </el-popover>
        <el-select v-model="currentViewId" size="small" placeholder="选择视图" clearable style="width:140px"
                   @change="applyView" @clear="applyView(null)">
          <el-option v-for="v in savedViews" :key="v.id" :value="v.id"
                     :label="v.is_shared ? `${v.name}（共享）` : v.name" />
        </el-select>
        <el-button size="small" @click="openSaveView">保存视图</el-button>
        <el-button v-if="currentViewId" size="small" text type="danger" @click="deleteCurrentView">删除视图</el-button>
        <el-button v-if="activeFilterCount" size="small" text @click="resetFilters">清除筛选（{{ activeFilterCount }}）</el-button>
        <div class="toolbar-right">
          <el-button size="small" @click="exportTasks"><el-icon><Download /></el-icon>导出 Excel</el-button>
          <el-button size="small" text @click="exportCsv">CSV</el-button>
          <el-button v-if="canManage" size="small" :loading="importing" @click="openImport"><el-icon><Upload /></el-icon>导入</el-button>
          <el-button v-if="canManage" size="small" text @click="downloadTemplate">模板</el-button>
          <input ref="importInput" type="file" accept=".xlsx,.xlsm,.csv,text/csv" style="display:none" @change="onImportFile" />
        </div>
      </div>
      <div class="wbs-drop-zone" @dragover.prevent="onDragOver" @dragleave="onDragLeave" @drop.prevent="onDrop">
      <el-table ref="treeTableRef" :data="groupedDisplayTree" row-key="id" class="wbs-table" default-expand-all
                :row-class-name="wbsRowClass" :tree-props="{ children: 'children' }"
                :header-cell-style="{ background: '#fafbfe', color: '#6b778c', fontWeight: 500 }" size="small">
        <el-table-column label="任务名称" min-width="240">
          <template #default="{ row }">
            <div v-if="row.is_group" class="wbs-group-label">
              <el-icon style="margin-right:6px"><FolderOpened /></el-icon>{{ row.name }}
            </div>
            <div v-else class="task-name" :draggable="dragEnabled && !dragSaving"
                 @dragstart="onDragStart($event, row)" @dragend="onDragEnd">
              <el-icon v-if="dragEnabled" class="wbs-drag-handle" :size="13" title="拖拽排序/调整层级"><Rank /></el-icon>
              <el-icon v-if="!row.is_leaf" :size="14" style="color:#2f6bff;flex-shrink:0">
                <FolderOpened />
              </el-icon>
              <span class="dot" :style="{ background: STATUS[row.status]?.color }"></span>
              <span class="truncate task-link" :class="{ 'wbs-parent-name': !row.is_leaf }"
                    :title="row.name + '（点击查看详细说明）'" @click="openDetail(row)">{{ row.name }}</span>
              <el-tag v-if="row.critical" size="small" type="danger" effect="plain" title="关键路径任务：延期将顺延项目完工日">关键</el-tag>
              <el-tag v-if="row.review_state === 'pending'" size="small" type="warning" effect="plain">待验收</el-tag>
              <el-tag v-if="row.overdue" size="small" type="danger" effect="plain">逾期</el-tag>
              <el-tag v-if="!row.is_leaf" size="small" effect="plain" type="info">{{ row.children.length }} 子任务</el-tag>
              <el-badge v-if="row.open_issues" :value="row.open_issues" type="warning">
                <el-icon size="13" style="color:#E6A23C;margin-left:2px"><ChatDotRound /></el-icon>
              </el-badge>
            </div>
          </template>
        </el-table-column>

        <el-table-column v-if="columnPrefs.owner" label="负责人" width="86">
          <template #default="{ row }">
            <span v-if="row.owner" style="display:flex;align-items:center;gap:6px">
              <span class="avatar" :style="{ background: row.owner.color }">{{ row.owner.name.slice(0, 1) }}</span>
              <span class="truncate">{{ row.owner.name }}</span>
            </span>
            <span v-else style="color:#c0c6d1">未指派</span>
          </template>
        </el-table-column>

        <el-table-column v-if="columnPrefs.members" label="参与人" width="80">
          <template #default="{ row }">
            <span v-if="row.members?.length" class="avatar-stack">
              <span v-for="m in row.members" :key="m.id" class="avatar" :style="{ background: m.color }" :title="m.name">{{ m.name.slice(0, 1) }}</span>
            </span>
            <span v-else style="color:#c0c6d1">—</span>
          </template>
        </el-table-column>

        <el-table-column v-if="columnPrefs.dates" label="计划时间" width="150">
          <template #default="{ row }">
            <div style="font-size:11.5px;line-height:1.4;white-space:nowrap" :style="{ color: row.overdue ? '#f56c6c' : '#6b778c' }">
              {{ row.start_date }}<br /><span style="color:#9aa5b8">~ {{ row.end_date }}</span>
            </div>
          </template>
        </el-table-column>

        <el-table-column v-if="columnPrefs.deps" label="依赖 / 迭代" width="115">
          <template #default="{ row }">
            <div style="display:flex;flex-direction:column;gap:2px;font-size:11.5px;line-height:1.5">
              <span v-if="row.dep_name" style="color:#6b778c" :title="`前置任务：${row.dep_name}`">↳ {{ row.dep_name }}</span>
              <span v-if="row.sprint_id" class="tag-soft" style="align-self:flex-start">{{ sprintNameMap.get(row.sprint_id) || '迭代' }}</span>
              <span v-if="row.float_days != null" :style="{ color: row.critical ? '#f56c6c' : '#9aa5b8' }">
                {{ row.critical ? '关键路径' : `浮动 ${row.float_days} 天` }}
              </span>
              <span v-if="!row.dep_name && !row.sprint_id && row.float_days == null" style="color:#c0c6d1">—</span>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="进度（工时）" width="130">
          <template #default="{ row }">
            <el-tooltip placement="top" :show-after="150">
              <template #content>
                <template v-if="row.is_leaf">进度 = 累计 {{ row.total_hours ?? 0 }}h ÷ 预估 {{ row.estimate_hours || 0 }}h，由系统计算<br />完成需通过验收</template>
                <template v-else>父任务进度 = 子任务按工期加权，由系统计算</template>
              </template>
              <div>
                <div class="pm-progress">
                  <div class="bar"><i :style="{ width: row.progress + '%', background: row.progress >= 100 ? '#34c07c' : '#2f6bff' }"></i></div>
                  <span class="num">{{ row.progress }}%</span>
                </div>
                <div style="font-size:10.5px;color:#9aa5b8;margin-top:2px">
                  <template v-if="row.is_leaf">{{ row.total_hours ?? 0 }} / {{ row.estimate_hours || 0 }}h</template>
                  <template v-else>子任务汇总</template>
                </div>
              </div>
            </el-tooltip>
          </template>
        </el-table-column>

        <el-table-column v-if="columnPrefs.impact" label="对项目进度影响" width="125">
          <template #default="{ row }">
            <el-tooltip placement="top" :show-after="150">
              <template #content>
                工期权重：{{ row.weight }} 天（占项目 {{ row.weight_share }}%）<br />
                当前已贡献项目进度：{{ row.contribution }}%<br />
                全部完成还可提升：{{ row.potential }}%
              </template>
              <div class="impact-tip">
                <span>已贡献 <b>{{ row.contribution }}%</b></span>
                <span>可提升 <b style="color:#34c07c">{{ row.potential }}%</b></span>
              </div>
            </el-tooltip>
          </template>
        </el-table-column>

        <el-table-column v-if="columnPrefs.status" label="状态" width="86">
          <template #default="{ row }">
            <el-dropdown v-if="canChangeTaskStatus(row)" trigger="click" @command="v => changeTaskStatus(row, v)">
              <el-tag size="small" :type="STATUS[row.status]?.type" style="cursor:pointer">
                {{ STATUS[row.status]?.label }} <span style="font-size:9px">▼</span>
              </el-tag>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item v-for="s in STATUS_OPTIONS" :key="s.value" :command="s.value">{{ s.label }}</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
            <el-tag v-else size="small" :type="STATUS[row.status]?.type">{{ STATUS[row.status]?.label }}</el-tag>
          </template>
        </el-table-column>

        <el-table-column label="操作" :width="writable ? 380 : 196" fixed="right">
          <template #default="{ row }">
            <div v-if="!row.is_group" class="table-actions">
              <el-button size="small" type="info" text @click="openDetail(row)">详情</el-button>
              <el-button v-if="writable && canReport(row) && row.progress < 100 && row.review_state !== 'pending'" size="small" type="primary" text @click="openReport(row)">填报工时</el-button>
              <el-button v-if="!readOnly && canReport(row)" size="small" text @click="openIssues(row)">问题</el-button>
              <template v-if="writable">
                <el-button size="small" text @click="openEdit(row)">编辑</el-button>
                <el-button size="small" text @click="openCreate(row)">子任务</el-button>
                <el-button v-if="row.progress < 100" size="small" text type="warning" @click="remind(row)">催办</el-button>
                <el-button size="small" text type="danger" @click="removeTask(row)">删除</el-button>
              </template>
            </div>
          </template>
        </el-table-column>
      </el-table>
      </div>
      <div v-if="dragTask && dragEnabled" class="wbs-root-drop" :class="{ active: dropTarget?.id === '__root__' }"
           @dragover.prevent="onRootDragOver" @drop.prevent="onDrop">
        <el-icon><Top /></el-icon> 拖到此处提升为顶层任务
      </div>
      <div v-if="!tree.length" class="empty">
        还没有任务<template v-if="canManage">，点击右上角「新建任务」开始拆分项目</template>
      </div>
    </div>

    <!-- 项目级看板 -->
    <div v-show="tab === 'kanban'">
      <ProjectKanban :tasks="tree" :project-owner-id="project.owner_id" :read-only="readOnly" :flow="statusFlow"
                     @saved="refreshAll" @open="openDetail" />
    </div>

    <!-- 需求池 -->
    <div v-show="tab === 'requirements'">
      <ProjectRequirements :project-id="projectId" :requirements="requirements" :can-manage="canManage"
                           :read-only="readOnly" :users="users"
                           @changed="refreshAll" @create-task="openCreateForRequirement" />
    </div>

    <!-- 甘特图 -->
    <div v-show="tab === 'gantt'">
      <GanttChart
        ref="ganttRef"
        :tasks="tree"
        :milestones="milestones"
        :project-start="project.start_date"
        :project-end="project.end_date"
        :editable="writable"
        @edit="openEdit"
        @update-range="onGanttRange"
      />
    </div>

    <!-- 里程碑 -->
    <div v-show="tab === 'milestones'">
      <ProjectMilestones :project-id="projectId" :milestones="milestones" :can-manage="canManage"
                         :read-only="readOnly" :users="users" @changed="refreshAll" />
    </div>

    <!-- 项目文档 -->
    <div v-show="tab === 'documents'">
      <ProjectDocuments :project="project" :tasks="tree" :users="users"
                        :can-edit="canManage" :writable="!readOnly" />
    </div>

    <!-- 计划基线 -->
    <div v-show="tab === 'baseline'">
      <div v-if="!baseline" class="card"><el-skeleton :rows="5" animated /></div>
      <div v-else-if="!baseline.baseline_at" class="card empty">
        <div style="font-size:38px;margin-bottom:6px">🎯</div>
        <p style="margin:0 0 14px">尚未锁定计划基线。锁定后即可对比「计划 vs 实际」，量化落后/领先天数。</p>
        <el-button v-if="writable" type="primary" @click="lockBaseline">锁定当前计划为基线</el-button>
        <div v-else class="sub2">请联系项目经理锁定基线</div>
      </div>
      <template v-else>
        <div class="stat-grid cols-4" style="margin-bottom:16px">
          <div class="stat">
            <div class="label">计划应达进度</div>
            <div class="value">{{ baseline.planned_today }}<small>%</small></div>
            <div class="extra">按基线排期线性推算</div>
          </div>
          <div class="stat">
            <div class="label">实际进度</div>
            <div class="value" style="color:var(--pm-primary)">{{ baseline.actual_today }}<small>%</small></div>
            <div class="extra">取自最新进度上报</div>
          </div>
          <div class="stat">
            <div class="label">进度偏差</div>
            <div class="value" :style="{ color: baseline.variance < 0 ? '#f56c6c' : (baseline.variance > 0 ? '#34c07c' : '#1f2d3d') }">
              {{ baseline.variance > 0 ? '+' : '' }}{{ baseline.variance }}<small>%</small>
            </div>
            <div class="extra">{{ baseline.variance < 0 ? '落后计划，需采取纠偏措施' : (baseline.variance > 0 ? '领先计划' : '与计划一致') }}</div>
          </div>
          <div class="stat">
            <div class="label">延期任务</div>
            <div class="value" :style="{ color: baseline.delayed_count ? '#f56c6c' : '#1f2d3d' }">
              {{ baseline.delayed_count }}<small>项</small>
            </div>
            <div class="extra">最大延期 {{ baseline.max_delay }} 天</div>
          </div>
        </div>

        <div class="card">
          <div class="card-title">
            <span>计划 vs 实际（近 30 天）</span>
            <span class="sub">基线锁定于 {{ (baseline.baseline_at || '').slice(0, 16) }}</span>
          </div>
          <BaseChart :option="baselineOption" height="300px" />
        </div>

        <div class="card" style="margin-bottom:0">
          <div class="card-title">
            <span>任务偏差明细（{{ baseline.delays.length }}）</span>
            <div v-if="writable" style="display:flex;gap:8px">
              <el-button size="small" @click="lockBaseline">更新基线</el-button>
              <el-button size="small" type="danger" plain @click="resetBaseline">重置基线</el-button>
            </div>
          </div>
          <el-table :data="baseline.delays" size="small" max-height="420">
            <el-table-column prop="name" label="任务" min-width="220" show-overflow-tooltip />
            <el-table-column label="基线计划" width="185">
              <template #default="{ row }"><span style="font-size:12px">{{ row.baseline_start }} ~ {{ row.baseline_end }}</span></template>
            </el-table-column>
            <el-table-column label="当前计划" width="185">
              <template #default="{ row }"><span style="font-size:12px">{{ row.current_start }} ~ {{ row.current_end }}</span></template>
            </el-table-column>
            <el-table-column label="进度" width="70">
              <template #default="{ row }"><b>{{ row.progress }}%</b></template>
            </el-table-column>
            <el-table-column label="延期" width="100">
              <template #default="{ row }">
                <el-tag v-if="row.delay_days > 0" type="danger" size="small" effect="plain">+{{ row.delay_days }} 天</el-tag>
                <span v-else style="color:#34c07c;font-size:12px">按期</span>
              </template>
            </el-table-column>
            <el-table-column label="已逾期" width="90">
              <template #default="{ row }">
                <span :style="{ color: row.overdue_days ? '#f56c6c' : '#c0c6d1' }">{{ row.overdue_days ? row.overdue_days + ' 天' : '—' }}</span>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </template>
    </div>

    <!-- 迭代看板 -->
    <div v-show="tab === 'sprints'">
      <div class="card">
        <div class="card-title">
          <span>迭代（Sprint）</span>
          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
            <span class="sub">时间盒管理 + 看板 + 燃尽图；传统瀑布项目可忽略</span>
            <el-button v-if="writable" size="small" type="primary" @click="openSprintCreate">新建迭代</el-button>
          </div>
        </div>
        <div v-if="!sprints.length" class="empty">
          还没有迭代。敏捷项目可创建 1~2 周的时间盒，把任务归入迭代进行跟踪。
        </div>
        <div v-else class="sprint-grid">
          <div v-for="s in sprints" :key="s.id" class="sprint-card" :class="{ selected: s.id === selectedSprintId }" @click="selectSprint(s.id)">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
              <div style="min-width:0">
                <div style="font-weight:600;font-size:14px">{{ s.name }}</div>
                <div class="sub2">{{ s.start_date }} ~ {{ s.end_date }}</div>
              </div>
              <el-tag size="small" :type="SPRINT_STATUS[s.status]?.type">{{ SPRINT_STATUS[s.status]?.label }}</el-tag>
            </div>
            <div v-if="s.goal" class="sprint-goal">🎯 {{ s.goal }}</div>
            <div class="pm-progress" style="margin-top:10px">
              <div class="bar"><i :style="{ width: s.progress + '%', background: s.progress >= 100 ? '#34c07c' : '#2f6bff' }"></i></div>
              <span class="num">{{ s.progress }}%</span>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px">
              <span class="sub2">完成 {{ s.done_count }}/{{ s.task_count }} 项</span>
              <div v-if="writable" style="display:flex;gap:2px" @click.stop>
                <el-button link size="small" @click="openSprintEdit(s)">编辑</el-button>
                <el-button v-if="s.status === 'planning'" link size="small" type="primary" @click="setSprintStatus(s, 'active')">开始</el-button>
                <el-button v-if="s.status === 'active'" link size="small" type="success" @click="setSprintStatus(s, 'done')">完成</el-button>
                <el-button link size="small" type="danger" @click="removeSprint(s)">删除</el-button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <template v-if="selectedSprint">
        <div class="card">
          <div class="card-title">
            <span>{{ selectedSprint.name }} · 看板</span>
            <span class="sub">按进度自动分列 · 共 {{ selectedSprint.task_count }} 个任务</span>
          </div>
          <div class="kanban">
            <div v-for="col in sprintBoard" :key="col.key" class="kanban-col">
              <div class="kanban-head"><i :style="{ background: col.color }"></i>{{ col.title }}<span class="count">{{ col.tasks.length }}</span></div>
              <div class="kanban-body">
                <div v-for="t in col.tasks" :key="t.id" class="kanban-card" @click="openDetail(t)">
                  <div class="kanban-title">{{ t.name }}</div>
                  <div class="kanban-meta">
                    <span v-if="t.owner_name" style="display:flex;align-items:center;gap:5px">
                      <span class="avatar" :style="{ background: t.owner_color || '#409EFF' }" style="width:18px;height:18px;font-size:10px">{{ t.owner_name.slice(0, 1) }}</span>{{ t.owner_name }}
                    </span>
                    <span v-else style="color:#c0c6d1">未指派</span>
                    <span>{{ t.progress }}%</span>
                  </div>
                  <div class="kanban-date">截止 {{ t.end_date }}<template v-if="t.review_state === 'pending'"> · 待验收</template></div>
                </div>
                <div v-if="!col.tasks.length" class="kanban-empty">暂无任务</div>
              </div>
            </div>
          </div>
        </div>

        <div class="card" style="margin-bottom:0">
          <div class="card-title">
            <span>燃尽图</span>
            <span class="sub">
              剩余工作量按工期加权 · 已完成 {{ burndown?.done_count ?? 0 }}/{{ burndown?.task_count ?? 0 }}
              <template v-if="burndown && burndown.days_left >= 0"> · 剩余 {{ burndown.days_left }} 天</template>
            </span>
          </div>
          <BaseChart v-if="burndown" :option="burndownOption" height="280px" />
          <el-skeleton v-else :rows="4" animated />
        </div>
      </template>
    </div>

    <!-- 项目周报 -->
    <div v-show="tab === 'weekly'" class="card">
      <div class="card-title">
        <span>项目周报</span>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <el-date-picker v-model="weeklyDate" type="date" value-format="YYYY-MM-DD" size="small" :clearable="false" />
          <el-button size="small" @click="weeklyDate = dayjs().format('YYYY-MM-DD')">本周</el-button>
          <el-button size="small" type="primary" plain :disabled="!weekly" @click="copyWeekly">复制 Markdown</el-button>
          <el-button size="small" :disabled="!weekly" @click="downloadWeekly">下载 .md</el-button>
        </div>
      </div>
      <template v-if="weekly">
        <div class="weekly-head">
          <span>统计周期 <b>{{ weekly.week_start }} ~ {{ weekly.week_end }}</b></span>
          <span class="sub2">项目负责人 {{ weekly.project.owner_name || '未指派' }} · 任务完成 {{ weekly.done_total }}/{{ weekly.total_tasks }}</span>
        </div>
        <div class="stat-grid cols-5" style="margin:14px 0 18px">
          <div class="stat">
            <div class="label">本周进度变化</div>
            <div class="value" :style="{ color: weekly.progress_delta > 0 ? '#34c07c' : '#1f2d3d' }">
              {{ weekly.progress_delta > 0 ? '+' : '' }}{{ weekly.progress_delta }}<small>%</small>
            </div>
            <div class="extra">周初 {{ weekly.progress_start }}% → 周末 {{ weekly.progress_end }}%</div>
          </div>
          <div class="stat">
            <div class="label">本周完成</div>
            <div class="value">{{ weekly.done_this_week.length }}<small>项</small></div>
            <div class="extra">累计完成 {{ weekly.done_total }} 项</div>
          </div>
          <div class="stat">
            <div class="label">进度上报</div>
            <div class="value">{{ weekly.reported.tasks }}<small>项任务</small></div>
            <div class="extra">{{ weekly.reported.users }} 人参与 · {{ weekly.reported.reports }} 条记录</div>
          </div>
          <div class="stat">
            <div class="label">{{ weekly.cost_visible ? '本周工时 / 成本' : '本周工时' }}</div>
            <div class="value" style="color:#2f6bff">{{ weekly.hours ?? 0 }}<small>h</small></div>
            <div class="extra" v-if="weekly.cost_visible">已审成本 {{ money(weekly.cost) }}</div>
            <div class="extra" v-else>成本金额仅项目负责人可见</div>
          </div>
          <div class="stat">
            <div class="label">问题</div>
            <div class="value" :style="{ color: weekly.new_issues ? '#E6A23C' : '#1f2d3d' }">
              +{{ weekly.new_issues }}<small>新增</small>
            </div>
            <div class="extra">解决 {{ weekly.resolved_issues }} 个 · 未解决 {{ weekly.open_issues.length }} 个</div>
          </div>
        </div>

        <el-row :gutter="18">
          <el-col :span="12">
            <div class="weekly-block">
              <div class="weekly-title">✅ 本周完成（{{ weekly.done_this_week.length }}）</div>
              <div v-for="t in weekly.done_this_week" :key="t.id" class="weekly-line">
                <span class="truncate">{{ t.name }}</span><span class="sub2">{{ t.owner_name || '未指派' }}</span>
              </div>
              <div v-if="!weekly.done_this_week.length" class="sub2">本周暂无完成的任务</div>
            </div>
            <div class="weekly-block">
              <div class="weekly-title">⚠ 逾期任务（{{ weekly.overdue.length }}）</div>
              <div v-for="t in weekly.overdue" :key="t.id" class="weekly-line">
                <span class="truncate">{{ t.name }}</span>
                <span class="sub2">{{ t.owner_name || '未指派' }} · 逾期 {{ t.days_overdue }} 天</span>
              </div>
              <div v-if="!weekly.overdue.length" class="sub2">无逾期任务 🎉</div>
            </div>
            <div class="weekly-block">
              <div class="weekly-title">📌 下周计划（{{ weekly.next_week.length }}）</div>
              <div v-for="t in weekly.next_week" :key="t.id" class="weekly-line">
                <span class="truncate">{{ t.name }}</span>
                <span class="sub2">{{ t.start_date }} ~ {{ t.end_date }}</span>
              </div>
              <div v-if="!weekly.next_week.length" class="sub2">下周暂无计划开始的任务</div>
            </div>
          </el-col>
          <el-col :span="12">
            <div class="weekly-block">
              <div class="weekly-title">🔴 关键路径风险（{{ weekly.critical_risks.length }}）</div>
              <div v-for="t in weekly.critical_risks" :key="t.id" class="weekly-line">
                <span class="truncate">{{ t.name }}</span>
                <span class="sub2">{{ t.owner_name || '未指派' }} · 截止 {{ t.end_date }} · {{ t.progress }}%</span>
              </div>
              <div v-if="!weekly.critical_risks.length" class="sub2">近期无关键路径风险</div>
            </div>
            <div class="weekly-block">
              <div class="weekly-title">🚨 高风险（{{ weekly.high_risks?.length || 0 }}）</div>
              <div v-for="r in weekly.high_risks" :key="r.id" class="weekly-line">
                <span class="truncate">{{ r.title }}</span>
                <span class="sub2">风险值 {{ r.score }} · {{ RISK_STRATEGY[r.strategy] || r.strategy }}</span>
              </div>
              <div v-if="!weekly.high_risks?.length" class="sub2">无高风险（≥15）</div>
            </div>
            <div class="weekly-block">
              <div class="weekly-title">❗ 未解决问题（{{ weekly.open_issues.length }}）</div>
              <div v-for="i in weekly.open_issues" :key="i.id" class="weekly-line">
                <span class="truncate">{{ i.content }}</span>
                <span class="sub2">{{ i.task_name }} · {{ i.reporter || '匿名' }}</span>
              </div>
              <div v-if="!weekly.open_issues.length" class="sub2">无未解决问题 🎉</div>
            </div>
            <div class="weekly-block">
              <div class="weekly-title">🕘 本周动态（{{ weekly.activities.length }}）</div>
              <div v-for="(a, i) in weekly.activities" :key="i" class="weekly-line">
                <span class="truncate">{{ a.detail }}</span>
                <span class="sub2">{{ a.user_name || '系统' }} · {{ (a.created_at || '').slice(5, 16) }}</span>
              </div>
              <div v-if="!weekly.activities.length" class="sub2">本周暂无动态</div>
            </div>
          </el-col>
        </el-row>
      </template>
      <el-skeleton v-else :rows="6" animated />
    </div>

    <!-- 风险登记册 -->
    <div v-show="tab === 'risks'">
      <div class="stat-grid cols-4" style="margin-bottom:16px">
        <div class="stat">
          <div class="label">风险总数</div>
          <div class="value">{{ riskSummary.total }}<small>个</small></div>
          <div class="extra">已关闭 {{ riskSummary.closed }} 个</div>
        </div>
        <div class="stat">
          <div class="label">待应对风险</div>
          <div class="value" :style="{ color: riskSummary.open ? '#E6A23C' : '#34c07c' }">{{ riskSummary.open }}<small>个</small></div>
          <div class="extra">需制定应对措施</div>
        </div>
        <div class="stat">
          <div class="label">高风险（≥15）</div>
          <div class="value" :style="{ color: riskSummary.high ? '#f56c6c' : '#1f2d3d' }">{{ riskSummary.high }}<small>个</small></div>
          <div class="extra">概率 × 影响 ≥ 15</div>
        </div>
        <div class="stat">
          <div class="label">最大风险值</div>
          <div class="value" style="color:#f56c6c">{{ Math.max(0, ...risks.map(r => r.score)) }}<small>/25</small></div>
          <div class="extra">5×5 矩阵评估</div>
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>风险矩阵（概率 × 影响）</span>
          <span class="sub">颜色越深风险越高，格子中的数字为风险数量；点击「登记风险」补充</span>
        </div>
        <BaseChart :option="riskHeatOption" height="330px" />
      </div>

      <div class="card" style="margin-bottom:0">
        <div class="card-title">
          <span>风险登记册（{{ risks.length }}）</span>
          <el-button v-if="!readOnly && isParticipant" size="small" type="primary" @click="openRiskCreate">登记风险</el-button>
        </div>
        <el-table v-if="risks.length" :data="risks" size="small" max-height="440"
                  :header-cell-style="{ background: '#fafbfe', color: '#6b778c', fontWeight: 500 }">
          <el-table-column label="风险" min-width="260">
            <template #default="{ row }">
              <div style="display:flex;align-items:center;gap:6px">
                <el-tag size="small" effect="plain">{{ RISK_CATEGORY[row.category] || row.category }}</el-tag>
                <span class="truncate" style="font-weight:500">{{ row.title }}</span>
              </div>
              <div v-if="row.description" style="font-size:11.5px;color:#9aa5b8;margin-top:2px" class="truncate">{{ row.description }}</div>
            </template>
          </el-table-column>
          <el-table-column label="评分" width="90">
            <template #default="{ row }">
              <span style="display:inline-flex;align-items:center;gap:5px">
                <i :style="{ width: '9px', height: '9px', borderRadius: '50%', background: riskColor(row.probability, row.impact), display: 'inline-block' }"></i>
                <b :style="{ color: row.score >= 15 ? '#f56c6c' : (row.score >= 10 ? '#E6A23C' : '#6b778c') }">{{ row.score }}</b>
                <span style="font-size:11px;color:#9aa5b8">{{ row.probability }}×{{ row.impact }}</span>
              </span>
            </template>
          </el-table-column>
          <el-table-column label="应对策略" width="100">
            <template #default="{ row }">{{ RISK_STRATEGY[row.strategy] || row.strategy }}</template>
          </el-table-column>
          <el-table-column label="负责人" width="100">
            <template #default="{ row }">
              <span v-if="row.owner_name" style="display:flex;align-items:center;gap:5px">
                <span class="avatar" :style="{ background: row.owner_color || '#409EFF', width: '18px', height: '18px', fontSize: '10px' }">{{ row.owner_name.slice(0, 1) }}</span>
                {{ row.owner_name }}
              </span>
              <span v-else style="color:#c0c6d1">未指派</span>
            </template>
          </el-table-column>
          <el-table-column label="状态" width="78">
            <template #default="{ row }">
              <el-tag size="small" :type="RISK_STATUS[row.status]?.type">{{ RISK_STATUS[row.status]?.label }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="截止" width="105">
            <template #default="{ row }">
              <span :style="{ color: row.due_date && row.due_date < dayjs().format('YYYY-MM-DD') && row.status === 'open' ? '#f56c6c' : '#6b778c', fontSize: '12px' }">
                {{ row.due_date || '—' }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="180" fixed="right">
            <template #default="{ row }">
              <div class="table-actions">
                <template v-if="canManage && !readOnly">
                  <el-button size="small" text @click="openRiskEdit(row)">编辑</el-button>
                  <el-button v-if="row.status !== 'closed'" size="small" text type="success" @click="closeRisk(row)">关闭</el-button>
                  <el-button size="small" text type="danger" @click="removeRisk(row)">删除</el-button>
                </template>
                <span v-else style="font-size:12px;color:#c0c6d1">仅可查看</span>
              </div>
            </template>
          </el-table-column>
        </el-table>
        <div v-else class="empty">暂无风险记录，点击右上角「登记风险」开始建立风险登记册</div>
      </div>
    </div>

    <!-- 工时审批（仅管理员/项目负责人可见） -->
    <div v-if="canApprove" v-show="tab === 'timesheets'">
      <div class="stat-grid cols-4" style="margin-bottom:16px">
        <div class="stat">
          <div class="label">待审批工时</div>
          <div class="value" :style="{ color: timesheets?.summary.pending.count ? '#E6A23C' : '#34c07c' }">
            {{ timesheets?.summary.pending.hours ?? 0 }}<small>h</small>
          </div>
          <div class="extra">{{ timesheets?.summary.pending.count ?? 0 }} 条 · 成本 {{ money(timesheets?.summary.pending.cost) }}</div>
        </div>
        <div class="stat">
          <div class="label">已通过工时</div>
          <div class="value" style="color:#34c07c">{{ timesheets?.summary.approved.hours ?? 0 }}<small>h</small></div>
          <div class="extra">{{ timesheets?.summary.approved.count ?? 0 }} 条 · 成本 {{ money(timesheets?.summary.approved.cost) }}</div>
        </div>
        <div class="stat">
          <div class="label">已驳回工时</div>
          <div class="value" :style="{ color: timesheets?.summary.rejected.count ? '#f56c6c' : '#1f2d3d' }">
            {{ timesheets?.summary.rejected.hours ?? 0 }}<small>h</small>
          </div>
          <div class="extra">驳回后不计入进度与成本</div>
        </div>
        <div class="stat">
          <div class="label">审批口径</div>
          <div class="value" style="font-size:19px">工时 × 时薪</div>
          <div class="extra">成员填报默认待审，管理者填报视为已审</div>
        </div>
      </div>

      <div class="card" style="margin-bottom:0">
        <div class="card-title">
          <span>工时明细</span>
          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
            <el-radio-group v-model="tsFilter" size="small">
              <el-radio-button value="pending">待审批</el-radio-button>
              <el-radio-button value="approved">已通过</el-radio-button>
              <el-radio-button value="rejected">已驳回</el-radio-button>
              <el-radio-button value="all">全部</el-radio-button>
            </el-radio-group>
            <el-button v-if="writable && timesheets?.summary.pending.count" size="small" type="primary" plain @click="approveAllHours">
              一键全部通过
            </el-button>
          </div>
        </div>
        <el-table :data="timesheets?.list || []" v-loading="tsLoading" size="small" max-height="520"
                  :header-cell-style="{ background: '#fafbfe', color: '#6b778c', fontWeight: 500 }">
          <el-table-column label="日期" width="105">
            <template #default="{ row }">{{ row.date }}</template>
          </el-table-column>
          <el-table-column prop="task_name" label="任务" min-width="190" show-overflow-tooltip />
          <el-table-column label="成员" width="105">
            <template #default="{ row }">
              <span style="display:flex;align-items:center;gap:5px">
                <span class="avatar" :style="{ background: row.user_color || '#409EFF', width: '18px', height: '18px', fontSize: '10px' }">
                  {{ (row.user_name || '?').slice(0, 1) }}
                </span>
                {{ row.user_name || '未知' }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="工时" width="80">
            <template #default="{ row }"><b>{{ row.hours }}h</b></template>
          </el-table-column>
          <el-table-column label="成本" width="95">
            <template #default="{ row }">{{ money(row.cost) }}</template>
          </el-table-column>
          <el-table-column label="说明" min-width="180">
            <template #default="{ row }">
              <span style="color:var(--pm-text-2);font-size:12px">{{ row.note || '—' }}</span>
            </template>
          </el-table-column>
          <el-table-column label="状态" width="95">
            <template #default="{ row }">
              <el-tag size="small" :type="row.approval === 'approved' ? 'success' : (row.approval === 'rejected' ? 'danger' : 'warning')">
                {{ row.approval === 'approved' ? '已通过' : (row.approval === 'rejected' ? '已驳回' : '待审批') }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="审批时间" width="140">
            <template #default="{ row }">
              <span style="font-size:11.5px;color:#9aa5b8">{{ (row.approved_at || '').slice(0, 16) || '—' }}</span>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="135" fixed="right">
            <template #default="{ row }">
              <div v-if="writable && row.approval === 'pending'" class="table-actions">
                <el-button size="small" text type="success" @click="reviewHours(row, true)">通过</el-button>
                <el-button size="small" text type="danger" @click="reviewHours(row, false)">驳回</el-button>
              </div>
              <span v-else style="font-size:12px;color:#c0c6d1">—</span>
            </template>
          </el-table-column>
        </el-table>
        <div v-if="!timesheets?.list?.length" class="empty">当前筛选下暂无工时记录</div>
      </div>
    </div>

    <!-- 统计 -->
    <div v-show="tab === 'stats'">
      <template v-if="stats">
        <div v-if="!readOnly" class="stat-grid cols-4" style="margin-bottom:16px">
          <div class="stat">
            <div class="label">项目健康度</div>
            <div class="value" :style="{ color: HEALTH[stats.insights.grade]?.color }">
              {{ stats.insights.score }}<small>/100</small>
            </div>
            <div class="extra">
              {{ HEALTH[stats.insights.grade]?.label }} · 近 14 天速度 {{ stats.insights.velocity }}%/天
            </div>
          </div>
          <div class="stat">
            <div class="label">预计完工</div>
            <div class="value" style="font-size:21px;color:#1f2d3d">{{ stats.insights.forecast_finish || '—' }}</div>
            <div class="extra">
              计划 {{ project.end_date }}
              <span v-if="stats.insights.forecast_delay > 0" style="color:#f56c6c"> · 预计晚 {{ stats.insights.forecast_delay }} 天</span>
              <span v-else-if="stats.insights.forecast_delay < 0" style="color:#34c07c"> · 预计早 {{ -stats.insights.forecast_delay }} 天</span>
            </div>
          </div>
          <div class="stat" v-if="canViewCost && stats.cost">
            <div class="label">已审批成本</div>
            <div class="value" style="font-size:22px">{{ money(stats.cost.approved.cost) }}</div>
            <div class="extra">累计 {{ stats.cost.approved.hours }}h · 待审 {{ stats.cost.pending.hours }}h / {{ money(stats.cost.pending.cost) }}</div>
          </div>
          <div class="stat">
            <div class="label">高风险 / SPI</div>
            <div class="value" :style="{ color: stats.risks.high ? '#f56c6c' : '#1f2d3d' }">{{ stats.risks.high }}<small>个</small></div>
            <div class="extra">
              SPI {{ stats.insights.spi ?? '—' }} · 逾期率 {{ Math.round((stats.insights.overdue_ratio || 0) * 100) }}%
            </div>
          </div>
        </div>

        <div class="stat-grid cols-4" style="margin-bottom:16px">
          <div class="stat">
            <div class="label">叶子任务数</div>
            <div class="value">{{ stats.leaf_count }}<small>项</small></div>
            <div class="extra">总工期权重 {{ stats.total_weight }} 天</div>
          </div>
          <div class="stat">
            <div class="label">逾期任务</div>
            <div class="value" :style="{ color: stats.overdue.length ? '#f56c6c' : '#1f2d3d' }">{{ stats.overdue.length }}<small>项</small></div>
            <div class="extra">需督促推进</div>
          </div>
          <div class="stat">
            <div class="label">未来 7 天到期</div>
            <div class="value" :style="{ color: stats.upcoming.length ? '#E6A23C' : '#1f2d3d' }">{{ stats.upcoming.length }}<small>项</small></div>
            <div class="extra">提前预警</div>
          </div>
          <div class="stat">
            <div class="label">待解决问题</div>
            <div class="value" :style="{ color: stats.issues.filter(i => i.status === 'open').length ? '#E6A23C' : '#1f2d3d' }">
              {{ stats.issues.filter(i => i.status === 'open').length }}<small>个</small>
            </div>
            <div class="extra">累计记录 {{ stats.issues.length }} 个</div>
          </div>
        </div>

        <div class="stat-grid cols-2" style="grid-template-columns:1.6fr 1fr;margin-bottom:16px">
          <div class="card" style="margin-bottom:0">
            <div class="card-title">近 30 天项目进度趋势</div>
            <BaseChart :option="trendOption" height="260px" />
          </div>
          <div class="card" style="margin-bottom:0">
            <div class="card-title">任务状态分布</div>
            <BaseChart :option="statusOption" height="260px" />
          </div>
        </div>

        <div class="stat-grid cols-2" style="grid-template-columns:1fr 1fr;margin-bottom:16px">
          <div class="card" style="margin-bottom:0">
            <div class="card-title">成员工作量与进度</div>
            <BaseChart :option="workloadOption" height="270px" />
            <el-table :data="stats.workload" size="small" max-height="230" style="margin-top:8px">
              <el-table-column label="成员" width="110">
                <template #default="{ row }">
                  <span style="display:flex;align-items:center;gap:6px">
                    <span class="avatar" :style="{ background: row.color }">{{ row.name.slice(0, 1) }}</span>{{ row.name }}
                  </span>
                </template>
              </el-table-column>
              <el-table-column prop="owned_count" label="负责" width="60" />
              <el-table-column prop="joined_count" label="参与" width="60" />
              <el-table-column label="工作量占比" width="100">
                <template #default="{ row }"><span class="tag-soft">{{ row.weight_share }}%</span></template>
              </el-table-column>
              <el-table-column label="平均进度" width="90">
                <template #default="{ row }">
                  <span :style="{ color: row.avg_progress >= 80 ? '#34c07c' : (row.avg_progress < 30 ? '#f56c6c' : '#2f6bff'), fontWeight: 600 }">{{ row.avg_progress }}%</span>
                </template>
              </el-table-column>
              <el-table-column label="逾期" width="70">
                <template #default="{ row }">
                  <span :style="{ color: row.overdue_count ? '#f56c6c' : '#c0c6d1' }">{{ row.overdue_count }}</span>
                </template>
              </el-table-column>
            </el-table>
          </div>
          <div class="card" style="margin-bottom:0">
            <div class="card-title">每日进度上报情况</div>
            <BaseChart :option="dailyReportOption" height="270px" />
            <div style="margin-top:10px">
              <div class="card-title" style="font-size:13px;margin-bottom:8px">逾期任务（{{ stats.overdue.length }}）</div>
              <div class="mini-list" style="max-height:190px;overflow:auto">
                <div v-for="t in stats.overdue" :key="t.id" class="mini-item">
                  <div class="grow">
                    <div class="truncate">{{ t.name }}</div>
                    <div class="sub">{{ t.owner_name || '未指派' }} · 截止 {{ t.end_date }} · 已逾期 {{ t.days_overdue }} 天 · 进度 {{ t.progress }}%</div>
                  </div>
                  <el-button v-if="canManage" size="small" type="warning" plain @click="remind(t)">催办</el-button>
                </div>
                <div v-if="!stats.overdue.length" class="empty" style="padding:14px 0">暂无逾期任务 🎉</div>
              </div>
            </div>
          </div>
        </div>
      </template>
      <div v-else class="card"><el-skeleton :rows="5" animated /></div>
    </div>

    <!-- 团队贡献（仅管理员/项目负责人） -->
    <div v-if="tab === 'contribution'">
      <ProjectContribution :project-id="projectId" />
    </div>

    <!-- AI 分析（仅管理员/项目负责人） -->
    <div v-if="tab === 'ai'">
      <ProjectAiPanel :project-id="projectId" :is-admin="isAdmin()" />
    </div>

    <!-- 缺陷 / 问题 -->
    <div v-show="tab === 'issues'" class="card">
      <div class="card-title">
        <span>缺陷 / 问题记录</span>
        <span class="sub">记录实施过程中的缺陷，跟踪严重程度、处理人与状态流转</span>
      </div>
      <template v-if="stats">
        <div class="stat-grid cols-5" style="margin-bottom:14px">
          <div class="stat">
            <div class="label">待处理</div>
            <div class="value" :style="{ color: issueCounts.open ? '#f56c6c' : '#34c07c' }">{{ issueCounts.open }}<small>个</small></div>
          </div>
          <div class="stat">
            <div class="label">处理中</div>
            <div class="value" :style="{ color: issueCounts.in_progress ? '#E6A23C' : '#1f2d3d' }">{{ issueCounts.in_progress }}<small>个</small></div>
          </div>
          <div class="stat">
            <div class="label">待验证</div>
            <div class="value">{{ issueCounts.resolved }}<small>个</small></div>
          </div>
          <div class="stat">
            <div class="label">已关闭 / 拒绝</div>
            <div class="value" style="color:#34c07c">{{ issueCounts.closed }}<small>个</small></div>
          </div>
          <div class="stat">
            <div class="label">未关闭致命缺陷</div>
            <div class="value" :style="{ color: issueCounts.critical ? '#f56c6c' : '#34c07c' }">{{ issueCounts.critical }}<small>个</small></div>
          </div>
        </div>

        <div class="issue-toolbar">
          <el-input v-model="issueFilters.keyword" size="small" clearable placeholder="搜索缺陷内容 / 任务" style="width:220px">
            <template #prefix><el-icon><Search /></el-icon></template>
          </el-input>
          <el-select v-model="issueFilters.status" size="small" clearable placeholder="全部状态" style="width:115px">
            <el-option v-for="(v, k) in ISSUE_STATUS" :key="k" :label="v.label" :value="k" />
          </el-select>
          <el-select v-model="issueFilters.severity" size="small" clearable placeholder="全部严重程度" style="width:130px">
            <el-option v-for="(v, k) in ISSUE_SEVERITY" :key="k" :label="v.label" :value="k" />
          </el-select>
          <el-select v-model="issueFilters.priority" size="small" clearable placeholder="全部优先级" style="width:110px">
            <el-option v-for="(v, k) in ISSUE_PRIORITY" :key="k" :label="v.label" :value="k" />
          </el-select>
          <el-select v-model="issueFilters.assignee" size="small" clearable placeholder="全部处理人" style="width:120px">
            <el-option v-for="u in issueAssigneeOptions" :key="u.id" :label="u.name" :value="u.id" />
          </el-select>
          <el-select v-model="issueFilters.sprint" size="small" clearable placeholder="全部迭代" style="width:120px">
            <el-option v-for="s in issueSprintOptions" :key="s.id" :label="s.name" :value="s.id" />
          </el-select>
          <span class="sub" style="margin-left:auto">共 {{ filteredIssues.length }} 条</span>
        </div>

        <el-table :data="filteredIssues" size="small" :header-cell-style="{ background: '#fafbfe', color: '#6b778c', fontWeight: 500 }">
          <el-table-column label="缺陷" min-width="280">
            <template #default="{ row }">
              <div style="display:flex;gap:8px;align-items:flex-start">
                <el-tag size="small" :type="ISSUE_SEVERITY[row.severity]?.type || 'info'" effect="plain" style="flex-shrink:0">
                  {{ ISSUE_SEVERITY[row.severity]?.label || '一般' }}
                </el-tag>
                <div>
                  <div style="line-height:1.6">{{ row.content }}</div>
                  <div v-if="row.impact" style="font-size:11.5px;color:#E6A23C;margin-top:3px">影响：{{ row.impact }}</div>
                </div>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="任务" width="180" show-overflow-tooltip>
            <template #default="{ row }">
              <el-link type="primary" :underline="false" @click="openIssueTask(row)">{{ row.task_name }}</el-link>
            </template>
          </el-table-column>
          <el-table-column label="迭代" width="100" show-overflow-tooltip>
            <template #default="{ row }">
              <span style="font-size:12px;color:#6b778c">{{ row.sprint_name || '—' }}</span>
            </template>
          </el-table-column>
          <el-table-column label="处理人" width="110">
            <template #default="{ row }">
              <span v-if="row.assignee_name" style="display:flex;align-items:center;gap:5px">
                <span class="avatar" :style="{ background: row.assignee_color || '#409EFF', width: '20px', height: '20px', fontSize: '10px' }">{{ row.assignee_name.slice(0, 1) }}</span>
                {{ row.assignee_name }}
              </span>
              <span v-else style="color:#c0c6d1">未指派</span>
            </template>
          </el-table-column>
          <el-table-column label="优先级" width="80">
            <template #default="{ row }">
              <el-tag size="small" :type="ISSUE_PRIORITY[row.priority]?.type || 'info'" effect="plain">
                {{ ISSUE_PRIORITY[row.priority]?.label || '中' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="截止" width="105">
            <template #default="{ row }">
              <span :style="{ color: row.due_date && row.due_date < dayjs().format('YYYY-MM-DD') && !['closed','rejected'].includes(row.status) ? '#f56c6c' : '#6b778c', fontSize: '12px' }">
                {{ row.due_date || '—' }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="状态" width="90">
            <template #default="{ row }">
              <el-tag size="small" :type="ISSUE_STATUS[row.status]?.type || 'info'">{{ ISSUE_STATUS[row.status]?.label || row.status }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="记录" width="120">
            <template #default="{ row }">
              <div style="font-size:11.5px;color:#9aa5b8">{{ row.reporter || '匿名' }}</div>
              <div style="font-size:11px;color:#c0c6d1">{{ (row.created_at || '').slice(5, 16) }}</div>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="180" fixed="right">
            <template #default="{ row }">
              <div v-if="canActOnIssue(row)" style="display:flex;gap:2px;flex-wrap:wrap">
                <el-button link size="small" @click="editIssue(row)">编辑</el-button>
                <el-button v-for="a in issueActions(row)" :key="a.status" link :type="a.type || 'primary'" size="small"
                           @click="changeIssueStatus(row, a.status)">{{ a.label }}</el-button>
              </div>
              <span v-else style="font-size:12px;color:#c0c6d1">仅可查看</span>
            </template>
          </el-table-column>
        </el-table>
        <div v-if="!filteredIssues.length" class="empty" style="padding:26px">暂无符合条件的缺陷记录</div>
      </template>
      <el-skeleton v-else :rows="4" animated />
    </div>

    <!-- 每日进度 -->
    <div v-show="tab === 'daily'" class="card">
      <div class="card-title">
        <span>每日进度汇总</span>
        <div style="display:flex;gap:10px;align-items:center">
          <el-date-picker v-model="dailyDate" type="date" value-format="YYYY-MM-DD" size="small" :clearable="false" />
          <el-button size="small" @click="dailyDate = dayjs().format('YYYY-MM-DD')">今天</el-button>
        </div>
      </div>
      <template v-if="daily">
        <div class="stat-grid cols-5" style="margin-bottom:16px">
          <div class="stat">
            <div class="label">当日项目进度</div>
            <div class="value">{{ daily.progress }}<small>%</small></div>
            <div class="extra">前一日 {{ daily.prev_progress }}%</div>
          </div>
          <div class="stat">
            <div class="label">当日进度增量</div>
            <div class="value" :style="{ color: daily.progress - daily.prev_progress > 0 ? '#34c07c' : '#909399' }">
              {{ (daily.progress - daily.prev_progress) > 0 ? '+' : '' }}{{ (Math.round((daily.progress - daily.prev_progress) * 10) / 10) }}<small>%</small>
            </div>
            <div class="extra">较前一日变化</div>
          </div>
          <div class="stat">
            <div class="label">当日投入工时</div>
            <div class="value" style="color:#2f6bff">{{ daily.hours ?? 0 }}<small>h</small></div>
            <div class="extra">按成员填报汇总</div>
          </div>
          <div class="stat">
            <div class="label">上报人次</div>
            <div class="value">{{ daily.reports.length }}<small>条</small></div>
            <div class="extra">{{ daily.reported_count }} 人参与上报</div>
          </div>
          <div class="stat">
            <div class="label">有进度变化的任务</div>
            <div class="value">{{ daily.changes.filter(c => c.delta !== 0).length }}<small>项</small></div>
            <div class="extra">共 {{ daily.changes.length }} 个任务</div>
          </div>
        </div>

        <div class="card-title" style="font-size:13px">当日上报明细</div>
        <div v-if="!daily.reports.length" class="empty">当日暂无上报记录</div>
        <div v-for="r in daily.reports" :key="r.id" class="mini-item" style="margin-bottom:8px">
          <span class="avatar" :style="{ background: r.user_color || '#409EFF' }">{{ (r.user_name || '?').slice(0, 1) }}</span>
          <div class="grow">
            <div><b>{{ r.user_name }}</b> → {{ r.task_name }}</div>
            <div v-if="r.note" class="sub">{{ r.note }}</div>
          </div>
          <span class="tag-soft" v-if="r.hours">{{ r.hours }}h</span>
          <span class="tag-soft">进度 {{ r.progress }}%</span>
          <span class="sub" style="min-width:56px;text-align:right">{{ (r.created_at || '').slice(11, 16) }}</span>
        </div>

        <div class="card-title" style="font-size:13px;margin-top:18px">各任务当日进度变化</div>
        <el-table :data="daily.changes" size="small" max-height="330">
          <el-table-column prop="name" label="任务" min-width="220" show-overflow-tooltip />
          <el-table-column label="负责人" width="100">
            <template #default="{ row }">
              <span v-if="row.owner_name" style="display:flex;align-items:center;gap:6px">
                <span class="avatar" :style="{ background: row.owner_color || '#409EFF' }">{{ row.owner_name.slice(0, 1) }}</span>{{ row.owner_name }}
              </span>
              <span v-else style="color:#c0c6d1">—</span>
            </template>
          </el-table-column>
          <el-table-column label="进度" width="90">
            <template #default="{ row }"><b>{{ row.progress }}%</b></template>
          </el-table-column>
          <el-table-column label="当日工时" width="90">
            <template #default="{ row }">
              <span class="tag-soft" v-if="row.hours">{{ row.hours }}h</span>
              <span v-else style="color:#c0c6d1">—</span>
            </template>
          </el-table-column>
          <el-table-column label="较前日" width="90">
            <template #default="{ row }">
              <span :class="row.delta > 0 ? 'delta-up' : 'delta-none'">{{ row.delta > 0 ? '+' + row.delta : (row.delta < 0 ? row.delta : '±0') }}%</span>
            </template>
          </el-table-column>
          <el-table-column label="备注" min-width="200">
            <template #default="{ row }">
              <span style="color:var(--pm-text-2)">{{ row.note || '—' }}</span>
            </template>
          </el-table-column>
          <el-table-column label="计划截止" width="110">
            <template #default="{ row }">
              <span :style="{ color: row.overdue ? '#f56c6c' : '#6b778c' }">{{ row.end_date }}</span>
            </template>
          </el-table-column>
          <el-table-column v-if="columnPrefs.status" label="状态" width="86">
            <template #default="{ row }">
              <el-tag size="small" :type="STATUS[row.status]?.type">{{ STATUS[row.status]?.label }}</el-tag>
            </template>
          </el-table-column>
        </el-table>
      </template>
      <el-skeleton v-else :rows="5" animated />
    </div>

    <TaskDialog v-model="taskDialog" :project="project" :task="currentTask" :tasks="tree" :users="users"
                :sprints="sprints" :milestones="milestones" :requirements="requirements"
                :can-manage="canManage" :preset-requirement="presetRequirement"
                 :preset-parent="presetParent" @saved="refreshAll" />
    <ReportDialog v-model="reportDialog" :task="currentTask" @saved="refreshAll" />
    <IssueDrawer v-model="issueDrawer" :task="currentTask" @saved="refreshAll" />
    <TaskDetail v-model="detailDrawer" :task="currentTask" :editable="writable" :read-only="readOnly" @saved="refreshAll" @edit="openEdit"
                @open-issues="t => { detailDrawer = false; openIssues(t || currentTask.value) }" />

    <!-- 任务状态流配置 -->
    <el-dialog v-model="statusFlowDialog" title="任务状态流配置" width="720px" destroy-on-close>
      <el-alert type="info" :closable="false" show-icon style="margin-bottom:14px"
                title="仅调整状态显示名、顺序、显隐与允许流转；底层状态不变，「已完成」仍只能通过工时达标后验收产生。" />
      <div v-if="statusFlowDraft" v-loading="statusFlowSaving">
        <div class="status-flow-columns">
          <div v-for="(c, idx) in statusFlowDraft.columns" :key="c.key" class="status-flow-col">
            <div class="sf-head">
              <span class="sf-dot" :style="{ background: c.color }"></span>
              <b>{{ c.key }}</b>
            </div>
            <el-input v-model="c.alias" size="small" maxlength="12" placeholder="显示名称" style="margin-top:8px" />
            <el-color-picker v-model="c.color" size="small" style="margin-top:8px" />
            <div class="sf-row"><span>显示</span><el-switch v-model="c.visible" size="small" /></div>
            <div class="sf-row"><span>可拖入</span><el-switch v-model="c.droppable" size="small" /></div>
            <div class="sf-row"><span>顺序</span>
              <el-input-number v-model="c.order" size="small" :min="0" :max="20" controls-position="right" style="width:90px" />
            </div>
          </div>
        </div>
        <div style="margin-top:16px">
          <div style="font-weight:600;margin-bottom:8px">允许流转（勾选该状态可流转到的目标状态）</div>
          <div v-for="c in statusFlowDraft.columns" :key="c.key" class="sf-transition">
            <span class="sf-from">{{ c.alias }}</span>
            <el-checkbox-group v-model="statusFlowDraft.transitions[c.key]" size="small">
              <el-checkbox v-for="t in statusFlowDraft.columns" :key="t.key" :label="t.key" :disabled="t.key === c.key">
                {{ t.alias }}
              </el-checkbox>
            </el-checkbox-group>
          </div>
        </div>
        <div style="margin-top:14px">
          <div style="font-weight:600;margin-bottom:8px">系统状态显示名</div>
          <div style="display:flex;gap:12px">
            <span>待验收 <el-input v-model="statusFlowDraft.systemAliases.review" size="small" maxlength="12" style="width:120px" /></span>
            <span>已完成 <el-input v-model="statusFlowDraft.systemAliases.done" size="small" maxlength="12" style="width:120px" /></span>
          </div>
        </div>
      </div>
      <template #footer>
        <el-button @click="resetStatusFlowConfig">恢复默认</el-button>
        <el-button @click="statusFlowDialog = false">取消</el-button>
        <el-button type="primary" :loading="statusFlowSaving" @click="saveStatusFlowConfig">保存</el-button>
      </template>
    </el-dialog>

    <!-- 项目结项 -->
    <el-dialog v-model="completionDialog" title="项目结项" width="700px" destroy-on-close>
      <div v-loading="closureLoading" style="min-height:120px">
        <template v-if="closure">
          <el-alert v-if="!closure.can_complete" type="warning" show-icon :closable="false"
                    title="存在阻断项，请先处理；确需结项可由管理员强制操作" style="margin-bottom:12px" />
          <el-alert v-else type="success" show-icon :closable="false" title="检查通过，可以结项" style="margin-bottom:12px" />

          <div v-for="b in closure.blocking" :key="b.key" class="closure-item block">
            <div class="closure-label">✕ {{ b.label }}</div>
            <div v-for="it in (b.items || []).slice(0, 6)" :key="it.id" class="closure-sub">
              {{ it.name || it.content }}<template v-if="it.owner_name"> · {{ it.owner_name }}</template>
              <template v-if="it.progress !== undefined"> · 进度 {{ it.progress }}%</template>
            </div>
          </div>
          <div v-for="w in closure.warnings" :key="w.key" class="closure-item warn">
            <div class="closure-label">⚠ {{ w.label }}</div>
          </div>

          <el-form :model="completionForm" label-width="86px" style="margin-top:14px">
            <el-form-item label="结项总结">
              <el-input v-model="completionForm.summary" type="textarea" :rows="3" maxlength="2000" show-word-limit
                        placeholder="项目目标达成情况、主要交付物、遗留事项" />
            </el-form-item>
            <el-form-item label="项目自评">
              <el-rate v-model="completionForm.score" :max="5" show-score score-template="{value} / 5" />
            </el-form-item>
            <el-form-item label="经验教训">
              <el-input v-model="completionForm.lessons_learned" type="textarea" :rows="2" maxlength="2000" show-word-limit
                        placeholder="做得好的、需要改进的、下次可复用的经验" />
            </el-form-item>
            <el-form-item v-if="isAdmin() && !closure.can_complete" label="强制结项">
              <el-checkbox v-model="completionForm.force">忽略阻断项强制结项（仅管理员）</el-checkbox>
              <el-input v-if="completionForm.force" v-model="completionForm.reason" style="margin-top:8px"
                        maxlength="200" placeholder="请填写强制结项原因" />
            </el-form-item>
          </el-form>
        </template>
      </div>
      <template #footer>
        <el-button @click="completionDialog = false">取消</el-button>
        <el-button type="primary" :loading="completing" @click="submitComplete">确认结项</el-button>
      </template>
    </el-dialog>

    <!-- 风险登记 / 编辑 -->
    <el-dialog v-model="riskDialog" :title="riskEditing ? '编辑风险' : '登记风险'" width="620px" destroy-on-close>
      <el-form :model="riskForm" label-width="86px">
        <el-form-item label="风险标题" required>
          <el-input v-model="riskForm.title" maxlength="120" show-word-limit placeholder="如：第三方支付接口不稳定" />
        </el-form-item>
        <el-form-item label="风险分类">
          <el-select v-model="riskForm.category" style="width:100%">
            <el-option v-for="(label, key) in RISK_CATEGORY" :key="key" :label="label" :value="key" />
          </el-select>
        </el-form-item>
        <el-form-item label="概率 / 影响">
          <div style="width:100%">
            <div style="display:flex;gap:18px;align-items:center">
              <div style="flex:1">
                <div style="font-size:12px;color:var(--pm-text-2);margin-bottom:2px">发生概率：{{ riskForm.probability }}</div>
                <el-slider v-model="riskForm.probability" :min="1" :max="5" :step="1" show-stops />
              </div>
              <div style="flex:1">
                <div style="font-size:12px;color:var(--pm-text-2);margin-bottom:2px">影响程度：{{ riskForm.impact }}</div>
                <el-slider v-model="riskForm.impact" :min="1" :max="5" :step="1" show-stops />
              </div>
              <el-tag :color="riskColor(riskForm.probability, riskForm.impact)" effect="dark" style="border:0;color:#fff">
                风险值 {{ riskForm.probability * riskForm.impact }}
              </el-tag>
            </div>
          </div>
        </el-form-item>
        <el-form-item label="应对策略">
          <el-radio-group v-model="riskForm.strategy">
            <el-radio-button v-for="(label, key) in RISK_STRATEGY" :key="key" :value="key">{{ label }}</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="风险负责人">
          <el-select v-model="riskForm.owner_id" clearable placeholder="请选择负责人" style="width:100%">
            <el-option v-for="u in users" :key="u.id" :label="`${u.name}${u.title ? ' · ' + u.title : ''}`" :value="u.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="截止日期">
          <el-date-picker v-model="riskForm.due_date" type="date" value-format="YYYY-MM-DD" placeholder="应对措施截止日期" style="width:100%" />
        </el-form-item>
        <el-form-item v-if="riskEditing" label="状态">
          <el-radio-group v-model="riskForm.status">
            <el-radio-button value="open">待应对</el-radio-button>
            <el-radio-button value="mitigated">已缓解</el-radio-button>
            <el-radio-button value="closed">已关闭</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="风险描述">
          <el-input v-model="riskForm.description" type="textarea" :rows="3" maxlength="1000" show-word-limit
                    placeholder="风险触发条件、可能造成的后果、应对措施" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="riskDialog = false">取消</el-button>
        <el-button type="primary" :loading="riskSaving" @click="saveRisk">保存</el-button>
      </template>
    </el-dialog>

    <!-- 迭代编辑弹窗 -->
    <el-dialog v-model="sprintDialog" :title="sprintEditing ? '编辑迭代' : '新建迭代'" width="520px" destroy-on-close>
      <el-form :model="sprintForm" label-width="82px">
        <el-form-item label="名称" required>
          <el-input v-model="sprintForm.name" maxlength="40" placeholder="如：Sprint 3 · 支付与结算" />
        </el-form-item>
        <el-form-item label="迭代目标">
          <el-input v-model="sprintForm.goal" type="textarea" :rows="2" maxlength="200" show-word-limit placeholder="本次迭代要达成的业务目标" />
        </el-form-item>
        <el-form-item label="起止日期" required>
          <el-date-picker v-model="sprintForm.start_date" type="date" value-format="YYYY-MM-DD" style="width:46%" />
          <span style="width:8%;text-align:center;color:var(--pm-text-2)">至</span>
          <el-date-picker v-model="sprintForm.end_date" type="date" value-format="YYYY-MM-DD" style="width:46%" />
        </el-form-item>
        <el-form-item label="状态">
          <el-radio-group v-model="sprintForm.status">
            <el-radio-button value="planning">待开始</el-radio-button>
            <el-radio-button value="active">进行中</el-radio-button>
            <el-radio-button value="done">已完成</el-radio-button>
          </el-radio-group>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="sprintDialog = false">取消</el-button>
        <el-button type="primary" :loading="sprintSaving" @click="saveSprint">保存</el-button>
      </template>
    </el-dialog>

    <!-- 另存为项目模板 -->
    <el-dialog v-model="templateSaveOpen" title="另存为项目模板" width="460px" append-to-body>
      <el-form label-width="80px">
        <el-form-item label="模板名称" required>
          <el-input v-model="templateForm.name" maxlength="60" />
        </el-form-item>
        <el-form-item label="说明">
          <el-input v-model="templateForm.description" type="textarea" :rows="3" maxlength="500"
                    placeholder="适用场景、包含哪些阶段与交付物" />
        </el-form-item>
      </el-form>
      <el-alert type="info" :closable="false" show-icon
                title="将保存任务树、依赖、里程碑、需求与文档文件夹结构；任务进度、工时与验收状态不会带入新项目。" />
      <template #footer>
        <el-button @click="templateSaveOpen = false">取消</el-button>
        <el-button type="primary" :loading="templateSaving" @click="saveAsTemplate">保存模板</el-button>
      </template>
    </el-dialog>

    <!-- 保存 WBS 视图 -->
    <el-dialog v-model="saveViewOpen" title="保存视图" width="420px" append-to-body>
      <el-form label-width="80px">
        <el-form-item label="视图名称" required>
          <el-input v-model="viewForm.name" maxlength="30" placeholder="如：我的逾期任务" @keyup.enter="saveView" />
        </el-form-item>
        <el-form-item label="共享" v-if="canManage">
          <el-switch v-model="viewForm.shared" />
          <span style="font-size:11.5px;color:#9aa5b8;margin-left:8px">共享后项目成员都能看到此视图</span>
        </el-form-item>
      </el-form>
      <div style="font-size:12px;color:#9aa5b8">将保存当前筛选、排序、分组与列设置。</div>
      <template #footer>
        <el-button @click="saveViewOpen = false">取消</el-button>
        <el-button type="primary" @click="saveView">保存</el-button>
      </template>
    </el-dialog>

    <!-- 项目成员（公开项目可见性为只读，私有项目决定谁可见） -->
    <el-dialog v-model="membersOpen" title="项目成员" width="600px" destroy-on-close>
      <div style="font-size:12.5px;color:var(--pm-text-2);margin-bottom:12px">
        项目负责人默认拥有管理权限；成员可查看私有项目并参与自己负责的任务。
      </div>
      <div style="display:flex;gap:8px;margin-bottom:12px" v-if="canManage">
        <el-select v-model="memberForm.user_id" placeholder="选择成员" filterable style="flex:1">
          <el-option v-for="u in memberCandidates" :key="u.id" :label="`${u.name}${u.title ? ' · ' + u.title : ''}`" :value="u.id" />
        </el-select>
        <el-select v-model="memberForm.role" style="width:110px">
          <el-option label="成员" value="viewer" />
          <el-option label="编辑者" value="editor" />
        </el-select>
        <el-button type="primary" :loading="memberSaving" @click="addMember">添加</el-button>
      </div>
      <el-table :data="members" size="small">
        <el-table-column label="成员">
          <template #default="{ row }">
            <span style="display:flex;align-items:center;gap:7px">
              <span class="avatar" :style="{ background: row.color || '#409EFF', width: '22px', height: '22px', fontSize: '11px' }">{{ (row.name || '?').slice(0, 1) }}</span>
              <span>{{ row.name }}</span>
              <span style="color:#9aa5b8;font-size:11.5px">{{ row.title }}</span>
            </span>
          </template>
        </el-table-column>
        <el-table-column label="角色" width="130">
          <template #default="{ row }">
            <el-select v-if="canManage && row.role !== 'owner'" :model-value="row.role" size="small"
                       @change="v => changeMemberRole(row, v)">
              <el-option label="成员" value="viewer" />
              <el-option label="编辑者" value="editor" />
            </el-select>
            <el-tag v-else size="small" :type="row.role === 'owner' ? 'success' : 'info'">{{ row.role_label }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="80" align="right">
          <template #default="{ row }">
            <el-button v-if="canManage && row.role !== 'owner'" size="small" text type="danger" @click="removeMember(row)">移除</el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-dialog>
  </div>
  <div v-else class="card"><el-skeleton :rows="8" animated /></div>
</template>

<style scoped>
/* 项目头部两列布局 */
.project-head-main { min-width: 0; }
.project-head-bottom {
  display: flex; justify-content: space-between; align-items: center;
  gap: 20px; flex-wrap: wrap; margin-top: 14px; padding-top: 14px;
  border-top: 1px dashed #eef0f5;
}
.head-stats { display: flex; align-items: center; gap: 40px; }
.head-stats > div { min-width: 96px; }
.project-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
.project-actions .el-button { margin-left: 0; }

/* Chrome 风格单行页签 */
.section-tabs-shell { position: relative; margin-bottom: 16px; }
.section-tabs {
  display: flex; gap: 2px; border-bottom: 1px solid var(--pm-border);
  flex-wrap: nowrap; overflow-x: auto; overflow-y: hidden;
  scrollbar-width: none; scroll-behavior: smooth;
}
.section-tabs::-webkit-scrollbar { display: none; }
.section-tabs.has-overflow { padding: 0 18px; }
.section-tabs .tab {
  flex-shrink: 0; white-space: nowrap;
  padding: 8px 14px; font-size: 13px; color: #5a6478; cursor: pointer;
  border: 1px solid transparent; border-bottom: 0; border-radius: 8px 8px 0 0;
  margin-bottom: -1px; user-select: none; transition: background .15s, color .15s;
}
.section-tabs .tab:hover { background: #f2f5fa; color: #1f2d3d; }
.section-tabs .tab.active {
  background: #fff; color: var(--pm-primary); border-color: var(--pm-border);
  font-weight: 600; position: relative; box-shadow: 0 -1px 3px rgba(31,45,61,.04);
}
.section-tabs .tab.active::before {
  content: ''; position: absolute; left: 10px; right: 10px; top: -1px; height: 2px;
  background: var(--pm-primary); border-radius: 2px;
}
.tab-nav {
  position: absolute; top: 50%; transform: translateY(-50%); z-index: 3;
  width: 22px; height: 22px; border-radius: 50%; border: 1px solid #e2e8f2;
  background: #fff; color: #6b778c; cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  box-shadow: 0 2px 6px rgba(31,45,61,.12); padding: 0;
}
.tab-nav:hover { color: var(--pm-primary); border-color: #b9cdfb; }
.tab-nav:disabled { opacity: .35; cursor: default; }
.tab-nav.left { left: -8px; }
.tab-nav.right { right: -8px; }

/* WBS 工具栏 */
.wbs-toolbar {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  padding: 8px 0 12px; border-bottom: 1px dashed #eef0f5; margin-bottom: 8px;
}
.wbs-toolbar .toolbar-right { margin-left: auto; display: flex; gap: 8px; }
.col-prefs { display: flex; flex-direction: column; gap: 4px; }
.col-prefs .el-checkbox { margin-right: 0; }
.issue-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
</style>
