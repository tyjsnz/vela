import { Router } from 'express'
import { auth, adminOnly } from '../auth.js'

const router = Router()
router.use(auth(), adminOnly)

/** 审计日志查询：按动作/操作人/时间范围筛选，分页 */
router.get('/', (req, res) => {
  const db = req.app.locals.db
  const page = Math.max(1, Number(req.query.page) || 1)
  const pageSize = Math.min(100, Math.max(10, Number(req.query.page_size) || 20))
  const where = []
  const params = []
  if (req.query.action) { where.push('a.action = ?'); params.push(String(req.query.action)) }
  if (req.query.username) { where.push('a.username LIKE ?'); params.push(`%${String(req.query.username).trim()}%`) }
  if (req.query.target_type) { where.push('a.target_type = ?'); params.push(String(req.query.target_type)) }
  if (req.query.from) { where.push('a.created_at >= ?'); params.push(String(req.query.from)) }
  if (req.query.to) { where.push('a.created_at <= ?'); params.push(String(req.query.to) + ' 23:59:59') }
  const sqlWhere = where.length ? 'WHERE ' + where.join(' AND ') : ''
  const total = db.prepare(`SELECT COUNT(*) c FROM audit_logs a ${sqlWhere}`).get(...params).c
  const list = db.prepare(`
    SELECT a.*, u.name user_name, u.color user_color
    FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
    ${sqlWhere}
    ORDER BY a.id DESC LIMIT ? OFFSET ?
  `).all(...params, pageSize, (page - 1) * pageSize)
  const actions = db.prepare('SELECT action, COUNT(*) c FROM audit_logs GROUP BY action ORDER BY c DESC').all()
  res.json({ list, total, page, page_size: pageSize, actions })
})

export default router
