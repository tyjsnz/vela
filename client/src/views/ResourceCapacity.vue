<script setup>
import { ref, computed, onMounted } from 'vue'
import dayjs from 'dayjs'
import { ElMessage } from 'element-plus'
import { get } from '../api.js'

const days = ref(14)
const data = ref(null)
const loading = ref(false)

async function load() {
  loading.value = true
  try {
    data.value = await get(`/users/capacity?days=${days.value}`)
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    loading.value = false
  }
}

const users = computed(() => [...(data.value?.users || [])].sort((a, b) => b.utilization - a.utilization))

const summary = computed(() => {
  const list = data.value?.users || []
  const totalLoad = list.reduce((s, u) => s + u.total, 0)
  const totalCap = list.reduce((s, u) => s + u.total_capacity, 0)
  return {
    people: list.length,
    util: totalCap ? Math.round((totalLoad / totalCap) * 100) : 0,
    overloaded: list.filter(u => u.overloaded_days > 0).length,
    hours: Math.round(totalLoad * 10) / 10
  }
})

const dates = computed(() => (data.value?.dates || []).map(d => ({
  date: d,
  label: d.slice(5),
  weekday: '日一二三四五六'[dayjs(d).day()]
})))

function ratio(u, i) {
  return u.capacity ? (u.loads[i] || 0) / u.capacity : 0
}

function cellStyle(u, i) {
  const v = u.loads[i] || 0
  if (v <= 0) return { background: '#f8fafc', color: '#c0c6d1' }
  const r = ratio(u, i)
  if (r > 1.2) return { background: '#fde2e2', color: '#c0392b', fontWeight: 600 }
  if (r > 1) return { background: '#fff1e6', color: '#d46b08' }
  if (r > 0.7) return { background: '#e8f3ff', color: '#1d63d8' }
  return { background: '#eafaf1', color: '#1e8e5a' }
}

function weekEndOf(i) {
  return dayjs(dates.value[i]?.date).day() % 6 === 0
}

onMounted(load)
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <h2>资源负载</h2>
        <div class="desc">未来可用工时与实际任务负载对比，提前发现过载与闲置（按剩余工时均摊到工作日，负责人与参与人平分）</div>
      </div>
      <div style="display:flex;gap:10px;align-items:center">
        <el-radio-group v-model="days" size="small" @change="load">
          <el-radio-button :value="7">7 天</el-radio-button>
          <el-radio-button :value="14">14 天</el-radio-button>
          <el-radio-button :value="21">21 天</el-radio-button>
          <el-radio-button :value="30">30 天</el-radio-button>
        </el-radio-group>
        <el-button size="small" :loading="loading" @click="load">刷新</el-button>
      </div>
    </div>

    <el-skeleton :loading="loading && !data" :rows="6" animated>
      <template v-if="data">
        <div class="stat-grid cols-4" style="margin-bottom:16px">
          <div class="stat">
            <div class="label">团队人数</div>
            <div class="value">{{ summary.people }}<small>人</small></div>
            <div class="extra">未来 {{ data.days }} 天</div>
          </div>
          <div class="stat">
            <div class="label">平均利用率</div>
            <div class="value" :style="{ color: summary.util > 100 ? '#f56c6c' : (summary.util > 80 ? '#E6A23C' : '#34c07c') }">
              {{ summary.util }}<small>%</small>
            </div>
            <div class="extra">计划总工时 / 可用总工时</div>
          </div>
          <div class="stat">
            <div class="label">过载成员</div>
            <div class="value" :style="{ color: summary.overloaded ? '#f56c6c' : '#34c07c' }">{{ summary.overloaded }}<small>人</small></div>
            <div class="extra">存在超 100% 的日期</div>
          </div>
          <div class="stat">
            <div class="label">计划总工时</div>
            <div class="value" style="color:#2f6bff">{{ summary.hours }}<small>h</small></div>
            <div class="extra">尚未完成的剩余工时</div>
          </div>
        </div>

        <div class="card">
          <div class="card-title">
            <span>未来 {{ data.days }} 天负载热力图</span>
            <div class="cap-legend">
              <span><i style="background:#eafaf1"></i>≤70%</span>
              <span><i style="background:#e8f3ff"></i>70–100%</span>
              <span><i style="background:#fff1e6"></i>100–120%</span>
              <span><i style="background:#fde2e2"></i>&gt;120% 过载</span>
            </div>
          </div>
          <div class="cap-scroll">
            <table class="cap-table">
              <thead>
                <tr>
                  <th class="sticky-col">成员 / 日期</th>
                  <th v-for="(d, i) in dates" :key="d.date" :class="{ weekend: weekEndOf(i) }">
                    <div>{{ d.label }}</div>
                    <div style="font-size:10px;color:#9aa5b8">周{{ d.weekday }}</div>
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="u in users" :key="u.id">
                  <td class="sticky-col">
                    <div style="display:flex;align-items:center;gap:7px">
                      <span class="avatar" :style="{ background: u.color }">{{ u.name.slice(0, 1) }}</span>
                      <div style="min-width:0">
                        <div class="truncate" style="font-weight:500">{{ u.name }}</div>
                        <div style="font-size:10.5px;color:#9aa5b8">{{ u.capacity }}h/天</div>
                      </div>
                    </div>
                  </td>
                  <td v-for="(d, i) in dates" :key="d.date + u.id" :style="cellStyle(u, i)"
                      :title="`${u.name} · ${d.date}：计划 ${u.loads[i]}h / 可用 ${u.capacity}h`">
                    {{ u.loads[i] > 0 ? u.loads[i] : '·' }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="card" style="margin-bottom:0">
          <div class="card-title">
            <span>成员负载汇总</span>
            <span class="sub">利用率 = 计划总工时 ÷ (日容量 × {{ data.days }} 天)</span>
          </div>
          <el-table :data="users" size="small" :header-cell-style="{ background: '#fafbfe', color: '#6b778c', fontWeight: 500 }">
            <el-table-column label="成员" min-width="160">
              <template #default="{ row }">
                <span style="display:flex;align-items:center;gap:7px">
                  <span class="avatar" :style="{ background: row.color }">{{ row.name.slice(0, 1) }}</span>
                  <span>{{ row.name }}</span>
                  <span class="tag-soft">{{ row.title || '—' }}</span>
                </span>
              </template>
            </el-table-column>
            <el-table-column label="利用率" min-width="200">
              <template #default="{ row }">
                <div style="display:flex;align-items:center;gap:10px">
                  <el-progress :percentage="Math.min(100, row.utilization)" :stroke-width="8" :show-text="false"
                               :status="row.utilization > 100 ? 'exception' : (row.utilization > 80 ? 'warning' : 'success')"
                               style="flex:1;min-width:80px" />
                  <b :style="{ color: row.utilization > 100 ? '#f56c6c' : (row.utilization > 80 ? '#E6A23C' : '#34c07c'), minWidth: '46px', textAlign: 'right' }">
                    {{ row.utilization }}%
                  </b>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="计划 / 可用" width="130">
              <template #default="{ row }">{{ row.total }} / {{ row.total_capacity }}h</template>
            </el-table-column>
            <el-table-column label="单日峰值" width="100">
              <template #default="{ row }">
                <span :style="{ color: row.peak > row.capacity ? '#f56c6c' : '#1f2d3d' }">{{ row.peak }}h</span>
              </template>
            </el-table-column>
            <el-table-column label="过载天数" width="100">
              <template #default="{ row }">
                <el-tag v-if="row.overloaded_days" type="danger" size="small" effect="plain">{{ row.overloaded_days }} 天</el-tag>
                <span v-else style="color:#34c07c">无</span>
              </template>
            </el-table-column>
          </el-table>
          <div style="font-size:12px;color:var(--pm-text-2);margin-top:10px">
            提示：过载不代表一定要加班——可以调整排期、拆分任务、减少并行，或在成员管理中调整日可用容量。
          </div>
        </div>
      </template>
    </el-skeleton>
  </div>
</template>

<style scoped>
.cap-scroll { overflow: auto; max-height: 480px; border: 1px solid #eef0f5; border-radius: 8px; }
.cap-table { border-collapse: separate; border-spacing: 0; font-size: 12px; min-width: 100%; }
.cap-table th, .cap-table td { border-right: 1px solid #f1f3f8; border-bottom: 1px solid #f1f3f8; padding: 6px 4px; text-align: center; white-space: nowrap; }
.cap-table thead th { position: sticky; top: 0; background: #fafbfe; z-index: 2; font-weight: 500; color: #475569; font-size: 11px; }
.cap-table thead th.weekend { background: #f4f6fb; color: #9aa5b8; }
.cap-table .sticky-col { position: sticky; left: 0; background: #fff; z-index: 3; text-align: left; padding: 7px 10px; min-width: 148px; box-shadow: 1px 0 0 #eef0f5; }
.cap-table thead .sticky-col { z-index: 4; background: #fafbfe; }
.cap-table td { min-width: 56px; font-variant-numeric: tabular-nums; }
.cap-table tbody tr:hover td { filter: brightness(.98); }
.cap-legend { display: flex; gap: 12px; font-size: 11.5px; color: var(--pm-text-2); align-items: center; }
.cap-legend i { width: 12px; height: 12px; border-radius: 3px; display: inline-block; margin-right: 4px; vertical-align: -2px; }
</style>
