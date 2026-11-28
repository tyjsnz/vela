import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { durationDays, today, HOURS_PER_DAY, hashPassword, verifyPassword } from './utils.js'
import { currentTenantId, withTenant, tenantSql } from './tenant.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const dataDir = path.resolve(__dirname, '../data')
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true })

const db = new Database(path.join(dataDir, 'pm.db'))
db.pragma('journal_mode = WAL')
db.pragma('foreign_keys = ON')

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  salt          TEXT NOT NULL,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin','manager','member')),
  title         TEXT DEFAULT '',
  color         TEXT DEFAULT '#409EFF',
  hourly_rate   REAL NOT NULL DEFAULT 0,
  daily_capacity REAL NOT NULL DEFAULT 8,
  token_version INTEGER NOT NULL DEFAULT 0,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  is_demo_password INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS projects (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  code        TEXT DEFAULT '',
  description TEXT DEFAULT '',
  start_date  TEXT NOT NULL,
  end_date    TEXT NOT NULL,
  owner_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('planning','active','paused','completed')),
  visibility  TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS project_members (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('owner','editor','viewer')),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (project_id, user_id)
);

CREATE TABLE IF NOT EXISTS app_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT DEFAULT '',
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS project_views (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  config_json TEXT DEFAULT '{}',
  is_shared   INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE (project_id, user_id, name)
);

CREATE TABLE IF NOT EXISTS ai_analyses (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id        INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  model             TEXT NOT NULL DEFAULT '',
  prompt_version    TEXT NOT NULL DEFAULT 'v1',
  snapshot_json     TEXT DEFAULT '',
  result_json       TEXT NOT NULL DEFAULT '',
  status            TEXT NOT NULL DEFAULT 'success' CHECK (status IN ('success','failed')),
  error             TEXT DEFAULT '',
  prompt_tokens     INTEGER DEFAULT 0,
  completion_tokens INTEGER DEFAULT 0,
  total_tokens      INTEGER DEFAULT 0,
  duration_ms       INTEGER DEFAULT 0,
  created_at        TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS job_runs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  job        TEXT NOT NULL,
  run_date   TEXT NOT NULL,
  target_key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE (job, run_date, target_key)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  username    TEXT DEFAULT '',
  action      TEXT NOT NULL,
  target_type TEXT DEFAULT '',
  target_id   INTEGER,
  detail      TEXT DEFAULT '',
  before_json TEXT DEFAULT '',
  after_json  TEXT DEFAULT '',
  ip          TEXT DEFAULT '',
  user_agent  TEXT DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS tasks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id   INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT DEFAULT '',
  owner_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  start_date  TEXT NOT NULL,
  end_date    TEXT NOT NULL,
  progress    INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  estimate_hours REAL NOT NULL DEFAULT 0,
  status      TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','blocked','paused','done')),
  priority    TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('high','medium','low')),
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS task_members (
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, user_id)
);

CREATE TABLE IF NOT EXISTS task_issues (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  content     TEXT NOT NULL,
  impact      TEXT DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','resolved','closed','rejected')),
  severity    TEXT NOT NULL DEFAULT 'normal' CHECK (severity IN ('critical','major','normal','minor')),
  priority    TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('high','medium','low')),
  assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  due_date    TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  resolved_at TEXT,
  resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS requirements (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  description TEXT DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','in_progress','done','rejected')),
  priority    TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('high','medium','low')),
  owner_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  source      TEXT DEFAULT '',
  created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS project_templates (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  description TEXT DEFAULT '',
  config_json TEXT NOT NULL DEFAULT '{}',
  created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS milestones (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT DEFAULT '',
  due_date    TEXT NOT NULL,
  owner_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','achieved')),
  achieved_at TEXT,
  created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS daily_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  date       TEXT NOT NULL,
  progress   INTEGER NOT NULL DEFAULT 0,
  hours      REAL NOT NULL DEFAULT 0,
  approval   TEXT NOT NULL DEFAULT 'approved' CHECK (approval IN ('pending','approved','rejected')),
  approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approved_at TEXT,
  note       TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE (task_id, user_id, date)
);

CREATE TABLE IF NOT EXISTS task_attachments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  name       TEXT NOT NULL,
  stored     TEXT NOT NULL,
  size       INTEGER NOT NULL DEFAULT 0,
  mime       TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS task_comments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  content    TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS document_folders (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id  INTEGER REFERENCES document_folders(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS documents (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id         INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id            INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  folder_id          INTEGER REFERENCES document_folders(id) ON DELETE SET NULL,
  title              TEXT NOT NULL,
  category           TEXT NOT NULL DEFAULT 'other',
  description        TEXT DEFAULT '',
  doc_type           TEXT NOT NULL DEFAULT 'file' CHECK (doc_type IN ('file','markdown')),
  owner_id           INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  current_version_id INTEGER,
  created_by         INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at         TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at         TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  deleted_at         TEXT
);

CREATE TABLE IF NOT EXISTS document_versions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id  INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version      INTEGER NOT NULL,
  file_name    TEXT,
  stored_name  TEXT,
  size         INTEGER NOT NULL DEFAULT 0,
  mime         TEXT DEFAULT '',
  content      TEXT DEFAULT '',
  change_note  TEXT DEFAULT '',
  uploaded_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE (document_id, version)
);

CREATE TABLE IF NOT EXISTS task_description_versions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  content    TEXT NOT NULL,
  change_note TEXT DEFAULT '',
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS activities (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id    INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action     TEXT NOT NULL,
  detail     TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS sprints (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  goal       TEXT DEFAULT '',
  start_date TEXT NOT NULL,
  end_date   TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'planning' CHECK (status IN ('planning','active','done')),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS risks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  description TEXT DEFAULT '',
  category    TEXT DEFAULT 'other',
  probability INTEGER NOT NULL DEFAULT 3 CHECK (probability BETWEEN 1 AND 5),
  impact      INTEGER NOT NULL DEFAULT 3 CHECK (impact BETWEEN 1 AND 5),
  strategy    TEXT NOT NULL DEFAULT 'mitigate' CHECK (strategy IN ('avoid','mitigate','transfer','accept')),
  owner_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','mitigated','closed')),
  due_date    TEXT,
  created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS notifications (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  task_id    INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
  from_user  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  to_user    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       TEXT NOT NULL DEFAULT 'remind' CHECK (type IN ('remind','overdue','issue','mention')),
  message    TEXT NOT NULL,
  is_read    INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS im_push_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  event      TEXT NOT NULL,
  title      TEXT NOT NULL,
  message    TEXT NOT NULL,
  provider   TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'success' CHECK (status IN ('success','failed')),
  error      TEXT DEFAULT '',
  project_id INTEGER,
  task_id    INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- MCP 专用访问令牌：明文仅创建时展示一次，库内只存 SHA-256
CREATE TABLE IF NOT EXISTS mcp_tokens (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  token_prefix TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  scopes       TEXT NOT NULL DEFAULT '[]',
  token_version INTEGER NOT NULL DEFAULT 0,
  expires_at   TEXT,
  last_used_at TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  revoked_at   TEXT
);

-- 外部 MCP 服务连接（供 AI 分析调用；Token 用 AES-256-GCM 加密保存）
CREATE TABLE IF NOT EXISTS mcp_connections (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  name           TEXT NOT NULL,
  url            TEXT NOT NULL,
  token_enc      TEXT NOT NULL DEFAULT '',
  token_prefix   TEXT NOT NULL DEFAULT '',
  enabled        INTEGER NOT NULL DEFAULT 0,
  tool_whitelist TEXT NOT NULL DEFAULT '[]',
  call_budget    INTEGER NOT NULL DEFAULT 3,
  last_test_at   TEXT,
  last_test_status TEXT DEFAULT '',
  last_test_error  TEXT DEFAULT '',
  last_used_at   TEXT,
  created_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_owner ON tasks(owner_id);
CREATE INDEX IF NOT EXISTS idx_attach_task ON task_attachments(task_id);
CREATE INDEX IF NOT EXISTS idx_logs_date ON daily_logs(date);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(to_user, is_read);
CREATE INDEX IF NOT EXISTS idx_im_push_created ON im_push_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_mcp_token_user ON mcp_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_mcp_token_hash ON mcp_tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_comments_task ON task_comments(task_id);
CREATE INDEX IF NOT EXISTS idx_activities_project ON activities(project_id, id);
CREATE INDEX IF NOT EXISTS idx_sprints_project ON sprints(project_id);
CREATE INDEX IF NOT EXISTS idx_logs_task ON daily_logs(task_id);
CREATE INDEX IF NOT EXISTS idx_risks_project ON risks(project_id, status);
CREATE INDEX IF NOT EXISTS idx_docs_project ON documents(project_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_docs_task ON documents(task_id);
CREATE INDEX IF NOT EXISTS idx_doc_versions_doc ON document_versions(document_id, version);
CREATE INDEX IF NOT EXISTS idx_doc_folders_project ON document_folders(project_id);
CREATE INDEX IF NOT EXISTS idx_task_desc_versions ON task_description_versions(task_id, id);
`)

/** 增量迁移：为已存在的数据库补充新列（幂等），返回是否新增 */
function addColumn(db, table, column, def) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name)
  if (!cols.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`)
    return true
  }
  return false
}

addColumn(db, 'tasks', 'depends_on', 'INTEGER REFERENCES tasks(id) ON DELETE SET NULL')      // FS 前置任务
addColumn(db, 'tasks', 'baseline_start', 'TEXT')                                              // 基线计划开始
addColumn(db, 'tasks', 'baseline_end', 'TEXT')                                                // 基线计划结束
addColumn(db, 'tasks', 'sprint_id', 'INTEGER REFERENCES sprints(id) ON DELETE SET NULL')      // 所属迭代
addColumn(db, 'tasks', 'review_state', "TEXT NOT NULL DEFAULT 'none'")                        // DoD 验收: none/pending/approved
addColumn(db, 'tasks', 'confirmed_by', 'INTEGER REFERENCES users(id) ON DELETE SET NULL')
addColumn(db, 'tasks', 'confirmed_at', 'TEXT')
addColumn(db, 'projects', 'baseline_at', 'TEXT')                                              // 基线锁定时间
const addedEstimate = addColumn(db, 'tasks', 'estimate_hours', 'REAL NOT NULL DEFAULT 0')      // 预估工时（小时）
const addedHours = addColumn(db, 'daily_logs', 'hours', 'REAL NOT NULL DEFAULT 0')            // 当日投入工时
addColumn(db, 'users', 'hourly_rate', 'REAL NOT NULL DEFAULT 0')                               // 时薪（元/小时）
addColumn(db, 'users', 'daily_capacity', 'REAL NOT NULL DEFAULT 8')                            // 日可用工时
addColumn(db, 'daily_logs', 'approval', "TEXT NOT NULL DEFAULT 'approved'")                    // 工时审批: pending/approved/rejected
addColumn(db, 'daily_logs', 'approved_by', 'INTEGER REFERENCES users(id) ON DELETE SET NULL')
addColumn(db, 'daily_logs', 'approved_at', 'TEXT')
addColumn(db, 'task_attachments', 'document_id', 'INTEGER REFERENCES documents(id) ON DELETE SET NULL')
db.exec('CREATE INDEX IF NOT EXISTS idx_logs_approval ON daily_logs(approval)')

/* ================== 项目生命周期 / 归档 / 回收站 ================== */
addColumn(db, 'projects', 'actual_start_date', 'TEXT')                                        // 实际开始
addColumn(db, 'projects', 'actual_end_date', 'TEXT')                                          // 实际完成
addColumn(db, 'projects', 'completed_at', 'TEXT')                                             // 结项时间
addColumn(db, 'projects', 'completed_by', 'INTEGER REFERENCES users(id) ON DELETE SET NULL')
addColumn(db, 'projects', 'completion_summary', 'TEXT DEFAULT \'\'')                            // 结项总结
addColumn(db, 'projects', 'completion_score', 'INTEGER')                                      // 项目自评 1-5
addColumn(db, 'projects', 'lessons_learned', 'TEXT DEFAULT \'\'')                              // 经验教训
addColumn(db, 'projects', 'archived_at', 'TEXT')                                              // 归档时间
addColumn(db, 'projects', 'archived_by', 'INTEGER REFERENCES users(id) ON DELETE SET NULL')
addColumn(db, 'projects', 'deleted_at', 'TEXT')                                               // 软删除（回收站）
addColumn(db, 'projects', 'deleted_by', 'INTEGER REFERENCES users(id) ON DELETE SET NULL')
addColumn(db, 'projects', 'reopen_reason', 'TEXT DEFAULT \'\'')                                // 重新打开原因
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_projects_archived ON projects(archived_at);
  CREATE INDEX IF NOT EXISTS idx_projects_deleted ON projects(deleted_at);
`)

/* ================== 安全 / 可见性 / 审计（v1.1） ================== */
addColumn(db, 'users', 'token_version', 'INTEGER NOT NULL DEFAULT 0')                          // 改密后旧 token 失效
addColumn(db, 'users', 'must_change_password', 'INTEGER NOT NULL DEFAULT 0')                   // 强制首次改密
addColumn(db, 'users', 'is_demo_password', 'INTEGER NOT NULL DEFAULT 0')                       // 仍在使用演示密码
addColumn(db, 'projects', 'visibility', "TEXT NOT NULL DEFAULT 'public'")                      // public / private
addColumn(db, 'tasks', 'milestone_id', 'INTEGER REFERENCES milestones(id) ON DELETE SET NULL')  // 所属里程碑
addColumn(db, 'tasks', 'requirement_id', 'INTEGER REFERENCES requirements(id) ON DELETE SET NULL') // 所属需求
db.exec(`
  CREATE TABLE IF NOT EXISTS project_members (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role       TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('owner','editor','viewer')),
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    PRIMARY KEY (project_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS audit_logs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
    username    TEXT DEFAULT '',
    action      TEXT NOT NULL,
    target_type TEXT DEFAULT '',
    target_id   INTEGER,
    detail      TEXT DEFAULT '',
    before_json TEXT DEFAULT '',
    after_json  TEXT DEFAULT '',
    ip          TEXT DEFAULT '',
    user_agent  TEXT DEFAULT '',
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE INDEX IF NOT EXISTS idx_project_members_user ON project_members(user_id);
  CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);
  CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_logs(action);
  CREATE INDEX IF NOT EXISTS idx_job_runs ON job_runs(job, run_date);
  CREATE INDEX IF NOT EXISTS idx_ai_project ON ai_analyses(project_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_project_views ON project_views(project_id, user_id);
  CREATE INDEX IF NOT EXISTS idx_ai_created ON ai_analyses(created_at);
  INSERT OR IGNORE INTO app_settings (key, value) VALUES
    ('ai_enabled', '0'),
    ('ai_model', 'deepseek-chat'),
    ('ai_base_url', 'https://api.deepseek.com'),
    ('ai_daily_limit', '10'),
    ('ai_anonymize', '1'),
    ('ai_include_cost', '0'),
    ('job_daily_reminder', '1'),
    ('job_weekly_report', '1'),
    ('trash_retention_days', '30'),
    ('trash_auto_purge', '1');
`)

/** 项目负责人写入成员表；历史任务指派人也补为 viewer（私有项目可见性依赖该表） */
db.exec(`
  INSERT OR IGNORE INTO project_members (project_id, user_id, role)
    SELECT id, owner_id, 'owner' FROM projects WHERE owner_id IS NOT NULL;
  INSERT OR IGNORE INTO project_members (project_id, user_id, role)
    SELECT DISTINCT project_id, owner_id, 'viewer' FROM tasks WHERE owner_id IS NOT NULL;
  INSERT OR IGNORE INTO project_members (project_id, user_id, role)
    SELECT DISTINCT t.project_id, tm.user_id, 'viewer'
    FROM task_members tm JOIN tasks t ON t.id = tm.task_id;
`)

/**
 * task_issues 旧结构只有 open/resolved，升级为缺陷模型：
 * 新增严重程度、优先级、处理人、截止日与 待处理/处理中/待验证/已关闭/已拒绝 状态流。
 */
function issuesSql() {
  return String(db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='task_issues'").get()?.sql || '')
}
if (!issuesSql().includes("'in_progress'")) {
  db.exec(`
    CREATE TABLE task_issues_new (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
      content     TEXT NOT NULL,
      impact      TEXT DEFAULT '',
      status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','resolved','closed','rejected')),
      severity    TEXT NOT NULL DEFAULT 'normal' CHECK (severity IN ('critical','major','normal','minor')),
      priority    TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('high','medium','low')),
      assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      due_date    TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      resolved_at TEXT,
      resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL
    );
    INSERT INTO task_issues_new (id, task_id, user_id, content, impact, status, created_at, resolved_at, resolved_by)
      SELECT id, task_id, user_id, content, impact,
             CASE WHEN status = 'resolved' THEN 'resolved' ELSE 'open' END,
             created_at, resolved_at, resolved_by
      FROM task_issues;
    DROP TABLE task_issues;
    ALTER TABLE task_issues_new RENAME TO task_issues;
  `)
}
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_issues_task ON task_issues(task_id, status);
  CREATE INDEX IF NOT EXISTS idx_issues_assignee ON task_issues(assignee_id, status);
  CREATE INDEX IF NOT EXISTS idx_milestones_project ON milestones(project_id, due_date);
  CREATE INDEX IF NOT EXISTS idx_requirements_project ON requirements(project_id, status);
  CREATE INDEX IF NOT EXISTS idx_templates_created ON project_templates(created_at);
`)

/* ================== 多租户（共享库 + tenant_id） ==================
 * 存量数据全部归属默认企业 1；平台级配置使用 tenant_id = 0。
 * 业务表增加 tenant_id 后，通过租户视图 t_xxx 自动限制读写范围。
 */
const TENANT_TABLES = [
  'users', 'projects', 'project_members', 'app_settings', 'project_views',
  'ai_analyses', 'job_runs', 'audit_logs', 'tasks', 'task_members',
  'task_issues', 'requirements', 'project_templates', 'milestones',
  'daily_logs', 'task_attachments', 'task_comments', 'document_folders',
  'documents', 'document_versions', 'task_description_versions',
  'activities', 'sprints', 'risks', 'notifications', 'im_push_logs', 'mcp_tokens', 'mcp_connections'
]

const tenantAdded = {}
for (const table of TENANT_TABLES) {
  tenantAdded[table] = addColumn(db, table, 'tenant_id', 'INTEGER NOT NULL DEFAULT 1')
}
addColumn(db, 'users', 'platform_admin', 'INTEGER NOT NULL DEFAULT 0')

db.exec(`
  CREATE TABLE IF NOT EXISTS tenants (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    code       TEXT NOT NULL UNIQUE,
    name       TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
    note       TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  INSERT OR IGNORE INTO tenants (id, code, name, status) VALUES (1, 'default', '默认企业', 'active');
`)
addColumn(db, 'tenants', 'member_limit', 'INTEGER NOT NULL DEFAULT 20')

/* 平台超级管理员独立账号体系：不属于任何企业，只有平台管理权限 */
db.exec(`
  CREATE TABLE IF NOT EXISTS platform_admins (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    username            TEXT NOT NULL UNIQUE,
    password_hash       TEXT NOT NULL,
    salt                TEXT NOT NULL,
    name                TEXT NOT NULL DEFAULT '平台超级管理员',
    token_version       INTEGER NOT NULL DEFAULT 0,
    must_change_password INTEGER NOT NULL DEFAULT 1,
    created_at          TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
`)

/** 确保存在平台超级管理员；账号密码可用环境变量覆盖 */
export function ensurePlatformAdmin() {
  if (db.raw.prepare('SELECT 1 FROM platform_admins LIMIT 1').get()) return
  const username = String(process.env.PLATFORM_ADMIN_USERNAME || 'platform').trim() || 'platform'
  const password = String(process.env.PLATFORM_ADMIN_PASSWORD || 'Platform123456')
  const { salt, hash } = hashPassword(password)
  db.raw.prepare(`
    INSERT INTO platform_admins (username, password_hash, salt, name, must_change_password)
    VALUES (?, ?, ?, '平台超级管理员', 1)
  `).run(username, hash, salt)
}
// 企业用户一律不再拥有平台权限；平台账号只存在于 platform_admins
db.prepare('UPDATE users SET platform_admin = 0 WHERE platform_admin <> 0').run()

/** 重建表以更换唯一约束；外键在迁移期间临时关闭，结束后恢复 */
function rebuildForTenant(name, createSql, columns) {
  const tmp = `${name}_tenant_new`
  const list = columns.join(', ')
  db.exec(`
    DROP TABLE IF EXISTS ${tmp};
    ${createSql.replace(new RegExp(`CREATE\\s+TABLE\\s+${name}\\b`, 'i'), `CREATE TABLE ${tmp}`)};
    INSERT INTO ${tmp} (${list}) SELECT ${list} FROM ${name};
    DROP TABLE ${name};
    ALTER TABLE ${tmp} RENAME TO ${name};
  `)
}

const usersSql = String(db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get()?.sql || '')
if (tenantAdded.users || !/UNIQUE\s*\(\s*tenant_id\s*,\s*username\s*\)/i.test(usersSql)) {
  db.pragma('foreign_keys = OFF')
  rebuildForTenant('users', `CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL DEFAULT 1,
    username TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin','manager','member')),
    title TEXT DEFAULT '',
    color TEXT DEFAULT '#409EFF',
    hourly_rate REAL NOT NULL DEFAULT 0,
    daily_capacity REAL NOT NULL DEFAULT 8,
    token_version INTEGER NOT NULL DEFAULT 0,
    must_change_password INTEGER NOT NULL DEFAULT 0,
    is_demo_password INTEGER NOT NULL DEFAULT 0,
    platform_admin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    UNIQUE (tenant_id, username)
  )`, [
    'id', 'tenant_id', 'username', 'password_hash', 'salt', 'name', 'role', 'title', 'color',
    'hourly_rate', 'daily_capacity', 'token_version', 'must_change_password', 'is_demo_password',
    'platform_admin', 'created_at'
  ])
  db.pragma('foreign_keys = ON')
}

const settingsSql = String(db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='app_settings'").get()?.sql || '')
if (tenantAdded.app_settings || !/PRIMARY\s+KEY\s*\(\s*tenant_id\s*,\s*key\s*\)/i.test(settingsSql)) {
  db.pragma('foreign_keys = OFF')
  rebuildForTenant('app_settings', `CREATE TABLE app_settings (
    tenant_id INTEGER NOT NULL DEFAULT 1,
    key TEXT NOT NULL,
    value TEXT DEFAULT '',
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    PRIMARY KEY (tenant_id, key)
  )`, ['tenant_id', 'key', 'value', 'updated_by', 'updated_at'])
  db.pragma('foreign_keys = ON')
}

const runsSql = String(db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='job_runs'").get()?.sql || '')
if (tenantAdded.job_runs || !/UNIQUE\s*\(\s*tenant_id\s*,\s*job\s*,\s*run_date\s*,\s*target_key\s*\)/i.test(runsSql)) {
  db.pragma('foreign_keys = OFF')
  rebuildForTenant('job_runs', `CREATE TABLE job_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL DEFAULT 1,
    job TEXT NOT NULL,
    run_date TEXT NOT NULL,
    target_key TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    UNIQUE (tenant_id, job, run_date, target_key)
  )`, ['id', 'tenant_id', 'job', 'run_date', 'target_key', 'created_at'])
  db.pragma('foreign_keys = ON')
}

// 企业账号不拥有平台权限；平台超级管理员独立存放于 platform_admins
db.prepare('UPDATE users SET platform_admin = 0 WHERE platform_admin <> 0').run()

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_t_projects ON projects(tenant_id, deleted_at, status);
  CREATE INDEX IF NOT EXISTS idx_t_projects_owner ON projects(tenant_id, owner_id);
  CREATE INDEX IF NOT EXISTS idx_t_tasks_project ON tasks(tenant_id, project_id);
  CREATE INDEX IF NOT EXISTS idx_t_members_user ON project_members(tenant_id, user_id);
  CREATE INDEX IF NOT EXISTS idx_t_logs_user_date ON daily_logs(tenant_id, user_id, date);
  CREATE INDEX IF NOT EXISTS idx_t_notif_user ON notifications(tenant_id, to_user, is_read);
`)

/**
 * notifications.type 旧 CHECK 只允许 remind/overdue/issue/mention，
 * 评论通知新增 'comment' 类型，需重建表放开约束（幂等）。
 * 必须在视图创建之前重建，否则 DROP TABLE 会使 t_notifications 视图失效。
 */
function notificationsTypeSql() {
  return String(db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='notifications'").get()?.sql || '')
}
if (!notificationsTypeSql().includes("'comment'")) {
  db.exec(`
    CREATE TABLE notifications_new (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id  INTEGER NOT NULL DEFAULT 1,
      project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
      task_id    INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
      from_user  INTEGER REFERENCES users(id) ON DELETE SET NULL,
      to_user    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type       TEXT NOT NULL DEFAULT 'remind' CHECK (type IN ('remind','overdue','issue','mention','comment')),
      message    TEXT NOT NULL,
      is_read    INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    INSERT INTO notifications_new (id, tenant_id, project_id, task_id, from_user, to_user, type, message, is_read, created_at)
      SELECT id, tenant_id, project_id, task_id, from_user, to_user, type, message, is_read, created_at FROM notifications;
    DROP TABLE notifications;
    ALTER TABLE notifications_new RENAME TO notifications;
    CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(to_user, is_read);
  `)
}

/* 视图 + 触发器：SELECT/UPDATE/DELETE 自动限定当前企业 */
db.function('pm_tenant', () => currentTenantId())
const VIEW_MAP = Object.fromEntries(TENANT_TABLES.map(t => [t, `t_${t}`]))
const quote = name => `"${String(name).replace(/"/g, '""')}"`

for (const table of TENANT_TABLES) {
  const view = `t_${table}`
  db.exec(`DROP TRIGGER IF EXISTS ${view}_upd; DROP TRIGGER IF EXISTS ${view}_del; DROP VIEW IF EXISTS ${view}`)
  db.exec(`CREATE VIEW ${view} AS SELECT * FROM ${table} WHERE tenant_id = pm_tenant()`)
  const info = db.prepare(`PRAGMA table_info(${table})`).all()
  const columns = info.map(c => c.name)
  const pks = info.filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk).map(c => c.name)
  const identity = pks.length
    ? pks.map(c => `${quote(c)} = OLD.${quote(c)}`).join(' AND ')
    : 'rowid = OLD.rowid'
  const where = `${identity} AND tenant_id = pm_tenant()`
  const sets = columns.map(c => `${quote(c)} = NEW.${quote(c)}`).join(', ')
  db.exec(`CREATE TRIGGER ${view}_upd INSTEAD OF UPDATE ON ${view} BEGIN
    UPDATE ${table} SET ${sets} WHERE ${where};
  END`)
  db.exec(`CREATE TRIGGER ${view}_del INSTEAD OF DELETE ON ${view} BEGIN
    DELETE FROM ${table} WHERE ${where};
  END`)
}

/** 识别仍在用演示密码的账号：仅用于提示/强制改密，不改变密码本身 */
function markDemoPasswords() {
  const isProd = process.env.NODE_ENV === 'production'
  const demo = [
    ['admin', 'admin123', true],
    ['manager', '123456', false],
    ['zhangsan', '123456', false],
    ['lisi', '123456', false],
    ['wangwu', '123456', false],
    ['zhaoliu', '123456', false]
  ]
  for (const [username, pwd, force] of demo) {
    const u = db.prepare('SELECT * FROM users WHERE tenant_id = 1 AND username = ?').get(username)
    if (!u) continue
    if (verifyPassword(pwd, u.salt, u.password_hash)) {
      db.prepare('UPDATE users SET is_demo_password = 1, must_change_password = MAX(must_change_password, ?) WHERE id = ?')
        .run(isProd && force ? 1 : 0, u.id)
    }
  }
}
markDemoPasswords()

/**
 * daily_logs 旧结构唯一键为 (task_id, date)，多人协作同一任务时会互相覆盖；
 * 新结构改为 (task_id, user_id, date)，每人每天一条。
 */
function needsLogsRebuild() {
  const cols = db.prepare('PRAGMA table_info(daily_logs)').all().map(c => c.name)
  if (!cols.includes('hours')) return true
  const uniques = db.prepare('PRAGMA index_list(daily_logs)').all().filter(i => i.unique)
  for (const idx of uniques) {
    const keys = db.prepare(`PRAGMA index_info(${idx.name})`).all().map(c => c.name)
    if (keys.length === 3 && keys[0] === 'task_id' && keys[1] === 'user_id' && keys[2] === 'date') return false
  }
  return true
}

if (needsLogsRebuild()) {
  db.exec(`
    CREATE TABLE daily_logs_new (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id  INTEGER NOT NULL DEFAULT 1,
      task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
      date       TEXT NOT NULL,
      progress   INTEGER NOT NULL DEFAULT 0,
      hours      REAL NOT NULL DEFAULT 0,
      note       TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      UNIQUE (task_id, user_id, date)
    );
    INSERT INTO daily_logs_new (id, tenant_id, task_id, user_id, date, progress, note, created_at)
      SELECT id, tenant_id, task_id, user_id, date, progress, note, created_at FROM daily_logs;
    DROP TABLE daily_logs;
    ALTER TABLE daily_logs_new RENAME TO daily_logs;
    CREATE INDEX IF NOT EXISTS idx_logs_date ON daily_logs(date);
    CREATE INDEX IF NOT EXISTS idx_logs_task ON daily_logs(task_id);
  `)
}

/**
 * 历史数据迁移：把旧的百分比进度换算为工时。
 *  - 预估工时 = 工期天数 × 8h × 参与人数（至少 1 人）
 *  - 按历史日志的进度差分，反推每条日志的投入工时；最后补齐到当前累计
 */
function backfillWorkload() {
  const tasks = db.prepare('SELECT * FROM tasks').all()
  const headcount = db.prepare(`
    SELECT COUNT(DISTINCT uid) c FROM (
      SELECT owner_id uid FROM tasks WHERE id = ? AND owner_id IS NOT NULL
      UNION
      SELECT user_id FROM task_members WHERE task_id = ?
    )
  `)
  const logsStmt = db.prepare('SELECT id, progress FROM daily_logs WHERE task_id = ? ORDER BY date, id')
  const updHours = db.prepare('UPDATE daily_logs SET hours = ? WHERE id = ?')
  const insertLog = db.prepare('INSERT INTO daily_logs (tenant_id, task_id, user_id, date, progress, hours, note) VALUES (?,?,?,?,?,?,?)')

  for (const t of tasks) {
    const people = Math.max(1, headcount.get(t.id, t.id).c)
    const estimate = Math.max(HOURS_PER_DAY, durationDays(t.start_date, t.end_date) * HOURS_PER_DAY * people)
    db.prepare('UPDATE tasks SET estimate_hours = ? WHERE id = ?').run(estimate, t.id)

    const logs = logsStmt.all(t.id)
    const target = (t.progress / 100) * estimate
    let prev = 0
    let total = 0
    const rows = []
    for (const l of logs) {
      const p = (l.progress / 100) * estimate
      const h = Math.max(0, Math.round((p - prev) * 10) / 10)
      rows.push({ id: l.id, hours: h })
      prev = p
      total += h
    }
    const deficit = Math.round((target - total) * 10) / 10
    rows.forEach(r => updHours.run(r.hours, r.id))
    if (deficit > 0.05) {
      if (rows.length) updHours.run(Math.round((rows[rows.length - 1].hours + deficit) * 10) / 10, rows[rows.length - 1].id)
      else insertLog.run(t.tenant_id || 1, t.id, t.owner_id, today(), t.progress, Math.round(target * 10) / 10, '历史进度迁移')
    }
  }
}

if (addedEstimate || addedHours) backfillWorkload()

/**
 * 把旧的任务附件迁移为统一的文档模型：
 * 每条附件 → 1 个文档 + 1 个 v1 版本；通过 task_attachments.document_id 防重复迁移。
 */
function migrateAttachmentsToDocuments() {
  const rows = db.prepare(`
    SELECT a.*, t.project_id FROM task_attachments a
    JOIN tasks t ON t.id = a.task_id
    WHERE a.document_id IS NULL
  `).all()
  for (const a of rows) {
    const tid = a.tenant_id || 1
    const doc = db.prepare(`
      INSERT INTO documents (tenant_id, project_id, task_id, title, category, doc_type, owner_id, created_by, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `).run(tid, a.project_id, a.task_id, a.name, 'task-attachment', 'file', a.user_id, a.user_id, a.created_at, a.created_at)
    const version = db.prepare(`
      INSERT INTO document_versions (tenant_id, document_id, version, file_name, stored_name, size, mime, change_note, uploaded_by, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `).run(tid, doc.lastInsertRowid, 1, a.name, a.stored, a.size, a.mime || '', '历史任务附件迁移', a.user_id, a.created_at)
    db.prepare('UPDATE documents SET current_version_id = ? WHERE id = ?').run(version.lastInsertRowid, doc.lastInsertRowid)
    db.prepare('UPDATE task_attachments SET document_id = ? WHERE id = ?').run(doc.lastInsertRowid, a.id)
  }
}

migrateAttachmentsToDocuments()

/* 业务层统一走租户视图；raw 仅用于平台级/迁移SQL */
const basePrepare = db.prepare.bind(db)
const baseExec = db.exec.bind(db)
db.prepare = sql => basePrepare(tenantSql(sql, VIEW_MAP))
db.exec = sql => baseExec(tenantSql(sql, VIEW_MAP))
db.raw = { prepare: basePrepare, exec: baseExec, transaction: db.transaction.bind(db) }
db.tenantTables = TENANT_TABLES
db.withTenant = withTenant

// 平台账号不属于任何企业，必须在租户 SQL 包装完成后用 raw 连接初始化
ensurePlatformAdmin()

export default db
