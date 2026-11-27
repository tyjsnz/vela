<script setup>
import { ref, computed, onMounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { get, post, put, del } from '../api.js'
import { store, isManager, isAdmin } from '../store.js'

const router = useRouter()
const route = useRoute()
const projects = ref([])
const users = ref([])
const loading = ref(false)
const scope = ref(['active', 'completed', 'archived', 'trash'].includes(route.query.scope) ? route.query.scope : 'active')
const keyword = ref('')
const dialog = ref(false)
const templateDialog = ref(false)
const templates = ref([])
const templateLoading = ref(false)
const templateSaving = ref(false)
const templateForm = ref({
  template_id: null, name: '', code: '', owner_id: null,
  start_date: '', end_date: '', visibility: 'public'
})
const selectedTemplate = computed(() => templates.value.find(t => t.id === templateForm.value.template_id) || null)
const saving = ref(false)
const form = ref({})
const editingId = ref(null)

const SCOPES = [
  { value: 'active', label: '进行中' },
  { value: 'completed', label: '已完成' },
  { value: 'archived', label: '已归档' },
  { value: 'trash', label: '回收站', managerOnly: true }
]

const LIFECYCLE = {
  planning: { label: '规划中', type: 'info' },
  active: { label: '进行中', type: 'primary' },
  paused: { label: '已暂停', type: 'warning' },
  completed: { label: '已完成', type: 'success' },
  archived: { label: '已归档', type: 'info' },
  trash: { label: '回收站', type: 'danger' }
}

const STATUS = {
  planning: { label: '规划中', type: 'info' },
  active: { label: '进行中', type: 'primary' },
  paused: { label: '已暂停', type: 'warning' },
  completed: { label: '已完成', type: 'success' }
}

const HEALTH = {
  healthy: { label: '健康', type: 'success' },
  watch: { label: '关注', type: 'warning' },
  risk: { label: '风险', type: 'danger' }
}

const avgHealth = computed(() => {
  const list = projects.value.filter(p => p.insights)
  return list.length ? Math.round(list.reduce((s, p) => s + p.insights.score, 0) / list.length) : null
})

const forecastText = p => {
  const ins = p.insights
  if (!ins?.forecast_finish) return null
  if (ins.forecast_delay === null) return ins.forecast_finish
  if (ins.forecast_delay > 0) return `${ins.forecast_finish}（晚 ${ins.forecast_delay} 天）`
  if (ins.forecast_delay < 0) return `${ins.forecast_finish}（早 ${-ins.forecast_delay} 天）`
  return `${ins.forecast_finish}（按期）`
}

async function load() {
  loading.value = true
  try {
    projects.value = await get(`/projects?scope=${scope.value}`)
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    loading.value = false
  }
}

async function loadUsers() {
  try { users.value = await get('/users/options') } catch { /* 忽略 */ }
}

const filtered = computed(() => projects.value.filter(p => {
  const kw = keyword.value.trim().toLowerCase()
  return !kw || p.name.toLowerCase().includes(kw) || (p.code || '').toLowerCase().includes(kw)
}))

const summary = computed(() => {
  const list = projects.value
  const active = list.filter(p => ['planning', 'active', 'paused'].includes(p.lifecycle))
  return {
    total: list.length,
    active: active.length,
    avg: list.length ? Math.round(list.reduce((s, p) => s + p.progress, 0) / list.length * 10) / 10 : 0,
    overdue: list.reduce((s, p) => s + (p.overdue_tasks || 0), 0),
    reports: list.reduce((s, p) => s + (p.reports_today || 0), 0),
    issues: list.reduce((s, p) => s + (p.open_issues || 0), 0)
  }
})

async function openTemplateDialog() {
  templateDialog.value = true
  templateLoading.value = true
  try {
    templates.value = await get('/templates')
    const first = templates.value[0]
    const today = new Date().toISOString().slice(0, 10)
    templateForm.value = {
      template_id: first?.id || null,
      name: first ? `${first.name.replace(/模板$/, '')}项目` : '',
      code: '',
      owner_id: store.user?.id,
      start_date: today,
      end_date: new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10),
      visibility: 'public'
    }
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    templateLoading.value = false
  }
}

function onTemplateChange(id) {
  const t = templates.value.find(x => x.id === id)
  if (t && !templateForm.value.name.trim()) templateForm.value.name = `${t.name.replace(/模板$/, '')}项目`
}

async function createFromTemplate() {
  const f = templateForm.value
  if (!f.template_id) return ElMessage.warning('请选择模板')
  if (!f.name.trim()) return ElMessage.warning('请输入项目名称')
  if (!f.start_date || !f.end_date) return ElMessage.warning('请选择起止日期')
  if (f.end_date < f.start_date) return ElMessage.warning('结束日期不能早于开始日期')
  templateSaving.value = true
  try {
    const res = await post(`/templates/${f.template_id}/create`, f)
    ElMessage.success(res.message || '项目已创建')
    templateDialog.value = false
    router.push(`/project/${res.id}`)
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    templateSaving.value = false
  }
}

async function removeTemplate(t) {
  try {
    await ElMessageBox.confirm(`删除模板「${t.name}」？不会影响已创建的项目。`, '删除模板', { type: 'warning' })
    await del('/templates/' + t.id)
    ElMessage.success('模板已删除')
    templates.value = templates.value.filter(x => x.id !== t.id)
    if (templateForm.value.template_id === t.id) templateForm.value.template_id = templates.value[0]?.id || null
  } catch (e) {
    if (e !== 'cancel') ElMessage.error(e.message || '操作失败')
  }
}

function openCreate() {
  editingId.value = null
  form.value = {
    name: '', code: '', description: '',
    start_date: new Date().toISOString().slice(0, 10),
    end_date: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
    owner_id: store.user?.id, status: 'active', visibility: 'public'
  }
  dialog.value = true
}

function openEdit(p) {
  editingId.value = p.id
  form.value = { ...p }
  dialog.value = true
}

async function save() {
  if (!form.value.name?.trim()) return ElMessage.warning('请输入项目名称')
  if (!form.value.start_date || !form.value.end_date) return ElMessage.warning('请选择起止日期')
  if (form.value.end_date < form.value.start_date) return ElMessage.warning('结束日期不能早于开始日期')
  saving.value = true
  try {
    if (editingId.value) await put(`/projects/${editingId.value}`, form.value)
    else await post('/projects', form.value)
    ElMessage.success('保存成功')
    dialog.value = false
    load()
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    saving.value = false
  }
}

async function remove(p) {
  try {
    await ElMessageBox.confirm(`将项目「${p.name}」移入回收站？可在「回收站」中恢复。`, '移入回收站', { type: 'warning', confirmButtonText: '移入回收站', cancelButtonText: '取消' })
    await del(`/projects/${p.id}`)
    ElMessage.success('已移入回收站')
    load()
  } catch (e) {
    if (e !== 'cancel' && e?.message) ElMessage.error(e.message)
  }
}

function goComplete(p) {
  router.push({ path: `/project/${p.id}`, query: { complete: '1' } })
}

async function archiveProject(p) {
  try {
    await ElMessageBox.confirm(`归档项目「${p.name}」？归档后默认列表隐藏，项目保持只读，可随时取消归档。`, '归档项目', { type: 'info', confirmButtonText: '归档', cancelButtonText: '取消' })
    await post(`/projects/${p.id}/archive`)
    ElMessage.success('项目已归档')
    load()
  } catch (e) {
    if (e !== 'cancel' && e?.message) ElMessage.error(e.message)
  }
}

async function unarchiveProject(p) {
  try {
    await post(`/projects/${p.id}/unarchive`)
    ElMessage.success('已取消归档')
    load()
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function reopenProject(p) {
  try {
    const { value } = await ElMessageBox.prompt(
      `重新打开项目「${p.name}」后恢复为进行中，可继续编辑。请填写原因：`,
      '重新打开项目',
      { inputPattern: /.{2,}/, inputErrorMessage: '请至少填写 2 个字', confirmButtonText: '重新打开', cancelButtonText: '取消' }
    )
    await post(`/projects/${p.id}/reopen`, { reason: value })
    ElMessage.success('项目已重新打开')
    load()
  } catch (e) {
    if (e !== 'cancel' && e?.message) ElMessage.error(e.message)
  }
}

async function restoreProject(p) {
  try {
    await post(`/projects/${p.id}/restore`)
    ElMessage.success('已从回收站恢复')
    load()
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function purgeProject(p) {
  try {
    await ElMessageBox.confirm(
      `彻底删除项目「${p.name}」？任务、工时、附件、问题、风险将全部永久删除，且无法恢复。`,
      '彻底删除', { type: 'error', confirmButtonText: '彻底删除', cancelButtonText: '取消' }
    )
    await del(`/projects/${p.id}/purge`)
    ElMessage.success('项目已彻底删除')
    load()
  } catch (e) {
    if (e !== 'cancel' && e?.message) ElMessage.error(e.message)
  }
}

function canManage(p) {
  return isManager() && (isAdmin() || p.owner_id === store.user?.id)
}

const fmtDate = d => (d ? d.slice(5) : '')
const money = v => '¥' + Number(v || 0).toLocaleString('zh-CN', { maximumFractionDigits: 0 })

watch(scope, load)
watch(() => route.query.scope, v => { if (v && ['active', 'completed', 'archived', 'trash'].includes(v)) scope.value = v })
onMounted(() => { load(); loadUsers() })
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <h2>项目总览</h2>
        <div class="desc">共 {{ projects.length }} 个项目 · 点击卡片查看任务、甘特图与统计</div>
      </div>
      <div style="display:flex;gap:8px" v-if="isManager()">
        <el-button plain @click="openTemplateDialog">
          <el-icon style="margin-right:4px"><Files /></el-icon>从模板创建
        </el-button>
        <el-button type="primary" @click="openCreate">
          <el-icon style="margin-right:4px"><Plus /></el-icon>新建项目
        </el-button>
      </div>
    </div>

    <div class="stat-grid cols-5" style="margin-bottom:16px">
      <div class="stat">
        <div class="label">项目总数</div>
        <div class="value">{{ summary.total }}<small>个</small></div>
        <div class="extra">进行中 {{ summary.active }} 个</div>
        <div class="icon" style="background:#eef2ff;color:#2f6bff"><el-icon><Folder /></el-icon></div>
      </div>
      <div class="stat">
        <div class="label">平均进度</div>
        <div class="value">{{ summary.avg }}<small>%</small></div>
        <div class="extra">
          按任务工期加权
          <template v-if="avgHealth !== null"> · 平均健康度 <b :style="{ color: avgHealth >= 80 ? '#34c07c' : (avgHealth >= 60 ? '#E6A23C' : '#f56c6c') }">{{ avgHealth }}</b></template>
        </div>
        <div class="icon" style="background:#e8f8f0;color:#34c07c"><el-icon><TrendCharts /></el-icon></div>
      </div>
      <div class="stat">
        <div class="label">逾期任务</div>
        <div class="value" :style="{ color: summary.overdue ? '#f56c6c' : '#1f2d3d' }">{{ summary.overdue }}<small>项</small></div>
        <div class="extra">需重点督促</div>
        <div class="icon" style="background:#fdeeee;color:#f56c6c"><el-icon><Warning /></el-icon></div>
      </div>
      <div class="stat">
        <div class="label">今日进度上报</div>
        <div class="value">{{ summary.reports }}<small>条</small></div>
        <div class="extra">今日新增进度记录</div>
        <div class="icon" style="background:#fff6e8;color:#E6A23C"><el-icon><EditPen /></el-icon></div>
      </div>
      <div class="stat">
        <div class="label">待解决问题</div>
        <div class="value" :style="{ color: summary.issues ? '#E6A23C' : '#1f2d3d' }">{{ summary.issues }}<small>个</small></div>
        <div class="extra">任务实施问题记录</div>
        <div class="icon" style="background:#f3ecff;color:#9B59B6"><el-icon><ChatDotRound /></el-icon></div>
      </div>
    </div>

    <div class="card" style="padding:14px 18px;display:flex;align-items:center;justify-content:space-between;gap:12px">
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
        <el-radio-group v-model="scope" size="small">
          <el-radio-button v-for="s in SCOPES.filter(x => !x.managerOnly || isManager())" :key="s.value" :value="s.value">
            {{ s.label }}
          </el-radio-button>
        </el-radio-group>
        <span style="font-size:12px;color:var(--pm-text-2)">
          {{ scope === 'trash' ? '回收站项目可恢复或彻底删除' : (scope === 'archived' ? '归档项目保持只读，可取消归档' : (scope === 'completed' ? '已完成项目只读，可归档或重新打开' : '进行中的项目')) }}
        </span>
      </div>
      <el-input v-model="keyword" placeholder="搜索项目名称 / 编号" clearable style="width:230px" size="small">
        <template #prefix><el-icon><Search /></el-icon></template>
      </el-input>
    </div>

    <el-skeleton :loading="loading && !projects.length" :rows="4" animated>
      <div class="stat-grid cols-3">
        <div v-for="p in filtered" :key="p.id" class="project-card"
             :class="{ 'is-completed': p.lifecycle === 'completed', 'is-archived': p.lifecycle === 'archived' || p.lifecycle === 'trash' }"
             @click="router.push(`/project/${p.id}`)">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px">
            <div style="min-width:0">
              <div class="code">{{ p.code || '—' }}</div>
              <h3 class="truncate" :title="p.name">{{ p.name }}</h3>
            </div>
            <div style="display:flex;gap:5px;align-items:center;flex-shrink:0">
              <el-tooltip v-if="p.insights && ['planning','active','paused'].includes(p.lifecycle)" placement="top"
                          :content="`健康度 ${p.insights.score}/100 · 速度 ${p.insights.velocity}%/天`">
                <el-tag size="small" :type="HEALTH[p.insights.grade]?.type" effect="dark">
                  {{ HEALTH[p.insights.grade]?.label }} {{ p.insights.score }}
                </el-tag>
              </el-tooltip>
              <el-tag v-if="p.visibility === 'private'" size="small" type="warning" effect="plain">私有</el-tag>
              <el-tag size="small" :type="LIFECYCLE[p.lifecycle]?.type">{{ LIFECYCLE[p.lifecycle]?.label }}</el-tag>
            </div>
          </div>

          <div class="meta" style="margin-top:8px">
            <span>📅 {{ p.start_date }} ~ {{ p.end_date }}</span>
            <template v-if="p.lifecycle === 'completed' || p.lifecycle === 'archived'">
              <span style="color:#34c07c">✅ 结项 {{ (p.completed_at || '').slice(0, 10) || '—' }}</span>
              <span>实际 {{ p.actual_end_date || '—' }}</span>
            </template>
            <template v-else-if="p.lifecycle === 'trash'">
              <span style="color:#f56c6c">🗑 删除于 {{ (p.deleted_at || '').slice(0, 10) }}</span>
            </template>
            <template v-else>
              <span v-if="p.days_left < 0" style="color:#f56c6c">已超期 {{ -p.days_left }} 天</span>
              <span v-else>剩余 {{ p.days_left }} 天</span>
            </template>
          </div>
          <div v-if="forecastText(p) && ['planning','active','paused'].includes(p.lifecycle)" class="meta" style="margin-top:4px">
            <span :style="{ color: p.insights.forecast_delay > 0 ? '#f56c6c' : '#6b778c' }">🧭 预计完工 {{ forecastText(p) }}</span>
          </div>
          <div v-if="p.completion_summary && ['completed','archived'].includes(p.lifecycle)" class="meta" style="margin-top:6px">
            <span class="truncate" :title="p.completion_summary" style="max-width:100%">📝 {{ p.completion_summary }}</span>
          </div>

          <div style="margin-top:14px">
            <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--pm-text-2);margin-bottom:5px">
              <span>整体进度</span>
              <span>
                <b style="color:var(--pm-primary);font-size:14px">{{ p.progress }}%</b>
                <span :class="p.delta_today > 0 ? 'delta-up' : 'delta-none'">
                  （今日 {{ p.delta_today > 0 ? '+' + p.delta_today : '±0' }}）
                </span>
              </span>
            </div>
            <el-progress :percentage="p.progress" :stroke-width="8" :show-text="false" />
          </div>

          <div class="meta" style="margin-top:13px;align-items:center">
            <span class="avatar-stack">
              <span class="avatar" :style="{ background: p.owner_color || '#409EFF' }" :title="'负责人：' + (p.owner_name || '未指派')">
                {{ (p.owner_name || '?').slice(0, 1) }}
              </span>
            </span>
            <template v-if="['completed','archived'].includes(p.lifecycle)">
              <span>任务 {{ p.done_tasks }}/{{ p.total_tasks }}</span>
              <span>成本 {{ money(p.insights?.cost?.cost) }}</span>
              <span v-if="p.completion_score">自评 {{ p.completion_score }}/5</span>
            </template>
            <template v-else>
              <span>任务 {{ p.done_tasks }}/{{ p.total_tasks }}</span>
              <span :style="{ color: p.overdue_tasks ? '#f56c6c' : '#6b778c' }">逾期 {{ p.overdue_tasks }}</span>
              <span :style="{ color: p.open_issues ? '#E6A23C' : '#6b778c' }">问题 {{ p.open_issues }}</span>
              <span>今日上报 {{ p.reports_today }}</span>
            </template>
          </div>

          <div v-if="canManage(p)" class="table-actions" style="margin-top:12px;justify-content:flex-end" @click.stop>
            <template v-if="p.lifecycle === 'trash'">
              <el-button size="small" text type="primary" @click="restoreProject(p)">恢复</el-button>
              <el-button v-if="isAdmin()" size="small" text type="danger" @click="purgeProject(p)">彻底删除</el-button>
            </template>
            <template v-else-if="p.lifecycle === 'archived'">
              <el-button size="small" text @click="unarchiveProject(p)">取消归档</el-button>
              <el-button size="small" text type="warning" @click="reopenProject(p)">重新打开</el-button>
              <el-button size="small" text type="danger" @click="remove(p)">删除</el-button>
            </template>
            <template v-else-if="p.lifecycle === 'completed'">
              <el-button size="small" text type="primary" @click="archiveProject(p)">归档</el-button>
              <el-button size="small" text type="warning" @click="reopenProject(p)">重新打开</el-button>
              <el-button size="small" text type="danger" @click="remove(p)">删除</el-button>
            </template>
            <template v-else>
              <el-button size="small" text @click="openEdit(p)">编辑</el-button>
              <el-button size="small" text type="success" @click="goComplete(p)">结项</el-button>
              <el-button size="small" text type="danger" @click="remove(p)">删除</el-button>
            </template>
          </div>
        </div>

        <div v-if="!filtered.length" class="empty" style="grid-column:1/-1;background:#fff;border-radius:10px;border:1px dashed var(--pm-border)">
          {{ scope === 'trash' ? '回收站为空' : (scope === 'archived' ? '暂无归档项目' : (scope === 'completed' ? '暂无已完成项目' : '暂无进行中的项目')) }}
        </div>
      </div>
    </el-skeleton>

    <!-- 从模板创建项目 -->
    <el-dialog v-model="templateDialog" title="从模板创建项目" width="620px" destroy-on-close>
      <div v-loading="templateLoading">
        <el-form label-width="90px">
          <el-form-item label="项目模板" required>
            <div style="display:flex;gap:8px;width:100%">
              <el-select v-model="templateForm.template_id" filterable placeholder="选择模板" style="flex:1" @change="onTemplateChange">
                <el-option v-for="t in templates" :key="t.id" :value="t.id"
                           :label="`${t.name}（${t.task_count} 任务 / ${t.milestone_count} 里程碑）`" />
              </el-select>
              <el-button v-if="selectedTemplate && (selectedTemplate.created_by === store.user?.id || isAdmin())"
                         text type="danger" @click="removeTemplate(selectedTemplate)">删除模板</el-button>
            </div>
            <div v-if="selectedTemplate" class="tpl-desc">
              {{ selectedTemplate.description || '暂无描述' }}
              <span>· {{ selectedTemplate.task_count }} 任务 / {{ selectedTemplate.milestone_count }} 里程碑 / {{ selectedTemplate.requirement_count }} 需求 / {{ selectedTemplate.folder_count }} 文档夹 · 创建人 {{ selectedTemplate.created_by_name }}</span>
            </div>
            <div v-if="!templates.length && !templateLoading" class="tpl-desc">
              暂无模板。可在项目详情「项目操作 → 另存为模板」把成熟项目保存为模板。
            </div>
          </el-form-item>
          <el-form-item label="项目名称" required>
            <el-input v-model="templateForm.name" maxlength="60" placeholder="新项目名称" />
          </el-form-item>
          <el-form-item label="项目编号">
            <el-input v-model="templateForm.code" maxlength="20" placeholder="如：PM-2026-05" />
          </el-form-item>
          <el-form-item label="项目负责人">
            <el-select v-model="templateForm.owner_id" style="width:100%" filterable>
              <el-option v-for="u in users" :key="u.id" :label="`${u.name}${u.title ? ' · ' + u.title : ''}`" :value="u.id" />
            </el-select>
          </el-form-item>
          <el-form-item label="起止日期" required>
            <el-date-picker v-model="templateForm.start_date" type="date" value-format="YYYY-MM-DD" style="width:46%" />
            <span style="width:8%;text-align:center;color:var(--pm-text-2)">至</span>
            <el-date-picker v-model="templateForm.end_date" type="date" value-format="YYYY-MM-DD" style="width:46%" />
          </el-form-item>
          <el-form-item label="可见性">
            <el-radio-group v-model="templateForm.visibility">
              <el-radio-button value="public">公司内公开</el-radio-button>
              <el-radio-button value="private">私有（仅成员）</el-radio-button>
            </el-radio-group>
          </el-form-item>
        </el-form>
        <el-alert type="info" :closable="false" show-icon
                  title="模板会复用 WBS 结构、任务依赖、里程碑、需求与文档文件夹；任务进度、工时与验收状态会重置。" />
      </div>
      <template #footer>
        <el-button @click="templateDialog = false">取消</el-button>
        <el-button type="primary" :loading="templateSaving" :disabled="!templates.length" @click="createFromTemplate">创建项目</el-button>
      </template>
    </el-dialog>

    <el-dialog :model-value="dialog" :title="editingId ? '编辑项目' : '新建项目'" width="600px"
               @update:model-value="v => dialog = v" destroy-on-close>
      <el-form :model="form" label-width="86px">
        <el-form-item label="项目名称" required>
          <el-input v-model="form.name" placeholder="如：电商平台 V2.0 重构" maxlength="60" />
        </el-form-item>
        <el-form-item label="项目编号">
          <el-input v-model="form.code" placeholder="如：PM-2026-01" maxlength="20" />
        </el-form-item>
        <el-form-item label="项目负责人">
          <el-select v-model="form.owner_id" style="width:100%">
            <el-option v-for="u in users" :key="u.id" :label="`${u.name}${u.title ? ' · ' + u.title : ''}`" :value="u.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="起止日期" required>
          <el-date-picker v-model="form.start_date" type="date" value-format="YYYY-MM-DD" style="width:46%" />
          <span style="width:8%;text-align:center;color:var(--pm-text-2)">至</span>
          <el-date-picker v-model="form.end_date" type="date" value-format="YYYY-MM-DD" style="width:46%" />
        </el-form-item>
        <el-form-item label="状态">
          <el-select v-model="form.status" style="width:100%">
            <el-option label="规划中" value="planning" />
            <el-option label="进行中" value="active" />
            <el-option label="已暂停" value="paused" />
          </el-select>
          <div style="font-size:12px;color:var(--pm-text-2);margin-top:4px">完成项目请使用「结项」流程，系统会校验任务、工时与问题</div>
        </el-form-item>
        <el-form-item label="可见性">
          <el-radio-group v-model="form.visibility">
            <el-radio-button value="public">公司内公开</el-radio-button>
            <el-radio-button value="private">私有（仅成员）</el-radio-button>
          </el-radio-group>
          <div style="font-size:12px;color:var(--pm-text-2);margin-top:4px">
            公开项目所有员工可查看（只读）；私有项目仅负责人与项目成员可见
          </div>
        </el-form-item>
        <el-form-item label="项目描述">
          <el-input v-model="form.description" type="textarea" :rows="3" placeholder="项目背景、目标与交付范围" maxlength="500" show-word-limit />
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
.tpl-desc { width: 100%; font-size: 11.5px; color: #9aa5b8; line-height: 1.7; margin-top: 4px; }
.tpl-desc span { color: #b8c1d1; }
</style>
