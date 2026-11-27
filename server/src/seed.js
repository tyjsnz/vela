import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import db, { ensurePlatformAdmin } from './db.js'
import { hashPassword, addDays, today, fmtDate, durationDays, HOURS_PER_DAY } from './utils.js'
import { syncTaskProgress } from './progress.js'

const T = today()
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const UPLOAD_DIR = path.resolve(__dirname, '../uploads')
fs.mkdirSync(UPLOAD_DIR, { recursive: true })

// 清空旧数据（含其他测试企业；默认企业始终保留）
db.raw.exec('DELETE FROM notifications; DELETE FROM audit_logs; DELETE FROM job_runs; DELETE FROM project_templates; DELETE FROM project_members; DELETE FROM daily_logs; DELETE FROM task_issues; DELETE FROM task_members; DELETE FROM task_comments; DELETE FROM activities; DELETE FROM risks; DELETE FROM sprints; DELETE FROM document_versions; DELETE FROM documents; DELETE FROM document_folders; DELETE FROM task_description_versions; DELETE FROM tasks; DELETE FROM projects; DELETE FROM users; DELETE FROM app_settings; DELETE FROM platform_admins; DELETE FROM tenants WHERE id <> 1')
ensurePlatformAdmin()
db.exec("DELETE FROM sqlite_sequence WHERE name IN ('users','projects','tasks','task_issues','daily_logs','notifications','task_comments','activities','risks','sprints','documents','document_versions','document_folders','task_description_versions','audit_logs','project_templates','job_runs','tenants')")

// 恢复默认企业的系统设置
const putSetting = db.prepare('INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)')
for (const [key, value] of [
  ['ai_enabled', '0'], ['ai_model', 'deepseek-chat'], ['ai_base_url', 'https://api.deepseek.com'],
  ['ai_daily_limit', '10'], ['ai_anonymize', '1'], ['ai_include_cost', '0'],
  ['job_daily_reminder', '1'], ['job_weekly_report', '1'],
  ['trash_retention_days', '30'], ['trash_auto_purge', '1']
]) putSetting.run(key, value)

const isProd = process.env.NODE_ENV === 'production'

function addUser(username, password, name, role, title, color, hourly_rate = 0, daily_capacity = 8) {
  const { salt, hash } = hashPassword(password)
  // 演示密码标记用于界面提示；生产环境强制 admin 首次登录改密
  const mustChange = isProd && role === 'admin' ? 1 : 0
  return db.prepare(`
    INSERT INTO users (username, password_hash, salt, name, role, title, color, hourly_rate, daily_capacity, must_change_password, is_demo_password)
    VALUES (?,?,?,?,?,?,?,?,?,?,1)
  `).run(username, hash, salt, name, role, title, color, hourly_rate, daily_capacity, mustChange).lastInsertRowid
}

const admin = addUser('admin', 'admin123', '系统管理员', 'admin', 'PMO', '#409EFF', 320, 8)
const pm = addUser('manager', '123456', '王强', 'manager', '高级项目经理', '#67C23A', 260, 8)
const zs = addUser('zhangsan', '123456', '张三', 'member', '前端工程师', '#E6A23C', 220, 8)
const ls = addUser('lisi', '123456', '李四', 'member', '后端工程师', '#F56C6C', 220, 8)
const ww = addUser('wangwu', '123456', '王五', 'member', '测试工程师', '#909399', 160, 8)
const zl = addUser('zhaoliu', '123456', '赵六', 'member', 'UI/UX 设计师', '#9B59B6', 180, 8)

function addProject({ name, code, description, start, end, owner, status, visibility = 'public' }) {
  const id = db.prepare('INSERT INTO projects (name, code, description, start_date, end_date, owner_id, status, visibility) VALUES (?,?,?,?,?,?,?,?)')
    .run(name, code, description, start, end, owner, status, visibility).lastInsertRowid
  db.prepare("INSERT OR IGNORE INTO project_members (project_id, user_id, role) VALUES (?,?, 'owner')").run(id, owner)
  return id
}

function addTask(p) {
  return db.prepare(`
    INSERT INTO tasks (project_id, parent_id, name, description, owner_id, start_date, end_date, progress, status, priority, sort_order, depends_on, sprint_id, review_state)
    VALUES (@project_id, @parent_id, @name, @description, @owner_id, @start_date, @end_date, @progress, @status, @priority, @sort_order, @depends_on, @sprint_id, @review_state)
  `).run({
    parent_id: null, description: '', progress: 0, status: 'todo', priority: 'medium',
    depends_on: null, sprint_id: null, review_state: 'none', ...p
  }).lastInsertRowid
}

let sort = 0
const T_ = () => ++sort

// ============ 项目 1：电商平台 V2.0 重构 ============
const p1 = addProject({
  name: '电商平台 V2.0 重构', code: 'PM-2026-01',
  description: '对现有电商平台进行整体重构，提升性能与用户体验，支持多端接入。',
  start: addDays(T, -32), end: addDays(T, 48), owner: pm, status: 'active'
})

const p1Design = addTask({ project_id: p1, name: '需求与设计', owner_id: zl, start_date: addDays(T, -32), end_date: addDays(T, -18), sort_order: T_(), priority: 'high' })
const p1Req = addTask({ project_id: p1, parent_id: p1Design, name: '需求调研与 PRD 编写', owner_id: zl, start_date: addDays(T, -32), end_date: addDays(T, -26), progress: 100, status: 'done', sort_order: T_() })
const p1Ui = addTask({ project_id: p1, parent_id: p1Design, name: 'UI/UX 设计与设计规范', owner_id: zl, start_date: addDays(T, -25), end_date: addDays(T, -18), progress: 100, status: 'done', sort_order: T_(), priority: 'medium', depends_on: p1Req, review_state: 'approved' })

const p1Be = addTask({ project_id: p1, name: '后端服务开发', owner_id: ls, start_date: addDays(T, -24), end_date: addDays(T, 12), sort_order: T_(), priority: 'high' })
const p1User = addTask({ project_id: p1, parent_id: p1Be, name: '用户中心服务（登录/注册/权限）', owner_id: ls, start_date: addDays(T, -24), end_date: addDays(T, -6), progress: 90, status: 'in_progress', sort_order: T_() })
const p1Order = addTask({ project_id: p1, parent_id: p1Be, name: '订单与支付服务', owner_id: ls, start_date: addDays(T, -16), end_date: addDays(T, 6), progress: 55, status: 'in_progress', sort_order: T_(), priority: 'high' })
const p1Goods = addTask({ project_id: p1, parent_id: p1Be, name: '商品与库存服务', owner_id: ls, start_date: addDays(T, -5), end_date: addDays(T, 12), progress: 30, status: 'in_progress', sort_order: T_(), depends_on: p1User })

const p1Fe = addTask({ project_id: p1, name: '前端开发', owner_id: zs, start_date: addDays(T, -18), end_date: addDays(T, 20), sort_order: T_(), priority: 'high' })
const p1Home = addTask({ project_id: p1, parent_id: p1Fe, name: '首页与商品列表页', owner_id: zs, start_date: addDays(T, -18), end_date: addDays(T, -4), progress: 100, status: 'in_progress', sort_order: T_(), review_state: 'pending' })
const p1Cart = addTask({ project_id: p1, parent_id: p1Fe, name: '购物车与下单流程', owner_id: zs, start_date: addDays(T, -3), end_date: addDays(T, 8), progress: 33, status: 'in_progress', sort_order: T_(), priority: 'high', depends_on: p1Home })
const p1Mine = addTask({ project_id: p1, parent_id: p1Fe, name: '个人中心与订单列表', owner_id: zs, start_date: addDays(T, 2), end_date: addDays(T, 20), progress: 0, status: 'todo', sort_order: T_() })

const p1Qa = addTask({ project_id: p1, name: '测试与发布', owner_id: ww, start_date: addDays(T, 7), end_date: addDays(T, 46), sort_order: T_() })
const p1Func = addTask({ project_id: p1, parent_id: p1Qa, name: '功能测试与回归', owner_id: ww, start_date: addDays(T, 7), end_date: addDays(T, 30), progress: 0, status: 'todo', sort_order: T_(), depends_on: p1Order })
const p1Perf = addTask({ project_id: p1, parent_id: p1Qa, name: '性能与安全测试', owner_id: ww, start_date: addDays(T, 24), end_date: addDays(T, 37), sort_order: T_() })
const p1Release = addTask({ project_id: p1, parent_id: p1Qa, name: '灰度发布与验收', owner_id: ww, start_date: addDays(T, 38), end_date: addDays(T, 46), sort_order: T_(), depends_on: p1Perf })

const addMembers = (taskId, ids) => ids.forEach(uid =>
  db.prepare('INSERT OR IGNORE INTO task_members (task_id, user_id) VALUES (?,?)').run(taskId, uid))
addMembers(p1Order, [ls, admin])
addMembers(p1Cart, [zs, ls])
addMembers(p1Home, [zs, zl])
addMembers(p1Func, [ww, zs, ls])
addMembers(p1Release, [ww, pm])

// ============ 项目 2：移动端 App 开发 ============
const p2 = addProject({
  name: '移动端 App 开发', code: 'PM-2026-02',
  description: '基于 uni-app 的 iOS/Android 双端 App，包含核心业务与消息推送。',
  start: addDays(T, -12), end: addDays(T, 70), owner: pm, status: 'active'
})
const p2Plan = addTask({ project_id: p2, name: '产品规划与技术选型', owner_id: pm, start_date: addDays(T, -12), end_date: addDays(T, -4), progress: 100, status: 'done', sort_order: T_() })
const p2Arch = addTask({ project_id: p2, parent_id: p2Plan, name: '技术方案与架构设计', owner_id: ls, start_date: addDays(T, -12), end_date: addDays(T, -6), progress: 100, status: 'done', sort_order: T_() })
const p2Proto = addTask({ project_id: p2, parent_id: p2Plan, name: '原型与交互评审', owner_id: zl, start_date: addDays(T, -10), end_date: addDays(T, -4), progress: 100, status: 'done', sort_order: T_() })
const p2Dev = addTask({ project_id: p2, name: 'App 功能开发', owner_id: zs, start_date: addDays(T, -2), end_date: addDays(T, 46), sort_order: T_(), priority: 'high' })
const p2Frame = addTask({ project_id: p2, parent_id: p2Dev, name: '框架搭建与路由', owner_id: zs, start_date: addDays(T, -2), end_date: addDays(T, 8), progress: 27, status: 'in_progress', sort_order: T_() })
const p2Msg = addTask({ project_id: p2, parent_id: p2Dev, name: '消息推送模块', owner_id: ls, start_date: addDays(T, 9), end_date: addDays(T, 26), progress: 0, status: 'todo', sort_order: T_(), depends_on: p2Frame })
const p2Pay = addTask({ project_id: p2, parent_id: p2Dev, name: 'App 内支付', owner_id: ls, start_date: addDays(T, 20), end_date: addDays(T, 42), sort_order: T_() })
const p2Test = addTask({ project_id: p2, name: '双端测试与上架', owner_id: ww, start_date: addDays(T, 43), end_date: addDays(T, 68), sort_order: T_(), depends_on: p2Pay })
addMembers(p2Frame, [zs, zl])
addMembers(p2Pay, [ls, zs])

// ============ 迭代（敏捷支持，仅项目 2 启用） ============
function addSprint(project_id, name, goal, start, end, status) {
  return db.prepare('INSERT INTO sprints (project_id, name, goal, start_date, end_date, status) VALUES (?,?,?,?,?,?)')
    .run(project_id, name, goal, start, end, status).lastInsertRowid
}
const p2Sp1 = addSprint(p2, 'Sprint 1 · 基础框架', '完成双端框架搭建与路由体系，跑通登录主流程', addDays(T, -2), addDays(T, 8), 'active')
const p2Sp2 = addSprint(p2, 'Sprint 2 · 核心功能', '交付消息推送与 App 内支付两个核心模块', addDays(T, 9), addDays(T, 26), 'planning')
db.prepare('UPDATE tasks SET sprint_id = ? WHERE id IN (?,?,?)').run(p2Sp1, p2Frame, p2Plan, p2Arch)
db.prepare('UPDATE tasks SET sprint_id = ? WHERE id IN (?,?)').run(p2Sp2, p2Msg, p2Pay)

// ============ 项目 3：CRM 系统升级（规划中） ============
const p3 = addProject({
  name: 'CRM 系统升级', code: 'PM-2026-03',
  description: '客户关系管理系统与数据中台对接，新增线索自动化与销售漏斗分析。',
  start: addDays(T, 5), end: addDays(T, 75), owner: admin, status: 'planning'
})
const p3Srs = addTask({ project_id: p3, name: '业务调研与需求确认', owner_id: admin, start_date: addDays(T, 5), end_date: addDays(T, 20), progress: 0, status: 'todo', sort_order: T_(), priority: 'high' })
const p3Data = addTask({ project_id: p3, parent_id: p3Srs, name: '现有数据资产梳理', owner_id: ls, start_date: addDays(T, 5), end_date: addDays(T, 14), sort_order: T_() })
const p3Flow = addTask({ project_id: p3, parent_id: p3Srs, name: '销售流程与权限调研', owner_id: pm, start_date: addDays(T, 15), end_date: addDays(T, 20), sort_order: T_(), depends_on: p3Data })
const p3Dev = addTask({ project_id: p3, name: '系统开发', owner_id: zs, start_date: addDays(T, 21), end_date: addDays(T, 60), sort_order: T_() })
const p3Lead = addTask({ project_id: p3, parent_id: p3Dev, name: '线索自动化引擎', owner_id: zs, start_date: addDays(T, 21), end_date: addDays(T, 44), sort_order: T_() })
const p3Funnel = addTask({ project_id: p3, parent_id: p3Dev, name: '销售漏斗可视化', owner_id: zs, start_date: addDays(T, 40), end_date: addDays(T, 60), sort_order: T_() })
addMembers(p3Lead, [zs, ls])

// ============ 项目 4：企业官网改版（已完成，演示结项 / 归档） ============
const p4 = addProject({
  name: '企业官网改版（2025）', code: 'PM-2025-11',
  description: '品牌官网视觉升级与内容重构，已完成验收并结项。',
  start: addDays(T, -120), end: addDays(T, -30), owner: pm, status: 'completed'
})
const p4Design = addTask({ project_id: p4, name: '视觉设计与品牌规范', owner_id: zl, start_date: addDays(T, -120), end_date: addDays(T, -100), progress: 100, status: 'done', sort_order: T_(), priority: 'high' })
const p4Dev = addTask({ project_id: p4, name: '前端开发与联调', owner_id: zs, start_date: addDays(T, -100), end_date: addDays(T, -50), progress: 100, status: 'done', sort_order: T_() })
const p4Launch = addTask({ project_id: p4, name: '上线与验收', owner_id: pm, start_date: addDays(T, -49), end_date: addDays(T, -30), progress: 100, status: 'done', sort_order: T_(), depends_on: p4Dev })
addMembers(p4Dev, [zs, ls])
addMembers(p4Launch, [pm, ww])
db.prepare(`
  UPDATE projects SET actual_start_date = ?, actual_end_date = ?, completed_at = ?, completed_by = ?,
    completion_summary = ?, completion_score = ?, lessons_learned = ?
  WHERE id = ?
`).run(
  addDays(T, -120), addDays(T, -30), addDays(T, -30) + ' 18:00:00', pm,
  '官网按期上线，首屏性能提升 42%，移动端转化率提升 11%。整体交付质量达到预期。',
  4,
  '设计规范前置能显著减少返工；下次应更早引入 SEO 与埋点方案，避免上线前集中补埋点。',
  p4
)

// ============ 预估工时（工期 × 8h × 参与人数） ============
const headcount = db.prepare(`
  SELECT COUNT(DISTINCT uid) c FROM (
    SELECT owner_id uid FROM tasks WHERE id = ? AND owner_id IS NOT NULL
    UNION
    SELECT user_id FROM task_members WHERE task_id = ?
  )
`)
for (const t of db.prepare('SELECT * FROM tasks').all()) {
  const people = Math.max(1, headcount.get(t.id, t.id).c)
  const est = durationDays(t.start_date, t.end_date) * HOURS_PER_DAY * people
  db.prepare('UPDATE tasks SET estimate_hours = ? WHERE id = ?').run(est, t.id)
}

// ============ 每日工时填报（回溯生成，进度由工时反算） ============
const leaves = db.prepare(`
  SELECT t.* FROM tasks t WHERE NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parent_id = t.id)
`).all()

const notes = [
  '按计划推进，无阻塞', '完成核心逻辑开发', '联调中发现接口字段不一致，已与后端确认',
  '设计稿二次修改后重新走查', '部分用例失败，已提缺陷单', '本周进度正常', '等待第三方接口开通',
  '已解决历史遗留问题', '文档同步更新', ''
]

const logStmt = db.prepare(`
  INSERT INTO daily_logs (task_id, user_id, date, progress, hours, approval, approved_by, approved_at, note)
  VALUES (?,?,?,?,?,?,?,?,?)
  ON CONFLICT(task_id, user_id, date) DO UPDATE SET
    progress = excluded.progress, hours = excluded.hours, approval = excluded.approval,
    approved_by = excluded.approved_by, approved_at = excluded.approved_at, note = excluded.note
`)

const managerIds = new Set([admin, pm])
const approvedAt = fmtDate(new Date(Date.now() - 86400000)) + ' 18:00:00'

for (const t of leaves) {
  const d0 = new Date(t.start_date + 'T00:00:00')
  const dEnd = new Date(t.end_date + 'T00:00:00')
  const dNow = new Date(T + 'T00:00:00')
  if (dNow < d0) continue
  const lastDay = dEnd < dNow ? dEnd : dNow
  const span = Math.round((lastDay - d0) / 86400000) + 1
  const est = t.estimate_hours || HOURS_PER_DAY
  const uid = t.owner_id || pm
  let cursor = new Date(d0)
  let idx = 0
  let prevTarget = 0
  while (cursor <= lastDay) {
    const ds = fmtDate(cursor)
    const elapsed = Math.round((cursor - d0) / 86400000) + 1
    const isLast = ds === T
    const ramp = Math.round((t.progress * elapsed) / span)
    const progress = isLast ? t.progress : Math.min(100, Math.max(0, ramp))
    const target = (progress / 100) * est
    const hours = Math.max(0, Math.round((target - prevTarget) * 10) / 10)
    const note = progress > 0 && progress < 100 ? notes[(idx + t.id) % notes.length] : ''
    // 成员当天填报 → 待审批；历史记录与管理者填报 → 已审批
    const approval = isLast && !managerIds.has(uid) ? 'pending' : 'approved'
    if (hours > 0 || isLast) {
      logStmt.run(t.id, uid, ds, progress, hours, approval,
        approval === 'approved' ? pm : null,
        approval === 'approved' ? approvedAt : null, note)
    }
    prevTarget = target
    cursor = new Date(cursor.getTime() + 86400000)
    idx++
  }
}

// 演示一条被驳回的工时（不计入进度与成本）
const rejectedLog = db.prepare(`
  SELECT l.id FROM daily_logs l JOIN tasks t ON t.id = l.task_id
  WHERE t.id = ? AND l.date < ? ORDER BY l.date DESC LIMIT 1
`).get(p1Cart, T)
if (rejectedLog) {
  db.prepare("UPDATE daily_logs SET approval = 'rejected', approved_by = ?, approved_at = datetime('now','localtime') WHERE id = ?")
    .run(pm, rejectedLog.id)
}

// 已完成的历史任务视为已验收（演示数据中 p1Home 保持待验收）
db.prepare(`
  UPDATE tasks SET review_state = 'approved', confirmed_by = ?, confirmed_at = datetime('now','localtime')
  WHERE progress >= 100 AND status = 'done' AND review_state = 'none'
`).run(pm)

// 以工时为准回算叶子任务进度（验收通过 = 100%，待验收封顶 99%）
leaves.forEach(t => syncTaskProgress(db, t.id))
// 父任务预估工时 = 子任务之和（仅用于展示汇总）
const sumChildren = id => {
  const kids = db.prepare('SELECT * FROM tasks WHERE parent_id = ?').all(id)
  if (!kids.length) return db.prepare('SELECT estimate_hours e FROM tasks WHERE id = ?').get(id).e
  const sum = kids.reduce((s, k) => s + sumChildren(k.id), 0)
  db.prepare('UPDATE tasks SET estimate_hours = ? WHERE id = ?').run(Math.round(sum * 10) / 10, id)
  return sum
}
db.prepare('SELECT id FROM tasks WHERE parent_id IS NULL').all().forEach(r => sumChildren(r.id))

// ============ 问题记录 ============
const addIssue = (taskId, userId, content, impact, status = 'open') =>
  db.prepare('INSERT INTO task_issues (task_id, user_id, content, impact, status, resolved_at, resolved_by) VALUES (?,?,?,?,?,?,?)')
    .run(taskId, userId, content, impact, status, status === 'resolved' ? new Date().toISOString() : null, status === 'resolved' ? userId : null)

addIssue(p1Order, ls, '第三方支付渠道沙箱环境不稳定，回调经常超时，影响联调节奏。', '订单与支付服务整体延后约 2 天')
addIssue(p1Cart, zs, '购物车结算页与设计稿存在差异，设计规范缺少移动端断点说明。', '需设计补充规范，可能影响 1 天工期')
addIssue(p1Home, zl, '首页首屏加载时间超过 3.5s，图片资源未做懒加载。', '影响性能测试基线')
addIssue(p1Func, ww, '部分历史缺陷未回归，测试环境数据不完整。', '回归测试范围可能扩大', 'resolved')

// ============ 风险登记册 ============
const addRisk = (projectId, title, description, category, probability, impact, strategy, ownerId, status, dueDate, createdBy = pm) =>
  db.prepare(`
    INSERT INTO risks (project_id, title, description, category, probability, impact, strategy, owner_id, status, due_date, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)
  `).run(projectId, title, description, category, probability, impact, strategy, ownerId, status, dueDate, createdBy)

addRisk(p1, '第三方支付接口不稳定', '支付渠道沙箱回调经常超时，可能影响联调与上线时间。', 'technical', 4, 4, 'mitigate', ls, 'open', addDays(T, 10))
addRisk(p1, '核心开发人员流失', '后端核心开发只有一人熟悉支付链路，存在单点风险。', 'resource', 2, 5, 'mitigate', pm, 'open', addDays(T, 30))
addRisk(p1, '性能指标不达标', '首页首屏与订单接口响应时间可能达不到验收标准。', 'quality', 3, 4, 'mitigate', ww, 'open', addDays(T, 20))
addRisk(p1, '需求变更频繁', '业务方持续追加需求，可能导致范围蔓延。', 'scope', 3, 3, 'accept', pm, 'mitigated', addDays(T, 15))
addRisk(p2, '应用商店审核延迟', '双端上架审核周期不可控，可能推迟发布。', 'schedule', 3, 4, 'mitigate', pm, 'open', addDays(T, 40))
addRisk(p2, '推送厂商配额限制', '厂商推送通道每日配额有限，高峰可能限流。', 'technical', 2, 3, 'transfer', ls, 'closed', addDays(T, 10))
addRisk(p3, '数据迁移口径不一致', '历史客户数据字段口径不统一，清洗成本可能超出预期。', 'data', 4, 3, 'avoid', admin, 'open', addDays(T, 25), admin)

// ============ 计划基线（项目 1，制造计划 vs 实际偏差演示） ============
db.prepare(`UPDATE tasks SET baseline_start = start_date, baseline_end = end_date WHERE project_id = ?`).run(p1)
// 制造偏差：这几个任务的基线比当前排期早（即"实际比计划晚"）
db.prepare(`UPDATE tasks SET baseline_end = ? WHERE id = ?`).run(addDays(T, 2), p1Order)   // 当前 T+6，延后 4 天
db.prepare(`UPDATE tasks SET baseline_end = ? WHERE id = ?`).run(addDays(T, 4), p1Cart)    // 当前 T+8，延后 4 天
db.prepare(`UPDATE tasks SET baseline_end = ? WHERE id = ?`).run(addDays(T, -8), p1Home)   // 实际 T-4 完成，晚 4 天
db.prepare(`UPDATE tasks SET baseline_start = ?, baseline_end = ? WHERE id = ?`).run(addDays(T, -4), addDays(T, 44), p1Qa)
db.prepare(`UPDATE projects SET baseline_at = ? WHERE id = ?`).run(T + ' 09:00:00', p1)

// ============ 任务评论 ============
const addComment = (taskId, userId, content, daysAgo = 0) => {
  const at = daysAgo ? fmtDate(new Date(Date.now() - daysAgo * 86400000)) + ' 10:2' + (taskId % 10) + ':00' : null
  if (at) db.prepare("INSERT INTO task_comments (task_id, user_id, content, created_at) VALUES (?,?,?,?)").run(taskId, userId, content, at)
  else db.prepare('INSERT INTO task_comments (task_id, user_id, content) VALUES (?,?,?)').run(taskId, userId, content)
}
addComment(p1Order, ls, '支付沙箱已换成新网关，回调超时问题基本消失，本周可以追回进度。', 1)
addComment(p1Order, pm, '注意：这个任务在关键路径上，浮动时间只剩 0 天，务必按期完成。', 0)
addComment(p1Cart, zs, '结算页已按设计规范重写断点，明天提交自测。', 1)
addComment(p1Home, pm, '首页体验不错，但首屏 3.5s 的问题要在验收前解决，否则不给通过。', 2)

// ============ 活动时间线（回溯生成，供周报与审计演示） ============
const addAct = (project_id, task_id, user_id, action, detail, daysAgo) => {
  const at = fmtDate(new Date(Date.now() - daysAgo * 86400000)) + ' 1' + (daysAgo % 10) + ':30:00'
  db.prepare('INSERT INTO activities (project_id, task_id, user_id, action, detail, created_at) VALUES (?,?,?,?,?,?)')
    .run(project_id, task_id, user_id, action, detail, at)
}
addAct(p1, p1Ui, zl, 'review.approve', '验收通过「UI/UX 设计与设计规范」', 6)
addAct(p1, p1Home, zs, 'progress.report', '上报「首页与商品列表页」进度至 90%：联调完成', 1)
addAct(p1, p1Order, ls, 'progress.report', '上报「订单与支付服务」进度至 55%：支付回调联调中', 0)
addAct(p1, p1Order, pm, 'remind', '催办「订单与支付服务」给 2 人', 1)
addAct(p1, p1Cart, zs, 'issue.add', '记录问题「结算页与设计稿存在差异」', 3)
addAct(p1, p1Order, pm, 'hours.approve', '审批通过工时「订单与支付服务」2026-11-21 8h', 1)
addAct(p1, p1Cart, pm, 'hours.reject', '驳回工时「购物车与下单流程」：填报工时与任务实际进展不符', 1)
addAct(p1, null, pm, 'risk.create', '登记风险「第三方支付接口不稳定」（4×4=16）', 5)
addAct(p1, null, pm, 'baseline.lock', '锁定计划基线', 7)
addAct(p2, p2Frame, zs, 'progress.report', '上报「框架搭建与路由」进度至 60%：路由与登录流程完成', 0)


// ============ 项目文档库 / 项目概况 / 任务说明 ============
const addFolder = (projectId, name, sort = 0) =>
  db.prepare('INSERT INTO document_folders (project_id, name, sort_order, created_by) VALUES (?,?,?,?)')
    .run(projectId, name, sort, pm).lastInsertRowid

const addDoc = (opts) => {
  const { project_id, task_id = null, folder_id = null, title, category = 'other', description = '', doc_type = 'markdown', owner_id = pm, created_by = pm, versions } = opts
  const info = db.prepare(`
    INSERT INTO documents (project_id, task_id, folder_id, title, category, description, doc_type, owner_id, created_by)
    VALUES (?,?,?,?,?,?,?,?,?)
  `).run(project_id, task_id, folder_id, title, category, description, doc_type, owner_id, created_by)
  let current = null
  let firstAt = null
  let lastAt = null
  versions.forEach((v, idx) => {
    const at = v.at || `${addDays(T, -10 + idx)} 10:00:00`
    firstAt = firstAt || at
    lastAt = at
    const ver = idx + 1
    const isFile = !!v.file_name
    const content = v.content || ''
    let stored = v.stored_name || null
    let size = v.size || (content ? Buffer.byteLength(content) : 0)
    if (isFile && !stored) {
      stored = `seed-doc-${project_id}-${info.lastInsertRowid}-${ver}.md`
      fs.writeFileSync(path.join(UPLOAD_DIR, stored), content || `# ${title}\n`)
      size = Buffer.byteLength(content || `# ${title}\n`)
    }
    const vin = db.prepare(`
      INSERT INTO document_versions (document_id, version, file_name, stored_name, size, mime, content, change_note, uploaded_by, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `).run(info.lastInsertRowid, ver, v.file_name || `${title}.md`, stored, size,
      isFile ? 'text/markdown' : 'text/markdown', content, v.note || `v${ver}`, v.by || pm, at)
    current = vin.lastInsertRowid
  })
  db.prepare("UPDATE documents SET current_version_id = ?, created_at = ?, updated_at = ? WHERE id = ?")
    .run(current, firstAt, lastAt, info.lastInsertRowid)
  return info.lastInsertRowid
}

const fReq = addFolder(p1, '需求', 1)
const fDesign = addFolder(p1, '设计', 2)
const fTest = addFolder(p1, '测试', 3)
const fMeeting = addFolder(p1, '会议纪要', 4)
const fAccept = addFolder(p1, '验收', 5)

addDoc({
  project_id: p1, task_id: p1Req, folder_id: fReq, title: '电商平台 V2.0 需求规格说明书', category: 'requirement',
  description: 'V2.0 全量需求范围、业务规则与验收口径。',
  versions: [
    { at: `${addDays(T, -30)} 10:00:00`, by: zl, note: '初版：完成需求范围梳理', content: '# 需求规格说明书 v1\n\n## 范围\n- 用户中心\n- 商品与库存\n- 订单与支付\n' },
    { at: `${addDays(T, -18)} 15:30:00`, by: pm, note: '评审后补充：新增多端接入与权限矩阵', content: '# 需求规格说明书 v2\n\n## 范围\n- 用户中心（含权限）\n- 商品与库存\n- 订单与支付\n- 多端接入\n\n## 变更\n- 新增权限矩阵\n' },
    { at: `${addDays(T, -6)} 11:20:00`, by: zl, note: '按 11-16 评审意见调整支付流程与异常分支', content: '# 电商平台 V2.0 需求规格说明书\n\n## 1. 背景\n现有平台性能与体验不足，需要整体重构。\n\n## 2. 范围\n- 用户中心（登录/注册/权限）\n- 商品与库存\n- 订单与支付（含退款、异常回调）\n- 多端接入\n\n## 3. 关键规则\n- 支付回调必须幂等\n- 库存扣减与订单创建在同一事务\n\n## 4. 验收口径\n- 核心链路 P95 < 500ms\n- 支付成功率 ≥ 99.5%\n' }
  ]
})

addDoc({
  project_id: p1, task_id: p1User, folder_id: fDesign, title: '用户中心接口设计文档', category: 'technical',
  description: '登录、注册、权限相关接口与错误码定义。',
  versions: [
    { at: `${addDays(T, -20)} 14:00:00`, by: ls, note: '初版接口定义', content: '# 用户中心接口设计 v1\n\n- POST /auth/login\n- POST /auth/register\n- GET /users/me\n' },
    { at: `${addDays(T, -9)} 17:10:00`, by: ls, note: '补充刷新令牌、错误码与限流策略', content: '# 用户中心接口设计 v2\n\n## 接口\n- POST /auth/login\n- POST /auth/refresh\n- POST /auth/register\n- GET /users/me\n- GET /users/:id/permissions\n\n## 错误码\n| code | 说明 |\n| --- | --- |\n| 40101 | 令牌过期 |\n| 40301 | 无权限 |\n\n## 限流\n- 登录：10 次/分钟/IP\n' }
  ]
})

addDoc({
  project_id: p1, task_id: p1Order, folder_id: fDesign, title: '支付回调与对账说明', category: 'technical',
  description: '支付回调幂等、重试与对账流程说明。',
  versions: [
    { at: `${addDays(T, -12)} 11:00:00`, by: ls, note: '初版：回调与重试流程', content: '# 支付回调与对账 v1\n\n- 回调验签\n- 失败重试 3 次\n' },
    { at: `${addDays(T, -4)} 16:00:00`, by: ls, note: '补充对账与异常补偿', content: '# 支付回调与对账说明\n\n## 回调\n- 验签后幂等写入\n- 失败重试 3 次，间隔 1/5/15 分钟\n\n## 对账\n- T+1 拉取渠道账单\n- 差异进入异常池\n\n## 验收\n- 重复回调不产生重复订单\n' }
  ]
})

addDoc({
  project_id: p1, folder_id: fDesign, title: 'UI/UX 设计规范与组件库', category: 'design',
  description: '颜色、字体、间距、组件状态与移动端断点。',
  versions: [
    { at: `${addDays(T, -24)} 09:40:00`, by: zl, note: '初版设计规范', content: '# 设计规范 v1\n\n## 颜色\n- 主色 #2f6bff\n- 成功 #34c07c\n' },
    { at: `${addDays(T, -15)} 16:00:00`, by: zl, note: '补充移动端断点与空状态规范', content: '# UI/UX 设计规范 v2\n\n## 颜色\n- 主色 #2f6bff\n- 成功 #34c07c\n- 警告 #E6A23C\n\n## 断点\n- 移动端 < 768px\n- 平板 768–1200px\n- 桌面 > 1200px\n\n## 空状态\n所有列表必须提供空状态与引导操作。\n' }
  ]
})

addDoc({
  project_id: p1, folder_id: fMeeting, title: '2026-11 第 3 周项目周会纪要', category: 'meeting',
  description: '进度同步、风险升级与下周计划。',
  versions: [
    { at: `${addDays(T, -7)} 18:00:00`, by: pm, note: '周会纪要初版', content: '# 周会纪要\n\n## 进度\n- 首页联调完成\n- 支付回调仍不稳定\n\n## 决议\n- 支付沙箱切换新网关\n' },
    { at: `${addDays(T, -2)} 18:20:00`, by: pm, note: '补充支付风险与验收前置条件', content: '# 2026-11 第 3 周项目周会纪要\n\n## 进度\n- 首页与商品列表联调完成\n- 订单与支付进度 55%\n\n## 风险\n- 第三方支付沙箱不稳定（高风险，李四跟进）\n- 首页首屏 3.5s，验收前必须优化\n\n## 下周计划\n- 完成购物车与下单流程\n- 启动功能测试准备\n' }
  ]
})

addDoc({
  project_id: p1, folder_id: fAccept, title: '验收测试报告（模板）', category: 'acceptance', doc_type: 'file',
  description: '项目验收时提交的测试结论与遗留问题清单。',
  versions: [
    { file_name: '验收测试报告.md', note: '初始模板', content: '# 验收测试报告\n\n## 测试范围\n\n## 通过率\n\n## 遗留问题\n\n## 验收结论\n' }
  ]
})

addDoc({
  project_id: p1, title: '第三方支付渠道合同摘要', category: 'contract',
  description: '支付渠道费率、结算周期与服务等级（敏感文档示例）。',
  versions: [
    { at: `${addDays(T, -25)} 11:00:00`, by: pm, note: '合同摘要归档', content: '# 支付渠道合同摘要\n\n- 费率：0.6%\n- 结算：T+1\n- SLA：99.9%\n- 故障赔付：按月度可用性阶梯赔付\n' }
  ]
})

addDoc({
  project_id: p2, task_id: p2Frame, title: 'Sprint 1 迭代计划', category: 'plan',
  description: '基础框架迭代目标、任务拆分与验收标准。',
  versions: [
    { at: `${addDays(T, -4)} 10:00:00`, by: pm, note: 'Sprint 1 计划确认', content: '# Sprint 1 · 基础框架\n\n## 迭代目标\n完成双端框架搭建与路由体系，跑通登录主流程。\n\n## 任务\n- 框架搭建与路由\n- 登录流程联调\n\n## 验收\n- iOS/Android 均可启动\n- 登录成功率 100%（测试环境）\n' }
  ]
})

addDoc({
  project_id: p2, title: '应用商店上架检查清单', category: 'plan',
  description: 'iOS/Android 上架前必须完成的材料与配置检查。',
  versions: [
    { at: `${addDays(T, -3)} 15:00:00`, by: ww, note: '整理上架检查清单', content: '# 上架检查清单\n\n- [ ] 隐私政策链接\n- [ ] 应用截图与描述\n- [ ] 签名证书\n- [ ] 推送证书\n- [ ] 版本号与构建号\n- [ ] 崩溃与性能基线\n' }
  ]
})

addDoc({
  project_id: p4, folder_id: null, title: '官网改版验收报告', category: 'acceptance',
  description: '官网改版最终验收结论与性能数据。',
  versions: [
    { at: `${addDays(T, -31)} 16:00:00`, by: pm, note: '验收通过归档', content: '# 官网改版验收报告\n\n## 结论\n验收通过。\n\n## 指标\n- 首屏性能提升 42%\n- 移动端转化率提升 11%\n\n## 遗留\n- SEO 结构化数据在二期补充\n' }
  ]
})

// 项目概况（Markdown，带版本）
addDoc({
  project_id: p1, title: '项目概况', category: 'overview', description: '项目背景、目标、范围、里程碑与职责说明。',
  versions: [
    { at: `${addDays(T, -32)} 09:00:00`, by: pm, note: '初始化项目概况', content: '# 电商平台 V2.0 重构 · 项目概况\n\n## 背景\n现有平台性能与体验不足，需要整体重构。\n' },
    { at: `${addDays(T, -5)} 14:00:00`, by: pm, note: '补充范围边界、里程碑与关键依赖', content: '# 电商平台 V2.0 重构 · 项目概况\n\n## 项目背景\n现有电商平台在性能、扩展性与多端体验上已无法支撑业务增长，本次进行整体重构。\n\n## 项目目标\n- 核心链路 P95 < 500ms\n- 支持 Web / 小程序 / App 多端接入\n- 支付成功率 ≥ 99.5%\n\n## 范围与交付物\n- 用户中心、商品与库存、订单与支付\n- 管理后台与开放接口\n- 性能与安全测试报告\n\n## 里程碑\n| 阶段 | 时间 |\n| --- | --- |\n| 需求与设计 | 10 月 |\n| 后端/前端开发 | 11 月 |\n| 测试与发布 | 12 月 |\n\n## 团队与职责\n- 项目经理：王强\n- 前端：张三\n- 后端：李四\n- 测试：王五\n- 设计：赵六\n\n## 关键依赖与风险\n- 第三方支付渠道稳定性\n- 首页性能优化\n- 需求变更控制\n' }
  ]
})

addDoc({
  project_id: p4, title: '项目概况', category: 'overview', description: '官网改版项目背景与最终交付说明。',
  versions: [
    { at: `${addDays(T, -120)} 09:00:00`, by: pm, note: '初始化项目概况', content: '# 企业官网改版（2025）· 项目概况\n\n## 背景\n品牌升级，需要同步更新官网视觉与内容体系。\n\n## 目标\n- 提升品牌形象\n- 提升移动端转化率\n- 首屏性能提升 30% 以上\n' },
    { at: `${addDays(T, -30)} 18:00:00`, by: pm, note: '结项时补充最终结果与复盘', content: '# 企业官网改版（2025）· 项目概况\n\n## 背景\n品牌升级，需要同步更新官网视觉与内容体系。\n\n## 最终结果\n- 按期上线\n- 首屏性能提升 42%\n- 移动端转化率提升 11%\n\n## 复盘\n- 设计规范前置显著减少返工\n- SEO 与埋点应更早介入\n' }
  ]
})

// 任务详细说明（Markdown）与历史版本
const setTaskDoc = (taskId, versions) => {
  const current = versions[versions.length - 1]
  db.prepare('UPDATE tasks SET description = ? WHERE id = ?').run(current.content, taskId)
  versions.forEach(v => {
    db.prepare('INSERT INTO task_description_versions (task_id, content, change_note, user_id, created_at) VALUES (?,?,?,?,?)')
      .run(taskId, v.content, v.note || '更新任务说明', v.by || pm, v.at || `${addDays(T, -3)} 10:00:00`)
  })
}

setTaskDoc(p1Order, [
  { at: `${addDays(T, -15)} 09:00:00`, by: ls, note: '初始化任务说明', content: '## 背景\n订单与支付服务是本次重构的核心链路。\n\n## 交付物\n- 下单接口\n- 支付回调\n- 退款接口\n' },
  { at: `${addDays(T, -6)} 16:30:00`, by: ls, note: '补充幂等、异常补偿与验收标准', content: '## 背景\n订单与支付服务是本次重构的核心链路，涉及第三方支付渠道。\n\n## 交付物\n- 下单接口（幂等）\n- 支付回调（验签、幂等、重试）\n- 退款接口\n\n## 技术要点\n- 支付回调必须幂等\n- 订单创建与库存扣减在同一事务\n- 失败补偿任务每 5 分钟扫描\n\n## 验收标准\n- 支付成功率 ≥ 99.5%\n- 回调重复消费不产生重复订单\n- 退款状态可追溯\n' }
])

setTaskDoc(p1Cart, [
  { at: `${addDays(T, -5)} 14:00:00`, by: zs, note: '初始化任务说明', content: '## 目标\n完成购物车、结算与下单流程的前端实现。\n\n## 验收\n- 支持多端断点\n- 优惠券与运费正确计算\n' }
])

setTaskDoc(p2Frame, [
  { at: `${addDays(T, -3)} 10:00:00`, by: zs, note: '初始化任务说明', content: '## 目标\n搭建 uni-app 双端框架与路由体系。\n\n## 交付\n- 路由与权限守卫\n- 登录流程\n- 基础组件库\n' }
])

// ============ 通知 ============
const notif = (projectId, taskId, from, to, type, message) =>
  db.prepare('INSERT INTO notifications (project_id, task_id, from_user, to_user, type, message) VALUES (?,?,?,?,?,?)')
    .run(projectId, taskId, from, to, type, message)

notif(p1, p1Order, pm, ls, 'remind', `【催办】任务「订单与支付服务」当前进度 55%（关键路径任务，浮动 0 天），请加快推进并更新进度`)
notif(p1, p1Cart, pm, zs, 'remind', `【催办】任务「购物车与下单流程」计划截止 ${addDays(T, 8)}，当前进度 45%`)
notif(p1, p1Cart, zs, pm, 'issue', '任务「购物车与下单流程」新增问题：结算页与设计稿存在差异')
notif(p1, p1Home, zs, pm, 'mention', `张三 已完成任务「首页与商品列表页」（100%），请验收确认`)
notif(p2, p2Msg, pm, ls, 'remind', '【催办】任务「消息推送模块」尚未开始，计划截止时间临近，请确认排期')

// 任务执行人同步为项目成员（私有项目可见性依赖）
db.exec(`
  INSERT OR IGNORE INTO project_members (project_id, user_id, role)
    SELECT DISTINCT project_id, owner_id, 'viewer' FROM tasks WHERE owner_id IS NOT NULL;
  INSERT OR IGNORE INTO project_members (project_id, user_id, role)
    SELECT DISTINCT t.project_id, tm.user_id, 'viewer'
    FROM task_members tm JOIN tasks t ON t.id = tm.task_id;
`)

console.log('演示数据初始化完成')
console.log('账号：admin/admin123（管理员）、manager/123456（项目经理）、zhangsan、lisi、wangwu、zhaoliu / 123456（成员）')
