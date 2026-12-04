import { createApp } from 'vue'
import ElementPlus from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import 'element-plus/dist/index.css'
import * as Icons from '@element-plus/icons-vue'
import dayjs from 'dayjs'

import './styles.css'
import { isMobile } from './device.js'
import { isPlatformEntry, useTenantManifest, consumeAuthHandoff } from './entry.js'
import { setAuth } from './api.js'

useTenantManifest()

// app 门户登录成功后的一次性登录态交接：写入 localStorage 并清除 URL fragment
const handoff = consumeAuthHandoff()
if (handoff) setAuth(handoff.token, handoff.user)

async function boot() {
  let appMod, routerMod
  if (isPlatformEntry) {
    // 平台超级后台：独立账号、独立界面，只包含企业授权，不含项目/任务功能
    ;[appMod, routerMod] = await Promise.all([
      import('./platform/AppPlatform.vue'),
      import('./platform/router.js')
    ])
  } else if (isMobile.value) {
    document.body.classList.add('mobile-mode')
    ;[appMod, routerMod] = await Promise.all([
      import('./mobile/AppMobile.vue'),
      import('./router.mobile.js'),
      import('./mobile/mobile.css')
    ])
  } else {
    ;[appMod, routerMod] = await Promise.all([
      import('./App.vue'),
      import('./router.js')
    ])
  }

  const app = createApp(appMod.default)
  app.use(ElementPlus, { locale: zhCn })
  for (const [name, comp] of Object.entries(Icons)) app.component(name, comp)
  app.use(routerMod.default)

  app.config.globalProperties.$dayjs = dayjs
  app.config.globalProperties.$fmt = v => (v ? dayjs(v).format('YYYY-MM-DD') : '-')

  app.mount('#app')

  // PWA：生产环境注册 Service Worker（开发环境不注册，避免缓存干扰热更新）
  // boot 为异步，load 可能已触发，需兼容两种时机
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    const register = () => navigator.serviceWorker.register('/sw.js').catch(() => { /* 不支持或被浏览器策略禁用时忽略 */ })
    if (document.readyState === 'complete') register()
    else window.addEventListener('load', register, { once: true })
  }
}

boot()
