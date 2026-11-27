import { reactive, computed } from 'vue'
import { get, put, del } from './api.js'

/** 默认状态流（与后端 status-flow.js 保持一致） */
export const DEFAULT_FLOW = {
  columns: [
    { key: 'todo', alias: '未开始', color: '#909399', visible: true, order: 0, droppable: true },
    { key: 'in_progress', alias: '进行中', color: '#2f6bff', visible: true, order: 1, droppable: true },
    { key: 'blocked', alias: '受阻', color: '#f56c6c', visible: true, order: 2, droppable: true },
    { key: 'paused', alias: '暂停', color: '#E6A23C', visible: true, order: 3, droppable: true }
  ],
  initial: 'todo',
  transitions: {
    todo: ['todo', 'in_progress', 'blocked', 'paused'],
    in_progress: ['todo', 'in_progress', 'blocked', 'paused'],
    blocked: ['todo', 'in_progress', 'blocked', 'paused'],
    paused: ['todo', 'in_progress', 'blocked', 'paused']
  },
  systemAliases: { review: '待验收', done: '已完成' }
}

const cache = reactive({})

/** 确保项目状态流配置已加载；可传入项目详情接口里内嵌的 status_flow */
export function ensureStatusFlow(projectId, embedded) {
  if (!projectId) return
  if (embedded) {
    cache[projectId] = embedded
    return
  }
  if (cache[projectId]) return
  get(`/projects/${projectId}/task-status-flow`).then(flow => { cache[projectId] = flow }).catch(() => {})
}

export function useStatusFlow(projectId) {
  const pid = typeof projectId === 'function' ? projectId : (projectId && typeof projectId === 'object' && 'value' in projectId ? () => projectId.value : () => projectId)
  const flow = computed(() => cache[pid()] || DEFAULT_FLOW)
  const statusMap = computed(() => {
    const m = {}
    flow.value.columns.forEach(c => {
      m[c.key] = { label: c.alias, type: c.key === 'in_progress' ? 'primary' : c.key === 'blocked' ? 'danger' : c.key === 'paused' ? 'warning' : 'info', color: c.color, visible: c.visible, droppable: c.droppable }
    })
    m.review = { label: flow.value.systemAliases.review, type: 'warning', color: '#E6A23C' }
    m.done = { label: flow.value.systemAliases.done, type: 'success', color: '#34c07c' }
    return m
  })
  const statusOptions = computed(() => flow.value.columns.filter(c => c.visible).map(c => ({ value: c.key, label: c.alias, color: c.color })))
  const label = key => statusMap.value[key]?.label || key
  const nextStatuses = from => flow.value.transitions[from] || []
  return { flow, statusMap, statusOptions, label, nextStatuses }
}

export async function saveStatusFlow(projectId, config) {
  const flow = await put(`/projects/${projectId}/task-status-flow`, config)
  cache[projectId] = flow
  return flow
}

export async function resetStatusFlow(projectId) {
  const flow = await del(`/projects/${projectId}/task-status-flow`)
  cache[projectId] = flow
  return flow
}
