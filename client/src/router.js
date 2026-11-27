import { createRouter, createWebHistory } from 'vue-router'
import { getToken, getStoredUser, clearAuth } from './api.js'
import { routerBase, tenantCode } from './entry.js'

const routes = [
  { path: '/login', name: 'login', component: () => import('./views/Login.vue'), meta: { bare: true } },
  { path: '/', name: 'projects', component: () => import('./views/ProjectList.vue') },
  { path: '/project/:id', name: 'project', component: () => import('./views/ProjectDetail.vue') },
  { path: '/workbench', name: 'workbench', component: () => import('./views/Workbench.vue') },
  { path: '/my-tasks', name: 'my-tasks', component: () => import('./views/MyTasks.vue') },
  { path: '/daily', name: 'daily', component: () => import('./views/DailySummary.vue') },
  { path: '/capacity', name: 'capacity', component: () => import('./views/ResourceCapacity.vue') },
  { path: '/pmo', name: 'pmo', component: () => import('./views/PmoDashboard.vue') },
  { path: '/requirements', name: 'requirement-pool', component: () => import('./views/RequirementPool.vue') },
  { path: '/members', name: 'members', component: () => import('./views/Members.vue') },
  { path: '/settings', name: 'settings', component: () => import('./views/SystemSettings.vue') },
  { path: '/mcp-tokens', name: 'mcp-tokens', component: () => import('./views/McpTokens.vue') },
  { path: '/recycle-bin', name: 'recycle-bin', component: () => import('./views/RecycleBin.vue') },
  { path: '/audit', name: 'audit', component: () => import('./views/AuditLog.vue') },
  { path: '/help', name: 'help', component: () => import('./views/Help.vue') },
  { path: '/:pathMatch(.*)*', redirect: '/' }
]

const router = createRouter({
  history: createWebHistory(routerBase),
  routes
})

router.beforeEach(to => {
  let hasToken = !!getToken()
  // 令牌属于登录时锁定的企业；换入口前缀必须重新登录，避免企业上下文错乱
  if (hasToken) {
    const user = getStoredUser()
    if (user?.tenant_code && user.tenant_code !== tenantCode) {
      clearAuth()
      hasToken = false
      if (to.name !== 'login') return { name: 'login' }
    }
  }
  if (to.name !== 'login' && !hasToken) return { name: 'login' }
  if (to.name === 'login' && hasToken) return { name: 'projects' }
  const user = getStoredUser()
  if (['audit', 'settings', 'recycle-bin'].includes(to.name) && user?.role !== 'admin') return { name: 'projects' }
  if (['pmo', 'requirement-pool'].includes(to.name) && !['admin', 'manager'].includes(user?.role)) return { name: 'projects' }
  return true
})

export default router
