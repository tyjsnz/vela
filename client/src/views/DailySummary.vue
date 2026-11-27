<script setup>
import { ref, computed, onMounted, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import dayjs from 'dayjs'
import { get, post } from '../api.js'
import { isManager } from '../store.js'

const router = useRouter()
const date = ref(dayjs().format('YYYY-MM-DD'))
const data = ref(null)
const loading = ref(false)
const scanning = ref(false)

async function load() {
  loading.value = true
  try {
    data.value = await get(`/me/daily/summary?date=${date.value}`)
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    loading.value = false
  }
}

watch(date, load)

const summary = computed(() => data.value?.summary || {})

async function scan() {
  scanning.value = true
  try {
    const res = await post('/notifications/scan')
    ElMessage.success(res.message)
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    scanning.value = false
  }
}

async function remind(task, projectId) {
  try {
    const res = await post(`/tasks/${task.id}/remind`)
    ElMessage.success(res.message)
    load()
  } catch (e) {
    ElMessage.error(e.message)
  }
}

const rate = computed(() => {
  const s = summary.value
  if (!s.total_users) return 0
  return Math.round((s.active_users / s.total_users) * 100)
})

onMounted(load)
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <h2>每日进度汇总</h2>
        <div class="desc">按日期统计各项目进度、上报情况与逾期任务，便于督促推进</div>
      </div>
      <div style="display:flex;gap:10px;align-items:center">
        <el-date-picker v-model="date" type="date" value-format="YYYY-MM-DD" :clearable="false" />
        <el-button @click="date = dayjs().format('YYYY-MM-DD')">今天</el-button>
        <el-button v-if="isManager()" type="warning" :loading="scanning" @click="scan">
          <el-icon style="margin-right:4px"><Bell /></el-icon>生成逾期/临期督促提醒
        </el-button>
      </div>
    </div>

    <el-skeleton :loading="loading && !data" :rows="6" animated>
      <template v-if="data">
        <div class="stat-grid cols-5" style="margin-bottom:16px">
          <div class="stat">
            <div class="label">平均项目进度</div>
            <div class="value">{{ summary.avg_progress }}<small>%</small></div>
            <div class="extra">较前一日 <span :class="summary.avg_delta > 0 ? 'delta-up' : 'delta-none'">
              {{ summary.avg_delta > 0 ? '+' + summary.avg_delta : '±0' }}%</span></div>
            <div class="icon" style="background:#eef2ff;color:#2f6bff"><el-icon><TrendCharts /></el-icon></div>
          </div>
          <div class="stat">
            <div class="label">今日上报</div>
            <div class="value">{{ summary.total_reports }}<small>条</small></div>
            <div class="extra">共 {{ summary.total_hours ?? 0 }}h · 覆盖 {{ summary.active_users }}/{{ summary.total_users }} 人</div>
            <div class="icon" style="background:#fff6e8;color:#E6A23C"><el-icon><EditPen /></el-icon></div>
          </div>
          <div class="stat">
            <div class="label">上报参与率</div>
            <div class="value">{{ rate }}<small>%</small></div>
            <div class="extra">活跃人数 / 总人数</div>
            <div class="icon" style="background:#e8f8f0;color:#34c07c"><el-icon><User /></el-icon></div>
          </div>
          <div class="stat">
            <div class="label">逾期任务</div>
            <div class="value" :style="{ color: summary.overdue_tasks ? '#f56c6c' : '#1f2d3d' }">{{ summary.overdue_tasks }}<small>项</small></div>
            <div class="extra">已过计划截止日期</div>
            <div class="icon" style="background:#fdeeee;color:#f56c6c"><el-icon><Warning /></el-icon></div>
          </div>
          <div class="stat">
            <div class="label">今日未上报任务</div>
            <div class="value" :style="{ color: summary.silent_tasks ? '#909399' : '#1f2d3d' }">{{ summary.silent_tasks }}<small>项</small></div>
            <div class="extra">有进度但当日无记录</div>
            <div class="icon" style="background:#f3ecff;color:#9B59B6"><el-icon><MuteNotification /></el-icon></div>
          </div>
        </div>

        <div v-for="p in data.items" :key="p.id" class="card">
          <div style="display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;align-items:center;margin-bottom:14px">
            <div style="display:flex;align-items:center;gap:11px;min-width:0">
              <h3 style="margin:0;font-size:15px;cursor:pointer;color:var(--pm-primary)" @click="router.push(`/project/${p.id}`)">
                {{ p.name }}
              </h3>
              <el-tag size="small" :type="{ planning: 'info', active: 'primary', paused: 'warning', completed: 'success' }[p.status]">
                {{ { planning: '规划中', active: '进行中', paused: '已暂停', completed: '已完成' }[p.status] }}
              </el-tag>
              <span style="font-size:12px;color:var(--pm-text-2)">
                负责人 {{ p.owner_name || '未指派' }} ·
                <span :style="{ color: p.days_left < 0 ? '#f56c6c' : '#6b778c' }">
                  {{ p.days_left < 0 ? `超期 ${-p.days_left} 天` : `剩余 ${p.days_left} 天` }}
                </span>
              </span>
            </div>

            <div style="display:flex;gap:20px;align-items:center;flex-wrap:wrap">
              <div style="min-width:210px">
                <div style="font-size:12px;color:var(--pm-text-2);display:flex;justify-content:space-between;margin-bottom:4px">
                  <span>当日进度 <b style="color:#1f2d3d;font-size:15px">{{ p.progress }}%</b></span>
                  <span :class="p.delta > 0 ? 'delta-up' : 'delta-none'">
                    较前日 {{ p.delta > 0 ? '+' + p.delta : '±0' }}%
                  </span>
                </div>
                <el-progress :percentage="p.progress" :stroke-width="8" :show-text="false" />
              </div>
              <div style="text-align:center;font-size:12px;color:var(--pm-text-2)">
                <div>当日上报</div>
                <div style="font-size:19px;font-weight:700;color:#E6A23C">{{ p.report_count }}<small style="font-size:11px"> 条</small></div>
                <div>{{ p.hours ?? 0 }}h · {{ p.reporter_count }} 人</div>
              </div>
              <div style="text-align:center;font-size:12px;color:var(--pm-text-2)">
                <div>逾期</div>
                <div style="font-size:19px;font-weight:700" :style="{ color: p.overdue.length ? '#f56c6c' : '#909399' }">{{ p.overdue.length }}</div>
                <div>未上报 {{ p.no_report.length }}</div>
              </div>
            </div>
          </div>

          <div class="stat-grid cols-3" style="gap:14px">
            <!-- 当日上报 -->
            <div style="background:#f8fafd;border-radius:8px;padding:12px 14px;min-height:120px">
              <div style="font-size:12.5px;font-weight:600;margin-bottom:9px;color:#E6A23C">📋 当日上报明细</div>
              <div v-if="!p.reports.length" style="font-size:12px;color:#9aa5b8">当日暂无上报</div>
              <div v-for="r in p.reports.slice(0, 8)" :key="r.id" style="display:flex;gap:8px;align-items:flex-start;margin-bottom:8px">
                <span class="avatar" :style="{ background: r.user_color }">{{ (r.user_name || '?').slice(0, 1) }}</span>
                <div style="flex:1;min-width:0">
                  <div style="font-size:12.5px" class="truncate"><b>{{ r.user_name }}</b> · {{ r.task_name }}</div>
                  <div style="font-size:11.5px;color:#6b778c" class="truncate">{{ r.note || '（无备注）' }}</div>
                </div>
                <span class="tag-soft" style="flex-shrink:0" v-if="r.hours">{{ r.hours }}h</span>
                <span class="tag-soft" style="flex-shrink:0">{{ r.progress }}%</span>
              </div>
            </div>

            <!-- 逾期 -->
            <div style="background:#fff7f6;border-radius:8px;padding:12px 14px;min-height:120px">
              <div style="font-size:12.5px;font-weight:600;margin-bottom:9px;color:#f56c6c">⚠️ 逾期任务（{{ p.overdue.length }}）</div>
              <div v-if="!p.overdue.length" style="font-size:12px;color:#9aa5b8">无逾期任务</div>
              <div v-for="t in p.overdue" :key="t.id" class="mini-item" style="background:#fff;margin-bottom:7px;padding:7px 9px">
                <div class="grow">
                  <div class="truncate" style="font-size:12.5px">{{ t.name }}</div>
                  <div class="sub">{{ t.owner_name || '未指派' }} · 截止 {{ t.end_date }} · 进度 {{ t.progress }}%</div>
                </div>
                <el-button v-if="isManager()" size="small" type="danger" plain @click="remind(t, p.id)">催办</el-button>
              </div>
            </div>

            <!-- 未上报 -->
            <div style="background:#f8fafd;border-radius:8px;padding:12px 14px;min-height:120px">
              <div style="font-size:12.5px;font-weight:600;margin-bottom:9px;color:#9B59B6">🔇 当日未上报（{{ p.no_report.length }}）</div>
              <div v-if="!p.no_report.length" style="font-size:12px;color:#9aa5b8">所有任务均已上报</div>
              <div v-for="t in p.no_report.slice(0, 8)" :key="t.id" class="mini-item" style="margin-bottom:7px;padding:7px 9px">
                <div class="grow">
                  <div class="truncate" style="font-size:12.5px">{{ t.name }}</div>
                  <div class="sub">负责人 {{ t.owner_name || '未指派' }}</div>
                </div>
                <el-button v-if="isManager()" size="small" text type="primary" @click="remind(t, p.id)">提醒</el-button>
              </div>
            </div>
          </div>
        </div>

        <div v-if="!data.items.length" class="card empty">没有你有权查看的项目</div>
      </template>
    </el-skeleton>
  </div>
</template>
