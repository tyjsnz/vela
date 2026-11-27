import { Router } from 'express'
import { auth, managerOrAdmin } from '../auth.js'
import { visibleProjectIds, canViewCost } from '../permissions.js'
import { projectInsights } from '../insights.js'
import { projectProgress, projectCost } from '../progress.js'
import { today, daysBetween, HOURS_PER_DAY } from '../utils.js'

const router = Router()
router.use(auth(), managerOrAdmin)

function gradeOf(score) {
  if (score >= 80) return 'healthy'
  if (score >= 60) return 'watch'
  return 'risk'
}

router.get('/', (req, res) => {
  const db = req.app.locals.db
  const user = req.user
  const ids = visibleProjectIds(db, user)
  const all = db.prepare(`
    SELECT p.*, u.name owner_name, u.color owner_color
    FROM projects p LEFT JOIN users u ON u.id = p.owner_id
    WHERE p.deleted_at IS NULL
    ORDER BY p.status = 'completed', p.end_date
  `).all().filter(p => ids === null || ids.includes(p.id))

  const activeProjects = all.filter(p => p.status !== 'completed' && !p.archived_at)
  const completed = all.filter(p => p.status === 'completed')
  const activeIds = activeProjects.map(p => p.id)
  const scope = activeIds.length ? `AND t.project_id IN (${activeIds.map(() => '?').join(',')})` : 'AND 1=0'

  const tasksByProject = new Map()
  db.prepare(`SELECT t.* FROM tasks t WHERE 1=1 ${scope.replace('t.project_id', 't.project_id')}`)
    .all(...activeIds).forEach(t => {
      if (!tasksByProject.has(t.project_id)) tasksByProject.set(t.project_id, [])
      tasksByProject.get(t.project_id).push(t)
    })

  const pendingTs = new Map()
  db.prepare(`
    SELECT t.project_id, COUNT(*) count, ROUND(SUM(l.hours),1) hours,
           ROUND(SUM(l.hours * COALESCE(u.hourly_rate,0)),2) cost
    FROM daily_logs l JOIN tasks t ON t.id = l.task_id LEFT JOIN users u ON u.id = l.user_id
    WHERE l.approval = 'pending' ${scope.replace('t.project_id', 't.project_id')}
    GROUP BY t.project_id
  `).all(...activeIds).forEach(r => pendingTs.set(r.project_id, r))

  const issuesByProject = new Map()
  db.prepare(`
    SELECT t.project_id, COUNT(*) count
    FROM task_issues i JOIN tasks t ON t.id = i.task_id
    WHERE i.status IN ('open','in_progress') ${scope.replace('t.project_id', 't.project_id')}
    GROUP BY t.project_id
  `).all(...activeIds).forEach(r => issuesByProject.set(r.project_id, r.count))

  const risksByProject = new Map()
  db.prepare(`
    SELECT project_id,
      SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) open_count,
      SUM(CASE WHEN status = 'open' AND probability * impact >= 15 THEN 1 ELSE 0 END) high_count
    FROM risks WHERE project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)
    GROUP BY project_id
  `).all().forEach(r => risksByProject.set(r.project_id, r))

  const memberCount = new Map()
  db.prepare(`
    SELECT t.project_id, COUNT(DISTINCT tm.user_id) c
    FROM task_members tm JOIN tasks t ON t.id = tm.task_id
    WHERE 1=1 ${scope.replace('t.project_id', 't.project_id')}
    GROUP BY t.project_id
  `).all(...activeIds).forEach(r => memberCount.set(r.project_id, r.c))

  const rows = activeProjects.map(p => {
    const tasks = tasksByProject.get(p.id) || []
    let insights = { score: 0, grade: 'risk', spi: null, variance: 0, forecast_finish: null, forecast_delay: 0, overdue: 0 }
    try { insights = projectInsights(db, p, tasks) } catch { /* 保底 */ }
    const progress = projectProgress(tasks)
    const costVisible = canViewCost(user, p)
    const ts = pendingTs.get(p.id) || { count: 0, hours: 0, cost: 0 }
    const risks = risksByProject.get(p.id) || { open_count: 0, high_count: 0 }
    return {
      id: p.id, name: p.name, code: p.code, status: p.status, visibility: p.visibility,
      owner_id: p.owner_id, owner_name: p.owner_name, owner_color: p.owner_color,
      progress,
      health: insights.score,
      grade: insights.grade || gradeOf(insights.score),
      spi: insights.spi,
      variance: insights.variance,
      forecast_finish: insights.forecast_finish,
      forecast_delay: insights.forecast_delay,
      overdue: insights.overdue,
      open_issues: issuesByProject.get(p.id) || 0,
      open_risks: risks.open_count || 0,
      high_risks: risks.high_count || 0,
      members: memberCount.get(p.id) || 0,
      pending_timesheets: ts.count,
      pending_hours: ts.hours || 0,
      cost_visible: costVisible,
      cost: costVisible ? (projectCost(db, p.id, 'approved')?.cost || 0) : null,
      pending_cost: costVisible ? ts.cost || 0 : null,
      days_left: daysBetween(today(), p.end_date),
      start_date: p.start_date, end_date: p.end_date
    }
  })

  // 资源负载：可见项目中未完成任务剩余工时 / 未来 10 个工作日容量
  const workloadMap = new Map()
  const hoursRows = db.prepare(`
    SELECT l.task_id, SUM(l.hours) h FROM daily_logs l
    WHERE COALESCE(l.approval, 'approved') != 'rejected' GROUP BY l.task_id
  `).all()
  const hoursMap = new Map(hoursRows.map(r => [r.task_id, r.h]))
  const addLoad = (uid, task) => {
    if (!uid) return
    const remain = Math.max(0, Number(task.estimate_hours || 0) - (hoursMap.get(task.id) || 0))
    if (!remain) return
    if (!workloadMap.has(uid)) workloadMap.set(uid, { hours: 0, tasks: 0, overdue: 0 })
    const b = workloadMap.get(uid)
    b.hours += remain
    b.tasks += 1
    if (task.end_date < today()) b.overdue += 1
  }
  for (const p of activeProjects) {
    for (const t of tasksByProject.get(p.id) || []) {
      if (t.progress >= 100) continue
      addLoad(t.owner_id, t)
      const members = db.prepare('SELECT user_id FROM task_members WHERE task_id = ?').all(t.id)
      members.forEach(m => addLoad(m.user_id, t))
    }
  }
  const workload = [...workloadMap.entries()].map(([uid, v]) => {
    const u = db.prepare('SELECT name, color, daily_capacity FROM users WHERE id = ?').get(uid)
    const capacity = (Number(u?.daily_capacity) || HOURS_PER_DAY) * 10
    return {
      id: uid, name: u?.name || '未知', color: u?.color || '#409EFF',
      remaining_hours: Math.round(v.hours * 10) / 10,
      capacity_10d: Math.round(capacity * 10) / 10,
      utilization: capacity ? Math.round(v.hours / capacity * 100) : 0,
      tasks: v.tasks, overdue: v.overdue
    }
  }).sort((a, b) => b.utilization - a.utilization).slice(0, 10)

  const health = { healthy: 0, watch: 0, risk: 0 }
  rows.forEach(r => { health[gradeOf(r.health)]++ })
  const visibleCosts = rows.filter(r => r.cost_visible && r.cost != null)
  const totalCost = visibleCosts.reduce((s, r) => s + Number(r.cost || 0), 0)
  const pendingCost = rows.filter(r => r.cost_visible).reduce((s, r) => s + Number(r.pending_cost || 0), 0)

  res.json({
    summary: {
      total: rows.length,
      planning: rows.filter(r => r.status === 'planning').length,
      active: rows.filter(r => r.status === 'active').length,
      paused: rows.filter(r => r.status === 'paused').length,
      completed: completed.length,
      completed_this_month: completed.filter(p => String(p.completed_at || '').slice(0, 7) === today().slice(0, 7)).length,
      avg_progress: rows.length ? Math.round(rows.reduce((s, r) => s + r.progress, 0) / rows.length * 10) / 10 : 0,
      overdue: rows.reduce((s, r) => s + r.overdue, 0),
      open_issues: rows.reduce((s, r) => s + r.open_issues, 0),
      high_risks: rows.reduce((s, r) => s + r.high_risks, 0),
      pending_timesheets: rows.reduce((s, r) => s + r.pending_timesheets, 0),
      total_cost: totalCost,
      pending_cost: pendingCost,
      cost_scope: visibleCosts.length,
      health
    },
    projects: rows,
    completed_count: completed.length,
    workload,
    date: today()
  })
})

export default router
