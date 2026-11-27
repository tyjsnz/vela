<script setup>
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { get } from '../api.js'

const router = useRouter()
const loading = ref(false)
const data = ref(null)
const filters = ref({ keyword: '', status: '', priority: '', project_id: '', owner_id: '' })

const STATUS = {
  draft: { label: '待评审', type: 'info' },
  approved: { label: '已确认', type: 'primary' },
  in_progress: { label: '开发中', type: 'warning' },
  done: { label: '已完成', type: 'success' },
  rejected: { label: '已拒绝', type: 'danger' }
}
const PRIORITY = {
  high: { label: '高', type: 'danger' },
  medium: { label: '中', type: 'warning' },
  low: { label: '低', type: 'info' }
}
const STATUS_KEYS = ['draft', 'approved', 'in_progress', 'done', 'rejected']

async function load() {
  loading.value = true
  try { data.value = await get('/requirements/pool') } finally { loading.value = false }
}

const filtered = computed(() => (data.value?.list || []).filter(r => {
  if (filters.value.status && r.status !== filters.value.status) return false
  if (filters.value.priority && r.priority !== filters.value.priority) return false
  if (filters.value.project_id && r.project_id !== Number(filters.value.project_id)) return false
  if (filters.value.owner_id) {
    const oid = Number(filters.value.owner_id)
    if (r.owner_id !== oid) return false
  }
  if (filters.value.keyword.trim()) {
    const k = filters.value.keyword.trim().toLowerCase()
    if (!String(r.title).toLowerCase().includes(k) && !String(r.project_name).toLowerCase().includes(k)) return false
  }
  return true
}))

function heat(n) {
  if (!n) return {}
  const alpha = Math.min(0.55, 0.10 + n * 0.08)
  return { background: `rgba(47,107,255,${alpha})`, color: n >= 4 ? '#fff' : '#1f2d3d', fontWeight: 600 }
}
function pickCell(priority, status) {
  filters.value.priority = priority
  filters.value.status = status
  document.querySelector('.pool-table')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}
function openRequirement(r) {
  router.push({ path: `/project/${r.project_id}`, query: { tab: 'requirements' } })
}
onMounted(load)
</script>

<template>
  <div v-loading="loading" class="pool">
    <div class="page-intro">
      <div>
        <div class="intro-title">跨项目需求池</div>
        <div class="intro-sub">汇总所有可见项目的需求，按优先级与状态形成矩阵，快速识别积压与未指派需求</div>
      </div>
      <el-button @click="load"><el-icon><Refresh /></el-icon>刷新</el-button>
    </div>

    <template v-if="data">
      <div class="stat-grid cols-5">
        <div class="stat"><div class="label">需求总数</div><div class="value">{{ data.summary.total }}<small>个</small></div><div class="extra">平均进度 {{ data.summary.avg_progress }}%</div></div>
        <div class="stat"><div class="label">待评审</div><div class="value">{{ data.summary.by_status.draft }}<small>个</small></div><div class="extra">需要产品/业务确认</div></div>
        <div class="stat"><div class="label">开发中</div><div class="value" style="color:#E6A23C">{{ data.summary.by_status.in_progress }}<small>个</small></div><div class="extra">已拆分任务</div></div>
        <div class="stat"><div class="label">已完成</div><div class="value" style="color:#34c07c">{{ data.summary.by_status.done }}<small>个</small></div><div class="extra">关联任务全部完成</div></div>
        <div class="stat"><div class="label">未指派</div><div class="value" :style="{ color: data.summary.unassigned ? '#f56c6c' : '#34c07c' }">{{ data.summary.unassigned }}<small>个</small></div><div class="extra">建议尽快指定负责人</div></div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>优先级 × 状态矩阵</span>
          <span class="sub">点击单元格可筛选下方列表</span>
        </div>
        <table class="matrix">
          <thead>
            <tr>
              <th class="row-head">优先级</th>
              <th v-for="s in STATUS_KEYS" :key="s">{{ STATUS[s].label }}</th>
              <th>合计</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in ['high', 'medium', 'low']" :key="p">
              <td class="row-head">
                <el-tag size="small" :type="PRIORITY[p].type" effect="plain">{{ PRIORITY[p].label }}</el-tag>
              </td>
              <td v-for="s in STATUS_KEYS" :key="s" class="matrix-cell"
                  :style="heat(data.matrix[p][s])" @click="pickCell(p, s)">
                {{ data.matrix[p][s] || '—' }}
              </td>
              <td class="matrix-total">{{ data.summary.by_priority[p] }}</td>
            </tr>
            <tr class="matrix-total-row">
              <td class="row-head">合计</td>
              <td v-for="s in STATUS_KEYS" :key="s">{{ data.summary.by_status[s] }}</td>
              <td class="matrix-total">{{ data.summary.total }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="card pool-table">
        <div class="card-title">
          <span>需求列表（{{ filtered.length }}）</span>
          <div class="pool-filters">
            <el-input v-model="filters.keyword" size="small" clearable placeholder="搜索需求/项目" style="width:170px">
              <template #prefix><el-icon><Search /></el-icon></template>
            </el-input>
            <el-select v-model="filters.project_id" size="small" clearable filterable placeholder="全部项目" style="width:160px">
              <el-option v-for="p in data.projects" :key="p.id" :label="p.name" :value="String(p.id)" />
            </el-select>
            <el-select v-model="filters.status" size="small" clearable placeholder="全部状态" style="width:110px">
              <el-option v-for="(v, k) in STATUS" :key="k" :label="v.label" :value="k" />
            </el-select>
            <el-select v-model="filters.priority" size="small" clearable placeholder="全部优先级" style="width:115px">
              <el-option v-for="(v, k) in PRIORITY" :key="k" :label="v.label" :value="k" />
            </el-select>
            <el-select v-model="filters.owner_id" size="small" clearable filterable placeholder="全部负责人" style="width:125px">
              <el-option v-for="u in data.owners" :key="u.id" :label="u.name" :value="String(u.id)" />
            </el-select>
            <el-button size="small" text @click="filters = { keyword: '', status: '', priority: '', project_id: '', owner_id: '' }">重置</el-button>
          </div>
        </div>
        <el-table :data="filtered" size="small" @row-click="openRequirement" style="cursor:pointer"
                  :header-cell-style="{ background: '#fafbfe', color: '#6b778c', fontWeight: 500 }">
          <el-table-column label="需求" min-width="260">
            <template #default="{ row }">
              <div style="display:flex;align-items:center;gap:6px">
                <el-tag size="small" :type="PRIORITY[row.priority]?.type" effect="plain">{{ PRIORITY[row.priority]?.label }}</el-tag>
                <span style="font-weight:500;color:#1f2d3d">{{ row.title }}</span>
              </div>
              <div v-if="row.description" style="font-size:11.5px;color:#9aa5b8;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:520px">{{ row.description }}</div>
            </template>
          </el-table-column>
          <el-table-column label="项目" width="170" show-overflow-tooltip>
            <template #default="{ row }">
              <div>{{ row.project_name }}</div>
              <div style="font-size:11px;color:#9aa5b8">{{ row.project_code || '无编号' }}</div>
            </template>
          </el-table-column>
          <el-table-column label="状态" width="90">
            <template #default="{ row }"><el-tag size="small" :type="STATUS[row.status]?.type">{{ STATUS[row.status]?.label }}</el-tag></template>
          </el-table-column>
          <el-table-column label="负责人" width="100">
            <template #default="{ row }">
              <span v-if="row.owner_name" style="display:flex;align-items:center;gap:5px">
                <span class="avatar" :style="{ background: row.owner_color || '#409EFF', width: '20px', height: '20px', fontSize: '10px' }">{{ row.owner_name.slice(0, 1) }}</span>
                {{ row.owner_name }}
              </span>
              <span v-else style="color:#f56c6c">未指派</span>
            </template>
          </el-table-column>
          <el-table-column label="关联任务" width="150">
            <template #default="{ row }">
              <div class="pm-progress">
                <div class="bar"><i :style="{ width: row.progress + '%', background: row.status === 'done' ? '#34c07c' : '#2f6bff' }"></i></div>
                <span class="num">{{ row.progress }}%</span>
              </div>
              <div style="font-size:11px;color:#9aa5b8;margin-top:2px">{{ row.done_count }}/{{ row.task_count }} 项完成</div>
            </template>
          </el-table-column>
          <el-table-column label="来源" width="100" show-overflow-tooltip>
            <template #default="{ row }">{{ row.source || '—' }}</template>
          </el-table-column>
          <el-table-column label="创建" width="105">
            <template #default="{ row }"><span style="font-size:12px;color:#9aa5b8">{{ (row.created_at || '').slice(0, 10) }}</span></template>
          </el-table-column>
        </el-table>
        <div v-if="!filtered.length" class="empty" style="padding:26px">暂无符合条件的需求</div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.pool { max-width: 1320px; }
.page-intro { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 14px; }
.intro-title { font-size: 20px; font-weight: 700; color: #1f2d3d; }
.intro-sub { font-size: 12.5px; color: #6b778c; margin-top: 6px; }
.matrix { border-collapse: collapse; width: 100%; font-size: 12.5px; }
.matrix th, .matrix td { border: 1px solid #eef0f5; padding: 9px 10px; text-align: center; }
.matrix th { background: #fafbfe; color: #6b778c; font-weight: 500; }
.matrix .row-head { text-align: left; width: 100px; background: #fbfcff; }
.matrix-cell { cursor: pointer; transition: box-shadow .15s; }
.matrix-cell:hover { box-shadow: inset 0 0 0 2px #2f6bff; }
.matrix-total { font-weight: 600; color: #1f2d3d; }
.matrix-total-row td { background: #fbfcff; font-weight: 600; }
.pool-filters { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.empty { color: #b8c1d1; font-size: 12.5px; text-align: center; }
</style>
