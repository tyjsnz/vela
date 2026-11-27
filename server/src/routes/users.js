import { Router } from 'express'
import { auth, adminOnly, managerOrAdmin } from '../auth.js'
import { hashPassword, publicUser, today, addDays, HOURS_PER_DAY, validatePassword } from '../utils.js'
import { logAudit } from '../audit.js'
import { taskHours } from '../progress.js'

import { ROLE_LABEL } from '../permissions.js'

const router = Router()

// 任何登录用户都可获取的成员选项（任务指派用）
router.get('/options', auth(), (req, res) => {
  const users = req.app.locals.db.prepare('SELECT id, name, color, title, role FROM users ORDER BY id').all()
  res.json(users)
})

/**
 * 资源容量：未来 N 天每人的计划负载（小时/天）
 *  - 剩余工时 = 预估工时 − 已填报（未驳回）
 *  - 按负责人 + 参与人均摊到任务剩余的工作日
 */
router.get('/capacity', auth(), managerOrAdmin, (req, res) => {
  const db = req.app.locals.db
  const days = Math.min(30, Math.max(7, Number(req.query.days) || 14))
  const dates = []
  for (let i = 0; i < days; i++) dates.push(addDays(today(), i))
  const dateSet = new Set(dates)

  const users = db.prepare('SELECT id, name, color, title, role, daily_capacity FROM users ORDER BY id').all()
  const tasks = db.prepare(`
    SELECT t.* FROM tasks t JOIN projects p ON p.id = t.project_id
    WHERE t.end_date >= ? AND p.deleted_at IS NULL AND p.archived_at IS NULL AND p.status != 'completed'
  `).all(today())
  const kids = new Set(tasks.map(t => t.parent_id).filter(Boolean))
  const leaves = tasks.filter(t => !kids.has(t.id) && t.progress < 100)
  const membersStmt = db.prepare('SELECT user_id FROM task_members WHERE task_id = ?')

  // 每人每天的负载
  const load = new Map(users.map(u => [u.id, Object.fromEntries(dates.map(d => [d, 0]))]))

  for (const t of leaves) {
    const remaining = Math.max(0, (Number(t.estimate_hours) || 0) - taskHours(db, t.id))
    if (remaining <= 0) continue
    const people = new Set()
    if (t.owner_id) people.add(t.owner_id)
    membersStmt.all(t.id).forEach(r => people.add(r.user_id))
    if (!people.size) continue
    // 剩余工作日：从 max(今天, 开始日) 到结束日，跳过周末
    const start = t.start_date > today() ? t.start_date : today()
    const workdays = []
    if (t.end_date >= start) {
      let d = start
      let guard = 0
      while (d <= t.end_date && guard++ < 400) {
        const wd = new Date(d + 'T00:00:00').getDay()
        if (wd !== 0 && wd !== 6) workdays.push(d)
        d = addDays(d, 1)
      }
    }
    if (!workdays.length) workdays.push(t.end_date)
    const perPerson = remaining / people.size
    const perDay = perPerson / workdays.length
    people.forEach(uid => {
      const bucket = load.get(uid)
      if (!bucket) return
      workdays.forEach(day => { if (dateSet.has(day)) bucket[day] += perDay })
    })
  }

  const result = users.map(u => {
    const bucket = load.get(u.id)
    const loads = dates.map(d => Math.round((bucket[d] || 0) * 10) / 10)
    const capacity = Number(u.daily_capacity) || HOURS_PER_DAY
    const total = Math.round(loads.reduce((s, x) => s + x, 0) * 10) / 10
    const totalCapacity = Math.round(capacity * days * 10) / 10
    const overloaded = loads.filter(x => x > capacity * 1.05).length
    return {
      id: u.id, name: u.name, color: u.color, title: u.title, role: u.role,
      capacity, loads, total, total_capacity: totalCapacity,
      utilization: totalCapacity ? Math.round(total / totalCapacity * 100) : 0,
      overloaded_days: overloaded,
      peak: loads.length ? Math.max(...loads) : 0
    }
  }).filter(u => u.total > 0 || u.role !== 'admin')

  res.json({ dates, days, users: result })
})

router.use(auth(), adminOnly)

router.get('/', (req, res) => {
  const users = req.app.locals.db.prepare('SELECT * FROM users ORDER BY id').all()
  res.json(users.map(publicUser))
})

router.post('/', (req, res) => {
  const db = req.app.locals.db
  const { username, password, name, role = 'member', title = '', color = '#409EFF', hourly_rate = 0, daily_capacity = 8 } = req.body || {}
  if (!username || !password || !name) return res.status(400).json({ message: '账号、密码、姓名必填' })
  const pwdErr = validatePassword(password)
  if (pwdErr) return res.status(400).json({ message: pwdErr })
  if (!['admin', 'manager', 'member'].includes(role)) return res.status(400).json({ message: '角色不合法' })
  const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(username)
  if (exists) return res.status(400).json({ message: '账号已存在' })
  // 平台授权的企业成员上限；0 表示不限（兼容存量企业）
  const tenant = db.raw.prepare('SELECT member_limit FROM tenants WHERE id = ?').get(req.tenantId)
  const limit = Number(tenant?.member_limit || 0)
  if (limit > 0) {
    const used = db.prepare('SELECT COUNT(*) c FROM users').get().c
    if (used >= limit) {
      return res.status(409).json({ message: `企业成员上限为 ${limit} 人，如需扩容请联系平台管理员` })
    }
  }
  const { salt, hash } = hashPassword(password)
  const info = db
    .prepare('INSERT INTO users (username, password_hash, salt, name, role, title, color, hourly_rate, daily_capacity, must_change_password) VALUES (?,?,?,?,?,?,?,?,?,1)')
    .run(username, hash, salt, name, role, title, color, Math.max(0, Number(hourly_rate) || 0), Math.min(24, Math.max(1, Number(daily_capacity) || 8)))
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid)
  logAudit(db, req, 'user.create', {
    target_type: 'user', target_id: user.id, detail: `新增账号 ${username}（${ROLE_LABEL[role] || role}）`,
    after: { username, name, role, hourly_rate: user.hourly_rate, daily_capacity: user.daily_capacity }
  })
  res.json(publicUser(user))
})

router.put('/:id', (req, res) => {
  const db = req.app.locals.db
  const { name, role, title, color, password, hourly_rate, daily_capacity } = req.body || {}
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id)
  if (!user) return res.status(404).json({ message: '用户不存在' })
  if (role && !['admin', 'manager', 'member'].includes(role)) return res.status(400).json({ message: '角色不合法' })
  if (password) {
    const pwdErr = validatePassword(password)
    if (pwdErr) return res.status(400).json({ message: pwdErr })
  }
  db.prepare('UPDATE users SET name = ?, role = ?, title = ?, color = ?, hourly_rate = ?, daily_capacity = ? WHERE id = ?')
    .run(
      name ?? user.name, role ?? user.role, title ?? user.title, color ?? user.color,
      hourly_rate === undefined ? user.hourly_rate : Math.max(0, Number(hourly_rate) || 0),
      daily_capacity === undefined ? user.daily_capacity : Math.min(24, Math.max(1, Number(daily_capacity) || 8)),
      user.id
    )
  if (password) {
    const { salt, hash } = hashPassword(password)
    // 重置密码：递增 token_version 使旧会话立即失效，并要求下次登录改密
    db.prepare('UPDATE users SET password_hash = ?, salt = ?, token_version = token_version + 1, must_change_password = 1, is_demo_password = 0 WHERE id = ?')
      .run(hash, salt, user.id)
  }
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id)
  logAudit(db, req, password ? 'user.reset_password' : 'user.update', {
    target_type: 'user', target_id: user.id,
    detail: `${password ? '重置密码并踢下线' : '修改成员信息'}：${user.username}`,
    before: { name: user.name, role: user.role, title: user.title, hourly_rate: user.hourly_rate, daily_capacity: user.daily_capacity },
    after: { name: updated.name, role: updated.role, title: updated.title, hourly_rate: updated.hourly_rate, daily_capacity: updated.daily_capacity }
  })
  res.json(publicUser(updated))
})

router.delete('/:id', (req, res) => {
  const db = req.app.locals.db
  if (Number(req.params.id) === req.user.id) return res.status(400).json({ message: '不能删除自己' })
  const count = db.prepare("SELECT COUNT(*) c FROM users WHERE role = 'admin'").get().c
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id)
  if (target?.role === 'admin' && count <= 1) return res.status(400).json({ message: '至少保留一名管理员' })
  db.prepare('DELETE FROM users WHERE id = ?').run(req.params.id)
  if (target) logAudit(db, req, 'user.delete', {
    target_type: 'user', target_id: target.id, detail: `删除账号 ${target.username}`,
    before: { username: target.username, name: target.name, role: target.role }
  })
  res.json({ message: '已删除' })
})

export default router
