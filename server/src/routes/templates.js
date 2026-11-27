import { Router } from 'express'
import { auth, managerOrAdmin } from '../auth.js'
import { canManageProject, ensureProjectMember, syncTaskAssignees } from '../permissions.js'
import { logActivity } from '../activity.js'
import { logAudit } from '../audit.js'
import { addDays, daysBetween, today } from '../utils.js'
import { estimateHoursFor } from '../progress.js'

const router = Router()
router.use(auth())

function projectOf(db, id) {
  return db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
}

/** 把一个项目捕获为可复用模板（任务树、依赖、里程碑、需求、文档文件夹） */
function captureProject(db, project) {
  const users = db.prepare('SELECT id, username FROM users').all()
  const uname = new Map(users.map(u => [u.id, u.username]))
  const tasks = db.prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY sort_order, id').all(project.id)
  const taskTid = new Map(tasks.map((t, i) => [t.id, i + 1]))
  const membersStmt = db.prepare('SELECT u.username FROM task_members tm JOIN users u ON u.id = tm.user_id WHERE tm.task_id = ? ORDER BY u.id')

  const milestones = db.prepare('SELECT * FROM milestones WHERE project_id = ? ORDER BY due_date, id').all(project.id)
  const milestoneMid = new Map(milestones.map((m, i) => [m.id, i + 1]))
  const requirements = db.prepare('SELECT * FROM requirements WHERE project_id = ? ORDER BY id').all(project.id)
  const reqRqid = new Map(requirements.map((r, i) => [r.id, i + 1]))
  const folders = db.prepare('SELECT * FROM document_folders WHERE project_id = ? ORDER BY sort_order, id').all(project.id)
  const folderFid = new Map(folders.map((f, i) => [f.id, i + 1]))
  // 让模板中的最早任务从第 0 天开始，避免实例化后出现项目开始前的任务
  const baseOffset = Math.min(0,
    ...tasks.map(t => daysBetween(project.start_date, t.start_date)),
    ...milestones.map(m => daysBetween(project.start_date, m.due_date))
  )

  return {
    version: 1,
    captured_at: new Date().toISOString(),
    requirements: requirements.map(r => ({
      rqid: reqRqid.get(r.id),
      title: r.title,
      description: r.description || '',
      status: r.status,
      priority: r.priority,
      source: r.source || '',
      owner_username: r.owner_id ? uname.get(r.owner_id) || '' : ''
    })),
    milestones: milestones.map(m => ({
      mid: milestoneMid.get(m.id),
      name: m.name,
      description: m.description || '',
      due_offset: daysBetween(project.start_date, m.due_date) - baseOffset,
      owner_username: m.owner_id ? uname.get(m.owner_id) || '' : ''
    })),
    tasks: tasks.map(t => ({
      tid: taskTid.get(t.id),
      parent_tid: t.parent_id ? taskTid.get(t.parent_id) || null : null,
      dep_tid: t.depends_on ? taskTid.get(t.depends_on) || null : null,
      name: t.name,
      description: t.description || '',
      start_offset: daysBetween(project.start_date, t.start_date) - baseOffset,
      end_offset: daysBetween(project.start_date, t.end_date) - baseOffset,
      priority: t.priority,
      estimate_hours: t.estimate_hours || 0,
      owner_username: t.owner_id ? uname.get(t.owner_id) || '' : '',
      member_usernames: membersStmt.all(t.id).map(r => r.username),
      milestone_mid: t.milestone_id ? milestoneMid.get(t.milestone_id) || null : null,
      requirement_rqid: t.requirement_id ? reqRqid.get(t.requirement_id) || null : null
    })),
    folders: folders.map(f => ({
      fid: folderFid.get(f.id),
      parent_fid: f.parent_id ? folderFid.get(f.parent_id) || null : null,
      name: f.name
    }))
  }
}

router.get('/templates', managerOrAdmin, (req, res) => {
  const db = req.app.locals.db
  const rows = db.prepare(`
    SELECT t.id, t.name, t.description, t.created_at, t.updated_at, t.created_by, u.name created_by_name, t.config_json
    FROM project_templates t LEFT JOIN users u ON u.id = t.created_by
    ORDER BY t.updated_at DESC, t.id DESC
  `).all()
  res.json(rows.map(r => {
    let cfg = {}
    try { cfg = JSON.parse(r.config_json || '{}') } catch { cfg = {} }
    return {
      id: r.id, name: r.name, description: r.description,
      created_at: r.created_at, updated_at: r.updated_at,
      created_by: r.created_by, created_by_name: r.created_by_name,
      task_count: cfg.tasks?.length || 0,
      milestone_count: cfg.milestones?.length || 0,
      requirement_count: cfg.requirements?.length || 0,
      folder_count: cfg.folders?.length || 0
    }
  }))
})

/** 把项目另存为模板 */
router.post('/projects/:projectId/templates', managerOrAdmin, (req, res) => {
  const db = req.app.locals.db
  const project = projectOf(db, req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canManageProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目负责人/编辑者可保存模板' })
  const name = String(req.body?.name || '').trim().slice(0, 60)
  if (!name) return res.status(400).json({ message: '模板名称不能为空' })
  const config = captureProject(db, project)
  const json = JSON.stringify(config)
  if (json.length > 500000) return res.status(400).json({ message: '项目内容过大，无法保存为模板（上限 500KB）' })
  const info = db.prepare('INSERT INTO project_templates (name, description, config_json, created_by) VALUES (?,?,?,?)')
    .run(name, String(req.body?.description || '').slice(0, 500), json, req.user.id)
  logActivity(db, { project_id: project.id, user_id: req.user.id, action: 'template.save', detail: `项目另存为模板「${name}」（${config.tasks.length} 个任务）` })
  logAudit(db, req, 'template.save', { target_type: 'project', target_id: project.id, detail: `另存为模板「${name}」`, after: { template_id: info.lastInsertRowid } })
  res.json({ id: info.lastInsertRowid, message: `模板「${name}」已保存（${config.tasks.length} 个任务）` })
})

/** 从模板创建项目 */
router.post('/templates/:id/create', managerOrAdmin, (req, res) => {
  const db = req.app.locals.db
  const tpl = db.prepare('SELECT * FROM project_templates WHERE id = ?').get(req.params.id)
  if (!tpl) return res.status(404).json({ message: '模板不存在' })
  const { name, code = '', description = '', start_date, end_date, owner_id, visibility = 'public' } = req.body || {}
  if (!name || !start_date || !end_date) return res.status(400).json({ message: '项目名称、起止日期必填' })
  if (end_date < start_date) return res.status(400).json({ message: '结束日期不能早于开始日期' })
  if (!['public', 'private'].includes(visibility)) return res.status(400).json({ message: '可见性不合法' })
  let cfg = {}
  try { cfg = JSON.parse(tpl.config_json || '{}') } catch { return res.status(400).json({ message: '模板数据损坏' }) }
  const owner = owner_id || req.user.id
  if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(owner)) return res.status(400).json({ message: '项目负责人不存在' })

  const userByName = new Map(db.prepare('SELECT id, username FROM users').all().map(u => [u.username, u.id]))
  const uid = uname => (uname ? userByName.get(uname) || null : null)

  let projectId
  const tx = db.transaction(() => {
    const info = db.prepare(`
      INSERT INTO projects (name, code, description, start_date, end_date, owner_id, status, visibility)
      VALUES (?,?,?,?,?,?, 'active', ?)
    `).run(name, code, description, start_date, end_date, owner, visibility)
    projectId = info.lastInsertRowid
    ensureProjectMember(db, projectId, owner, 'owner')

    // 需求
    const reqMap = new Map()
    const reqStmt = db.prepare(`
      INSERT INTO requirements (project_id, title, description, status, priority, owner_id, source, created_by)
      VALUES (?,?,?,?,?,?,?,?)
    `)
    for (const r of cfg.requirements || []) {
      const rInfo = reqStmt.run(projectId, String(r.title || '').slice(0, 100), String(r.description || '').slice(0, 2000),
        r.status || 'draft', r.priority || 'medium', uid(r.owner_username), String(r.source || '').slice(0, 100), req.user.id)
      reqMap.set(r.rqid, rInfo.lastInsertRowid)
    }

    // 里程碑
    const msMap = new Map()
    const msStmt = db.prepare(`
      INSERT INTO milestones (project_id, name, description, due_date, owner_id, created_by)
      VALUES (?,?,?,?,?,?)
    `)
    let msSort = 0
    for (const m of cfg.milestones || []) {
      const due = addDays(start_date, Number(m.due_offset) || 0)
      const mInfo = msStmt.run(projectId, String(m.name || '').slice(0, 60), String(m.description || '').slice(0, 500), due, uid(m.owner_username), req.user.id)
      msMap.set(m.mid, mInfo.lastInsertRowid)
      msSort++
    }

    // 任务
    const taskMap = new Map()
    const insertTask = db.prepare(`
      INSERT INTO tasks (project_id, parent_id, name, description, owner_id, start_date, end_date, status, priority, sort_order, estimate_hours, milestone_id, requirement_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    `)
    const addMember = db.prepare('INSERT OR IGNORE INTO task_members (task_id, user_id) VALUES (?,?)')
    let sort = 0
    for (const t of cfg.tasks || []) {
      const start = addDays(start_date, Number(t.start_offset) || 0)
      let end = addDays(start_date, Number(t.end_offset) || 0)
      if (end < start) end = start
      const ownerUid = uid(t.owner_username)
      const memberUids = (t.member_usernames || []).map(uid).filter(Boolean)
      const people = new Set([ownerUid, ...memberUids].filter(Boolean))
      const estimate = Number(t.estimate_hours) > 0 ? Number(t.estimate_hours) : estimateHoursFor(start, end, Math.max(1, people.size))
      const info2 = insertTask.run(
        projectId, null, String(t.name || '').slice(0, 60), String(t.description || '').slice(0, 4000),
        ownerUid, start, end, 'todo', t.priority || 'medium', ++sort, estimate,
        t.milestone_mid ? msMap.get(t.milestone_mid) || null : null,
        t.requirement_rqid ? reqMap.get(t.requirement_rqid) || null : null
      )
      taskMap.set(t.tid, info2.lastInsertRowid)
      if (ownerUid) addMember.run(info2.lastInsertRowid, ownerUid)
      memberUids.forEach(uid2 => addMember.run(info2.lastInsertRowid, uid2))
      syncTaskAssignees(db, info2.lastInsertRowid, projectId, ownerUid, memberUids)
    }
    // 父子与依赖
    const setParent = db.prepare('UPDATE tasks SET parent_id = ? WHERE id = ?')
    const setDep = db.prepare('UPDATE tasks SET depends_on = ? WHERE id = ?')
    for (const t of cfg.tasks || []) {
      const id = taskMap.get(t.tid)
      if (!id) continue
      if (t.parent_tid && taskMap.get(t.parent_tid)) setParent.run(taskMap.get(t.parent_tid), id)
      if (t.dep_tid && taskMap.get(t.dep_tid) && taskMap.get(t.dep_tid) !== id) setDep.run(taskMap.get(t.dep_tid), id)
    }

    // 文档文件夹
    const folderMap = new Map()
    const insertFolder = db.prepare('INSERT INTO document_folders (project_id, parent_id, name, sort_order, created_by) VALUES (?,?,?,?,?)')
    for (const f of cfg.folders || []) {
      const parentId = f.parent_fid ? folderMap.get(f.parent_fid) || null : null
      const fi = insertFolder.run(projectId, parentId, String(f.name || '未命名文件夹').slice(0, 60), f.fid || 0, req.user.id)
      folderMap.set(f.fid, fi.lastInsertRowid)
    }
  })
  try {
    tx()
  } catch (e) {
    return res.status(400).json({ message: `从模板创建失败：${e.message}` })
  }
  logActivity(db, { project_id: projectId, user_id: req.user.id, action: 'template.create_project', detail: `从模板「${tpl.name}」创建项目「${name}」` })
  logAudit(db, req, 'template.create_project', {
    target_type: 'project', target_id: projectId, detail: `从模板「${tpl.name}」创建项目「${name}」`,
    after: { template_id: tpl.id, name, start_date, end_date, visibility }
  })
  res.json({ id: projectId, message: `已从模板创建项目，共 ${cfg.tasks?.length || 0} 个任务` })
})

router.delete('/templates/:id', (req, res) => {
  const db = req.app.locals.db
  const tpl = db.prepare('SELECT * FROM project_templates WHERE id = ?').get(req.params.id)
  if (!tpl) return res.status(404).json({ message: '模板不存在' })
  if (tpl.created_by !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ message: '只能删除自己创建的模板' })
  db.prepare('DELETE FROM project_templates WHERE id = ?').run(tpl.id)
  logAudit(db, req, 'template.delete', { target_type: 'template', target_id: tpl.id, detail: `删除模板「${tpl.name}」` })
  res.json({ message: '模板已删除' })
})

export default router
