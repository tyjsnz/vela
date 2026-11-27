import { today, addDays, daysBetween } from './utils.js'
import { progressAtDate, projectProgress, projectCost } from './progress.js'
import { plannedProgressAt } from './schedule.js'

const round1 = v => Math.round(v * 10) / 10
const round2 = v => Math.round(v * 100) / 100

/**
 * 项目洞察：完工预测 + 健康度评分
 *
 *  - 速度（velocity）：近 14 天实际进度斜率（百分点/天）
 *  - 预计完工：今天 + 剩余进度 / 速度
 *  - 计划偏差：实际进度 − 基线应达进度（SPI = 实际 / 计划）
 *  - 健康度：进度偏差、逾期率、未解决问题、高风险、速度/所需速度，加权扣分
 */
export function projectInsights(db, project, tasks) {
  const progress = projectProgress(tasks)
  const leaves = tasks.filter(t => !tasks.some(c => c.parent_id === t.id))
  const list = leaves.length ? leaves : tasks

  const prev7 = progressAtDate(db, project.id, addDays(today(), -7))
  const prev14 = progressAtDate(db, project.id, addDays(today(), -14))
  const v7 = Math.max(0, (progress - prev7) / 7)
  const v14 = Math.max(0, (progress - prev14) / 14)
  const velocity = round2(v14)
  const remaining = Math.max(0, 100 - progress)
  const etaDays = velocity > 0.01 ? Math.ceil(remaining / velocity) : null
  const forecastFinish = etaDays != null ? addDays(today(), etaDays) : null
  const forecastDelay = forecastFinish ? daysBetween(project.end_date, forecastFinish) : null

  let plannedToday = null
  let variance = null
  let spi = null
  if (project.baseline_at) {
    plannedToday = plannedProgressAt(tasks, today())
    if (plannedToday != null) {
      variance = round1(progress - plannedToday)
      spi = plannedToday > 0 ? round2(progress / plannedToday) : null
    }
  }

  const overdue = list.filter(t => t.progress < 100 && t.end_date < today()).length
  const overdueRatio = list.length ? overdue / list.length : 0
  const openIssues = db.prepare(`
    SELECT COUNT(*) c FROM task_issues i JOIN tasks t ON t.id = i.task_id
    WHERE t.project_id = ? AND i.status IN ('open','in_progress')
  `).get(project.id).c
  const riskStats = db.prepare(`
    SELECT COUNT(*) total,
           SUM(CASE WHEN probability * impact >= 15 THEN 1 ELSE 0 END) high
    FROM risks WHERE project_id = ? AND status = 'open'
  `).get(project.id)
  const highRisks = riskStats.high || 0

  const daysLeft = Math.max(1, daysBetween(today(), project.end_date))
  const requiredPace = remaining / daysLeft
  const paceRatio = velocity > 0.01 ? velocity / requiredPace : 0

  let score = 100
  if (variance != null) score -= Math.min(30, Math.max(0, -variance) * 2)
  score -= Math.min(20, overdueRatio * 40)
  score -= Math.min(15, openIssues * 3)
  score -= Math.min(15, highRisks * 5)
  if (velocity <= 0.01) score -= 20
  else if (paceRatio < 1) score -= Math.min(20, (1 - paceRatio) * 20)
  score = Math.round(Math.max(0, Math.min(100, score)))
  const grade = score >= 80 ? 'healthy' : score >= 60 ? 'watch' : 'risk'

  return {
    score,
    grade,
    progress,
    velocity,
    velocity_7d: round2(v7),
    eta_days: etaDays,
    forecast_finish: forecastFinish,
    forecast_delay: forecastDelay,
    planned_today: plannedToday == null ? null : round1(plannedToday),
    variance,
    spi,
    overdue,
    overdue_ratio: round2(overdueRatio),
    open_issues: openIssues,
    high_risks: highRisks,
    required_pace: round2(requiredPace),
    pace_ratio: round2(paceRatio),
    days_left: daysBetween(today(), project.end_date),
    cost: projectCost(db, project.id, 'approved'),
    pending_cost: projectCost(db, project.id, 'pending')
  }
}
