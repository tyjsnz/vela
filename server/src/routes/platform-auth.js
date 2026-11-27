import { Router } from 'express'
import { verifyPassword, hashPassword } from '../utils.js'
import { captchaEnabled, verifyCaptcha } from '../captcha.js'
import { createRateLimiter } from '../rate-limit.js'
import { logAudit, clientIp } from '../audit.js'
import { signPlatform, platformAuth, publicPlatformAdmin } from '../platform-auth.js'

const router = Router()
const loginLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 5, lockMs: 10 * 60 * 1000 })
const ipLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 30, lockMs: 10 * 60 * 1000 })

function tooMany(res, retryAfter) {
  res.set('Retry-After', String(retryAfter))
  return res.status(429).json({ message: `尝试过于频繁，请 ${retryAfter} 秒后再试`, retryAfter })
}

/** 平台超级后台登录（验证码复用登录页的公开验证码接口） */
router.post('/login', (req, res) => {
  const db = req.app.locals.db
  const { username, password, captchaId, captchaCode } = req.body || {}
  const name = String(username || '').trim()
  const ip = clientIp(req)
  const key = `${ip}|platform|${name.toLowerCase()}`
  const limited = loginLimiter.check(key)
  const ipLimited = ipLimiter.check(ip)
  if (limited.limited || ipLimited.limited) {
    const retry = Math.max(limited.retryAfter, ipLimited.retryAfter)
    logAudit(db, req, 'platform.login_locked', { username: name, detail: `平台登录锁定，IP=${ip}` })
    return tooMany(res, retry)
  }
  if (captchaEnabled() && !verifyCaptcha(captchaId, captchaCode)) {
    logAudit(db, req, 'platform.login_fail', { username: name, detail: `验证码错误，IP=${ip}` })
    return res.status(400).json({ message: '验证码错误或已过期' })
  }
  const admin = db.raw.prepare('SELECT * FROM platform_admins WHERE username = ?').get(name)
  if (!admin || !verifyPassword(String(password || ''), admin.salt, admin.password_hash)) {
    loginLimiter.fail(key)
    ipLimiter.fail(ip)
    logAudit(db, req, 'platform.login_fail', { username: name, detail: `账号或密码错误，IP=${ip}` })
    return res.status(401).json({ message: '账号或密码错误' })
  }
  loginLimiter.reset(key)
  ipLimiter.reset(ip)
  // 平台账号不在 users 表中，只记录用户名，避免审计外键指向不存在企业用户
  logAudit(db, req, 'platform.login_success', { username: admin.username, detail: `平台登录成功，IP=${ip}` })
  res.json({ token: signPlatform(admin), user: publicPlatformAdmin(admin) })
})

router.get('/me', platformAuth(), (req, res) => res.json(publicPlatformAdmin(req.platformAdmin)))

/** 平台管理员修改自己的显示名称 */
router.put('/profile', platformAuth(), (req, res) => {
  const db = req.app.locals.db
  const admin = req.platformAdmin
  const name = String(req.body?.name || '').trim().slice(0, 20)
  if (!name) return res.status(400).json({ message: '请输入名称' })
  db.raw.prepare('UPDATE platform_admins SET name = ? WHERE id = ?').run(name, admin.id)
  logAudit(db, req, 'platform.profile_update', {
    username: admin.username, detail: `平台管理员修改名称为「${name}」`
  })
  res.json(publicPlatformAdmin({ ...admin, name }))
})

/** 平台管理员修改自己的密码；旧会话立即失效 */
router.post('/change-password', platformAuth(), (req, res) => {
  const db = req.app.locals.db
  const admin = req.platformAdmin
  const { oldPassword, newPassword } = req.body || {}
  if (!verifyPassword(String(oldPassword || ''), admin.salt, admin.password_hash)) {
    return res.status(400).json({ message: '原密码错误' })
  }
  if (String(newPassword || '').length < 8 || !/[A-Za-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
    return res.status(400).json({ message: '新密码至少 8 位，且同时包含字母和数字' })
  }
  const { salt, hash } = hashPassword(String(newPassword))
  db.raw.prepare(`
    UPDATE platform_admins SET password_hash = ?, salt = ?, token_version = token_version + 1,
      must_change_password = 0 WHERE id = ?
  `).run(hash, salt, admin.id)
  logAudit(db, req, 'platform.password_change', {
    username: admin.username, detail: '平台管理员修改密码，旧会话已失效'
  })
  res.json({ message: '密码修改成功，请重新登录', relogin: true })
})

export default router
