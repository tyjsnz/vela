import crypto from 'node:crypto'

/**
 * API Key 等敏感配置的对称加密（AES-256-GCM）
 * 主密钥来自 AI_SECRET_KEY；未配置时由 JWT_SECRET 派生（仅便于开发）。
 * 更换主密钥后旧密文无法解密，需要在管理端重新填写 API Key。
 */
function masterKey() {
  const raw = process.env.AI_SECRET_KEY || process.env.JWT_SECRET || 'vela-dev-secret-change-me'
  if (process.env.AI_SECRET_KEY) return crypto.createHash('sha256').update(raw).digest()
  return crypto.scryptSync(raw, 'pm-ai-settings-v1', 32)
}

export function encryptSecret(plain) {
  if (!plain) return ''
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey(), iv)
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return [iv.toString('base64'), tag.toString('base64'), enc.toString('base64')].join('.')
}

export function decryptSecret(payload) {
  if (!payload) return ''
  try {
    const [ivB64, tagB64, dataB64] = String(payload).split('.')
    if (!ivB64 || !tagB64 || !dataB64) return ''
    const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey(), Buffer.from(ivB64, 'base64'))
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'))
    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8')
  } catch {
    return ''
  }
}

export function maskSecret(secret) {
  const s = String(secret || '')
  if (!s) return ''
  if (s.length <= 8) return '****'
  return `${s.slice(0, 3)}****${s.slice(-4)}`
}
