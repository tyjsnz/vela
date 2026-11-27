/** 敏感操作审计日志 */
export function clientIp(req) {
  const xff = req?.headers?.['x-forwarded-for']
  if (xff) return String(xff).split(',')[0].trim()
  return req?.ip || req?.socket?.remoteAddress || ''
}

function safeJson(v) {
  if (v === undefined || v === null) return ''
  try {
    const s = JSON.stringify(v)
    return s.length > 6000 ? s.slice(0, 6000) + '…' : s
  } catch {
    return ''
  }
}

/**
 * 记录审计日志。meta 支持：
 *  - target_type / target_id / detail
 *  - before / after（对象，自动截断）
 *  - user（未登录场景显式传入，如登录失败）
 *  - username（登录失败时的尝试账号）
 */
export function logAudit(db, req, action, meta = {}) {
  try {
    const user = meta.user ?? req?.user ?? null
    db.prepare(`
      INSERT INTO audit_logs (user_id, username, action, target_type, target_id, detail, before_json, after_json, ip, user_agent)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `).run(
      user?.id ?? null,
      meta.username ?? user?.username ?? '',
      action,
      meta.target_type ?? '',
      meta.target_id ?? null,
      meta.detail ?? '',
      safeJson(meta.before),
      safeJson(meta.after),
      clientIp(req),
      String(req?.headers?.['user-agent'] || '').slice(0, 300)
    )
  } catch (e) {
    console.error('[audit] 写入失败:', e.message)
  }
}
