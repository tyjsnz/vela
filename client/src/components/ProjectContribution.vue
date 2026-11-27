<script setup>
import { ref, computed, onMounted, watch } from 'vue'
import { get } from '../api.js'
import BaseChart from './BaseChart.vue'

const props = defineProps({ projectId: { type: Number, required: true } })
const loading = ref(false)
const range = ref('all')
const data = ref(null)

async function load() {
  loading.value = true
  try {
    data.value = await get(`/projects/${props.projectId}/contribution?range=${range.value}`)
  } finally {
    loading.value = false
  }
}

const rows = computed(() => data.value?.members || [])
const summary = computed(() => data.value?.summary || {})

const scatterOption = computed(() => ({
  grid: { left: 56, right: 26, top: 26, bottom: 46 },
  tooltip: {
    trigger: 'item',
    formatter: p => {
      const m = p.data
      return `<b>${m.name}</b><br/>已审工时：${m.hours}h<br/>完成工期权重：${m.weight} 天<br/>完成任务：${m.completed} 项<br/>当前负荷：${m.utilization}%`
    }
  },
  xAxis: {
    name: '已审工时 (h)', nameLocation: 'middle', nameGap: 28,
    type: 'value', splitLine: { lineStyle: { color: '#f0f3f9' } },
    axisLabel: { color: '#9aa5b8', fontSize: 10 }
  },
  yAxis: {
    name: '完成工期权重 (天)', nameLocation: 'middle', nameGap: 40,
    type: 'value', splitLine: { lineStyle: { color: '#f0f3f9' } },
    axisLabel: { color: '#9aa5b8', fontSize: 10 }
  },
  series: [{
    type: 'scatter',
    data: rows.value.map(m => ({
      name: m.name,
      value: [m.approved_hours, m.completed_weight],
      hours: m.approved_hours,
      weight: m.completed_weight,
      completed: m.completed_tasks,
      utilization: m.utilization,
      color: m.color
    })),
    symbolSize: d => Math.min(30, 12 + (d[0] || 0) / 12),
    itemStyle: {
      color: p => p.data.color || '#2f6bff',
      opacity: 0.85,
      borderColor: '#fff',
      borderWidth: 2
    },
    label: {
      show: true, position: 'top', formatter: p => p.data.name, color: '#5a6478', fontSize: 10
    },
    markLine: {
      silent: true,
      symbol: 'none',
      lineStyle: { color: '#b6c2d9', type: 'dashed' },
      label: { color: '#9aa5b8', fontSize: 10, formatter: '平均' },
      data: [
        { xAxis: avg('approved_hours') },
        { yAxis: avg('completed_weight') }
      ]
    }
  }]
}))

function avg(key) {
  if (!rows.value.length) return 0
  return Math.round(rows.value.reduce((s, r) => s + Number(r[key] || 0), 0) / rows.value.length * 10) / 10
}

const totalHours = computed(() => summary.value.approved_hours || 0)
const maxUtilization = computed(() => rows.value.length ? Math.max(...rows.value.map(r => r.utilization)) : 0)

function onTimeType(v) {
  if (v == null) return 'info'
  if (v >= 90) return 'success'
  if (v >= 70) return 'warning'
  return 'danger'
}
function utilColor(v) {
  if (v > 100) return '#f56c6c'
  if (v > 80) return '#E6A23C'
  return '#2f6bff'
}
onMounted(load)
watch(range, load)
</script>

<template>
  <div v-loading="loading" class="contribution">
    <div class="card">
      <div class="card-title">
        <span>团队贡献与负荷</span>
        <div style="display:flex;align-items:center;gap:10px">
          <el-radio-group v-model="range" size="small">
            <el-radio-button value="all">项目全周期</el-radio-button>
            <el-radio-button value="month">本月</el-radio-button>
          </el-radio-group>
          <span class="sub">{{ data?.period?.start }} ~ {{ data?.period?.end }}</span>
        </div>
      </div>
      <el-alert type="info" :closable="false" show-icon style="margin-bottom:14px">
        <template #title>
          本视图仅对管理员与项目负责人开放，用于资源调配、负荷平衡与辅导，不作为绩效奖惩依据。
        </template>
      </el-alert>

      <div class="stat-grid cols-5">
        <div class="stat">
          <div class="label">参与成员</div>
          <div class="value">{{ summary.members ?? 0 }}<small>人</small></div>
          <div class="extra">期间有任务或工时记录</div>
        </div>
        <div class="stat">
          <div class="label">已审工时</div>
          <div class="value">{{ totalHours }}<small>h</small></div>
          <div class="extra">仅统计审批通过的工时</div>
        </div>
        <div class="stat">
          <div class="label">完成任务</div>
          <div class="value">{{ summary.completed_tasks ?? 0 }}<small>项</small></div>
          <div class="extra">按任务负责人统计</div>
        </div>
        <div class="stat">
          <div class="label">按时完成率</div>
          <div class="value" :style="{ color: (summary.on_time_rate ?? 0) >= 90 ? '#34c07c' : (summary.on_time_rate ?? 0) >= 70 ? '#E6A23C' : '#f56c6c' }">
            {{ summary.on_time_rate == null ? '—' : summary.on_time_rate + '%' }}
          </div>
          <div class="extra">按任务验收时间与截止日对比</div>
        </div>
        <div class="stat">
          <div class="label">未关闭缺陷</div>
          <div class="value" :style="{ color: summary.open_issues ? '#f56c6c' : '#34c07c' }">{{ summary.open_issues ?? 0 }}<small>个</small></div>
          <div class="extra">负责任务下的待处理/处理中缺陷</div>
        </div>
      </div>

      <div class="chart-note">
        <span>投入-产出分布</span>
        <span class="sub">
          越往右投入工时越多，越往上完成任务工期权重越高。虚线为平均值；
          右下区域（投入高、交付少）建议优先了解是否任务受阻或难度较高。
        </span>
      </div>
      <BaseChart v-if="rows.length" :option="scatterOption" height="300px" />
      <div v-else class="empty">暂无成员贡献数据</div>
    </div>

    <div class="card">
      <div class="card-title">
        <span>成员明细</span>
        <span class="sub">按完成工期权重排序，不设排名奖章；工时高低不等于贡献高低</span>
      </div>
      <el-table :data="rows" size="small" :header-cell-style="{ background: '#fafbfe', color: '#6b778c', fontWeight: 500 }">
        <el-table-column label="成员" width="150" fixed="left">
          <template #default="{ row }">
            <div style="display:flex;align-items:center;gap:7px">
              <span class="avatar" :style="{ background: row.color || '#409EFF', width: '24px', height: '24px', fontSize: '11px' }">{{ row.name.slice(0, 1) }}</span>
              <div style="min-width:0">
                <div style="font-weight:500;color:#1f2d3d">{{ row.name }}</div>
                <div style="font-size:10.5px;color:#9aa5b8">{{ row.title || row.role }}</div>
              </div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="已审工时" width="105" sortable :sort-by="'approved_hours'">
          <template #default="{ row }">
            <div style="font-weight:600;color:#1f2d3d">{{ row.approved_hours }}<small style="color:#9aa5b8;font-weight:400">h</small></div>
            <div style="font-size:10.5px;color:#9aa5b8">{{ row.active_days }} 个参与日</div>
          </template>
        </el-table-column>
        <el-table-column label="完成任务 / 当前负责" width="130" sortable :sort-by="'completed_tasks'">
          <template #default="{ row }">
            <div><b>{{ row.completed_tasks }}</b> / {{ row.owned_tasks }} 项</div>
            <div style="font-size:10.5px;color:#9aa5b8">参与 {{ row.participating_tasks }} 项</div>
          </template>
        </el-table-column>
        <el-table-column label="完成工期权重" width="135" sortable :sort-by="'completed_weight'">
          <template #default="{ row }">
            <div><b>{{ row.completed_weight }}</b> 天</div>
            <div style="font-size:10.5px;color:#9aa5b8">占完成权重 {{ row.weight_share }}%</div>
          </template>
        </el-table-column>
        <el-table-column label="按时完成率" width="105" sortable :sort-by="'on_time_rate'">
          <template #default="{ row }">
            <el-tag v-if="row.on_time_rate != null" size="small" :type="onTimeType(row.on_time_rate)">{{ row.on_time_rate }}%</el-tag>
            <span v-else style="color:#c0c6d1">—</span>
            <div style="font-size:10.5px;color:#9aa5b8">平均延期 {{ row.avg_delay_days }} 天</div>
          </template>
        </el-table-column>
        <el-table-column label="关键任务" width="85" sortable :sort-by="'critical_completed'">
          <template #default="{ row }">{{ row.critical_completed }}<span style="font-size:10.5px;color:#9aa5b8"> 项完成</span></template>
        </el-table-column>
        <el-table-column label="质量" width="125">
          <template #default="{ row }">
            <div :style="{ color: row.open_issues ? '#f56c6c' : '#6b778c', fontSize: '12px' }">未关闭缺陷 {{ row.open_issues }}</div>
            <div :style="{ color: row.rejected_hours_count ? '#E6A23C' : '#9aa5b8', fontSize: '10.5px' }">
              驳回工时 {{ row.rejected_hours_count }} 条 / {{ row.rejected_hours }}h
            </div>
          </template>
        </el-table-column>
        <el-table-column label="当前负荷" width="150" sortable :sort-by="'utilization'">
          <template #default="{ row }">
            <div class="pm-progress">
              <div class="bar"><i :style="{ width: Math.min(100, row.utilization) + '%', background: utilColor(row.utilization) }"></i></div>
              <span class="num" :style="{ color: utilColor(row.utilization) }">{{ row.utilization }}%</span>
            </div>
            <div style="font-size:10.5px;color:#9aa5b8">剩余 {{ row.remaining_hours }}h / 10 日容量 {{ row.capacity_10d }}h</div>
          </template>
        </el-table-column>
      </el-table>
      <div class="metric-note">
        <el-icon><InfoFilled /></el-icon>
        {{ data?.note }}
      </div>
    </div>
  </div>
</template>

<style scoped>
.contribution { display: flex; flex-direction: column; gap: 14px; }
.chart-note { display: flex; align-items: baseline; gap: 10px; margin: 16px 0 4px; font-size: 13px; font-weight: 600; color: #1f2d3d; }
.chart-note .sub { font-weight: 400; font-size: 11.5px; color: #9aa5b8; }
.empty { text-align: center; color: #b8c1d1; font-size: 12.5px; padding: 36px; }
.metric-note { display: flex; align-items: flex-start; gap: 5px; font-size: 11.5px; color: #9aa5b8; line-height: 1.7; margin-top: 12px; }
.metric-note .el-icon { margin-top: 2px; flex-shrink: 0; }
</style>
