import crypto from 'node:crypto'

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(password, salt, 64).toString('hex')
  return { salt, hash }
}

export function verifyPassword(password, salt, hash) {
  const candidate = crypto.scryptSync(password, salt, 64).toString('hex')
  return crypto.timingSafeEqual(Buffer.from(candidate, 'hex'), Buffer.from(hash, 'hex'))
}

/** 日期工具：统一使用 YYYY-MM-DD */
export function fmtDate(d = new Date()) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function addDays(dateStr, days) {
  const d = new Date(dateStr + 'T00:00:00')
  d.setDate(d.getDate() + days)
  return fmtDate(d)
}

export function today() {
  return fmtDate(new Date())
}

/** 两个日期之间的工作日跨度（含首尾），最小 1 天，用作任务权重 */
export function durationDays(start, end) {
  if (!start || !end) return 1
  const a = new Date(start + 'T00:00:00')
  const b = new Date(end + 'T00:00:00')
  const diff = Math.round((b - a) / 86400000) + 1
  return Math.max(1, diff)
}

export function daysBetween(a, b) {
  const da = new Date(a + 'T00:00:00')
  const db = new Date(b + 'T00:00:00')
  return Math.round((db - da) / 86400000)
}

/** 工时口径：1 人天 = 8 小时 */
export const HOURS_PER_DAY = 8

/** 密码策略：至少 8 位，且同时包含字母与数字 */
export function validatePassword(password) {
  const pwd = String(password ?? '')
  if (pwd.length < 8) return '密码至少 8 位'
  if (pwd.length > 64) return '密码最多 64 位'
  if (!/[A-Za-z]/.test(pwd) || !/[0-9]/.test(pwd)) return '密码必须同时包含字母和数字'
  return ''
}

export function publicUser(u, { withRate = true } = {}) {
  if (!u) return null
  return {
    id: u.id, username: u.username, name: u.name, role: u.role, title: u.title, color: u.color,
    ...(withRate ? { hourly_rate: u.hourly_rate ?? 0, daily_capacity: u.daily_capacity ?? 8 } : {}),
    must_change_password: u.must_change_password ?? 0,
    is_demo_password: u.is_demo_password ?? 0,
    tenant_id: u.tenant_id ?? 1,
    tenant_name: u.tenant_name || '',
    tenant_code: u.tenant_code || '',
    platform_admin: u.platform_admin ?? 0
  }
}
