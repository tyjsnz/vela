<script setup>
import { ref, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { platformGet } from '../api.js'

const rows = ref([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const actions = ref([])
const loading = ref(false)
const filters = ref({ action: '', username: '', range: null })

const actionLabels = {
  'platform.login_success': '平台登录成功',
  'platform.login_fail': '平台登录失败',
  'platform.login_locked': '平台登录锁定',
  'platform.password_change': '修改平台密码',
  'platform.profile_update': '修改平台名称',
  'platform.tenant_create': '创建企业',
  'platform.tenant_update': '修改企业设置',
  'platform.admin_reset': '重置企业管理员密码'
}
const label = action => actionLabels[action] || action
function tagType(action) {
  if (action.includes('fail') || action.includes('locked')) return 'danger'
  if (action.includes('create') || action.includes('reset') || action.includes('password')) return 'warning'
  return 'primary'
}

async function load() {
  loading.value = true
  try {
    const q = new URLSearchParams({ page: String(page.value), pageSize: String(pageSize.value) })
    if (filters.value.action) q.set('action', filters.value.action)
    if (filters.value.username) q.set('username', filters.value.username)
    if (Array.isArray(filters.value.range) && filters.value.range.length === 2) {
      q.set('from', filters.value.range[0])
      q.set('to', filters.value.range[1])
    }
    const data = await platformGet(`/audit-logs?${q.toString()}`)
    rows.value = data.list || []
    total.value = data.total || 0
    actions.value = data.actions || []
  } catch (e) { ElMessage.error(e.message) } finally { loading.value = false }
}
function reset() {
  filters.value = { action: '', username: '', range: null }
  page.value = 1
  load()
}
onMounted(load)
</script>

<template>
  <div v-loading="loading">
    <div class="page-head">
      <div>
        <h2>审计日志</h2>
        <p>记录平台账号登录、密码变更与企业管理操作，用于安全追溯。</p>
      </div>
      <el-button @click="load">刷新</el-button>
    </div>

    <el-alert type="info" :closable="false" show-icon style="margin-bottom:14px">
      仅展示平台级操作记录，不包含企业的项目、任务、成员资料等任何企业内部业务数据。
    </el-alert>

    <div class="filter-bar">
      <el-select v-model="filters.action" placeholder="全部操作" clearable style="width:190px" @change="page = 1; load()">
        <el-option v-for="a in actions" :key="a" :label="label(a)" :value="a" />
      </el-select>
      <el-input v-model="filters.username" placeholder="平台账号" clearable style="width:170px"
                @keyup.enter="page = 1; load()" />
      <el-date-picker v-model="filters.range" type="daterange" value-format="YYYY-MM-DD"
                      start-placeholder="开始日期" end-placeholder="结束日期" style="width:260px"
                      @change="page = 1; load()" />
      <el-button type="primary" @click="page = 1; load()">查询</el-button>
      <el-button @click="reset">重置</el-button>
    </div>

    <el-table :data="rows" border stripe style="width:100%">
      <el-table-column prop="id" label="ID" width="80" />
      <el-table-column prop="created_at" label="时间" width="170" />
      <el-table-column label="操作" width="160">
        <template #default="{ row }">
          <el-tag :type="tagType(row.action)" size="small">{{ label(row.action) }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="username" label="平台账号" width="130" />
      <el-table-column prop="target_type" label="对象" width="100">
        <template #default="{ row }">{{ row.target_type || '-' }}</template>
      </el-table-column>
      <el-table-column prop="detail" label="详情" min-width="320" show-overflow-tooltip />
      <el-table-column prop="ip" label="IP" width="140" />
    </el-table>

    <div class="pager">
      <el-pagination background layout="total, sizes, prev, pager, next" :total="total"
                     v-model:current-page="page" v-model:page-size="pageSize"
                     :page-sizes="[20, 50, 100]" @current-change="load" @size-change="load" />
    </div>
  </div>
</template>

<style scoped>
.page-head { display: flex; align-items: flex-start; justify-content: space-between; margin-bottom: 16px; }
.page-head h2 { font-size: 18px; margin: 0 0 6px; }
.page-head p { font-size: 12.5px; color: #6b7a90; margin: 0; }
.filter-bar { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-bottom: 14px; }
.pager { display: flex; justify-content: flex-end; margin-top: 14px; }
</style>
