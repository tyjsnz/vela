import jwt from 'jsonwebtoken'
import { withTenant } from './tenant.js'

export const JWT_SECRET = process.env.JWT_SECRET || 'vela-dev-secret-change-me'

export function sign(user) {
  return jwt.sign(
    {
      id: user.id,
      tid: user.tenant_id ?? 1,
      username: user.username,
      role: user.role,
      tv: user.token_version ?? 0
    },
    JWT_SECRET,
    { expiresIn: '7d' }
  )
}

/** 企业登录鉴权 + 租户上下文；企业账号一律锁定在本企业，不能跨企业访问 */
export function auth(required = true) {
  return (req, res, next) => {
    const header = req.headers.authorization || ''
    const token = header.startsWith('Bearer ') ? header.slice(7) : null
    if (!token) {
      if (!required) return next()
      return res.status(401).json({ message: '未登录或登录已过期' })
    }
    try {
      const payload = jwt.verify(token, JWT_SECRET)
      const ownTenant = payload.tid ?? 1
      const row = req.app.locals.db.raw.prepare(`
        SELECT u.id, u.tenant_id, u.username, u.name, u.role, u.title, u.color,
               u.token_version, u.must_change_password, u.is_demo_password,
               u.platform_admin, t.name tenant_name, t.code tenant_code, t.status tenant_status
        FROM users u JOIN tenants t ON t.id = u.tenant_id
        WHERE u.id = ? AND u.tenant_id = ?
      `).get(payload.id, ownTenant)
      if (!row) return res.status(401).json({ message: '用户不存在' })
      // 改密 / 管理员重置密码后，旧 token 立即失效
      if ((payload.tv ?? 0) !== (row.token_version ?? 0)) {
        return res.status(401).json({ message: '登录状态已失效，请重新登录' })
      }
      if (row.tenant_status !== 'active') {
        return res.status(403).json({ message: '所在企业已停用，请联系平台管理员' })
      }
      // 平台超级后台使用独立账号体系；企业账号不允许以任何方式切换企业上下文
      const requested = req.headers['x-tenant-id']
      if (requested !== undefined && Number(requested) !== row.tenant_id) {
        return res.status(403).json({ message: '企业账号不能跨企业访问数据' })
      }
      const tenantId = row.tenant_id
      req.user = row
      req.tenantId = tenantId

      // 强制改密：除改密与读取自身信息外，其余接口一律拒绝
      if (row.must_change_password) {
        const url = req.originalUrl || ''
        const allowed = url.startsWith('/api/auth/change-password') || url.startsWith('/api/auth/me')
        if (!allowed) {
          return res.status(403).json({ message: '请先修改初始密码', code: 'MUST_CHANGE_PASSWORD' })
        }
      }
      return withTenant(tenantId, () => next())
    } catch {
      return res.status(401).json({ message: '登录已过期，请重新登录' })
    }
  }
}

/** 本企业管理员 */
export function adminOnly(req, res, next) {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ message: '需要管理员权限' })
  }
  next()
}

/** 本企业管理者 */
export function managerOrAdmin(req, res, next) {
  if (!['admin', 'manager'].includes(req.user?.role)) {
    return res.status(403).json({ message: '需要管理员或项目经理权限' })
  }
  next()
}
