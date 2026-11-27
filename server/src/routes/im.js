import { Router } from 'express'
import { auth, adminOnly } from '../auth.js'
import { logAudit } from '../audit.js'
import {
  getImSettings, saveImSettings, sendImTest, imPushLogs, clearImPushLogs
} from '../im.js'

const router = Router()
router.use(auth(), adminOnly)

router.get('/settings', (req, res) => {
  const db = req.app.locals.db
  res.json({ ...getImSettings(db), logs: imPushLogs(db, 20) })
})

router.put('/settings', (req, res) => {
  const db = req.app.locals.db
  try {
    const before = getImSettings(db)
    const settings = saveImSettings(db, req.body || {}, req.user.id)
    logAudit(db, req, 'im.settings_update', {
      target_type: 'settings', target_id: null, detail: '更新 IM 机器人通知配置',
      before: { enabled: before.enabled, provider: before.provider, events: before.events },
      after: { enabled: settings.enabled, provider: settings.provider, events: settings.events }
    })
    res.json({ message: 'IM 机器人配置已保存', ...settings })
  } catch (e) {
    res.status(400).json({ message: e.message })
  }
})

router.post('/test', async (req, res) => {
  const db = req.app.locals.db
  try {
    const result = await sendImTest(db, req.body || {})
    logAudit(db, req, 'im.test', {
      target_type: 'settings', target_id: null,
      detail: `测试 IM 机器人推送：${result.ok ? '成功' : `失败（${result.error}）`}`
    })
    res.json(result)
  } catch (e) {
    res.status(400).json({ ok: false, message: e.message })
  }
})

router.delete('/logs', (req, res) => {
  const db = req.app.locals.db
  const count = clearImPushLogs(db)
  logAudit(db, req, 'im.logs_clear', { target_type: 'settings', target_id: null, detail: `清空 IM 推送日志 ${count} 条` })
  res.json({ message: `已清空 ${count} 条推送日志` })
})

export default router
