import { Router } from 'express'
import { auth } from '../auth.js'
import { canViewProject, canManageProject } from '../permissions.js'

const router = Router()
router.use(auth())

function projectOf(db, id) {
  return db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
}
function viewOf(db, id) {
  return db.prepare('SELECT * FROM project_views WHERE id = ?').get(id)
}
function parse(row) {
  let config = {}
  try { config = JSON.parse(row.config_json || '{}') } catch { config = {} }
  return { ...row, config, is_shared: !!row.is_shared }
}

/** 项目视图：个人视图 + 共享视图 */
router.get('/projects/:projectId/views', (req, res) => {
  const db = req.app.locals.db
  const project = projectOf(db, req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canViewProject(db, req.user, project)) return res.status(403).json({ message: '无权访问该项目' })
  const rows = db.prepare(`
    SELECT v.*, u.name user_name FROM project_views v JOIN users u ON u.id = v.user_id
    WHERE v.project_id = ? AND (v.user_id = ? OR v.is_shared = 1)
    ORDER BY v.is_shared DESC, v.updated_at DESC, v.id DESC
  `).all(project.id, req.user.id)
  res.json(rows.map(parse))
})

/** 保存视图（同名覆盖） */
router.post('/projects/:projectId/views', (req, res) => {
  const db = req.app.locals.db
  const project = projectOf(db, req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canViewProject(db, req.user, project)) return res.status(403).json({ message: '无权访问该项目' })
  const name = String(req.body?.name || '').trim().slice(0, 30)
  if (!name) return res.status(400).json({ message: '视图名称不能为空' })
  const config = req.body?.config && typeof req.body.config === 'object' ? req.body.config : {}
  const configJson = JSON.stringify(config)
  if (configJson.length > 4000) return res.status(400).json({ message: '视图配置过大' })
  const shared = req.body?.shared && canManageProject(db, req.user, project) ? 1 : 0

  const count = db.prepare('SELECT COUNT(*) c FROM project_views WHERE project_id = ? AND user_id = ?').get(project.id, req.user.id).c
  const exists = db.prepare('SELECT id FROM project_views WHERE project_id = ? AND user_id = ? AND name = ?').get(project.id, req.user.id, name)
  if (!exists && count >= 30) return res.status(400).json({ message: '个人视图最多保存 30 个' })

  if (exists) {
    db.prepare('UPDATE project_views SET config_json = ?, is_shared = ?, updated_at = datetime(\'now\',\'localtime\') WHERE id = ?')
      .run(configJson, shared, exists.id)
    return res.json({ message: '视图已更新', id: exists.id })
  }
  const info = db.prepare('INSERT INTO project_views (project_id, user_id, name, config_json, is_shared) VALUES (?,?,?,?,?)')
    .run(project.id, req.user.id, name, configJson, shared)
  res.json({ message: '视图已保存', id: info.lastInsertRowid })
})

router.put('/views/:id', (req, res) => {
  const db = req.app.locals.db
  const row = viewOf(db, req.params.id)
  if (!row) return res.status(404).json({ message: '视图不存在' })
  const project = projectOf(db, row.project_id)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (row.user_id !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ message: '只能修改自己的视图' })
  const name = req.body?.name === undefined ? row.name : String(req.body.name).trim().slice(0, 30)
  if (!name) return res.status(400).json({ message: '视图名称不能为空' })
  const config = req.body?.config && typeof req.body.config === 'object' ? req.body.config : (() => { try { return JSON.parse(row.config_json) } catch { return {} } })()
  const configJson = JSON.stringify(config)
  if (configJson.length > 4000) return res.status(400).json({ message: '视图配置过大' })
  const shared = req.body?.shared === undefined ? row.is_shared : (req.body.shared && canManageProject(db, req.user, project) ? 1 : 0)
  db.prepare('UPDATE project_views SET name = ?, config_json = ?, is_shared = ?, updated_at = datetime(\'now\',\'localtime\') WHERE id = ?')
    .run(name, configJson, shared, row.id)
  res.json({ message: '视图已更新' })
})

router.delete('/views/:id', (req, res) => {
  const db = req.app.locals.db
  const row = viewOf(db, req.params.id)
  if (!row) return res.status(404).json({ message: '视图不存在' })
  if (row.user_id !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ message: '只能删除自己的视图' })
  db.prepare('DELETE FROM project_views WHERE id = ?').run(row.id)
  res.json({ message: '视图已删除' })
})

export default router
