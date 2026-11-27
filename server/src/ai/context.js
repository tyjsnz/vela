import { projectInsights } from '../insights.js'
import { projectCost, projectProgress } from '../progress.js'
import { computeSchedule } from '../schedule.js'
import { today, daysBetween, durationDays } from '../utils.js'

const STATUS_LABEL = {
  todo: '未开始', in_progress: '进行中', blocked: '受阻', paused: '暂停', done: '已完成'
}
const RISK_STRATEGY = { avoid: '规避', mitigate: '减轻', transfer: '转移', accept: '接受' }

const cut = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
const round1 = n => Math.round((Number(n) || 0) * 10) / 10

/**
 * 构建发送给 LLM 的项目快照（脱敏、去成本、限长）
 * 不包含：成员时薪、薪资、附件正文、评论原文、账号密码等
 */
export function buildProjectSnapshot(db, project, { anonymize = true, includeCost = false } = {}) {
  const id = project.id
  const tasks = db.prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY sort_order, id').all(id)
  const leaves = tasks.filter(t => !tasks.some(c => c.parent_id === t.id))
  const list = leaves.length ? leaves : tasks
  const { schedule } = computeSchedule(tasks)
  const insights = projectInsights(db, project, tasks)

  // 汇总成员 id，生成脱敏映射（成员A/B...）
  const ids = new Set()
  if (project.owner_id) ids.add(project.owner_id)
  tasks.forEach(t => { if (t.owner_id) ids.add(t.owner_id) })
  db.prepare('SELECT DISTINCT user_id FROM task_members WHERE task_id IN (SELECT id FROM tasks WHERE project_id = ?)')
    .all(id).forEach(r => ids.add(r.user_id))
  db.prepare('SELECT DISTINCT owner_id FROM risks WHERE project_id = ? AND owner_id IS NOT NULL')
    .all(id).forEach(r => ids.add(r.owner_id))
  db.prepare('SELECT DISTINCT user_id FROM activities WHERE project_id = ? AND user_id IS NOT NULL')
    .all(id).forEach(r => ids.add(r.user_id))

  // 脱敏映射覆盖全体成员：自由文本（活动详情、风险标题等）中出现的姓名也一并替换
  const users = anonymize
    ? db.prepare('SELECT id, name FROM users ORDER BY id').all()
    : db.prepare(`SELECT id, name FROM users WHERE id IN (${[...ids].map(() => '?').join(',') || 'NULL'})`).all(...ids)
  const nameMap = new Map()
  users.forEach((u, i) => {
    nameMap.set(u.id, anonymize ? (i < 26 ? `成员${String.fromCharCode(65 + i)}` : `成员${i + 1}`) : u.name)
  })
  const who = uid => (uid ? nameMap.get(uid) || (anonymize ? '成员' : '未指派') : '未指派')

  // 工时（用于计算剩余工作量，不包含金额）
  const hourRows = db.prepare(`
    SELECT l.task_id, SUM(l.hours) h FROM daily_logs l
    JOIN tasks t ON t.id = l.task_id
    WHERE t.project_id = ? AND COALESCE(l.approval, 'approved') != 'rejected'
    GROUP BY l.task_id
  `).all(id)
  const hoursMap = new Map(hourRows.map(r => [r.task_id, r.h]))

  const taskBrief = t => ({
    name: cut(t.name, 60),
    status: STATUS_LABEL[t.status] || t.status,
    progress: round1(t.progress),
    start: t.start_date,
    end: t.end_date,
    owner: who(t.owner_id),
    estimate_hours: round1(t.estimate_hours),
    hours: round1(hoursMap.get(t.id) || 0),
    critical: !!schedule.get(t.id)?.critical,
    float_days: schedule.get(t.id)?.float_days ?? null,
    review_state: t.review_state
  })

  const overdue = list.filter(t => t.progress < 100 && t.end_date < today())
    .sort((a, b) => a.end_date.localeCompare(b.end_date))
    .slice(0, 8)
    .map(t => ({ ...taskBrief(t), days_overdue: daysBetween(t.end_date, today()) }))

  const active = list.filter(t => t.progress > 0 && t.progress < 100)
    .sort((a, b) => (Number(schedule.get(b.id)?.critical) - Number(schedule.get(a.id)?.critical)) || a.end_date.localeCompare(b.end_date))
    .slice(0, 8)
    .map(taskBrief)

  const pendingReview = list.filter(t => t.review_state === 'pending').slice(0, 5).map(taskBrief)

  const risks = db.prepare(`
    SELECT r.*, u.name owner_name FROM risks r LEFT JOIN users u ON u.id = r.owner_id
    WHERE r.project_id = ? AND r.status = 'open' ORDER BY (r.probability * r.impact) DESC LIMIT 8
  `).all(id).map(r => ({
    title: cut(r.title, 60),
    score: r.probability * r.impact,
    strategy: RISK_STRATEGY[r.strategy] || r.strategy,
    owner: who(r.owner_id),
    due_date: r.due_date,
    overdue: !!r.due_date && r.due_date < today()
  }))

  const issues = db.prepare(`
    SELECT i.*, t.name task_name FROM task_issues i JOIN tasks t ON t.id = i.task_id
    WHERE t.project_id = ? AND i.status IN ('open','in_progress') ORDER BY i.id DESC LIMIT 8
  `).all(id).map(i => ({
    task: cut(i.task_name, 50),
    content: cut(i.content, 120),
    impact: cut(i.impact, 120)
  }))

  // 资源负载：未完成任务的剩余工时 vs 未来 10 个工作日容量
  const memberIds = new Set(ids)
  const workload = [...memberIds].slice(0, 12).map(uid => {
    const u = db.prepare('SELECT daily_capacity FROM users WHERE id = ?').get(uid)
    const owned = tasks.filter(t => t.owner_id === uid && t.progress < 100)
    const joined = db.prepare(`
      SELECT t.* FROM tasks t JOIN task_members tm ON tm.task_id = t.id
      WHERE t.project_id = ? AND tm.user_id = ? AND t.progress < 100
    `).all(id, uid)
    const all = [...owned, ...joined.filter(t => !owned.some(o => o.id === t.id))]
    const remaining = all.reduce((s, t) => s + Math.max(0, Number(t.estimate_hours) - (hoursMap.get(t.id) || 0)), 0)
    const capacity = (Number(u?.daily_capacity) || 8) * 10
    return {
      member: who(uid),
      remaining_hours: round1(remaining),
      capacity_10d: round1(capacity),
      utilization: capacity ? Math.round(remaining / capacity * 100) : 0,
      overdue_tasks: all.filter(t => t.end_date < today()).length
    }
  }).sort((a, b) => b.utilization - a.utilization)

  const activities = db.prepare(`
    SELECT a.user_id, a.action, a.detail, a.created_at FROM activities a
    WHERE a.project_id = ? ORDER BY a.id DESC LIMIT 8
  `).all(id).map(a => ({
    user: a.user_id ? who(a.user_id) : '系统',
    action: a.action,
    detail: cut(a.detail, 80),
    at: a.created_at
  }))

  const snapshot = {
    project: {
      name: cut(project.name, 60),
      status: project.status,
      start_date: project.start_date,
      end_date: project.end_date,
      days_left: daysBetween(today(), project.end_date),
      progress: round1(projectProgress(tasks))
    },
    health: {
      score: insights.score,
      grade: insights.grade,
      spi: insights.spi,
      velocity: insights.velocity,
      forecast_finish: insights.forecast_finish,
      forecast_delay: insights.forecast_delay,
      baseline_variance: insights.variance,
      overdue_ratio: insights.overdue_ratio
    },
    counts: {
      tasks: tasks.length,
      leaves: list.length,
      done: list.filter(t => t.progress >= 100).length,
      overdue: list.filter(t => t.progress < 100 && t.end_date < today()).length,
      pending_review: list.filter(t => t.review_state === 'pending').length,
      open_issues: db.prepare("SELECT COUNT(*) c FROM task_issues i JOIN tasks t ON t.id = i.task_id WHERE t.project_id = ? AND i.status IN ('open','in_progress')").get(id).c,
      open_risks: db.prepare("SELECT COUNT(*) c FROM risks WHERE project_id = ? AND status = 'open'").get(id).c,
      high_risks: db.prepare("SELECT COUNT(*) c FROM risks WHERE project_id = ? AND status = 'open' AND probability*impact >= 15").get(id).c
    },
    overdue_tasks: overdue,
    active_tasks: active,
    pending_review: pendingReview,
    risks,
    issues,
    workload,
    recent_activities: activities,
    data_quality: {
      tasks_without_estimate: list.filter(t => !(Number(t.estimate_hours) > 0)).length,
      tasks_without_owner: list.filter(t => !t.owner_id).length,
      note: '快照仅包含任务、排期、工时、风险、问题与负载的结构化摘要，不含附件正文、评论原文与个人薪资信息。'
    }
  }
  if (includeCost) {
    snapshot.cost = {
      approved: projectCost(db, id, 'approved'),
      pending: projectCost(db, id, 'pending')
    }
  }

  // 自由文本二次脱敏：将真实姓名替换为成员代号（按长度降序，避免短名误替换）
  let safeSnapshot = snapshot
  if (anonymize) {
    const pairs = users
      .filter(u => u.name && u.name.length >= 2)
      .map(u => [u.name, nameMap.get(u.id)])
      .sort((a, b) => b[0].length - a[0].length)
    const scrubText = text => {
      let out = String(text)
      for (const [real, alias] of pairs) {
        if (real && alias && out.includes(real)) out = out.split(real).join(alias)
      }
      return out
    }
    const walk = v => {
      if (typeof v === 'string') return scrubText(v)
      if (Array.isArray(v)) return v.map(walk)
      if (v && typeof v === 'object') {
        const o = {}
        for (const [k, val] of Object.entries(v)) o[k] = walk(val)
        return o
      }
      return v
    }
    safeSnapshot = walk(snapshot)
  }

  return {
    snapshot: safeSnapshot,
    meta: {
      anonymized: anonymize,
      include_cost: includeCost,
      task_count: tasks.length,
      member_count: memberIds.size,
      generated_at: new Date().toISOString()
    }
  }
}
