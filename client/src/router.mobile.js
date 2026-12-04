import { createRouter, createWebHistory } from 'vue-router'
import { getToken, getStoredUser, clearAuth } from './api.js'
import { routerBase, tenantCode, isAppPortal } from './entry.js'

const routes = [
  { path: '/login', name: 'login', component: () => import('./mobile/views/Login.vue'), meta: { bare: true } },
  { path: '/', name: 'projects', component: () => import('./mobile/views/Projects.vue') },
  { path: '/project/:id', name: 'project', component: () => import('./mobile/views/ProjectDetail.vue') },
  { path: '/workbench', name: 'workbench', component: () => import('./mobile/views/Workbench.vue') },
  { path: '/my-tasks', name: 'my-tasks', component: () => import('./mobile/views/MyTasks.vue') },
  { path: '/notifications', name: 'notifications', component: () => import('./mobile/views/Notifications.vue') },
  { path: '/me', name: 'me', component: () => import('./mobile/views/Me.vue') },
  { path: '/help', name: 'help', component: () => import('./views/Help.vue') },
  { path: '/:pathMatch(.*)*', redirect: '/' }
]

const router = createRouter({
  history: createWebHistory(routerBase),
  routes
})

router.beforeEach(to => {
  let hasToken = !!getToken()
  if (hasToken) {
    const user = getStoredUser()
    if (!isAppPortal && user?.tenant_code && user.tenant_code !== tenantCode) {
      clearAuth()
      hasToken = false
      if (to.name !== 'login') return { name: 'login' }
    }
  }
  if (to.name !== 'login' && !hasToken) return { name: 'login' }
  if (to.name === 'login' && hasToken) return { name: 'projects' }
  return true
})

export default router
