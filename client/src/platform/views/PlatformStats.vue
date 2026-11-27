<script setup>
import { ref, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { ElMessage } from 'element-plus'
import * as echarts from 'echarts'
import { platformGet } from '../api.js'

const data = ref(null)
const loading = ref(false)
const chartEl = ref(null)
let chart = null

async function load() {
  loading.value = true
  try {
    data.value = await platformGet('/stats')
    await nextTick()
    renderChart()
  } catch (e) { ElMessage.error(e.message) } finally { loading.value = false }
}

function renderChart() {
  if (!chartEl.value || !data.value) return
  if (!chart) chart = echarts.init(chartEl.value)
  chart.setOption({
    tooltip: { trigger: 'axis' },
    legend: { data: ['新增企业', '平台操作'], top: 0 },
    grid: { left: 40, right: 45, bottom: 28, top: 38 },
    xAxis: { type: 'category', data: data.value.months, axisLabel: { fontSize: 11 } },
    yAxis: [
      { type: 'value', name: '企业', minInterval: 1 },
      { type: 'value', name: '操作', minInterval: 1 }
    ],
    series: [
      { name: '新增企业', type: 'bar', barMaxWidth: 22, data: data.value.newTenants, itemStyle: { color: '#2f6bff', borderRadius: [4, 4, 0, 0] } },
      { name: '平台操作', type: 'line', yAxisIndex: 1, smooth: true, symbolSize: 6, data: data.value.platformOps, itemStyle: { color: '#f5a623' } }
    ]
  }, true)
}

function onResize() { chart?.resize() }
onMounted(() => { load(); window.addEventListener('resize', onResize) })
onBeforeUnmount(() => { window.removeEventListener('resize', onResize); chart?.dispose(); chart = null })

const ratioColor = r => (r >= 100 ? '#f56c6c' : r >= 80 ? '#e6a23c' : '#2f6bff')
</script>

<template>
  <div v-loading="loading">
    <div class="page-head">
      <div>
        <h2>统计趋势</h2>
        <p>平台级汇总统计：企业授权情况与容量使用趋势。</p>
      </div>
      <el-button @click="load">刷新</el-button>
    </div>

    <el-alert type="info" :closable="false" show-icon style="margin-bottom:14px">
      仅展示平台元数据与聚合数量，不读取企业的项目、任务、文档等任何业务内容。
    </el-alert>

    <template v-if="data">
      <div class="stat-row">
        <div class="stat"><span>企业总数</span><strong>{{ data.totals.tenants }}</strong></div>
        <div class="stat"><span>启用企业</span><strong>{{ data.totals.active }}</strong></div>
        <div class="stat"><span>成员总数</span><strong>{{ data.totals.users }}</strong></div>
        <div class="stat"><span>近 30 天平台操作</span><strong>{{ data.totals.ops30 }}</strong></div>
      </div>

      <div class="panel">
        <h3>近 12 个月趋势</h3>
        <div ref="chartEl" class="chart"></div>
      </div>

      <div class="panel">
        <h3>成员容量分布</h3>
        <div class="capacity-row">
          <div class="capacity"><span>正常（&lt;80%）</span><strong>{{ data.capacity.normal }}</strong></div>
          <div class="capacity warning"><span>紧张（≥80%）</span><strong>{{ data.capacity.warning }}</strong></div>
          <div class="capacity full"><span>已满（100%）</span><strong>{{ data.capacity.full }}</strong></div>
        </div>
        <el-table v-if="data.alerts.length" :data="data.alerts" border stripe style="width:100%;margin-top:12px">
          <el-table-column prop="code" label="企业代码" width="130" />
          <el-table-column prop="name" label="企业名称" min-width="160" />
          <el-table-column label="成员 / 上限" width="120" align="right">
            <template #default="{ row }">{{ row.users }} / {{ row.member_limit }}</template>
          </el-table-column>
          <el-table-column label="使用率" min-width="180">
            <template #default="{ row }">
              <div class="usage-cell">
                <el-progress :percentage="Math.min(row.ratio, 100)" :color="ratioColor(row.ratio)" :stroke-width="8" style="flex:1" />
                <span>{{ row.ratio }}%</span>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="状态" width="90">
            <template #default="{ row }">
              <el-tag :type="row.status === 'active' ? 'success' : 'danger'" size="small">
                {{ row.status === 'active' ? '启用' : '停用' }}
              </el-tag>
            </template>
          </el-table-column>
        </el-table>
        <div v-else class="empty">当前没有容量紧张的企业</div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.page-head { display: flex; align-items: flex-start; justify-content: space-between; margin-bottom: 16px; }
.page-head h2 { font-size: 18px; margin: 0 0 6px; }
.page-head p { font-size: 12.5px; color: #6b7a90; margin: 0; }
.stat-row { display: flex; gap: 12px; margin-bottom: 14px; }
.stat { flex: 1; background: #fff; border: 1px solid #e8edf5; border-radius: 10px; padding: 14px 16px; display: flex; flex-direction: column; gap: 6px; }
.stat span { font-size: 12px; color: #8090a5; }
.stat strong { font-size: 22px; color: #243b53; }
.panel { background: #fff; border: 1px solid #e8edf5; border-radius: 10px; padding: 16px; margin-bottom: 14px; }
.panel h3 { font-size: 14px; margin: 0 0 12px; color: #243b53; }
.chart { height: 280px; width: 100%; }
.capacity-row { display: flex; gap: 12px; }
.capacity { flex: 1; border: 1px solid #e8edf5; border-radius: 8px; padding: 12px 14px; display: flex; flex-direction: column; gap: 4px; }
.capacity span { font-size: 12px; color: #8090a5; }
.capacity strong { font-size: 20px; color: #243b53; }
.capacity.warning strong { color: #e6a23c; }
.capacity.full strong { color: #f56c6c; }
.usage-cell { display: flex; align-items: center; gap: 10px; }
.usage-cell span { font-size: 12px; color: #6b7a90; width: 38px; text-align: right; }
.empty { font-size: 12.5px; color: #9aa5b8; padding: 16px 0; text-align: center; }
</style>
