<script setup>
import { ref, onMounted } from 'vue'
import { get } from '../api.js'

const ACTION_LABELS = {
  'login.success': '登录成功',
  'login.fail': '登录失败',
  'login.locked': '登录锁定',
  'password.change': '修改密码',
  'password.change_fail': '改密失败',
  'profile.update': '修改资料',
  'user.create': '新增成员',
  'user.update': '修改成员',
  'user.delete': '删除成员',
  'user.reset_password': '重置密码',
  'project.create': '新建项目',
  'project.update': '修改项目',
  'project.trash': '项目移入回收站',
  'project.member_add': '添加项目成员',
  'project.member_update': '调整项目成员',
  'project.member_remove': '移除项目成员',
  'task.delete': '删除任务',
  'task.reschedule': '调整排期',
  'baseline.lock': '锁定基线',
  'baseline.reset': '重置基线'
}
const TARGET_LABELS = { user: '成员', project: '项目', task: '任务', document: '文档' }

const list = ref([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const actions = ref([])
const loading = ref(false)
const filters = ref({ action: '', username: '', from: '', to: '' })

async function load() {
  loading.value = true
  try {
    const q = new URLSearchParams({ page: page.value, page_size: pageSize.value })
    Object.entries(filters.value).forEach(([k, v]) => { if (v) q.set(k, v) })
    const data = await get('/audit?' + q.toString())
    list.value = data.list
    total.value = data.total
    actions.value = data.actions
  } finally {
    loading.value = false
  }
}

function search() {
  page.value = 1
  load()
}

function reset() {
  filters.value = { action: '', username: '', from: '', to: '' }
  search()
}

function pretty(v) {
  if (!v) return ''
  try { return JSON.stringify(JSON.parse(v), null, 2) } catch { return v }
}

onMounted(load)
</script>

<template>
  <div class="card">
    <div class="card-title">
      <span>操作审计</span>
      <span class="sub">记录登录、权限、审批、删除、排期与基线等敏感操作</span>
    </div>

    <div class="audit-filters">
      <el-select v-model="filters.action" placeholder="全部操作" clearable style="width:170px" @change="search">
        <el-option v-for="a in actions" :key="a.action" :label="`${ACTION_LABELS[a.action] || a.action}（${a.c}）`" :value="a.action" />
      </el-select>
      <el-input v-model="filters.username" placeholder="操作人账号" clearable style="width:150px" @keyup.enter="search" />
      <el-date-picker v-model="filters.from" type="date" value-format="YYYY-MM-DD" placeholder="开始日期" style="width:140px" />
      <el-date-picker v-model="filters.to" type="date" value-format="YYYY-MM-DD" placeholder="结束日期" style="width:140px" />
      <el-button type="primary" @click="search">查询</el-button>
      <el-button @click="reset">重置</el-button>
      <span class="audit-total">共 {{ total }} 条</span>
    </div>

    <el-table :data="list" v-loading="loading" size="small" row-key="id">
      <el-table-column type="expand">
        <template #default="{ row }">
          <div class="audit-detail">
            <div><b>详情：</b>{{ row.detail || '—' }}</div>
            <div><b>IP：</b>{{ row.ip || '—' }}</div>
            <div v-if="row.before_json"><b>变更前：</b><pre>{{ pretty(row.before_json) }}</pre></div>
            <div v-if="row.after_json"><b>变更后：</b><pre>{{ pretty(row.after_json) }}</pre></div>
          </div>
        </template>
      </el-table-column>
      <el-table-column label="时间" prop="created_at" width="150" />
      <el-table-column label="操作" width="120">
        <template #default="{ row }">
          <el-tag size="small" :type="row.action.startsWith('login.fail') || row.action === 'login.locked' ? 'danger' : (row.action.includes('delete') || row.action.includes('remove') ? 'warning' : 'info')">
            {{ ACTION_LABELS[row.action] || row.action }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="操作人" width="140">
        <template #default="{ row }">
          <span style="display:flex;align-items:center;gap:6px">
            <span class="avatar" :style="{ background: row.user_color || '#909399', width: '20px', height: '20px', fontSize: '10px' }">
              {{ (row.user_name || row.username || '?').slice(0, 1) }}
            </span>
            {{ row.user_name || row.username || '—' }}
          </span>
        </template>
      </el-table-column>
      <el-table-column label="对象" width="100">
        <template #default="{ row }">{{ TARGET_LABELS[row.target_type] || row.target_type || '—' }}</template>
      </el-table-column>
      <el-table-column label="说明" prop="detail" min-width="240" show-overflow-tooltip />
      <el-table-column label="IP" prop="ip" width="130" show-overflow-tooltip />
    </el-table>

    <div class="audit-pager">
      <el-pagination
        v-model:current-page="page" v-model:page-size="pageSize"
        :total="total" :page-sizes="[20, 50, 100]" layout="total, sizes, prev, pager, next"
        @current-change="load" @size-change="search" />
    </div>
  </div>
</template>

<style scoped>
.audit-filters { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 14px; }
.audit-total { margin-left: auto; font-size: 12px; color: var(--pm-text-2); }
.audit-pager { display: flex; justify-content: flex-end; margin-top: 14px; }
.audit-detail { padding: 8px 16px 12px 48px; font-size: 12.5px; color: #4a5568; line-height: 1.8; }
.audit-detail pre { background: #f7f8fb; border: 1px solid #eef0f5; border-radius: 6px; padding: 8px 10px; margin: 4px 0 10px; max-height: 220px; overflow: auto; font-size: 11.5px; }
</style>
