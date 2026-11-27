import { Router } from 'express'
import { auth } from '../auth.js'
import { durationDays, today, addDays } from '../utils.js'
import { progressAtDate, buildTaskTree, calcLeafProgress, suggestedDailyHours } from '../progress.js'
import { computeSchedule } from '../schedule.js'

const router = Router()
router.use(auth())

/** 我的任务：含在项目中的占比与对整体进度的影响 */
router.get('/tasks', (req, res) => {
  const db = req.app.locals.db
  const uid = req.user.id
  const rows = db.prepare(`
    SELECT t.*, p.name project_name, p.id project_id, p.status project_status, p.start_date p_start, p.end_date p_end,
           u.name owner_name, u.color owner_color
    FROM tasks t
    JOIN projects p ON p.id = t.project_id
    LEFT JOIN users u ON u.id = t.owner_id
    WHERE (t.owner_id = ?
       OR t.id IN (SELECT task_id FROM task_members WHERE user_id = ?)
       OR t.id IN (SELECT id FROM tasks WHERE project_id IN (SELECT id FROM projects WHERE owner_id = ?)))
      AND p.deleted_at IS NULL AND p.archived_at IS NULL AND p.status != 'completed'
    ORDER BY t.end_date
  `).all(uid, uid, uid)

  // 只保留我作为负责人或参与人的任务（项目经理额外看到自己项目的全部）
  const involved = new Set()
  db.prepare('SELECT task_id FROM task_members WHERE user_id = ?').all(uid).forEach(r => involved.add(r.task_id))
  db.prepare('SELECT id FROM tasks WHERE owner_id = ?').all(uid).forEach(r => involved.add(r.id))
  const isManager = ['admin', 'manager'].includes(req.user.role)
  const mine = rows.filter(t => involved.has(t.id) || (isManager && t.owner_id === uid))

  const projects = db.prepare(`
    SELECT id, name, status, start_date, end_date, owner_id FROM projects
    WHERE deleted_at IS NULL AND archived_at IS NULL AND status != 'completed'
  `).all()
  const result = projects.map(p => {
    const tasks = db.prepare('SELECT * FROM tasks WHERE project_id = ?').all(p.id)
    // 叶子任务进度以工时为准
    const hourRows = db.prepare(`
      SELECT task_id, SUM(hours) h FROM daily_logs
      WHERE task_id IN (SELECT id FROM tasks WHERE project_id = ?)
        AND COALESCE(approval, 'approved') != 'rejected' GROUP BY task_id
    `).all(p.id)
    const hoursMap = new Map(hourRows.map(r => [r.task_id, r.h]))
    const parentIds = new Set(tasks.map(t => t.parent_id).filter(Boolean))
    tasks.forEach(t => {
      if (!parentIds.has(t.id)) t.progress = calcLeafProgress(hoursMap.get(t.id) || 0, t.estimate_hours, t.review_state)
    })
    const tree = buildTaskTree(tasks)
    const { schedule } = computeSchedule(tasks)
    const byId = new Map()
    const walk = ns => ns.forEach(n => { byId.set(n.id, n); walk(n.children) })
    walk(tree)
    const total = tree.reduce((s, t) => s + t.weight, 0) || 1
    const projectProgressValue = Math.round(tree.reduce((s, t) => s + t.weight * t.progress, 0) / total * 10) / 10

    const myTasks = mine.filter(t => t.project_id === p.id).map(t => {
      const node = byId.get(t.id) || { weight: durationDays(t.start_date, t.end_date), progress: t.progress, is_leaf: true, parent_id: t.parent_id }
      const share = node.weight / total
      return {
        ...t,
        progress: node.progress,
        status: node.progress >= 100 ? 'done' : t.status,
        is_leaf: node.is_leaf,
        weight_share: Math.round(share * 1000) / 10,
        contribution: Math.round(share * node.progress * 10) / 10,
        potential: Math.round(share * (100 - node.progress) * 10) / 10,
        overdue: node.progress < 100 && t.end_date < today(),
        critical: schedule.get(t.id)?.critical ?? false,
        float_days: schedule.get(t.id)?.float_days ?? null,
        total_hours: Math.round((hoursMap.get(t.id) || 0) * 10) / 10,
        today_hours: Math.round(db.prepare("SELECT COALESCE(SUM(hours),0) h FROM daily_logs WHERE task_id = ? AND date = ? AND COALESCE(approval,'approved') != 'rejected'").get(t.id, today()).h * 10) / 10,
        suggested_hours: node.is_leaf ? suggestedDailyHours(db, { ...t, estimate_hours: node.estimate_hours }) : 0,
        members: db.prepare(`
          SELECT u.id, u.name, u.color FROM task_members tm JOIN users u ON u.id = tm.user_id WHERE tm.task_id = ?
        `).all(t.id),
        open_issues: db.prepare("SELECT COUNT(*) c FROM task_issues WHERE task_id = ? AND status IN ('open','in_progress')").get(t.id).c
      }
    })

    // 汇总时只统计"最顶层"的我的任务，避免父子任务重复计入
    const myIds = new Set(myTasks.map(t => t.id))
    const hasAncestorInSet = id => {
      let n = byId.get(id)
      let guard = 0
      while (n && n.parent_id && guard++ < 20) {
        if (myIds.has(n.parent_id)) return true
        n = byId.get(n.parent_id)
      }
      return false
    }
    const topTasks = myTasks.filter(t => !hasAncestorInSet(t.id))
    const myWeight = topTasks.reduce((s, t) => s + (byId.get(t.id)?.weight || 0), 0)
    const contribution = Math.round(topTasks.reduce((s, t) => s + t.contribution, 0) * 10) / 10
    const potential = Math.round(topTasks.reduce((s, t) => s + t.potential, 0) * 10) / 10
    return {
      project: p,
      progress: projectProgressValue,
      reported_progress: progressAtDate(db, p.id, today()),
      my_tasks: myTasks,
      my_weight: myWeight,
      my_weight_share: Math.round((myWeight / total) * 1000) / 10,
      my_contribution: contribution,
      my_potential: potential
    }
  }).filter(x => x.my_tasks.length)

  res.json(result)
})

/** 我的今日上报情况 */
router.get('/daily/me', (req, res) => {
  const db = req.app.locals.db
  const date = req.query.date || today()
  const rows = db.prepare(`
    SELECT l.*, t.name task_name, p.name project_name FROM daily_logs l
    JOIN tasks t ON t.id = l.task_id JOIN projects p ON p.id = t.project_id
    WHERE l.user_id = ? AND l.date = ? ORDER BY l.id DESC
  `).all(req.user.id, date)
  res.json(rows)
})

/** 全局每日汇总（管理员/项目经理） */
router.get('/daily/summary', (req, res) => {
  const db = req.app.locals.db
  const date = req.query.date || today()
  const prev = addDays(date, -1)
  const projects = db.prepare(`
    SELECT p.*, u.name owner_name, u.color owner_color FROM projects p
    LEFT JOIN users u ON u.id = p.owner_id
    WHERE p.deleted_at IS NULL AND p.archived_at IS NULL AND p.status != 'completed'
    ORDER BY p.end_date
  `).all()
  const visible = ['admin', 'manager'].includes(req.user.role)
    ? projects
    : projects.filter(p => db.prepare(`
        SELECT 1 FROM tasks t LEFT JOIN task_members tm ON tm.task_id = t.id
        WHERE t.project_id = ? AND (t.owner_id = ? OR tm.user_id = ?) LIMIT 1
      `).get(p.id, req.user.id, req.user.id))

  const items = visible.map(p => {
    const progress = progressAtDate(db, p.id, date)
    const prevProgress = progressAtDate(db, p.id, prev)
    const reports = db.prepare(`
      SELECT l.*, t.name task_name, u.name user_name, u.color user_color, u.id user_id
      FROM daily_logs l JOIN tasks t ON t.id = l.task_id JOIN users u ON u.id = l.user_id
      WHERE t.project_id = ? AND l.date = ?
    `).all(p.id, date)
    const overdue = db.prepare(`
      SELECT t.*, u.name owner_name FROM tasks t LEFT JOIN users u ON u.id = t.owner_id
      WHERE t.project_id = ? AND t.progress < 100 AND t.end_date < ?
        AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parent_id = t.id)
    `).all(p.id, date)
    const noReport = db.prepare(`
      SELECT DISTINCT t.id, t.name, u.name owner_name FROM tasks t
      LEFT JOIN users u ON u.id = t.owner_id
      WHERE t.project_id = ? AND t.progress < 100
        AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parent_id = t.id)
        AND NOT EXISTS (SELECT 1 FROM daily_logs l WHERE l.task_id = t.id AND l.date = ?)
        AND t.owner_id IS NOT NULL
    `).all(p.id, date)
    return {
      id: p.id, name: p.name, code: p.code, status: p.status, owner_name: p.owner_name, owner_color: p.owner_color,
      progress, prev_progress: prevProgress,
      delta: Math.round((progress - prevProgress) * 10) / 10,
      report_count: reports.length,
      reporter_count: new Set(reports.map(r => r.user_id)).size,
      hours: Math.round(reports.reduce((s, r) => s + (r.hours || 0), 0) * 10) / 10,
      reports, overdue, no_report: noReport,
      days_left: Math.round((new Date(p.end_date) - new Date(date)) / 86400000)
    }
  })

  const totalReports = db.prepare('SELECT COUNT(*) c FROM daily_logs WHERE date = ?').get(date).c
  const totalHours = Math.round(db.prepare("SELECT COALESCE(SUM(hours),0) h FROM daily_logs WHERE date = ? AND COALESCE(approval,'approved') != 'rejected'").get(date).h * 10) / 10
  const activeUsers = db.prepare(`
    SELECT COUNT(DISTINCT user_id) c FROM daily_logs WHERE date = ?
  `).get(date).c
  const userRows = db.prepare('SELECT COUNT(*) c FROM users').get().c

  res.json({
    date,
    items,
    summary: {
      total_projects: items.length,
      avg_progress: items.length ? Math.round(items.reduce((s, p) => s + p.progress, 0) / items.length * 10) / 10 : 0,
      avg_delta: items.length ? Math.round(items.reduce((s, p) => s + p.delta, 0) / items.length * 10) / 10 : 0,
      total_reports: totalReports,
      total_hours: totalHours,
      active_users: activeUsers,
      total_users: userRows,
      overdue_tasks: items.reduce((s, p) => s + p.overdue.length, 0),
      silent_tasks: items.reduce((s, p) => s + p.no_report.length, 0)
    }
  })
})

export default router
