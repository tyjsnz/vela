import { Router } from 'express'
import { auth, managerOrAdmin } from '../auth.js'
import { canViewProject, canManageProject, visibleProjectIds, usersInTenant } from '../permissions.js'
import { rejectIfReadOnly } from '../lifecycle.js'
import { logActivity } from '../activity.js'
import { logAudit } from '../audit.js'

const router = Router()
router.use(auth())

const STATUSES = ['draft', 'approved', 'in_progress', 'done', 'rejected']
const PRIORITIES = ['high', 'medium', 'low']

function projectOf(db, id) {
  return db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
}

function listFor(db, project) {
  const rows = db.prepare(`
    SELECT r.*, u.name owner_name, u.color owner_color, c.name creator_name
    FROM requirements r
    LEFT JOIN users u ON u.id = r.owner_id
    LEFT JOIN users c ON c.id = r.created_by
    WHERE r.project_id = ? ORDER BY CASE r.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, r.id DESC
  `).all(project.id)
  const taskStmt = db.prepare(`
    SELECT t.id, t.name, t.progress, t.status, t.end_date, t.owner_id, u.name owner_name
    FROM tasks t LEFT JOIN users u ON u.id = t.owner_id
    WHERE t.requirement_id = ? ORDER BY t.sort_order, t.id
  `)
  return rows.map(r => {
    const tasks = taskStmt.all(r.id)
    const done = tasks.filter(t => t.progress >= 100).length
    return {
      ...r,
      tasks,
      task_count: tasks.length,
      done_count: done,
      progress: tasks.length ? Math.round(tasks.reduce((s, t) => s + t.progress, 0) / tasks.length) : (r.status === 'done' ? 100 : 0)
    }
  })
}

/** 跨项目需求池 / 优先级矩阵（管理员、项目经理） */
router.get('/requirements/pool', managerOrAdmin, (req, res) => {
  const db = req.app.locals.db
  const ids = visibleProjectIds(db, req.user)
  const projects = db.prepare(`
    SELECT p.id, p.name, p.code, p.visibility, p.owner_id, u.name owner_name
    FROM projects p LEFT JOIN users u ON u.id = p.owner_id
    WHERE p.deleted_at IS NULL ORDER BY p.name
  `).all().filter(p => ids === null || ids.includes(p.id))
  const projectMap = new Map(projects.map(p => [p.id, p]))
  let rows = db.prepare(`
    SELECT r.*, p.name project_name, p.code project_code,
           u.name owner_name, u.color owner_color, c.name creator_name
    FROM requirements r
    JOIN projects p ON p.id = r.project_id
    LEFT JOIN users u ON u.id = r.owner_id
    LEFT JOIN users c ON c.id = r.created_by
    WHERE p.deleted_at IS NULL
    ORDER BY CASE r.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, r.id DESC
  `).all().filter(r => projectMap.has(r.project_id))

  const status = req.query.status
  const priority = req.query.priority
  const projectId = req.query.project_id ? Number(req.query.project_id) : null
  const ownerId = req.query.owner_id ? Number(req.query.owner_id) : null
  const q = String(req.query.q || '').trim().toLowerCase()
  if (status) rows = rows.filter(r => r.status === status)
  if (priority) rows = rows.filter(r => r.priority === priority)
  if (projectId) rows = rows.filter(r => r.project_id === projectId)
  if (ownerId) rows = rows.filter(r => r.owner_id === ownerId)
  if (q) rows = rows.filter(r => r.title.toLowerCase().includes(q) || String(r.description).toLowerCase().includes(q))

  const taskStmt = db.prepare(`
    SELECT id, name, progress, status, owner_id, end_date FROM tasks WHERE requirement_id = ? ORDER BY sort_order, id
  `)
  const list = rows.map(r => {
    const tasks = taskStmt.all(r.id)
    const done = tasks.filter(t => t.progress >= 100).length
    return {
      ...r,
      tasks,
      task_count: tasks.length,
      done_count: done,
      progress: tasks.length ? Math.round(tasks.reduce((s, t) => s + t.progress, 0) / tasks.length) : (r.status === 'done' ? 100 : 0)
    }
  })

  // 用可见项目统计
  const visibleReq = db.prepare(`
    SELECT r.status, r.priority, r.owner_id, r.project_id FROM requirements r
    WHERE r.project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)
  `).all().filter(r => projectMap.has(r.project_id))
  const byStatus = { draft: 0, approved: 0, in_progress: 0, done: 0, rejected: 0 }
  const byPriority = { high: 0, medium: 0, low: 0 }
  const matrix = {
    high: { draft: 0, approved: 0, in_progress: 0, done: 0, rejected: 0 },
    medium: { draft: 0, approved: 0, in_progress: 0, done: 0, rejected: 0 },
    low: { draft: 0, approved: 0, in_progress: 0, done: 0, rejected: 0 }
  }
  visibleReq.forEach(r => {
    byStatus[r.status] = (byStatus[r.status] || 0) + 1
    byPriority[r.priority] = (byPriority[r.priority] || 0) + 1
    matrix[r.priority][r.status]++
  })

  res.json({
    list,
    projects,
    summary: {
      total: visibleReq.length,
      by_status: byStatus,
      by_priority: byPriority,
      unassigned: visibleReq.filter(r => !r.owner_id).length,
      avg_progress: list.length ? Math.round(list.reduce((s, r) => s + r.progress, 0) / list.length) : 0
    },
    matrix,
    owners: db.prepare('SELECT id, name, color FROM users ORDER BY id').all()
  })
})

router.get('/projects/:projectId/requirements', (req, res) => {
  const db = req.app.locals.db
  const project = projectOf(db, req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canViewProject(db, req.user, project)) return res.status(403).json({ message: '无权访问该项目' })
  res.json(listFor(db, project))
})

router.post('/projects/:projectId/requirements', (req, res) => {
  const db = req.app.locals.db
  const project = projectOf(db, req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canManageProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目负责人/编辑者可管理需求' })
  if (rejectIfReadOnly(project, res)) return
  const title = String(req.body?.title || '').trim().slice(0, 100)
  if (!title) return res.status(400).json({ message: '需求标题不能为空' })
  const status = req.body?.status || 'draft'
  if (!STATUSES.includes(status)) return res.status(400).json({ message: '需求状态不合法' })
  const priority = req.body?.priority || 'medium'
  if (!PRIORITIES.includes(priority)) return res.status(400).json({ message: '优先级不合法' })
  const ownerId = req.body?.owner_id ? Number(req.body.owner_id) : null
  if (ownerId && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(ownerId)) return res.status(400).json({ message: '负责人不存在' })
  const info = db.prepare(`
    INSERT INTO requirements (project_id, title, description, status, priority, owner_id, source, created_by)
    VALUES (?,?,?,?,?,?,?,?)
  `).run(project.id, title, String(req.body?.description || '').slice(0, 2000), status, priority, ownerId, String(req.body?.source || '').slice(0, 100), req.user.id)
  logActivity(db, { project_id: project.id, user_id: req.user.id, action: 'requirement.create', detail: `新增需求「${title}」` })
  logAudit(db, req, 'requirement.create', { target_type: 'project', target_id: project.id, detail: `新增需求「${title}」`, after: { title, status, priority, owner_id: ownerId } })
  res.json({ id: info.lastInsertRowid })
})

router.put('/requirements/:id', (req, res) => {
  const db = req.app.locals.db
  const r = db.prepare('SELECT * FROM requirements WHERE id = ?').get(req.params.id)
  if (!r) return res.status(404).json({ message: '需求不存在' })
  const project = projectOf(db, r.project_id)
  if (!canManageProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目负责人/编辑者可管理需求' })
  if (rejectIfReadOnly(project, res)) return
  const title = req.body?.title === undefined ? r.title : String(req.body.title).trim().slice(0, 100)
  if (!title) return res.status(400).json({ message: '需求标题不能为空' })
  const status = req.body?.status === undefined ? r.status : req.body.status
  if (!STATUSES.includes(status)) return res.status(400).json({ message: '需求状态不合法' })
  const priority = req.body?.priority === undefined ? r.priority : req.body.priority
  if (!PRIORITIES.includes(priority)) return res.status(400).json({ message: '优先级不合法' })
  const ownerId = req.body?.owner_id === undefined ? r.owner_id : (req.body.owner_id ? Number(req.body.owner_id) : null)
  if (ownerId && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(ownerId)) return res.status(400).json({ message: '负责人不存在' })
  db.prepare(`
    UPDATE requirements SET title = ?, description = ?, status = ?, priority = ?, owner_id = ?, source = ?,
      updated_at = datetime('now','localtime') WHERE id = ?
  `).run(
    title, req.body?.description === undefined ? r.description : String(req.body.description).slice(0, 2000),
    status, priority, ownerId,
    req.body?.source === undefined ? r.source : String(req.body.source).slice(0, 100), r.id
  )
  logActivity(db, { project_id: project.id, user_id: req.user.id, action: 'requirement.update', detail: `更新需求「${title}」` })
  logAudit(db, req, 'requirement.update', {
    target_type: 'project', target_id: project.id, detail: `更新需求「${title}」`,
    before: { title: r.title, status: r.status, priority: r.priority, owner_id: r.owner_id },
    after: { title, status, priority, owner_id: ownerId }
  })
  res.json({ message: '需求已更新' })
})

router.delete('/requirements/:id', (req, res) => {
  const db = req.app.locals.db
  const r = db.prepare('SELECT * FROM requirements WHERE id = ?').get(req.params.id)
  if (!r) return res.status(404).json({ message: '需求不存在' })
  const project = projectOf(db, r.project_id)
  if (!canManageProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目负责人/编辑者可管理需求' })
  if (rejectIfReadOnly(project, res)) return
  db.prepare('UPDATE tasks SET requirement_id = NULL WHERE requirement_id = ?').run(r.id)
  db.prepare('DELETE FROM requirements WHERE id = ?').run(r.id)
  logActivity(db, { project_id: project.id, user_id: req.user.id, action: 'requirement.delete', detail: `删除需求「${r.title}」` })
  logAudit(db, req, 'requirement.delete', { target_type: 'project', target_id: project.id, detail: `删除需求「${r.title}」`, before: { title: r.title } })
  res.json({ message: '需求已删除（关联任务保留）' })
})

export default router
