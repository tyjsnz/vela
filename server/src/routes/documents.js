import { Router } from 'express'
import multer from 'multer'
import fs from 'node:fs'
import path from 'node:path'
import { auth } from '../auth.js'
import { rejectIfReadOnly, isProjectReadOnly } from '../lifecycle.js'
import { logActivity } from '../activity.js'
import { canViewProject, canManageProject as canManageProjectPerm, isProjectParticipant, usersInTenant } from '../permissions.js'
import { uploadDir, uploadPath } from '../uploads.js'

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
      const ext = path.extname(file.originalname).slice(0, 12)
      cb(null, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`)
    }
  }),
  limits: { fileSize: 50 * 1024 * 1024 }
})

const router = Router()
router.use(auth())

const CATEGORIES = ['requirement', 'design', 'technical', 'test', 'meeting', 'acceptance', 'contract', 'plan', 'other', 'task-attachment', 'overview']

function canManageProject(db, user, project) {
  return canManageProjectPerm(db, user, project)
}

function canAccessProject(db, user, projectId) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId)
  return canViewProject(db, user, project)
}

function projectOf(db, projectId) {
  return db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId)
}

function documentOf(db, docId) {
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId)
  if (!doc) return null
  const project = projectOf(db, doc.project_id)
  return { doc, project }
}

function canManageDoc(db, user, doc, project) {
  return canManageProject(db, user, project) || doc.created_by === user.id || doc.owner_id === user.id
}

function docListSql() {
  return `
    SELECT d.*, f.name folder_name, u.name owner_name, c.name creator_name,
           t.name task_name, v.version, v.file_name, v.size, v.mime, v.content, v.change_note,
           v.created_at version_at, vu.name version_user,
           (SELECT COUNT(*) FROM document_versions dv WHERE dv.document_id = d.id) version_count
    FROM documents d
    LEFT JOIN document_folders f ON f.id = d.folder_id
    LEFT JOIN users u ON u.id = d.owner_id
    LEFT JOIN users c ON c.id = d.created_by
    LEFT JOIN tasks t ON t.id = d.task_id
    LEFT JOIN document_versions v ON v.id = d.current_version_id
    LEFT JOIN users vu ON vu.id = v.uploaded_by
  `
}

function notifyDocument(db, project, doc, fromUser, action, version) {
  const recipients = new Set()
  if (project.owner_id) recipients.add(project.owner_id)
  if (doc.task_id) {
    const owner = db.prepare('SELECT owner_id FROM tasks WHERE id = ?').get(doc.task_id)?.owner_id
    if (owner) recipients.add(owner)
  }
  recipients.delete(fromUser.id)
  const stmt = db.prepare('INSERT INTO notifications (project_id, task_id, from_user, to_user, type, message) VALUES (?,?,?,?,?,?)')
  const suffix = version ? `（v${version.version}：${version.change_note || '更新版本'}）` : ''
  recipients.forEach(uid => stmt.run(
    project.id, doc.task_id || null, fromUser.id, uid, 'mention',
    `${fromUser.name} ${action}文档「${doc.title}」${suffix}`
  ))
}

/* ================== 文件夹 ================== */

router.get('/projects/:projectId/document-folders', (req, res) => {
  const db = req.app.locals.db
  if (!canAccessProject(db, req.user, req.params.projectId)) return res.status(403).json({ message: '无权访问该项目' })
  const rows = db.prepare(`
    SELECT f.*, (SELECT COUNT(*) FROM documents d WHERE d.folder_id = f.id AND d.deleted_at IS NULL) doc_count
    FROM document_folders f WHERE f.project_id = ? ORDER BY f.sort_order, f.id
  `).all(req.params.projectId)
  res.json(rows)
})

router.post('/projects/:projectId/document-folders', (req, res) => {
  const db = req.app.locals.db
  const project = projectOf(db, req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canManageProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目经理/项目负责人可管理文件夹' })
  if (rejectIfReadOnly(project, res)) return
  const name = String(req.body?.name || '').trim()
  if (!name) return res.status(400).json({ message: '请输入文件夹名称' })
  const parentId = req.body?.parent_id || null
  if (parentId) {
    const parent = db.prepare('SELECT id FROM document_folders WHERE id = ? AND project_id = ?').get(parentId, project.id)
    if (!parent) return res.status(400).json({ message: '父文件夹不存在' })
  }
  const sort = db.prepare('SELECT COALESCE(MAX(sort_order),0)+1 s FROM document_folders WHERE project_id = ?').get(project.id).s
  const info = db.prepare('INSERT INTO document_folders (project_id, parent_id, name, sort_order, created_by) VALUES (?,?,?,?,?)')
    .run(project.id, parentId, name.slice(0, 40), sort, req.user.id)
  logActivity(db, { project_id: project.id, user_id: req.user.id, action: 'document.folder', detail: `新建文档文件夹「${name}」` })
  res.json({ id: info.lastInsertRowid })
})

router.put('/document-folders/:fid', (req, res) => {
  const db = req.app.locals.db
  const folder = db.prepare('SELECT * FROM document_folders WHERE id = ?').get(req.params.fid)
  if (!folder) return res.status(404).json({ message: '文件夹不存在' })
  const project = projectOf(db, folder.project_id)
  if (!canManageProject(db, req.user, project)) return res.status(403).json({ message: '无权修改文件夹' })
  if (rejectIfReadOnly(project, res)) return
  const name = String(req.body?.name ?? folder.name).trim()
  if (!name) return res.status(400).json({ message: '文件夹名称不能为空' })
  db.prepare('UPDATE document_folders SET name = ?, sort_order = ? WHERE id = ?')
    .run(name.slice(0, 40), Number(req.body?.sort_order ?? folder.sort_order), folder.id)
  res.json({ message: '已保存' })
})

router.delete('/document-folders/:fid', (req, res) => {
  const db = req.app.locals.db
  const folder = db.prepare('SELECT * FROM document_folders WHERE id = ?').get(req.params.fid)
  if (!folder) return res.status(404).json({ message: '文件夹不存在' })
  const project = projectOf(db, folder.project_id)
  if (!canManageProject(db, req.user, project)) return res.status(403).json({ message: '无权删除文件夹' })
  if (rejectIfReadOnly(project, res)) return
  db.prepare('DELETE FROM document_folders WHERE id = ?').run(folder.id)
  logActivity(db, { project_id: project.id, user_id: req.user.id, action: 'document.folder', detail: `删除文档文件夹「${folder.name}」` })
  res.json({ message: '文件夹已删除，文档已移动到未分类' })
})

/* ================== 文档列表 / 详情 ================== */

router.get('/projects/:projectId/documents', (req, res) => {
  const db = req.app.locals.db
  if (!canAccessProject(db, req.user, req.params.projectId)) return res.status(403).json({ message: '无权访问该项目' })
  const cond = ['d.project_id = ?', 'd.deleted_at IS NULL']
  const args = [req.params.projectId]
  if (req.query.task_id) { cond.push('d.task_id = ?'); args.push(req.query.task_id) }
  if (req.query.folder_id) { cond.push('d.folder_id = ?'); args.push(req.query.folder_id) }
  if (req.query.category) { cond.push('d.category = ?'); args.push(req.query.category) }
  const q = String(req.query.q || '').trim()
  if (q) {
    cond.push('(d.title LIKE ? OR d.description LIKE ? OR v.file_name LIKE ?)')
    const like = `%${q}%`
    args.push(like, like, like)
  }
  const rows = db.prepare(`${docListSql()} WHERE ${cond.join(' AND ')} ORDER BY d.updated_at DESC, d.id DESC`)
    .all(...args)
  res.json(rows.map(r => ({ ...r, content: r.doc_type === 'markdown' ? (r.content || '').slice(0, 160) : null })))
})

router.get('/documents/:id', (req, res) => {
  const db = req.app.locals.db
  const found = documentOf(db, req.params.id)
  if (!found || found.doc.deleted_at) return res.status(404).json({ message: '文档不存在' })
  if (!canAccessProject(db, req.user, found.doc.project_id)) return res.status(403).json({ message: '无权访问该文档' })
  const current = db.prepare('SELECT * FROM document_versions WHERE id = ?').get(found.doc.current_version_id)
  const versions = db.prepare(`
    SELECT v.id, v.version, v.file_name, v.size, v.mime, v.content, v.change_note, v.created_at, u.name uploaded_by_name
    FROM document_versions v LEFT JOIN users u ON u.id = v.uploaded_by
    WHERE v.document_id = ? ORDER BY v.version DESC
  `).all(found.doc.id)
  res.json({ ...found.doc, current, versions })
})

/* ================== 新建文档 / 上传 ================== */

router.post('/projects/:projectId/documents', upload.single('file'), (req, res) => {
  const db = req.app.locals.db
  const project = projectOf(db, req.params.projectId)
  if (!project) {
    if (req.file) fs.unlink(req.file.path, () => {})
    return res.status(404).json({ message: '项目不存在' })
  }
  if (!isProjectParticipant(db, req.user, project) && !canManageProject(db, req.user, project)) {
    if (req.file) fs.unlink(req.file.path, () => {})
    return res.status(403).json({ message: '只有项目成员可以上传文档' })
  }
  if (rejectIfReadOnly(project, res)) {
    if (req.file) fs.unlink(req.file.path, () => {})
    return
  }

  const isMarkdown = !req.file && (req.body?.doc_type === 'markdown' || typeof req.body?.content === 'string')
  const content = String(req.body?.content || '')
  if (!req.file && !isMarkdown) return res.status(400).json({ message: '请选择文件或填写 Markdown 内容' })
  if (isMarkdown && !content.trim()) return res.status(400).json({ message: 'Markdown 内容不能为空' })

  const title = String(req.body?.title || (req.file ? req.file.originalname : '')).trim()
  if (!title) return res.status(400).json({ message: '请输入文档标题' })
  const category = CATEGORIES.includes(req.body?.category) ? req.body.category : 'other'
  const taskId = req.body?.task_id ? Number(req.body.task_id) : null
  if (taskId) {
    const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND project_id = ?').get(taskId, project.id)
    if (!task) return res.status(400).json({ message: '关联任务不存在' })
  }
  const folderId = req.body?.folder_id ? Number(req.body.folder_id) : null
  if (folderId) {
    const folder = db.prepare('SELECT id FROM document_folders WHERE id = ? AND project_id = ?').get(folderId, project.id)
    if (!folder) return res.status(400).json({ message: '文件夹不存在' })
  }

  const info = db.prepare(`
    INSERT INTO documents (project_id, task_id, folder_id, title, category, description, doc_type, owner_id, created_by)
    VALUES (?,?,?,?,?,?,?,?,?)
  `).run(project.id, taskId, folderId, title.slice(0, 160), category, String(req.body?.description || '').slice(0, 1000),
    isMarkdown ? 'markdown' : 'file', req.user.id, req.user.id)

  const version = db.prepare(`
    INSERT INTO document_versions (document_id, version, file_name, stored_name, size, mime, content, change_note, uploaded_by)
    VALUES (?,?,?,?,?,?,?,?,?)
  `).run(
    info.lastInsertRowid, 1,
    isMarkdown ? `${title}.md` : req.file.originalname,
    isMarkdown ? null : req.file.filename,
    isMarkdown ? Buffer.byteLength(content) : req.file.size,
    isMarkdown ? 'text/markdown' : (req.file.mimetype || ''),
    isMarkdown ? content : '',
    String(req.body?.change_note || '初始版本').slice(0, 300),
    req.user.id
  )
  db.prepare('UPDATE documents SET current_version_id = ? WHERE id = ?').run(version.lastInsertRowid, info.lastInsertRowid)
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(info.lastInsertRowid)
  logActivity(db, {
    project_id: project.id, task_id: taskId, user_id: req.user.id, action: 'document.create',
    detail: `上传文档「${title}」${isMarkdown ? '（Markdown）' : ''}`
  })
  notifyDocument(db, project, doc, req.user, '上传了', null)
  res.json({ id: doc.id })
})

/* ================== 文档元数据 / 新版本 ================== */

router.put('/documents/:id', (req, res) => {
  const db = req.app.locals.db
  const found = documentOf(db, req.params.id)
  if (!found || found.doc.deleted_at) return res.status(404).json({ message: '文档不存在' })
  if (!canManageDoc(db, req.user, found.doc, found.project)) return res.status(403).json({ message: '无权修改该文档' })
  if (rejectIfReadOnly(found.project, res)) return
  const d = found.doc
  const title = String(req.body?.title ?? d.title).trim()
  if (!title) return res.status(400).json({ message: '文档标题不能为空' })
  const folderId = req.body?.folder_id === undefined ? d.folder_id : (req.body.folder_id ? Number(req.body.folder_id) : null)
  if (folderId) {
    const folder = db.prepare('SELECT id FROM document_folders WHERE id = ? AND project_id = ?').get(folderId, d.project_id)
    if (!folder) return res.status(400).json({ message: '文件夹不存在' })
  }
  const taskId = req.body?.task_id === undefined ? d.task_id : (req.body.task_id ? Number(req.body.task_id) : null)
  if (taskId) {
    const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND project_id = ?').get(taskId, d.project_id)
    if (!task) return res.status(400).json({ message: '关联任务不存在' })
  }
  const category = CATEGORIES.includes(req.body?.category) ? req.body.category : d.category
  if (!usersInTenant(db, req.body?.owner_id)) return res.status(400).json({ message: '文档负责人不属于本企业' })
  db.prepare(`
    UPDATE documents SET title = ?, category = ?, folder_id = ?, task_id = ?, description = ?, owner_id = ?,
      updated_at = datetime('now','localtime') WHERE id = ?
  `).run(
    title.slice(0, 160), category, folderId, taskId,
    String(req.body?.description ?? d.description).slice(0, 1000),
    req.body?.owner_id === undefined ? d.owner_id : (req.body.owner_id || null), d.id
  )
  logActivity(db, { project_id: d.project_id, task_id: taskId, user_id: req.user.id, action: 'document.update', detail: `更新文档信息「${title}」` })
  res.json({ message: '已保存' })
})

router.post('/documents/:id/versions', upload.single('file'), (req, res) => {
  const db = req.app.locals.db
  const found = documentOf(db, req.params.id)
  if (!found || found.doc.deleted_at) {
    if (req.file) fs.unlink(req.file.path, () => {})
    return res.status(404).json({ message: '文档不存在' })
  }
  if (!isProjectParticipant(db, req.user, found.project) && !canManageProject(db, req.user, found.project)) {
    if (req.file) fs.unlink(req.file.path, () => {})
    return res.status(403).json({ message: '只有项目成员可以更新文档版本' })
  }
  if (rejectIfReadOnly(found.project, res)) {
    if (req.file) fs.unlink(req.file.path, () => {})
    return
  }
  const changeNote = String(req.body?.change_note || '').trim()
  if (changeNote.length < 2) {
    if (req.file) fs.unlink(req.file.path, () => {})
    return res.status(400).json({ message: '请填写变更说明（至少 2 个字）' })
  }
  const doc = found.doc
  const isMarkdown = doc.doc_type === 'markdown'
  const content = String(req.body?.content || '')
  if (isMarkdown && !content.trim()) return res.status(400).json({ message: 'Markdown 内容不能为空' })
  if (!isMarkdown && !req.file) return res.status(400).json({ message: '请选择新版本文件' })

  const next = (db.prepare('SELECT COALESCE(MAX(version),0)+1 v FROM document_versions WHERE document_id = ?').get(doc.id).v)
  const version = db.prepare(`
    INSERT INTO document_versions (document_id, version, file_name, stored_name, size, mime, content, change_note, uploaded_by)
    VALUES (?,?,?,?,?,?,?,?,?)
  `).run(
    doc.id, next,
    isMarkdown ? `${doc.title}.md` : req.file.originalname,
    isMarkdown ? null : req.file.filename,
    isMarkdown ? Buffer.byteLength(content) : req.file.size,
    isMarkdown ? 'text/markdown' : (req.file.mimetype || ''),
    isMarkdown ? content : '',
    changeNote.slice(0, 300), req.user.id
  )
  db.prepare("UPDATE documents SET current_version_id = ?, updated_at = datetime('now','localtime') WHERE id = ?")
    .run(version.lastInsertRowid, doc.id)
  logActivity(db, {
    project_id: doc.project_id, task_id: doc.task_id, user_id: req.user.id, action: 'document.version',
    detail: `更新文档「${doc.title}」至 v${next}：${changeNote.slice(0, 80)}`
  })
  notifyDocument(db, found.project, doc, req.user, '更新了', { version: next, change_note: changeNote })
  res.json({ id: version.lastInsertRowid, version: next })
})

router.delete('/documents/:id', (req, res) => {
  const db = req.app.locals.db
  const found = documentOf(db, req.params.id)
  if (!found || found.doc.deleted_at) return res.status(404).json({ message: '文档不存在' })
  if (!canManageDoc(db, req.user, found.doc, found.project)) return res.status(403).json({ message: '无权删除该文档' })
  if (rejectIfReadOnly(found.project, res)) return
  db.prepare("UPDATE documents SET deleted_at = datetime('now','localtime') WHERE id = ?").run(found.doc.id)
  logActivity(db, { project_id: found.doc.project_id, task_id: found.doc.task_id, user_id: req.user.id, action: 'document.delete', detail: `删除文档「${found.doc.title}」` })
  res.json({ message: '文档已删除' })
})

/* ================== 下载 ================== */

router.get('/document-versions/:vid/download', (req, res) => {
  const db = req.app.locals.db
  const row = db.prepare(`
    SELECT v.*, d.title, d.doc_type, d.project_id, d.deleted_at FROM document_versions v
    JOIN documents d ON d.id = v.document_id WHERE v.id = ?
  `).get(req.params.vid)
  if (!row || row.deleted_at) return res.status(404).json({ message: '文件不存在' })
  if (!canAccessProject(db, req.user, row.project_id)) return res.status(403).json({ message: '无权下载该文件' })
  if (row.doc_type === 'markdown') {
    const name = `${row.title}-v${row.version}.md`
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8')
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`)
    return res.send(row.content || '')
  }
  const file = uploadPath(row.stored_name, req.tenantId)
  if (!file || !fs.existsSync(file)) return res.status(404).json({ message: '文件已丢失' })
  res.download(file, row.file_name || row.title)
})

/* ================== 项目概况 ================== */

function ensureOverview(db, project, user) {
  let doc = db.prepare("SELECT * FROM documents WHERE project_id = ? AND category = 'overview' AND deleted_at IS NULL").get(project.id)
  if (doc) return doc
  const title = '项目概况'
  const template = `# ${project.name} · 项目概况

## 项目背景

${project.description || '（待补充）'}

## 项目目标

- 

## 范围与交付物

- 

## 里程碑

- 

## 团队与职责

- 

## 关键依赖与风险

- 
`
  const info = db.prepare(`
    INSERT INTO documents (project_id, title, category, doc_type, owner_id, created_by, description)
    VALUES (?,?,?,?,?,?,?)
  `).run(project.id, title, 'overview', 'markdown', project.owner_id, user.id, '项目背景、目标、范围、里程碑与职责说明')
  const v = db.prepare(`
    INSERT INTO document_versions (document_id, version, file_name, size, mime, content, change_note, uploaded_by)
    VALUES (?,?,?,?,?,?,?,?)
  `).run(info.lastInsertRowid, 1, `${title}.md`, Buffer.byteLength(template), 'text/markdown', template, '初始化项目概况', user.id)
  db.prepare('UPDATE documents SET current_version_id = ? WHERE id = ?').run(v.lastInsertRowid, info.lastInsertRowid)
  return db.prepare('SELECT * FROM documents WHERE id = ?').get(info.lastInsertRowid)
}

router.get('/projects/:projectId/overview', (req, res) => {
  const db = req.app.locals.db
  const project = projectOf(db, req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canAccessProject(db, req.user, project.id)) return res.status(403).json({ message: '无权访问该项目' })
  const existing = db.prepare("SELECT * FROM documents WHERE project_id = ? AND category = 'overview' AND deleted_at IS NULL").get(project.id)
  if (!existing && isProjectReadOnly(project)) {
    return res.json({
      document: null,
      content: `# ${project.name} · 项目概况\n\n${project.description || '暂无项目概况。'}`,
      version: 0,
      versions: []
    })
  }
  const doc = existing || ensureOverview(db, project, req.user)
  const current = db.prepare('SELECT * FROM document_versions WHERE id = ?').get(doc.current_version_id)
  const versions = db.prepare(`
    SELECT v.id, v.version, v.change_note, v.created_at, u.name uploaded_by_name
    FROM document_versions v LEFT JOIN users u ON u.id = v.uploaded_by
    WHERE v.document_id = ? ORDER BY v.version DESC LIMIT 10
  `).all(doc.id)
  res.json({ document: doc, content: current?.content || '', version: current?.version || 1, versions })
})

router.put('/projects/:projectId/overview', (req, res) => {
  const db = req.app.locals.db
  const project = projectOf(db, req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canManageProject(db, req.user, project)) return res.status(403).json({ message: '仅管理员/项目经理/项目负责人可编辑项目概况' })
  if (rejectIfReadOnly(project, res)) return
  const content = String(req.body?.content || '')
  if (!content.trim()) return res.status(400).json({ message: '项目概况内容不能为空' })
  const doc = ensureOverview(db, project, req.user)
  const next = db.prepare('SELECT COALESCE(MAX(version),0)+1 v FROM document_versions WHERE document_id = ?').get(doc.id).v
  const note = String(req.body?.change_note || '更新项目概况').slice(0, 300)
  const v = db.prepare(`
    INSERT INTO document_versions (document_id, version, file_name, size, mime, content, change_note, uploaded_by)
    VALUES (?,?,?,?,?,?,?,?)
  `).run(doc.id, next, `${doc.title}.md`, Buffer.byteLength(content), 'text/markdown', content, note, req.user.id)
  db.prepare("UPDATE documents SET current_version_id = ?, updated_at = datetime('now','localtime') WHERE id = ?").run(v.lastInsertRowid, doc.id)
  logActivity(db, { project_id: project.id, user_id: req.user.id, action: 'document.overview', detail: `更新项目概况至 v${next}：${note}` })
  res.json({ message: '项目概况已保存', version: next })
})

export default router
