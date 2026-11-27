import { createRouter, createWebHistory } from 'vue-router'
import { getPlatformToken } from './api.js'

const routes = [
  { path: '/platform/login', name: 'platform-login', component: () => import('./views/PlatformLogin.vue'), meta: { bare: true } },
  { path: '/platform', name: 'platform-home', component: () => import('./views/TenantManagement.vue') },
  { path: '/platform/stats', name: 'platform-stats', component: () => import('./views/PlatformStats.vue') },
  { path: '/platform/audit', name: 'platform-audit', component: () => import('./views/AuditLogs.vue') },
  { path: '/:pathMatch(.*)*', redirect: '/platform' }
]

const router = createRouter({
  history: createWebHistory('/'),
  routes
})

router.beforeEach(to => {
  const hasToken = !!getPlatformToken()
  if (to.name !== 'platform-login' && !hasToken) return { name: 'platform-login' }
  if (to.name === 'platform-login' && hasToken) return { name: 'platform-home' }
  return true
})

export default router
