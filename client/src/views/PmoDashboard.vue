<script setup>
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { get } from '../api.js'
import { store } from '../store.js'
import BaseChart from '../components/BaseChart.vue'

const router = useRouter()
const loading = ref(false)
const data = ref(null)
const filters = ref({ keyword: '', status: '', owner: '', riskOnly: false })

const HEALTH = {
  healthy: { label: '健康', color: '#34c07c', type: 'success' },
  watch: { label: '关注', color: '#E6A23C', type: 'warning' },
  risk: { label: '风险', color: '#f56c6c', type: 'danger' }
}
const STATUS = {
  planning: { label: '规划中', type: 'info' },
  active: { label: '进行中', type: 'primary' },
  paused: { label: '已暂停', type: 'warning' },
  completed: { label: '已完成', type: 'success' }
}

async function load() {
  loading.value = true
  try {
    data.value = await get('/pmo')
  } finally {
    loading.value = false
  }
}

const owners = computed(() => {
  const map = new Map()
  ;(data.value?.projects || []).forEach(p => { if (p.owner_id) map.set(p.owner_id, p.owner_name) })
  return [...map.entries()].map(([id, name]) => ({ id, name }))
})
const filtered = computed(() => (data.value?.projects || []).filter(p => {
  if (filters.value.status && p.status !== filters.value.status) return false
  if (filters.value.owner && p.owner_id !== Number(filters.value.owner)) return false
  if (filters.value.riskOnly && p.grade !== 'risk') return false
  if (filters.value.keyword.trim()) {
    const k = filters.value.keyword.trim().toLowerCase()
    if (!p.name.toLowerCase().includes(k) && !String(p.code || '').toLowerCase().includes(k)) return false
  }
  return true
}))

const healthOption = computed(() => {
  const h = data.value?.summary?.health || { healthy: 0, watch: 0, risk: 0 }
  return {
    tooltip: { trigger: 'item' },
    legend: { bottom: 0, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11, color: '#6b778c' } },
    series: [{
      type: 'pie', radius: ['48%', '70%'], center: ['50%', '44%'],
      label: { show: true, formatter: '{b}\n{c} 个', fontSize: 11, color: '#4a5568' },
      data: [
        { name: '健康', value: h.healthy, itemStyle: { color: '#34c07c' } },
        { name: '关注', value: h.watch, itemStyle: { color: '#E6A23C' } },
        { name: '风险', value: h.risk, itemStyle: { color: '#f56c6c' } }
      ]
    }]
  }
})

const progressOption = computed(() => {
  const rows = [...(data.value?.projects || [])].sort((a, b) => b.progress - a.progress)
  return {
    grid: { left: 100, right: 40, top: 10, bottom: 20 },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    xAxis: { type: 'value', max: 100, axisLabel: { formatter: '{value}%', fontSize: 10, color: '#9aa5b8' }, splitLine: { lineStyle: { color: '#f0f3f9' } } },
    yAxis: {
      type: 'category', inverse: true,
      data: rows.map(p => p.name.length > 10 ? p.name.slice(0, 10) + '…' : p.name),
      axisLabel: { fontSize: 10, color: '#6b778c' }, axisLine: { show: false }, axisTick: { show: false }
    },
    series: [{
      type: 'bar', data: rows.map(p => p.progress), barMaxWidth: 14,
      itemStyle: {
        borderRadius: [0, 4, 4, 0],
        color: p => {
          const r = rows[p.dataIndex]
          return HEALTH[r.grade]?.color || '#2f6bff'
        }
      },
      label: { show: true, position: 'right', formatter: '{c}%', fontSize: 10, color: '#6b778c' }
    }]
  }
})

const money = v => v == null ? '—' : '¥' + Number(v || 0).toLocaleString('zh-CN', { maximumFractionDigits: 0 })
function openProject(p) { router.push(`/project/${p.id}`) }
function workloadColor(u) { return u > 100 ? '#f56c6c' : u > 80 ? '#E6A23C' : '#2f6bff' }

onMounted(load)
</script>

<template>
  <div v-loading="loading" class="pmo">
    <div class="page-intro">
      <div>
        <div class="intro-title">公司级 PMO 看板</div>
        <div class="intro-sub">
          项目组合健康度、进度、风险、审批与资源负载（{{ data?.date || '' }}）
          <span v-if="data && data.summary.cost_scope < data.summary.total" style="color:#9aa5b8">
            · 成本仅统计你有权限的项目（{{ data.summary.cost_scope }}/{{ data.summary.total }}）
          </span>
        </div>
      </div>
      <el-button @click="load"><el-icon><Refresh /></el-icon>刷新</el-button>
    </div>

    <template v-if="data">
      <div class="stat-grid cols-5">
        <div class="stat">
          <div class="label">项目组合</div>
          <div class="value">{{ data.summary.total }}<small>个</small></div>
          <div class="extra">进行中 {{ data.summary.active }} · 规划 {{ data.summary.planning }} · 暂停 {{ data.summary.paused }}</div>
        </div>
        <div class="stat">
          <div class="label">平均进度</div>
          <div class="value">{{ data.summary.avg_progress }}<small>%</small></div>
          <div class="extra">已完成项目 {{ data.summary.completed }} 个</div>
        </div>
        <div class="stat">
          <div class="label">逾期任务</div>
          <div class="value" :style="{ color: data.summary.overdue ? '#f56c6c' : '#34c07c' }">{{ data.summary.overdue }}<small>项</small></div>
          <div class="extra">未解决缺陷 {{ data.summary.open_issues }} 个</div>
        </div>
        <div class="stat">
          <div class="label">高风险 / 待审工时</div>
          <div class="value" :style="{ color: data.summary.high_risks ? '#f56c6c' : '#34c07c' }">{{ data.summary.high_risks }}<small>个</small></div>
          <div class="extra">待审批 {{ data.summary.pending_timesheets }} 条</div>
        </div>
        <div class="stat">
          <div class="label">可见范围已审成本</div>
          <div class="value" style="font-size:22px">{{ money(data.summary.total_cost) }}</div>
          <div class="extra">待审成本 {{ money(data.summary.pending_cost) }}</div>
        </div>
      </div>

      <div class="pmo-charts">
        <div class="card">
          <div class="card-title"><span>健康度分布</span><span class="sub">按项目数</span></div>
          <BaseChart :option="healthOption" height="250px" />
        </div>
        <div class="card">
          <div class="card-title"><span>项目进度对比</span><span class="sub">按整体进度排序</span></div>
          <BaseChart :option="progressOption" :height="Math.max(220, (data.projects.length * 28 + 50)) + 'px'" />
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>项目组合明细（{{ filtered.length }}）</span>
          <div class="pmo-filters">
            <el-input v-model="filters.keyword" size="small" clearable placeholder="搜索项目名称/编号" style="width:170px">
              <template #prefix><el-icon><Search /></el-icon></template>
            </el-input>
            <el-select v-model="filters.status" size="small" clearable placeholder="全部状态" style="width:110px">
              <el-option v-for="(v, k) in STATUS" :key="k" :label="v.label" :value="k" />
            </el-select>
            <el-select v-model="filters.owner" size="small" clearable placeholder="全部负责人" style="width:125px">
              <el-option v-for="o in owners" :key="o.id" :label="o.name" :value="String(o.id)" />
            </el-select>
            <el-checkbox v-model="filters.riskOnly" size="small">仅风险项目</el-checkbox>
          </div>
        </div>
        <el-table :data="filtered" size="small" :header-cell-style="{ background: '#fafbfe', color: '#6b778c', fontWeight: 500 }"
                  @row-click="openProject" style="cursor:pointer">
          <el-table-column label="项目" min-width="190">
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
          <el-table-column label="状态" width="85">
            <template #default="{ row }"><el-tag size="small" :type="STATUS[row.status]?.type">{{ STATUS[row.status]?.label }}</el-tag></template>
          </el-table-column>
          <el-table-column label="健康度" width="105">
            <template #default="{ row }">
              <el-tooltip :content="`健康度 ${row.health}/100`" placement="top">
                <el-tag size="small" :type="HEALTH[row.grade]?.type" effect="dark">{{ HEALTH[row.grade]?.label }} {{ row.health }}</el-tag>
              </el-tooltip>
            </template>
          </el-table-column>
          <el-table-column label="进度" width="120">
            <template #default="{ row }">
              <div class="pm-progress">
                <div class="bar"><i :style="{ width: row.progress + '%', background: HEALTH[row.grade]?.color || '#2f6bff' }"></i></div>
                <span class="num">{{ row.progress }}%</span>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="SPI" width="65">
            <template #default="{ row }"><span :style="{ color: row.spi != null && row.spi < 0.9 ? '#f56c6c' : '#6b778c' }">{{ row.spi ?? '—' }}</span></template>
          </el-table-column>
          <el-table-column label="逾期" width="60">
            <template #default="{ row }"><span :style="{ color: row.overdue ? '#f56c6c' : '#c0c6d1' }">{{ row.overdue }}</span></template>
          </el-table-column>
          <el-table-column label="缺陷" width="60">
            <template #default="{ row }"><span :style="{ color: row.open_issues ? '#E6A23C' : '#c0c6d1' }">{{ row.open_issues }}</span></template>
          </el-table-column>
          <el-table-column label="高风险" width="70">
            <template #default="{ row }"><span :style="{ color: row.high_risks ? '#f56c6c' : '#c0c6d1' }">{{ row.high_risks }}</span></template>
          </el-table-column>
          <el-table-column label="待审" width="60">
            <template #default="{ row }"><span :style="{ color: row.pending_timesheets ? '#E6A23C' : '#c0c6d1' }">{{ row.pending_timesheets }}</span></template>
          </el-table-column>
          <el-table-column label="已审成本" width="105">
            <template #default="{ row }">
              <span v-if="row.cost_visible">{{ money(row.cost) }}</span>
              <span v-else style="color:#c0c6d1">无权限</span>
            </template>
          </el-table-column>
          <el-table-column label="预计完工" width="105">
            <template #default="{ row }">
              <span :style="{ color: row.forecast_delay > 0 ? '#f56c6c' : '#6b778c', fontSize: '12px' }">{{ row.forecast_finish || '—' }}</span>
            </template>
          </el-table-column>
        </el-table>
        <div v-if="!filtered.length" class="empty" style="padding:24px">暂无符合条件的项目</div>
      </div>

      <div class="card">
        <div class="card-title"><span>资源负载 TOP</span><span class="sub">按未来 10 个工作日剩余工时 / 容量</span></div>
        <div v-if="!data.workload.length" class="empty" style="padding:20px">暂无资源负载数据</div>
        <div v-else class="load-list">
          <div v-for="w in data.workload" :key="w.id" class="load-row">
            <span class="load-name">
              <span class="avatar" :style="{ background: w.color, width: '22px', height: '22px', fontSize: '10px' }">{{ w.name.slice(0, 1) }}</span>
              {{ w.name }}
            </span>
            <span class="load-track"><i :style="{ width: Math.min(100, w.utilization) + '%', background: workloadColor(w.utilization) }" /></span>
            <span class="load-num" :style="{ color: workloadColor(w.utilization) }">{{ w.utilization }}%</span>
            <span class="load-detail">{{ w.remaining_hours }}h / {{ w.capacity_10d }}h · {{ w.tasks }} 任务</span>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.pmo { max-width: 1420px; }
.page-intro { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 14px; }
.intro-title { font-size: 20px; font-weight: 700; color: #1f2d3d; }
.intro-sub { font-size: 12.5px; color: #6b778c; margin-top: 6px; }
.pmo-charts { display: grid; grid-template-columns: 1fr 1.4fr; gap: 14px; margin: 16px 0; }
.pmo-filters { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.empty { color: #b8c1d1; font-size: 12.5px; text-align: center; }
.load-list { display: flex; flex-direction: column; gap: 9px; }
.load-row { display: flex; align-items: center; gap: 10px; font-size: 12px; color: #4a5568; }
.load-name { display: flex; align-items: center; gap: 6px; width: 120px; flex-shrink: 0; }
.load-track { flex: 1; height: 8px; background: #eef2f9; border-radius: 4px; overflow: hidden; }
.load-track i { display: block; height: 100%; border-radius: 4px; }
.load-num { width: 45px; text-align: right; font-weight: 600; flex-shrink: 0; }
.load-detail { width: 170px; text-align: right; color: #9aa5b8; font-size: 11px; flex-shrink: 0; }
@media (max-width: 1100px) {
  .pmo-charts { grid-template-columns: 1fr; }
  .load-detail { display: none; }
}
</style>
