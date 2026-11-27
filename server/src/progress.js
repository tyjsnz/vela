import { durationDays, daysBetween, today, addDays, HOURS_PER_DAY } from './utils.js'

/**
 * 计算项目进度相关数据。
 * 规则：
 *  - 叶子任务权重 = 工期天数（自然日，含首尾，最小 1）
 *  - 父任务进度 = 子任务按权重加权平均
 *  - 项目进度   = 所有叶子任务按权重加权平均
 *  - 任务对项目进度的贡献 = 权重/总权重 × 进度
 *  - 任务全部完成可为项目带来的进度提升 = 权重/总权重 × (1 - 进度)
 */
export function buildTaskTree(tasks, membersByTask = new Map()) {
  const map = new Map()
  tasks.forEach(t => map.set(t.id, { ...t, children: [], members: membersByTask.get(t.id) || [] }))
  const roots = []
  for (const node of map.values()) {
    if (node.parent_id && map.has(node.parent_id)) map.get(node.parent_id).children.push(node)
    else roots.push(node)
  }

  const weightOf = node => (node.children.length
    ? node.children.reduce((s, c) => s + weightOf(c), 0)
    : durationDays(node.start_date, node.end_date))

  const calc = node => {
    if (node.children.length) {
      node.children.forEach(calc)
      const w = node.children.reduce((s, c) => s + c.weight, 0) || 1
      node.progress = Math.round(node.children.reduce((s, c) => s + c.weight * c.progress, 0) / w)
      node.weight = w
      if (node.progress >= 100) node.status = 'done'
      else if (node.status === 'todo' && node.progress > 0) node.status = 'in_progress'
    } else {
      node.weight = durationDays(node.start_date, node.end_date)
    }
    node.is_leaf = node.children.length === 0
    node.overdue = node.progress < 100 && node.end_date < today()
    node.days_left = daysBetween(today(), node.end_date)
    return node
  }
  roots.forEach(calc)
  return roots
}

export function projectProgress(tasks) {
  const leaves = tasks.filter(t => !tasks.some(c => c.parent_id === t.id))
  const list = leaves.length ? leaves : tasks
  const total = list.reduce((s, t) => s + durationDays(t.start_date, t.end_date), 0) || 1
  const done = list.reduce((s, t) => s + durationDays(t.start_date, t.end_date) * t.progress, 0)
  return Math.round((done / total) * 10) / 10
}

/** 某一天的项目进度（取该日及之前每条任务最近一次上报） */
export function progressAtDate(db, projectId, date) {
  const tasks = db.prepare('SELECT * FROM tasks WHERE project_id = ?').all(projectId)
  if (!tasks.length) return 0
  const leaves = tasks.filter(t => !tasks.some(c => c.parent_id === t.id))
  const list = leaves.length ? leaves : tasks
  const stmt = db.prepare('SELECT progress FROM daily_logs WHERE task_id = ? AND date <= ? ORDER BY date DESC, id DESC LIMIT 1')
  const total = list.reduce((s, t) => s + durationDays(t.start_date, t.end_date), 0) || 1
  const done = list.reduce((s, t) => {
    const log = stmt.get(t.id, date)
    return s + durationDays(t.start_date, t.end_date) * (log ? log.progress : 0)
  }, 0)
  return Math.round((done / total) * 10) / 10
}

/* ================== 工时驱动进度 ================== */

/**
 * 叶子任务进度由系统计算：
 *  - 已验收通过 → 100%
 *  - 否则 = 累计投入工时 / 预估工时，封顶 99%（保留 1% 给验收）
 *  - 无预估工时 → 0%
 */
export function calcLeafProgress(totalHours, estimateHours, reviewState = 'none') {
  if (reviewState === 'approved') return 100
  if (!estimateHours || estimateHours <= 0) return 0
  const raw = (Number(totalHours) / Number(estimateHours)) * 100
  return Math.max(0, Math.min(99, Math.round(raw)))
}

/** 任务累计投入工时（不含已驳回） */
export function taskHours(db, taskId) {
  return Math.round(db.prepare(`
    SELECT COALESCE(SUM(hours), 0) h FROM daily_logs
    WHERE task_id = ? AND COALESCE(approval, 'approved') != 'rejected'
  `).get(taskId).h * 10) / 10
}

/** 任务今日已填报工时（不含已驳回） */
export function todayHours(db, taskId, date = today()) {
  return Math.round(db.prepare(`
    SELECT COALESCE(SUM(hours), 0) h FROM daily_logs
    WHERE task_id = ? AND date = ? AND COALESCE(approval, 'approved') != 'rejected'
  `).get(taskId, date).h * 10) / 10
}

/** 任务工时审批汇总：按状态返回工时与成本 */
export function taskHoursBreakdown(db, taskId) {
  const rows = db.prepare(`
    SELECT COALESCE(l.approval, 'approved') approval,
           ROUND(SUM(l.hours), 1) hours,
           ROUND(SUM(l.hours * COALESCE(u.hourly_rate, 0)), 2) cost
    FROM daily_logs l LEFT JOIN users u ON u.id = l.user_id
    WHERE l.task_id = ?
    GROUP BY COALESCE(l.approval, 'approved')
  `).all(taskId)
  const out = { pending: { hours: 0, cost: 0 }, approved: { hours: 0, cost: 0 }, rejected: { hours: 0, cost: 0 } }
  rows.forEach(r => { if (out[r.approval]) out[r.approval] = { hours: r.hours || 0, cost: r.cost || 0 } })
  return out
}

/** 项目工时成本（默认只统计已审批通过） */
export function projectCost(db, projectId, approval = 'approved') {
  const row = db.prepare(`
    SELECT ROUND(COALESCE(SUM(l.hours), 0), 1) hours,
           ROUND(COALESCE(SUM(l.hours * COALESCE(u.hourly_rate, 0)), 0), 2) cost
    FROM daily_logs l
    JOIN tasks t ON t.id = l.task_id
    LEFT JOIN users u ON u.id = l.user_id
    WHERE t.project_id = ? AND COALESCE(l.approval, 'approved') = ?
  `).get(projectId, approval)
  return { hours: row.hours || 0, cost: row.cost || 0 }
}

/** 默认预估工时 = 工期天数 × 8h × 参与人数 */
export function estimateHoursFor(start, end, peopleCount = 1) {
  return Math.max(1, durationDays(start, end)) * HOURS_PER_DAY * Math.max(1, Number(peopleCount) || 1)
}

/**
 * 今日建议工时（用于每日工作上报的默认值）：
 *  - 剩余工时 ÷ 剩余工作日 ÷ 参与人数
 *  - 单人单日最多 8h，最小 0.5h，且不超过剩余工时
 *  - 不含已驳回工时
 */
export function suggestedDailyHours(db, task) {
  const estimate = Number(task.estimate_hours) || 0
  const remaining = Math.max(0, estimate - taskHours(db, task.id))
  if (remaining <= 0) return 0
  const start = task.start_date > today() ? task.start_date : today()
  let workdays = 0
  if (task.end_date >= start) {
    let d = start
    let guard = 0
    while (d <= task.end_date && guard++ < 400) {
      const wd = new Date(d + 'T00:00:00').getDay()
      if (wd !== 0 && wd !== 6) workdays++
      d = addDays(d, 1)
    }
  }
  if (!workdays) workdays = 1
  const people = Math.max(1, db.prepare(`
    SELECT COUNT(DISTINCT uid) c FROM (
      SELECT owner_id uid FROM tasks WHERE id = ? AND owner_id IS NOT NULL
      UNION
      SELECT user_id FROM task_members WHERE task_id = ?
    )
  `).get(task.id, task.id).c)
  const share = remaining / workdays / people
  const suggested = Math.min(HOURS_PER_DAY, remaining, Math.max(0.5, share))
  return Math.round(suggested * 2) / 2
}

/**
 * 以工时为准重新物化任务进度与状态（仅叶子任务）。
 * 父任务进度在读取时由子任务加权计算，不落库。
 */
export function syncTaskProgress(db, taskId) {
  const t = db.prepare('SELECT id, estimate_hours, review_state, status FROM tasks WHERE id = ?').get(taskId)
  if (!t) return null
  const hours = taskHours(db, taskId)
  const progress = calcLeafProgress(hours, t.estimate_hours, t.review_state)
  let status = t.status
  if (t.review_state === 'approved') status = 'done'
  else if (status === 'done') status = 'in_progress'
  else if (progress > 0 && status === 'todo') status = 'in_progress'
  else if (progress === 0 && status !== 'blocked' && status !== 'paused') status = 'todo'
  db.prepare("UPDATE tasks SET progress = ?, status = ?, updated_at = datetime('now','localtime') WHERE id = ?")
    .run(progress, status, taskId)
  return { progress, status, hours, estimate_hours: t.estimate_hours, review_state: t.review_state }
}
