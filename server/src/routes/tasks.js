import { Router } from 'express'
import multer from 'multer'
import fs from 'node:fs'
import path from 'node:path'
import { auth } from '../auth.js'
import { buildTaskTree, calcLeafProgress, syncTaskProgress, taskHours, todayHours, taskHoursBreakdown, estimateHoursFor, suggestedDailyHours } from '../progress.js'
import { today, addDays, HOURS_PER_DAY } from '../utils.js'
import { computeSchedule, checkDependencyConflicts } from '../schedule.js'
import { logActivity } from '../activity.js'
import { rejectIfReadOnly, READ_ONLY_MESSAGE } from '../lifecycle.js'
import { canViewProject, canManageProject, canReportTask, canApproveProject, canViewCost, isProjectParticipant, syncTaskAssignees, usersInTenant } from '../permissions.js'
import { logAudit } from '../audit.js'
import { uploadDir, uploadPath, deleteUpload } from '../uploads.js'
import { pushImEvent } from '../im.js'
import { getStatusFlow, statusLabel, canTransition, FLOW_KEYS } from '../status-flow.js'

/** 修复 multipart 文件名的中文乱码（浏览器以 UTF-8 字节发送，busboy 按 latin1 解码） */
function fixName(name) {
  if (!name) return name
  const fixed = Buffer.from(name, 'latin1').toString('utf8')
  return fixed.includes('\uFFFD') ? name : fixed
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadDir(req.tenantId)),
    filename: (req, file, cb) => {
      file.originalname = fixName(file.originalname)
      const ext = path.extname(file.originalname).slice(0, 10)
      cb(null, Date.now() + '-' + Math.random().toString(36).slice(2, 8) + ext)
    }
  }),
  limits: { fileSize: 20 * 1024 * 1024 }
})

const router = Router()
router.use(auth())

function projectOf(db, taskId) {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId)
  if (!task) return null
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(task.project_id)
  return { task, project }
}

function canEdit(db, user, project) {
  return canManageProject(db, user, project)
}

/** 项目可见性：公开项目全员可见；私有项目仅管理员/负责人/成员 */
function canAccess(db, user, projectId) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId)
  return canViewProject(db, user, project)
}

function canReport(db, user, task) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(task.project_id)
  return canReportTask(db, user, task, project)
}

function canApprove(db, user, project) {
  return canApproveProject(user, project)
}

/** 设置依赖（FS），校验同项目、无自指、无环 */
function setDependency(db, project, taskId, dependsOn) {
  if (dependsOn === null || dependsOn === undefined || dependsOn === '') {
    db.prepare('UPDATE tasks SET depends_on = NULL WHERE id = ?').run(taskId)
    return { ok: true }
  }
  const pred = db.prepare('SELECT id, project_id FROM tasks WHERE id = ?').get(dependsOn)
  if (!pred) return { ok: false, message: '前置任务不存在' }
  if (pred.project_id !== project.id) return { ok: false, message: '前置任务必须属于同一项目' }
  if (Number(pred.id) === Number(taskId)) return { ok: false, message: '任务不能依赖自身' }
  // 环检测：从前置任务沿 depends_on 向上走，若能回到自身则成环
  let cur = pred
  let guard = 0
  while (cur && guard++ < 200) {
    if (Number(cur.id) === Number(taskId)) return { ok: false, message: '该依赖会形成循环，请检查' }
    cur = cur.depends_on ? db.prepare('SELECT id, depends_on FROM tasks WHERE id = ?').get(cur.depends_on) : null
  }
  db.prepare('UPDATE tasks SET depends_on = ? WHERE id = ?').run(Number(dependsOn), taskId)
  return { ok: true }
}

/** 任务树（含成员、权重、贡献度） */
router.get('/projects/:projectId/tasks', (req, res) => {
  const db = req.app.locals.db
  const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canAccess(db, req.user, project.id)) return res.status(403).json({ message: '无权访问该项目' })
  const tasks = db.prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY sort_order, id').all(req.params.projectId)
  const ids = tasks.map(t => t.id)
  const membersByTask = new Map()
  if (ids.length) {
    const ph = ids.map(() => '?').join(',')
    const rows = db.prepare(`
      SELECT tm.task_id, u.id, u.name, u.color, u.title FROM task_members tm
      JOIN users u ON u.id = tm.user_id WHERE tm.task_id IN (${ph})
    `).all(...ids)
    rows.forEach(r => {
      if (!membersByTask.has(r.task_id)) membersByTask.set(r.task_id, [])
      membersByTask.get(r.task_id).push({ id: r.id, name: r.name, color: r.color, title: r.title })
    })
  }
  const issueStmt = db.prepare("SELECT COUNT(*) c FROM task_issues WHERE task_id = ? AND status IN ('open','in_progress')")
  const todayStmt = db.prepare("SELECT COALESCE(SUM(hours), 0) h FROM daily_logs WHERE task_id = ? AND date = ? AND COALESCE(approval,'approved') != 'rejected'")
  // 工时汇总（用于展示与叶子任务进度校验：进度 = 累计工时 / 预估工时）
  const hoursMap = new Map()
  if (ids.length) {
    const ph2 = ids.map(() => '?').join(',')
    db.prepare(`SELECT task_id, SUM(hours) h FROM daily_logs WHERE task_id IN (${ph2}) AND COALESCE(approval,'approved') != 'rejected' GROUP BY task_id`)
      .all(...ids).forEach(r => hoursMap.set(r.task_id, Math.round(r.h * 10) / 10))
  }
  const parentIds = new Set(tasks.map(t => t.parent_id).filter(Boolean))
  tasks.forEach(t => {
    if (!parentIds.has(t.id)) t.progress = calcLeafProgress(hoursMap.get(t.id) || 0, t.estimate_hours, t.review_state)
  })
  const { schedule, project: sched } = computeSchedule(tasks)
  const tree = buildTaskTree(tasks, membersByTask)
  const totalWeight = tree.reduce((s, t) => s + t.weight, 0) || 1
  const walk = nodes => nodes.forEach(n => {
    n.owner = n.owner_id ? db.prepare('SELECT id, name, color, title FROM users WHERE id = ?').get(n.owner_id) : null
    n.open_issues = issueStmt.get(n.id).c
    n.total_hours = hoursMap.get(n.id) || 0
    n.today_hours = Math.round(todayStmt.get(n.id, today()).h * 10) / 10
    n.suggested_hours = n.is_leaf ? suggestedDailyHours(db, n) : 0
    n.weight_share = Math.round((n.weight / totalWeight) * 1000) / 10
    n.contribution = Math.round((n.weight / totalWeight) * n.progress * 10) / 10
    n.potential = Math.round((n.weight / totalWeight) * (100 - n.progress) * 10) / 10
    const s = schedule.get(n.id)
    if (s) {
      n.critical = s.critical
      n.float_days = s.float_days
      n.cpm_start = s.cpm_start
      n.cpm_end = s.cpm_end
    }
    n.depends_on = n.depends_on || null
    if (n.depends_on) {
      const p = tasks.find(t => t.id === n.depends_on)
      n.dep_name = p ? p.name : null
    }
    walk(n.children)
  })
  walk(tree)
  const conflicts = checkDependencyConflicts(tasks)
  res.json({
    tree,
    total_weight: totalWeight,
    project_progress: Math.round(tree.reduce((s, t) => s + t.weight * t.progress, 0) / totalWeight * 10) / 10,
    schedule: { ...sched, conflicts, critical_count: [...schedule.values()].filter(s => s.critical).length }
  })
})

/** 新建任务 / 子任务 */
router.post('/projects/:projectId/tasks', (req, res) => {
  const db = req.app.locals.db
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canEdit(db, req.user, project)) return res.status(403).json({ message: '无权在该项目中创建任务' })
  if (rejectIfReadOnly(project, res)) return
  const { name, parent_id = null, description = '', owner_id, start_date, end_date, priority = 'medium', status = 'todo', member_ids = [], depends_on = null, sprint_id = null, milestone_id = null, requirement_id = null, estimate_hours } = req.body || {}
  if (!name || !start_date || !end_date) return res.status(400).json({ message: '任务名称、起止日期必填' })
  if (end_date < start_date) return res.status(400).json({ message: '结束日期不能早于开始日期' })
  if (parent_id) {
    const parent = db.prepare('SELECT * FROM tasks WHERE id = ? AND project_id = ?').get(parent_id, project.id)
    if (!parent) return res.status(400).json({ message: '父任务不存在' })
  }
  if (sprint_id) {
    const sp = db.prepare('SELECT id FROM sprints WHERE id = ? AND project_id = ?').get(sprint_id, project.id)
    if (!sp) return res.status(400).json({ message: '迭代不存在' })
  }
  if (milestone_id) {
    const ms = db.prepare('SELECT id FROM milestones WHERE id = ? AND project_id = ?').get(milestone_id, project.id)
    if (!ms) return res.status(400).json({ message: '里程碑不存在' })
  }
  if (requirement_id) {
    const rq = db.prepare('SELECT id FROM requirements WHERE id = ? AND project_id = ?').get(requirement_id, project.id)
    if (!rq) return res.status(400).json({ message: '需求不存在' })
  }
  if (!usersInTenant(db, [owner_id, ...member_ids])) {
    return res.status(400).json({ message: '负责人或参与人不属于本企业' })
  }
  const people = new Set([owner_id, ...member_ids].filter(Boolean))
  const estimate = Number(estimate_hours) > 0
    ? Math.round(Number(estimate_hours) * 10) / 10
    : estimateHoursFor(start_date, end_date, Math.max(1, people.size))
  const sort = db.prepare('SELECT COALESCE(MAX(sort_order),0)+1 s FROM tasks WHERE project_id = ?').get(project.id).s
  const info = db.prepare(`
    INSERT INTO tasks (project_id, parent_id, name, description, owner_id, start_date, end_date, status, priority, sort_order, sprint_id, milestone_id, requirement_id, estimate_hours)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(project.id, parent_id, name, description, owner_id || null, start_date, end_date, status, priority, sort, sprint_id || null, milestone_id || null, requirement_id || null, estimate)
  if (requirement_id) db.prepare("UPDATE requirements SET status = 'in_progress', updated_at = datetime('now','localtime') WHERE id = ? AND status IN ('draft','approved')").run(requirement_id)
  const taskId = info.lastInsertRowid
  const dep = setDependency(db, project, taskId, depends_on)
  if (!dep.ok) {
    db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId)
    return res.status(400).json({ message: dep.message })
  }
  const addMember = db.prepare('INSERT OR IGNORE INTO task_members (task_id, user_id) VALUES (?,?)')
  member_ids.forEach(uid => addMember.run(taskId, uid))
  if (owner_id) addMember.run(taskId, owner_id)
  syncTaskAssignees(db, taskId, project.id, owner_id, member_ids)
  if (String(description || '').trim()) {
    db.prepare('INSERT INTO task_description_versions (task_id, content, change_note, user_id) VALUES (?,?,?,?)')
      .run(taskId, description, '创建任务时填写', req.user.id)
  }
  logActivity(db, { project_id: project.id, task_id: taskId, user_id: req.user.id, action: 'task.create', detail: `新建任务「${name}」` })
  res.json({ id: taskId })
})

/** WBS 拖拽排序 / 调整层级：提交项目下全部任务的有序清单 */
router.post('/projects/:projectId/tasks/reorder', (req, res) => {
  const db = req.app.locals.db
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canEdit(db, req.user, project)) return res.status(403).json({ message: '无权调整该项目任务' })
  if (rejectIfReadOnly(project, res)) return
  const items = Array.isArray(req.body?.items) ? req.body.items : []
  const all = db.prepare('SELECT id, parent_id, sort_order, name FROM tasks WHERE project_id = ?').all(project.id)
  if (!items.length || items.length !== all.length) return res.status(400).json({ message: '任务清单不完整，请刷新后重试' })
  const byId = new Map(all.map(t => [t.id, t]))
  const parentOf = new Map()
  for (const it of items) {
    const id = Number(it?.id)
    if (!byId.has(id) || parentOf.has(id)) return res.status(400).json({ message: '任务数据无效，请刷新后重试' })
    const raw = it.parent_id
    const pid = raw === null || raw === undefined || raw === '' ? null : Number(raw)
    if (pid !== null && !byId.has(pid)) return res.status(400).json({ message: '父任务必须属于同一项目' })
    parentOf.set(id, pid)
  }
  // 环检测：每个节点沿 parent_id 向上走，不能回到自身或已经过的节点
  for (const id of parentOf.keys()) {
    const seen = new Set()
    let cur = parentOf.get(id)
    while (cur !== null) {
      if (cur === id || seen.has(cur)) return res.status(400).json({ message: '任务层级不能形成循环' })
      seen.add(cur)
      cur = parentOf.get(cur)
    }
  }
  const updates = items.map((it, i) => ({ id: Number(it.id), parent_id: parentOf.get(Number(it.id)), sort_order: i + 1 }))
  const changed = updates.filter(u => u.parent_id !== byId.get(u.id).parent_id || u.sort_order !== byId.get(u.id).sort_order)
  db.transaction(() => {
    const stmt = db.prepare("UPDATE tasks SET parent_id = ?, sort_order = ?, updated_at = datetime('now','localtime') WHERE id = ?")
    updates.forEach(u => stmt.run(u.parent_id, u.sort_order, u.id))
  })()
  const first = changed[0]
  const detail = first
    ? `调整任务顺序/层级：「${byId.get(first.id).name}」移动到${first.parent_id ? `「${byId.get(first.parent_id).name}」下` : '顶层'}`
    : '调整任务顺序'
  logActivity(db, { project_id: project.id, task_id: first?.id || null, user_id: req.user.id, action: 'task.reorder', detail })
  logAudit(db, req, 'task.reorder', {
    target_type: 'task', target_id: first?.id || null, detail,
    before: Object.fromEntries(changed.map(u => [u.id, { parent_id: byId.get(u.id).parent_id, sort_order: byId.get(u.id).sort_order }])),
    after: Object.fromEntries(changed.map(u => [u.id, { parent_id: u.parent_id, sort_order: u.sort_order }]))
  })
  res.json({ message: '顺序已保存', updated: updates.length })
})

router.get('/tasks/:id', (req, res) => {
  const db = req.app.locals.db
  const found = projectOf(db, req.params.id)
  if (!found) return res.status(404).json({ message: '任务不存在' })
  if (!canAccess(db, req.user, found.project.id)) return res.status(403).json({ message: '无权访问该项目任务' })
  const { task } = found
  const members = db.prepare(`
    SELECT u.id, u.name, u.color, u.title FROM task_members tm JOIN users u ON u.id = tm.user_id WHERE tm.task_id = ?
  `).all(task.id)
  const owner = task.owner_id ? db.prepare('SELECT id, name, color, title FROM users WHERE id = ?').get(task.owner_id) : null
  const issues = db.prepare(`
    SELECT i.*, u.name reporter, a.name assignee_name, a.color assignee_color
    FROM task_issues i LEFT JOIN users u ON u.id = i.user_id
    LEFT JOIN users a ON a.id = i.assignee_id
    WHERE i.task_id = ? ORDER BY CASE i.status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 WHEN 'resolved' THEN 2 ELSE 3 END, i.id DESC
  `).all(task.id)
  const logs = db.prepare(`
    SELECT l.*, u.name user_name, u.color user_color FROM daily_logs l LEFT JOIN users u ON u.id = l.user_id
    WHERE l.task_id = ? ORDER BY l.date DESC
  `).all(task.id)
  const parent = task.parent_id ? db.prepare('SELECT id, name FROM tasks WHERE id = ?').get(task.parent_id) : null
  // 父任务进度按子任务工期加权计算（与列表/项目进度口径一致）；叶子任务按工时计算
  let progress = task.progress
  const all = db.prepare('SELECT * FROM tasks WHERE project_id = ?').all(task.project_id)
  const kids = all.filter(t => t.parent_id === task.id)
  const totalHours = taskHours(db, task.id)
  const todayH = todayHours(db, task.id)
  if (kids.length) {
    const leaves = all.filter(t => !all.some(c => c.parent_id === t.id))
    const own = leaves.filter(l => l.id === task.id || isDescendant(db, l.id, task.id))
    const w = own.reduce((s, t) => s + Math.max(1, Math.round((new Date(t.end_date) - new Date(t.start_date)) / 86400000) + 1), 0) || 1
    progress = Math.round(own.reduce((s, t) => s + Math.max(1, Math.round((new Date(t.end_date) - new Date(t.start_date)) / 86400000) + 1) * t.progress, 0) / w * 10) / 10
    if (progress >= 100) task.status = 'done'
    else if (progress > 0 && task.status === 'todo') task.status = 'in_progress'
  } else {
    progress = calcLeafProgress(totalHours, task.estimate_hours, task.review_state)
  }
  const attachments = db.prepare(`
    SELECT a.id, a.name, a.size, a.mime, a.created_at, u.name uploader
    FROM task_attachments a LEFT JOIN users u ON u.id = a.user_id
    WHERE a.task_id = ? ORDER BY a.id DESC
  `).all(task.id)
  const comments = db.prepare(`
    SELECT c.id, c.content, c.created_at, c.user_id, u.name, u.color, u.title
    FROM task_comments c LEFT JOIN users u ON u.id = c.user_id
    WHERE c.task_id = ? ORDER BY c.id
  `).all(task.id)
  const pred = task.depends_on
    ? db.prepare('SELECT id, name, end_date, progress FROM tasks WHERE id = ?').get(task.depends_on) : null
  const sprint = task.sprint_id
    ? db.prepare('SELECT id, name, start_date, end_date, status FROM sprints WHERE id = ?').get(task.sprint_id) : null
  const milestone = task.milestone_id
    ? db.prepare('SELECT id, name, due_date, status FROM milestones WHERE id = ?').get(task.milestone_id) : null
  const requirement = task.requirement_id
    ? db.prepare('SELECT id, title, status, priority FROM requirements WHERE id = ?').get(task.requirement_id) : null
  const reviewer = task.confirmed_by
    ? db.prepare('SELECT id, name FROM users WHERE id = ?').get(task.confirmed_by) : null
  // 关键路径信息
  const allTasks = db.prepare('SELECT * FROM tasks WHERE project_id = ?').all(task.project_id)
  const { schedule } = computeSchedule(allTasks)
  const sched = schedule.get(task.id)
  const conflicts = checkDependencyConflicts(allTasks).filter(c => c.task_id === task.id || c.pred_id === task.id)
  res.json({
    ...task, progress, owner, members, issues, logs, parent, attachments, comments,
    pred, sprint, milestone, requirement, reviewer,
    total_hours: totalHours,
    today_hours: todayH,
    suggested_hours: kids.length ? 0 : suggestedDailyHours(db, task),
    hours_breakdown: (() => {
      const b = taskHoursBreakdown(db, task.id)
      if (canViewCost(req.user, found.project)) return { ...b, cost_visible: true }
      // 非负责人/管理员看不到金额，仅保留工时口径
      const strip = x => ({ hours: x?.hours ?? 0 })
      return { approved: strip(b.approved), pending: strip(b.pending), rejected: strip(b.rejected), cost_visible: false }
    })(),
    cost_visible: canViewCost(req.user, found.project),
    is_leaf: kids.length === 0,
    critical: sched?.critical ?? false,
    float_days: sched?.float_days ?? null,
    dep_conflicts: conflicts
  })
})

/** 上传附件 */
router.post('/tasks/:id/attachments', upload.single('file'), (req, res) => {
  const db = req.app.locals.db
  const found = projectOf(db, req.params.id)
  if (!found) {
    if (req.file) fs.unlink(req.file.path, () => {})
    return res.status(404).json({ message: '任务不存在' })
  }
  if (!isProjectParticipant(db, req.user, found.project) && !canReport(db, req.user, found.task)) {
    if (req.file) fs.unlink(req.file.path, () => {})
    return res.status(403).json({ message: '只有项目成员可以上传附件' })
  }
  if (rejectIfReadOnly(found.project, res)) {
    if (req.file) fs.unlink(req.file.path, () => {})
    return
  }
  if (!req.file) return res.status(400).json({ message: '请选择文件' })
  const info = db.prepare(`
    INSERT INTO task_attachments (task_id, user_id, name, stored, size, mime) VALUES (?,?,?,?,?,?)
  `).run(found.task.id, req.user.id, req.file.originalname, req.file.filename, req.file.size, req.file.mimetype || '')
  logActivity(db, { project_id: found.project.id, task_id: found.task.id, user_id: req.user.id, action: 'attach.upload', detail: `上传附件「${req.file.originalname}」` })
  res.json({
    id: info.lastInsertRowid, name: req.file.originalname, size: req.file.size,
    mime: req.file.mimetype || '', uploader: req.user.name,
    created_at: new Date().toISOString().slice(0, 19).replace('T', ' ')
  })
})

/** 下载/预览附件 */
router.get('/attachments/:id', (req, res) => {
  const db = req.app.locals.db
  const att = db.prepare(`
    SELECT a.*, t.project_id FROM task_attachments a JOIN tasks t ON t.id = a.task_id WHERE a.id = ?
  `).get(req.params.id)
  if (!att) return res.status(404).json({ message: '附件不存在' })
  if (!canAccess(db, req.user, att.project_id)) return res.status(403).json({ message: '无权访问该附件' })
  const file = uploadPath(att.stored, req.tenantId)
  if (!file || !fs.existsSync(file)) return res.status(404).json({ message: '文件已丢失' })
  res.download(file, att.name)
})

/** 删除附件 */
router.delete('/attachments/:id', (req, res) => {
  const db = req.app.locals.db
  const att = db.prepare(`
    SELECT a.*, t.project_id FROM task_attachments a JOIN tasks t ON t.id = a.task_id WHERE a.id = ?
  `).get(req.params.id)
  if (!att) return res.status(404).json({ message: '附件不存在' })
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(att.project_id)
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(att.task_id)
  const mine = att.user_id === req.user.id
  if (!canEdit(db, req.user, project) && !mine && !canReport(db, req.user, task)) {
    return res.status(403).json({ message: '无权删除该附件' })
  }
  if (rejectIfReadOnly(project, res)) return
  db.prepare('DELETE FROM task_attachments WHERE id = ?').run(att.id)
  deleteUpload(att.stored, req.tenantId)
  res.json({ message: '附件已删除' })
})

router.put('/tasks/:id', (req, res) => {
  const db = req.app.locals.db
  const found = projectOf(db, req.params.id)
  if (!found) return res.status(404).json({ message: '任务不存在' })
  const { task, project } = found
  if (!canEdit(db, req.user, project)) return res.status(403).json({ message: '无权修改该项目任务' })
  if (rejectIfReadOnly(project, res)) return
  const { name, description, owner_id, start_date, end_date, priority, status, member_ids, depends_on, sprint_id, milestone_id, requirement_id, estimate_hours } = req.body || {}
  if (!usersInTenant(db, [owner_id, ...(Array.isArray(member_ids) ? member_ids : [])])) {
    return res.status(400).json({ message: '负责人或参与人不属于本企业' })
  }
  if (start_date && end_date && end_date < start_date) return res.status(400).json({ message: '结束日期不能早于开始日期' })
  if (sprint_id !== undefined && sprint_id !== null && sprint_id !== '') {
    const sp = db.prepare('SELECT id FROM sprints WHERE id = ? AND project_id = ?').get(sprint_id, project.id)
    if (!sp) return res.status(400).json({ message: '迭代不存在' })
  }
  if (milestone_id !== undefined && milestone_id !== null && milestone_id !== '') {
    const ms = db.prepare('SELECT id FROM milestones WHERE id = ? AND project_id = ?').get(milestone_id, project.id)
    if (!ms) return res.status(400).json({ message: '里程碑不存在' })
  }
  if (requirement_id !== undefined && requirement_id !== null && requirement_id !== '') {
    const rq = db.prepare('SELECT id FROM requirements WHERE id = ? AND project_id = ?').get(requirement_id, project.id)
    if (!rq) return res.status(400).json({ message: '需求不存在' })
  }
  // 依赖校验先行，失败不落库
  if (depends_on !== undefined) {
    const probe = setDependency(db, project, task.id, depends_on)
    if (!probe.ok) return res.status(400).json({ message: probe.message })
    // setDependency 已写入，后续 UPDATE 不再包含该字段
  }
  const rescheduled = (start_date && start_date !== task.start_date) || (end_date && end_date !== task.end_date)
  // 完成必须走验收：未验收时不允许直接把状态改成 done
  let nextStatus = status ?? task.status
  if (nextStatus === 'done' && task.review_state !== 'approved') nextStatus = 'in_progress'
  // 进度不再接受人工设置，仅由工时与验收计算；这里允许管理者校准预估工时
  const nextEstimate = Number(estimate_hours) > 0 ? Math.round(Number(estimate_hours) * 10) / 10 : task.estimate_hours
  db.prepare(`
    UPDATE tasks SET name=?, description=?, owner_id=?, start_date=?, end_date=?, priority=?, status=?,
      estimate_hours=?, sprint_id=?, milestone_id=?, requirement_id=?, updated_at=datetime('now','localtime') WHERE id=?
  `).run(
    name ?? task.name, description ?? task.description, owner_id === undefined ? task.owner_id : owner_id,
    start_date ?? task.start_date, end_date ?? task.end_date, priority ?? task.priority,
    nextStatus,
    nextEstimate,
    sprint_id === undefined ? task.sprint_id : (sprint_id || null),
    milestone_id === undefined ? task.milestone_id : (milestone_id || null),
    requirement_id === undefined ? task.requirement_id : (requirement_id || null),
    task.id
  )
  const reqId = requirement_id === undefined ? task.requirement_id : requirement_id
  if (reqId) db.prepare("UPDATE requirements SET status = 'in_progress', updated_at = datetime('now','localtime') WHERE id = ? AND status IN ('draft','approved')").run(reqId)
  if (description !== undefined && description !== task.description) {
    db.prepare('INSERT INTO task_description_versions (task_id, content, change_note, user_id) VALUES (?,?,?,?)')
      .run(task.id, String(description || ''), String(req.body?.description_note || '更新任务说明').slice(0, 200), req.user.id)
  }
  if (Array.isArray(member_ids)) {
    db.prepare('DELETE FROM task_members WHERE task_id = ?').run(task.id)
    const stmt = db.prepare('INSERT OR IGNORE INTO task_members (task_id, user_id) VALUES (?,?)')
    member_ids.forEach(uid => stmt.run(task.id, uid))
    if (owner_id) stmt.run(task.id, owner_id)
    syncTaskAssignees(db, task.id, project.id, owner_id ?? task.owner_id, member_ids)
  }
  // 预估工时变化后，按工时重新计算叶子任务进度
  if (Number(nextEstimate) !== Number(task.estimate_hours)) {
    syncTaskProgress(db, task.id)
    logActivity(db, {
      project_id: project.id, task_id: task.id, user_id: req.user.id, action: 'task.update',
      detail: `调整「${name ?? task.name}」预估工时为 ${nextEstimate} 小时`
    })
  }
  // 活动记录
  if (rescheduled) {
    logActivity(db, {
      project_id: project.id, task_id: task.id, user_id: req.user.id, action: 'task.reschedule',
      detail: `「${name ?? task.name}」排期调整为 ${start_date ?? task.start_date} ~ ${end_date ?? task.end_date}`
    })
    logAudit(db, req, 'task.reschedule', {
      target_type: 'task', target_id: task.id, detail: `调整任务「${task.name}」排期`,
      before: { start_date: task.start_date, end_date: task.end_date },
      after: { start_date: start_date ?? task.start_date, end_date: end_date ?? task.end_date }
    })
  } else if (Number(nextEstimate) === Number(task.estimate_hours)) {
    logActivity(db, {
      project_id: project.id, task_id: task.id, user_id: req.user.id, action: 'task.update',
      detail: `更新任务「${name ?? task.name}」`
    })
  }
  // 依赖冲突提示（不阻断，返回给前端展示）
  const all = db.prepare('SELECT * FROM tasks WHERE project_id = ?').all(project.id)
  const conflicts = checkDependencyConflicts(all).filter(c => c.task_id === task.id)
  res.json({ message: '已保存', conflicts })
})

router.delete('/tasks/:id', (req, res) => {
  const db = req.app.locals.db
  const found = projectOf(db, req.params.id)
  if (!found) return res.status(404).json({ message: '任务不存在' })
  if (!canEdit(db, req.user, found.project)) return res.status(403).json({ message: '无权删除该项目任务' })
  if (rejectIfReadOnly(found.project, res)) return
  db.prepare('SELECT stored FROM task_attachments WHERE task_id = ?').all(found.task.id)
    .forEach(a => deleteUpload(a.stored, req.tenantId))
  db.prepare('DELETE FROM tasks WHERE id = ?').run(found.task.id)
  logActivity(db, { project_id: found.project.id, task_id: null, user_id: req.user.id, action: 'task.delete', detail: `删除任务「${found.task.name}」` })
  logAudit(db, req, 'task.delete', {
    target_type: 'task', target_id: found.task.id, detail: `删除任务「${found.task.name}」`,
    before: { name: found.task.name, project_id: found.project.id, start_date: found.task.start_date, end_date: found.task.end_date }
  })
  res.json({ message: '任务已删除' })
})

/** DoD 验收：项目经理/管理员通过或驳回完成的任务 */
router.post('/tasks/:id/review', (req, res) => {
  const db = req.app.locals.db
  const found = projectOf(db, req.params.id)
  if (!found) return res.status(404).json({ message: '任务不存在' })
  const { task, project } = found
  if (!canApprove(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目负责人可验收' })
  if (rejectIfReadOnly(project, res)) return
  const approve = req.body?.approve !== false
  const comment = (req.body?.comment || '').slice(0, 300)

  if (approve) {
    db.prepare(`
      UPDATE tasks SET progress = 100, status = 'done', review_state = 'approved',
        confirmed_by = ?, confirmed_at = datetime('now','localtime'), updated_at = datetime('now','localtime')
      WHERE id = ?
    `).run(req.user.id, task.id)
    logActivity(db, { project_id: project.id, task_id: task.id, user_id: req.user.id, action: 'review.approve', detail: `验收通过「${task.name}」${comment ? '：' + comment : ''}` })
    // 通知上报人
    const lastLog = db.prepare('SELECT user_id FROM daily_logs WHERE task_id = ? ORDER BY id DESC LIMIT 1').get(task.id)
    if (lastLog?.user_id && lastLog.user_id !== req.user.id) {
      db.prepare('INSERT INTO notifications (project_id, task_id, from_user, to_user, type, message) VALUES (?,?,?,?,?,?)')
        .run(project.id, task.id, req.user.id, lastLog.user_id, 'mention',
          `${req.user.name} 验收通过任务「${task.name}」${comment ? '：' + comment : ''}`)
    }
    return res.json({ message: '验收通过', review_state: 'approved' })
  }

  // 驳回：撤销验收，进度回到按工时计算的真实值（封顶 99%）
  db.prepare(`
    UPDATE tasks SET status = 'in_progress', review_state = 'none',
      confirmed_by = NULL, confirmed_at = NULL, updated_at = datetime('now','localtime')
    WHERE id = ?
  `).run(task.id)
  syncTaskProgress(db, task.id)
  logActivity(db, { project_id: project.id, task_id: task.id, user_id: req.user.id, action: 'review.reject', detail: `验收驳回「${task.name}」${comment ? '：' + comment : ''}` })
  const lastLog = db.prepare('SELECT user_id FROM daily_logs WHERE task_id = ? ORDER BY id DESC LIMIT 1').get(task.id)
  if (lastLog?.user_id && lastLog.user_id !== req.user.id) {
    db.prepare('INSERT INTO notifications (project_id, task_id, from_user, to_user, type, message) VALUES (?,?,?,?,?,?)')
      .run(project.id, task.id, req.user.id, lastLog.user_id, 'mention',
        `${req.user.name} 驳回了任务「${task.name}」的完成申报${comment ? '：' + comment : '，请继续完善'}`)
  }
  res.json({ message: '已驳回', review_state: 'none' })
})

/** 任务说明历史版本 */
router.get('/tasks/:id/description-versions', (req, res) => {
  const db = req.app.locals.db
  const found = projectOf(db, req.params.id)
  if (!found) return res.status(404).json({ message: '任务不存在' })
  if (!canAccess(db, req.user, found.project.id)) return res.status(403).json({ message: '无权访问该项目任务' })
  const rows = db.prepare(`
    SELECT v.id, v.content, v.change_note, v.created_at, v.user_id, u.name user_name
    FROM task_description_versions v LEFT JOIN users u ON u.id = v.user_id
    WHERE v.task_id = ? ORDER BY v.id DESC LIMIT 30
  `).all(found.task.id)
  res.json(rows)
})

/** 任务评论 */
router.post('/tasks/:id/comments', (req, res) => {
  const db = req.app.locals.db
  const found = projectOf(db, req.params.id)
  if (!found) return res.status(404).json({ message: '任务不存在' })
  if (!isProjectParticipant(db, req.user, found.project) && !canReport(db, req.user, found.task)) {
    return res.status(403).json({ message: '只有项目成员可以评论' })
  }
  if (rejectIfReadOnly(found.project, res)) return
  const content = (req.body?.content || '').trim().slice(0, 1000)
  if (!content) return res.status(400).json({ message: '评论内容不能为空' })
  const info = db.prepare('INSERT INTO task_comments (task_id, user_id, content) VALUES (?,?,?)')
    .run(found.task.id, req.user.id, content)
  logActivity(db, { project_id: found.project.id, task_id: found.task.id, user_id: req.user.id, action: 'comment.add', detail: `评论「${found.task.name}」：${content.slice(0, 80)}` })
  // @提及通知：被 @ 的同事 + 任务负责人 + 项目负责人
  const recipients = new Set()
  if (found.task.owner_id) recipients.add(found.task.owner_id)
  if (found.project.owner_id) recipients.add(found.project.owner_id)
  const mentioned = db.prepare('SELECT id, name FROM users').all()
    .filter(u => u.id !== req.user.id && content.includes(`@${u.name}`))
  const mentionIds = new Set(mentioned.map(u => u.id))
  mentioned.forEach(u => recipients.add(u.id))
  recipients.delete(req.user.id)
  const stmt = db.prepare('INSERT INTO notifications (project_id, task_id, from_user, to_user, type, message) VALUES (?,?,?,?,?,?)')
  recipients.forEach(uid => stmt.run(
    found.project.id, found.task.id, req.user.id, uid,
    mentionIds.has(uid) ? 'mention' : 'comment',
    mentionIds.has(uid)
      ? `${req.user.name} 在「${found.task.name}」的评论中 @了你：${content.slice(0, 60)}`
      : `${req.user.name} 在「${found.task.name}」中评论：${content.slice(0, 60)}`
  ))
  pushImEvent(db, 'comment', {
    text: `${req.user.name} 在「${found.task.name}」中评论：${content.slice(0, 60)}`,
    project_id: found.project.id, task_id: found.task.id
  })
  res.json({ id: info.lastInsertRowid, mentioned: mentioned.map(u => u.id) })
})

router.delete('/comments/:id', (req, res) => {
  const db = req.app.locals.db
  const c = db.prepare('SELECT * FROM task_comments WHERE id = ?').get(req.params.id)
  if (!c) return res.status(404).json({ message: '评论不存在' })
  const found = projectOf(db, c.task_id)
  const mine = c.user_id === req.user.id
  if (!mine && !canEdit(db, req.user, found?.project)) return res.status(403).json({ message: '只能删除自己的评论' })
  if (found?.project && rejectIfReadOnly(found.project, res)) return
  db.prepare('DELETE FROM task_comments WHERE id = ?').run(c.id)
  res.json({ message: '已删除' })
})

/** 任务活动时间线 */
router.get('/tasks/:id/activities', (req, res) => {
  const db = req.app.locals.db
  const found = projectOf(db, req.params.id)
  if (!found) return res.status(404).json({ message: '任务不存在' })
  if (!canAccess(db, req.user, found.project.id)) return res.status(403).json({ message: '无权访问该项目任务' })
  const rows = db.prepare(`
    SELECT a.id, a.action, a.detail, a.created_at, a.user_id, u.name user_name, u.color user_color
    FROM activities a LEFT JOIN users u ON u.id = a.user_id
    WHERE a.task_id = ? ORDER BY a.id DESC LIMIT 50
  `).all(found.task.id)
  res.json(rows)
})

/** 项目活动时间线（审计/协作留痕） */
router.get('/projects/:projectId/activities', (req, res) => {
  const db = req.app.locals.db
  if (!canAccess(db, req.user, req.params.projectId)) return res.status(403).json({ message: '无权访问该项目' })
  const limit = Math.min(Number(req.query.limit) || 50, 200)
  const rows = db.prepare(`
    SELECT a.*, u.name user_name, u.color user_color, t.name task_name
    FROM activities a
    LEFT JOIN users u ON u.id = a.user_id
    LEFT JOIN tasks t ON t.id = a.task_id
    WHERE a.project_id = ? ORDER BY a.id DESC LIMIT ?
  `).all(req.params.projectId, limit)
  res.json(rows)
})

/** 执行人更新任务状态（开始 / 受阻 / 暂停；完成需工时达标后走验收） */
router.post('/tasks/:id/status', (req, res) => {
  const db = req.app.locals.db
  const found = projectOf(db, req.params.id)
  if (!found) return res.status(404).json({ message: '任务不存在' })
  const { task, project } = found
  if (!canReport(db, req.user, task) && !canEdit(db, req.user, project)) {
    return res.status(403).json({ message: '只有该任务的负责人/参与人可更新状态' })
  }
  if (rejectIfReadOnly(project, res)) return
  if (db.prepare('SELECT COUNT(*) c FROM tasks WHERE parent_id = ?').get(task.id).c > 0) {
    return res.status(400).json({ message: '父任务状态由子任务汇总，请更新具体子任务' })
  }
  if (['pending', 'approved'].includes(task.review_state)) {
    return res.status(400).json({ message: '任务已提交验收或已验收，不能再修改执行状态' })
  }
  const status = req.body?.status
  const flow = getStatusFlow(db, project.id)
  if (!FLOW_KEYS.includes(status)) {
    return res.status(400).json({ message: '状态只能是执行状态；完成请通过工时达标后提交验收' })
  }
  if (!canTransition(flow, task.status, status)) {
    return res.status(400).json({ message: `当前状态不能流转为「${statusLabel(flow, status)}」` })
  }
  if (status === 'todo' && task.progress > 0) {
    return res.status(400).json({ message: '任务已有工时记录，不能退回未开始；如需说明请标记受阻或暂停' })
  }
  if (status === task.status) return res.json({ status, message: '状态未变化' })

  db.prepare("UPDATE tasks SET status = ?, updated_at = datetime('now','localtime') WHERE id = ?").run(status, task.id)
  const label = statusLabel(flow, status)
  logActivity(db, {
    project_id: project.id, task_id: task.id, user_id: req.user.id, action: 'task.status',
    detail: `「${task.name}」状态更新为 ${label}`
  })
  if (status === 'blocked' && project.owner_id && project.owner_id !== req.user.id) {
    db.prepare('INSERT INTO notifications (project_id, task_id, from_user, to_user, type, message) VALUES (?,?,?,?,?,?)')
      .run(project.id, task.id, req.user.id, project.owner_id, 'mention',
        `${req.user.name} 将任务「${task.name}」标记为受阻，请关注并协调`)
  }
  res.json({ status, message: `状态已更新为「${label}」` })
})

/** 填报工时（进度由系统按「累计工时 / 预估工时」计算，不再接受人工进度） */
router.post('/tasks/:id/progress', (req, res) => {
  const db = req.app.locals.db
  const found = projectOf(db, req.params.id)
  if (!found) return res.status(404).json({ message: '任务不存在' })
  const { task, project } = found
  if (!canReport(db, req.user, task) && !canEdit(db, req.user, project)) {
    return res.status(403).json({ message: '只有该任务的负责人/参与人可填报工时' })
  }
  if (rejectIfReadOnly(project, res)) return
  if (req.body?.progress !== undefined && req.body?.hours === undefined) {
    return res.status(400).json({ message: '进度由系统按工时自动计算，请填写今日投入工时' })
  }
  const kids = db.prepare('SELECT COUNT(*) c FROM tasks WHERE parent_id = ?').get(task.id).c
  if (kids > 0) return res.status(400).json({ message: '父任务进度由子任务汇总，请给具体子任务填报工时' })

  const hours = Number(req.body?.hours)
  const note = (req.body?.note || '').slice(0, 500)
  if (Number.isNaN(hours) || hours < 0 || hours > 24) {
    return res.status(400).json({ message: '今日投入工时需在 0–24 小时之间' })
  }
  const dayHours = Math.round(hours * 10) / 10
  const date = today()
  const isManager = ['admin', 'manager'].includes(req.user.role) || project.owner_id === req.user.id
  const approval = isManager ? 'approved' : 'pending'

  db.prepare(`
    INSERT INTO daily_logs (task_id, user_id, date, progress, hours, approval, approved_by, approved_at, note)
    VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(task_id, user_id, date) DO UPDATE SET
      hours = excluded.hours, note = excluded.note, approval = excluded.approval,
      approved_by = excluded.approved_by, approved_at = excluded.approved_at
  `).run(
    task.id, req.user.id, date, task.progress, dayHours, approval,
    isManager ? req.user.id : null,
    isManager ? new Date().toISOString().slice(0, 19).replace('T', ' ') : null,
    note
  )

  if (approval === 'pending' && project.owner_id && project.owner_id !== req.user.id) {
    pushImEvent(db, 'approval', {
      text: `${req.user.name} 在项目「${project.name}」的「${task.name}」填报 ${dayHours}h，等待工时审批（${date}）`,
      project_id: project.id, task_id: task.id
    })
  }

  const total = taskHours(db, task.id)
  const estimate = Number(task.estimate_hours) || 0
  const full = estimate > 0 && total >= estimate

  // DoD 验收流：工时达到预估 → 待验收；管理员/项目经理填报满 → 直接验收通过
  let reviewState = task.review_state
  let reviewMsg = ''
  if (full && reviewState !== 'approved') {
    if (isManager) {
      reviewState = 'approved'
      db.prepare(`UPDATE tasks SET confirmed_by = ?, confirmed_at = datetime('now','localtime') WHERE id = ?`)
        .run(req.user.id, task.id)
      reviewMsg = '，已直接验收通过'
    } else {
      const wasPending = reviewState === 'pending'
      reviewState = 'pending'
      reviewMsg = '，已提交验收，等待项目经理确认'
      if (!wasPending && project.owner_id && project.owner_id !== req.user.id) {
        const reviewText = `${req.user.name} 已填满「${task.name}」的预估工时（${total}/${estimate}h），请验收确认`
        db.prepare('INSERT INTO notifications (project_id, task_id, from_user, to_user, type, message) VALUES (?,?,?,?,?,?)')
          .run(project.id, task.id, req.user.id, project.owner_id, 'mention', reviewText)
        pushImEvent(db, 'review', { text: reviewText, project_id: project.id, task_id: task.id })
      }
    }
  } else if (!full && reviewState === 'pending') {
    reviewState = 'none'
    db.prepare('UPDATE tasks SET confirmed_by = NULL, confirmed_at = NULL WHERE id = ?').run(task.id)
  }

  db.prepare('UPDATE tasks SET review_state = ? WHERE id = ?').run(reviewState, task.id)
  const synced = syncTaskProgress(db, task.id)
  // 同一天多人填报时，统一该日日志的进度快照，保证历史趋势口径一致
  db.prepare('UPDATE daily_logs SET progress = ? WHERE task_id = ? AND date = ?').run(synced.progress, task.id, date)

  logActivity(db, {
    project_id: project.id, task_id: task.id, user_id: req.user.id, action: 'progress.report',
    detail: `填报「${task.name}」工时 ${dayHours}h（累计 ${Math.round(total * 10) / 10}/${estimate}h，系统计算进度 ${synced.progress}%）${note ? '：' + note.slice(0, 80) : ''}`
  })

  // 参与人收到工时填报提醒
  if (req.user.id !== task.owner_id && task.owner_id) {
    db.prepare(`
      INSERT INTO notifications (project_id, task_id, from_user, to_user, type, message)
      VALUES (?,?,?,?, 'mention', ?)
    `).run(project.id, task.id, req.user.id, task.owner_id,
      `${req.user.name} 为任务「${task.name}」填报 ${dayHours}h，当前进度 ${synced.progress}%${note ? '：' + note : ''}`)
  }

  res.json({
    message: `已填报 ${dayHours}h，累计 ${Math.round(total * 10) / 10}/${estimate}h，进度 ${synced.progress}%` + reviewMsg + (approval === 'pending' ? '，工时候审' : ''),
    progress: synced.progress,
    status: synced.status,
    review_state: reviewState,
    approval,
    hours_today: dayHours,
    total_hours: Math.round(total * 10) / 10,
    estimate_hours: estimate
  })
})

/** 项目工时列表（含审批状态、成本）——仅管理员/项目经理/项目负责人（审批人）可见 */
router.get('/projects/:projectId/timesheets', (req, res) => {
  const db = req.app.locals.db
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canApprove(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目负责人可查看工时审批' })
  const approval = req.query.approval
  const limit = Math.min(Number(req.query.limit) || 200, 500)
  const cond = ['pending', 'approved', 'rejected'].includes(approval) ? 'AND COALESCE(l.approval,\'approved\') = ?' : ''
  const rows = db.prepare(`
    SELECT l.id, l.task_id, l.user_id, l.date, l.hours, l.progress, l.note,
           COALESCE(l.approval, 'approved') approval, l.approved_at,
           t.name task_name, u.name user_name, u.color user_color,
           ROUND(l.hours * COALESCE(u.hourly_rate, 0), 2) cost
    FROM daily_logs l
    JOIN tasks t ON t.id = l.task_id
    LEFT JOIN users u ON u.id = l.user_id
    WHERE t.project_id = ? ${cond}
    ORDER BY l.date DESC, l.id DESC LIMIT ?
  `).all(...(cond ? [req.params.projectId, approval, limit] : [req.params.projectId, limit]))

  const sums = db.prepare(`
    SELECT COALESCE(l.approval, 'approved') approval, COUNT(*) c, ROUND(SUM(l.hours), 1) hours,
           ROUND(SUM(l.hours * COALESCE(u.hourly_rate, 0)), 2) cost
    FROM daily_logs l JOIN tasks t ON t.id = l.task_id LEFT JOIN users u ON u.id = l.user_id
    WHERE t.project_id = ? GROUP BY COALESCE(l.approval, 'approved')
  `).all(req.params.projectId)
  const summary = { pending: { count: 0, hours: 0, cost: 0 }, approved: { count: 0, hours: 0, cost: 0 }, rejected: { count: 0, hours: 0, cost: 0 } }
  sums.forEach(r => { summary[r.approval] = { count: r.c, hours: r.hours || 0, cost: r.cost || 0 } })
  res.json({ list: rows, summary })
})

/** 审批单条工时 */
router.post('/timesheets/:id/review', (req, res) => {
  const db = req.app.locals.db
  const log = db.prepare(`
    SELECT l.*, t.name task_name, t.estimate_hours, t.review_state, t.project_id
    FROM daily_logs l JOIN tasks t ON t.id = l.task_id WHERE l.id = ?
  `).get(req.params.id)
  if (!log) return res.status(404).json({ message: '工时记录不存在' })
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(log.project_id)
  if (!canApprove(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目负责人可审批工时' })
  if (rejectIfReadOnly(project, res)) return
  const approve = req.body?.approve !== false
  const comment = (req.body?.comment || '').slice(0, 200)
  const approval = approve ? 'approved' : 'rejected'

  db.prepare(`
    UPDATE daily_logs SET approval = ?, approved_by = ?, approved_at = datetime('now','localtime') WHERE id = ?
  `).run(approval, req.user.id, log.id)

  let synced = null
  if (!approve) {
    synced = syncTaskProgress(db, log.task_id)
    db.prepare('UPDATE daily_logs SET progress = ? WHERE task_id = ? AND date = ?').run(synced.progress, log.task_id, log.date)
    const total = taskHours(db, log.task_id)
    if (log.review_state === 'pending' && total < Number(log.estimate_hours)) {
      db.prepare("UPDATE tasks SET review_state = 'none', confirmed_by = NULL, confirmed_at = NULL WHERE id = ?").run(log.task_id)
    }
  }

  logActivity(db, {
    project_id: project.id, task_id: log.task_id, user_id: req.user.id,
    action: approve ? 'hours.approve' : 'hours.reject',
    detail: `${approve ? '审批通过' : '驳回'}工时「${log.task_name}」${log.date} ${log.hours}h${comment ? '：' + comment : ''}`
  })
  logAudit(db, req, approve ? 'timesheet.approve' : 'timesheet.reject', {
    target_type: 'task', target_id: log.task_id,
    detail: `${approve ? '审批通过' : '驳回'} ${log.date} 工时 ${log.hours}h${comment ? '：' + comment : ''}`,
    before: { approval: log.approval, hours: log.hours },
    after: { approval, comment }
  })
  if (log.user_id && log.user_id !== req.user.id) {
    db.prepare('INSERT INTO notifications (project_id, task_id, from_user, to_user, type, message) VALUES (?,?,?,?,?,?)')
      .run(project.id, log.task_id, req.user.id, log.user_id, 'mention',
        `${req.user.name} ${approve ? '审批通过' : '驳回'}了你 ${log.date} 在「${log.task_name}」填报的 ${log.hours}h 工时${comment ? '：' + comment : ''}`)
  }
  res.json({
    message: approve ? '工时已审批通过' : '工时已驳回',
    approval,
    progress: synced?.progress ?? log.progress
  })
})

/** 批量审批项目内全部待审工时 */
router.post('/projects/:projectId/timesheets/approve-all', (req, res) => {
  const db = req.app.locals.db
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canApprove(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目负责人可审批工时' })
  if (rejectIfReadOnly(project, res)) return
  const rows = db.prepare(`
    SELECT l.id, l.task_id, l.hours, l.date, t.name task_name FROM daily_logs l
    JOIN tasks t ON t.id = l.task_id
    WHERE t.project_id = ? AND COALESCE(l.approval, 'approved') = 'pending'
  `).all(project.id)
  if (!rows.length) return res.json({ message: '没有待审批的工时', count: 0 })
  const upd = db.prepare("UPDATE daily_logs SET approval = 'approved', approved_by = ?, approved_at = datetime('now','localtime') WHERE id = ?")
  rows.forEach(r => upd.run(req.user.id, r.id))
  logActivity(db, {
    project_id: project.id, user_id: req.user.id, action: 'hours.approve',
    detail: `批量审批通过 ${rows.length} 条工时（合计 ${Math.round(rows.reduce((s, r) => s + r.hours, 0) * 10) / 10}h）`
  })
  res.json({ message: `已审批通过 ${rows.length} 条工时`, count: rows.length })
})

/** 任务详情：对项目整体进度的影响 */
router.get('/tasks/:id/impact', (req, res) => {
  const db = req.app.locals.db
  const found = projectOf(db, req.params.id)
  if (!found) return res.status(404).json({ message: '任务不存在' })
  if (!canAccess(db, req.user, found.project.id)) return res.status(403).json({ message: '无权访问该项目任务' })
  const tasks = db.prepare('SELECT * FROM tasks WHERE project_id = ?').all(found.project.id)
  const leaves = tasks.filter(t => !tasks.some(c => c.parent_id === t.id))
  const total = leaves.reduce((s, t) => s + Math.max(1, Math.round((new Date(t.end_date) - new Date(t.start_date)) / 86400000) + 1), 0) || 1
  const self = tasks.find(t => t.id === found.task.id)
  const selfLeaves = leaves.filter(l => l.id === self.id || isDescendant(db, l.id, self.id))
  const weight = selfLeaves.reduce((s, t) => s + Math.max(1, Math.round((new Date(t.end_date) - new Date(t.start_date)) / 86400000) + 1), 0)
  const progress = self.progress
  res.json({
    weight, total_weight: total,
    weight_share: Math.round((weight / total) * 1000) / 10,
    contribution: Math.round((weight / total) * progress * 10) / 10,
    potential: Math.round((weight / total) * (100 - progress) * 10) / 10
  })
})

function isDescendant(db, candidateId, ancestorId) {
  let cur = db.prepare('SELECT parent_id FROM tasks WHERE id = ?').get(candidateId)
  let guard = 0
  while (cur?.parent_id && guard++ < 20) {
    if (cur.parent_id === ancestorId) return true
    cur = db.prepare('SELECT parent_id FROM tasks WHERE id = ?').get(cur.parent_id)
  }
  return false
}

/** 添加问题记录 */
router.get('/tasks/:id/issues', (req, res) => {
  const db = req.app.locals.db
  const found = projectOf(db, req.params.id)
  if (!found) return res.status(404).json({ message: '任务不存在' })
  if (!canAccess(db, req.user, found.project.id)) return res.status(403).json({ message: '无权访问该项目任务' })
  const issues = db.prepare(`
    SELECT i.*, u.name reporter, a.name assignee_name, a.color assignee_color
    FROM task_issues i LEFT JOIN users u ON u.id = i.user_id
    LEFT JOIN users a ON a.id = i.assignee_id
    WHERE i.task_id = ? ORDER BY CASE i.status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 WHEN 'resolved' THEN 2 ELSE 3 END, i.id DESC
  `).all(found.task.id)
  res.json(issues)
})

router.post('/tasks/:id/issues', (req, res) => {
  const db = req.app.locals.db
  const found = projectOf(db, req.params.id)
  if (!found) return res.status(404).json({ message: '任务不存在' })
  if (!isProjectParticipant(db, req.user, found.project) && !canReport(db, req.user, found.task)) {
    return res.status(403).json({ message: '只有项目成员可以登记问题' })
  }
  if (rejectIfReadOnly(found.project, res)) return
  const { content, impact = '', severity = 'normal', priority = 'medium', assignee_id = null, due_date = null } = req.body || {}
  if (!content) return res.status(400).json({ message: '缺陷/问题描述必填' })
  if (!['critical', 'major', 'normal', 'minor'].includes(severity)) return res.status(400).json({ message: '严重程度不合法' })
  if (!['high', 'medium', 'low'].includes(priority)) return res.status(400).json({ message: '优先级不合法' })
  if (assignee_id && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(assignee_id)) return res.status(400).json({ message: '处理人不存在' })
  if (due_date && !/^\d{4}-\d{2}-\d{2}$/.test(String(due_date))) return res.status(400).json({ message: '截止日期格式不正确' })
  const info = db.prepare(`
    INSERT INTO task_issues (task_id, user_id, content, impact, severity, priority, assignee_id, due_date)
    VALUES (?,?,?,?,?,?,?,?)
  `).run(found.task.id, req.user.id, content, impact, severity, priority, assignee_id || null, due_date || null)
  // 通知处理人、任务负责人与项目负责人
  const recipients = new Set()
  if (assignee_id) recipients.add(Number(assignee_id))
  if (found.task.owner_id) recipients.add(found.task.owner_id)
  if (found.project.owner_id) recipients.add(found.project.owner_id)
  recipients.delete(req.user.id)
  const msg = `任务「${found.task.name}」新增${severity === 'critical' ? '致命' : severity === 'major' ? '严重' : ''}缺陷：${content.slice(0, 60)}`
  const stmt = db.prepare('INSERT INTO notifications (project_id, task_id, from_user, to_user, type, message) VALUES (?,?,?,?,?,?)')
  recipients.forEach(uid => stmt.run(found.project.id, found.task.id, req.user.id, uid, 'issue', msg))
  pushImEvent(db, 'issue', { text: msg, project_id: found.project.id, task_id: found.task.id })
  logActivity(db, { project_id: found.project.id, task_id: found.task.id, user_id: req.user.id, action: 'issue.add', detail: `登记缺陷「${content.slice(0, 60)}」（${severity}）` })
  logAudit(db, req, 'issue.create', { target_type: 'task', target_id: found.task.id, detail: `登记缺陷「${content.slice(0, 40)}」`, after: { severity, priority, assignee_id, due_date } })
  res.json({ id: info.lastInsertRowid })
})

router.put('/issues/:id', (req, res) => {
  const db = req.app.locals.db
  const issue = db.prepare('SELECT * FROM task_issues WHERE id = ?').get(req.params.id)
  if (!issue) return res.status(404).json({ message: '问题不存在' })
  const found = projectOf(db, issue.task_id)
  if (!found) return res.status(404).json({ message: '任务不存在' })
  if (!isProjectParticipant(db, req.user, found.project) && !canReport(db, req.user, found.task) && issue.assignee_id !== req.user.id) {
    return res.status(403).json({ message: '只有项目成员或处理人可以更新缺陷' })
  }
  if (rejectIfReadOnly(found.project, res)) return
  const status = req.body?.status === undefined ? issue.status : req.body.status
  if (!['open', 'in_progress', 'resolved', 'closed', 'rejected'].includes(status)) {
    return res.status(400).json({ message: '缺陷状态不合法' })
  }
  // 状态流守卫：避免越级流转（如待处理直接关闭），重新打开仍需显式操作
  const allowedTransitions = {
    open: ['open', 'in_progress', 'rejected'],
    in_progress: ['in_progress', 'resolved', 'open'],
    resolved: ['resolved', 'closed', 'in_progress'],
    closed: ['closed', 'open'],
    rejected: ['rejected', 'open']
  }
  if (!allowedTransitions[issue.status].includes(status)) {
    return res.status(400).json({ message: `当前状态不能流转为「${status}」` })
  }
  const content = req.body?.content === undefined ? issue.content : String(req.body.content).trim()
  if (!content) return res.status(400).json({ message: '缺陷描述不能为空' })
  const severity = req.body?.severity === undefined ? issue.severity : req.body.severity
  if (!['critical', 'major', 'normal', 'minor'].includes(severity)) return res.status(400).json({ message: '严重程度不合法' })
  const priority = req.body?.priority === undefined ? issue.priority : req.body.priority
  if (!['high', 'medium', 'low'].includes(priority)) return res.status(400).json({ message: '优先级不合法' })
  const assigneeId = req.body?.assignee_id === undefined ? issue.assignee_id : (req.body.assignee_id ? Number(req.body.assignee_id) : null)
  if (assigneeId && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(assigneeId)) return res.status(400).json({ message: '处理人不存在' })
  const dueDate = req.body?.due_date === undefined ? issue.due_date : (req.body.due_date || null)
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(String(dueDate))) return res.status(400).json({ message: '截止日期格式不正确' })
  const isDone = ['resolved', 'closed'].includes(status)
  const resolvedAt = isDone ? (issue.resolved_at || new Date().toISOString().slice(0, 19).replace('T', ' ')) : null
  const resolvedBy = isDone ? (issue.resolved_by || req.user.id) : null
  db.prepare(`
    UPDATE task_issues SET content = ?, impact = ?, status = ?, severity = ?, priority = ?, assignee_id = ?, due_date = ?,
      resolved_at = ?, resolved_by = ?, updated_at = datetime('now','localtime') WHERE id = ?
  `).run(
    content, req.body?.impact === undefined ? issue.impact : String(req.body.impact).slice(0, 1000),
    status, severity, priority, assigneeId, dueDate, resolvedAt, resolvedBy, issue.id
  )
  const action = status !== issue.status
    ? (status === 'resolved' ? 'issue.resolve' : status === 'closed' ? 'issue.close' : status === 'in_progress' ? 'issue.start' : 'issue.update')
    : 'issue.update'
  logActivity(db, {
    project_id: found.project.id, task_id: issue.task_id, user_id: req.user.id, action,
    detail: `${status === 'resolved' ? '解决' : status === 'closed' ? '关闭' : status === 'in_progress' ? '开始处理' : '更新'}缺陷「${content.slice(0, 50)}」`
  })
  logAudit(db, req, 'issue.update', {
    target_type: 'task', target_id: issue.task_id, detail: `更新缺陷「${content.slice(0, 40)}」`,
    before: { status: issue.status, severity: issue.severity, priority: issue.priority, assignee_id: issue.assignee_id, due_date: issue.due_date },
    after: { status, severity, priority, assignee_id: assigneeId, due_date: dueDate }
  })
  // 指派变更时通知新处理人
  if (assigneeId && assigneeId !== issue.assignee_id && assigneeId !== req.user.id) {
    db.prepare('INSERT INTO notifications (project_id, task_id, from_user, to_user, type, message) VALUES (?,?,?,?,?,?)')
      .run(found.project.id, issue.task_id, req.user.id, assigneeId, 'issue', `你被指派处理「${found.task.name}」的缺陷：${content.slice(0, 60)}`)
  }
  res.json({ message: '缺陷已更新' })
})

/** 催办：给任务负责人/参与人发提醒 */
router.post('/tasks/:id/remind', (req, res) => {
  const db = req.app.locals.db
  const found = projectOf(db, req.params.id)
  if (!found) return res.status(404).json({ message: '任务不存在' })
  const { task, project } = found
  if (!canApprove(db, req.user, project) && !canEdit(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目负责人可催办' })
  if (rejectIfReadOnly(project, res)) return
  const recipients = new Set()
  if (task.owner_id) recipients.add(task.owner_id)
  db.prepare('SELECT user_id FROM task_members WHERE task_id = ?').all(task.id).forEach(r => recipients.add(r.user_id))
  recipients.delete(req.user.id)
  if (!recipients.size) return res.status(400).json({ message: '该任务还没有负责人或参与人' })
  // 关键路径提示：逾期/临期的关键任务催办时强调影响
  const all = db.prepare('SELECT * FROM tasks WHERE project_id = ?').all(project.id)
  const { schedule } = computeSchedule(all)
  const sched = schedule.get(task.id)
  const criticalHint = sched?.critical
    ? `（⚠ 关键路径任务，浮动时间 ${sched.float_days} 天，延期将直接顺延项目完工日）`
    : (sched ? `（浮动时间 ${sched.float_days} 天）` : '')
  const msg = (req.body?.message || `【催办】任务「${task.name}」当前进度 ${task.progress}%，计划截止 ${task.end_date}${criticalHint}，请尽快推进并更新进度`)
  const stmt = db.prepare('INSERT INTO notifications (project_id, task_id, from_user, to_user, type, message) VALUES (?,?,?,?,?,?)')
  recipients.forEach(uid => stmt.run(project.id, task.id, req.user.id, uid, 'remind', msg))
  pushImEvent(db, 'remind', { text: msg, project_id: project.id, task_id: task.id })
  logActivity(db, { project_id: project.id, task_id: task.id, user_id: req.user.id, action: 'remind', detail: `催办「${task.name}」给 ${recipients.size} 人` })
  res.json({ message: `已催办 ${recipients.size} 人`, critical: !!sched?.critical })
})

export default router
