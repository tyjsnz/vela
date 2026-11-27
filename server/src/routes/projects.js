import { Router } from 'express'
import { auth, managerOrAdmin } from '../auth.js'
import { projectProgress, progressAtDate, calcLeafProgress, projectCost } from '../progress.js'
import { projectInsights } from '../insights.js'
import { projectLifecycle, isProjectReadOnly, rejectIfReadOnly, LIFECYCLE_LABELS } from '../lifecycle.js'
import { today, addDays, daysBetween, fmtDate, durationDays } from '../utils.js'
import { plannedProgressAt, computeSchedule } from '../schedule.js'
import { logActivity, ACTIVITY_LABELS } from '../activity.js'
import { canViewProject, canManageProject, canViewCost, canApproveProject, isProjectParticipant, ensureProjectMember, visibleProjectIds, usersInTenant, ROLE_LABEL } from '../permissions.js'
import { logAudit } from '../audit.js'
import { deleteUpload } from '../uploads.js'
import { getStatusFlow } from '../status-flow.js'

const router = Router()
router.use(auth())

/** 结项检查：阻断项 + 警告项 */
function closureChecks(db, project) {
  const tasks = db.prepare('SELECT * FROM tasks WHERE project_id = ?').all(project.id)
  const parentIds = new Set(tasks.map(t => t.parent_id).filter(Boolean))
  const leaves = tasks.filter(t => !parentIds.has(t.id))
  const ownerName = id => (id ? db.prepare('SELECT name FROM users WHERE id = ?').get(id)?.name : null)
  const brief = t => ({
    id: t.id, name: t.name, progress: t.progress, end_date: t.end_date,
    owner_name: ownerName(t.owner_id), review_state: t.review_state
  })

  const unfinished = leaves.filter(t => t.progress < 100 || t.review_state !== 'approved')
  const pendingReview = leaves.filter(t => t.review_state === 'pending')
  const pendingHours = db.prepare(`
    SELECT COUNT(*) c, ROUND(COALESCE(SUM(l.hours), 0), 1) h
    FROM daily_logs l JOIN tasks t ON t.id = l.task_id
    WHERE t.project_id = ? AND COALESCE(l.approval, 'approved') = 'pending'
  `).get(project.id)
  const openIssues = db.prepare(`
    SELECT i.id, i.content, t.name task_name FROM task_issues i
    JOIN tasks t ON t.id = i.task_id
    WHERE t.project_id = ? AND i.status IN ('open','in_progress') ORDER BY i.id DESC LIMIT 30
  `).all(project.id)
  const highRisks = db.prepare(`
    SELECT id, title, probability, impact FROM risks
    WHERE project_id = ? AND status = 'open' AND probability * impact >= 15
    ORDER BY probability * impact DESC LIMIT 20
  `).all(project.id).map(r => ({ ...r, score: r.probability * r.impact }))
  const overdue = leaves.filter(t => t.progress < 100 && t.end_date < today()).map(brief)

  const blocking = []
  if (unfinished.length) {
    blocking.push({ key: 'tasks', label: `未完成任务 ${unfinished.length} 项`, items: unfinished.slice(0, 20).map(brief) })
  }
  if (pendingHours.c) {
    blocking.push({ key: 'hours', label: `待审批工时 ${pendingHours.c} 条（${pendingHours.h}h）`, items: [] })
  }
  if (openIssues.length) {
    blocking.push({ key: 'issues', label: `未解决问题 ${openIssues.length} 个`, items: openIssues })
  }

  const warnings = []
  if (overdue.length) warnings.push({ key: 'overdue', label: `逾期任务 ${overdue.length} 项`, items: overdue.slice(0, 10) })
  if (highRisks.length) warnings.push({ key: 'risks', label: `未关闭高风险 ${highRisks.length} 项`, items: highRisks })
  if (!String(project.completion_summary || '').trim()) warnings.push({ key: 'summary', label: '尚未填写结项总结', items: [] })

  return {
    can_complete: blocking.length === 0,
    blocking,
    warnings,
    summary: {
      total_tasks: leaves.length,
      done_tasks: leaves.filter(t => t.progress >= 100 && t.review_state === 'approved').length,
      pending_review: pendingReview.length,
      pending_hours: pendingHours.c,
      pending_hours_total: pendingHours.h,
      open_issues: openIssues.length,
      high_risks: highRisks.length,
      overdue: overdue.length
    }
  }
}

export function projectStats(db, project) {
  const tasks = db.prepare('SELECT * FROM tasks WHERE project_id = ?').all(project.id)
  // 叶子任务进度以工时为准，避免缓存进度与工时不一致
  const hourRows = db.prepare(`
    SELECT task_id, SUM(hours) h FROM daily_logs
    WHERE task_id IN (SELECT id FROM tasks WHERE project_id = ?)
      AND COALESCE(approval, 'approved') != 'rejected' GROUP BY task_id
  `).all(project.id)
  const hoursMap = new Map(hourRows.map(r => [r.task_id, r.h]))
  const parentIds = new Set(tasks.map(t => t.parent_id).filter(Boolean))
  tasks.forEach(t => {
    if (!parentIds.has(t.id)) t.progress = calcLeafProgress(hoursMap.get(t.id) || 0, t.estimate_hours, t.review_state)
  })
  const progress = projectProgress(tasks)
  const leaves = tasks.filter(t => !tasks.some(c => c.parent_id === t.id))
  const list = leaves.length ? leaves : tasks
  const overdue = list.filter(t => t.progress < 100 && t.end_date < today()).length
  const done = list.filter(t => t.progress >= 100).length
  const issues = db.prepare(`
    SELECT COUNT(*) c FROM task_issues i JOIN tasks t ON t.id = i.task_id
    WHERE t.project_id = ? AND i.status IN ('open','in_progress')
  `).get(project.id).c
  const members = db.prepare(`
    SELECT COUNT(DISTINCT user_id) c FROM task_members tm JOIN tasks t ON t.id = tm.task_id
    WHERE t.project_id = ?
  `).get(project.id).c
  const logsToday = db.prepare(`
    SELECT COUNT(*) c FROM daily_logs l JOIN tasks t ON t.id = l.task_id
    WHERE t.project_id = ? AND l.date = ?
  `).get(project.id, today()).c
  const hoursToday = Math.round(db.prepare(`
    SELECT COALESCE(SUM(l.hours), 0) h FROM daily_logs l JOIN tasks t ON t.id = l.task_id
    WHERE t.project_id = ? AND l.date = ? AND COALESCE(l.approval, 'approved') != 'rejected'
  `).get(project.id, today()).h * 10) / 10
  const yesterday = progressAtDate(db, project.id, addDays(today(), -1))
  return {
    ...project,
    progress,
    yesterday_progress: yesterday,
    delta_today: Math.round((progress - yesterday) * 10) / 10,
    total_tasks: list.length,
    done_tasks: done,
    overdue_tasks: overdue,
    open_issues: issues,
    member_count: members,
    reports_today: logsToday,
    hours_today: hoursToday,
    days_left: daysBetween(today(), project.end_date),
    insights: projectInsights(db, project, tasks)
  }
}

function checkProjectAccess(db, user, projectId) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId)
  return canViewProject(db, user, project)
}

router.get('/', (req, res) => {
  const db = req.app.locals.db
  const ids = visibleProjectIds(db, req.user)
  const scope = ['active', 'completed', 'archived', 'trash', 'all'].includes(req.query.scope) ? req.query.scope : 'default'
  let rows = db.prepare(`
    SELECT p.*, u.name owner_name, u.color owner_color
    FROM projects p LEFT JOIN users u ON u.id = p.owner_id
    ORDER BY p.status = 'completed', p.end_date
  `).all()
  if (ids) rows = rows.filter(p => ids.includes(p.id))

  if (scope === 'trash') {
    // 回收站仅管理员与自己负责的项目可见，避免公开项目删除后被所有人看到
    rows = rows.filter(p => !!p.deleted_at && (req.user.role === 'admin' || p.owner_id === req.user.id))
  } else if (scope === 'archived') {
    rows = rows.filter(p => !p.deleted_at && !!p.archived_at)
  } else if (scope === 'completed') {
    rows = rows.filter(p => !p.deleted_at && !p.archived_at && p.status === 'completed')
  } else if (scope === 'active') {
    rows = rows.filter(p => !p.deleted_at && !p.archived_at && p.status !== 'completed')
  } else if (scope === 'all') {
    rows = rows.filter(p => !p.deleted_at)
  } else {
    // 默认：进行中 + 已完成，不含归档与回收站
    rows = rows.filter(p => !p.deleted_at && !p.archived_at)
  }

  res.json(rows.map(p => ({
    ...projectStats(db, p),
    lifecycle: projectLifecycle(p),
    lifecycle_label: LIFECYCLE_LABELS[projectLifecycle(p)],
    read_only: isProjectReadOnly(p)
  })))
})

router.get('/:id', (req, res) => {
  const db = req.app.locals.db
  const project = db.prepare(`
    SELECT p.*, u.name owner_name, u.color owner_color
    FROM projects p LEFT JOIN users u ON u.id = p.owner_id WHERE p.id = ?
  `).get(req.params.id)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!checkProjectAccess(db, req.user, project.id)) return res.status(403).json({ message: '无权访问该项目' })
  if (project.deleted_at && req.user.role !== 'admin' && project.owner_id !== req.user.id) {
    return res.status(404).json({ message: '项目不存在或已删除' })
  }
  res.json({
    ...projectStats(db, project),
    lifecycle: projectLifecycle(project),
    lifecycle_label: LIFECYCLE_LABELS[projectLifecycle(project)],
    read_only: isProjectReadOnly(project),
    status_flow: getStatusFlow(db, project.id)
  })
})

/** 结项检查预览 */
router.get('/:id/closure-preview', (req, res) => {
  const db = req.app.locals.db
  if (!checkProjectAccess(db, req.user, req.params.id)) return res.status(403).json({ message: '无权访问该项目' })
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  res.json({
    ...closureChecks(db, project),
    project: {
      id: project.id, name: project.name, status: project.status,
      lifecycle: projectLifecycle(project), read_only: isProjectReadOnly(project)
    }
  })
})

/** 项目结项（校验未完成任务 / 待审工时 / 未解决问题） */
router.post('/:id/complete', managerOrAdmin, (req, res) => {
  const db = req.app.locals.db
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canEditProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目经理/项目负责人可结项' })
  if (project.deleted_at) return res.status(400).json({ message: '回收站中的项目不能结项，请先恢复' })
  if (project.status === 'completed' || project.archived_at) return res.status(400).json({ message: '项目已完成或归档，无需重复结项' })

  const checks = closureChecks(db, project)
  const force = req.body?.force === true
  if (!checks.can_complete && !force) {
    return res.status(400).json({ message: '结项检查未通过，请先处理阻断项，或由管理员强制结项', checks })
  }
  if (!checks.can_complete && force && req.user.role !== 'admin') {
    return res.status(403).json({ message: '强制结项仅管理员可操作', checks })
  }

  const summary = String(req.body?.summary ?? project.completion_summary ?? '').slice(0, 2000)
  const lessons = String(req.body?.lessons_learned ?? project.lessons_learned ?? '').slice(0, 2000)
  const rawScore = Number(req.body?.score)
  const score = Number.isInteger(rawScore) && rawScore >= 1 && rawScore <= 5 ? rawScore : project.completion_score
  const forceReason = String(req.body?.reason || '').slice(0, 200)

  db.prepare(`
    UPDATE projects SET status = 'completed', actual_start_date = COALESCE(actual_start_date, ?),
      actual_end_date = ?, completed_at = datetime('now','localtime'), completed_by = ?,
      completion_summary = ?, completion_score = ?, lessons_learned = ?, reopen_reason = '',
      updated_at = datetime('now','localtime') WHERE id = ?
  `).run(project.start_date, today(), req.user.id, summary, score ?? null, lessons, project.id)

  logActivity(db, {
    project_id: project.id, user_id: req.user.id, action: 'project.complete',
    detail: `项目结项「${project.name}」${force ? '（强制' + (forceReason ? '：' + forceReason : '') + '）' : ''}`
  })
  logAudit(db, req, 'project.complete', {
    target_type: 'project', target_id: project.id,
    detail: `项目结项「${project.name}」${force ? '（强制结项）' : ''}`,
    after: { score, actual_end_date: today(), force }
  })
  res.json({ message: force ? '已强制结项' : '项目已结项', checks })
})

/** 归档（仅已完成项目） */
router.post('/:id/archive', managerOrAdmin, (req, res) => {
  const db = req.app.locals.db
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canEditProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目经理/项目负责人可归档' })
  if (project.deleted_at) return res.status(400).json({ message: '回收站中的项目不能归档' })
  if (project.archived_at) return res.status(400).json({ message: '项目已归档' })
  if (project.status !== 'completed') return res.status(400).json({ message: '仅已完成项目可归档，请先完成结项' })
  db.prepare("UPDATE projects SET archived_at = datetime('now','localtime'), archived_by = ?, updated_at = datetime('now','localtime') WHERE id = ?")
    .run(req.user.id, project.id)
  logActivity(db, { project_id: project.id, user_id: req.user.id, action: 'project.archive', detail: `归档项目「${project.name}」` })
  logAudit(db, req, 'project.archive', { target_type: 'project', target_id: project.id, detail: `归档项目「${project.name}」` })
  res.json({ message: '项目已归档' })
})

/** 取消归档 */
router.post('/:id/unarchive', managerOrAdmin, (req, res) => {
  const db = req.app.locals.db
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canEditProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目经理/项目负责人可恢复归档' })
  if (!project.archived_at) return res.status(400).json({ message: '项目未归档' })
  db.prepare("UPDATE projects SET archived_at = NULL, archived_by = NULL, updated_at = datetime('now','localtime') WHERE id = ?").run(project.id)
  logActivity(db, { project_id: project.id, user_id: req.user.id, action: 'project.unarchive', detail: `取消归档「${project.name}」` })
  logAudit(db, req, 'project.unarchive', { target_type: 'project', target_id: project.id, detail: `取消归档「${project.name}」` })
  res.json({ message: '已取消归档，项目恢复为已完成（只读）' })
})

/** 重新打开（已完成/已归档 → 进行中，需填写原因） */
router.post('/:id/reopen', managerOrAdmin, (req, res) => {
  const db = req.app.locals.db
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canEditProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目经理/项目负责人可重新打开' })
  if (project.status !== 'completed' && !project.archived_at) return res.status(400).json({ message: '仅已完成或已归档项目可重新打开' })
  const reason = String(req.body?.reason || '').trim().slice(0, 500)
  if (reason.length < 2) return res.status(400).json({ message: '请填写重新打开原因（至少 2 个字）' })
  db.prepare(`
    UPDATE projects SET status = 'active', actual_end_date = NULL, completed_at = NULL, completed_by = NULL,
      archived_at = NULL, archived_by = NULL, reopen_reason = ?, updated_at = datetime('now','localtime')
    WHERE id = ?
  `).run(reason, project.id)
  logActivity(db, { project_id: project.id, user_id: req.user.id, action: 'project.reopen', detail: `重新打开项目「${project.name}」：${reason}` })
  logAudit(db, req, 'project.reopen', { target_type: 'project', target_id: project.id, detail: `重新打开项目「${project.name}」`, after: { reason } })
  res.json({ message: '项目已重新打开，恢复为进行中' })
})

/** 从回收站恢复 */
router.post('/:id/restore', managerOrAdmin, (req, res) => {
  const db = req.app.locals.db
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (req.user.role !== 'admin' && project.owner_id !== req.user.id) {
    return res.status(403).json({ message: '仅管理员或项目负责人可恢复' })
  }
  if (!project.deleted_at) return res.status(400).json({ message: '项目不在回收站' })
  db.prepare("UPDATE projects SET deleted_at = NULL, deleted_by = NULL, updated_at = datetime('now','localtime') WHERE id = ?").run(project.id)
  logActivity(db, { project_id: project.id, user_id: req.user.id, action: 'project.restore', detail: `从回收站恢复项目「${project.name}」` })
  logAudit(db, req, 'project.restore', { target_type: 'project', target_id: project.id, detail: `从回收站恢复项目「${project.name}」` })
  res.json({ message: project.archived_at ? '已恢复（仍在归档中）' : '已从回收站恢复' })
})

/** 彻底删除（仅管理员，且必须先在回收站） */
router.delete('/:id/purge', (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ message: '仅管理员可彻底删除项目' })
  const db = req.app.locals.db
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!project.deleted_at) return res.status(400).json({ message: '请先移入回收站，再彻底删除' })
  db.prepare(`
    SELECT a.stored FROM task_attachments a JOIN tasks t ON t.id = a.task_id WHERE t.project_id = ?
  `).all(project.id).forEach(a => deleteUpload(a.stored, req.tenantId))
  db.prepare('DELETE FROM projects WHERE id = ?').run(project.id)
  res.json({ message: '项目及全部数据已彻底删除' })
})

router.post('/', managerOrAdmin, (req, res) => {
  const db = req.app.locals.db
  const { name, code = '', description = '', start_date, end_date, owner_id, status = 'active', visibility = 'public' } = req.body || {}
  if (!name || !start_date || !end_date) return res.status(400).json({ message: '项目名称、起止日期必填' })
  if (end_date < start_date) return res.status(400).json({ message: '结束日期不能早于开始日期' })
  if (!['planning', 'active', 'paused'].includes(status)) {
    return res.status(400).json({ message: '新建项目状态只能是规划中/进行中/已暂停；完成请使用结项流程' })
  }
  if (!['public', 'private'].includes(visibility)) return res.status(400).json({ message: '可见性不合法' })
  const owner = owner_id || req.user.id
  if (!usersInTenant(db, owner)) return res.status(400).json({ message: '负责人不属于本企业' })
  const info = db
    .prepare('INSERT INTO projects (name, code, description, start_date, end_date, owner_id, status, visibility) VALUES (?,?,?,?,?,?,?,?)')
    .run(name, code, description, start_date, end_date, owner, status, visibility)
  ensureProjectMember(db, info.lastInsertRowid, owner, 'owner')
  logAudit(db, req, 'project.create', {
    target_type: 'project', target_id: info.lastInsertRowid, detail: `新建项目「${name}」`,
    after: { name, code, start_date, end_date, owner_id: owner, status, visibility }
  })
  res.json({ id: info.lastInsertRowid })
})

router.put('/:id', managerOrAdmin, (req, res) => {
  const db = req.app.locals.db
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (req.user.role !== 'admin' && project.owner_id !== req.user.id) {
    return res.status(403).json({ message: '只能修改自己负责的项目' })
  }
  if (rejectIfReadOnly(project, res)) return
  const { name, code, description, start_date, end_date, owner_id, status, visibility } = req.body || {}
  if (start_date && end_date && end_date < start_date) return res.status(400).json({ message: '结束日期不能早于开始日期' })
  if (status === 'completed' && project.status !== 'completed') {
    return res.status(400).json({ message: '完成项目请使用「结项」流程，系统会校验未完成任务、待审工时与问题' })
  }
  if (visibility !== undefined && !['public', 'private'].includes(visibility)) {
    return res.status(400).json({ message: '可见性不合法' })
  }
  const nextOwner = owner_id ?? project.owner_id
  if (!usersInTenant(db, nextOwner)) return res.status(400).json({ message: '负责人不属于本企业' })
  db.prepare(`
    UPDATE projects SET name = ?, code = ?, description = ?, start_date = ?, end_date = ?,
      owner_id = ?, status = ?, visibility = ?, updated_at = datetime('now','localtime') WHERE id = ?
  `).run(
    name ?? project.name, code ?? project.code, description ?? project.description,
    start_date ?? project.start_date, end_date ?? project.end_date,
    nextOwner, status ?? project.status, visibility ?? project.visibility, project.id
  )
  if (Number(nextOwner) !== Number(project.owner_id)) {
    db.prepare("UPDATE project_members SET role = 'editor' WHERE project_id = ? AND user_id = ? AND role = 'owner'")
      .run(project.id, project.owner_id)
    ensureProjectMember(db, project.id, nextOwner, 'owner')
  }
  logAudit(db, req, 'project.update', {
    target_type: 'project', target_id: project.id, detail: `修改项目「${project.name}」`,
    before: { name: project.name, start_date: project.start_date, end_date: project.end_date, owner_id: project.owner_id, visibility: project.visibility },
    after: { name: name ?? project.name, start_date: start_date ?? project.start_date, end_date: end_date ?? project.end_date, owner_id: nextOwner, visibility: visibility ?? project.visibility }
  })
  res.json({ message: '已保存' })
})

router.delete('/:id', managerOrAdmin, (req, res) => {
  const db = req.app.locals.db
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (req.user.role !== 'admin' && project.owner_id !== req.user.id) {
    return res.status(403).json({ message: '只能删除自己负责的项目' })
  }
  if (project.deleted_at) return res.status(400).json({ message: '项目已在回收站' })
  db.prepare("UPDATE projects SET deleted_at = datetime('now','localtime'), deleted_by = ?, updated_at = datetime('now','localtime') WHERE id = ?")
    .run(req.user.id, project.id)
  logActivity(db, { project_id: project.id, user_id: req.user.id, action: 'project.trash', detail: `项目移入回收站「${project.name}」` })
  logAudit(db, req, 'project.trash', { target_type: 'project', target_id: project.id, detail: `项目移入回收站「${project.name}」` })
  res.json({ message: '已移入回收站，可在「回收站」中恢复' })
})

/** 项目统计：趋势、成员负载、状态分布、逾期清单 */
router.get('/:id/stats', (req, res) => {
  const db = req.app.locals.db
  if (!checkProjectAccess(db, req.user, req.params.id)) return res.status(403).json({ message: '无权访问该项目' })
  const id = Number(req.params.id)
  const tasks = db.prepare('SELECT * FROM tasks WHERE project_id = ?').all(id)
  const leaves = tasks.filter(t => !tasks.some(c => c.parent_id === t.id))
  const list = leaves.length ? leaves : tasks
  const totalWeight = list.reduce((s, t) => s + Math.max(1, daysBetween(t.start_date, t.end_date) + 1), 0) || 1

  // 近 30 天进度趋势
  const trend = []
  for (let i = 29; i >= 0; i--) {
    const date = addDays(today(), -i)
    trend.push({ date, progress: progressAtDate(db, id, date) })
  }

  // 状态分布
  const statusCount = { todo: 0, in_progress: 0, blocked: 0, paused: 0, done: 0 }
  list.forEach(t => { statusCount[t.status] = (statusCount[t.status] || 0) + 1 })

  // 成员负载
  const members = db.prepare(`
    SELECT u.id, u.name, u.color, u.role FROM users u
    WHERE u.id IN (SELECT owner_id FROM tasks WHERE project_id = ? AND owner_id IS NOT NULL)
       OR u.id IN (SELECT user_id FROM task_members tm JOIN tasks t ON t.id = tm.task_id WHERE t.project_id = ?)
  `).all(id, id)
  const ownerStmt = db.prepare('SELECT * FROM tasks WHERE project_id = ? AND owner_id = ?')
  const memberStmt = db.prepare(`
    SELECT t.* FROM tasks t JOIN task_members tm ON tm.task_id = t.id
    WHERE t.project_id = ? AND tm.user_id = ?
  `)
  const workload = members.map(m => {
    const owned = ownerStmt.all(id, m.id)
    const joined = memberStmt.all(id, m.id).filter(t => !owned.some(o => o.id === t.id))
    const all = [...owned, ...joined]
    const w = all.reduce((s, t) => s + Math.max(1, daysBetween(t.start_date, t.end_date) + 1), 0)
    const avg = all.length ? Math.round(all.reduce((s, t) => s + t.progress, 0) / all.length) : 0
    const overdue = all.filter(t => t.progress < 100 && t.end_date < today()).length
    return {
      id: m.id, name: m.name, color: m.color, role: m.role,
      owned_count: owned.length, joined_count: joined.length,
      weight: w, weight_share: Math.round((w / totalWeight) * 1000) / 10,
      avg_progress: avg, overdue_count: overdue
    }
  }).sort((a, b) => b.weight - a.weight)

  // 逾期任务
  const overdueTasks = list.filter(t => t.progress < 100 && t.end_date < today())
    .sort((a, b) => a.end_date.localeCompare(b.end_date))
    .map(t => ({
      ...t,
      owner_name: t.owner_id ? db.prepare('SELECT name FROM users WHERE id = ?').get(t.owner_id)?.name : null,
      days_overdue: daysBetween(t.end_date, today())
    }))

  // 未来 7 天到期
  const upcoming = list.filter(t => t.progress < 100 && t.end_date >= today() && daysBetween(today(), t.end_date) <= 7)
    .sort((a, b) => a.end_date.localeCompare(b.end_date))
    .map(t => ({
      ...t,
      owner_name: t.owner_id ? db.prepare('SELECT name FROM users WHERE id = ?').get(t.owner_id)?.name : null
    }))

  // 每日上报情况
  const daily = db.prepare(`
    SELECT l.date, COUNT(DISTINCT l.task_id) tasks, COUNT(DISTINCT l.user_id) users, COUNT(*) reports
    FROM daily_logs l JOIN tasks t ON t.id = l.task_id
    WHERE t.project_id = ? AND l.date >= ?
    GROUP BY l.date ORDER BY l.date
  `).all(id, addDays(today(), -29))

  // 问题
  const issues = db.prepare(`
    SELECT i.*, t.name task_name, t.sprint_id, s.name sprint_name,
           u.name reporter, a.name assignee_name, a.color assignee_color
    FROM task_issues i
    JOIN tasks t ON t.id = i.task_id
    LEFT JOIN sprints s ON s.id = t.sprint_id
    LEFT JOIN users u ON u.id = i.user_id
    LEFT JOIN users a ON a.id = i.assignee_id
    WHERE t.project_id = ? ORDER BY CASE i.status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 WHEN 'resolved' THEN 2 ELSE 3 END, i.id DESC
  `).all(id)

  // 工时与成本
  const costApproved = projectCost(db, id, 'approved')
  const costPending = projectCost(db, id, 'pending')
  const costRejected = projectCost(db, id, 'rejected')
  const projectRow = db.prepare('SELECT * FROM projects WHERE id = ?').get(id)

  // 风险摘要
  const riskRows = db.prepare('SELECT probability, impact, status FROM risks WHERE project_id = ?').all(id)
  const openRisks = riskRows.filter(r => r.status === 'open')
  const risks = {
    total: riskRows.length,
    open: openRisks.length,
    high: openRisks.filter(r => r.probability * r.impact >= 15).length,
    max_score: riskRows.length ? Math.max(...riskRows.map(r => r.probability * r.impact)) : 0
  }

  const costVisible = canViewCost(req.user, projectRow)
  const insights = projectInsights(db, projectRow, tasks)
  if (!costVisible) {
    delete insights.cost
    delete insights.budget
  }
  res.json({
    trend, status_count: statusCount, status_flow: getStatusFlow(db, id), workload, overdue: overdueTasks, upcoming, daily, issues,
    leaf_count: list.length, total_weight: totalWeight,
    cost: costVisible ? { approved: costApproved, pending: costPending, rejected: costRejected } : null,
    cost_visible: costVisible,
    risks,
    insights,
    permissions: {
      manage: canManageProject(db, req.user, projectRow),
      approve: canApproveProject(req.user, projectRow),
      view_cost: costVisible,
      participant: isProjectParticipant(db, req.user, projectRow)
    }
  })
})

/** 每日汇总：指定日期各项目进度、上报人数、逾期情况 */
router.get('/:id/daily', (req, res) => {
  const db = req.app.locals.db
  if (!checkProjectAccess(db, req.user, req.params.id)) return res.status(403).json({ message: '无权访问该项目' })
  const id = Number(req.params.id)
  const date = req.query.date || today()
  const prev = addDays(date, -1)
  const tasks = db.prepare('SELECT * FROM tasks WHERE project_id = ?').all(id)
  const list = tasks.filter(t => !tasks.some(c => c.parent_id === t.id))

  const reports = db.prepare(`
    SELECT l.*, t.name task_name, u.name user_name, u.color user_color
    FROM daily_logs l JOIN tasks t ON t.id = l.task_id LEFT JOIN users u ON u.id = l.user_id
    WHERE t.project_id = ? AND l.date = ? ORDER BY l.id DESC
  `).all(id, date)

  const changes = list.map(t => {
    const nowLog = db.prepare('SELECT progress, note, created_at FROM daily_logs WHERE task_id = ? AND date <= ? ORDER BY date DESC, id DESC LIMIT 1').get(t.id, date)
    const prevLog = db.prepare('SELECT progress FROM daily_logs WHERE task_id = ? AND date <= ? ORDER BY date DESC, id DESC LIMIT 1').get(t.id, prev)
    const hoursToday = db.prepare("SELECT COALESCE(SUM(hours),0) h FROM daily_logs WHERE task_id = ? AND date = ? AND COALESCE(approval,'approved') != 'rejected'").get(t.id, date).h
    const p = nowLog ? nowLog.progress : 0
    const pp = prevLog ? prevLog.progress : 0
    const owner = t.owner_id ? db.prepare('SELECT name, color FROM users WHERE id = ?').get(t.owner_id) : null
    return {
      id: t.id, name: t.name, owner_name: owner?.name, owner_color: owner?.color,
      progress: p, prev_progress: pp, delta: p - pp,
      hours: Math.round(hoursToday * 10) / 10,
      estimate_hours: t.estimate_hours,
      note: nowLog?.note || '', reported_at: nowLog?.created_at || null,
      end_date: t.end_date, status: t.status,
      overdue: p < 100 && t.end_date < date
    }
  }).sort((a, b) => b.delta - a.delta)

  res.json({
    date,
    progress: progressAtDate(db, id, date),
    prev_progress: progressAtDate(db, id, prev),
    reports,
    changes,
    hours: Math.round(reports.reduce((s, r) => s + (r.hours || 0), 0) * 10) / 10,
    reported_count: new Set(reports.map(r => r.user_id)).size
  })
})

/** 计划基线：锁定当前排期为基线（用于计划 vs 实际偏差分析） */
router.post('/:id/baseline', (req, res) => {
  const db = req.app.locals.db
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canEditProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目负责人可锁定基线' })
  if (rejectIfReadOnly(project, res)) return
  const reset = req.body?.reset === true
  if (reset) {
    db.prepare('UPDATE tasks SET baseline_start = NULL, baseline_end = NULL WHERE project_id = ?').run(project.id)
    db.prepare('UPDATE projects SET baseline_at = NULL WHERE id = ?').run(project.id)
    logActivity(db, { project_id: project.id, user_id: req.user.id, action: 'baseline.reset', detail: '重置计划基线' })
    logAudit(db, req, 'baseline.reset', { target_type: 'project', target_id: project.id, detail: '重置计划基线' })
    return res.json({ message: '基线已重置', baseline_at: null })
  }
  const at = fmtDate(new Date()) + ' ' + new Date().toTimeString().slice(0, 8)
  db.prepare('UPDATE tasks SET baseline_start = start_date, baseline_end = end_date WHERE project_id = ?').run(project.id)
  db.prepare('UPDATE projects SET baseline_at = ? WHERE id = ?').run(at, project.id)
  logActivity(db, { project_id: project.id, user_id: req.user.id, action: 'baseline.lock', detail: '锁定计划基线' })
  logAudit(db, req, 'baseline.lock', { target_type: 'project', target_id: project.id, detail: `锁定计划基线（${at}）` })
  res.json({ message: '基线已锁定', baseline_at: at })
})

/** 基线偏差分析：计划进度曲线 vs 实际进度、延期任务清单、完工预测 */
router.get('/:id/baseline', (req, res) => {
  const db = req.app.locals.db
  if (!checkProjectAccess(db, req.user, req.params.id)) return res.status(403).json({ message: '无权访问该项目' })
  const id = Number(req.params.id)
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
  const tasks = db.prepare('SELECT * FROM tasks WHERE project_id = ?').all(id)
  if (!project.baseline_at) return res.json({ baseline_at: null })

  const leaves = tasks.filter(t => !tasks.some(c => c.parent_id === t.id))
  const list = (leaves.length ? leaves : tasks).filter(t => t.baseline_start && t.baseline_end)

  // 计划曲线（近 30 天）
  const trend = []
  for (let i = 29; i >= 0; i--) {
    const date = addDays(today(), -i)
    trend.push({ date, planned: plannedProgressAt(tasks, date) ?? 0, actual: progressAtDate(db, id, date) })
  }

  // 每个任务的偏差：实际结束 vs 基线结束
  const todayStr = today()
  const delays = list.map(t => {
    const done = t.progress >= 100
    return {
      id: t.id, name: t.name, progress: t.progress,
      baseline_start: t.baseline_start, baseline_end: t.baseline_end,
      current_start: t.start_date, current_end: t.end_date,
      delay_days: done ? daysBetween(t.baseline_end, t.end_date)
        : (t.end_date > t.baseline_end ? daysBetween(t.baseline_end, t.end_date) : 0),
      overdue_days: !done && t.end_date < todayStr ? daysBetween(t.end_date, todayStr) : 0
    }
  }).sort((a, b) => b.delay_days - a.delay_days)

  const delayed = delays.filter(d => d.delay_days > 0)
  const plannedToday = plannedProgressAt(tasks, todayStr) ?? 0
  const actualToday = progressAtDate(db, id, todayStr)

  return res.json({
    baseline_at: project.baseline_at,
    trend,
    delays,
    delayed_count: delayed.length,
    max_delay: delayed[0]?.delay_days || 0,
    planned_today: plannedToday,
    actual_today: actualToday,
    variance: Math.round((actualToday - plannedToday) * 10) / 10 // <0 = 落后计划
  })
})

/** 迭代（Sprint）列表 */
router.get('/:id/sprints', (req, res) => {
  const db = req.app.locals.db
  if (!checkProjectAccess(db, req.user, req.params.id)) return res.status(403).json({ message: '无权访问该项目' })
  const id = Number(req.params.id)
  const sprints = db.prepare('SELECT * FROM sprints WHERE project_id = ? ORDER BY start_date DESC, id DESC').all(id)
  const stmt = db.prepare(`
    SELECT t.id, t.name, t.progress, t.status, t.owner_id, t.start_date, t.end_date, t.review_state, u.name owner_name, u.color owner_color
    FROM tasks t LEFT JOIN users u ON u.id = t.owner_id WHERE t.sprint_id = ?
  `)
  const result = sprints.map(s => {
    const st = stmt.all(s.id)
    return {
      ...s,
      tasks: st,
      task_count: st.length,
      done_count: st.filter(t => t.progress >= 100).length,
      progress: st.length ? Math.round(st.reduce((a, t) => a + t.progress, 0) / st.length) : 0
    }
  })
  res.json(result)
})

/** 创建迭代 */
router.post('/:id/sprints', (req, res) => {
  const db = req.app.locals.db
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canEditProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目负责人可创建迭代' })
  if (rejectIfReadOnly(project, res)) return
  const { name, goal = '', start_date, end_date, status = 'planning' } = req.body || {}
  if (!name || !start_date || !end_date) return res.status(400).json({ message: '迭代名称、起止日期必填' })
  if (end_date < start_date) return res.status(400).json({ message: '结束日期不能早于开始日期' })
  const info = db.prepare('INSERT INTO sprints (project_id, name, goal, start_date, end_date, status) VALUES (?,?,?,?,?,?)')
    .run(project.id, name, goal, start_date, end_date, status)
  logActivity(db, { project_id: project.id, user_id: req.user.id, action: 'sprint.create', detail: `创建迭代「${name}」` })
  res.json({ id: info.lastInsertRowid })
})

/** 更新/删除迭代 */
router.put('/sprints/:sid', (req, res) => {
  const db = req.app.locals.db
  const sprint = db.prepare('SELECT * FROM sprints WHERE id = ?').get(req.params.sid)
  if (!sprint) return res.status(404).json({ message: '迭代不存在' })
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(sprint.project_id)
  if (!canEditProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目负责人可修改迭代' })
  if (rejectIfReadOnly(project, res)) return
  const { name, goal, start_date, end_date, status } = req.body || {}
  if (start_date && end_date && end_date < start_date) return res.status(400).json({ message: '结束日期不能早于开始日期' })
  db.prepare('UPDATE sprints SET name=?, goal=?, start_date=?, end_date=?, status=? WHERE id=?').run(
    name ?? sprint.name, goal ?? sprint.goal, start_date ?? sprint.start_date,
    end_date ?? sprint.end_date, status ?? sprint.status, sprint.id
  )
  logActivity(db, { project_id: sprint.project_id, user_id: req.user.id, action: 'sprint.update', detail: `更新迭代「${name ?? sprint.name}」` })
  res.json({ message: '已保存' })
})

router.delete('/sprints/:sid', (req, res) => {
  const db = req.app.locals.db
  const sprint = db.prepare('SELECT * FROM sprints WHERE id = ?').get(req.params.sid)
  if (!sprint) return res.status(404).json({ message: '迭代不存在' })
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(sprint.project_id)
  if (!canEditProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目负责人可删除迭代' })
  if (rejectIfReadOnly(project, res)) return
  db.prepare('UPDATE tasks SET sprint_id = NULL WHERE sprint_id = ?').run(sprint.id)
  db.prepare('DELETE FROM sprints WHERE id = ?').run(sprint.id)
  logActivity(db, { project_id: sprint.project_id, user_id: req.user.id, action: 'sprint.delete', detail: `删除迭代「${sprint.name}」` })
  res.json({ message: '迭代已删除（任务回到待规划）' })
})

/** 迭代燃尽图：剩余工作量（按工期权重）随日期变化，含理想燃尽线 */
router.get('/:id/sprints/:sid/burndown', (req, res) => {
  const db = req.app.locals.db
  if (!checkProjectAccess(db, req.user, req.params.id)) return res.status(403).json({ message: '无权访问该项目' })
  const sprint = db.prepare('SELECT * FROM sprints WHERE id = ? AND project_id = ?').get(req.params.sid, req.params.id)
  if (!sprint) return res.status(404).json({ message: '迭代不存在' })
  const tasks = db.prepare('SELECT * FROM tasks WHERE sprint_id = ?').all(sprint.id)
  const logsStmt = db.prepare('SELECT date, progress FROM daily_logs WHERE task_id = ? ORDER BY date')
  const totalW = tasks.reduce((s, t) => s + durationDays(t.start_date, t.end_date), 0) || 1
  const asOf = today() < sprint.start_date ? sprint.start_date : (today() > sprint.end_date ? sprint.end_date : today())
  const actual = []
  for (let d = sprint.start_date; d <= asOf; d = addDays(d, 1)) {
    let done = 0
    for (const t of tasks) {
      let p = 0
      for (const l of logsStmt.all(t.id)) {
        if (l.date <= d) p = l.progress
        else break
      }
      done += durationDays(t.start_date, t.end_date) * p / 100
    }
    actual.push({ date: d, remaining: Math.round((1 - done / totalW) * 1000) / 10 })
  }
  const ideal = []
  const span = Math.max(1, daysBetween(sprint.start_date, sprint.end_date) + 1)
  for (let i = 0; i < span; i++) {
    ideal.push({ date: addDays(sprint.start_date, i), remaining: Math.round((1 - i / (span - 1 || 1)) * 1000) / 10 })
  }
  res.json({
    sprint, total_weight: totalW, task_count: tasks.length,
    done_count: tasks.filter(t => t.progress >= 100).length,
    actual, ideal, days_left: daysBetween(today(), sprint.end_date)
  })
})

/** 周报：按自然周聚合进度、完成、问题、风险、下周计划 */
router.get('/:id/weekly', (req, res) => {
  const db = req.app.locals.db
  if (!checkProjectAccess(db, req.user, req.params.id)) return res.status(403).json({ message: '无权访问该项目' })
  const id = Number(req.params.id)
  const project = db.prepare(`
    SELECT p.*, u.name owner_name FROM projects p LEFT JOIN users u ON u.id = p.owner_id WHERE p.id = ?
  `).get(id)
  const tasks = db.prepare('SELECT * FROM tasks WHERE project_id = ?').all(id)

  // 指定周（默认本周），周一为起点
  const ref = req.query.date ? new Date(req.query.date + 'T00:00:00') : new Date()
  const dow = (ref.getDay() + 6) % 7 // 周一=0
  const weekStart = fmtDate(new Date(ref.getTime() - dow * 86400000))
  const weekEnd = addDays(weekStart, 6)

  const leaves = tasks.filter(t => !tasks.some(c => c.parent_id === t.id))
  const list = leaves.length ? leaves : tasks

  const progressStart = progressAtDate(db, id, weekStart)
  const progressEnd = weekEnd >= today() ? progressAtDate(db, id, today()) : progressAtDate(db, id, weekEnd)

  // 本周完成的任务（进度在本周内达到 100 的日志）
  const doneThisWeek = db.prepare(`
    SELECT t.id, t.name, t.end_date, u.name owner_name FROM daily_logs l
    JOIN tasks t ON t.id = l.task_id LEFT JOIN users u ON u.id = t.owner_id
    WHERE t.project_id = ? AND l.date BETWEEN ? AND ? AND l.progress >= 100
    AND NOT EXISTS (SELECT 1 FROM daily_logs l2 WHERE l2.task_id = l.task_id AND l2.date < ? AND l2.progress >= 100)
  `).all(id, weekStart, weekEnd, weekStart)

  // 本周有上报的任务与人数
  const reportedThisWeek = db.prepare(`
    SELECT COUNT(DISTINCT l.task_id) tasks, COUNT(DISTINCT l.user_id) users, COUNT(*) reports
    FROM daily_logs l JOIN tasks t ON t.id = l.task_id
    WHERE t.project_id = ? AND l.date BETWEEN ? AND ?
  `).get(id, weekStart, weekEnd)

  // 本周新增/解决问题（活动时间线）
  const issueActions = db.prepare(`
    SELECT action, COUNT(*) c FROM activities
    WHERE project_id = ? AND action IN ('issue.add','issue.resolve') AND substr(created_at,1,10) BETWEEN ? AND ?
    GROUP BY action
  `).all(id, weekStart, weekEnd)
  const newIssues = issueActions.find(a => a.action === 'issue.add')?.c || 0
  const resolvedIssues = issueActions.find(a => a.action === 'issue.resolve')?.c || 0

  // 逾期任务（截至周末/今天）
  const asOf = weekEnd > today() ? today() : weekEnd
  const overdue = list.filter(t => t.progress < 100 && t.end_date < asOf)
    .map(t => ({ id: t.id, name: t.name, end_date: t.end_date, progress: t.progress,
      owner_name: t.owner_id ? db.prepare('SELECT name FROM users WHERE id = ?').get(t.owner_id)?.name : null,
      days_overdue: daysBetween(t.end_date, asOf) }))
    .sort((a, b) => b.days_overdue - a.days_overdue)

  // 下周计划开始的任务
  const nextWeekStart = addDays(weekEnd, 1)
  const nextWeekEnd = addDays(nextWeekStart, 6)
  const nextWeek = list.filter(t => t.progress < 100 && t.start_date <= nextWeekEnd && t.end_date >= nextWeekStart)
    .map(t => ({ id: t.id, name: t.name, start_date: t.start_date, end_date: t.end_date, progress: t.progress,
      owner_name: t.owner_id ? db.prepare('SELECT name FROM users WHERE id = ?').get(t.owner_id)?.name : null }))

  // 关键路径风险
  const { schedule } = computeSchedule(tasks)
  const criticalRisks = list.filter(t => {
    const s = schedule.get(t.id)
    if (!s?.critical || t.progress >= 100) return false
    return t.end_date <= nextWeekEnd
  }).map(t => ({ id: t.id, name: t.name, end_date: t.end_date, progress: t.progress,
    owner_name: t.owner_id ? db.prepare('SELECT name FROM users WHERE id = ?').get(t.owner_id)?.name : null }))

  // 未解决问题
  const openIssues = db.prepare(`
    SELECT i.id, i.content, i.impact, t.name task_name, u.name reporter
    FROM task_issues i JOIN tasks t ON t.id = i.task_id LEFT JOIN users u ON u.id = i.user_id
    WHERE t.project_id = ? AND i.status IN ('open','in_progress') ORDER BY i.id DESC LIMIT 10
  `).all(id)

  // 本周活动（协作留痕摘要）
  const activities = db.prepare(`
    SELECT a.action, a.detail, a.created_at, u.name user_name FROM activities a
    LEFT JOIN users u ON u.id = a.user_id
    WHERE a.project_id = ? AND substr(a.created_at,1,10) BETWEEN ? AND ?
    ORDER BY a.id DESC LIMIT 15
  `).all(id, weekStart, weekEnd)

  // 本周工时与成本
  const weekCost = db.prepare(`
    SELECT ROUND(COALESCE(SUM(l.hours),0),1) hours,
           ROUND(COALESCE(SUM(CASE WHEN l.approval='approved' THEN l.hours * COALESCE(u.hourly_rate,0) ELSE 0 END),0),2) cost
    FROM daily_logs l JOIN tasks t ON t.id = l.task_id LEFT JOIN users u ON u.id = l.user_id
    WHERE t.project_id = ? AND l.date BETWEEN ? AND ? AND COALESCE(l.approval,'approved') != 'rejected'
  `).get(id, weekStart, weekEnd)

  // 本周高风险
  const highRisks = db.prepare(`
    SELECT id, title, probability, impact, strategy, owner_id, due_date
    FROM risks WHERE project_id = ? AND status = 'open' AND probability * impact >= 15
    ORDER BY probability * impact DESC LIMIT 10
  `).all(id).map(r => ({ ...r, score: r.probability * r.impact }))

  const costVisible = canViewCost(req.user, project)
  res.json({
    project: { id: project.id, name: project.name, owner_name: project.owner_name, status: project.status },
    week_start: weekStart, week_end: weekEnd,
    progress_start: progressStart, progress_end: progressEnd,
    progress_delta: Math.round((progressEnd - progressStart) * 10) / 10,
    done_this_week: doneThisWeek,
    reported: reportedThisWeek,
    hours: weekCost.hours || 0, cost: costVisible ? (weekCost.cost || 0) : null, cost_visible: costVisible,
    new_issues: newIssues, resolved_issues: resolvedIssues,
    overdue, next_week: nextWeek, critical_risks: criticalRisks,
    open_issues: openIssues, high_risks: highRisks, activities,
    total_tasks: list.length, done_total: list.filter(t => t.progress >= 100).length
  })
})

/* ================== 项目成员 ================== */
function memberRows(db, project) {
  const rows = db.prepare(`
    SELECT pm.user_id id, pm.role, pm.created_at, u.name, u.username, u.color, u.title
    FROM project_members pm JOIN users u ON u.id = pm.user_id
    WHERE pm.project_id = ?
  `).all(project.id)
  // 负责人始终展示为 owner（即使成员表旧数据缺失）
  if (project.owner_id && !rows.some(r => r.id === project.owner_id)) {
    const u = db.prepare('SELECT id, name, username, color, title FROM users WHERE id = ?').get(project.owner_id)
    if (u) rows.unshift({ ...u, role: 'owner', created_at: '' })
  }
  return rows.map(r => ({ ...r, role_label: ROLE_LABEL[r.role] || r.role }))
    .sort((a, b) => (a.role === 'owner' ? -1 : b.role === 'owner' ? 1 : a.id - b.id))
}

router.get('/:id/members', (req, res) => {
  const db = req.app.locals.db
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!checkProjectAccess(db, req.user, project.id)) return res.status(403).json({ message: '无权访问该项目' })
  res.json(memberRows(db, project))
})

router.post('/:id/members', (req, res) => {
  const db = req.app.locals.db
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canEditProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目负责人可管理成员' })
  const { user_id, role = 'viewer' } = req.body || {}
  if (!['editor', 'viewer'].includes(role)) return res.status(400).json({ message: '成员角色不合法' })
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(user_id)
  if (!u) return res.status(404).json({ message: '用户不存在' })
  if (Number(user_id) === Number(project.owner_id)) return res.status(400).json({ message: '负责人已是项目成员' })
  const exists = db.prepare('SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ?').get(project.id, user_id)
  if (exists) {
    db.prepare('UPDATE project_members SET role = ? WHERE project_id = ? AND user_id = ?').run(role, project.id, user_id)
  } else {
    db.prepare('INSERT INTO project_members (project_id, user_id, role) VALUES (?,?,?)').run(project.id, user_id, role)
  }
  logAudit(db, req, 'project.member_add', {
    target_type: 'project', target_id: project.id, detail: `添加项目成员 ${u.name}（${ROLE_LABEL[role]}）`,
    after: { user_id: u.id, name: u.name, role }
  })
  res.json(memberRows(db, project))
})

router.put('/:id/members/:uid', (req, res) => {
  const db = req.app.locals.db
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canEditProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目负责人可管理成员' })
  const { role } = req.body || {}
  if (!['editor', 'viewer'].includes(role)) return res.status(400).json({ message: '成员角色不合法' })
  if (Number(req.params.uid) === Number(project.owner_id)) return res.status(400).json({ message: '不能修改负责人的角色' })
  const info = db.prepare('UPDATE project_members SET role = ? WHERE project_id = ? AND user_id = ?').run(role, project.id, req.params.uid)
  if (!info.changes) return res.status(404).json({ message: '成员不存在' })
  logAudit(db, req, 'project.member_update', {
    target_type: 'project', target_id: project.id, detail: `调整成员角色为 ${ROLE_LABEL[role]}`,
    after: { user_id: Number(req.params.uid), role }
  })
  res.json(memberRows(db, project))
})

router.delete('/:id/members/:uid', (req, res) => {
  const db = req.app.locals.db
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canEditProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目负责人可管理成员' })
  if (Number(req.params.uid) === Number(project.owner_id)) return res.status(400).json({ message: '不能移除项目负责人' })
  const u = db.prepare('SELECT name FROM users WHERE id = ?').get(req.params.uid)
  db.prepare('DELETE FROM project_members WHERE project_id = ? AND user_id = ?').run(project.id, req.params.uid)
  logAudit(db, req, 'project.member_remove', {
    target_type: 'project', target_id: project.id, detail: `移除项目成员 ${u?.name || req.params.uid}`,
    before: { user_id: Number(req.params.uid), name: u?.name }
  })
  res.json(memberRows(db, project))
})

/** 风险登记册 */
const RISK_STRATEGIES = ['avoid', 'mitigate', 'transfer', 'accept']
const RISK_STATUSES = ['open', 'mitigated', 'closed']

router.get('/:id/risks', (req, res) => {
  const db = req.app.locals.db
  if (!checkProjectAccess(db, req.user, req.params.id)) return res.status(403).json({ message: '无权访问该项目' })
  const rows = db.prepare(`
    SELECT r.*, u.name owner_name, u.color owner_color, c.name creator_name
    FROM risks r
    LEFT JOIN users u ON u.id = r.owner_id
    LEFT JOIN users c ON c.id = r.created_by
    WHERE r.project_id = ?
    ORDER BY CASE r.status WHEN 'open' THEN 0 WHEN 'mitigated' THEN 1 ELSE 2 END,
             (r.probability * r.impact) DESC, r.id DESC
  `).all(req.params.id)
  res.json(rows.map(r => ({ ...r, score: r.probability * r.impact })))
})

router.post('/:id/risks', (req, res) => {
  const db = req.app.locals.db
  if (!checkProjectAccess(db, req.user, req.params.id)) return res.status(403).json({ message: '无权访问该项目' })
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!isProjectParticipant(db, req.user, project)) return res.status(403).json({ message: '只有项目成员可以登记风险' })
  if (rejectIfReadOnly(project, res)) return
  const { title, description = '', category = 'other', probability = 3, impact = 3, strategy = 'mitigate', owner_id = null, due_date = null } = req.body || {}
  if (!String(title || '').trim()) return res.status(400).json({ message: '风险标题必填' })
  const p = Number(probability), i = Number(impact)
  if (!Number.isInteger(p) || p < 1 || p > 5 || !Number.isInteger(i) || i < 1 || i > 5) {
    return res.status(400).json({ message: '概率和影响需为 1–5 的整数' })
  }
  if (!RISK_STRATEGIES.includes(strategy)) return res.status(400).json({ message: '应对策略无效' })
  if (!usersInTenant(db, owner_id)) return res.status(400).json({ message: '风险负责人不属于本企业' })
  const info = db.prepare(`
    INSERT INTO risks (project_id, title, description, category, probability, impact, strategy, owner_id, due_date, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?)
  `).run(req.params.id, String(title).trim().slice(0, 120), String(description).slice(0, 1000), category, p, i, strategy, owner_id || null, due_date || null, req.user.id)
  logActivity(db, { project_id: Number(req.params.id), user_id: req.user.id, action: 'risk.create', detail: `登记风险「${title}」（${p}×${i}=${p * i}）` })
  res.json({ id: info.lastInsertRowid })
})

router.put('/:id/risks/:rid', (req, res) => {
  const db = req.app.locals.db
  const risk = db.prepare('SELECT * FROM risks WHERE id = ? AND project_id = ?').get(req.params.rid, req.params.id)
  if (!risk) return res.status(404).json({ message: '风险不存在' })
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(risk.project_id)
  if (!canEditProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目经理/项目负责人可更新风险' })
  if (rejectIfReadOnly(project, res)) return
  const { title, description, category, probability, impact, strategy, owner_id, status, due_date } = req.body || {}
  const p = probability === undefined ? risk.probability : Number(probability)
  const i = impact === undefined ? risk.impact : Number(impact)
  if (!Number.isInteger(p) || p < 1 || p > 5 || !Number.isInteger(i) || i < 1 || i > 5) {
    return res.status(400).json({ message: '概率和影响需为 1–5 的整数' })
  }
  if (strategy !== undefined && !RISK_STRATEGIES.includes(strategy)) return res.status(400).json({ message: '应对策略无效' })
  if (status !== undefined && !RISK_STATUSES.includes(status)) return res.status(400).json({ message: '风险状态无效' })
  if (!usersInTenant(db, owner_id)) return res.status(400).json({ message: '风险负责人不属于本企业' })
  db.prepare(`
    UPDATE risks SET title=?, description=?, category=?, probability=?, impact=?, strategy=?, owner_id=?, status=?, due_date=?,
      updated_at=datetime('now','localtime') WHERE id=?
  `).run(
    (title ?? risk.title).slice(0, 120), (description ?? risk.description).slice(0, 1000),
    category ?? risk.category, p, i, strategy ?? risk.strategy,
    owner_id === undefined ? risk.owner_id : (owner_id || null),
    status ?? risk.status, due_date === undefined ? risk.due_date : (due_date || null), risk.id
  )
  logActivity(db, {
    project_id: risk.project_id, user_id: req.user.id,
    action: status === 'closed' ? 'risk.close' : 'risk.update',
    detail: `${status === 'closed' ? '关闭' : '更新'}风险「${title ?? risk.title}」（${p}×${i}=${p * i}）`
  })
  res.json({ message: '已保存' })
})

router.delete('/:id/risks/:rid', (req, res) => {
  const db = req.app.locals.db
  const risk = db.prepare('SELECT * FROM risks WHERE id = ? AND project_id = ?').get(req.params.rid, req.params.id)
  if (!risk) return res.status(404).json({ message: '风险不存在' })
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(risk.project_id)
  if (!canEditProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目经理/项目负责人可删除风险' })
  if (rejectIfReadOnly(project, res)) return
  db.prepare('DELETE FROM risks WHERE id = ?').run(risk.id)
  logActivity(db, { project_id: risk.project_id, user_id: req.user.id, action: 'risk.delete', detail: `删除风险「${risk.title}」` })
  res.json({ message: '风险已删除' })
})

/** 项目管理权限：管理员、项目负责人、项目 editor */
function canEditProject(db, user, project) {
  return canManageProject(db, user, project)
}

export default router
