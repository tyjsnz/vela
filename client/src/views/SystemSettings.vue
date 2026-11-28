<script setup>
import { ref, onMounted, computed } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { get, put, post, del } from '../api.js'

const router = useRouter()
const loading = ref(true)
const saving = ref(false)
const testing = ref(false)
const usage = ref(null)
const settings = ref(null)
const form = ref({
  enabled: false,
  api_key: '',
  base_url: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  daily_limit: 10,
  anonymize: true,
  include_cost: false
})
const lastError = ref(null)
const jobSettings = ref(null)
const jobSaving = ref(false)
const jobRunning = ref(false)
const imSettings = ref(null)
const imForm = ref({ webhook: '' })
const imSaving = ref(false)
const imTesting = ref(false)
const trashSetting = ref(null)
const trashSaving = ref(false)
const initRunning = ref(false)
const testResult = ref(null)
const mcpConnections = ref([])
const mcpDialog = ref(false)
const mcpEditing = ref(null)
const mcpForm = ref({ name: '', url: '', token: '', enabled: true, call_budget: 3, tool_whitelist: [] })
const mcpDiscovered = ref([])
const mcpTesting = ref(false)
const mcpSaving = ref(false)
const mcpTestResult = ref(null)

const keyPlaceholder = computed(() =>
  settings.value?.has_key ? `已配置（${settings.value.key_mask}），留空不修改` : '请输入 DeepSeek API Key'
)

async function load() {
  loading.value = true
  try {
    const [s, u, j, t, im, mcp] = await Promise.all([
      get('/ai/settings'), get('/ai/usage'), get('/jobs/settings'), get('/system/settings'), get('/im/settings'), get('/mcp/connections')
    ])
    settings.value = s
    mcpConnections.value = mcp
    jobSettings.value = j
    trashSetting.value = t
    imSettings.value = im
    imForm.value.webhook = ''
    usage.value = u
    lastError.value = s.last_error
    form.value = {
      enabled: s.enabled,
      api_key: '',
      base_url: s.base_url,
      model: s.model,
      daily_limit: s.daily_limit,
      anonymize: s.anonymize,
      include_cost: s.include_cost
    }
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    loading.value = false
  }
}

async function save() {
  saving.value = true
  try {
    const payload = { ...form.value }
    if (!payload.api_key) delete payload.api_key
    const res = await put('/ai/settings', payload)
    settings.value = { ...settings.value, ...res }
    form.value.api_key = ''
    ElMessage.success('AI 配置已保存')
    await load()
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    saving.value = false
  }
}

async function testConnection() {
  testing.value = true
  testResult.value = null
  try {
    const payload = { base_url: form.value.base_url, model: form.value.model }
    if (form.value.api_key) payload.api_key = form.value.api_key
    const res = await post('/ai/settings/test', payload)
    testResult.value = res
    ElMessage.success(res.message || '连接成功')
  } catch (e) {
    testResult.value = { ok: false, message: e.message }
    ElMessage.error(e.message)
  } finally {
    testing.value = false
  }
}

async function saveJobs() {
  if (!jobSettings.value) return
  jobSaving.value = true
  try {
    const res = await put('/jobs/settings', { daily: jobSettings.value.daily, weekly: jobSettings.value.weekly })
    jobSettings.value = { ...jobSettings.value, ...res }
    ElMessage.success('自动提醒配置已保存')
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    jobSaving.value = false
  }
}

async function runJob(job) {
  jobRunning.value = true
  try {
    const res = await post('/jobs/run', { job })
    ElMessage.success(res.message || '执行完成')
    const j = await get('/jobs/settings')
    jobSettings.value = j
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    jobRunning.value = false
  }
}

async function saveIm() {
  if (!imSettings.value) return
  imSaving.value = true
  try {
    const payload = {
      enabled: imSettings.value.enabled,
      provider: imSettings.value.provider,
      events: imSettings.value.events,
      at_all: imSettings.value.at_all,
      base_url: imSettings.value.base_url
    }
    if (imForm.value.webhook) payload.webhook = imForm.value.webhook
    const res = await put('/im/settings', payload)
    imSettings.value = { ...imSettings.value, ...res }
    imForm.value.webhook = ''
    ElMessage.success('IM 机器人配置已保存')
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    imSaving.value = false
  }
}

async function testIm() {
  imTesting.value = true
  try {
    const payload = { provider: imSettings.value?.provider }
    if (imForm.value.webhook) payload.webhook = imForm.value.webhook
    const res = await post('/im/test', payload)
    if (res.ok) ElMessage.success(res.message || '测试消息已发送')
    else ElMessage.error(res.message || '发送失败')
    imSettings.value = await get('/im/settings')
    imForm.value.webhook = ''
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    imTesting.value = false
  }
}

async function clearImWebhook() {
  try {
    await ElMessageBox.confirm('清除后 IM 推送将停用，直到重新填写 Webhook。确认清除？', '清除 Webhook', { type: 'warning' })
    const res = await put('/im/settings', { clear_webhook: true })
    imSettings.value = { ...imSettings.value, ...res }
    imForm.value.webhook = ''
    ElMessage.success('Webhook 已清除')
  } catch (e) {
    if (e !== 'cancel') ElMessage.error(e.message || '操作失败')
  }
}

async function clearImLogs() {
  try {
    await ElMessageBox.confirm('清空全部 IM 推送记录？配置不受影响。', '清空推送记录', { type: 'warning' })
    await del('/im/logs')
    imSettings.value = await get('/im/settings')
    ElMessage.success('推送记录已清空')
  } catch (e) {
    if (e !== 'cancel') ElMessage.error(e.message || '操作失败')
  }
}

async function saveTrash() {
  if (!trashSetting.value) return
  trashSaving.value = true
  try {
    const res = await put('/system/settings', {
      retention_days: trashSetting.value.retention_days,
      auto_purge: trashSetting.value.auto_purge
    })
    trashSetting.value = { ...trashSetting.value, ...res }
    ElMessage.success('回收站设置已保存')
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    trashSaving.value = false
  }
}

async function initTrash() {
  try {
    await ElMessageBox.confirm(
      `将当前 ${trashSetting.value?.counts?.active ?? 0} 个项目移入回收站？可在回收站保留期内恢复。`,
      '清理测试数据', { type: 'warning', confirmButtonText: '移入回收站', cancelButtonText: '取消' }
    )
    initRunning.value = true
    const res = await post('/system/init', { mode: 'trash', confirm: 'TRASH' })
    ElMessage.success(res.message)
    await load()
  } catch (e) {
    if (e !== 'cancel') ElMessage.error(e.message || '操作失败')
  } finally {
    initRunning.value = false
  }
}

async function initPurge() {
  try {
    const { value } = await ElMessageBox.prompt(
      '将永久删除全部项目、任务、文档、模板、AI 分析与通知，并清空上传文件。账号与系统设置会保留。请输入 CLEAR 确认。',
      '彻底清空业务数据',
      { type: 'error', confirmButtonText: '彻底清空', cancelButtonText: '取消', inputPattern: /^CLEAR$/, inputErrorMessage: '请输入 CLEAR' }
    )
    if (value !== 'CLEAR') return
    initRunning.value = true
    const res = await post('/system/init', { mode: 'purge', confirm: 'CLEAR' })
    ElMessage.success(res.message)
    await load()
  } catch (e) {
    if (e !== 'cancel') ElMessage.error(e.message || '操作失败')
  } finally {
    initRunning.value = false
  }
}

async function clearKey() {
  try {
    await ElMessageBox.confirm('清除 API Key 后，AI 分析将不可用，直到重新配置。确认清除？', '清除 API Key', { type: 'warning' })
    await put('/ai/settings', { clear_key: true })
    ElMessage.success('API Key 已清除')
    await load()
  } catch (e) {
    if (e !== 'cancel') ElMessage.error(e.message || '操作失败')
  }
}

function openMcp(row) {
  mcpEditing.value = row || null
  mcpForm.value = row
    ? { name: row.name, url: row.url, token: '', enabled: row.enabled, call_budget: row.call_budget, tool_whitelist: [...row.tool_whitelist] }
    : { name: '', url: '', token: '', enabled: true, call_budget: 3, tool_whitelist: [] }
  mcpDiscovered.value = row ? row.tool_whitelist.map(name => ({ name, description: '（已保存的工具）' })) : []
  mcpTestResult.value = null
  mcpDialog.value = true
}

async function testMcp() {
  mcpTesting.value = true
  mcpTestResult.value = null
  try {
    const payload = { url: mcpForm.value.url, token: mcpForm.value.token }
    if (mcpEditing.value) payload.id = mcpEditing.value.id
    const res = await post('/mcp/connections/test', payload)
    mcpDiscovered.value = res.tools
    mcpTestResult.value = `连接成功，发现 ${res.tools.length} 个工具（${res.latency_ms}ms）`
    ElMessage.success(mcpTestResult.value)
  } catch (e) {
    mcpTestResult.value = e.message
    ElMessage.error(e.message)
  } finally {
    mcpTesting.value = false
  }
}

async function saveMcp() {
  mcpSaving.value = true
  try {
    const payload = {
      name: mcpForm.value.name,
      url: mcpForm.value.url,
      enabled: mcpForm.value.enabled,
      call_budget: mcpForm.value.call_budget,
      tool_whitelist: mcpForm.value.tool_whitelist
    }
    if (mcpForm.value.token) payload.token = mcpForm.value.token
    const res = mcpEditing.value
      ? await put(`/mcp/connections/${mcpEditing.value.id}`, payload)
      : await post('/mcp/connections', payload)
    ElMessage.success(res.message || '配置已保存')
    mcpDialog.value = false
    mcpConnections.value = await get('/mcp/connections')
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    mcpSaving.value = false
  }
}

async function removeMcp(row) {
  try {
    await ElMessageBox.confirm(`删除「${row.name}」后，AI 分析将不再调用该服务。确认删除？`, '删除外部 MCP 服务', { type: 'warning' })
    await del(`/mcp/connections/${row.id}`)
    ElMessage.success('连接已删除')
    mcpConnections.value = await get('/mcp/connections')
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') ElMessage.error(e.message)
  }
}

const maxDaily = computed(() => Math.max(1, ...(usage.value?.daily || []).map(d => d.calls)))
onMounted(load)
</script>

<template>
  <div v-loading="loading" class="settings-page">
    <div class="card">
      <div class="card-title">
        <span><el-icon style="margin-right:5px"><MagicStick /></el-icon>AI 分析配置（DeepSeek）</span>
        <span class="sub">API Key 仅保存在服务端并加密存储，不会返回给浏览器</span>
      </div>

      <el-alert type="info" :closable="false" show-icon style="margin-bottom:16px">
        <template #title>
          AI 分析仅对管理员与项目负责人开放；默认对成员姓名脱敏、默认不发送成本金额，可在下方调整。
        </template>
      </el-alert>

      <el-form label-width="120px" style="max-width:760px">
        <el-form-item label="启用 AI 分析">
          <el-switch v-model="form.enabled" active-text="开启" inactive-text="关闭" />
        </el-form-item>
        <el-form-item label="DeepSeek API Key">
          <div style="display:flex;gap:8px;width:100%">
            <el-input v-model="form.api_key" type="password" show-password :placeholder="keyPlaceholder" style="flex:1" />
            <el-button v-if="settings?.has_key" @click="clearKey">清除</el-button>
          </div>
          <div class="hint">Key 获取：platform.deepseek.com → API Keys。保存后仅显示掩码。</div>
        </el-form-item>
        <el-form-item label="API 地址">
          <el-input v-model="form.base_url" placeholder="https://api.deepseek.com" />
          <div class="hint">兼容 DeepSeek 官方或代理地址；生产环境要求 HTTPS。</div>
        </el-form-item>
        <el-form-item label="模型">
          <el-select v-model="form.model" style="width:220px">
            <el-option label="deepseek-chat（推荐，快速）" value="deepseek-chat" />
            <el-option label="deepseek-reasoner（更强推理，较慢）" value="deepseek-reasoner" />
          </el-select>
        </el-form-item>
        <el-form-item label="每日次数上限">
          <el-input-number v-model="form.daily_limit" :min="1" :max="100" :step="1" />
          <span class="hint" style="margin-left:10px">每个账号每天可发起的分析次数</span>
        </el-form-item>
        <el-form-item label="数据脱敏">
          <el-switch v-model="form.anonymize" />
          <div class="hint">开启后成员姓名替换为「成员A/B…」；建议保持开启。</div>
        </el-form-item>
        <el-form-item label="发送成本数据">
          <el-switch v-model="form.include_cost" />
          <div class="hint">默认关闭；开启后会把已审/待审成本金额发送给 DeepSeek。</div>
        </el-form-item>
        <el-form-item>
          <el-button type="primary" :loading="saving" @click="save">保存配置</el-button>
          <el-button :loading="testing" @click="testConnection">测试连接</el-button>
          <span v-if="testResult" :class="testResult.ok ? 'ok-text' : 'err-text'">
            {{ testResult.ok ? `连接正常（${testResult.latency_ms}ms）` : testResult.message }}
          </span>
        </el-form-item>
      </el-form>

      <el-alert v-if="lastError" type="error" :closable="false" show-icon style="margin-top:10px"
                :title="`最近一次失败：${lastError.created_at} ${lastError.error || ''}`" />
    </div>

    <div class="card" style="margin-top:16px">
      <div class="card-title">
        <span>AI 使用统计</span>
        <span class="sub">仅统计成功调用</span>
      </div>
      <div class="stat-grid cols-4" v-if="usage">
        <div class="stat">
          <div class="label">今日调用</div>
          <div class="value">{{ usage.today.calls }}<small>次</small></div>
          <div class="extra">{{ usage.today.tokens.toLocaleString() }} tokens</div>
        </div>
        <div class="stat">
          <div class="label">累计调用</div>
          <div class="value">{{ usage.totals.calls }}<small>次</small></div>
          <div class="extra">{{ usage.totals.tokens.toLocaleString() }} tokens</div>
        </div>
        <div class="stat">
          <div class="label">输入 tokens</div>
          <div class="value">{{ usage.totals.prompt_tokens.toLocaleString() }}</div>
          <div class="extra">prompt</div>
        </div>
        <div class="stat">
          <div class="label">输出 tokens</div>
          <div class="value">{{ usage.totals.completion_tokens.toLocaleString() }}</div>
          <div class="extra">completion</div>
        </div>
      </div>

      <div class="usage-cols" v-if="usage">
        <div>
          <div class="mini-title">近 14 天调用</div>
          <div class="bar-list">
            <div v-for="d in usage.daily" :key="d.date" class="bar-row">
              <span class="bar-date">{{ d.date.slice(5) }}</span>
              <span class="bar-track"><i :style="{ width: (d.calls / maxDaily * 100) + '%' }" /></span>
              <span class="bar-num">{{ d.calls }} 次 · {{ d.tokens }} tokens</span>
            </div>
            <div v-if="!usage.daily.length" class="empty-mini">暂无调用记录</div>
          </div>
        </div>
        <div>
          <div class="mini-title">按项目</div>
          <el-table :data="usage.by_project" size="small" v-if="usage.by_project.length">
            <el-table-column prop="name" label="项目" show-overflow-tooltip />
            <el-table-column prop="calls" label="次数" width="70" align="right" />
            <el-table-column prop="tokens" label="tokens" width="90" align="right" />
          </el-table>
          <div v-else class="empty-mini">暂无数据</div>
          <div class="mini-title" style="margin-top:14px">按成员</div>
          <el-table :data="usage.by_user" size="small" v-if="usage.by_user.length">
            <el-table-column prop="name" label="成员" />
            <el-table-column prop="calls" label="次数" width="70" align="right" />
            <el-table-column prop="tokens" label="tokens" width="90" align="right" />
          </el-table>
          <div v-else class="empty-mini">暂无数据</div>
        </div>
      </div>
    </div>
    <div class="card" style="margin-top:16px">
      <div class="card-title">
        <span><el-icon style="margin-right:5px"><Connection /></el-icon>外部 MCP 工具（AI 分析增强）</span>
        <span class="sub">仅管理员可配置 · Token 加密存储 · 白名单调用</span>
      </div>
      <el-alert type="info" :closable="false" show-icon style="margin-bottom:14px"
        title="配置后，DeepSeek 分析可在快照之外按需调用这些服务的工具；每个服务需勾选允许使用的工具与单次分析预算。未配置时 AI 分析不受影响。" />
      <div style="margin-bottom:10px">
        <el-button type="primary" size="small" @click="openMcp(null)">添加外部 MCP 服务</el-button>
        <span class="hint" style="margin-left:10px">仅支持 Streamable HTTP；生产环境要求 HTTPS。</span>
      </div>
      <el-table :data="mcpConnections" size="small" v-if="mcpConnections.length">
        <el-table-column prop="name" label="名称" min-width="120" show-overflow-tooltip />
        <el-table-column prop="url" label="地址" min-width="200" show-overflow-tooltip />
        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            <el-tag :type="row.enabled ? 'success' : 'info'" size="small">{{ row.enabled ? '已启用' : '已停用' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="Token" width="130">
          <template #default="{ row }">{{ row.has_token ? row.token_mask : '未配置' }}</template>
        </el-table-column>
        <el-table-column label="工具" width="90" align="right">
          <template #default="{ row }">{{ row.tool_whitelist.length }}</template>
        </el-table-column>
        <el-table-column label="预算" width="80" align="right" prop="call_budget" />
        <el-table-column label="最近测试" width="140">
          <template #default="{ row }">
            <span v-if="row.last_test_at" :style="{ color: row.last_test_status === 'success' ? '#34c07c' : '#f56c6c' }">
              {{ row.last_test_status === 'success' ? '成功' : '失败' }} · {{ row.last_test_at.slice(5, 16) }}
            </span>
            <span v-else class="hint">未测试</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="150">
          <template #default="{ row }">
            <el-button link type="primary" size="small" @click="openMcp(row)">编辑</el-button>
            <el-button link type="danger" size="small" @click="removeMcp(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
      <div v-else class="empty-mini">尚未配置外部 MCP 服务；AI 分析仍可正常使用。</div>
    </div>

    <!-- 系统初始化与回收站 -->
    <div class="card" style="margin-top:16px">
      <div class="card-title">
        <span>系统初始化与回收站</span>
        <span class="sub">清理测试数据、回收站保留期与自动清理</span>
      </div>
      <div v-if="trashSetting" class="trash-top">
        <div class="trash-counts">
          <span>进行中项目 <b>{{ trashSetting.counts.active }}</b></span>
          <span>回收站 <b :style="{ color: trashSetting.trash_count ? '#E6A23C' : '#34c07c' }">{{ trashSetting.trash_count }}</b></span>
          <span>已过期 <b :style="{ color: trashSetting.expired_count ? '#f56c6c' : '#6b778c' }">{{ trashSetting.expired_count }}</b></span>
        </div>
        <el-button @click="router.push('/recycle-bin')">打开回收站</el-button>
      </div>

      <div v-if="trashSetting" class="trash-settings">
        <span>回收站保留</span>
        <el-input-number v-model="trashSetting.retention_days" :min="1" :max="365" size="small" />
        <span>天</span>
        <span style="margin-left:14px">到期自动清理</span>
        <el-switch v-model="trashSetting.auto_purge" />
        <el-button type="primary" size="small" :loading="trashSaving" @click="saveTrash">保存</el-button>
        <span class="hint">每天凌晨自动清理超过保留期的项目</span>
      </div>

      <el-alert type="warning" :closable="false" show-icon style="margin-top:14px"
                title="「清理测试数据」会把所有项目移入回收站，可在保留期内恢复；「彻底清空」不可恢复，仅保留成员账号与系统设置。" />

      <div class="init-actions">
        <el-button type="warning" plain :loading="initRunning" @click="initTrash">清理测试数据（移入回收站）</el-button>
        <el-button type="danger" plain :loading="initRunning" @click="initPurge">彻底清空业务数据</el-button>
      </div>
      <div class="hint" style="margin-top:8px">
        彻底清空会删除：项目、任务、工时、文档与附件、模板、需求/里程碑/缺陷、AI 分析、通知、活动记录与上传文件；账号与系统设置保留。
      </div>
    </div>

    <div class="card" style="margin-top:16px">
      <div class="card-title">
        <span>自动提醒</span>
        <span class="sub">站内通知 · 每日未上报/逾期 · 每周一项目周报</span>
      </div>
      <div v-if="jobSettings" class="job-grid">
        <div class="job-item">
          <div>
            <div class="job-name">每日未上报 / 逾期提醒</div>
            <div class="hint">每天 09:30 汇总成员未填报任务，并向项目负责人发送逾期汇总</div>
          </div>
          <el-switch v-model="jobSettings.daily" />
        </div>
        <div class="job-item">
          <div>
            <div class="job-name">每周项目周报</div>
            <div class="hint">每周一 09:00 向项目负责人推送上周进度、完成、逾期与高风险摘要</div>
          </div>
          <el-switch v-model="jobSettings.weekly" />
        </div>
      </div>
      <div class="job-actions">
        <el-button type="primary" :loading="jobSaving" @click="saveJobs" :disabled="!jobSettings">保存配置</el-button>
        <el-button :loading="jobRunning" @click="runJob('daily')" :disabled="!jobSettings">立即运行每日提醒</el-button>
        <el-button :loading="jobRunning" @click="runJob('weekly')" :disabled="!jobSettings">立即生成周报</el-button>
        <span v-if="jobSettings && !jobSettings.enabled" class="hint" style="margin-left:6px">
          服务端未开启自动调度（需 JOBS_ENABLED=1）；手动执行仍可用
        </span>
      </div>
      <div v-if="jobSettings?.runs?.length" style="margin-top:14px">
        <div class="mini-title">最近执行记录</div>
        <el-table :data="jobSettings.runs" size="small">
          <el-table-column label="任务" width="150">
            <template #default="{ row }">{{ row.job === 'weekly_report' ? '每周周报' : row.job === 'daily_unreported' ? '每日未上报' : '每日逾期提醒' }}</template>
          </el-table-column>
          <el-table-column prop="run_date" label="日期" width="120" />
          <el-table-column prop="targets" label="生成通知数" width="110" align="right" />
          <el-table-column prop="last_at" label="最近执行" />
        </el-table>
      </div>
    </div>

    <div class="card" style="margin-top:16px">
      <div class="card-title">
        <span>IM 机器人通知</span>
        <span class="sub">企业微信 / 飞书 / 钉钉群机器人 · Webhook 加密存储</span>
      </div>
      <el-alert type="info" :closable="false" show-icon style="margin-bottom:16px">
        <template #title>
          把催办、审批、验收、逾期、未上报与周报推送到团队群。先在群中添加自定义机器人并复制 Webhook；填写「应用访问地址」后消息会附带直达任务的链接，例如 https://prj.flacn.net/e/default 。
        </template>
      </el-alert>
      <el-form label-width="120px" style="max-width:840px" v-if="imSettings">
        <el-form-item label="启用推送">
          <el-switch v-model="imSettings.enabled" active-text="开启" inactive-text="关闭" />
        </el-form-item>
        <el-form-item label="机器人类型">
          <el-select v-model="imSettings.provider" style="width:230px">
            <el-option v-for="p in imSettings.providers" :key="p.value" :label="p.label" :value="p.value" />
          </el-select>
        </el-form-item>
        <el-form-item label="Webhook 地址">
          <div style="display:flex;gap:8px;width:100%">
            <el-input v-model="imForm.webhook" type="password" show-password
                      :placeholder="imSettings.has_webhook ? `已配置（${imSettings.webhook_mask}），留空不修改` : '粘贴机器人 Webhook 地址'"
                      style="flex:1" />
            <el-button v-if="imSettings.has_webhook" @click="clearImWebhook">清除</el-button>
          </div>
          <div class="hint">仅保存在服务端并加密，接口只返回掩码。</div>
        </el-form-item>
        <el-form-item label="应用访问地址">
          <el-input v-model="imSettings.base_url" placeholder="https://prj.flacn.net/e/default" />
          <div class="hint">填写后消息附带「查看详情」直达链接；留空则不附加。</div>
        </el-form-item>
        <el-form-item label="推送事件">
          <el-checkbox-group v-model="imSettings.events" class="im-events">
            <el-checkbox v-for="e in imSettings.all_events" :key="e.key" :value="e.key" :label="e.label" />
          </el-checkbox-group>
          <div class="hint">按事件勾选；评论与 @ 提及默认关闭，避免群消息过吵。</div>
        </el-form-item>
        <el-form-item label="@全体成员">
          <el-switch v-model="imSettings.at_all" />
          <div class="hint">企业微信/钉钉按机器人能力 @all；飞书以文字提示代替。</div>
        </el-form-item>
        <el-form-item>
          <el-button type="primary" :loading="imSaving" @click="saveIm">保存配置</el-button>
          <el-button :loading="imTesting" @click="testIm">发送测试消息</el-button>
          <span class="hint" style="margin-left:10px">今日已推送 {{ imSettings.pushes_today }} 条</span>
        </el-form-item>
      </el-form>
      <el-alert v-if="imSettings?.last_error" type="error" :closable="false" show-icon style="margin-top:10px"
                :title="`最近一次失败：${imSettings.last_error.created_at} ${imSettings.last_error.error || ''}`" />
      <div v-if="imSettings?.logs?.length" style="margin-top:14px">
        <div class="mini-title">最近推送记录</div>
        <el-table :data="imSettings.logs" size="small">
          <el-table-column label="事件" width="140">
            <template #default="{ row }">{{ row.event === 'test' ? '测试消息' : (imSettings.all_events.find(e => e.key === row.event)?.label || row.event) }}</template>
          </el-table-column>
          <el-table-column prop="title" label="标题" show-overflow-tooltip />
          <el-table-column label="结果" width="80">
            <template #default="{ row }">
              <span :style="{ color: row.status === 'success' ? '#34c07c' : '#f56c6c' }">{{ row.status === 'success' ? '成功' : '失败' }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="error" label="错误" show-overflow-tooltip />
          <el-table-column prop="created_at" label="时间" width="155" />
        </el-table>
        <el-button size="small" text type="danger" style="margin-top:8px" @click="clearImLogs">清空记录</el-button>
      </div>
    </div>

    <el-dialog v-model="mcpDialog" :title="mcpEditing ? '编辑外部 MCP 服务' : '添加外部 MCP 服务'" width="720px">
      <el-form label-width="110px" v-if="mcpDialog">
        <el-form-item label="名称">
          <el-input v-model="mcpForm.name" maxlength="40" placeholder="例如：公司内部知识库" />
        </el-form-item>
        <el-form-item label="服务地址">
          <el-input v-model="mcpForm.url" placeholder="https://example.com/mcp" />
          <div class="hint">仅支持 Streamable HTTP；不支持 stdio / 本地文件服务。</div>
        </el-form-item>
        <el-form-item label="访问令牌">
          <el-input v-model="mcpForm.token" type="password" show-password
            :placeholder="mcpEditing?.has_token ? `已配置（${mcpEditing.token_mask}），留空不修改` : '可选，粘贴外部服务的 Bearer Token'" />
        </el-form-item>
        <el-form-item label="启用">
          <el-switch v-model="mcpForm.enabled" active-text="开启" inactive-text="关闭" />
        </el-form-item>
        <el-form-item label="调用预算">
          <el-input-number v-model="mcpForm.call_budget" :min="1" :max="10" :step="1" />
          <span class="hint" style="margin-left:10px">单次分析最多调用该服务的次数</span>
        </el-form-item>
        <el-form-item>
          <el-button :loading="mcpTesting" @click="testMcp">测试并列出工具</el-button>
          <span v-if="mcpTestResult" class="hint" style="margin-left:10px">{{ mcpTestResult }}</span>
        </el-form-item>
        <el-form-item label="工具白名单">
          <el-checkbox-group v-model="mcpForm.tool_whitelist" class="mcp-tools">
            <el-checkbox v-for="t in mcpDiscovered" :key="t.name" :value="t.name">
              {{ t.name }}<span class="hint">{{ t.description }}</span>
            </el-checkbox>
          </el-checkbox-group>
          <div class="hint">未勾选的工具不会暴露给 AI；测试服务后重新加载工具清单。</div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="mcpDialog = false">取消</el-button>
        <el-button type="primary" :loading="mcpSaving" @click="saveMcp">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.settings-page { max-width: 1180px; }
.hint { width: 100%; font-size: 11.5px; color: #9aa5b8; margin-top: 4px; line-height: 1.6; }
.ok-text { margin-left: 12px; color: #34c07c; font-size: 12.5px; }
.err-text { margin-left: 12px; color: #f56c6c; font-size: 12.5px; }
.usage-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 26px; margin-top: 18px; }
.mini-title { font-size: 12px; color: #6b778c; margin-bottom: 8px; font-weight: 600; }
.bar-list { display: flex; flex-direction: column; gap: 6px; }
.bar-row { display: flex; align-items: center; gap: 8px; font-size: 11.5px; color: #6b778c; }
.bar-date { width: 42px; flex-shrink: 0; }
.bar-track { flex: 1; height: 8px; background: #eef2f9; border-radius: 4px; overflow: hidden; }
.bar-track i { display: block; height: 100%; background: #2f6bff; border-radius: 4px; }
.bar-num { width: 120px; text-align: right; flex-shrink: 0; }
.empty-mini { font-size: 12px; color: #b8c1d1; padding: 8px 0; }
.job-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.job-item { display: flex; justify-content: space-between; gap: 14px; align-items: flex-start; border: 1px solid #eef0f5; border-radius: 10px; padding: 12px 14px; background: #fbfcff; }
.job-name { font-size: 13px; font-weight: 600; color: #1f2d3d; }
.job-actions { display: flex; align-items: center; gap: 8px; margin-top: 14px; flex-wrap: wrap; }
.im-events { display: grid; grid-template-columns: repeat(2, minmax(180px, 1fr)); gap: 4px 18px; width: 100%; }
.trash-top { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
.trash-counts { display: flex; gap: 22px; font-size: 13px; color: #6b778c; }
.trash-counts b { color: #1f2d3d; font-size: 15px; margin-left: 3px; }
.trash-settings { display: flex; align-items: center; gap: 8px; margin-top: 14px; flex-wrap: wrap; font-size: 13px; color: #4a5568; }
.init-actions { display: flex; gap: 10px; margin-top: 14px; flex-wrap: wrap; }
.mcp-tools { display: flex; flex-direction: column; gap: 2px; max-height: 220px; overflow: auto; width: 100%; }
.mcp-tools .el-checkbox { height: auto; align-items: flex-start; margin-right: 0; }
@media (max-width: 980px) { .usage-cols { grid-template-columns: 1fr; } }
</style>
