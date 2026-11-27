import { Router } from 'express'
import { auth, adminOnly } from '../auth.js'
import { logAudit } from '../audit.js'
import {
  getTrashSettings, saveTrashSettings, listTrash, restoreProject,
  purgeOne, purgeAll, purgeExpired, initSystem, trashCounts
} from '../trash.js'

const router = Router()
router.use(auth(), adminOnly)

function summary(db) {
  const list = listTrash(db)
  const settings = getTrashSettings(db)
  return {
    ...settings,
    counts: trashCounts(db),
    trash_count: list.length,
    expired_count: list.filter(p => p.expired).length,
    oldest_deleted: list.length ? list[list.length - 1].deleted_at : null
  }
}

router.get('/settings', (req, res) => {
  const db = req.app.locals.db
  res.json(summary(db))
})

router.put('/settings', (req, res) => {
  const db = req.app.locals.db
  try {
    const before = getTrashSettings(db)
    const settings = saveTrashSettings(db, req.body || {}, req.user.id)
    logAudit(db, req, 'system.trash_settings', {
      target_type: 'settings', target_id: null, detail: '更新回收站保留策略',
      before, after: settings
    })
    res.json({ message: '回收站设置已保存', ...summary(db) })
  } catch (e) {
    res.status(400).json({ message: e.message })
  }
})

router.get('/trash', (req, res) => {
  const db = req.app.locals.db
  res.json({ list: listTrash(db), ...summary(db) })
})

router.post('/trash/restore/:id', (req, res) => {
  const db = req.app.locals.db
  const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id)
  if (!p) return res.status(404).json({ message: '项目不存在' })
  if (!p.deleted_at) return res.status(400).json({ message: '项目不在回收站' })
  restoreProject(db, p.id)
  logAudit(db, req, 'system.trash_restore', { target_type: 'project', target_id: p.id, detail: `从回收站恢复项目「${p.name}」` })
  res.json({ message: `项目「${p.name}」已恢复` })
})

router.post('/trash/purge/:id', (req, res) => {
  const db = req.app.locals.db
  const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id)
  if (!p) return res.status(404).json({ message: '项目不存在' })
  if (!p.deleted_at) return res.status(400).json({ message: '请先将项目移入回收站' })
  purgeOne(db, p.id)
  logAudit(db, req, 'system.trash_purge', { target_type: 'project', target_id: p.id, detail: `彻底删除项目「${p.name}」及全部数据` })
  res.json({ message: `项目「${p.name}」已彻底删除` })
})

router.post('/trash/empty', (req, res) => {
  const db = req.app.locals.db
  const count = purgeAll(db)
  logAudit(db, req, 'system.trash_empty', { target_type: 'settings', detail: `清空回收站，彻底删除 ${count} 个项目` })
  res.json({ message: `已清空回收站（${count} 个项目）`, count })
})

router.post('/trash/cleanup', (req, res) => {
  const db = req.app.locals.db
  const result = purgeExpired(db)
  logAudit(db, req, 'system.trash_cleanup', { target_type: 'settings', detail: `清理过期回收站项目 ${result.count} 个（保留 ${result.retention_days} 天）` })
  res.json({ message: `已清理 ${result.count} 个过期项目`, ...result })
})

router.post('/init', (req, res) => {
  const db = req.app.locals.db
  const mode = req.body?.mode
  const confirm = String(req.body?.confirm || '')
  if (!['trash', 'purge'].includes(mode)) return res.status(400).json({ message: 'mode 只能是 trash 或 purge' })
  const expected = mode === 'purge' ? 'CLEAR' : 'TRASH'
  if (confirm !== expected) return res.status(400).json({ message: `请输入 ${expected} 以确认操作` })
  try {
    const result = initSystem(db, mode, req.user.id)
    logAudit(db, req, mode === 'purge' ? 'system.init_purge' : 'system.init_trash', {
      target_type: 'settings', detail: mode === 'purge' ? '系统初始化：彻底清空业务数据' : `系统初始化：${result.count} 个项目移入回收站`
    })
    res.json({
      message: mode === 'purge' ? '业务数据已彻底清空（账号与系统设置保留）' : `已将 ${result.count} 个项目移入回收站，可在回收站恢复`,
      ...result
    })
  } catch (e) {
    res.status(400).json({ message: e.message })
  }
})

export default router
