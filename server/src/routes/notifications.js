import { Router } from 'express'
import { auth } from '../auth.js'
import { today, addDays } from '../utils.js'
import { visibleProjectIds } from '../permissions.js'
import { pushImEvent } from '../im.js'

const router = Router()
router.use(auth())

router.get('/', (req, res) => {
  const db = req.app.locals.db
  const rows = db.prepare(`
    SELECT n.*, f.name from_name, p.name project_name, t.name task_name
    FROM notifications n
    LEFT JOIN users f ON f.id = n.from_user
    LEFT JOIN projects p ON p.id = n.project_id
    LEFT JOIN tasks t ON t.id = n.task_id
    WHERE n.to_user = ? ORDER BY n.id DESC LIMIT 100
  `).all(req.user.id)
  res.json({
    list: rows,
    unread: rows.filter(r => !r.is_read).length
  })
})

router.post('/read', (req, res) => {
  const db = req.app.locals.db
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : null
  if (ids?.length) {
    const ph = ids.map(() => '?').join(',')
    db.prepare(`UPDATE notifications SET is_read = 1 WHERE to_user = ? AND id IN (${ph})`).run(req.user.id, ...ids)
  } else {
    db.prepare('UPDATE notifications SET is_read = 1 WHERE to_user = ?').run(req.user.id)
  }
  res.json({ message: '已读' })
})

/** 扫描逾期/临期任务并生成督促提醒（按天去重） */
router.post('/scan', (req, res) => {
  const db = req.app.locals.db
  if (!['admin', 'manager'].includes(req.user.role)) return res.status(403).json({ message: '仅管理员/项目经理可发起督促' })
  const date = today()
  const soon = addDays(date, 3)
  const visible = visibleProjectIds(db, req.user)
  const tasks = db.prepare(`
    SELECT t.*, p.name project_name, p.owner_id project_owner
    FROM tasks t JOIN projects p ON p.id = t.project_id
    WHERE t.progress < 100
      AND p.deleted_at IS NULL AND p.archived_at IS NULL AND p.status != 'completed'
      AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parent_id = t.id)
      AND (t.end_date < ? OR (t.end_date >= ? AND t.end_date <= ?))
  `).all(date, date, soon).filter(t => visible === null || visible.includes(t.project_id))

  const exist = db.prepare("SELECT task_id FROM notifications WHERE type='overdue' AND date(created_at) = ? AND to_user = ?")
  const insert = db.prepare('INSERT INTO notifications (project_id, task_id, from_user, to_user, type, message) VALUES (?,?,?,?,?,?)')
  let created = 0
  const targets = new Set()
  const pushedIm = new Set()
  tasks.forEach(t => {
    const recipients = new Set()
    if (t.owner_id) recipients.add(t.owner_id)
    db.prepare('SELECT user_id FROM task_members WHERE task_id = ?').all(t.id).forEach(r => recipients.add(r.user_id))
    recipients.forEach(uid => {
      const key = `${t.id}-${uid}`
      if (targets.has(key)) return
      if (exist.get(date, uid)?.task_id === t.id) return
      targets.add(key)
      const overdue = t.end_date < date
      const msg = overdue
        ? `【逾期】项目「${t.project_name}」任务「${t.name}」已逾期（计划 ${t.end_date}），当前进度 ${t.progress}%，请立即处理并说明原因`
        : `【临期】项目「${t.project_name}」任务「${t.name}」将于 ${t.end_date} 到期，当前进度 ${t.progress}%，请加快推进`
      insert.run(t.project_id, t.id, req.user.id, uid, 'overdue', msg)
      created++
      // 群机器人按任务推一次，避免同一任务多个负责人造成刷屏
      if (!pushedIm.has(t.id)) {
        pushedIm.add(t.id)
        pushImEvent(db, overdue ? 'overdue' : 'remind', { text: msg, project_id: t.project_id, task_id: t.id })
      }
    })
  })
  res.json({ message: `已生成 ${created} 条督促提醒`, created })
})

router.delete('/:id', (req, res) => {
  req.app.locals.db.prepare('DELETE FROM notifications WHERE id = ? AND to_user = ?').run(req.params.id, req.user.id)
  res.json({ message: '已删除' })
})

export default router
