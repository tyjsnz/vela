import { today } from './utils.js'
import { deleteUpload } from './uploads.js'
import { currentTenantId } from './tenant.js'

export function getTrashSettings(db) {
  const rows = db.prepare("SELECT key, value FROM app_settings WHERE key IN ('trash_retention_days','trash_auto_purge')").all()
  const map = Object.fromEntries(rows.map(r => [r.key, r.value]))
  const days = Number(map.trash_retention_days)
  return {
    retention_days: Number.isInteger(days) && days >= 1 && days <= 365 ? days : 30,
    auto_purge: map.trash_auto_purge !== '0'
  }
}

export function saveTrashSettings(db, patch, userId) {
  const put = (key, value) => db.prepare(`
    INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, datetime('now','localtime'))
    ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at
  `).run(key, value, userId ?? null)
  if (patch.retention_days !== undefined) {
    const n = Number(patch.retention_days)
    if (!Number.isInteger(n) || n < 1 || n > 365) throw new Error('保留天数需为 1–365 的整数')
    put('trash_retention_days', String(n))
  }
  if (patch.auto_purge !== undefined) put('trash_auto_purge', patch.auto_purge ? '1' : '0')
  return getTrashSettings(db)
}

function ageDays(deletedAt) {
  if (!deletedAt) return 0
  const d = new Date(String(deletedAt).replace(' ', 'T'))
  return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000))
}

export function listTrash(db) {
  const { retention_days } = getTrashSettings(db)
  const rows = db.prepare(`
    SELECT p.*, o.name owner_name, o.color owner_color, d.name deleted_by_name
    FROM projects p
    LEFT JOIN users o ON o.id = p.owner_id
    LEFT JOIN users d ON d.id = p.deleted_by
    WHERE p.deleted_at IS NOT NULL
    ORDER BY p.deleted_at DESC, p.id DESC
  `).all()
  return rows.map(p => {
    const age = ageDays(p.deleted_at)
    const tasks = db.prepare('SELECT COUNT(*) c FROM tasks WHERE project_id = ?').get(p.id).c
    const docs = db.prepare('SELECT COUNT(*) c FROM documents WHERE project_id = ?').get(p.id).c
    return {
      ...p,
      tasks,
      documents: docs,
      remaining_days: Math.max(0, retention_days - age),
      age_days: age,
      expired: age >= retention_days
    }
  })
}

function collectFiles(db, projectIds) {
  if (!projectIds.length) return []
  const ph = projectIds.map(() => '?').join(',')
  const files = []
  db.prepare(`
    SELECT v.stored_name name FROM document_versions v
    JOIN documents d ON d.id = v.document_id
    WHERE d.project_id IN (${ph}) AND v.stored_name IS NOT NULL
  `).all(...projectIds).forEach(r => files.push(r.name))
  db.prepare(`
    SELECT a.stored name FROM task_attachments a JOIN tasks t ON t.id = a.task_id
    WHERE t.project_id IN (${ph})
  `).all(...projectIds).forEach(r => files.push(r.name))
  return [...new Set(files.filter(Boolean))]
}

function removeFiles(files) {
  const tenantId = currentTenantId()
  for (const name of files) deleteUpload(name, tenantId)
}

function purgeProjectIds(db, ids) {
  if (!ids.length) return 0
  const files = collectFiles(db, ids)
  const tx = db.transaction(() => {
    const stmt = db.prepare('DELETE FROM projects WHERE id = ?')
    ids.forEach(id => stmt.run(id))
  })
  tx()
  removeFiles(files)
  return ids.length
}

export function restoreProject(db, id) {
  const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
  if (!p || !p.deleted_at) return null
  db.prepare('UPDATE projects SET deleted_at = NULL, deleted_by = NULL, updated_at = datetime(\'now\',\'localtime\') WHERE id = ?').run(id)
  return db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
}

export function purgeOne(db, id) {
  const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
  if (!p || !p.deleted_at) return false
  purgeProjectIds(db, [id])
  return true
}

export function purgeAll(db) {
  const ids = db.prepare('SELECT id FROM projects WHERE deleted_at IS NOT NULL').all().map(r => r.id)
  purgeProjectIds(db, ids)
  return ids.length
}

/** 删除超过保留期的回收站项目 */
export function purgeExpired(db, { scheduled = false } = {}) {
  const settings = getTrashSettings(db)
  if (scheduled && !settings.auto_purge) return { skipped: true, count: 0 }
  if (scheduled) {
    const date = today()
    const info = db.prepare('INSERT OR IGNORE INTO job_runs (job, run_date, target_key) VALUES (?,?,?)')
      .run('trash_purge', date, 'expired')
    if (!info.changes) return { skipped: true, count: 0 }
  }
  const rows = db.prepare(`
    SELECT id FROM projects
    WHERE deleted_at IS NOT NULL
      AND deleted_at <= datetime('now','localtime', ?)
  `).all(`-${settings.retention_days} days`)
  purgeProjectIds(db, rows.map(r => r.id))
  return { skipped: false, count: rows.length, retention_days: settings.retention_days }
}

/** 系统初始化：mode=trash 移入回收站；mode=purge 彻底清空业务数据（保留账号与系统设置） */
export function initSystem(db, mode, userId) {
  if (mode === 'trash') {
    const rows = db.prepare('SELECT id FROM projects WHERE deleted_at IS NULL').all()
    const stmt = db.prepare("UPDATE projects SET deleted_at = datetime('now','localtime'), deleted_by = ?, updated_at = datetime('now','localtime') WHERE id = ?")
    const tx = db.transaction(() => rows.forEach(r => stmt.run(userId, r.id)))
    tx()
    return { mode, count: rows.length }
  }
  if (mode === 'purge') {
    // 仅清理本企业项目关联的文件，避免影响其他企业
    const files = collectFiles(db, db.prepare('SELECT id FROM projects').all().map(r => r.id))
    const tx = db.transaction(() => {
      db.exec(`
        DELETE FROM project_templates;
        DELETE FROM ai_analyses;
        DELETE FROM notifications;
        DELETE FROM activities;
        DELETE FROM job_runs;
        DELETE FROM projects;
      `)
    })
    tx()
    removeFiles(files)
    return { mode, count: 0 }
  }
  throw new Error('初始化模式不合法')
}

export function trashCounts(db) {
  return {
    active: db.prepare('SELECT COUNT(*) c FROM projects WHERE deleted_at IS NULL').get().c,
    trash: db.prepare('SELECT COUNT(*) c FROM projects WHERE deleted_at IS NOT NULL').get().c
  }
}
