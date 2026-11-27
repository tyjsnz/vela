import crypto from 'node:crypto'

/**
 * 自研 SVG 图形验证码（无第三方依赖）
 * - 4 位字符，排除易混淆字符
 * - 3 分钟有效、一次性、最多尝试 3 次
 */
const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const TTL_MS = 3 * 60 * 1000
const MAX_TRIES = 3
const store = new Map()

export function captchaEnabled() {
  if (process.env.LOGIN_CAPTCHA === '0') return false
  if (process.env.LOGIN_CAPTCHA === '1') return true
  return process.env.NODE_ENV === 'production'
}

function svgFor(code) {
  const w = 128, h = 44
  const colors = ['#2f6bff', '#1f2d3d', '#c0453f', '#2f8f6b', '#7a4fbf']
  const rand = (a, b) => a + Math.random() * (b - a)
  const paths = []
  for (let i = 0; i < 5; i++) {
    const x1 = rand(0, w), y1 = rand(0, h), x2 = rand(0, w), y2 = rand(0, h)
    paths.push(`<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${colors[i % colors.length]}" stroke-opacity="0.16" stroke-width="1.2"/>`)
  }
  for (let i = 0; i < 18; i++) {
    paths.push(`<circle cx="${rand(2, w - 2).toFixed(1)}" cy="${rand(2, h - 2).toFixed(1)}" r="${rand(0.5, 1.4).toFixed(1)}" fill="${colors[i % colors.length]}" fill-opacity="0.14"/>`)
  }
  const chars = code.split('').map((ch, i) => {
    const x = 18 + i * 26
    const y = 30 + rand(-3, 3)
    const rot = rand(-16, 16).toFixed(1)
    const color = colors[(i + code.charCodeAt(i)) % colors.length]
    return `<text x="${x}" y="${y}" transform="rotate(${rot} ${x} ${y})" font-family="Arial,Helvetica,sans-serif" font-size="${rand(25, 29).toFixed(1)}" font-weight="700" fill="${color}">${ch}</text>`
  }).join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="#f6f9ff" rx="8"/>${paths.join('')}${chars}</svg>`
}

const sha256 = s => crypto.createHash('sha256').update(s).digest('hex')

export function createCaptcha() {
  const code = Array.from({ length: 4 }, () => CHARS[crypto.randomInt(0, CHARS.length)]).join('')
  const id = crypto.randomUUID()
  store.set(id, { hash: sha256(code.toLowerCase()), expires: Date.now() + TTL_MS, tries: 0 })
  const svg = svgFor(code)
  return {
    id,
    image: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'),
    expiresIn: Math.floor(TTL_MS / 1000),
    // 仅本地/测试环境可开启，方便自动化测试；生产环境不会返回
    ...(process.env.CAPTCHA_DEBUG === '1' && process.env.NODE_ENV !== 'production' ? { debugCode: code } : {})
  }
}

export function verifyCaptcha(id, code) {
  if (!id || !code) return false
  const item = store.get(String(id))
  if (!item) return false
  if (item.expires < Date.now() || item.tries >= MAX_TRIES) {
    store.delete(String(id))
    return false
  }
  const a = Buffer.from(item.hash)
  const b = Buffer.from(sha256(String(code).trim().toLowerCase()))
  const ok = a.length === b.length && crypto.timingSafeEqual(a, b)
  if (ok) store.delete(String(id))
  else item.tries += 1
  return ok
}

/** 定期清理过期验证码 */
setInterval(() => {
  const now = Date.now()
  for (const [id, item] of store) {
    if (item.expires < now || item.tries >= MAX_TRIES) store.delete(id)
  }
}, 60 * 1000).unref()

export function captchaStats() {
  return store.size
}
