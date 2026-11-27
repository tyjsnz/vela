<script setup>
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { get, post } from '../api.js'

const router = useRouter()
const loading = ref(false)
const data = ref(null)

async function load() {
  loading.value = true
  try { data.value = await get('/system/trash') } finally { loading.value = false }
}

async function restore(row) {
  try {
    await ElMessageBox.confirm(`将项目「${row.name}」恢复到项目列表？`, '恢复项目', { type: 'info' })
    const res = await post(`/system/trash/restore/${row.id}`)
    ElMessage.success(res.message)
    await load()
  } catch (e) {
    if (e !== 'cancel') ElMessage.error(e.message || '操作失败')
  }
}

async function purge(row) {
  try {
    await ElMessageBox.confirm(
      `彻底删除项目「${row.name}」？任务、工时、文档、附件等将永久删除，无法恢复。`,
      '彻底删除', { type: 'error', confirmButtonText: '彻底删除', cancelButtonText: '取消' }
    )
    const res = await post(`/system/trash/purge/${row.id}`)
    ElMessage.success(res.message)
    await load()
  } catch (e) {
    if (e !== 'cancel') ElMessage.error(e.message || '操作失败')
  }
}

async function cleanup() {
  try {
    const res = await post('/system/trash/cleanup')
    ElMessage.success(res.message)
    await load()
  } catch (e) { ElMessage.error(e.message) }
}

async function emptyAll() {
  try {
    await ElMessageBox.confirm(
      `清空回收站中的全部 ${data.value?.trash_count || 0} 个项目？该操作不可恢复。`,
      '清空回收站', { type: 'error', confirmButtonText: '清空回收站', cancelButtonText: '取消' }
    )
    const res = await post('/system/trash/empty')
    ElMessage.success(res.message)
    await load()
  } catch (e) {
    if (e !== 'cancel') ElMessage.error(e.message || '操作失败')
  }
}

function daysClass(row) {
  if (row.expired) return 'danger'
  if (row.remaining_days <= 3) return 'warn'
  return ''
}
onMounted(load)
</script>

<template>
  <div v-loading="loading" class="recycle">
    <div class="page-intro">
      <div>
        <div class="intro-title">回收站</div>
        <div class="intro-sub">
          项目删除后进入回收站；默认保留 {{ data?.retention_days || 30 }} 天，
          {{ data?.auto_purge ? '到期自动清理' : '自动清理已关闭' }}
        </div>
      </div>
      <div style="display:flex;gap:8px">
        <el-button @click="router.push('/settings')">回收站设置</el-button>
        <el-button @click="load"><el-icon><Refresh /></el-icon>刷新</el-button>
      </div>
    </div>

    <template v-if="data">
      <div class="stat-grid cols-4">
        <div class="stat">
          <div class="label">回收站项目</div>
          <div class="value" :style="{ color: data.trash_count ? '#E6A23C' : '#34c07c' }">{{ data.trash_count }}<small>个</small></div>
          <div class="extra">进行中项目 {{ data.counts.active }} 个</div>
        </div>
        <div class="stat">
          <div class="label">已过期</div>
          <div class="value" :style="{ color: data.expired_count ? '#f56c6c' : '#34c07c' }">{{ data.expired_count }}<small>个</small></div>
          <div class="extra">超过保留期，待清理</div>
        </div>
        <div class="stat">
          <div class="label">保留天数</div>
          <div class="value">{{ data.retention_days }}<small>天</small></div>
          <div class="extra">可在系统设置中调整</div>
        </div>
        <div class="stat">
          <div class="label">自动清理</div>
          <div class="value" :style="{ fontSize: '22px', color: data.auto_purge ? '#34c07c' : '#9aa5b8' }">
            {{ data.auto_purge ? '已开启' : '已关闭' }}
          </div>
          <div class="extra">{{ data.oldest_deleted ? `最早删除于 ${data.oldest_deleted.slice(0, 10)}` : '暂无删除记录' }}</div>
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>已删除项目（{{ data.trash_count }}）</span>
          <div style="display:flex;gap:8px">
            <el-button size="small" :disabled="!data.trash_count" @click="cleanup">清理已过期</el-button>
            <el-button size="small" type="danger" plain :disabled="!data.trash_count" @click="emptyAll">清空回收站</el-button>
          </div>
        </div>
        <el-table :data="data.list" size="small" :header-cell-style="{ background: '#fafbfe', color: '#6b778c', fontWeight: 500 }">
          <el-table-column label="项目" min-width="220">
            <template #default="{ row }">
              <div style="font-weight:500;color:#1f2d3d">{{ row.name }}</div>
              <div style="font-size:11px;color:#9aa5b8">{{ row.code || '无编号' }} · {{ row.visibility === 'private' ? '私有' : '公开' }}</div>
            </template>
          </el-table-column>
          <el-table-column label="负责人" width="100">
            <template #default="{ row }">
              <span style="display:flex;align-items:center;gap:5px">
                <span class="avatar" :style="{ background: row.owner_color || '#409EFF', width: '20px', height: '20px', fontSize: '10px' }">{{ (row.owner_name || '?').slice(0, 1) }}</span>
                {{ row.owner_name || '—' }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="删除时间" width="150">
            <template #default="{ row }"><span style="font-size:12px;color:#6b778c">{{ (row.deleted_at || '').slice(0, 16) }}</span></template>
          </el-table-column>
          <el-table-column label="删除人" width="100">
            <template #default="{ row }">{{ row.deleted_by_name || '—' }}</template>
          </el-table-column>
          <el-table-column label="剩余保留" width="120">
            <template #default="{ row }">
              <span :class="daysClass(row)" style="font-weight:600">
                {{ row.expired ? '已过期' : `${row.remaining_days} 天` }}
              </span>
              <span style="font-size:11px;color:#9aa5b8;margin-left:4px">/ {{ data.retention_days }} 天</span>
            </template>
          </el-table-column>
          <el-table-column label="数据量" width="130">
            <template #default="{ row }"><span style="font-size:12px;color:#9aa5b8">{{ row.tasks }} 任务 · {{ row.documents }} 文档</span></template>
          </el-table-column>
          <el-table-column label="操作" width="170" fixed="right">
            <template #default="{ row }">
              <el-button size="small" type="primary" plain @click="restore(row)">恢复</el-button>
              <el-button size="small" text type="danger" @click="purge(row)">彻底删除</el-button>
            </template>
          </el-table-column>
        </el-table>
        <div v-if="!data.list.length" class="empty" style="padding:30px">回收站为空</div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.recycle { max-width: 1280px; }
.page-intro { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 14px; }
.intro-title { font-size: 20px; font-weight: 700; color: #1f2d3d; }
.intro-sub { font-size: 12.5px; color: #6b778c; margin-top: 6px; }
.danger { color: #f56c6c; }
.warn { color: #E6A23C; }
.empty { text-align: center; color: #b8c1d1; font-size: 12.5px; }
</style>
