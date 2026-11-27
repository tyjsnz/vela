/** 活动时间线：记录所有关键写操作，用于审计与协作留痕 */
export function logActivity(db, { project_id, task_id = null, user_id = null, action, detail = '' }) {
  try {
    db.prepare('INSERT INTO activities (project_id, task_id, user_id, action, detail) VALUES (?,?,?,?,?)')
      .run(project_id, task_id, user_id, action, detail)
  } catch (e) {
    console.error('[activity] 记录失败:', e.message)
  }
}

/** 常用动作文案 */
export const ACTIVITY_LABELS = {
  'task.create': '新建任务',
  'task.update': '更新任务',
  'task.delete': '删除任务',
  'task.reschedule': '调整排期',
  'progress.report': '填报工时',
  'task.status': '更新任务状态',
  'hours.approve': '审批工时',
  'hours.reject': '驳回工时',
  'review.approve': '验收通过',
  'review.reject': '验收驳回',
  'issue.add': '记录问题',
  'issue.resolve': '解决问题',
  'remind': '发送催办',
  'attach.upload': '上传附件',
  'attach.delete': '删除附件',
  'comment.add': '发表评论',
  'baseline.lock': '锁定计划基线',
  'baseline.reset': '重置计划基线',
  'sprint.create': '创建迭代',
  'sprint.update': '更新迭代',
  'sprint.delete': '删除迭代',
  'task.sprint': '调整迭代归属',
  'risk.create': '登记风险',
  'risk.update': '更新风险',
  'risk.close': '关闭风险',
  'risk.delete': '删除风险',
  'project.complete': '项目结项',
  'project.archive': '项目归档',
  'project.unarchive': '取消归档',
  'project.reopen': '重新打开项目',
  'project.trash': '移入回收站',
  'project.restore': '恢复项目',
  'document.create': '上传文档',
  'document.version': '更新文档版本',
  'document.update': '更新文档信息',
  'document.delete': '删除文档',
  'document.folder': '管理文档文件夹',
  'document.overview': '更新项目概况'
}
