import { ref } from 'vue'

const uaMobile = typeof navigator !== 'undefined' &&
  /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent)
const mq = typeof window !== 'undefined' && window.matchMedia
  ? window.matchMedia('(max-width: 768px)')
  : null

/** 移动端标记：UA 命中或窄屏即使用移动界面 */
export const isMobile = ref(uaMobile || (mq?.matches ?? false))

if (mq?.addEventListener) {
  mq.addEventListener('change', e => {
    const next = uaMobile || e.matches
    if (next !== isMobile.value) location.reload()
  })
}
