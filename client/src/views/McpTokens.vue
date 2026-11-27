<script setup>
import { ref, onMounted, computed } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { get, post, del } from '../api.js'

const loading = ref(true)
const saving = ref(false)
const tokens = ref([])
const scopes = ref([])
const form = ref({ name: '', scopes: ['read'], expires_in_days: 90 })
const createdToken = ref('')
const tokenDialog = ref(false)

const endpoint = computed(() => `${location.origin}/mcp`)
const clientConfig = computed(() => JSON.stringify({
  mcpServers: {
    vela: {
      type: 'http',
      url: endpoint.value,
      headers: { Authorization: 'Bearer <在这里粘贴你的 MCP Token>' }
    }
  }
}, null, 2))

const scopeLabel = key => scopes.value.find(s => s.key === key)?.label || key

async function load() {
  loading.value = true
  try {
    const [list, options] = await Promise.all([get('/mcp/tokens'), get('/mcp/scopes')])
    tokens.value = list
    scopes.value = options
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    loading.value = false
  }
}

async function create() {
  if (!form.value.scopes.length) return ElMessage.warning('请至少选择一个权限范围')
  saving.value = true
  try {
    const res = await post('/mcp/tokens', {
      name: form.value.name || 'MCP 客户端',
      scopes: form.value.scopes,
      expires_in_days: form.value.expires_in_days || null
    })
    createdToken.value = res.token
    tokenDialog.value = true
    form.value.name = ''
    await load()
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    saving.value = false
  }
}

async function rotate(row) {
  try {
    await ElMessageBox.confirm(`轮换「${row.name}」将立即使旧 Token 失效，确认继续？`, '轮换令牌', { type: 'warning' })
    const res = await post(`/mcp/tokens/${row.id}/rotate`)
    createdToken.value = res.token
    tokenDialog.value = true
    await load()
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') ElMessage.error(e.message)
  }
}

async function revoke(row) {
  try {
    await ElMessageBox.confirm(`确认吊销「${row.name}」？使用该令牌的 AI 客户端将立即无法访问。`, '吊销令牌', { type: 'warning' })
    await del(`/mcp/tokens/${row.id}`)
    ElMessage.success('令牌已吊销')
    await load()
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') ElMessage.error(e.message)
  }
}

async function copy(text, message = '已复制到剪贴板') {
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success(message)
  } catch {
    ElMessage.warning('复制失败，请手动选择文本复制')
  }
}

function formatTime(value) {
  return value ? String(value).replace('T', ' ').slice(0, 16) : '—'
}

onMounted(load)
</script>

<template>
  <div class="mcp-page" v-loading="loading">
    <el-alert type="info" :closable="false" show-icon
      title="MCP（Model Context Protocol）让 Claude Desktop、Cursor 等 AI 客户端直接查询 Vela 的项目、任务、工时与缺陷。"
      description="令牌权限始终不超过你本人在 Vela 中的权限；明文只在创建/轮换时显示一次。写操作需单独勾选，且会记录审计日志。" />

    <div class="grid">
      <el-card shadow="never">
        <template #header><div class="card-title">创建令牌</div></template>
        <el-form label-position="top" size="default">
          <el-form-item label="名称">
            <el-input v-model="form.name" maxlength="40" placeholder="例如：Claude 助手 / Cursor" />
          </el-form-item>
          <el-form-item label="权限范围">
            <el-checkbox-group v-model="form.scopes" class="scope-group">
              <el-checkbox v-for="s in scopes" :key="s.key" :value="s.key">
                <span>{{ s.label }}</span>
                <span class="scope-desc">{{ s.description }}</span>
              </el-checkbox>
            </el-checkbox-group>
          </el-form-item>
          <el-form-item label="有效期">
            <el-select v-model="form.expires_in_days" style="width:100%">
              <el-option :value="30" label="30 天" />
              <el-option :value="90" label="90 天（推荐）" />
              <el-option :value="365" label="365 天" />
              <el-option :value="null" label="永不过期" />
            </el-select>
          </el-form-item>
          <el-button type="primary" :loading="saving" @click="create">创建令牌</el-button>
        </el-form>
      </el-card>

      <el-card shadow="never">
        <template #header><div class="card-title">客户端配置</div></template>
        <p class="hint">将以下配置复制到 AI 客户端的 MCP 配置文件，并把 Token 换成上面创建的明文。</p>
        <pre class="code">{{ clientConfig }}</pre>
        <el-button size="small" @click="copy(clientConfig, '配置已复制')">复制配置</el-button>
        <p class="hint">服务地址：<code>{{ endpoint }}</code>（需登录 Vela 的企业账号所属站点）</p>
      </el-card>
    </div>

    <el-card shadow="never" class="list-card">
      <template #header><div class="card-title">我的令牌</div></template>
      <el-table :data="tokens" stripe style="width:100%">
        <el-table-column prop="name" label="名称" min-width="140" />
        <el-table-column label="前缀">
          <template #default="{ row }"><code>{{ row.token_prefix }}…</code></template>
        </el-table-column>
        <el-table-column label="权限" min-width="220">
          <template #default="{ row }">
            <el-tag v-for="s in row.scopes" :key="s" size="small" type="info" class="scope-tag">{{ scopeLabel(s) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="状态">
          <template #default="{ row }">
            <el-tag v-if="row.revoked_at" size="small" type="danger">已吊销</el-tag>
            <el-tag v-else-if="!row.active" size="small" type="warning">已过期</el-tag>
            <el-tag v-else size="small" type="success">有效</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="最近使用">
          <template #default="{ row }">{{ formatTime(row.last_used_at) }}</template>
        </el-table-column>
        <el-table-column label="创建时间">
          <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="180">
          <template #default="{ row }">
            <template v-if="!row.revoked_at">
              <el-button link type="primary" size="small" @click="rotate(row)">轮换</el-button>
              <el-button link type="danger" size="small" @click="revoke(row)">吊销</el-button>
            </template>
            <span v-else class="hint">—</span>
          </template>
        </el-table-column>
      </el-table>
    </el-card>

    <el-dialog v-model="tokenDialog" title="请立即保存 Token" width="560px">
      <el-alert type="warning" :closable="false" show-icon title="此明文只显示一次，关闭后无法再次查看。" />
      <p class="hint">如遗失请使用列表中的「轮换」生成新 Token。</p>
      <div class="token-box">
        <code>{{ createdToken }}</code>
        <el-button size="small" @click="copy(createdToken, 'Token 已复制')">复制</el-button>
      </div>
      <template #footer>
        <el-button type="primary" @click="tokenDialog = false">我已保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.mcp-page { display: flex; flex-direction: column; gap: 16px; }
.card-title { font-weight: 600; }
.grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px; }
.scope-group { display: flex; flex-direction: column; gap: 4px; }
.scope-group :deep(.el-checkbox) { height: auto; align-items: flex-start; margin-right: 0; }
.scope-desc { display: block; color: var(--pm-text-2, #909399); font-size: 12px; line-height: 1.4; margin-top: 2px; }
.hint { color: var(--pm-text-2, #909399); font-size: 12px; line-height: 1.6; }
.code, .token-box { background: #f5f7fa; border: 1px solid #e4e7ed; border-radius: 6px; padding: 12px; overflow: auto; font-size: 12px; white-space: pre-wrap; word-break: break-all; }
.token-box { display: flex; align-items: center; gap: 10px; }
.token-box code { flex: 1; word-break: break-all; }
.scope-tag { margin: 0 6px 4px 0; }
@media (max-width: 900px) { .grid { grid-template-columns: 1fr; } }
</style>
