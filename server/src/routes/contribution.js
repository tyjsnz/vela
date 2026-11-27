import { Router } from 'express'
import { auth } from '../auth.js'
import { canApproveProject } from '../permissions.js'
import { today, durationDays, daysBetween } from '../utils.js'
import { computeSchedule } from '../schedule.js'

const router = Router()
router.use(auth())

function periodOf(project, range) {
  const end = today()
  if (range === 'month') {
    const d = new Date()
    const start = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`
    return { key: 'month', label: '本月', start, end }
  }
  return { key: 'all', label: '项目全周期', start: project.start_date, end }
}

const round1 = n => Math.round((Number(n) || 0) * 10) / 10

/**
 * 项目团队贡献（仅管理员/项目负责人）
 * 只提供事实指标，不计算绩效总分、不排名授勋。
 */
router.get('/projects/:projectId/contribution', (req, res) => {
  const db = req.app.locals.db
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canApproveProject(req.user, project)) {
    return res.status(403).json({ message: '团队贡献仅对管理员与项目负责人开放' })
  }

  const range = req.query.range === 'month' ? 'month' : 'all'
  const period = periodOf(project, range)
  const tasks = db.prepare('SELECT * FROM tasks WHERE project_id = ?').all(project.id)
  const leaves = tasks.filter(t => !tasks.some(c => c.parent_id === t.id))
  const { schedule } = computeSchedule(leaves)
  const taskById = new Map(tasks.map(t => [t.id, t]))

  // 期间内已审工时 / 参与天数 / 驳回工时
  const logs = db.prepare(`
    SELECT l.* FROM daily_logs l JOIN tasks t ON t.id = l.task_id
    WHERE t.project_id = ? AND l.date >= ? AND l.date <= ?
  `).all(project.id, period.start, period.end)
  const hoursByUser = new Map()
  const daysByUser = new Map()
  const rejectedByUser = new Map()
  for (const l of logs) {
    if (!l.user_id) continue
    if (l.approval === 'approved') {
      hoursByUser.set(l.user_id, (hoursByUser.get(l.user_id) || 0) + Number(l.hours || 0))
      if (!daysByUser.has(l.user_id)) daysByUser.set(l.user_id, new Set())
      daysByUser.get(l.user_id).add(l.date)
    } else if (l.approval === 'rejected') {
      const b = rejectedByUser.get(l.user_id) || { count: 0, hours: 0 }
      b.count += 1
      b.hours += Number(l.hours || 0)
      rejectedByUser.set(l.user_id, b)
    }
  }

  // 当前工时（未驳回）用于剩余负载
  const taskHoursMap = new Map()
  db.prepare(`
    SELECT task_id, SUM(hours) h FROM daily_logs
    WHERE task_id IN (SELECT id FROM tasks WHERE project_id = ?) AND COALESCE(approval,'approved') != 'rejected'
    GROUP BY task_id
  `).all(project.id).forEach(r => taskHoursMap.set(r.task_id, r.h))

  // 期间内完成任务（叶子任务；完成时间取验收时间，缺失时用更新时间）
  const completedInPeriod = leaves.filter(t => {
    if (t.progress < 100) return false
    const doneDate = String(t.confirmed_at || t.updated_at || '').slice(0, 10)
    return doneDate >= period.start && doneDate <= period.end
  })
  const totalCompletedWeight = completedInPeriod.reduce((s, t) => s + durationDays(t.start_date, t.end_date), 0) || 1

  // 成员集合：负责人、参与人、期间有工时的人
  const memberIds = new Set()
  leaves.forEach(t => {
    if (t.owner_id) memberIds.add(t.owner_id)
  })
  db.prepare('SELECT DISTINCT user_id FROM task_members tm JOIN tasks t ON t.id = tm.task_id WHERE t.project_id = ?')
    .all(project.id).forEach(r => memberIds.add(r.user_id))
  logs.forEach(l => { if (l.user_id) memberIds.add(l.user_id) })
  const users = db.prepare(`SELECT * FROM users WHERE id IN (${[...memberIds].map(() => '?').join(',') || 'NULL'})`).all(...memberIds)
  const userMap = new Map(users.map(u => [u.id, u]))

  const membersStmt = db.prepare('SELECT user_id FROM task_members WHERE task_id = ?')
  const rows = [...memberIds].map(uid => {
    const u = userMap.get(uid)
    if (!u) return null
    const owned = leaves.filter(t => t.owner_id === uid)
    const participating = leaves.filter(t => t.owner_id !== uid && membersStmt.all(t.id).some(m => m.user_id === uid))
    const completedOwned = completedInPeriod.filter(t => t.owner_id === uid)
    const completedWeight = completedOwned.reduce((s, t) => s + durationDays(t.start_date, t.end_date), 0)
    const onTime = completedOwned.filter(t => {
      const doneDate = String(t.confirmed_at || t.updated_at || '').slice(0, 10)
      return doneDate <= t.end_date
    }).length
    const delays = completedOwned.map(t => {
      const doneDate = String(t.confirmed_at || t.updated_at || '').slice(0, 10)
      return Math.max(0, daysBetween(t.end_date, doneDate))
    })
    const remaining = [...owned, ...participating]
      .filter(t => t.progress < 100)
      .reduce((s, t) => s + Math.max(0, Number(t.estimate_hours || 0) - (taskHoursMap.get(t.id) || 0)), 0)
    const capacity = (Number(u.daily_capacity) || 8) * 10
    const ownedIds = owned.map(t => t.id)
    let openIssues = 0
    if (ownedIds.length) {
      openIssues = db.prepare(`
        SELECT COUNT(*) c FROM task_issues
        WHERE task_id IN (${ownedIds.map(() => '?').join(',')}) AND status IN ('open','in_progress')
      `).get(...ownedIds).c
    }
    const rejected = rejectedByUser.get(uid) || { count: 0, hours: 0 }
    return {
      id: uid,
      name: u.name,
      color: u.color,
      role: u.role,
      title: u.title,
      approved_hours: round1(hoursByUser.get(uid) || 0),
      active_days: daysByUser.get(uid)?.size || 0,
      owned_tasks: owned.length,
      participating_tasks: participating.length,
      completed_tasks: completedOwned.length,
      completed_weight: round1(completedWeight),
      weight_share: Math.round(completedWeight / totalCompletedWeight * 1000) / 10,
      on_time_count: onTime,
      on_time_rate: completedOwned.length ? Math.round(onTime / completedOwned.length * 1000) / 10 : null,
      avg_delay_days: delays.length ? round1(delays.reduce((s, x) => s + x, 0) / delays.length) : 0,
      critical_completed: completedOwned.filter(t => schedule.get(t.id)?.critical).length,
      open_issues: openIssues,
      rejected_hours_count: rejected.count,
      rejected_hours: round1(rejected.hours),
      remaining_hours: round1(remaining),
      capacity_10d: round1(capacity),
      utilization: capacity ? Math.round(remaining / capacity * 100) : 0
    }
  }).filter(Boolean)

  rows.sort((a, b) => b.completed_weight - a.completed_weight || b.approved_hours - a.approved_hours)

  const totalHours = round1(rows.reduce((s, r) => s + r.approved_hours, 0))
  const totalCompleted = rows.reduce((s, r) => s + r.completed_tasks, 0)
  const totalOnTime = rows.reduce((s, r) => s + r.on_time_count, 0)
  const totalOpenIssues = rows.reduce((s, r) => s + r.open_issues, 0)
  const avgUtilization = rows.length ? Math.round(rows.reduce((s, r) => s + r.utilization, 0) / rows.length) : 0

  res.json({
    project: { id: project.id, name: project.name, start_date: project.start_date, end_date: project.end_date },
    period,
    summary: {
      members: rows.length,
      approved_hours: totalHours,
      completed_tasks: totalCompleted,
      on_time_rate: totalCompleted ? Math.round(totalOnTime / totalCompleted * 1000) / 10 : null,
      open_issues: totalOpenIssues,
      avg_utilization: avgUtilization
    },
    members: rows,
    note: '工时与任务只统计系统内可追踪的工作，不包含会议、支援、救火等；交付权重按任务负责人统计，参与人通过工时与负荷体现。请结合实际情况使用，不建议直接用于奖惩。'
  })
})

export default router
