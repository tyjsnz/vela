import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { currentTenantId } from './tenant.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const UPLOAD_DIR = path.resolve(__dirname, '../uploads')
fs.mkdirSync(UPLOAD_DIR, { recursive: true })

/** 每个企业独立上传目录，避免物理文件跨企业串用 */
export function uploadDir(tenantId = currentTenantId()) {
  const dir = path.join(UPLOAD_DIR, String(Number(tenantId) || 1))
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function safeName(stored) {
  const name = String(stored ?? '')
  if (!name || name.includes('/') || name.includes('\\') || name === '.' || name === '..') return null
  return name
}

/** 解析文件绝对路径；兼容存量默认企业放在根目录的文件 */
export function uploadPath(stored, tenantId = currentTenantId()) {
  const name = safeName(stored)
  if (!name) return null
  const own = path.join(uploadDir(tenantId), name)
  if (fs.existsSync(own)) return own
  if (Number(tenantId) === 1) {
    const legacy = path.join(UPLOAD_DIR, name)
    if (fs.existsSync(legacy)) return legacy
  }
  return own
}

export function deleteUpload(stored, tenantId = currentTenantId()) {
  const name = safeName(stored)
  if (!name) return
  const paths = [path.join(uploadDir(tenantId), name)]
  if (Number(tenantId) === 1) paths.push(path.join(UPLOAD_DIR, name))
  for (const file of new Set(paths)) {
    try { fs.unlinkSync(file) } catch { /* 文件已不在 */ }
  }
}
