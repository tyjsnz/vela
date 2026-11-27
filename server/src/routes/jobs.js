import { Router } from 'express'
import { auth, adminOnly } from '../auth.js'
import { getJobSettings, saveJobSettings, runDailyReminders, runWeeklyReports, jobRuns } from '../jobs.js'
import { logAudit } from '../audit.js'

const router = Router()
router.use(auth(), adminOnly)

router.get('/settings', (req, res) => {
  const db = req.app.locals.db
  res.json({
    ...getJobSettings(db),
    runs: jobRuns(db, 20),
    schedule: { daily: '每日 09:30（未上报 + 逾期汇总）', weekly: '每周一 09:00（项目周报）' }
  })
})

router.put('/settings', (req, res) => {
  const db = req.app.locals.db
  const before = getJobSettings(db)
  const settings = saveJobSettings(db, req.body || {}, req.user.id)
  logAudit(db, req, 'jobs.settings_update', {
    target_type: 'settings', target_id: null, detail: '更新自动提醒配置',
    before: { daily: before.daily, weekly: before.weekly },
    after: { daily: settings.daily, weekly: settings.weekly }
  })
  res.json({ message: '自动提醒配置已保存', ...settings })
})

router.post('/run', (req, res) => {
  const db = req.app.locals.db
  const job = req.body?.job
  if (!['daily', 'weekly'].includes(job)) return res.status(400).json({ message: 'job 只能是 daily 或 weekly' })
  const result = job === 'daily' ? runDailyReminders(db, { force: true }) : runWeeklyReports(db, { force: true })
  logAudit(db, req, 'jobs.run', { target_type: 'settings', detail: `手动执行${job === 'daily' ? '每日提醒' : '周报生成'}，新增 ${result.created} 条` })
  res.json({
    message: result.skipped ? '任务已跳过' : `执行完成，新增 ${result.created} 条通知`,
    ...result
  })
})

export default router
