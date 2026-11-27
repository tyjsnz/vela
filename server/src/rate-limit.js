/**
 * 进程内限流器（单实例部署足够；重启后计数清空）
 */
export function createRateLimiter({ windowMs = 10 * 60 * 1000, max = 5, lockMs = 10 * 60 * 1000 } = {}) {
  const map = new Map()

  function prune(key, now) {
    const item = map.get(key)
    if (!item) return null
    if (item.lockedUntil && item.lockedUntil > now) return item
    if (item.lockedUntil && item.lockedUntil <= now) {
      map.delete(key)
      return null
    }
    item.fails = item.fails.filter(t => now - t < windowMs)
    if (!item.fails.length) map.delete(key)
    return map.get(key) || null
  }

  const limiter = {
    check(key) {
      const now = Date.now()
      const item = prune(key, now)
      if (item?.lockedUntil && item.lockedUntil > now) {
        return { limited: true, retryAfter: Math.ceil((item.lockedUntil - now) / 1000) }
      }
      return { limited: false, retryAfter: 0 }
    },
    fail(key) {
      const now = Date.now()
      const item = prune(key, now) || { fails: [], lockedUntil: 0 }
      item.fails.push(now)
      if (item.fails.length >= max) {
        item.lockedUntil = now + lockMs
        item.fails = []
      }
      map.set(key, item)
      return limiter.check(key)
    },
    reset(key) {
      map.delete(key)
    },
    size() {
      return map.size
    }
  }

  const timer = setInterval(() => {
    const now = Date.now()
    for (const key of [...map.keys()]) prune(key, now)
  }, 60 * 1000)
  timer.unref()

  return limiter
}
