<script setup>
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { get, post } from '../api.js'

const props = defineProps({
  projectId: { type: Number, required: true },
  isAdmin: { type: Boolean, default: false }
})
const router = useRouter()
const loading = ref(true)
const analyzing = ref(false)
const data = ref(null)
const error = ref('')

const analysis = computed(() => data.value?.latest?.result || null)
const enabled = computed(() => !!data.value?.enabled)
const configured = computed(() => !!data.value?.configured)
const canAnalyze = computed(() => enabled.value && configured.value)
const usage = computed(() => data.value?.usage_today || { calls: 0, tokens: 0 })
const DIM_STATUS = {
  good: { label: '良好', color: '#34c07c', type: 'success' },
  warn: { label: '关注', color: '#E6A23C', type: 'warning' },
  risk: { label: '风险', color: '#f56c6c', type: 'danger' }
}
const PRIORITY = { P0: 'danger', P1: 'warning', P2: 'info' }
const HEALTH = {
  健康: { color: '#34c07c', type: 'success' },
  关注: { color: '#E6A23C', type: 'warning' },
  风险: { color: '#f56c6c', type: 'danger' }
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    data.value = await get(`/ai/projects/${props.projectId}`)
  } catch (e) {
    error.value = e.message
  } finally {
    loading.value = false
  }
}

async function analyze(force = false) {
  if (!canAnalyze.value) return
  analyzing.value = true
  error.value = ''
  try {
    const res = await post(`/ai/projects/${props.projectId}/analyze`, { force })
    if (res.analysis) {
      data.value = { ...data.value, latest: res.analysis, usage_today: res.meta?.usage_today || data.value?.usage_today }
    }
    ElMessage.success(res.cached ? '已读取 12 小时内的分析结果' : 'AI 分析完成')
  } catch (e) {
    error.value = e.message
    ElMessage.error(e.message)
    await load()
  } finally {
    analyzing.value = false
  }
}

function fmtTime(t) {
  if (!t) return ''
  return String(t).replace('T', ' ').slice(0, 16)
}

onMounted(load)
</script>

<template>
  <div v-loading="loading" class="ai-panel">
    <div class="ai-head card">
      <div class="ai-head-left">
        <div class="ai-title">
          <el-icon><MagicStick /></el-icon>
          AI 项目分析
          <el-tag size="small" effect="plain" type="info">{{ data?.model || 'deepseek-chat' }}</el-tag>
        </div>
        <div class="ai-sub">
          基于任务、排期、工时、风险、问题与资源负载，生成项目诊断与可执行建议。
          <span v-if="data">今日已用 {{ usage.calls }}<template v-if="data.daily_limit"> / {{ data.daily_limit }}</template> 次</span>
        </div>
        <div class="ai-scope">
          <el-tag size="small" :type="data?.anonymize ? 'success' : 'warning'" effect="plain">
            {{ data?.anonymize ? '姓名已脱敏' : '未脱敏' }}
          </el-tag>
          <el-tag size="small" :type="data?.include_cost ? 'warning' : 'info'" effect="plain">
            {{ data?.include_cost ? '包含成本金额' : '不发送成本' }}
          </el-tag>
          <span class="scope-note">结果缓存 12 小时 · AI 建议仅供参考</span>
        </div>
      </div>
      <div class="ai-head-actions">
        <el-button v-if="data?.latest" :loading="analyzing" @click="analyze(true)">重新分析</el-button>
        <el-button v-else type="primary" :loading="analyzing" :disabled="!canAnalyze" @click="analyze(false)">
          {{ analyzing ? '分析中…' : '开始分析' }}
        </el-button>
      </div>
    </div>

    <el-alert v-if="error" type="error" :closable="false" show-icon :title="error" style="margin-bottom:14px" />

    <div v-if="!enabled || !configured" class="card ai-empty">
      <el-icon :size="28" color="#9aa5b8"><Lock /></el-icon>
      <div class="empty-title">AI 分析尚未开启</div>
      <div class="empty-desc">
        {{ enabled ? '管理员尚未配置 DeepSeek API Key。' : '管理员尚未启用 AI 分析功能。' }}
        <template v-if="isAdmin">请前往「系统设置」完成配置。</template>
        <template v-else>请联系管理员在「系统设置」中开启。</template>
      </div>
      <el-button v-if="isAdmin" type="primary" plain @click="router.push('/settings')">前往系统设置</el-button>
    </div>

    <div v-else-if="analyzing && !analysis" class="card ai-empty">
      <el-icon :size="28" color="#2f6bff" class="is-loading"><Loading /></el-icon>
      <div class="empty-title">正在分析项目数据…</div>
      <div class="empty-desc">构建数据快照 → 调用 DeepSeek → 生成建议，通常需要 10–40 秒。</div>
    </div>

    <div v-else-if="!analysis" class="card ai-empty">
      <el-icon :size="28" color="#2f6bff"><MagicStick /></el-icon>
      <div class="empty-title">还没有分析结果</div>
      <div class="empty-desc">
        将分析进度/范围/成本/质量/资源/风险六个维度，并给出 3–5 条可执行建议。<br />
        不会修改任何项目数据，也不会评价个人绩效。
      </div>
      <el-button type="primary" :loading="analyzing" :disabled="!canAnalyze" @click="analyze(false)">开始 AI 分析</el-button>
    </div>

    <template v-else>
      <!-- 概览 -->
      <div class="card ai-summary">
        <div class="summary-main">
          <div class="summary-label">AI 整体判断</div>
          <div class="summary-text">{{ analysis.summary }}</div>
          <div class="summary-meta">
            生成于 {{ fmtTime(data.latest.created_at) }} · {{ data.latest.created_by_name || '—' }} · {{ data.latest.tokens || 0 }} tokens
            <span v-if="data.latest.model"> · {{ data.latest.model }}</span>
          </div>
        </div>
        <div class="summary-health">
          <div class="health-score" :style="{ color: HEALTH[analysis.health?.level]?.color || '#1f2d3d' }">
            {{ analysis.health?.score ?? '—' }}
          </div>
          <el-tag :type="HEALTH[analysis.health?.level]?.type || 'info'" effect="dark">{{ analysis.health?.level || '关注' }}</el-tag>
          <div class="health-reasons">
            <div v-for="r in analysis.health?.reasons || []" :key="r">· {{ r }}</div>
          </div>
        </div>
      </div>

      <!-- 六维 -->
      <div class="card">
        <div class="card-title"><span>六维诊断</span><span class="sub">基于当前项目快照</span></div>
        <div class="dim-grid">
          <div v-for="d in analysis.dimensions" :key="d.key + d.label" class="dim-card" :class="'dim-' + d.status">
            <div class="dim-head">
              <span class="dim-label">{{ d.label }}</span>
              <el-tag size="small" :type="DIM_STATUS[d.status]?.type">{{ DIM_STATUS[d.status]?.label }}</el-tag>
            </div>
            <div class="dim-finding">{{ d.finding }}</div>
            <div class="dim-advice">建议：{{ d.advice }}</div>
          </div>
          <div v-if="!analysis.dimensions?.length" class="empty-mini">暂无维度数据</div>
        </div>
      </div>

      <!-- 行动建议 -->
      <div class="card">
        <div class="card-title"><span>优先行动建议</span><span class="sub">建议人工确认后执行，系统不会自动修改数据</span></div>
        <div class="action-list">
          <div v-for="(a, i) in analysis.actions" :key="i" class="action-item">
            <div class="action-priority">
              <el-tag :type="PRIORITY[a.priority] || 'info'" effect="dark" size="small">{{ a.priority }}</el-tag>
            </div>
            <div class="action-body">
              <div class="action-title">{{ a.title }}</div>
              <div class="action-detail">{{ a.detail }}</div>
              <div class="action-meta">
                <span v-if="a.owner_role">负责角色：{{ a.owner_role }}</span>
                <span v-if="a.due_hint">建议时间：{{ a.due_hint }}</span>
                <span v-if="a.evidence" class="evidence">依据：{{ a.evidence }}</span>
              </div>
            </div>
          </div>
          <div v-if="!analysis.actions?.length" class="empty-mini">暂无行动建议</div>
        </div>
      </div>

      <!-- 下阶段 / 风险 -->
      <div class="two-cols">
        <div class="card">
          <div class="card-title"><span>下阶段建议</span></div>
          <ul class="plain-list">
            <li v-for="(s, i) in analysis.next_steps" :key="i">{{ s }}</li>
          </ul>
          <div v-if="!analysis.next_steps?.length" class="empty-mini">暂无</div>
        </div>
        <div class="card">
          <div class="card-title"><span>持续关注的风险</span></div>
          <ul class="plain-list">
            <li v-for="(r, i) in analysis.risks" :key="i">{{ r }}</li>
          </ul>
          <div v-if="!analysis.risks?.length" class="empty-mini">暂无</div>
        </div>
      </div>

      <div class="ai-footnote">
        <el-icon><InfoFilled /></el-icon>
        AI 生成内容可能存在偏差，请结合项目实际情况判断；系统不会自动修改任务、排期或人员安排。
      </div>
    </template>
  </div>
</template>

<style scoped>
.ai-panel { display: flex; flex-direction: column; gap: 14px; }
.ai-head { display: flex; justify-content: space-between; gap: 20px; align-items: flex-start; }
.ai-title { display: flex; align-items: center; gap: 7px; font-size: 16px; font-weight: 650; color: #1f2d3d; }
.ai-title .el-icon { color: #2f6bff; }
.ai-sub { font-size: 12.5px; color: #6b778c; margin-top: 7px; line-height: 1.7; }
.ai-scope { display: flex; align-items: center; gap: 7px; margin-top: 9px; flex-wrap: wrap; }
.scope-note { font-size: 11.5px; color: #9aa5b8; }
.ai-head-actions { flex-shrink: 0; }
.ai-empty { text-align: center; padding: 40px 20px; display: flex; flex-direction: column; align-items: center; gap: 10px; }
.empty-title { font-size: 15px; font-weight: 600; color: #2c3646; }
.empty-desc { font-size: 12.5px; color: #6b778c; line-height: 1.8; max-width: 560px; }
.empty-mini { font-size: 12px; color: #b8c1d1; padding: 8px 0; }
.ai-summary { display: flex; justify-content: space-between; gap: 24px; }
.summary-main { min-width: 0; }
.summary-label { font-size: 12px; color: #9aa5b8; }
.summary-text { font-size: 14.5px; line-height: 1.8; color: #1f2d3d; margin-top: 7px; }
.summary-meta { font-size: 11.5px; color: #9aa5b8; margin-top: 10px; }
.summary-health { width: 230px; flex-shrink: 0; text-align: center; border-left: 1px dashed #eef0f5; padding-left: 22px; }
.health-score { font-size: 40px; font-weight: 700; line-height: 1.1; }
.health-reasons { font-size: 11.5px; color: #6b778c; text-align: left; margin-top: 10px; line-height: 1.8; }
.dim-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.dim-card { border: 1px solid #eef0f5; border-radius: 10px; padding: 12px 14px; background: #fbfcff; }
.dim-head { display: flex; justify-content: space-between; align-items: center; }
.dim-label { font-size: 13.5px; font-weight: 600; color: #1f2d3d; }
.dim-finding { font-size: 12.5px; color: #4a5568; margin-top: 8px; line-height: 1.7; }
.dim-advice { font-size: 12px; color: #6b778c; margin-top: 6px; line-height: 1.7; }
.dim-risk { border-color: #f6d5d5; background: #fffafa; }
.dim-warn { border-color: #f5e3c0; background: #fffdf8; }
.action-list { display: flex; flex-direction: column; gap: 12px; }
.action-item { display: flex; gap: 12px; border: 1px solid #eef0f5; border-radius: 10px; padding: 12px 14px; background: #fff; }
.action-priority { flex-shrink: 0; padding-top: 1px; }
.action-body { min-width: 0; }
.action-title { font-size: 13.5px; font-weight: 600; color: #1f2d3d; }
.action-detail { font-size: 12.5px; color: #4a5568; line-height: 1.75; margin-top: 5px; }
.action-meta { font-size: 11.5px; color: #9aa5b8; margin-top: 7px; display: flex; gap: 14px; flex-wrap: wrap; }
.evidence { color: #7a8aa3; }
.two-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.plain-list { margin: 0; padding-left: 20px; font-size: 12.5px; color: #4a5568; line-height: 1.9; }
.ai-footnote { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: #9aa5b8; padding: 2px 2px 10px; }
@media (max-width: 980px) {
  .dim-grid, .two-cols { grid-template-columns: 1fr; }
  .ai-summary { flex-direction: column; }
  .summary-health { width: auto; border-left: 0; border-top: 1px dashed #eef0f5; padding: 14px 0 0; }
}
</style>
