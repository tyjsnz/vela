/**
 * MCP 工具注册表
 * 原则：只做参数校验与权限映射，业务口径尽量复用现有模块（progress / status-flow / permissions）。
 * 每个 handler 返回普通对象，由 server.js 统一包装为 MCP CallToolResult。
 */
import { z } from 'zod'
import { visibleProjectIds, canViewProject, canApproveProject, canReportTask, isProjectParticipant, projectRole } from '../permissions.js'
import { projectStats } from '../routes/projects.js'
import { buildTaskTree, calcLeafProgress, projectProgress, progressAtDate, taskHours, taskHoursBreakdown } from '../progress.js'
import { computeSchedule } from '../schedule.js'
import { projectInsights } from '../insights.js'
import { logActivity } from '../activity.js'
import { isProjectReadOnly, projectLifecycle, LIFECYCLE_LABELS } from '../lifecycle.js'
import { getStatusFlow, statusLabel, canTransition, FLOW_KEYS } from '../status-flow.js'
import { logAudit } from '../audit.js'
import { pushImEvent } from '../im.js'
import { today, addDays } from '../utils.js'
import { TOOL_SCOPES } from './token.js'

const fail = message => { throw new Error(message) }
const round1 = v => Math.round(Number(v || 0) * 10) / 10
const nowSql = () => new Date().toISOString().slice(0, 19).replace('T', ' ')

function actor(ctx) {
  return { id: ctx.userId, role: ctx.role, name: ctx.name, username: ctx.username }
}

function getProject(db, id) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
  if (!project) fail('项目不存在')
  return project
}

function requireProject(db, ctx, id) {
  const project = getProject(db, id)
  if (!canViewProject(db, actor(ctx), project)) fail('无权访问该项目')
  return project
}

function taskOf(db, taskId) {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId)
  if (!task) fail('任务不存在')
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(task.project_id)
  if (!project) fail('任务所属项目不存在')
  return { task, project }
}

function requireTaskView(db, ctx, taskId) {
  const found = taskOf(db, taskId)
  if (!canViewProject(db, actor(ctx), found.project)) fail('无权访问该任务')
  return found
}

function requireTaskWrite(db, ctx, taskId) {
  const found = taskOf(db, taskId)
  const user = actor(ctx)
  if (!canReportTask(db, user, found.task, found.project)) fail('只有该任务的负责人/参与人可操作')
  if (isProjectReadOnly(found.project)) fail('项目处于只读状态，不能修改')
  return found
}

const ISSUE_STATUS_LABEL = { open: '待处理', in_progress: '处理中', resolved: '已解决', closed: '已关闭', rejected: '已拒绝' }
const ISSUE_TRANSITIONS = {
  open: ['open', 'in_progress', 'rejected'],
  in_progress: ['in_progress', 'resolved', 'open'],
  resolved: ['resolved', 'closed', 'in_progress'],
  closed: ['closed', 'open'],
  rejected: ['rejected', 'open']
}

/* ============================ 只读工具 ============================ */

const readTools = [
  {
    name: 'vela_list_projects',
    config: {
      title: '项目列表',
      description: '列出当前用户可见的项目及其进度概览。',
      inputSchema: z.object({ limit: z.number().int().min(1).max(100).optional().describe('最多返回条数，默认 50') })
    },
    handler(args, ctx, db) {
      const visible = visibleProjectIds(db, actor(ctx))
      const rows = db.prepare(`
        SELECT id, name, code, status, visibility, start_date, end_date, owner_id
        FROM projects WHERE archived_at IS NULL AND deleted_at IS NULL ORDER BY id DESC
      `).all().filter(p => visible === null || visible.includes(p.id)).slice(0, args.limit || 50)
      return rows.map(p => {
        const stats = projectStats(db, p)
        return {
          id: p.id, name: p.name, code: p.code, status: p.status, visibility: p.visibility,
          owner_id: p.owner_id, start_date: p.start_date, end_date: p.end_date,
          progress: stats.progress, total_tasks: stats.total_tasks, overdue_tasks: stats.overdue_tasks,
          open_issues: stats.open_issues, lifecycle: LIFECYCLE_LABELS[projectLifecycle(p)] || ''
        }
      })
    }
  },
  {
    name: 'vela_get_project_brief',
    config: {
      title: '项目概况',
      description: '获取单个项目的详细信息、成员与自定义任务状态流。',
      inputSchema: z.object({ project_id: z.number().int().positive().describe('项目 ID') })
    },
    handler(args, ctx, db) {
      const project = requireProject(db, ctx, args.project_id)
      const members = db.prepare(`
        SELECT u.id, u.name, u.title, pm.role FROM project_members pm
        JOIN users u ON u.id = pm.user_id WHERE pm.project_id = ? ORDER BY pm.role, u.id
      `).all(project.id)
      const flow = getStatusFlow(db, project.id)
      return {
        id: project.id, name: project.name, code: project.code, description: project.description,
        status: project.status, visibility: project.visibility, start_date: project.start_date,
        end_date: project.end_date, owner_id: project.owner_id,
        lifecycle: LIFECYCLE_LABELS[projectLifecycle(project)] || '',
        members,
        task_statuses: [
          ...flow.columns.filter(c => c.visible).map(c => ({ value: c.key, label: c.alias })),
          { value: 'review', label: flow.systemAliases.review },
          { value: 'done', label: flow.systemAliases.done }
        ]
      }
    }
  },
  {
    name: 'vela_get_project_stats',
    config: {
      title: '项目统计',
      description: '获取项目进度、逾期、缺陷、风险、洞察等完整统计。',
      inputSchema: z.object({ project_id: z.number().int().positive().describe('项目 ID') })
    },
    handler(args, ctx, db) {
      const project = requireProject(db, ctx, args.project_id)
      const stats = projectStats(db, project)
      return {
        project_id: project.id, progress: stats.progress, delta_today: stats.delta_today,
        total_tasks: stats.total_tasks, done_tasks: stats.done_tasks, overdue_tasks: stats.overdue_tasks,
        open_issues: stats.open_issues, member_count: stats.member_count,
        reports_today: stats.reports_today, hours_today: stats.hours_today, days_left: stats.days_left,
        insights: stats.insights
      }
    }
  },
  {
    name: 'vela_get_task_tree',
    config: {
      title: '任务树',
      description: '获取项目的 WBS 任务树（含负责人、状态、进度、开放缺陷数）。',
      inputSchema: z.object({ project_id: z.number().int().positive().describe('项目 ID') })
    },
    handler(args, ctx, db) {
      const project = requireProject(db, ctx, args.project_id)
      const flow = getStatusFlow(db, project.id)
      const tasks = db.prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY sort_order, id').all(project.id)
      const ids = tasks.map(t => t.id)
      const hoursMap = new Map()
      const membersByTask = new Map()
      if (ids.length) {
        const ph = ids.map(() => '?').join(',')
        db.prepare(`SELECT task_id, SUM(hours) h FROM daily_logs WHERE task_id IN (${ph})
          AND COALESCE(approval,'approved') != 'rejected' GROUP BY task_id`).all(...ids)
          .forEach(r => hoursMap.set(r.task_id, r.h))
        db.prepare(`SELECT tm.task_id, u.id, u.name FROM task_members tm JOIN users u ON u.id = tm.user_id
          WHERE tm.task_id IN (${ph})`).all(...ids).forEach(r => {
          if (!membersByTask.has(r.task_id)) membersByTask.set(r.task_id, [])
          membersByTask.get(r.task_id).push({ id: r.id, name: r.name })
        })
      }
      const parentIds = new Set(tasks.map(t => t.parent_id).filter(Boolean))
      tasks.forEach(t => {
        if (!parentIds.has(t.id)) t.progress = calcLeafProgress(hoursMap.get(t.id) || 0, t.estimate_hours, t.review_state)
      })
      let tree = buildTaskTree(tasks, membersByTask)
      const { schedule } = computeSchedule(tasks)
      const issueStmt = db.prepare("SELECT COUNT(*) c FROM task_issues WHERE task_id = ? AND status IN ('open','in_progress')")
      const walk = nodes => nodes.forEach(n => {
        const s = schedule.get(n.id)
        n.status_label = statusLabel(flow, n.status)
        n.review_label = n.review_state === 'approved' ? flow.systemAliases.done
          : n.review_state === 'pending' ? flow.systemAliases.review : ''
        n.total_hours = round1(hoursMap.get(n.id) || 0)
        n.open_issues = issueStmt.get(n.id).c
        n.critical = !!s?.critical
        delete n.description // 控制返回体积，详情请用 vela_get_task_detail
        walk(n.children)
      })
      walk(tree)
      return { project_id: project.id, progress: projectProgress(tasks), tree }
    }
  },
  {
    name: 'vela_get_task_detail',
    config: {
      title: '任务详情',
      description: '获取任务详情、缺陷、最近动态与评论。',
      inputSchema: z.object({ task_id: z.number().int().positive().describe('任务 ID') })
    },
    handler(args, ctx, db) {
      const { task, project } = requireTaskView(db, ctx, args.task_id)
      const owner = task.owner_id ? db.prepare('SELECT id, name FROM users WHERE id = ?').get(task.owner_id) : null
      const members = db.prepare(`SELECT u.id, u.name FROM task_members tm JOIN users u ON u.id = tm.user_id WHERE tm.task_id = ?`).all(task.id)
      const issues = db.prepare(`SELECT i.id, i.content, i.status, i.severity, i.priority, i.due_date,
        a.name assignee_name FROM task_issues i LEFT JOIN users a ON a.id = i.assignee_id
        WHERE i.task_id = ? ORDER BY i.id DESC LIMIT 30`).all(task.id)
        .map(i => ({ ...i, status_label: ISSUE_STATUS_LABEL[i.status] || i.status }))
      const activities = db.prepare('SELECT action, detail, created_at FROM activities WHERE task_id = ? ORDER BY id DESC LIMIT 10').all(task.id)
      const comments = db.prepare(`SELECT c.content, c.created_at, u.name author FROM task_comments c
        LEFT JOIN users u ON u.id = c.user_id WHERE c.task_id = ? ORDER BY c.id DESC LIMIT 10`).all(task.id)
      const flow = getStatusFlow(db, project.id)
      const result = {
        id: task.id, project_id: task.id && project.id, name: task.name, description: task.description,
        status: task.status, status_label: statusLabel(flow, task.status), review_state: task.review_state,
        progress: task.progress, estimate_hours: task.estimate_hours, start_date: task.start_date,
        end_date: task.end_date, priority: task.priority, owner, members,
        hours: { total: round1(taskHours(db, task.id)), breakdown: taskHoursBreakdown(db, task.id) },
        open_issues: issues.filter(i => ['open', 'in_progress'].includes(i.status)).length,
        issues, activities, comments
      }
      if (!ctx.scopes.includes('read:cost')) delete result.hours.breakdown
      return result
    }
  },
  {
    name: 'vela_get_my_tasks',
    config: {
      title: '我的任务',
      description: '列出当前令牌所属用户负责或参与的任务，按项目分组。',
      inputSchema: z.object({ limit: z.number().int().min(1).max(200).optional().describe('最多返回条数，默认 100') })
    },
    handler(args, ctx, db) {
      const rows = db.prepare(`
        SELECT DISTINCT t.id, t.project_id, t.name, t.status, t.progress, t.end_date,
          t.review_state, t.estimate_hours, p.name project_name
        FROM tasks t JOIN projects p ON p.id = t.project_id
        LEFT JOIN task_members tm ON tm.task_id = t.id
        WHERE (t.owner_id = ? OR tm.user_id = ?) AND p.deleted_at IS NULL
        ORDER BY t.end_date, t.id LIMIT ?
      `).all(ctx.userId, ctx.userId, args.limit || 100)
      const byProject = new Map()
      rows.forEach(t => {
        if (!byProject.has(t.project_id)) byProject.set(t.project_id, { project_id: t.project_id, project_name: t.project_name, tasks: [] })
        byProject.get(t.project_id).tasks.push({
          id: t.id, name: t.name, status: t.status, progress: t.progress,
          end_date: t.end_date, review_state: t.review_state, estimate_hours: t.estimate_hours,
          overdue: t.progress < 100 && t.end_date < today()
        })
      })
      return { total: rows.length, projects: [...byProject.values()] }
    }
  },
  {
    name: 'vela_get_workbench',
    config: {
      title: '工作台摘要',
      description: '获取当前用户的待办概览：逾期任务、今日未填报、待验收与待审批。',
      inputSchema: z.object({})
    },
    handler(_args, ctx, db) {
      const myTasks = db.prepare(`
        SELECT t.id, t.name, t.end_date, t.progress, t.project_id FROM tasks t
        LEFT JOIN task_members tm ON tm.task_id = t.id
        WHERE (t.owner_id = ? OR tm.user_id = ?) AND t.progress < 100
      `).all(ctx.userId, ctx.userId)
      const myOverdue = myTasks.filter(t => t.end_date < today()).slice(0, 20)
      const unreported = myTasks.filter(t => !db.prepare(
        'SELECT 1 FROM daily_logs WHERE task_id = ? AND user_id = ? AND date = ?'
      ).get(t.id, ctx.userId, today())).slice(0, 20)
      const pendingReview = db.prepare(`
        SELECT t.id, t.name, p.id project_id, p.name project_name FROM tasks t
        JOIN projects p ON p.id = t.project_id
        WHERE t.review_state = 'pending' AND (p.owner_id = ? OR ? = 'admin')
      `).all(ctx.userId, ctx.role).slice(0, 20)
      const pendingTimesheets = ctx.role === 'admin'
        ? db.prepare("SELECT COUNT(*) c FROM daily_logs WHERE COALESCE(approval,'approved') = 'pending'").get().c
        : db.prepare(`SELECT COUNT(*) c FROM daily_logs l JOIN tasks t ON t.id = l.task_id
            JOIN projects p ON p.id = t.project_id
            WHERE p.owner_id = ? AND COALESCE(l.approval,'approved') = 'pending'`).get(ctx.userId).c
      return { my_overdue: myOverdue, unreported_today: unreported, pending_review: pendingReview, pending_timesheets: pendingTimesheets }
    }
  },
  {
    name: 'vela_get_weekly_report',
    config: {
      title: '项目周报',
      description: '获取项目本周进展、工时、缺陷与风险摘要。',
      inputSchema: z.object({ project_id: z.number().int().positive().describe('项目 ID') })
    },
    handler(args, ctx, db) {
      const project = requireProject(db, ctx, args.project_id)
      const end = today()
      const start = addDays(end, -6)
      const progressEnd = projectStats(db, project).progress
      const progressStart = progressAtDate(db, project.id, start)
      const tasks = db.prepare('SELECT * FROM tasks WHERE project_id = ?').all(project.id)
      const ids = tasks.map(t => t.id)
      let hours = 0
      if (ids.length) {
        const ph = ids.map(() => '?').join(',')
        hours = db.prepare(`SELECT COALESCE(SUM(hours),0) h FROM daily_logs WHERE task_id IN (${ph})
          AND date BETWEEN ? AND ? AND COALESCE(approval,'approved') != 'rejected'`).get(...ids, start, end).h
      }
      const resolved = db.prepare(`SELECT COUNT(*) c FROM task_issues i JOIN tasks t ON t.id = i.task_id
        WHERE t.project_id = ? AND i.status IN ('resolved','closed') AND date(i.resolved_at) BETWEEN ? AND ?`)
        .get(project.id, start, end).c
      const openIssues = db.prepare(`SELECT COUNT(*) c FROM task_issues i JOIN tasks t ON t.id = i.task_id
        WHERE t.project_id = ? AND i.status IN ('open','in_progress')`).get(project.id).c
      return {
        project_id: project.id, week_start: start, week_end: end,
        progress_start: progressStart, progress_end: progressEnd,
        delta: round1(progressEnd - progressStart), hours: round1(hours),
        done_tasks: tasks.filter(t => t.progress >= 100).length,
        resolved_issues: resolved, open_issues: openIssues,
        insights: projectInsights(db, project, tasks)
      }
    }
  },
  {
    name: 'vela_get_daily_summary',
    config: {
      title: '每日汇总',
      description: '获取指定日期的工时填报明细（默认今天）。',
      inputSchema: z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('日期 YYYY-MM-DD，默认今天'),
        project_id: z.number().int().positive().optional().describe('限定项目 ID')
      })
    },
    handler(args, ctx, db) {
      const day = args.date || today()
      let rows
      if (args.project_id) {
        requireProject(db, ctx, args.project_id)
        rows = db.prepare(`SELECT l.id, l.hours, l.note, l.approval, t.id task_id, t.name task_name,
          u.name user_name FROM daily_logs l JOIN tasks t ON t.id = l.task_id
          LEFT JOIN users u ON u.id = l.user_id WHERE t.project_id = ? AND l.date = ? ORDER BY l.id DESC`)
          .all(args.project_id, day)
      } else {
        const visible = visibleProjectIds(db, actor(ctx))
        rows = db.prepare(`SELECT l.id, l.hours, l.note, l.approval, t.id task_id, t.name task_name,
          p.id project_id, p.name project_name, u.name user_name FROM daily_logs l
          JOIN tasks t ON t.id = l.task_id JOIN projects p ON p.id = t.project_id
          LEFT JOIN users u ON u.id = l.user_id WHERE l.date = ? ORDER BY l.id DESC`)
          .all(day).filter(r => visible === null || visible.includes(r.project_id))
      }
      return { date: day, total_hours: round1(rows.reduce((s, r) => s + Number(r.hours || 0), 0)), count: rows.length, rows: rows.slice(0, 200) }
    }
  },
  {
    name: 'vela_get_timesheets',
    config: {
      title: '工时审批列表',
      description: '仅管理员/项目负责人可用：查看项目工时填报及审批状态。',
      inputSchema: z.object({
        project_id: z.number().int().positive().describe('项目 ID'),
        limit: z.number().int().min(1).max(500).optional().describe('最多返回条数，默认 200')
      })
    },
    handler(args, ctx, db) {
      const project = requireProject(db, ctx, args.project_id)
      if (!canApproveProject(actor(ctx), project)) fail('仅管理员/项目负责人可查看工时审批')
      const rows = db.prepare(`SELECT l.id, l.date, l.hours, l.approval, l.note,
        t.id task_id, t.name task_name, u.id user_id, u.name user_name
        FROM daily_logs l JOIN tasks t ON t.id = l.task_id LEFT JOIN users u ON u.id = l.user_id
        WHERE t.project_id = ? ORDER BY l.date DESC, l.id DESC LIMIT ?`)
        .all(project.id, args.limit || 200)
      const result = {
        project_id: project.id, count: rows.length,
        total_hours: round1(rows.reduce((s, r) => s + Number(r.hours || 0), 0)),
        pending: rows.filter(r => r.approval === 'pending').length, rows
      }
      if (!ctx.scopes.includes('read:cost')) delete result.cost
      return result
    }
  },
  {
    name: 'vela_get_issues',
    config: {
      title: '缺陷列表',
      description: '查看项目或任务的缺陷清单（需提供 project_id 或 task_id）。',
      inputSchema: z.object({
        project_id: z.number().int().positive().optional().describe('项目 ID'),
        task_id: z.number().int().positive().optional().describe('任务 ID'),
        status: z.enum(['open', 'in_progress', 'resolved', 'closed', 'rejected']).optional().describe('按状态过滤'),
        limit: z.number().int().min(1).max(200).optional().describe('最多返回条数，默认 100')
      })
    },
    handler(args, ctx, db) {
      if (!args.project_id && !args.task_id) fail('请提供 project_id 或 task_id')
      const join = `FROM task_issues i JOIN tasks t ON t.id = i.task_id
        LEFT JOIN users u ON u.id = i.user_id LEFT JOIN users a ON a.id = i.assignee_id`
      let rows
      if (args.task_id) {
        requireTaskView(db, ctx, args.task_id)
        rows = db.prepare(`SELECT i.*, t.name task_name, u.name reporter, a.name assignee_name ${join}
          WHERE i.task_id = ? ORDER BY i.id DESC LIMIT ?`).all(args.task_id, args.limit || 100)
      } else {
        requireProject(db, ctx, args.project_id)
        rows = db.prepare(`SELECT i.*, t.name task_name, u.name reporter, a.name assignee_name ${join}
          WHERE t.project_id = ? ORDER BY i.id DESC LIMIT ?`).all(args.project_id, args.limit || 100)
      }
      if (args.status) rows = rows.filter(r => r.status === args.status)
      return rows.map(i => ({
        id: i.id, task_id: i.task_id, task_name: i.task_name, content: i.content,
        status: i.status, status_label: ISSUE_STATUS_LABEL[i.status] || i.status,
        severity: i.severity, priority: i.priority, assignee_name: i.assignee_name,
        reporter: i.reporter, due_date: i.due_date, created_at: i.created_at
      }))
    }
  },
  {
    name: 'vela_get_risks',
    config: {
      title: '项目风险',
      description: '查看项目风险清单。',
      inputSchema: z.object({ project_id: z.number().int().positive().describe('项目 ID') })
    },
    handler(args, ctx, db) {
      requireProject(db, ctx, args.project_id)
      return db.prepare(`SELECT r.*, u.name owner_name FROM risks r LEFT JOIN users u ON u.id = r.owner_id
        WHERE r.project_id = ? ORDER BY r.probability * r.impact DESC, r.id DESC`).all(args.project_id)
        .map(r => ({ ...r, score: r.probability * r.impact }))
    }
  },
  {
    name: 'vela_get_sprints',
    config: {
      title: '迭代列表',
      description: '查看项目迭代及迭代内任务概览。',
      inputSchema: z.object({ project_id: z.number().int().positive().describe('项目 ID') })
    },
    handler(args, ctx, db) {
      requireProject(db, ctx, args.project_id)
      return db.prepare(`SELECT s.*, (SELECT COUNT(*) FROM tasks t WHERE t.sprint_id = s.id) task_count,
        (SELECT ROUND(AVG(t.progress)) FROM tasks t WHERE t.sprint_id = s.id) progress
        FROM sprints s WHERE s.project_id = ? ORDER BY s.id DESC`).all(args.project_id)
    }
  },
  {
    name: 'vela_get_contribution',
    config: {
      title: '成员贡献度',
      description: '查看项目成员的工时与任务贡献概览。',
      inputSchema: z.object({
        project_id: z.number().int().positive().describe('项目 ID'),
        days: z.number().int().min(1).max(180).optional().describe('统计近 N 天，默认 30')
      })
    },
    handler(args, ctx, db) {
      const project = requireProject(db, ctx, args.project_id)
      const since = addDays(today(), -(args.days || 30))
      const rows = db.prepare(`SELECT u.id, u.name, COUNT(l.id) log_count,
        COALESCE(SUM(l.hours),0) hours, COUNT(DISTINCT l.task_id) task_count
        FROM users u LEFT JOIN daily_logs l ON l.user_id = u.id AND l.date >= ?
          AND l.task_id IN (SELECT id FROM tasks WHERE project_id = ?)
          AND COALESCE(l.approval,'approved') != 'rejected'
        WHERE u.id IN (SELECT user_id FROM project_members WHERE project_id = ?)
          OR u.id IN (SELECT DISTINCT owner_id FROM tasks WHERE project_id = ?)
        GROUP BY u.id ORDER BY hours DESC`).all(since, project.id, project.id, project.id)
      return { project_id: project.id, since, days: args.days || 30, members: rows.map(r => ({ ...r, hours: round1(r.hours) })) }
    }
  },
  {
    name: 'vela_search',
    config: {
      title: '全局搜索',
      description: '按关键字搜索可见的项目、任务与文档。',
      inputSchema: z.object({
        q: z.string().min(1).max(100).describe('搜索关键字'),
        limit: z.number().int().min(1).max(50).optional().describe('每类最多返回条数，默认 10')
      })
    },
    handler(args, ctx, db) {
      const q = `%${args.q.trim()}%`
      const n = args.limit || 10
      const visible = visibleProjectIds(db, actor(ctx))
      const inScope = p => visible === null || visible.includes(p)
      const projects = db.prepare(`SELECT id, name, code, status FROM projects
        WHERE deleted_at IS NULL AND (name LIKE ? OR code LIKE ?) ORDER BY id DESC LIMIT ?`)
        .all(q, q, n * 2).filter(p => inScope(p.id)).slice(0, n)
      const tasks = db.prepare(`SELECT t.id, t.project_id, t.name, t.status, t.progress FROM tasks t
        WHERE t.name LIKE ? OR t.description LIKE ? ORDER BY t.id DESC LIMIT ?`)
        .all(q, q, n * 2).filter(t => inScope(t.project_id)).slice(0, n)
      const documents = db.prepare(`SELECT d.id, d.project_id, d.title FROM documents d
        WHERE d.deleted_at IS NULL AND (d.title LIKE ? OR d.description LIKE ?) ORDER BY d.id DESC LIMIT ?`)
        .all(q, q, n * 2).filter(d => inScope(d.project_id)).slice(0, n)
      return { q: args.q, projects, tasks, documents, total: projects.length + tasks.length + documents.length }
    }
  }
]

/* ============================ 安全写工具 ============================ */

const writeTools = [
  {
    name: 'vela_report_hours',
    config: {
      title: '填报工时',
      description: '为有权限的叶子任务登记今日投入工时（0–24 小时），进度由系统按工时自动计算。',
      inputSchema: z.object({
        task_id: z.number().int().positive().describe('任务 ID'),
        hours: z.number().min(0).max(24).describe('今日投入工时'),
        note: z.string().max(500).optional().describe('工作说明')
      }),
      annotations: { readOnlyHint: false, destructiveHint: false }
    },
    handler(args, ctx, db) {
      const { task, project } = requireTaskWrite(db, ctx, args.task_id)
      if (db.prepare('SELECT COUNT(*) c FROM tasks WHERE parent_id = ?').get(task.id).c) fail('父任务不能填报工时，请填写具体子任务')
      const hours = round1(args.hours)
      const note = String(args.note || '').trim().slice(0, 500)
      const isManager = ['admin', 'manager'].includes(ctx.role) || project.owner_id === ctx.userId
      const approval = isManager ? 'approved' : 'pending'
      const date = today()
      db.prepare(`INSERT INTO daily_logs (task_id, user_id, date, progress, hours, approval, approved_by, approved_at, note)
        VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT(task_id, user_id, date) DO UPDATE SET hours = excluded.hours, note = excluded.note,
          approval = excluded.approval, approved_by = excluded.approved_by, approved_at = excluded.approved_at`)
        .run(task.id, ctx.userId, date, task.progress, hours, approval,
          isManager ? ctx.userId : null, isManager ? nowSql() : null, note)
      const total = taskHours(db, task.id)
      const estimate = Number(task.estimate_hours) || 0
      const full = estimate > 0 && total >= estimate
      let reviewState = task.review_state
      let reviewMsg = ''
      if (full && reviewState !== 'approved') {
        if (isManager) {
          reviewState = 'approved'
          db.prepare('UPDATE tasks SET confirmed_by = ?, confirmed_at = datetime(\'now\',\'localtime\') WHERE id = ?').run(ctx.userId, task.id)
          reviewMsg = '，已直接验收通过'
        } else {
          const wasPending = reviewState === 'pending'
          reviewState = 'pending'
          reviewMsg = '，已提交验收，等待项目经理确认'
          if (!wasPending && project.owner_id && project.owner_id !== ctx.userId) {
            const text = `${ctx.name} 已填满「${task.name}」的预估工时（${round1(total)}/${estimate}h），请验收确认`
            db.prepare(`INSERT INTO notifications (project_id, task_id, from_user, to_user, type, message)
              VALUES (?,?,?,?,'mention',?)`).run(project.id, task.id, ctx.userId, project.owner_id, text)
            pushImEvent(db, 'review', { text, project_id: project.id, task_id: task.id })
          }
        }
      } else if (!full && reviewState === 'pending') {
        reviewState = 'none'
        db.prepare('UPDATE tasks SET confirmed_by = NULL, confirmed_at = NULL WHERE id = ?').run(task.id)
      }
      db.prepare('UPDATE tasks SET review_state = ? WHERE id = ?').run(reviewState, task.id)
      // 复用系统统一进度汇总（与 Web 端 /tasks/:id/progress 同口径）
      const row = db.prepare(`SELECT COALESCE(SUM(hours),0) h FROM daily_logs WHERE task_id = ?
        AND COALESCE(approval,'approved') != 'rejected'`).get(task.id)
      const syncedProgress = estimate > 0 ? Math.min(100, Math.round(row.h / estimate * 100)) : task.progress
      db.prepare('UPDATE tasks SET progress = ?, updated_at = datetime(\'now\',\'localtime\') WHERE id = ?').run(syncedProgress, task.id)
      db.prepare('UPDATE daily_logs SET progress = ? WHERE task_id = ? AND date = ?').run(syncedProgress, task.id, date)
      logActivity(db, {
        project_id: project.id, task_id: task.id, user_id: ctx.userId, action: 'progress.report',
        detail: `MCP 填报「${task.name}」工时 ${hours}h（累计 ${round1(total)}/${estimate}h，进度 ${syncedProgress}%）${note ? '：' + note.slice(0, 80) : ''}`
      })
      logAudit(db, { user: actor(ctx), ip: ctx.ip || '', headers: {} }, 'mcp.tool.call', {
        target_type: 'task', target_id: task.id, detail: 'vela_report_hours', after: { hours, date, approval }
      })
      return { task_id: task.id, date, hours, approval, progress: syncedProgress, review_state: reviewState, message: `已填报 ${hours}h${reviewMsg}` }
    }
  },
  {
    name: 'vela_update_task_status',
    config: {
      title: '更新任务状态',
      description: '按项目自定义状态流更新任务执行状态；不能直接置为已完成（需走验收）。',
      inputSchema: z.object({
        task_id: z.number().int().positive().describe('任务 ID'),
        status: z.enum(FLOW_KEYS).describe('目标执行状态：todo / in_progress / blocked / paused')
      }),
      annotations: { readOnlyHint: false, destructiveHint: false }
    },
    handler(args, ctx, db) {
      const { task, project } = requireTaskWrite(db, ctx, args.task_id)
      if (db.prepare('SELECT COUNT(*) c FROM tasks WHERE parent_id = ?').get(task.id).c) fail('父任务状态由子任务汇总')
      if (['pending', 'approved'].includes(task.review_state)) fail('任务已提交验收或已验收，不能修改执行状态')
      const flow = getStatusFlow(db, project.id)
      if (!canTransition(flow, task.status, args.status)) fail(`当前状态不能流转为「${statusLabel(flow, args.status)}」`)
      if (args.status === 'todo' && task.progress > 0) fail('任务已有工时记录，不能退回未开始')
      if (args.status === task.status) return { task_id: task.id, status: args.status, message: '状态未变化' }
      db.prepare("UPDATE tasks SET status = ?, updated_at = datetime('now','localtime') WHERE id = ?").run(args.status, task.id)
      logActivity(db, {
        project_id: project.id, task_id: task.id, user_id: ctx.userId, action: 'task.status',
        detail: `MCP 将「${task.name}」状态更新为 ${statusLabel(flow, args.status)}`
      })
      if (args.status === 'blocked' && project.owner_id && project.owner_id !== ctx.userId) {
        db.prepare(`INSERT INTO notifications (project_id, task_id, from_user, to_user, type, message)
          VALUES (?,?,?,?,'mention',?)`).run(project.id, task.id, ctx.userId, project.owner_id,
          `${ctx.name} 将任务「${task.name}」标记为受阻，请关注并协调`)
      }
      logAudit(db, { user: actor(ctx), ip: ctx.ip || '', headers: {} }, 'mcp.tool.call', {
        target_type: 'task', target_id: task.id, detail: 'vela_update_task_status',
        before: { status: task.status }, after: { status: args.status }
      })
      return { task_id: task.id, status: args.status, status_label: statusLabel(flow, args.status) }
    }
  },
  {
    name: 'vela_report_issue',
    config: {
      title: '登记缺陷',
      description: '为任务登记缺陷/问题，可指定严重程度、优先级与处理人。',
      inputSchema: z.object({
        task_id: z.number().int().positive().describe('任务 ID'),
        content: z.string().min(1).max(1000).describe('缺陷描述'),
        severity: z.enum(['critical', 'major', 'normal', 'minor']).optional().describe('严重程度，默认 normal'),
        priority: z.enum(['high', 'medium', 'low']).optional().describe('优先级，默认 medium'),
        assignee_id: z.number().int().positive().optional().describe('处理人用户 ID'),
        due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('截止日期 YYYY-MM-DD')
      }),
      annotations: { readOnlyHint: false, destructiveHint: false }
    },
    handler(args, ctx, db) {
      const found = taskOf(db, args.task_id)
      const user = actor(ctx)
      if (!isProjectParticipant(db, user, found.project) && !canReportTask(db, user, found.task, found.project)) fail('只有项目成员可以登记缺陷')
      if (isProjectReadOnly(found.project)) fail('项目处于只读状态，不能修改')
      const content = String(args.content).trim().slice(0, 1000)
      const severity = args.severity || 'normal'
      const priority = args.priority || 'medium'
      if (args.assignee_id && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(args.assignee_id)) fail('处理人不存在')
      const info = db.prepare(`INSERT INTO task_issues (task_id, user_id, content, severity, priority, assignee_id, due_date)
        VALUES (?,?,?,?,?,?,?)`).run(found.task.id, ctx.userId, content, severity, priority, args.assignee_id || null, args.due_date || null)
      const recipients = new Set([args.assignee_id, found.task.owner_id, found.project.owner_id].filter(Boolean))
      recipients.delete(ctx.userId)
      const msg = `任务「${found.task.name}」新增缺陷：${content.slice(0, 60)}`
      const stmt = db.prepare(`INSERT INTO notifications (project_id, task_id, from_user, to_user, type, message)
        VALUES (?,?,?,?,'issue',?)`)
      recipients.forEach(uid => stmt.run(found.project.id, found.task.id, ctx.userId, uid, msg))
      pushImEvent(db, 'issue', { text: msg, project_id: found.project.id, task_id: found.task.id })
      logActivity(db, { project_id: found.project.id, task_id: found.task.id, user_id: ctx.userId, action: 'issue.add', detail: `MCP 登记缺陷「${content.slice(0, 60)}」` })
      logAudit(db, { user, ip: ctx.ip || '', headers: {} }, 'mcp.tool.call', {
        target_type: 'task', target_id: found.task.id, detail: 'vela_report_issue', after: { severity, priority }
      })
      return { id: Number(info.lastInsertRowid), task_id: found.task.id, status: 'open' }
    }
  },
  {
    name: 'vela_update_issue_status',
    config: {
      title: '更新缺陷状态',
      description: '按缺陷状态流更新状态：open → in_progress → resolved → closed，支持拒绝与重开。',
      inputSchema: z.object({
        issue_id: z.number().int().positive().describe('缺陷 ID'),
        status: z.enum(['open', 'in_progress', 'resolved', 'closed', 'rejected']).describe('目标状态')
      }),
      annotations: { readOnlyHint: false, destructiveHint: false }
    },
    handler(args, ctx, db) {
      const issue = db.prepare('SELECT * FROM task_issues WHERE id = ?').get(args.issue_id)
      if (!issue) fail('缺陷不存在')
      const found = taskOf(db, issue.task_id)
      const user = actor(ctx)
      if (!isProjectParticipant(db, user, found.project) && !canReportTask(db, user, found.task, found.project) && issue.assignee_id !== ctx.userId) {
        fail('只有项目成员或处理人可以更新缺陷')
      }
      if (isProjectReadOnly(found.project)) fail('项目处于只读状态，不能修改')
      if (!ISSUE_TRANSITIONS[issue.status].includes(args.status)) {
        fail(`当前状态不能流转为「${ISSUE_STATUS_LABEL[args.status]}」`)
      }
      const isDone = ['resolved', 'closed'].includes(args.status)
      db.prepare(`UPDATE task_issues SET status = ?, resolved_at = ?, resolved_by = ?,
        updated_at = datetime('now','localtime') WHERE id = ?`).run(
        args.status,
        isDone ? (issue.resolved_at || nowSql()) : null,
        isDone ? (issue.resolved_by || ctx.userId) : null,
        issue.id
      )
      logActivity(db, {
        project_id: found.project.id, task_id: issue.task_id, user_id: ctx.userId,
        action: args.status === 'resolved' ? 'issue.resolve' : args.status === 'closed' ? 'issue.close' : 'issue.update',
        detail: `MCP 将缺陷「${issue.content.slice(0, 50)}」更新为 ${ISSUE_STATUS_LABEL[args.status]}`
      })
      logAudit(db, { user, ip: ctx.ip || '', headers: {} }, 'mcp.tool.call', {
        target_type: 'task', target_id: issue.task_id, detail: 'vela_update_issue_status',
        before: { status: issue.status }, after: { status: args.status }
      })
      return { id: issue.id, status: args.status, status_label: ISSUE_STATUS_LABEL[args.status] }
    }
  },
  {
    name: 'vela_add_comment',
    config: {
      title: '发表评论',
      description: '在任务下发表评论，支持 @姓名 提及通知。',
      inputSchema: z.object({
        task_id: z.number().int().positive().describe('任务 ID'),
        content: z.string().min(1).max(1000).describe('评论内容')
      }),
      annotations: { readOnlyHint: false, destructiveHint: false }
    },
    handler(args, ctx, db) {
      const found = taskOf(db, args.task_id)
      const user = actor(ctx)
      if (!isProjectParticipant(db, user, found.project) && !canReportTask(db, user, found.task, found.project)) fail('只有项目成员可以评论')
      if (isProjectReadOnly(found.project)) fail('项目处于只读状态，不能修改')
      const content = String(args.content).trim().slice(0, 1000)
      if (!content) fail('评论内容不能为空')
      const info = db.prepare('INSERT INTO task_comments (task_id, user_id, content) VALUES (?,?,?)')
        .run(found.task.id, ctx.userId, content)
      logActivity(db, { project_id: found.project.id, task_id: found.task.id, user_id: ctx.userId, action: 'comment.add', detail: `MCP 评论「${found.task.name}」：${content.slice(0, 80)}` })
      const recipients = new Set([found.task.owner_id, found.project.owner_id].filter(Boolean))
      const mentioned = db.prepare('SELECT id, name FROM users').all()
        .filter(u => u.id !== ctx.userId && content.includes(`@${u.name}`))
      mentioned.forEach(u => recipients.add(u.id))
      recipients.delete(ctx.userId)
      const stmt = db.prepare(`INSERT INTO notifications (project_id, task_id, from_user, to_user, type, message)
        VALUES (?,?,?,?,?,?)`)
      recipients.forEach(uid => stmt.run(found.project.id, found.task.id, ctx.userId, uid,
        mentioned.some(u => u.id === uid) ? 'mention' : 'comment',
        `${ctx.name} 在「${found.task.name}」中评论：${content.slice(0, 60)}`))
      pushImEvent(db, 'comment', { text: `${ctx.name} 在「${found.task.name}」中评论：${content.slice(0, 60)}`, project_id: found.project.id, task_id: found.task.id })
      logAudit(db, { user, ip: ctx.ip || '', headers: {} }, 'mcp.tool.call', {
        target_type: 'task', target_id: found.task.id, detail: 'vela_add_comment', after: { length: content.length }
      })
      return { id: Number(info.lastInsertRowid), mentioned: mentioned.map(u => u.id) }
    }
  }
]

export const MCP_TOOLS = [
  ...readTools.map(t => ({ ...t, scope: 'read' })),
  ...writeTools.map(t => ({ ...t, scope: TOOL_SCOPES[t.name] }))
]

export function toolScope(name) {
  return MCP_TOOLS.find(t => t.name === name)?.scope || null
}
