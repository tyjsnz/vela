/**
 * 项目生命周期：
 *  - 基础状态仍用 projects.status（planning/active/paused/completed）
 *  - 归档、回收站用独立时间戳表达，避免破坏既有状态约束
 *  - 生命周期优先级：回收站 > 已归档 > 已完成 > 基础状态
 */
export function projectLifecycle(project) {
  if (!project) return null
  if (project.deleted_at) return 'trash'
  if (project.archived_at) return 'archived'
  if (project.status === 'completed') return 'completed'
  return project.status
}

/** 完成 / 归档 / 回收站均为只读 */
export function isProjectReadOnly(project) {
  if (!project) return false
  return !!project.deleted_at || !!project.archived_at || project.status === 'completed'
}

export const READ_ONLY_MESSAGE = '项目已结项、归档或进入回收站，处于只读状态；请先重新打开或恢复后再操作'

/** 在写接口中调用：只读时直接返回 403，并返回 true 表示已处理 */
export function rejectIfReadOnly(project, res) {
  if (!isProjectReadOnly(project)) return false
  res.status(403).json({ message: READ_ONLY_MESSAGE, lifecycle: projectLifecycle(project) })
  return true
}

export const LIFECYCLE_LABELS = {
  planning: '规划中',
  active: '进行中',
  paused: '已暂停',
  completed: '已完成',
  archived: '已归档',
  trash: '回收站'
}
