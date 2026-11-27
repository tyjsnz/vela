import { Router } from 'express'
import multer from 'multer'
import ExcelJS from 'exceljs'
import { auth } from '../auth.js'
import { canViewProject, canManageProject, syncTaskAssignees } from '../permissions.js'
import { rejectIfReadOnly } from '../lifecycle.js'
import { logActivity } from '../activity.js'
import { logAudit } from '../audit.js'
import { today, fmtDate, HOURS_PER_DAY } from '../utils.js'
import { estimateHoursFor } from '../progress.js'

const router = Router()
router.use(auth())
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } })

const STATUS_LABEL = { todo: '未开始', in_progress: '进行中', blocked: '受阻', paused: '暂停', done: '已完成' }
const STATUS_MAP = {
  '未开始': 'todo', 'todo': 'todo',
  '进行中': 'in_progress', 'in_progress': 'in_progress',
  '受阻': 'blocked', 'blocked': 'blocked',
  '暂停': 'paused', 'paused': 'paused'
}
const PRIORITY_LABEL = { high: '高', medium: '中', low: '低' }
const PRIORITY_MAP = { '高': 'high', 'high': 'high', '中': 'medium', 'medium': 'medium', '低': 'low', 'low': 'low' }

const EXPORT_HEADERS = ['任务ID', '父任务ID', '父任务名称', '任务名称', '负责人', '参与人', '开始日期', '结束日期', '优先级', '状态', '预估工时', '前置任务ID', '前置任务名称', '说明']
const IMPORT_HEADERS = ['任务名称', '父任务名称', '负责人', '参与人', '开始日期', '结束日期', '优先级', '状态', '预估工时', '前置任务名称', '说明']

function csvCell(v) {
  const s = String(v ?? '')
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
function toCsv(rows) {
  return '\uFEFF' + rows.map(r => r.map(csvCell).join(',')).join('\r\n')
}
function parseCsv(text) {
  const src = String(text || '').replace(/^\uFEFF/, '')
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { field += '"'; i++ }
      else if (ch === '"') quoted = false
      else field += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { row.push(field); field = '' }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = '' }
    else if (ch === '\r') { /* 忽略 */ }
    else field += ch
  }
  if (field.length || row.length) { row.push(field); rows.push(row) }
  return rows.filter(r => r.some(c => String(c).trim() !== ''))
}
function decodeBuffer(buf) {
  let text = new TextDecoder('utf-8', { fatal: false }).decode(buf)
  if (text.includes('\uFFFD')) {
    try { text = new TextDecoder('gbk').decode(buf) } catch { /* 保持 utf-8 */ }
  }
  return text
}
function dateOk(d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false
  const dt = new Date(d + 'T00:00:00')
  return !Number.isNaN(dt.getTime())
}

function projectOf(db, id) {
  return db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
}
function sendCsv(res, filename, content) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8')
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`)
  res.setHeader('Cache-Control', 'no-store')
  res.send(content)
}

function exportRows(db, project) {
  const tasks = db.prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY sort_order, id').all(project.id)
  const byId = new Map(tasks.map(t => [t.id, t]))
  const userStmt = db.prepare('SELECT name FROM users WHERE id = ?')
  const membersStmt = db.prepare('SELECT u.name FROM task_members tm JOIN users u ON u.id = tm.user_id WHERE tm.task_id = ? ORDER BY u.id')
  const rows = []
  for (const t of tasks) {
    rows.push([
      t.id,
      t.parent_id || '',
      t.parent_id ? (byId.get(t.parent_id)?.name || '') : '',
      t.name,
      t.owner_id ? (userStmt.get(t.owner_id)?.name || '') : '',
      membersStmt.all(t.id).map(r => r.name).join('、'),
      t.start_date, t.end_date,
      PRIORITY_LABEL[t.priority] || t.priority,
      STATUS_LABEL[t.status] || t.status,
      t.estimate_hours || 0,
      t.depends_on || '',
      t.depends_on ? (byId.get(t.depends_on)?.name || '') : '',
      t.description || ''
    ])
  }
  return rows
}

function styleSheet(ws) {
  ws.getRow(1).font = { bold: true, color: { argb: 'FF1F2D3D' } }
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF3FF' } }
  ws.getRow(1).height = 22
  ws.views = [{ state: 'frozen', ySplit: 1 }]
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columnCount } }
}

async function sendXlsx(res, filename, headers, rows, sheetName = '任务清单') {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'Vela'
  wb.created = new Date()
  const ws = wb.addWorksheet(sheetName)
  ws.addRow(headers)
  rows.forEach(r => ws.addRow(r))
  styleSheet(ws)
  const widths = [10, 10, 22, 32, 12, 18, 13, 13, 10, 10, 12, 12, 22, 40]
  headers.forEach((h, i) => { ws.getColumn(i + 1).width = widths[i] || 16 })
  ws.eachRow((row, idx) => {
    if (idx === 1) return
    row.alignment = { vertical: 'middle', wrapText: false }
  })
  const buf = await wb.xlsx.writeBuffer()
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`)
  res.setHeader('Cache-Control', 'no-store')
  res.send(Buffer.from(buf))
}

function cellText(cell) {
  const v = cell?.value
  if (v == null) return ''
  if (v instanceof Date) return fmtDate(v)
  if (typeof v === 'object') {
    if (v.text != null) return String(v.text)
    if (v.result != null) return String(v.result)
    if (v.hyperlink) return String(v.text || v.hyperlink)
    return String(cell.text || '')
  }
  return String(v)
}

async function parseImportFile(file) {
  const name = String(file.originalname || '').toLowerCase()
  if (name.endsWith('.xlsx') || name.endsWith('.xlsm')) {
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(file.buffer)
    const ws = wb.worksheets[0]
    if (!ws) return []
    const rows = []
    ws.eachRow({ includeEmpty: false }, row => {
      const vals = []
      row.eachCell({ includeEmpty: true }, (cell, col) => { vals[col - 1] = cellText(cell) })
      rows.push(vals)
    })
    return rows.filter(r => r.some(c => String(c ?? '').trim() !== ''))
  }
  return parseCsv(decodeBuffer(file.buffer))
}

/** 导出任务清单 */
router.get('/projects/:projectId/tasks/export.csv', (req, res) => {
  const db = req.app.locals.db
  const project = projectOf(db, req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canViewProject(db, req.user, project)) return res.status(403).json({ message: '无权访问该项目' })
  const rows = [EXPORT_HEADERS, ...exportRows(db, project)]
  sendCsv(res, `${project.name}-任务清单-${today()}.csv`, toCsv(rows))
})

/** 导出原生 Excel */
router.get('/projects/:projectId/tasks/export.xlsx', async (req, res) => {
  const db = req.app.locals.db
  const project = projectOf(db, req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canViewProject(db, req.user, project)) return res.status(403).json({ message: '无权访问该项目' })
  try {
    await sendXlsx(res, `${project.name}-任务清单-${today()}.xlsx`, EXPORT_HEADERS, exportRows(db, project))
  } catch (e) {
    if (!res.headersSent) res.status(500).json({ message: '导出 Excel 失败：' + e.message })
  }
})

/** 导入模板 */
router.get('/projects/:projectId/tasks/import-template.csv', (req, res) => {
  const db = req.app.locals.db
  const project = projectOf(db, req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canManageProject(db, req.user, project)) return res.status(403).json({ message: '无权导入任务' })
  const sample = [
    ['示例：需求调研', '', 'admin', '', today(), today(), '高', '未开始', 8, '', '此行仅作示例，可删除'],
    ['示例：需求评审', '示例：需求调研', '', 'lisi', today(), today(), '中', '未开始', 4, '示例：需求调研', '子任务 + 前置任务示例']
  ]
  sendCsv(res, '任务导入模板.csv', toCsv([IMPORT_HEADERS, ...sample]))
})

/** 原生 Excel 导入模板 */
router.get('/projects/:projectId/tasks/import-template.xlsx', async (req, res) => {
  const db = req.app.locals.db
  const project = projectOf(db, req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canManageProject(db, req.user, project)) return res.status(403).json({ message: '无权导入任务' })
  const sample = [
    ['示例：需求调研', '', 'admin', '', today(), today(), '高', '未开始', 8, '', '此行仅作示例，可删除'],
    ['示例：需求评审', '示例：需求调研', '', 'lisi', today(), today(), '中', '未开始', 4, '示例：需求调研', '子任务 + 前置任务示例']
  ]
  try {
    const wb = new ExcelJS.Workbook()
    wb.creator = 'Vela'
    const ws = wb.addWorksheet('任务导入')
    ws.addRow(IMPORT_HEADERS)
    sample.forEach(r => ws.addRow(r))
    styleSheet(ws)
    const widths = [32, 22, 12, 18, 13, 13, 10, 10, 12, 22, 40]
    IMPORT_HEADERS.forEach((h, i) => { ws.getColumn(i + 1).width = widths[i] || 16 })
    const info = wb.addWorksheet('填写说明')
    info.getColumn(1).width = 90
    info.addRows([
      ['任务导入说明'],
      ['1. 必填列：任务名称、开始日期、结束日期；日期格式 YYYY-MM-DD。'],
      ['2. 父任务名称、前置任务名称需与文件中已有行或项目中已有任务一致，且父任务需先于子任务出现。'],
      ['3. 负责人、参与人填写账号或姓名；参与人多个用顿号、逗号分隔。'],
      ['4. 优先级：高/中/低；状态：未开始/进行中/受阻/暂停。'],
      ['5. 单次最多导入 500 行；校验失败不会写入任何数据。'],
      ['6. 示例行仅作参考，导入前请删除。']
    ])
    info.getRow(1).font = { bold: true, size: 14 }
    const buf = await wb.xlsx.writeBuffer()
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent('任务导入模板.xlsx')}`)
    res.setHeader('Cache-Control', 'no-store')
    res.send(Buffer.from(buf))
  } catch (e) {
    if (!res.headersSent) res.status(500).json({ message: '生成模板失败：' + e.message })
  }
})

/** 导入任务（原生 .xlsx 或 CSV） */
router.post('/projects/:projectId/tasks/import', upload.single('file'), async (req, res) => {
  const db = req.app.locals.db
  const project = projectOf(db, req.params.projectId)
  if (!project) return res.status(404).json({ message: '项目不存在' })
  if (!canManageProject(db, req.user, project)) return res.status(403).json({ message: '无权导入任务' })
  if (rejectIfReadOnly(project, res)) return
  if (!req.file) return res.status(400).json({ message: '请选择 Excel 或 CSV 文件' })
  const filename = String(req.file.originalname || '').toLowerCase()
  if (!/(\.xlsx|\.xlsm|\.csv)$/.test(filename)) {
    return res.status(400).json({ message: '仅支持 .xlsx / .csv 文件' })
  }
  let rows
  try {
    rows = await parseImportFile(req.file)
  } catch (e) {
    return res.status(400).json({ message: '文件解析失败：' + e.message })
  }
  if (rows.length < 2) return res.status(400).json({ message: '文件为空或缺少数据行' })
  const header = rows[0].map(h => String(h).trim())
  const idx = name => header.indexOf(name)
  for (const required of ['任务名称', '开始日期', '结束日期']) {
    if (idx(required) < 0) return res.status(400).json({ message: `缺少必需列：${required}` })
  }
  if (rows.length - 1 > 500) return res.status(400).json({ message: '单次最多导入 500 行' })

  const users = db.prepare('SELECT id, username, name FROM users').all()
  const findUser = key => {
    const k = String(key || '').trim()
    if (!k) return null
    return users.find(u => u.username === k || u.name === k) || null
  }
  const existing = db.prepare('SELECT id, name FROM tasks WHERE project_id = ?').all(project.id)
  const nameMap = new Map(existing.map(t => [t.name, t.id]))
  const memberMap = new Map(existing.map(t => [t.name, t.id]))

  const errors = []
  const parsed = []
  const seenNames = new Set()
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i]
    const cell = name => idx(name) >= 0 ? String(r[idx(name)] ?? '').trim() : ''
    const rowNo = i + 1
    const name = cell('任务名称')
    if (!name) { errors.push(`第 ${rowNo} 行：任务名称不能为空`); continue }
    if (seenNames.has(name)) { errors.push(`第 ${rowNo} 行：任务名称在本文件中重复「${name}」`); continue }
    seenNames.add(name)
    if (name.length > 60) errors.push(`第 ${rowNo} 行：任务名称最多 60 字`)
    const start = cell('开始日期')
    const end = cell('结束日期')
    if (!dateOk(start) || !dateOk(end)) { errors.push(`第 ${rowNo} 行：日期格式应为 YYYY-MM-DD`); continue }
    if (end < start) { errors.push(`第 ${rowNo} 行：结束日期不能早于开始日期`); continue }
    const parentName = cell('父任务名称')
    if (parentName && !nameMap.has(parentName) && !seenNames.has(parentName)) {
      errors.push(`第 ${rowNo} 行：父任务「${parentName}」不存在（需先导入父任务）`)
    }
    const predName = cell('前置任务名称')
    if (predName && !nameMap.has(predName) && !seenNames.has(predName)) {
      errors.push(`第 ${rowNo} 行：前置任务「${predName}」不存在`)
    }
    const ownerText = cell('负责人')
    const owner = findUser(ownerText)
    if (ownerText && !owner) errors.push(`第 ${rowNo} 行：负责人「${ownerText}」不存在`)
    const memberText = cell('参与人')
    const memberIds = []
    for (const m of memberText.split(/[,，、;/\s]+/).filter(Boolean)) {
      const u = findUser(m)
      if (!u) errors.push(`第 ${rowNo} 行：参与人「${m}」不存在`)
      else memberIds.push(u.id)
    }
    const priorityText = cell('优先级')
    const priority = priorityText ? PRIORITY_MAP[priorityText] : 'medium'
    if (!priority) errors.push(`第 ${rowNo} 行：优先级只能是 高/中/低`)
    const statusText = cell('状态')
    const status = statusText ? STATUS_MAP[statusText] : 'todo'
    if (!status) errors.push(`第 ${rowNo} 行：状态只能是 未开始/进行中/受阻/暂停`)
    const estimateText = cell('预估工时')
    const estimate = estimateText ? Number(estimateText) : null
    if (estimateText && (!Number.isFinite(estimate) || estimate <= 0)) errors.push(`第 ${rowNo} 行：预估工时需为正数`)
    parsed.push({
      rowNo, name, parentName, predName, ownerId: owner?.id || null, memberIds,
      start, end, priority: priority || 'medium', status: status || 'todo', estimate,
      description: cell('说明').slice(0, 2000)
    })
    nameMap.set(name, -1) // 占位，后续事务中回填真实 id
  }

  if (errors.length) {
    return res.status(400).json({ message: `导入校验失败（${errors.length} 项）`, errors: errors.slice(0, 30) })
  }

  const created = []
  const insert = db.prepare(`
    INSERT INTO tasks (project_id, parent_id, name, description, owner_id, start_date, end_date, status, priority, sort_order, estimate_hours)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)
  `)
  const addMember = db.prepare('INSERT OR IGNORE INTO task_members (task_id, user_id) VALUES (?,?)')
  const setDep = db.prepare('UPDATE tasks SET depends_on = ? WHERE id = ?')
  const tx = db.transaction(() => {
    let sort = db.prepare('SELECT COALESCE(MAX(sort_order),0)+1 s FROM tasks WHERE project_id = ?').get(project.id).s
    for (const row of parsed) {
      const parentId = row.parentName ? nameMap.get(row.parentName) : null
      if (row.parentName && (!parentId || parentId === -1)) throw new Error(`第 ${row.rowNo} 行：父任务「${row.parentName}」尚未创建`)
      const people = new Set([row.ownerId, ...row.memberIds].filter(Boolean))
      const estimate = row.estimate ?? estimateHoursFor(row.start, row.end, Math.max(1, people.size))
      const info = insert.run(project.id, parentId, row.name, row.description, row.ownerId, row.start, row.end, row.status, row.priority, sort++, estimate)
      const taskId = info.lastInsertRowid
      nameMap.set(row.name, taskId)
      memberMap.set(row.name, taskId)
      if (row.ownerId) addMember.run(taskId, row.ownerId)
      row.memberIds.forEach(uid => addMember.run(taskId, uid))
      syncTaskAssignees(db, taskId, project.id, row.ownerId, row.memberIds)
      row._id = taskId
      created.push({ row: row.rowNo, id: taskId, name: row.name })
    }
    // 依赖在全部创建完成后统一写入
    for (const row of parsed) {
      if (!row.predName) continue
      const predId = nameMap.get(row.predName)
      if (predId && predId !== -1 && predId !== row._id) setDep.run(predId, row._id)
    }
  })
  try {
    tx()
  } catch (e) {
    return res.status(400).json({ message: e.message })
  }
  logActivity(db, { project_id: project.id, user_id: req.user.id, action: 'task.import', detail: `批量导入 ${created.length} 个任务` })
  logAudit(db, req, 'task.import', { target_type: 'project', target_id: project.id, detail: `批量导入任务 ${created.length} 个` })
  res.json({ message: `成功导入 ${created.length} 个任务`, created: created.length, rows: created })
})

export default router
