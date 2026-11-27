import { Router } from 'express'
import { platformAuth } from '../platform-auth.js'
import { hashPassword, validatePassword, publicUser } from '../utils.js'
import { withTenant } from '../tenant.js'
import { logAudit, clientIp } from '../audit.js'

const router = Router()
router.use(platformAuth())

const DEFAULT_SETTINGS = [
  ['ai_enabled', '0'],
  ['ai_model', 'deepseek-chat'],
  ['ai_base_url', 'https://api.deepseek.com'],
  ['ai_daily_limit', '10'],
  ['ai_anonymize', '1'],
  ['ai_include_cost', '0'],
  ['job_daily_reminder', '1'],
  ['job_weekly_report', '1'],
  ['trash_retention_days', '30'],
  ['trash_auto_purge', '1']
]

function tenantCounts(db, id) {
  return withTenant(id, () => ({
    users: db.prepare('SELECT COUNT(*) c FROM users').get().c,
    projects: db.prepare('SELECT COUNT(*) c FROM projects').get().c,
    active_projects: db.prepare('SELECT COUNT(*) c FROM projects WHERE deleted_at IS NULL').get().c,
    admin: db.prepare("SELECT username, name FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get() || null
  }))
}

function parseMemberLimit(value, fallback = 20) {
  if (value === undefined || value === null || value === '') return fallback
  const n = Number(value)
  return Number.isInteger(n) && n >= 1 && n <= 500 ? n : null
}

function initSettings(db, tenantId, creatorId) {
  withTenant(tenantId, () => {
    const stmt = db.prepare(`
      INSERT INTO app_settings (key, value, updated_by) VALUES (?, ?, ?)
      ON CONFLICT(tenant_id, key) DO NOTHING
    `)
    for (const [key, value] of DEFAULT_SETTINGS) stmt.run(key, value, creatorId ?? null)
  })
}

/** 企业列表（仅平台管理员） */
router.get('/tenants', (req, res) => {
  const db = req.app.locals.db
  const rows = db.raw.prepare('SELECT * FROM tenants ORDER BY id').all()
  res.json(rows.map(t => {
    const counts = tenantCounts(db, t.id)
    return {
      id: t.id, code: t.code, name: t.name, status: t.status, note: t.note,
      created_at: t.created_at, member_limit: t.member_limit ?? 20,
      users: counts.users, projects: counts.projects, active_projects: counts.active_projects,
      admin_username: counts.admin?.username || '', admin_name: counts.admin?.name || ''
    }
  }))
})

/** 新建企业：同时创建该企业管理员（账号在企业名称内唯一） */
router.post('/tenants', (req, res) => {
  const db = req.app.locals.db
  const { code, name, note, adminUsername, adminPassword, adminName, forceChange, memberLimit } = req.body || {}
  const cleanCode = String(code || '').trim().toLowerCase()
  if (!/^[a-z0-9][a-z0-9_-]{1,31}$/.test(cleanCode)) {
    return res.status(400).json({ message: '企业代码需为 2–32 位小写字母、数字、下划线或连字符，且以字母或数字开头' })
  }
  if (!String(name || '').trim()) return res.status(400).json({ message: '请输入企业名称' })
  const username = String(adminUsername || '').trim()
  if (!username) return res.status(400).json({ message: '请输入企业管理员账号' })
  const pwdErr = validatePassword(adminPassword)
  if (pwdErr) return res.status(400).json({ message: `管理员密码：${pwdErr}` })
  const limit = parseMemberLimit(memberLimit)
  if (!limit) return res.status(400).json({ message: '成员上限需为 1–500 的整数' })

  if (db.raw.prepare('SELECT 1 FROM tenants WHERE code = ?').get(cleanCode)) {
    return res.status(400).json({ message: '企业代码已存在' })
  }
  const { salt, hash } = hashPassword(String(adminPassword))
  let tenantId
  try {
    tenantId = db.raw.transaction(() => {
      const info = db.raw.prepare(`
        INSERT INTO tenants (code, name, status, note, member_limit) VALUES (?, ?, 'active', ?, ?)
      `).run(cleanCode, String(name).trim().slice(0, 40), String(note || '').slice(0, 200), limit)
      const id = Number(info.lastInsertRowid)
      withTenant(id, () => {
        if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
          throw new Error('企业管理员账号已存在')
        }
        db.prepare(`
          INSERT INTO users (username, password_hash, salt, name, role, title, must_change_password, is_demo_password)
          VALUES (?, ?, ?, ?, 'admin', '企业管理员', ?, 0)
        `).run(username, hash, salt, String(adminName || username).trim().slice(0, 20), forceChange === false ? 0 : 1)
        initSettings(db, id, null)
        logAudit(db, req, 'platform.tenant_create', {
          username: req.platformAdmin.username, target_type: 'tenant', target_id: id,
          detail: `创建企业「${name}」及管理员 ${username}，成员上限 ${limit}，IP=${clientIp(req)}`
        })
      })
      return id
    })()
  } catch (e) {
    return res.status(400).json({ message: '创建企业失败：' + e.message })
  }

  res.status(201).json({ id: tenantId, code: cleanCode, name: String(name).trim(), admin: username, member_limit: limit })
})

/** 修改企业状态/名称；默认企业不允许停用 */
router.put('/tenants/:id', (req, res) => {
  const db = req.app.locals.db
  const id = Number(req.params.id)
  const tenant = db.raw.prepare('SELECT * FROM tenants WHERE id = ?').get(id)
  if (!tenant) return res.status(404).json({ message: '企业不存在' })
  const { name, status, note, member_limit } = req.body || {}
  if (status && !['active', 'disabled'].includes(status)) return res.status(400).json({ message: '企业状态不合法' })
  if (id === 1 && status === 'disabled') return res.status(400).json({ message: '默认企业不能停用' })
  const limit = member_limit === undefined ? (tenant.member_limit ?? 20) : parseMemberLimit(member_limit)
  if (!limit) return res.status(400).json({ message: '成员上限需为 1–500 的整数' })
  const used = withTenant(id, () => db.prepare('SELECT COUNT(*) c FROM users').get().c)
  if (limit < used) return res.status(400).json({ message: `成员上限不能低于当前成员数 ${used}` })
  db.raw.prepare('UPDATE tenants SET name = ?, status = ?, note = ?, member_limit = ? WHERE id = ?')
    .run(String(name ?? tenant.name).trim().slice(0, 40) || tenant.name, status || tenant.status,
      String(note ?? tenant.note ?? '').slice(0, 200), limit, id)
  withTenant(id, () => logAudit(db, req, 'platform.tenant_update', {
    username: req.platformAdmin.username, target_type: 'tenant', target_id: id,
    detail: `修改企业信息（成员上限 ${limit}），IP=${clientIp(req)}`
  }))
  res.json(db.raw.prepare('SELECT * FROM tenants WHERE id = ?').get(id))
})

/** 重置企业管理员密码（强制下次修改） */
router.post('/tenants/:id/reset-admin', (req, res) => {
  const db = req.app.locals.db
  const id = Number(req.params.id)
  const tenant = db.raw.prepare('SELECT * FROM tenants WHERE id = ?').get(id)
  if (!tenant) return res.status(404).json({ message: '企业不存在' })
  const { password } = req.body || {}
  const err = validatePassword(password)
  if (err) return res.status(400).json({ message: err })
  const admin = withTenant(id, () => db.prepare("SELECT * FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get())
  if (!admin) return res.status(404).json({ message: '该企业尚未设置管理员' })
  const { salt, hash } = hashPassword(String(password))
  withTenant(id, () => {
    db.prepare(`
      UPDATE users SET password_hash = ?, salt = ?, token_version = token_version + 1,
        must_change_password = 1, is_demo_password = 0 WHERE id = ?
    `).run(hash, salt, admin.id)
    logAudit(db, req, 'platform.admin_reset', {
      username: req.platformAdmin.username, target_type: 'user', target_id: admin.id,
      detail: `平台重置企业管理员密码，IP=${clientIp(req)}`
    })
  })
  res.json({ message: '管理员密码已重置', user: publicUser({ ...admin, tenant_id: id }) })
})

/** 平台操作审计：只返回 platform.* 记录，不返回任何企业业务日志与 before/after 报文 */
router.get('/audit-logs', (req, res) => {
  const db = req.app.locals.db
  const page = Math.min(10000, Math.max(1, Number(req.query.page) || 1))
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 20))
  const where = ["action LIKE 'platform.%'"]
  const args = []
  const action = String(req.query.action || '').trim()
  if (action) {
    where.push('action = ?')
    args.push(action.startsWith('platform.') ? action : `platform.${action}`)
  }
  const username = String(req.query.username || '').trim()
  if (username) { where.push('username LIKE ?'); args.push(`%${username}%`) }
  const from = String(req.query.from || '').trim()
  const to = String(req.query.to || '').trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(from)) { where.push('created_at >= ?'); args.push(`${from} 00:00:00`) }
  if (/^\d{4}-\d{2}-\d{2}$/.test(to)) { where.push('created_at <= ?'); args.push(`${to} 23:59:59`) }
  const clause = where.join(' AND ')
  const total = db.raw.prepare(`SELECT COUNT(*) c FROM audit_logs WHERE ${clause}`).get(...args).c
  const list = db.raw.prepare(`
    SELECT id, username, action, target_type, detail, ip, created_at
    FROM audit_logs WHERE ${clause} ORDER BY id DESC LIMIT ? OFFSET ?
  `).all(...args, pageSize, (page - 1) * pageSize)
  const actions = db.raw.prepare("SELECT DISTINCT action FROM audit_logs WHERE action LIKE 'platform.%' ORDER BY action")
    .all().map(r => r.action)
  res.json({ list, total, page, pageSize, actions })
})

/** 平台聚合统计：只使用平台元数据与数量，不读取企业项目/任务内容 */
router.get('/stats', (req, res) => {
  const db = req.app.locals.db
  const tenants = db.raw.prepare('SELECT id, code, name, status, member_limit FROM tenants ORDER BY id').all()
  const capacity = { normal: 0, warning: 0, full: 0 }
  const alerts = []
  let users = 0
  let projects = 0
  for (const t of tenants) {
    const counts = withTenant(t.id, () => ({
      users: db.prepare('SELECT COUNT(*) c FROM users').get().c,
      projects: db.prepare('SELECT COUNT(*) c FROM projects WHERE deleted_at IS NULL').get().c
    }))
    users += counts.users
    projects += counts.projects
    const limit = t.member_limit ?? 20
    const ratio = limit > 0 ? counts.users / limit : 0
    if (ratio >= 1) capacity.full++
    else if (ratio >= 0.8) capacity.warning++
    else capacity.normal++
    if (ratio >= 0.8) {
      alerts.push({
        id: t.id, code: t.code, name: t.name, status: t.status,
        users: counts.users, member_limit: limit, ratio: Math.round(ratio * 100)
      })
    }
  }
  alerts.sort((a, b) => b.ratio - a.ratio)

  const now = new Date()
  const months = []
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`)
  }
  const byMonth = rows => Object.fromEntries(rows.map(r => [r.m, r.c]))
  const tenantMap = byMonth(db.raw.prepare('SELECT substr(created_at,1,7) m, COUNT(*) c FROM tenants GROUP BY m').all())
  const opMap = byMonth(db.raw.prepare("SELECT substr(created_at,1,7) m, COUNT(*) c FROM audit_logs WHERE action LIKE 'platform.%' GROUP BY m").all())
  const ops30 = db.raw.prepare("SELECT COUNT(*) c FROM audit_logs WHERE action LIKE 'platform.%' AND created_at >= datetime('now','localtime','-30 days')").get().c

  res.json({
    totals: {
      tenants: tenants.length,
      active: tenants.filter(t => t.status === 'active').length,
      users, projects, ops30
    },
    months,
    newTenants: months.map(m => tenantMap[m] || 0),
    platformOps: months.map(m => opMap[m] || 0),
    capacity,
    alerts
  })
})

export default router
