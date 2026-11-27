<script setup>
import { ref, onMounted, computed } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { get, post, put, del } from '../api.js'
import { isAdmin, store } from '../store.js'

const users = ref([])
const loading = ref(false)
const dialog = ref(false)
const saving = ref(false)
const form = ref({})
const editingId = ref(null)

const ROLE = {
  admin: { label: '管理员', type: 'danger' },
  manager: { label: '项目经理', type: 'warning' },
  member: { label: '成员', type: 'info' }
}
const COLORS = ['#409EFF', '#67C23A', '#E6A23C', '#F56C6C', '#909399', '#9B59B6', '#17a2b8', '#2f6bff']

async function load() {
  if (!isAdmin()) return
  loading.value = true
  try {
    users.value = await get('/users')
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    loading.value = false
  }
}

function openCreate() {
  editingId.value = null
  form.value = { username: '', password: '', name: '', role: 'member', title: '', color: '#409EFF', hourly_rate: 0, daily_capacity: 8 }
  dialog.value = true
}

function openEdit(u) {
  editingId.value = u.id
  form.value = { ...u, password: '' }
  dialog.value = true
}

async function save() {
  const f = form.value
  if (!f.name?.trim()) return ElMessage.warning('请输入姓名')
  if (!editingId.value && !f.username?.trim()) return ElMessage.warning('请输入账号')
  if (!editingId.value && !f.password) return ElMessage.warning('请设置初始密码')
  if (f.password) {
    if (f.password.length < 8) return ElMessage.warning('密码至少 8 位')
    if (!/[A-Za-z]/.test(f.password) || !/[0-9]/.test(f.password)) return ElMessage.warning('密码必须同时包含字母和数字')
  }
  saving.value = true
  try {
    if (editingId.value) await put(`/users/${editingId.value}`, f)
    else await post('/users', f)
    ElMessage.success('保存成功')
    dialog.value = false
    load()
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    saving.value = false
  }
}

async function remove(u) {
  try {
    await ElMessageBox.confirm(`确定删除成员「${u.name}」？其负责的任务将变为未指派。`, '删除确认', {
      type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消'
    })
    await del(`/users/${u.id}`)
    ElMessage.success('已删除')
    load()
  } catch (e) {
    if (e !== 'cancel' && e?.message) ElMessage.error(e.message)
  }
}

async function resetPwd(u) {
  try {
    const { value } = await ElMessageBox.prompt(`为「${u.name}」设置新密码（至少 8 位，字母+数字）`, '重置密码', {
      inputPattern: /^(?=.*[A-Za-z])(?=.*\d).{8,64}$/, inputErrorMessage: '至少 8 位，且同时包含字母和数字',
      confirmButtonText: '重置', cancelButtonText: '取消'
    })
    await put(`/users/${u.id}`, { password: value })
    ElMessage.success('密码已重置')
  } catch (e) {
    if (e !== 'cancel' && e?.message) ElMessage.error(e.message)
  }
}

const stat = computed(() => ({
  admin: users.value.filter(u => u.role === 'admin').length,
  manager: users.value.filter(u => u.role === 'manager').length,
  member: users.value.filter(u => u.role === 'member').length
}))

onMounted(load)
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <h2>成员管理</h2>
        <div class="desc">账号、角色与权限配置（管理员：全部权限；项目经理：管理项目与督促；成员：上报自己负责的任务）</div>
      </div>
      <el-button v-if="isAdmin()" type="primary" @click="openCreate">
        <el-icon style="margin-right:4px"><Plus /></el-icon>添加成员
      </el-button>
    </div>

    <div v-if="!isAdmin()" class="card empty">仅管理员可访问成员管理</div>

    <template v-else>
      <div class="stat-grid cols-3" style="margin-bottom:16px">
        <div class="stat">
          <div class="label">管理员</div>
          <div class="value" style="color:#f56c6c">{{ stat.admin }}<small>人</small></div>
          <div class="extra">系统全部权限</div>
        </div>
        <div class="stat">
          <div class="label">项目经理</div>
          <div class="value" style="color:#E6A23C">{{ stat.manager }}<small>人</small></div>
          <div class="extra">创建/管理项目、统计与督促</div>
        </div>
        <div class="stat">
          <div class="label">成员</div>
          <div class="value" style="color:#2f6bff">{{ stat.member }}<small>人</small></div>
          <div class="extra">执行任务并上报进度</div>
        </div>
      </div>

      <div class="card">
        <el-table :data="users" v-loading="loading" :header-cell-style="{ background: '#fafbfe', color: '#6b778c', fontWeight: 500 }">
          <el-table-column label="成员" min-width="170">
            <template #default="{ row }">
              <div style="display:flex;align-items:center;gap:9px">
                <span class="avatar lg" :style="{ background: row.color }">{{ row.name.slice(0, 1) }}</span>
                <div>
                  <div style="font-weight:600">{{ row.name }} <span v-if="row.id === store.user?.id" class="tag-soft">我</span></div>
                  <div style="font-size:12px;color:var(--pm-text-2)">{{ row.username }}</div>
                </div>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="职位" min-width="130">
            <template #default="{ row }">{{ row.title || '—' }}</template>
          </el-table-column>
          <el-table-column label="角色" width="110">
            <template #default="{ row }">
              <el-tag size="small" :type="ROLE[row.role]?.type">{{ ROLE[row.role]?.label }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="时薪" width="100">
            <template #default="{ row }">
              <span v-if="row.hourly_rate">{{ row.hourly_rate }} 元/h</span>
              <span v-else style="color:#c0c6d1">未设置</span>
            </template>
          </el-table-column>
          <el-table-column label="日容量" width="90">
            <template #default="{ row }">{{ row.daily_capacity }}h</template>
          </el-table-column>
          <el-table-column label="权限说明" min-width="290">
            <template #default="{ row }">
              <span style="font-size:12.5px;color:var(--pm-text-2)">
                {{ row.role === 'admin' ? '全部项目、统计、成员管理与系统设置' : (row.role === 'manager' ? '创建/编辑项目、拆分任务、统计与催办' : '查看参与项目、上报任务进度、记录问题') }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="230" fixed="right">
            <template #default="{ row }">
              <div class="table-actions">
                <el-button size="small" text @click="openEdit(row)">编辑</el-button>
                <el-button size="small" text type="warning" @click="resetPwd(row)">重置密码</el-button>
                <el-button v-if="row.id !== store.user?.id" size="small" text type="danger" @click="remove(row)">删除</el-button>
              </div>
            </template>
          </el-table-column>
        </el-table>
      </div>

      <el-dialog :model-value="dialog" :title="editingId ? '编辑成员' : '添加成员'" width="520px"
                 @update:model-value="v => dialog = v" destroy-on-close>
        <el-form :model="form" label-width="82px">
          <el-form-item label="姓名" required>
            <el-input v-model="form.name" placeholder="成员姓名" maxlength="20" />
          </el-form-item>
          <el-form-item v-if="!editingId" label="登录账号" required>
            <el-input v-model="form.username" placeholder="用于登录的账号" maxlength="30" />
          </el-form-item>
          <el-form-item :label="editingId ? '重置密码' : '初始密码'" :required="!editingId">
            <el-input v-model="form.password" type="password" show-password
                      :placeholder="editingId ? '留空则不修改密码' : '至少 8 位，字母+数字'" />
          </el-form-item>
          <el-form-item label="职位">
            <el-input v-model="form.title" placeholder="如：前端工程师" maxlength="30" />
          </el-form-item>
          <el-form-item label="角色" required>
            <el-select v-model="form.role" style="width:100%">
              <el-option label="管理员（全部权限）" value="admin" />
              <el-option label="项目经理（管理项目）" value="manager" />
              <el-option label="成员（执行与填报）" value="member" />
            </el-select>
          </el-form-item>
          <el-form-item label="时薪">
            <el-input-number v-model="form.hourly_rate" :min="0" :step="10" :precision="0" style="width:150px" />
            <span style="font-size:12px;color:var(--pm-text-2);margin-left:8px">元/小时，用于工时成本核算</span>
          </el-form-item>
          <el-form-item label="日容量">
            <el-input-number v-model="form.daily_capacity" :min="1" :max="24" :step="0.5" :precision="1" style="width:150px" />
            <span style="font-size:12px;color:var(--pm-text-2);margin-left:8px">小时/天，用于资源负载与过载预警</span>
          </el-form-item>
          <el-form-item label="头像颜色">
            <div style="display:flex;gap:9px">
              <span v-for="c in COLORS" :key="c" @click="form.color = c"
                    style="width:24px;height:24px;border-radius:50%;cursor:pointer;display:inline-block"
                    :style="{ background: c, outline: form.color === c ? '2px solid #1f2d3d' : 'none', outlineOffset: '2px' }"></span>
            </div>
          </el-form-item>
        </el-form>
        <template #footer>
          <el-button @click="dialog = false">取消</el-button>
          <el-button type="primary" :loading="saving" @click="save">保存</el-button>
        </template>
      </el-dialog>
    </template>
  </div>
</template>
