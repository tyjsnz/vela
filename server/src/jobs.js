import { today, addDays, fmtDate } from './utils.js'
import { progressAtDate, projectProgress } from './progress.js'
import { purgeExpired } from './trash.js'
import { withTenant } from './tenant.js'
import { pushImEvent } from './im.js'

/* ================== 配置 ================== */

export function getJobSettings(db) {
  const rows = db.prepare("SELECT key, value FROM app_settings WHERE key IN ('job_daily_reminder','job_weekly_report')").all()
  const map = Object.fromEntries(rows.map(r => [r.key, r.value]))
  return {
    daily: map.job_daily_reminder !== '0',
    weekly: map.job_weekly_report !== '0',
    enabled: process.env.JOBS_ENABLED === '1' || (process.env.NODE_ENV === 'production' && process.env.JOBS_ENABLED !== '0')
  }
}

export function saveJobSettings(db, patch, userId) {
  const put = (key, value) => db.prepare(`
    INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, datetime('now','localtime'))
    ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at
  `).run(key, value ? '1' : '0', userId ?? null)
  if (patch.daily !== undefined) put('job_daily_reminder', !!patch.daily)
  if (patch.weekly !== undefined) put('job_weekly_report', !!patch.weekly)
  return getJobSettings(db)
}

export function jobRuns(db, limit = 20) {
  return db.prepare(`
    SELECT job, run_date, COUNT(*) targets, MAX(created_at) last_at
    FROM job_runs GROUP BY job, run_date ORDER BY run_date DESC, job LIMIT ?
  `).all(limit)
}

/* ================== 工具 ================== */

function activeProjects(db) {
  return db.prepare(`
    SELECT * FROM projects WHERE deleted_at IS NULL AND archived_at IS NULL AND status != 'completed'
    ORDER BY id
  `).all()
}

/** 幂等执行：同一天同一目标只生成一次 */
function once(db, job, date, key, fn) {
  const tx = db.transaction(() => {
    const info = db.prepare('INSERT OR IGNORE INTO job_runs (job, run_date, target_key) VALUES (?,?,?)').run(job, date, key)
    if (!info.changes) return false
    fn()
    return true
  })
  return tx()
}

function notify(db, { project_id, task_id = null, from_user = null, to_user, type = 'remind', message, im_event = null }) {
  db.prepare('INSERT INTO notifications (project_id, task_id, from_user, to_user, type, message) VALUES (?,?,?,?,?,?)')
    .run(project_id, task_id, from_user, to_user, type, message)
  if (im_event) pushImEvent(db, im_event, { title: null, text: message, project_id, task_id })
}

/* ================== 每日未上报 / 逾期提醒 ================== */

export function runDailyReminders(db, { force = false } = {}) {
  const settings = getJobSettings(db)
  if (!force && !settings.daily) return { skipped: true, reason: 'disabled', created: 0 }
  const date = today()
  let created = 0
  const projects = activeProjects(db)

  for (const p of projects) {
    const tasks = db.prepare(`
      SELECT t.id, t.name, t.owner_id, t.status, t.end_date, t.progress, t.review_state
      FROM tasks t WHERE t.project_id = ?
    `).all(p.id)
    const pending = tasks.filter(t => t.progress < 100 && t.review_state !== 'pending' && t.status !== 'paused')
    if (!pending.length) continue

    // 按负责人/参与人汇总未上报
    const byUser = new Map()
    const memberStmt = db.prepare('SELECT user_id FROM task_members WHERE task_id = ?')
    for (const t of pending) {
      const uids = new Set()
      if (t.owner_id) uids.add(t.owner_id)
      memberStmt.all(t.id).forEach(r => uids.add(r.user_id))
      for (const uid of uids) {
        if (!uid) continue
        const reported = db.prepare('SELECT 1 FROM daily_logs WHERE task_id = ? AND user_id = ? AND date = ?').get(t.id, uid, date)
        if (reported) continue
        if (!byUser.has(uid)) byUser.set(uid, [])
        byUser.get(uid).push(t)
      }
    }
    for (const [uid, list] of byUser) {
      const names = list.slice(0, 3).map(t => `「${t.name}」`).join('、')
      const more = list.length > 3 ? ` 等 ${list.length} 项` : ''
      const ok = once(db, 'daily_unreported', date, `${p.id}:${uid}`, () => {
        notify(db, {
          project_id: p.id, from_user: p.owner_id, to_user: uid, im_event: 'daily',
          message: `【今日未上报】项目「${p.name}」有 ${list.length} 项任务尚未填报工时：${names}${more}。请到「我的任务」完成今日上报。`
        })
      })
      if (ok) created++
    }

    // 项目负责人：逾期汇总
    if (p.owner_id) {
      const overdue = pending.filter(t => t.end_date < date)
      if (overdue.length) {
        const names = overdue.slice(0, 3).map(t => `「${t.name}」`).join('、')
        const more = overdue.length > 3 ? ` 等 ${overdue.length} 项` : ''
        const ok = once(db, 'daily_overdue', date, `${p.id}:${p.owner_id}`, () => {
          notify(db, {
            project_id: p.id, from_user: null, to_user: p.owner_id,
            type: 'overdue', im_event: 'overdue',
            message: `【逾期提醒】项目「${p.name}」当前有 ${overdue.length} 项逾期任务：${names}${more}。请安排处理或调整排期。`
          })
        })
        if (ok) created++
      }
    }
  }
  return { skipped: false, created, date }
}

/* ================== 每周项目周报 ================== */

export function runWeeklyReports(db, { force = false } = {}) {
  const settings = getJobSettings(db)
  if (!force && !settings.weekly) return { skipped: true, reason: 'disabled', created: 0 }
  const now = new Date()
  const dow = (now.getDay() + 6) % 7
  const weekStart = fmtDate(new Date(now.getTime() - dow * 86400000))
  const weekEnd = addDays(weekStart, 6)
  const date = today()
  let created = 0

  for (const p of activeProjects(db)) {
    if (!p.owner_id) continue
    const tasks = db.prepare('SELECT * FROM tasks WHERE project_id = ?').all(p.id)
    const leaves = tasks.filter(t => !tasks.some(c => c.parent_id === t.id))
    const list = leaves.length ? leaves : tasks
    const progressStart = progressAtDate(db, p.id, weekStart)
    const progressEnd = progressAtDate(db, p.id, date)
    const doneThisWeek = list.filter(t => t.progress >= 100 && t.end_date >= weekStart && t.end_date <= weekEnd).length
    const overdue = list.filter(t => t.progress < 100 && t.end_date < date).length
    const highRisks = db.prepare("SELECT COUNT(*) c FROM risks WHERE project_id = ? AND status = 'open' AND probability * impact >= 15").get(p.id).c
    const pendingTs = db.prepare(`
      SELECT COUNT(*) c FROM daily_logs l JOIN tasks t ON t.id = l.task_id
      WHERE t.project_id = ? AND l.approval = 'pending'
    `).get(p.id).c
    const delta = Math.round((progressEnd - progressStart) * 10) / 10
    const ok = once(db, 'weekly_report', weekStart, `${p.id}:${p.owner_id}`, () => {
      notify(db, {
        project_id: p.id, from_user: null, to_user: p.owner_id, im_event: 'weekly',
        message: `【项目周报】${weekStart} ~ ${weekEnd}｜项目「${p.name}」进度 ${progressStart}% → ${progressEnd}%（${delta >= 0 ? '+' : ''}${delta}%），本周完成 ${doneThisWeek} 项，逾期 ${overdue} 项，高风险 ${highRisks} 个，待审工时 ${pendingTs} 条。可在「项目周报」查看完整报告。`
      })
    })
    if (ok) created++
  }
  return { skipped: false, created, week_start: weekStart, week_end: weekEnd }
}

/* ================== 调度器 ================== */

export function startScheduler(db) {
  const settings = getJobSettings(db)
  if (!settings.enabled) {
    console.log('[jobs] 自动提醒未启用（JOBS_ENABLED!=1）')
    return
  }
  console.log('[jobs] 自动提醒已启用：每日 09:30 未上报/逾期，每周一 09:00 周报（按企业独立执行）')
  const check = () => {
    const tenants = db.raw.prepare("SELECT id FROM tenants WHERE status = 'active'").all().map(r => r.id)
    for (const tenantId of tenants) {
      withTenant(tenantId, () => {
        try {
          const now = new Date()
          const hhmm = now.getHours() * 60 + now.getMinutes()
          if (hhmm >= 9 * 60 + 30 && hhmm <= 12 * 60) {
            const r = runDailyReminders(db)
            if (r.created) console.log(`[jobs] 企业 ${tenantId} 每日提醒生成 ${r.created} 条`)
          }
          if (now.getDay() === 1 && hhmm >= 9 * 60 && hhmm <= 12 * 60) {
            const r = runWeeklyReports(db)
            if (r.created) console.log(`[jobs] 企业 ${tenantId} 周报生成 ${r.created} 条`)
          }
          if (hhmm >= 3 * 60) {
            const r = purgeExpired(db, { scheduled: true })
            if (r.count) console.log(`[jobs] 企业 ${tenantId} 回收站自动清理 ${r.count} 个过期项目`)
          }
        } catch (e) {
          console.error(`[jobs] 企业 ${tenantId} 执行失败:`, e.message)
        }
      })
    }
  }
  check()
  const timer = setInterval(check, 60 * 1000)
  timer.unref()
}
