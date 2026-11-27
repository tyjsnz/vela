import { Router } from 'express'
import { auth } from '../auth.js'
import { visibleProjectIds } from '../permissions.js'

const router = Router()
router.use(auth())

const LIMIT = { project: 6, task: 8, document: 6, issue: 6 }

function inIds(ids) {
  if (ids === null) return { sql: '', params: [] }
  if (!ids.length) return { sql: ' AND 1=0', params: [] }
  return { sql: ` AND 1=1 AND id IN (${ids.map(() => '?').join(',')})`, params: ids }
}

/** 全局搜索：项目 / 任务 / 文档 / 问题（按项目可见性过滤） */
router.get('/', (req, res) => {
  const db = req.app.locals.db
  const q = String(req.query.q || '').trim()
  if (q.length < 1) return res.json({ q, projects: [], tasks: [], documents: [], issues: [], total: 0 })
  if (q.length > 50) return res.status(400).json({ message: '搜索关键词过长' })
  const like = `%${q.replace(/[%_]/g, '')}%`
  const ids = visibleProjectIds(db, req.user)
  const scopeP = inIds(ids)
  const scopePT = ids === null
    ? { sql: '', params: [] }
    : (ids.length ? { sql: ` AND p.id IN (${ids.map(() => '?').join(',')})`, params: ids } : { sql: ' AND 1=0', params: [] })

  const projects = db.prepare(`
    SELECT id, name, code, status, visibility, owner_id
    FROM projects WHERE deleted_at IS NULL AND (name LIKE ? OR code LIKE ? OR description LIKE ?)
    ${ids === null ? '' : (ids.length ? `AND id IN (${ids.map(() => '?').join(',')})` : 'AND 1=0')}
    ORDER BY CASE WHEN name LIKE ? THEN 0 ELSE 1 END, id DESC LIMIT ?
  `).all(like, like, like, ...scopeP.params, `${q}%`, LIMIT.project)

  const tasks = db.prepare(`
    SELECT t.id, t.name, t.status, t.progress, t.end_date, t.owner_id, p.id project_id, p.name project_name,
           u.name owner_name
    FROM tasks t JOIN projects p ON p.id = t.project_id LEFT JOIN users u ON u.id = t.owner_id
    WHERE p.deleted_at IS NULL AND (t.name LIKE ? OR t.description LIKE ?)
    ${scopePT.sql}
    ORDER BY CASE WHEN t.name LIKE ? THEN 0 ELSE 1 END, t.end_date, t.id DESC LIMIT ?
  `).all(like, like, ...scopePT.params, `${q}%`, LIMIT.task)

  const documents = db.prepare(`
    SELECT d.id, d.title, d.category, d.updated_at, p.id project_id, p.name project_name
    FROM documents d JOIN projects p ON p.id = d.project_id
    WHERE d.deleted_at IS NULL AND p.deleted_at IS NULL AND (d.title LIKE ? OR d.description LIKE ?)
    ${scopePT.sql}
    ORDER BY CASE WHEN d.title LIKE ? THEN 0 ELSE 1 END, d.updated_at DESC LIMIT ?
  `).all(like, like, ...scopePT.params, `${q}%`, LIMIT.document)

  const issues = db.prepare(`
    SELECT i.id, i.content, i.impact, i.status, i.created_at,
           t.id task_id, t.name task_name, p.id project_id, p.name project_name
    FROM task_issues i JOIN tasks t ON t.id = i.task_id JOIN projects p ON p.id = t.project_id
    WHERE p.deleted_at IS NULL AND (i.content LIKE ? OR i.impact LIKE ?)
    ${scopePT.sql}
    ORDER BY CASE i.status WHEN 'open' THEN 0 ELSE 1 END, i.id DESC LIMIT ?
  `).all(like, like, ...scopePT.params, LIMIT.issue)

  res.json({
    q,
    projects,
    tasks,
    documents,
    issues,
    total: projects.length + tasks.length + documents.length + issues.length
  })
})

export default router
