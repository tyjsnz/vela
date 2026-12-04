import { Router } from 'express'
import { auth, sign } from '../auth.js'
import { hashPassword, verifyPassword, publicUser, validatePassword } from '../utils.js'
import { captchaEnabled, createCaptcha, verifyCaptcha } from '../captcha.js'
import { createRateLimiter } from '../rate-limit.js'
import { logAudit, clientIp } from '../audit.js'
import { withTenant } from '../tenant.js'

const router = Router()

/* 登录限流：同一 IP+企业+账号 10 分钟 5 次失败 → 锁定 10 分钟；同一 IP 30 次失败 → 锁定 */
const loginLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 5, lockMs: 10 * 60 * 1000 })
const ipLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 30, lockMs: 10 * 60 * 1000 })
const captchaLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 60, lockMs: 60 * 1000 })

function tooMany(res, retryAfter) {
  res.set('Retry-After', String(retryAfter))
  return res.status(429).json({ message: `尝试过于频繁，请 ${retryAfter} 秒后再试`, retryAfter })
}

/** 登录页配置：验证码与密码规则（不公开企业列表，避免泄露平台上的企业） */
router.get('/config', (req, res) => {
  res.json({
    captcha: captchaEnabled(),
    password: { min: 8, rule: '至少 8 位，且同时包含字母和数字' }
  })
})

/** 企业专属入口的 PWA manifest（仅回显 URL 中的企业代码，不包含企业信息） */
router.get('/manifest', (req, res) => {
  const code = String(req.query.tenant || '').trim().toLowerCase()
  if (!/^[a-z0-9][a-z0-9_-]{1,31}$/.test(code)) return res.status(400).json({ message: '企业代码不合法' })
  res.type('application/manifest+json').json({
    name: '项目管理系统',
    short_name: '项目管理',
    description: '项目、任务、工时、验收、缺陷与 AI 分析',
    lang: 'zh-CN',
    start_url: `/e/${code}/`,
    scope: `/e/${code}/`,
    display: 'standalone',
    orientation: 'any',
    background_color: '#f4f6fa',
    theme_color: '#2f6bff',
    icons: [
      { src: '/pwa-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/pwa-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }
    ]
  })
})

/** 获取图形验证码 */
router.get('/captcha', (req, res) => {
  const ip = clientIp(req)
  const limited = captchaLimiter.check(ip)
  if (limited.limited) return tooMany(res, limited.retryAfter)
  captchaLimiter.fail(ip) // 以请求次数计频
  res.set('Cache-Control', 'no-store')
  res.json(createCaptcha())
})

router.post('/login', (req, res) => {
  const db = req.app.locals.db
  const { username, password, captchaId, captchaCode, tenantCode } = req.body || {}
  if (!username || !password) return res.status(400).json({ message: '请输入账号和密码' })

  const code = String(tenantCode || 'default').trim().toLowerCase() || 'default'
  const ip = clientIp(req)
  const tenant = db.raw.prepare("SELECT * FROM tenants WHERE code = ? AND status = 'active'").get(code)
  // 不区分“企业不存在”和“账号密码错误”，避免通过登录接口枚举平台上的企业
  if (!tenant) {
    logAudit(db, req, 'login.fail', { username: String(username || '').trim(), detail: `企业代码无效或已停用，IP=${ip}` })
    return res.status(401).json({ message: '账号或密码错误' })
  }

  const name = String(username).trim()
  const key = `${tenant.id}|${ip}|${name.toLowerCase()}`

  return withTenant(tenant.id, () => {
    const keyLimited = loginLimiter.check(key)
    const ipLimited = ipLimiter.check(ip)
    if (keyLimited.limited || ipLimited.limited) {
      const retry = Math.max(keyLimited.retryAfter, ipLimited.retryAfter)
      logAudit(db, req, 'login.locked', { username: name, detail: `登录锁定，IP=${ip}` })
      return tooMany(res, retry)
    }

    if (captchaEnabled() && !verifyCaptcha(captchaId, captchaCode)) {
      logAudit(db, req, 'login.fail', { username: name, detail: `验证码错误，IP=${ip}` })
      return res.status(400).json({ message: '验证码错误或已过期', code: 'BAD_CAPTCHA' })
    }

    const user = db.prepare(`
      SELECT u.*, t.name tenant_name, t.code tenant_code
      FROM users u JOIN tenants t ON t.id = u.tenant_id
      WHERE u.username = ? AND u.tenant_id = ?
    `).get(name, tenant.id)
    if (!user || !verifyPassword(password, user.salt, user.password_hash)) {
      loginLimiter.fail(key)
      ipLimiter.fail(ip)
      logAudit(db, req, 'login.fail', { username: name, detail: `账号或密码错误，IP=${ip}` })
      return res.status(401).json({ message: '账号或密码错误' })
    }

    loginLimiter.reset(key)
    ipLimiter.reset(ip)
    logAudit(db, req, 'login.success', { user, detail: `登录成功，IP=${ip}` })
    res.json({
      token: sign(user),
      user: publicUser(user),
      tenant: { id: tenant.id, code: tenant.code, name: tenant.name }
    })
  })
})

router.get('/me', auth(), (req, res) => {
  res.json(req.user)
})

/** 修改个人资料（姓名/职务/头像色），不动角色与时薪（管理员在成员管理中维护） */
router.put('/profile', auth(), (req, res) => {
  const db = req.app.locals.db
  const { name, title, color } = req.body || {}
  const trimmed = String(name ?? '').trim()
  if (!trimmed) return res.status(400).json({ message: '姓名不能为空' })
  if (trimmed.length > 20) return res.status(400).json({ message: '姓名最多 20 个字' })
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id)
  if (!user) return res.status(404).json({ message: '用户不存在' })
  const safeColor = /^#[0-9a-fA-F]{3,8}$/.test(String(color || '')) ? color : user.color
  db.prepare('UPDATE users SET name = ?, title = ?, color = ? WHERE id = ?')
    .run(trimmed, String(title ?? user.title ?? '').slice(0, 30), safeColor, user.id)
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id)
  logAudit(db, req, 'profile.update', {
    target_type: 'user', target_id: user.id, detail: '修改个人资料',
    before: { name: user.name, title: user.title, color: user.color },
    after: { name: trimmed, title: String(title ?? user.title ?? '').slice(0, 30), color: safeColor }
  })
  res.json({ message: '个人资料已更新', user: publicUser(updated) })
})

router.post('/change-password', auth(), (req, res) => {
  const db = req.app.locals.db
  const { oldPassword, newPassword } = req.body || {}
  const err = validatePassword(newPassword)
  if (err) return res.status(400).json({ message: err })
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id)
  if (!user) return res.status(404).json({ message: '用户不存在' })
  if (!verifyPassword(oldPassword || '', user.salt, user.password_hash)) {
    logAudit(db, req, 'password.change_fail', { target_type: 'user', target_id: user.id, detail: '原密码错误' })
    return res.status(400).json({ message: '原密码错误' })
  }
  const { salt, hash } = hashPassword(newPassword)
  db.prepare(`
    UPDATE users SET password_hash = ?, salt = ?, token_version = token_version + 1,
      must_change_password = 0, is_demo_password = 0 WHERE id = ?
  `).run(hash, salt, user.id)
  logAudit(db, req, 'password.change', { target_type: 'user', target_id: user.id, detail: '修改密码，旧会话已失效' })
  res.json({ message: '密码修改成功，请重新登录', relogin: true })
})

export default router
