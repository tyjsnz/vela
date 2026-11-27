import { Router } from 'express'
import { auth } from '../auth.js'
import { visibleProjectIds } from '../permissions.js'
import { today, addDays } from '../utils.js'

const router = Router()
router.use(auth())

/** 跨项目工作台：待我验收 / 待审工时 / 我的逾期 / 今日未上报 */
router.get('/', (req, res) => {
  const db = req.app.locals.db
  const user = req.user
  const isAdmin = user.role === 'admin'
  const ids = visibleProjectIds(db, user)
  const activeProjects = db.prepare(`
    SELECT id, name, owner_id FROM projects
    WHERE deleted_at IS NULL AND archived_at IS NULL AND status != 'completed'
  `).all().filter(p => ids === null || ids.includes(p.id))
  const activeIds = activeProjects.map(p => p.id)
  const projectScope = activeIds.length
    ? `AND p.id IN (${activeIds.map(() => '?').join(',')})`
    : 'AND 1=0'
  const approverScope = isAdmin ? '' : 'AND p.owner_id = ?'
  const approverParams = isAdmin ? [] : [user.id]
  const baseParams = activeIds.length ? [...activeIds, ...approverParams] : (isAdmin ? [] : [user.id])

  // 待我验收：管理员全部；负责人仅自己项目
  const reviewRows = activeIds.length || isAdmin
    ? db.prepare(`
        SELECT t.id, t.name, t.end_date, t.progress, t.review_state, t.owner_id,
               p.id project_id, p.name project_name, u.name owner_name
        FROM tasks t JOIN projects p ON p.id = t.project_id LEFT JOIN users u ON u.id = t.owner_id
        WHERE t.review_state = 'pending' AND p.deleted_at IS NULL AND p.archived_at IS NULL
          AND p.status != 'completed' ${projectScope} ${approverScope}
        ORDER BY t.end_date, t.id DESC LIMIT 50
      `).all(...baseParams)
    : []

  // 待我审批工时（按项目汇总）
  const timesheetRows = activeIds.length || isAdmin
    ? db.prepare(`
        SELECT p.id project_id, p.name project_name, COUNT(*) count, ROUND(SUM(l.hours),1) hours,
               ROUND(SUM(l.hours * COALESCE(u.hourly_rate,0)),2) cost
        FROM daily_logs l JOIN tasks t ON t.id = l.task_id JOIN projects p ON p.id = t.project_id
        LEFT JOIN users u ON u.id = l.user_id
        WHERE l.approval = 'pending' AND p.deleted_at IS NULL AND p.archived_at IS NULL
          AND p.status != 'completed' ${projectScope} ${approverScope}
        GROUP BY p.id ORDER BY count DESC LIMIT 20
      `).all(...baseParams)
    : []

  const mine = (extra = '') => `
    t.progress < 100 AND p.deleted_at IS NULL AND p.archived_at IS NULL AND p.status != 'completed'
    AND (t.owner_id = ? OR EXISTS (SELECT 1 FROM task_members tm WHERE tm.task_id = t.id AND tm.user_id = ?))
    ${extra}
  `
  const overdueRows = db.prepare(`
    SELECT t.id, t.name, t.end_date, t.progress, t.status, t.owner_id,
           p.id project_id, p.name project_name, u.name owner_name
    FROM tasks t JOIN projects p ON p.id = t.project_id LEFT JOIN users u ON u.id = t.owner_id
    WHERE ${mine('AND t.end_date < ?')}
    ORDER BY t.end_date, t.id DESC LIMIT 50
  `).all(user.id, user.id, today())

  const unreportedRows = db.prepare(`
    SELECT t.id, t.name, t.end_date, t.progress, t.status, t.owner_id,
           p.id project_id, p.name project_name, u.name owner_name
    FROM tasks t JOIN projects p ON p.id = t.project_id LEFT JOIN users u ON u.id = t.owner_id
    WHERE ${mine("AND t.review_state != 'pending'")}
      AND NOT EXISTS (SELECT 1 FROM daily_logs l WHERE l.task_id = t.id AND l.user_id = ? AND l.date = ?)
    ORDER BY t.end_date, t.id DESC LIMIT 50
  `).all(user.id, user.id, user.id, today())

  const dueSoonRows = db.prepare(`
    SELECT t.id, t.name, t.end_date, t.progress, t.status, t.owner_id,
           p.id project_id, p.name project_name, u.name owner_name
    FROM tasks t JOIN projects p ON p.id = t.project_id LEFT JOIN users u ON u.id = t.owner_id
    WHERE ${mine('AND t.end_date >= ? AND t.end_date <= ?')}
    ORDER BY t.end_date, t.id DESC LIMIT 30
  `).all(user.id, user.id, today(), addDays(today(), 7))

  const daysOverdue = d => {
    const a = new Date(String(d) + 'T00:00:00')
    const b = new Date(today() + 'T00:00:00')
    return Math.max(0, Math.round((b - a) / 86400000))
  }

  res.json({
    summary: {
      pending_review: reviewRows.length,
      pending_timesheets: timesheetRows.reduce((s, r) => s + r.count, 0),
      pending_timesheet_projects: timesheetRows.length,
      my_overdue: overdueRows.length,
      unreported_today: unreportedRows.length,
      due_soon: dueSoonRows.length
    },
    pending_review: reviewRows,
    pending_timesheets: timesheetRows,
    my_overdue: overdueRows.map(t => ({ ...t, days_overdue: daysOverdue(t.end_date) })),
    unreported_today: unreportedRows,
    due_soon: dueSoonRows,
    date: today()
  })
})

export default router
