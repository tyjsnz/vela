import { durationDays, daysBetween, addDays } from './utils.js'

/**
 * 关键路径法（CPM）：
 *  - 基于任务工期与 FS 依赖（depends_on）计算每项任务的浮动时间（float）
 *  - float = 0 的任务即关键任务：延误 1 天，项目完工日顺延 1 天
 *  - 同时检测依赖冲突（后继任务开始早于前置任务结束）
 *
 * 返回：
 *  schedule: Map<taskId, { critical, float_days, cpm_start, cpm_end }>
 *  project:  { project_start, cpm_finish, planned_end, finish_variance, has_cycle }
 */
export function computeSchedule(tasks) {
  const byId = new Map(tasks.map(t => [t.id, t]))
  const preds = new Map()
  const succs = new Map()
  tasks.forEach(t => { preds.set(t.id, []); succs.set(t.id, []) })

  for (const t of tasks) {
    if (t.depends_on && byId.has(t.depends_on) && t.depends_on !== t.id) {
      preds.get(t.id).push(t.depends_on)
      succs.get(t.depends_on).push(t.id)
    }
  }

  const cycleNodes = findCycles(tasks, preds)
  // 存在环的边视为无效，避免死循环（同时在结果中标记）
  for (const id of cycleNodes) {
    preds.set(id, [])
    succs.set(id, [])
  }

  const dur = t => durationDays(t.start_date, t.end_date)

  // ---- 前向传递：最早开始/完成（以天为偏移量） ----
  const inDegree = new Map()
  tasks.forEach(t => inDegree.set(t.id, preds.get(t.id).length))
  const queue = tasks.filter(t => inDegree.get(t.id) === 0).map(t => t.id)
  const order = []
  while (queue.length) {
    const id = queue.shift()
    order.push(id)
    for (const s of succs.get(id)) {
      inDegree.set(s, inDegree.get(s) - 1)
      if (inDegree.get(s) === 0) queue.push(s)
    }
  }
  // 环内节点补进 order（已被剔除边，正常应全部入队；兜底）
  tasks.forEach(t => { if (!order.includes(t.id)) order.push(t.id) })

  const ES = new Map(), EF = new Map()
  for (const id of order) {
    const t = byId.get(id)
    const d = dur(t)
    const predIds = preds.get(id)
    const es = predIds.length ? Math.max(...predIds.map(p => EF.get(p) ?? 0)) : 0
    ES.set(id, es)
    EF.set(id, es + d)
  }

  // ---- 后向传递：最晚开始/完成 ----
  const projectEnd = Math.max(...[...EF.values()], 0)
  const LS = new Map(), LF = new Map()
  for (const id of [...order].reverse()) {
    const t = byId.get(id)
    const d = dur(t)
    const succIds = succs.get(id)
    const lf = succIds.length ? Math.min(...succIds.map(s => LS.get(s) ?? projectEnd)) : projectEnd
    LF.set(id, lf)
    LS.set(id, lf - d)
  }

  // ---- 日历日期换算 ----
  const projectStart = tasks.length
    ? tasks.reduce((m, t) => (t.start_date < m ? t.start_date : m), tasks[0].start_date)
    : null
  const plannedEnd = tasks.length
    ? tasks.reduce((m, t) => (t.end_date > m ? t.end_date : m), tasks[0].end_date)
    : null
  const cpmFinish = projectStart ? addDays(projectStart, projectEnd - 1) : null

  const schedule = new Map()
  for (const t of tasks) {
    const float = (LS.get(t.id) ?? 0) - (ES.get(t.id) ?? 0)
    schedule.set(t.id, {
      critical: float <= 0 && !cycleNodes.has(t.id),
      float_days: float,
      cpm_start: projectStart ? addDays(projectStart, ES.get(t.id)) : t.start_date,
      cpm_end: projectStart ? addDays(projectStart, EF.get(t.id) - 1) : t.end_date
    })
  }

  return {
    schedule,
    project: {
      project_start: projectStart,
      cpm_finish: cpmFinish,
      planned_end: plannedEnd,
      finish_variance: plannedEnd && cpmFinish ? daysBetween(cpmFinish, plannedEnd) : 0, // >0 = 计划晚于关键路径
      has_cycle: cycleNodes.size > 0
    }
  }
}

/** 依赖冲突：后继开始日期必须 ≥ 前置结束日期 + 1 天（FS） */
export function checkDependencyConflicts(tasks) {
  const byId = new Map(tasks.map(t => [t.id, t]))
  const conflicts = []
  for (const t of tasks) {
    if (!t.depends_on) continue
    const p = byId.get(t.depends_on)
    if (!p) continue
    const earliest = addDays(p.end_date, 1)
    if (t.start_date < earliest) {
      conflicts.push({
        task_id: t.id, task_name: t.name,
        pred_id: p.id, pred_name: p.name,
        earliest_start: earliest, current_start: t.start_date,
        overlap_days: daysBetween(t.start_date, earliest)
      })
    }
  }
  return conflicts
}

/** 找出依赖图中的环（返回环上节点 id 集合） */
function findCycles(tasks, preds) {
  const state = new Map() // 0=未访问 1=访问中 2=完成
  const cyclic = new Set()
  const visit = (id, stack) => {
    if (state.get(id) === 1) {
      const idx = stack.indexOf(id)
      if (idx >= 0) stack.slice(idx).forEach(x => cyclic.add(x))
      return
    }
    if (state.get(id) === 2) return
    state.set(id, 1)
    for (const p of preds.get(id) || []) visit(p, [...stack, id])
    state.set(id, 2)
  }
  tasks.forEach(t => visit(t.id, [t.id]))
  return cyclic
}

/**
 * 计划（基线）进度曲线：按基线日期线性插值
 * 返回某日的"应该达到"的项目进度 %
 */
export function plannedProgressAt(tasks, date) {
  const leaves = tasks.filter(t => !tasks.some(c => c.parent_id === t.id))
  const list = (leaves.length ? leaves : tasks).filter(t => t.baseline_start && t.baseline_end)
  if (!list.length) return null
  const total = list.reduce((s, t) => s + durationDays(t.baseline_start, t.baseline_end), 0) || 1
  const done = list.reduce((s, t) => {
    const d = durationDays(t.baseline_start, t.baseline_end)
    const elapsed = daysBetween(t.baseline_start, date) + 1
    const f = Math.max(0, Math.min(1, elapsed / d))
    return s + d * f
  }, 0)
  return Math.round((done / total) * 1000) / 10
}
