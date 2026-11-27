<script setup>
import { ref, computed, onMounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { platformGet, platformPost, platformPut } from '../api.js'
import { entryUrlFor } from '../../entry.js'

const list = ref([])
const loading = ref(false)
const createOpen = ref(false)
const editOpen = ref(false)
const saving = ref(false)
const form = ref({ code: '', name: '', note: '', adminUsername: 'admin', adminPassword: '', adminName: '', forceChange: true, memberLimit: 20 })
const editForm = ref({ id: null, name: '', note: '', status: 'active', member_limit: 20 })
const resetOpen = ref(false)
const resetTarget = ref(null)
const resetPassword = ref('')
const keyword = ref('')
const statusFilter = ref('')
const capacityFilter = ref('')

const usage = row => Math.round(((row.users || 0) / (row.member_limit || 20)) * 100)
const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  return list.value.filter(t => {
    if (statusFilter.value && t.status !== statusFilter.value) return false
    const u = usage(t)
    if (capacityFilter.value === 'normal' && u >= 80) return false
    if (capacityFilter.value === 'warning' && (u < 80 || u >= 100)) return false
    if (capacityFilter.value === 'full' && u < 100) return false
    if (!kw) return true
    return [t.code, t.name, t.admin_username, t.admin_name].some(v => String(v || '').toLowerCase().includes(kw))
  })
})

function exportCsv() {
  const head = ['企业ID', '企业代码', '企业名称', '企业登录入口', '企业管理员', '管理员姓名', '成员数', '成员上限', '使用率', '状态', '项目数', '创建时间']
  const rows = filtered.value.map(t => [
    t.id, t.code, t.name, location.origin + entryUrlFor(t.code), t.admin_username, t.admin_name,
    t.users, t.member_limit, `${usage(t)}%`, t.status === 'active' ? '启用' : '停用',
    t.active_projects, t.created_at
  ])
  const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`
  const csv = '\ufeff' + [head, ...rows].map(r => r.map(esc).join(',')).join('\r\n')
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `企业列表_${new Date().toISOString().slice(0, 10)}.csv`
  a.click()
  URL.revokeObjectURL(url)
  ElMessage.success(`已导出 ${rows.length} 家企业`)
}

const stats = computed(() => ({
  total: list.value.length,
  active: list.value.filter(t => t.status === 'active').length,
  users: list.value.reduce((n, t) => n + (t.users || 0), 0),
  projects: list.value.reduce((n, t) => n + (t.projects || 0), 0)
}))

async function load() {
  loading.value = true
  try { list.value = await platformGet('/tenants') } catch (e) { ElMessage.error(e.message) }
  finally { loading.value = false }
}
function openCreate() {
  form.value = { code: '', name: '', note: '', adminUsername: 'admin', adminPassword: '', adminName: '', forceChange: true, memberLimit: 20 }
  createOpen.value = true
}
async function submitCreate() {
  if (saving.value) return
  saving.value = true
  try {
    await platformPost('/tenants', form.value)
    ElMessage.success('企业已创建，登录入口已生成')
    createOpen.value = false
    await load()
  } catch (e) { ElMessage.error(e.message) } finally { saving.value = false }
}
function openEdit(row) {
  editForm.value = { id: row.id, name: row.name, note: row.note || '', status: row.status, member_limit: row.member_limit ?? 20 }
  editOpen.value = true
}
async function submitEdit() {
  if (saving.value) return
  saving.value = true
  try {
    await platformPut(`/tenants/${editForm.value.id}`, editForm.value)
    ElMessage.success('企业设置已保存')
    editOpen.value = false
    await load()
  } catch (e) { ElMessage.error(e.message) } finally { saving.value = false }
}
async function toggleStatus(row) {
  const next = row.status === 'active' ? 'disabled' : 'active'
  if (row.id === 1 && next === 'disabled') return ElMessage.warning('默认企业不能停用')
  try {
    await platformPut(`/tenants/${row.id}`, { status: next })
    ElMessage.success(next === 'active' ? '企业已启用' : '企业已停用，该企业成员将无法登录')
    await load()
  } catch (e) { ElMessage.error(e.message); await load() }
}
function openReset(row) {
  resetTarget.value = row
  resetPassword.value = ''
  resetOpen.value = true
}
async function submitReset() {
  if (!resetTarget.value) return
  try {
    await platformPost(`/tenants/${resetTarget.value.id}/reset-admin`, { password: resetPassword.value })
    ElMessage.success('管理员密码已重置，下次登录需修改')
    resetOpen.value = false
  } catch (e) { ElMessage.error(e.message) }
}
async function copyEntry(row) {
  const url = location.origin + entryUrlFor(row.code)
  try {
    await navigator.clipboard.writeText(url)
    ElMessage.success('登录入口已复制，可发送给该企业')
  } catch {
    ElMessageBox.alert(url, '企业登录入口', { confirmButtonText: '关闭' })
  }
}
async function confirmDisable(row) {
  if (row.status !== 'active') return toggleStatus(row)
  try {
    await ElMessageBox.confirm(`停用「${row.name}」后，该企业所有成员将无法登录。确定继续？`, '停用企业', { type: 'warning' })
    toggleStatus(row)
  } catch { /* 取消 */ }
}

onMounted(load)
</script>

<template>
  <div v-loading="loading">
    <div class="page-head">
      <div>
        <h2>企业管理</h2>
        <p>创建企业、分配管理员账号、设置成员上限与启停企业。平台之外不提供企业创建能力。</p>
      </div>
      <el-button type="primary" @click="openCreate"><el-icon><Plus /></el-icon>新建企业</el-button>
    </div>

    <div class="stat-row">
      <div class="stat"><span>企业总数</span><strong>{{ stats.total }}</strong></div>
      <div class="stat"><span>正在使用</span><strong>{{ stats.active }}</strong></div>
      <div class="stat"><span>成员总数</span><strong>{{ stats.users }}</strong></div>
      <div class="stat"><span>项目总数</span><strong>{{ stats.projects }}</strong></div>
    </div>

    <el-alert type="info" :closable="false" show-icon style="margin-bottom:14px">
      平台创建企业时设置企业管理员账号与成员上限；企业管理员登录专属入口后，在「成员管理」中为其企业添加其他成员。企业自身无法创建企业或调整成员上限，扩容请联系平台。
    </el-alert>

    <div class="filter-bar">
      <el-input v-model="keyword" placeholder="搜索企业代码 / 名称 / 管理员账号" clearable style="width:280px" />
      <el-select v-model="statusFilter" placeholder="全部状态" clearable style="width:130px">
        <el-option label="启用" value="active" />
        <el-option label="停用" value="disabled" />
      </el-select>
      <el-select v-model="capacityFilter" placeholder="全部容量" clearable style="width:160px">
        <el-option label="正常（&lt;80%）" value="normal" />
        <el-option label="紧张（80–99%）" value="warning" />
        <el-option label="已满（100%）" value="full" />
      </el-select>
      <el-button @click="exportCsv"><el-icon><Download /></el-icon>导出 CSV</el-button>
    </div>

    <el-table :data="filtered" border stripe style="width:100%">
      <el-table-column prop="id" label="ID" width="70" />
      <el-table-column prop="code" label="企业代码" min-width="120" />
      <el-table-column label="企业登录入口" min-width="220">
        <template #default="{ row }">
          <div class="entry-cell">
            <span :title="entryUrlFor(row.code)">{{ entryUrlFor(row.code) }}</span>
            <el-button link type="primary" @click="copyEntry(row)">复制</el-button>
          </div>
        </template>
      </el-table-column>
      <el-table-column prop="name" label="企业名称" min-width="160" />
      <el-table-column label="企业管理员" min-width="150">
        <template #default="{ row }">
          <div class="admin-cell">
            <strong>{{ row.admin_username || '未设置' }}</strong>
            <span v-if="row.admin_name">{{ row.admin_name }}</span>
          </div>
        </template>
      </el-table-column>
      <el-table-column label="成员上限" width="125" align="right">
        <template #default="{ row }">
          <div class="capacity-cell">
            <span>{{ row.users }} / {{ row.member_limit }}</span>
            <el-tag v-if="usage(row) >= 100" type="danger" size="small">已满</el-tag>
            <el-tag v-else-if="usage(row) >= 80" type="warning" size="small">紧张</el-tag>
          </div>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="90">
        <template #default="{ row }">
          <el-tag :type="row.status === 'active' ? 'success' : 'danger'">
            {{ row.status === 'active' ? '启用' : '停用' }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="active_projects" label="项目" width="80" align="right" />
      <el-table-column prop="created_at" label="创建时间" min-width="150" />
      <el-table-column label="操作" width="260" fixed="right">
        <template #default="{ row }">
          <el-button link type="primary" @click="openEdit(row)">设置</el-button>
          <el-button link type="primary" @click="openReset(row)">重置管理员密码</el-button>
          <el-button link :type="row.status === 'active' ? 'danger' : 'success'" @click="confirmDisable(row)">
            {{ row.status === 'active' ? '停用' : '启用' }}
          </el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog v-model="createOpen" title="新建企业" width="540px" destroy-on-close>
      <el-form label-width="110px">
        <el-form-item label="企业代码" required>
          <el-input v-model="form.code" placeholder="如：acme（用于专属登录入口）" maxlength="32" />
          <div class="form-tip">2–32 位小写字母、数字、下划线或连字符，创建后不可修改</div>
        </el-form-item>
        <el-form-item label="企业名称" required>
          <el-input v-model="form.name" placeholder="如：某某科技有限公司" maxlength="40" />
        </el-form-item>
        <el-form-item label="成员上限" required>
          <el-input-number v-model="form.memberLimit" :min="1" :max="500" />
          <div class="form-tip">企业管理员最多可创建的成员数（含管理员），后续仅平台可调整</div>
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="form.note" type="textarea" :rows="2" maxlength="200" />
        </el-form-item>
        <el-divider content-position="left">企业管理员</el-divider>
        <el-form-item label="管理员账号" required>
          <el-input v-model="form.adminUsername" placeholder="如：admin" maxlength="30" />
        </el-form-item>
        <el-form-item label="管理员姓名">
          <el-input v-model="form.adminName" placeholder="如：张三" maxlength="20" />
        </el-form-item>
        <el-form-item label="初始密码" required>
          <el-input v-model="form.adminPassword" type="password" show-password placeholder="至少 8 位，字母+数字" />
        </el-form-item>
        <el-form-item label="首次改密">
          <el-switch v-model="form.forceChange" />
          <span class="form-tip" style="margin-left:10px">建议开启，企业管理员首次登录后必须修改初始密码</span>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="createOpen = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitCreate">创建企业</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="editOpen" title="企业设置" width="480px" destroy-on-close>
      <el-form label-width="110px">
        <el-form-item label="企业名称"><el-input v-model="editForm.name" maxlength="40" /></el-form-item>
        <el-form-item label="成员上限">
          <el-input-number v-model="editForm.member_limit" :min="1" :max="500" />
          <div class="form-tip">调整后企业管理员可继续添加成员，直至达到新上限</div>
        </el-form-item>
        <el-form-item label="状态">
          <el-select v-model="editForm.status" :disabled="editForm.id === 1" style="width:100%">
            <el-option label="启用" value="active" />
            <el-option label="停用" value="disabled" />
          </el-select>
        </el-form-item>
        <el-form-item label="备注"><el-input v-model="editForm.note" type="textarea" :rows="2" maxlength="200" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editOpen = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitEdit">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="resetOpen" title="重置企业管理员密码" width="440px" destroy-on-close>
      <div class="form-tip" style="margin-bottom:12px">
        企业：{{ resetTarget?.name }}。重置后该管理员所有会话立即失效，下次登录必须修改密码。
      </div>
      <el-input v-model="resetPassword" type="password" show-password placeholder="新密码：至少 8 位，字母+数字" />
      <template #footer>
        <el-button @click="resetOpen = false">取消</el-button>
        <el-button type="primary" @click="submitReset">确认重置</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.page-head { display: flex; align-items: flex-start; justify-content: space-between; margin-bottom: 16px; }
.page-head h2 { font-size: 18px; margin: 0 0 6px; }
.page-head p { font-size: 12.5px; color: #6b7a90; margin: 0; }
.form-tip { font-size: 11.5px; color: #8a97aa; line-height: 1.6; }
.stat-row { display: flex; gap: 12px; margin-bottom: 14px; }
.stat { flex: 1; background: #fff; border: 1px solid #e8edf5; border-radius: 10px; padding: 14px 16px; display: flex; flex-direction: column; gap: 6px; }
.stat span { font-size: 12px; color: #8090a5; }
.stat strong { font-size: 22px; color: #243b53; }
.entry-cell { display: flex; align-items: center; gap: 6px; }
.entry-cell span { font-size: 12px; color: #6b7a90; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.admin-cell { display: flex; flex-direction: column; line-height: 1.5; }
.admin-cell strong { font-size: 13px; color: #243b53; }
.admin-cell span { font-size: 11px; color: #8a97aa; }
.filter-bar { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-bottom: 14px; }
.capacity-cell { display: flex; align-items: center; justify-content: flex-end; gap: 6px; }
</style>
