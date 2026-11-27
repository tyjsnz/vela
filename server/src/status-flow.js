/**
 * 项目级任务执行状态流配置（低风险方案）
 * 底层 status 物理值仍是 todo/in_progress/blocked/paused/done；这里只做
 * 显示别名、颜色、顺序、显隐与允许流转，done 仍只能由验收链路产生。
 * 配置存 app_settings，key = task_status_flow.<projectId>。
 */

export const FLOW_KEYS = ['todo', 'in_progress', 'blocked', 'paused']

export const DEFAULT_FLOW = {
  columns: [
    { key: 'todo', alias: '未开始', color: '#909399', visible: true, order: 0, droppable: true },
    { key: 'in_progress', alias: '进行中', color: '#2f6bff', visible: true, order: 1, droppable: true },
    { key: 'blocked', alias: '受阻', color: '#f56c6c', visible: true, order: 2, droppable: true },
    { key: 'paused', alias: '暂停', color: '#E6A23C', visible: true, order: 3, droppable: true }
  ],
  initial: 'todo',
  transitions: {
    todo: ['in_progress', 'blocked', 'paused'],
    in_progress: ['todo', 'blocked', 'paused'],
    blocked: ['todo', 'in_progress', 'paused'],
    paused: ['todo', 'in_progress', 'blocked']
  },
  systemAliases: { review: '待验收', done: '已完成' }
}

function clone(v) { return JSON.parse(JSON.stringify(v)) }

/** 合并用户配置与默认值，非法配置自动回落默认 */
export function normalizeFlow(input) {
  const out = clone(DEFAULT_FLOW)
  if (!input || typeof input !== 'object') return out
  if (Array.isArray(input.columns)) {
    const seen = new Set()
    const cols = input.columns
      .filter(c => c && FLOW_KEYS.includes(c.key) && !seen.has(c.key) && seen.add(c.key))
      .map((c, i) => {
        const base = out.columns.find(x => x.key === c.key)
        const alias = String(c.alias ?? '').trim().slice(0, 12)
        const color = String(c.color ?? '').trim()
        return {
          key: c.key,
          alias: alias || base.alias,
          color: /^#[0-9a-fA-F]{6}$/.test(color) ? color : base.color,
          visible: c.visible !== false,
          order: Number.isFinite(Number(c.order)) ? Number(c.order) : i,
          droppable: c.droppable !== false
        }
      })
      .sort((a, b) => a.order - b.order)
    if (cols.length === FLOW_KEYS.length) out.columns = cols
  }
  if (FLOW_KEYS.includes(input.initial)) out.initial = input.initial
  if (input.transitions && typeof input.transitions === 'object') {
    const t = {}
    for (const key of FLOW_KEYS) {
      const list = Array.isArray(input.transitions[key]) ? input.transitions[key].filter(k => FLOW_KEYS.includes(k)) : []
      t[key] = [...new Set([key, ...list])] // 允许停留在当前状态（无变化时不报错）
    }
    out.transitions = t
  }
  if (input.systemAliases && typeof input.systemAliases === 'object') {
    for (const key of ['review', 'done']) {
      const alias = String(input.systemAliases[key] ?? '').trim().slice(0, 12)
      if (alias) out.systemAliases[key] = alias
    }
  }
  return out
}

export function getStatusFlow(db, projectId) {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get(`task_status_flow.${projectId}`)
  let saved = null
  if (row?.value) {
    try { saved = JSON.parse(row.value) } catch { saved = null }
  }
  return normalizeFlow(saved)
}

export function saveStatusFlow(db, projectId, input, userId) {
  const flow = normalizeFlow(input)
  const value = JSON.stringify(flow)
  db.prepare(`
    INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, datetime('now','localtime'))
    ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value,
      updated_by = excluded.updated_by, updated_at = excluded.updated_at
  `).run(`task_status_flow.${projectId}`, value, userId || null)
  return flow
}

export function statusLabel(flow, key) {
  if (key === 'done' || key === 'review') return flow.systemAliases[key] || DEFAULT_FLOW.systemAliases[key]
  return flow.columns.find(c => c.key === key)?.alias || key
}

export function statusOptions(flow) {
  return flow.columns.filter(c => c.visible).map(c => ({ value: c.key, label: c.alias, color: c.color, droppable: c.droppable }))
}

export function canTransition(flow, from, to) {
  if (from === to) return true
  if (!FLOW_KEYS.includes(from) || !FLOW_KEYS.includes(to)) return false
  return (flow.transitions[from] || []).includes(to)
}
