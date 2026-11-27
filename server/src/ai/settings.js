import { encryptSecret, decryptSecret, maskSecret } from '../secret.js'

export const AI_DEFAULTS = {
  enabled: false,
  model: 'deepseek-chat',
  base_url: 'https://api.deepseek.com',
  daily_limit: 10,
  anonymize: true,
  include_cost: false
}

const ALLOWED_MODELS = ['deepseek-chat', 'deepseek-reasoner']

/** 读取 AI 配置（绝不返回明文 Key） */
export function readAiSettings(db) {
  const rows = db.prepare('SELECT key, value FROM app_settings').all()
  const map = Object.fromEntries(rows.map(r => [r.key, r.value]))
  const enc = map.ai_api_key_enc || ''
  const key = enc ? decryptSecret(enc) : ''
  return {
    enabled: map.ai_enabled === '1',
    model: ALLOWED_MODELS.includes(map.ai_model) ? map.ai_model : AI_DEFAULTS.model,
    base_url: map.ai_base_url || AI_DEFAULTS.base_url,
    daily_limit: Math.min(100, Math.max(1, Number(map.ai_daily_limit) || AI_DEFAULTS.daily_limit)),
    anonymize: map.ai_anonymize !== '0',
    include_cost: map.ai_include_cost === '1',
    has_key: !!key,
    key_mask: key ? maskSecret(key) : '',
    models: ALLOWED_MODELS
  }
}

export function getAiKey(db) {
  const enc = db.prepare("SELECT value FROM app_settings WHERE key = 'ai_api_key_enc'").get()?.value || ''
  return enc ? decryptSecret(enc) : ''
}

function put(db, key, value, userId) {
  db.prepare(`
    INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, datetime('now','localtime'))
    ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at
  `).run(key, String(value), userId ?? null)
}

/** 保存配置；api_key 为空表示不修改，clear_key=true 表示删除 */
export function saveAiSettings(db, patch, userId) {
  if (patch.enabled !== undefined) put(db, 'ai_enabled', patch.enabled ? '1' : '0', userId)
  if (patch.model !== undefined) {
    if (!ALLOWED_MODELS.includes(patch.model)) throw new Error('不支持的模型')
    put(db, 'ai_model', patch.model, userId)
  }
  if (patch.base_url !== undefined) {
    const url = String(patch.base_url || '').trim().replace(/\/+$/, '')
    if (!/^https?:\/\/[^\s]+$/i.test(url)) throw new Error('API 地址格式不正确')
    if (process.env.NODE_ENV === 'production' && !url.startsWith('https://')) throw new Error('生产环境请使用 HTTPS 地址')
    put(db, 'ai_base_url', url, userId)
  }
  if (patch.daily_limit !== undefined) {
    const n = Number(patch.daily_limit)
    if (!Number.isInteger(n) || n < 1 || n > 100) throw new Error('每日次数需为 1–100 的整数')
    put(db, 'ai_daily_limit', n, userId)
  }
  if (patch.anonymize !== undefined) put(db, 'ai_anonymize', patch.anonymize ? '1' : '0', userId)
  if (patch.include_cost !== undefined) put(db, 'ai_include_cost', patch.include_cost ? '1' : '0', userId)
  if (patch.clear_key) put(db, 'ai_api_key_enc', '', userId)
  else if (patch.api_key !== undefined && String(patch.api_key).trim()) {
    put(db, 'ai_api_key_enc', encryptSecret(String(patch.api_key).trim()), userId)
  }
  return readAiSettings(db)
}
