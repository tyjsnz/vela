import { Router } from 'express'
import { auth } from '../auth.js'
import { canViewProject, canManageProject } from '../permissions.js'
import { logAudit } from '../audit.js'
import { getStatusFlow, saveStatusFlow, normalizeFlow } from '../status-flow.js'

const router = Router()
router.use(auth())

function projectOf(db, id) {
  return db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
}

/** 读取项目任务状态流配置（未配置时返回默认值，项目成员可读） */
router.get('/projects/:projectId/task-status-flow', (req, res) => {
  const db = req.app.locals.db
  const project = projectOf(db, req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canViewProject(db, req.user, project)) return res.status(403).json({ message: '无权访问该项目' })
  res.json(getStatusFlow(db, project.id))
})

/** 保存项目任务状态流配置（仅项目负责人/管理员/可编辑者） */
router.put('/projects/:projectId/task-status-flow', (req, res) => {
  const db = req.app.locals.db
  const project = projectOf(db, req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canManageProject(db, req.user, project)) return res.status(403).json({ message: '只有项目负责人或管理员可配置状态流' })
  const flow = saveStatusFlow(db, project.id, req.body, req.user.id)
  logAudit(db, req, 'project.status_flow.update', {
    target_type: 'project', target_id: project.id, detail: '更新任务状态流配置',
    after: { columns: flow.columns.map(c => `${c.key}:${c.alias}`), initial: flow.initial }
  })
  res.json({ message: '状态流配置已保存', ...flow })
})

/** 重置为默认配置 */
router.delete('/projects/:projectId/task-status-flow', (req, res) => {
  const db = req.app.locals.db
  const project = projectOf(db, req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canManageProject(db, req.user, project)) return res.status(403).json({ message: '只有项目负责人或管理员可配置状态流' })
  db.prepare('DELETE FROM app_settings WHERE key = ?').run(`task_status_flow.${project.id}`)
  logAudit(db, req, 'project.status_flow.reset', { target_type: 'project', target_id: project.id, detail: '重置任务状态流为默认' })
  res.json({ message: '已重置为默认状态流', ...normalizeFlow(null) })
})

export default router
