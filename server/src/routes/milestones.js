import { Router } from 'express'
import { auth } from '../auth.js'
import { canViewProject, canManageProject } from '../permissions.js'
import { rejectIfReadOnly } from '../lifecycle.js'
import { logActivity } from '../activity.js'
import { logAudit } from '../audit.js'
import { today, daysBetween } from '../utils.js'

const router = Router()
router.use(auth())

function projectOf(db, id) {
  return db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
}

function listFor(db, project) {
  const rows = db.prepare(`
    SELECT m.*, u.name owner_name, u.color owner_color, c.name creator_name
    FROM milestones m
    LEFT JOIN users u ON u.id = m.owner_id
    LEFT JOIN users c ON c.id = m.created_by
    WHERE m.project_id = ? ORDER BY m.due_date, m.sort_order, m.id
  `).all(project.id)
  const taskStmt = db.prepare(`
    SELECT t.id, t.name, t.progress, t.status, t.end_date, t.owner_id, u.name owner_name
    FROM tasks t LEFT JOIN users u ON u.id = t.owner_id
    WHERE t.milestone_id = ? ORDER BY t.end_date, t.id
  `)
  return rows.map(m => {
    const tasks = taskStmt.all(m.id)
    const done = tasks.filter(t => t.progress >= 100).length
    const avg = tasks.length ? Math.round(tasks.reduce((s, t) => s + t.progress, 0) / tasks.length) : 0
    const overdue = m.status === 'pending' && m.due_date < today()
    return {
      ...m,
      tasks,
      task_count: tasks.length,
      done_count: done,
      progress: tasks.length ? Math.round(tasks.reduce((s, t) => s + t.progress, 0) / tasks.length) : (m.status === 'achieved' ? 100 : 0),
      avg_progress: avg,
      overdue,
      days_left: daysBetween(today(), m.due_date)
    }
  })
}

router.get('/projects/:projectId/milestones', (req, res) => {
  const db = req.app.locals.db
  const project = projectOf(db, req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canViewProject(db, req.user, project)) return res.status(403).json({ message: '无权访问该项目' })
  res.json(listFor(db, project))
})

router.post('/projects/:projectId/milestones', (req, res) => {
  const db = req.app.locals.db
  const project = projectOf(db, req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canManageProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目负责人/编辑者可管理里程碑' })
  if (rejectIfReadOnly(project, res)) return
  const name = String(req.body?.name || '').trim().slice(0, 60)
  const due = String(req.body?.due_date || '').trim()
  if (!name) return res.status(400).json({ message: '里程碑名称不能为空' })
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return res.status(400).json({ message: '请选择里程碑日期' })
  const ownerId = req.body?.owner_id ? Number(req.body.owner_id) : null
  if (ownerId && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(ownerId)) return res.status(400).json({ message: '负责人不存在' })
  const sort = db.prepare('SELECT COALESCE(MAX(sort_order),0)+1 s FROM milestones WHERE project_id = ?').get(project.id).s
  const info = db.prepare(`
    INSERT INTO milestones (project_id, name, description, due_date, owner_id, created_by, sort_order)
    VALUES (?,?,?,?,?,?,?)
  `).run(project.id, name, String(req.body?.description || '').slice(0, 500), due, ownerId, req.user.id, sort)
  logActivity(db, { project_id: project.id, user_id: req.user.id, action: 'milestone.create', detail: `新建里程碑「${name}」（${due}）` })
  logAudit(db, req, 'milestone.create', { target_type: 'project', target_id: project.id, detail: `新建里程碑「${name}」`, after: { name, due_date: due, owner_id: ownerId } })
  res.json({ id: info.lastInsertRowid })
})

router.put('/milestones/:id', (req, res) => {
  const db = req.app.locals.db
  const m = db.prepare('SELECT * FROM milestones WHERE id = ?').get(req.params.id)
  if (!m) return res.status(404).json({ message: '里程碑不存在' })
  const project = projectOf(db, m.project_id)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canManageProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目负责人/编辑者可管理里程碑' })
  if (rejectIfReadOnly(project, res)) return
  const name = req.body?.name === undefined ? m.name : String(req.body.name).trim().slice(0, 60)
  if (!name) return res.status(400).json({ message: '里程碑名称不能为空' })
  const due = req.body?.due_date === undefined ? m.due_date : String(req.body.due_date).trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return res.status(400).json({ message: '请选择里程碑日期' })
  const ownerId = req.body?.owner_id === undefined ? m.owner_id : (req.body.owner_id ? Number(req.body.owner_id) : null)
  if (ownerId && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(ownerId)) return res.status(400).json({ message: '负责人不存在' })
  const status = req.body?.status === undefined ? m.status : req.body.status
  if (!['pending', 'achieved'].includes(status)) return res.status(400).json({ message: '状态不合法' })
  const achievedAt = status === 'achieved' ? (m.achieved_at || new Date().toISOString().slice(0, 19).replace('T', ' ')) : null
  db.prepare(`
    UPDATE milestones SET name = ?, description = ?, due_date = ?, owner_id = ?, status = ?, achieved_at = ?,
      updated_at = datetime('now','localtime') WHERE id = ?
  `).run(
    name, req.body?.description === undefined ? m.description : String(req.body.description).slice(0, 500),
    due, ownerId, status, achievedAt, m.id
  )
  logActivity(db, {
    project_id: project.id, user_id: req.user.id,
    action: status === 'achieved' && m.status !== 'achieved' ? 'milestone.achieve' : 'milestone.update',
    detail: `${status === 'achieved' && m.status !== 'achieved' ? '达成' : '更新'}里程碑「${name}」`
  })
  logAudit(db, req, 'milestone.update', {
    target_type: 'project', target_id: project.id, detail: `更新里程碑「${name}」`,
    before: { name: m.name, due_date: m.due_date, status: m.status, owner_id: m.owner_id },
    after: { name, due_date: due, status, owner_id: ownerId }
  })
  res.json({ message: status === 'achieved' && m.status !== 'achieved' ? '里程碑已达成' : '已保存' })
})

router.delete('/milestones/:id', (req, res) => {
  const db = req.app.locals.db
  const m = db.prepare('SELECT * FROM milestones WHERE id = ?').get(req.params.id)
  if (!m) return res.status(404).json({ message: '里程碑不存在' })
  const project = projectOf(db, m.project_id)
  if (!canManageProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目负责人/编辑者可管理里程碑' })
  if (rejectIfReadOnly(project, res)) return
  db.prepare('UPDATE tasks SET milestone_id = NULL WHERE milestone_id = ?').run(m.id)
  db.prepare('DELETE FROM milestones WHERE id = ?').run(m.id)
  logActivity(db, { project_id: project.id, user_id: req.user.id, action: 'milestone.delete', detail: `删除里程碑「${m.name}」` })
  logAudit(db, req, 'milestone.delete', { target_type: 'project', target_id: project.id, detail: `删除里程碑「${m.name}」`, before: { name: m.name, due_date: m.due_date } })
  res.json({ message: '里程碑已删除（关联任务保留）' })
})

export default router
