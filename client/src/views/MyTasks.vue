<script setup>
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import dayjs from 'dayjs'
import { get, post } from '../api.js'
import { store, isManager } from '../store.js'
import ReportDialog from '../components/ReportDialog.vue'
import IssueDrawer from '../components/IssueDrawer.vue'
import TaskDetail from '../components/TaskDetail.vue'

const router = useRouter()
const groups = ref([])
const todayLogs = ref([])
const loading = ref(false)
const reportDialog = ref(false)
const issueDrawer = ref(false)
const detailDrawer = ref(false)
const currentTask = ref(null)

const STATUS = {
  todo: { label: '未开始', type: 'info' },
  in_progress: { label: '进行中', type: 'primary' },
  blocked: { label: '受阻', type: 'danger' },
  paused: { label: '暂停', type: 'warning' },
  done: { label: '已完成', type: 'success' }
}

async function load() {
  loading.value = true
  try {
    const [g, logs] = await Promise.all([
      get('/me/tasks'),
      get('/me/daily/me')
    ])
    groups.value = g
    todayLogs.value = logs
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    loading.value = false
  }
}

const summary = computed(() => {
  const all = groups.value.flatMap(g => g.my_tasks)
  return {
    projects: groups.value.length,
    tasks: all.length,
    done: all.filter(t => t.progress >= 100).length,
    overdue: all.filter(t => t.overdue).length,
    contribution: Math.round(groups.value.reduce((s, g) => s + g.my_contribution, 0) * 10) / 10,
    potential: Math.round(groups.value.reduce((s, g) => s + g.my_potential, 0) * 10) / 10,
    reported: todayLogs.value.length,
    hours: Math.round(todayLogs.value.reduce((s, l) => s + (l.hours || 0), 0) * 10) / 10
  }
})

const reportedToday = computed(() => new Set(todayLogs.value.map(l => l.task_id)))

const STATUS_OPTIONS = [
  { value: 'todo', label: '未开始' },
  { value: 'in_progress', label: '进行中' },
  { value: 'blocked', label: '受阻' },
  { value: 'paused', label: '暂停' }
]

function canChangeStatus(row) {
  return row.is_leaf && row.progress < 100 && !['pending', 'approved'].includes(row.review_state)
}

async function changeStatus(row, status) {
  try {
    const res = await post(`/tasks/${row.id}/status`, { status })
    ElMessage.success(res.message)
    row.status = status
  } catch (e) {
    ElMessage.error(e.message)
    load()
  }
}

function role(task) {
  if (task.owner_id === store.user?.id) return '负责人'
  return '参与人'
}

function openReport(task) {
  currentTask.value = task
  reportDialog.value = true
}

function openIssues(task) {
  currentTask.value = task
  issueDrawer.value = true
}

function openDetail(task) {
  currentTask.value = task
  detailDrawer.value = true
}

function goProject(p) {
  router.push(`/project/${p.id}`)
}

onMounted(load)
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <h2>我的任务</h2>
        <div class="desc">我负责 / 参与的任务，以及对项目整体进度的贡献与影响</div>
      </div>
      <el-button :loading="loading" @click="load"><el-icon style="margin-right:4px"><Refresh /></el-icon>刷新</el-button>
    </div>

    <div class="stat-grid cols-5" style="margin-bottom:16px">
      <div class="stat">
        <div class="label">我的任务</div>
        <div class="value">{{ summary.tasks }}<small>项</small></div>
        <div class="extra">覆盖 {{ summary.projects }} 个项目 · 已完成 {{ summary.done }}</div>
        <div class="icon" style="background:#eef2ff;color:#2f6bff"><el-icon><Tickets /></el-icon></div>
      </div>
      <div class="stat">
        <div class="label">已为项目贡献</div>
        <div class="value" style="color:#2f6bff">{{ summary.contribution }}<small>%</small></div>
        <div class="extra">各项目贡献度之和</div>
        <div class="icon" style="background:#eef2ff;color:#2f6bff"><el-icon><TrendCharts /></el-icon></div>
      </div>
      <div class="stat">
        <div class="label">完成还可提升</div>
        <div class="value" style="color:#34c07c">{{ summary.potential }}<small>%</small></div>
        <div class="extra">全部完成对进度的增量</div>
        <div class="icon" style="background:#e8f8f0;color:#34c07c"><el-icon><Bottom /></el-icon></div>
      </div>
      <div class="stat">
        <div class="label">逾期任务</div>
        <div class="value" :style="{ color: summary.overdue ? '#f56c6c' : '#1f2d3d' }">{{ summary.overdue }}<small>项</small></div>
        <div class="extra">请优先处理</div>
        <div class="icon" style="background:#fdeeee;color:#f56c6c"><el-icon><Warning /></el-icon></div>
      </div>
      <div class="stat">
        <div class="label">今日已填报</div>
        <div class="value" :style="{ color: summary.reported ? '#34c07c' : '#909399' }">{{ summary.hours }}<small>h</small></div>
        <div class="extra">{{ summary.reported }} 条记录 · 每日进度汇总依据</div>
        <div class="icon" style="background:#fff6e8;color:#E6A23C"><el-icon><EditPen /></el-icon></div>
      </div>
    </div>

    <el-skeleton :loading="loading && !groups.length" :rows="6" animated>
      <div v-if="!groups.length" class="card empty">暂无分配给你的任务</div>

      <div v-for="g in groups" :key="g.project.id" class="card" style="padding:0;overflow:hidden">
        <!-- 项目头 -->
        <div style="padding:15px 20px;background:#fafbfe;border-bottom:1px solid var(--pm-border);display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;align-items:center">
          <div style="display:flex;align-items:center;gap:12px;min-width:0">
            <h3 style="margin:0;font-size:15px;cursor:pointer;color:var(--pm-primary)" @click="goProject(g.project)">
              {{ g.project.name }}
            </h3>
            <el-tag size="small" :type="{ planning: 'info', active: 'primary', paused: 'warning', completed: 'success' }[g.project.status]">
              {{ { planning: '规划中', active: '进行中', paused: '已暂停', completed: '已完成' }[g.project.status] }}
            </el-tag>
            <span style="font-size:12px;color:var(--pm-text-2)">{{ g.project.start_date }} ~ {{ g.project.end_date }}</span>
          </div>

          <div style="display:flex;gap:22px;align-items:center;flex-wrap:wrap;font-size:12px">
            <div style="min-width:170px">
              <div style="color:var(--pm-text-2);margin-bottom:4px">
                项目整体进度 <b style="color:#1f2d3d;font-size:14px">{{ g.progress }}%</b>
              </div>
              <el-progress :percentage="g.progress" :stroke-width="7" :show-text="false" />
            </div>
            <div style="text-align:center">
              <div style="color:var(--pm-text-2)">我的贡献</div>
              <div style="font-size:19px;font-weight:700;color:#2f6bff">{{ g.my_contribution }}%</div>
            </div>
            <div style="text-align:center">
              <div style="color:var(--pm-text-2)">完成可提升</div>
              <div style="font-size:19px;font-weight:700;color:#34c07c">{{ g.my_potential }}%</div>
            </div>
            <div style="text-align:center">
              <div style="color:var(--pm-text-2)">我的工期占比</div>
              <div style="font-size:19px;font-weight:700">{{ g.my_weight_share }}%</div>
            </div>
          </div>
        </div>

        <!-- 任务表 -->
        <el-table :data="g.my_tasks" size="small" :header-cell-style="{ background: '#fff', color: '#6b778c', fontWeight: 500 }">
          <el-table-column label="任务" min-width="250">
            <template #default="{ row }">
              <div class="task-name">
                <span class="dot" :style="{ background: row.progress >= 100 ? '#34c07c' : (row.is_leaf ? '#2f6bff' : '#94a3b8') }"></span>
                <span class="truncate task-link" :title="row.name + '（点击查看详细说明）'" @click="openDetail(row)">{{ row.name }}</span>
                <el-tag size="small" effect="plain" :type="role(row) === '负责人' ? 'primary' : 'info'">{{ role(row) }}</el-tag>
                <el-tag v-if="row.critical" size="small" type="danger" effect="plain" title="关键路径任务：延期将顺延项目完工日">关键</el-tag>
                <el-tag v-if="row.review_state === 'pending'" size="small" type="warning" effect="plain">待验收</el-tag>
                <el-tag v-if="row.overdue" size="small" type="danger" effect="plain">逾期</el-tag>
                <el-badge v-if="row.open_issues" :value="row.open_issues" type="warning">
                  <el-icon size="13" style="color:#E6A23C;margin-left:2px"><ChatDotRound /></el-icon>
                </el-badge>
                <el-tag v-if="reportedToday.has(row.id)" size="small" type="success" effect="plain">今日已报</el-tag>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="计划时间" width="185">
            <template #default="{ row }">
              <div style="font-size:12px;white-space:nowrap" :style="{ color: row.overdue ? '#f56c6c' : '#6b778c' }">
                {{ row.start_date }} ~ {{ row.end_date }}
              </div>
            </template>
          </el-table-column>

          <el-table-column label="任务进度" width="150">
            <template #default="{ row }">
              <el-tooltip placement="top" :show-after="150"
                          :content="`进度 = 累计 ${row.total_hours ?? 0}h ÷ 预估 ${row.estimate_hours || 0}h，由系统计算；完成需验收`">
                <div>
                  <div class="pm-progress">
                    <div class="bar"><i :style="{ width: row.progress + '%', background: row.progress >= 100 ? '#34c07c' : '#2f6bff' }"></i></div>
                    <span class="num">{{ row.progress }}%</span>
                  </div>
                  <div style="font-size:10.5px;color:#9aa5b8;margin-top:2px">
                    <template v-if="row.is_leaf">{{ row.total_hours ?? 0 }} / {{ row.estimate_hours || 0 }}h</template>
                    <template v-else>子任务汇总</template>
                  </div>
                </div>
              </el-tooltip>
            </template>
          </el-table-column>

          <el-table-column label="工期权重" width="96">
            <template #default="{ row }">
              <span class="tag-soft" :title="`该任务占项目总工期的 ${row.weight_share}%`">{{ row.weight_share }}%</span>
            </template>
          </el-table-column>

          <el-table-column label="已贡献进度" width="110">
            <template #default="{ row }">
              <b style="color:#2f6bff">{{ row.contribution }}%</b>
            </template>
          </el-table-column>

          <el-table-column label="完成可提升" width="110">
            <template #default="{ row }">
              <b style="color:#34c07c">{{ row.potential }}%</b>
            </template>
          </el-table-column>

          <el-table-column label="状态" width="100">
            <template #default="{ row }">
              <el-dropdown v-if="canChangeStatus(row)" trigger="click" @command="v => changeStatus(row, v)">
                <el-tag size="small" :type="STATUS[row.status]?.type" style="cursor:pointer">
                  {{ STATUS[row.status]?.label }} <span style="font-size:9px">▼</span>
                </el-tag>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item v-for="s in STATUS_OPTIONS" :key="s.value" :command="s.value">{{ s.label }}</el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
              <el-tag v-else size="small" :type="STATUS[row.status]?.type">{{ STATUS[row.status]?.label }}</el-tag>
            </template>
          </el-table-column>

          <el-table-column label="操作" width="250" fixed="right">
            <template #default="{ row }">
              <div class="table-actions">
                <el-button size="small" type="info" text @click="openDetail(row)">详情</el-button>
                <el-button v-if="row.progress < 100 && row.is_leaf && row.review_state !== 'pending'" size="small" type="primary" text @click="openReport(row)">
                  {{ reportedToday.has(row.id) ? '修改工时' : '填报工时' }}
                </el-button>
                <el-button size="small" text @click="openIssues(row)">问题</el-button>
                <el-button size="small" text @click="goProject(g.project)">项目</el-button>
              </div>
            </template>
          </el-table-column>
        </el-table>

        <div style="padding:10px 20px;font-size:12px;color:var(--pm-text-2);background:#fafbfe;border-top:1px solid var(--pm-border)">
          说明：工期权重 = 该任务占项目总工期天数的比例；已贡献进度 = 权重 × 任务进度；完成可提升 = 权重 × (100% − 任务进度)
        </div>
      </div>
    </el-skeleton>

    <ReportDialog v-model="reportDialog" :task="currentTask" @saved="load" />
    <IssueDrawer v-model="issueDrawer" :task="currentTask" @saved="load" />
    <TaskDetail v-model="detailDrawer" :task="currentTask" :editable="false" @saved="load"
                @open-issues="t => { detailDrawer = false; openIssues(t || currentTask.value) }" />
  </div>
</template>
