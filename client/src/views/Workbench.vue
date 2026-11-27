<script setup>
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { get } from '../api.js'
import { store } from '../store.js'

const router = useRouter()
const loading = ref(false)
const data = ref(null)

async function load() {
  loading.value = true
  try {
    data.value = await get('/workbench')
  } finally {
    loading.value = false
  }
}

function openTask(t) {
  router.push({ path: `/project/${t.project_id}`, query: { tab: 'tasks', task: String(t.id) } })
}
function openTimesheets(p) {
  router.push({ path: `/project/${p.project_id}`, query: { tab: 'timesheets' } })
}
function goMyTasks() {
  router.push('/my-tasks')
}

const money = v => '¥' + Number(v || 0).toLocaleString('zh-CN', { maximumFractionDigits: 0 })
onMounted(load)
</script>

<template>
  <div v-loading="loading" class="workbench">
    <div class="page-intro">
      <div>
        <div class="intro-title">我的工作台</div>
        <div class="intro-sub">{{ store.user?.name }}，这里汇总需要你处理的事项（{{ data?.date || '' }}）</div>
      </div>
      <el-button @click="load"><el-icon><Refresh /></el-icon>刷新</el-button>
    </div>

    <template v-if="data">
      <div class="stat-grid cols-5">
        <div class="stat">
          <div class="label">待我验收</div>
          <div class="value" :style="{ color: data.summary.pending_review ? '#E6A23C' : '#34c07c' }">
            {{ data.summary.pending_review }}<small>项</small>
          </div>
          <div class="extra">工时达标、等待验收</div>
        </div>
        <div class="stat">
          <div class="label">待审工时</div>
          <div class="value" :style="{ color: data.summary.pending_timesheets ? '#E6A23C' : '#34c07c' }">
            {{ data.summary.pending_timesheets }}<small>条</small>
          </div>
          <div class="extra">{{ data.summary.pending_timesheet_projects }} 个项目</div>
        </div>
        <div class="stat">
          <div class="label">我的逾期</div>
          <div class="value" :style="{ color: data.summary.my_overdue ? '#f56c6c' : '#34c07c' }">
            {{ data.summary.my_overdue }}<small>项</small>
          </div>
          <div class="extra">需要尽快处理</div>
        </div>
        <div class="stat">
          <div class="label">今日未上报</div>
          <div class="value" :style="{ color: data.summary.unreported_today ? '#E6A23C' : '#34c07c' }">
            {{ data.summary.unreported_today }}<small>项</small>
          </div>
          <div class="extra">今天还没有填写工时</div>
        </div>
        <div class="stat">
          <div class="label">7 天内到期</div>
          <div class="value">{{ data.summary.due_soon }}<small>项</small></div>
          <div class="extra">提前关注排期</div>
        </div>
      </div>

      <div class="wb-grid">
        <div class="card">
          <div class="card-title">
            <span>待我验收</span>
            <span class="sub">验收通过后任务才计 100%</span>
          </div>
          <div v-if="!data.pending_review.length" class="empty">暂无待验收任务</div>
          <div v-for="t in data.pending_review" :key="'r' + t.id" class="row-item">
            <div class="grow">
              <div class="row-title">{{ t.name }}</div>
              <div class="row-sub">{{ t.project_name }} · 负责人 {{ t.owner_name || '未指派' }} · 截止 {{ t.end_date }}</div>
            </div>
            <el-button size="small" type="primary" plain @click="openTask(t)">去验收</el-button>
          </div>
        </div>

        <div class="card">
          <div class="card-title">
            <span>待审工时</span>
            <span class="sub">按项目汇总</span>
          </div>
          <div v-if="!data.pending_timesheets.length" class="empty">暂无待审批工时</div>
          <div v-for="p in data.pending_timesheets" :key="'ts' + p.project_id" class="row-item">
            <div class="grow">
              <div class="row-title">{{ p.project_name }}</div>
              <div class="row-sub">{{ p.count }} 条 · {{ p.hours }}h · {{ money(p.cost) }}</div>
            </div>
            <el-button size="small" plain @click="openTimesheets(p)">去审批</el-button>
          </div>
        </div>

        <div class="card">
          <div class="card-title">
            <span>我的逾期任务</span>
            <span class="sub">按截止日期排序</span>
          </div>
          <div v-if="!data.my_overdue.length" class="empty">没有逾期任务 🎉</div>
          <div v-for="t in data.my_overdue" :key="'o' + t.id" class="row-item">
            <div class="grow">
              <div class="row-title">{{ t.name }}</div>
              <div class="row-sub">
                {{ t.project_name }} · 截止 {{ t.end_date }}
                <span class="danger-text">已逾期 {{ t.days_overdue }} 天</span>
              </div>
            </div>
            <el-button size="small" text type="primary" @click="openTask(t)">查看</el-button>
          </div>
        </div>

        <div class="card">
          <div class="card-title">
            <span>今日未上报</span>
            <span class="sub">按计划截止排序</span>
          </div>
          <div v-if="!data.unreported_today.length" class="empty">今日任务均已上报 ✅</div>
          <div v-for="t in data.unreported_today" :key="'u' + t.id" class="row-item">
            <div class="grow">
              <div class="row-title">{{ t.name }}</div>
              <div class="row-sub">{{ t.project_name }} · 截止 {{ t.end_date }}</div>
            </div>
            <el-button size="small" text type="primary" @click="goMyTasks">去填报</el-button>
          </div>
        </div>
      </div>

      <div class="card" v-if="data.due_soon.length">
        <div class="card-title">
          <span>未来 7 天到期</span>
          <span class="sub">提前安排，避免临时赶工</span>
        </div>
        <el-table :data="data.due_soon" size="small">
          <el-table-column prop="name" label="任务" min-width="220" show-overflow-tooltip />
          <el-table-column prop="project_name" label="项目" width="180" show-overflow-tooltip />
          <el-table-column prop="end_date" label="截止日期" width="120" />
          <el-table-column prop="progress" label="进度" width="90">
            <template #default="{ row }">{{ row.progress }}%</template>
          </el-table-column>
          <el-table-column label="操作" width="90" align="right">
            <template #default="{ row }">
              <el-button size="small" text type="primary" @click="openTask(row)">查看</el-button>
            </template>
          </el-table-column>
        </el-table>
      </div>
    </template>
  </div>
</template>

<style scoped>
.workbench { max-width: 1320px; }
.page-intro { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 14px; }
.intro-title { font-size: 20px; font-weight: 700; color: #1f2d3d; }
.intro-sub { font-size: 12.5px; color: #6b778c; margin-top: 6px; }
.wb-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin: 16px 0; }
.row-item { display: flex; align-items: center; gap: 12px; padding: 9px 0; border-bottom: 1px dashed #eef0f5; }
.row-item:last-child { border-bottom: 0; }
.grow { min-width: 0; flex: 1; }
.row-title { font-size: 13px; color: #1f2d3d; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row-sub { font-size: 11.5px; color: #9aa5b8; margin-top: 4px; }
.danger-text { color: #f56c6c; margin-left: 6px; }
.empty { color: #b8c1d1; font-size: 12.5px; padding: 18px 0; text-align: center; }
@media (max-width: 1100px) { .wb-grid { grid-template-columns: 1fr; } }
</style>
