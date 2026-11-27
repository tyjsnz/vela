import jwt from 'jsonwebtoken'
import { JWT_SECRET } from './auth.js'

/** 平台超级管理员登录态：不属于任何企业，pa=1 / tid=0 */
export function signPlatform(admin) {
  return jwt.sign(
    {
      id: admin.id,
      pa: 1,
      tid: 0,
      username: admin.username,
      role: 'platform_admin',
      tv: admin.token_version ?? 0
    },
    JWT_SECRET,
    { expiresIn: '7d' }
  )
}

export function platformAuth(required = true) {
  return (req, res, next) => {
    const header = req.headers.authorization || ''
    const token = header.startsWith('Bearer ') ? header.slice(7) : null
    if (!token) {
      if (!required) return next()
      return res.status(401).json({ message: '请先登录平台超级后台' })
    }
    try {
      const payload = jwt.verify(token, JWT_SECRET)
      if (!payload.pa || payload.tid !== 0) {
        return res.status(403).json({ message: '需要平台超级管理员权限' })
      }
      const admin = req.app.locals.db.raw.prepare('SELECT * FROM platform_admins WHERE id = ?').get(payload.id)
      if (!admin) return res.status(401).json({ message: '平台账号不存在' })
      if ((payload.tv ?? 0) !== (admin.token_version ?? 0)) {
        return res.status(401).json({ message: '登录状态已失效，请重新登录' })
      }
      req.platformAdmin = admin
      return next()
    } catch {
      return res.status(401).json({ message: '登录已过期，请重新登录' })
    }
  }
}

export function publicPlatformAdmin(a) {
  if (!a) return null
  return {
    id: a.id, username: a.username, name: a.name,
    must_change_password: a.must_change_password ?? 0
  }
}
