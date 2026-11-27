/**
 * 统一权限口径（v1.1）
 * - 可见：公开项目全员可见；私有项目仅管理员/负责人/项目成员可见
 * - 管理：管理员或项目负责人（editor 可编辑任务，但不能审批/看成本）
 * - 成本：管理员或项目负责人
 */
/** 当前用户可见的项目 id；admin 返回 null 表示全部 */
export function visibleProjectIds(db, user) {
  if (!user) return []
  if (user.role === 'admin') return null
  const all = db.prepare('SELECT id, visibility, owner_id FROM projects').all()
  const memberIds = new Set(
    db.prepare('SELECT project_id FROM project_members WHERE user_id = ?').all(user.id).map(r => r.project_id)
  )
  return all
    .filter(p => p.visibility !== 'private' || p.owner_id === user.id || memberIds.has(p.id))
    .map(p => p.id)
}

export function projectRole(db, userId, projectId) {
  if (!userId || !projectId) return null
  return db.prepare('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?')
    .get(projectId, userId)?.role || null
}

export function isProjectOwner(user, project) {
  return !!user && !!project && project.owner_id === user.id
}

/** 是否可查看项目（公司内公开 + 私有成员可见） */
export function canViewProject(db, user, project) {
  if (!user || !project) return false
  if (user.role === 'admin') return true
  if (isProjectOwner(user, project)) return true
  if (project.visibility !== 'private') return true
  return !!projectRole(db, user.id, project.id)
}

/** 是否可管理项目（编辑/删除/基线/迭代/风险/文档结构） */
export function canManageProject(db, user, project) {
  if (!user || !project) return false
  if (user.role === 'admin') return true
  if (isProjectOwner(user, project)) return true
  return projectRole(db, user.id, project.id) === 'editor'
}

/** 工时审批 / 验收：管理员或项目负责人 */
export function canApproveProject(user, project) {
  if (!user || !project) return false
  return user.role === 'admin' || isProjectOwner(user, project)
}

/** 成本（金额）可见性：管理员或项目负责人 */
export function canViewCost(user, project) {
  if (!user || !project) return false
  return user.role === 'admin' || isProjectOwner(user, project)
}

/** 是否参与项目（负责人/成员/任务执行人），公开项目的纯浏览者不算 */
export function isProjectParticipant(db, user, project) {
  if (!user || !project) return false
  if (user.role === 'admin') return true
  if (isProjectOwner(user, project)) return true
  return !!projectRole(db, user.id, project.id)
}

/** 任务填报/改状态/评论等执行侧权限 */
export function canReportTask(db, user, task, project) {
  if (!user || !task) return false
  if (user.role === 'admin') return true
  if (project?.owner_id === user.id) return true
  if (task.owner_id === user.id) return true
  if (db.prepare('SELECT 1 FROM task_members WHERE task_id = ? AND user_id = ?').get(task.id, user.id)) return true
  // 项目编辑者可管理任务；普通项目成员只能填报自己负责/参与的任务
  return projectRole(db, user.id, task.project_id) === 'editor'
}

/** 加入项目成员（不降级已有角色） */
export function ensureProjectMember(db, projectId, userId, role = 'viewer') {
  if (!projectId || !userId) return
  const current = projectRole(db, userId, projectId)
  if (!current) {
    db.prepare('INSERT OR IGNORE INTO project_members (project_id, user_id, role) VALUES (?,?,?)')
      .run(projectId, userId, role)
  } else if (current === 'viewer' && role === 'editor') {
    db.prepare('UPDATE project_members SET role = ? WHERE project_id = ? AND user_id = ?')
      .run(role, projectId, userId)
  }
}

/** 任务指派后同步到项目成员，保证私有项目内执行人可见 */
export function syncTaskAssignees(db, taskId, projectId, ownerId, memberIds = []) {
  ensureProjectMember(db, projectId, ownerId, 'viewer')
  for (const uid of memberIds) ensureProjectMember(db, projectId, uid, 'viewer')
}

/** 校验请求中的用户 id 都属于当前企业（视图自动按 tenant_id 过滤） */
export function usersInTenant(db, ids) {
  const list = [...new Set((Array.isArray(ids) ? ids : [ids])
    .filter(v => v !== null && v !== undefined && v !== '')
    .map(Number).filter(Number.isInteger))]
  if (!list.length) return true
  const ph = list.map(() => '?').join(',')
  return db.prepare(`SELECT COUNT(*) c FROM users WHERE id IN (${ph})`).get(...list).c === list.length
}

export const ROLE_LABEL = { owner: '负责人', editor: '编辑者', viewer: '成员' }
