<script setup>
import { computed, ref, onMounted, onBeforeUnmount, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { store, logout, isManager, isAdmin, updateUser } from './store.js'
import { put, post } from './api.js'
import { loginPath } from './entry.js'
import {
  desktopNotificationsSupported, notificationPermission as getNotifyPermission,
  isNotifyEnabled, enableNotifications, disableNotifications,
  notifyPromptHidden, hideNotifyPrompt, showNativeNotification
} from './notify.js'
import NotificationBell from './components/NotificationBell.vue'
import GlobalSearch from './components/GlobalSearch.vue'
import NotificationWatcher from './components/NotificationWatcher.vue'

const route = useRoute()
const router = useRouter()
const bare = computed(() => route.meta.bare)

const menus = computed(() => {
  const list = [
    { path: '/', icon: 'FolderOpened', label: '项目总览' },
    { path: '/workbench', icon: 'Monitor', label: '工作台' },
    { path: '/my-tasks', icon: 'Tickets', label: '我的任务' },
    { path: '/daily', icon: 'Calendar', label: '每日汇总' }
  ]
  if (isManager()) list.push({ path: '/capacity', icon: 'DataAnalysis', label: '资源负载' })
  if (isManager()) list.push({ path: '/pmo', icon: 'DataLine', label: 'PMO 看板' })
  if (isManager()) list.push({ path: '/requirements', icon: 'Tickets', label: '需求池' })
  list.push({ path: '/mcp-tokens', icon: 'Connection', label: 'MCP 令牌' })
  if (isAdmin()) list.push({ path: '/members', icon: 'User', label: '成员管理' })
  if (isAdmin()) list.push({ path: '/settings', icon: 'Setting', label: '系统设置' })
  if (isAdmin()) list.push({ path: '/recycle-bin', icon: 'Delete', label: '回收站' })
  if (isAdmin()) list.push({ path: '/audit', icon: 'DocumentChecked', label: '操作审计' })
  list.push({ path: '/help', icon: 'QuestionFilled', label: '使用文档' })
  return list
})

const pageTitle = computed(() => {
  const m = menus.value.find(x => x.path === route.path)
  if (m) return m.label
  if (route.name === 'project') return '项目详情'
  return '项目管理系统'
})

/* ---------- 个人资料 / 修改密码 ---------- */
/* ---------- 强制修改初始密码 / 演示密码提示 ---------- */
const forceForm = ref({ oldPassword: '', newPassword: '', confirm: '' })
const forcing = ref(false)
const demoBanner = ref(false)
const searchOpen = ref(false)
const notifySupported = ref(desktopNotificationsSupported())
const notifyOn = ref(false)
const notifyPermission = ref(getNotifyPermission())
const notifyBanner = ref(false)
const installPrompt = ref(null)
const installedApp = ref(false)
const isStandalone = ref(typeof window !== 'undefined' && (window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true))
const forcePwdOpen = computed(() => !!store.user?.must_change_password)
const profileOpen = ref(false)
const profileTab = ref('profile')
const profileForm = ref({ name: '', title: '', color: '#409EFF' })
const pwdForm = ref({ oldPassword: '', newPassword: '', confirm: '' })
const savingProfile = ref(false)
const savingPwd = ref(false)

function syncNotifyState() {
  notifyPermission.value = getNotifyPermission()
  notifyOn.value = isNotifyEnabled(store.user?.id)
  notifyBanner.value = !!store.user?.id && notifySupported.value &&
    !['denied', 'unsupported'].includes(notifyPermission.value) && !notifyOn.value &&
    !notifyPromptHidden(store.user.id)
}

async function toggleNotify(value) {
  if (!store.user?.id) return
  if (!value) {
    disableNotifications(store.user.id)
    notifyOn.value = false
    return
  }
  const permission = await enableNotifications(store.user.id)
  notifyPermission.value = permission
  if (permission === 'granted') {
    notifyOn.value = true
    notifyBanner.value = false
    ElMessage.success('桌面通知已开启')
  } else {
    notifyOn.value = false
    ElMessage.warning(permission === 'denied' ? '浏览器已拒绝通知权限，请在浏览器设置中允许后重试' : '未获得通知权限')
  }
}

function dismissNotifyBanner() {
  if (store.user?.id) hideNotifyPrompt(store.user.id)
  notifyBanner.value = false
}

async function sendTestNotification() {
  if (!notifyOn.value) return ElMessage.warning('请先开启桌面通知')
  const n = showNativeNotification({ id: 'test-' + Date.now(), type: 'remind', message: '桌面通知已开启，之后会在这里收到项目提醒。' })
  if (!n) ElMessage.warning('通知发送失败，请检查浏览器权限')
  else ElMessage.success('已发送测试通知')
}

async function installPwa() {
  if (installedApp.value || isStandalone.value) return ElMessage.info('当前已是安装应用模式')
  if (!installPrompt.value) {
    return ElMessage.info('请在浏览器地址栏右侧点击「安装」图标，或使用浏览器菜单「安装应用 / 添加到主屏幕」')
  }
  installPrompt.value.prompt()
  const { outcome } = await installPrompt.value.userChoice
  installPrompt.value = null
  if (outcome === 'accepted') {
    installedApp.value = true
    ElMessage.success('已开始安装')
  }
}

function openProfile() {
  profileForm.value = {
    name: store.user?.name || '',
    title: store.user?.title || '',
    color: store.user?.color || '#409EFF'
  }
  pwdForm.value = { oldPassword: '', newPassword: '', confirm: '' }
  profileTab.value = 'profile'
  syncNotifyState()
  profileOpen.value = true
}

async function saveProfile() {
  if (!profileForm.value.name.trim()) return ElMessage.warning('请输入姓名')
  savingProfile.value = true
  try {
    const res = await put('/auth/profile', profileForm.value)
    updateUser(res.user)
    ElMessage.success('个人资料已更新')
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    savingProfile.value = false
  }
}

async function changePassword() {
  const f = pwdForm.value
  if (!f.oldPassword) return ElMessage.warning('请输入原密码')
  if (!f.newPassword || f.newPassword.length < 8) return ElMessage.warning('新密码至少 8 位')
  if (!/[A-Za-z]/.test(f.newPassword) || !/[0-9]/.test(f.newPassword)) return ElMessage.warning('新密码必须同时包含字母和数字')
  if (f.newPassword !== f.confirm) return ElMessage.warning('两次输入的新密码不一致')
  savingPwd.value = true
  try {
    const res = await post('/auth/change-password', { oldPassword: f.oldPassword, newPassword: f.newPassword })
    ElMessage.success(res.message || '密码修改成功，请重新登录')
    // 改密后旧会话立即失效，统一回到登录页
    logout()
    location.href = loginPath
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    savingPwd.value = false
  }
}

async function submitForcePassword() {
  const f = forceForm.value
  if (!f.oldPassword) return ElMessage.warning('请输入原密码')
  if (!f.newPassword || f.newPassword.length < 8) return ElMessage.warning('新密码至少 8 位')
  if (!/[A-Za-z]/.test(f.newPassword) || !/[0-9]/.test(f.newPassword)) return ElMessage.warning('新密码必须同时包含字母和数字')
  if (f.newPassword !== f.confirm) return ElMessage.warning('两次输入的新密码不一致')
  forcing.value = true
  try {
    const res = await post('/auth/change-password', { oldPassword: f.oldPassword, newPassword: f.newPassword })
    ElMessage.success(res.message || '密码已修改，请重新登录')
    logout()
    location.href = loginPath
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    forcing.value = false
  }
}

function hideDemoBanner() {
  demoBanner.value = false
  sessionStorage.setItem('pm_demo_banner_hidden', '1')
}

function onGlobalKey(e) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    searchOpen.value = true
  }
}

onMounted(() => {
  demoBanner.value = !!store.user?.is_demo_password && sessionStorage.getItem('pm_demo_banner_hidden') !== '1'
  syncNotifyState()
  window.addEventListener('keydown', onGlobalKey)
  window.addEventListener('beforeinstallprompt', onBeforeInstall)
  window.addEventListener('appinstalled', onInstalled)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKey)
  window.removeEventListener('beforeinstallprompt', onBeforeInstall)
  window.removeEventListener('appinstalled', onInstalled)
})
function onBeforeInstall(e) {
  e.preventDefault()
  installPrompt.value = e
}
function onInstalled() {
  installedApp.value = true
  installPrompt.value = null
  ElMessage.success('已安装到桌面')
}
watch(() => store.user?.id, () => {
  demoBanner.value = !!store.user?.is_demo_password && sessionStorage.getItem('pm_demo_banner_hidden') !== '1'
  syncNotifyState()
})

function onCommand(c) {
  if (c === 'logout') onLogout()
  else if (c === 'profile') openProfile()
  else if (c === 'help') router.push('/help')
}

function onLogout() {
  logout()
  // 硬刷新回登录页，避免残留页面因 store.user 为 null 抛错导致登录页渲染失败
  location.href = loginPath
}
</script>

<template>
  <router-view v-if="bare" />
  <div v-else class="layout">
    <aside class="sidebar">
      <div class="logo"><span class="badge">项</span><span class="txt">项目管理</span></div>
      <nav class="menu">
        <router-link v-for="m in menus" :key="m.path" :to="m.path" :class="{ active: route.path === m.path }">
          <el-icon><component :is="m.icon" /></el-icon><span>{{ m.label }}</span>
        </router-link>
      </nav>
      <div class="foot">Vela v1.1</div>
    </aside>

    <div class="main">
      <header class="topbar">
        <div class="title-wrap">
          <div class="title">{{ pageTitle }}</div>
          <span v-if="store.user?.tenant_name" class="tenant-chip">{{ store.user.tenant_name }}</span>
        </div>
        <div class="right">
          <div class="search-trigger" @click="searchOpen = true" title="全局搜索（Ctrl/⌘ + K）">
            <el-icon><Search /></el-icon>
            <span>搜索</span>
            <kbd>⌘K</kbd>
          </div>
          <NotificationBell />
          <el-dropdown trigger="click" @command="onCommand">
            <span style="display:flex;align-items:center;gap:9px;cursor:pointer">
              <span class="avatar lg" :style="{ background: store.user?.color || '#409EFF' }">
                {{ (store.user?.name || '?').slice(0, 1) }}
              </span>
              <span>
                <div style="font-size:13px;font-weight:600;line-height:1.2">{{ store.user?.name }}</div>
                <div style="font-size:11px;color:var(--pm-text-2)">
                  {{ { admin: '管理员', manager: '项目经理', member: '成员' }[store.user?.role] || '' }}
                  <template v-if="store.user?.title"> · {{ store.user.title }}</template>
                </div>
              </span>
              <el-icon><ArrowDown /></el-icon>
            </span>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item disabled>{{ store.user?.username }}</el-dropdown-item>
                <el-dropdown-item v-if="store.user?.tenant_name" disabled>{{ store.user.tenant_name }}</el-dropdown-item>
                <el-dropdown-item command="profile">个人信息 / 修改密码</el-dropdown-item>
                <el-dropdown-item command="help">使用文档</el-dropdown-item>
                <el-dropdown-item divided command="logout">退出登录</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
      </header>
      <main class="content">
        <div v-if="demoBanner && !forcePwdOpen" class="demo-banner">
          <el-icon><WarningFilled /></el-icon>
          <span>当前账号仍在使用演示密码，存在安全风险，请尽快修改。</span>
          <el-button link type="primary" size="small" @click="openProfile">立即修改</el-button>
          <el-icon class="close" @click="hideDemoBanner"><Close /></el-icon>
        </div>
        <div v-if="notifyBanner && !forcePwdOpen" class="notify-banner">
          <el-icon><BellFilled /></el-icon>
          <span>开启桌面通知，及时收到任务、验收与 @ 提醒。</span>
          <el-button size="small" type="primary" @click="toggleNotify(true)">开启通知</el-button>
          <el-button link size="small" @click="openProfile">设置</el-button>
          <el-icon class="close" @click="dismissNotifyBanner"><Close /></el-icon>
        </div>
        <router-view />
      </main>
    </div>
    <NotificationWatcher />

    <!-- 个人资料 / 修改密码 -->
    <el-dialog v-model="profileOpen" title="个人信息" width="520px" destroy-on-close>
      <div class="profile-head">
        <span class="avatar lg" :style="{ background: store.user?.color || '#409EFF' }">
          {{ (store.user?.name || '?').slice(0, 1) }}
        </span>
        <div>
          <div style="font-size:15px;font-weight:600">{{ store.user?.name }}</div>
          <div style="font-size:12px;color:var(--pm-text-2);margin-top:2px">
            {{ store.user?.username }} ·
            {{ { admin: '管理员', manager: '项目经理', member: '成员' }[store.user?.role] || '' }}
            <template v-if="store.user?.title"> · {{ store.user.title }}</template>
          </div>
        </div>
      </div>

      <el-tabs v-model="profileTab" style="margin-top:8px">
        <el-tab-pane label="基本资料" name="profile">
          <el-form label-width="76px" style="margin-top:6px">
            <el-form-item label="姓名" required>
              <el-input v-model="profileForm.name" maxlength="20" show-word-limit />
            </el-form-item>
            <el-form-item label="职务">
              <el-input v-model="profileForm.title" maxlength="30" placeholder="如：高级前端工程师" />
            </el-form-item>
            <el-form-item label="头像色">
              <el-color-picker v-model="profileForm.color" />
              <span style="font-size:12px;color:var(--pm-text-2);margin-left:10px">用于头像与列表标识</span>
            </el-form-item>
            <el-form-item label="角色">
              <el-input :model-value="{ admin: '管理员', manager: '项目经理', member: '成员' }[store.user?.role] || ''" disabled />
            </el-form-item>
          </el-form>
          <div style="display:flex;justify-content:flex-end">
            <el-button type="primary" :loading="savingProfile" @click="saveProfile">保存资料</el-button>
          </div>
        </el-tab-pane>

        <el-tab-pane label="修改密码" name="password">
          <el-form label-width="76px" style="margin-top:6px">
            <el-form-item label="原密码" required>
              <el-input v-model="pwdForm.oldPassword" type="password" show-password placeholder="请输入原密码" />
            </el-form-item>
            <el-form-item label="新密码" required>
              <el-input v-model="pwdForm.newPassword" type="password" show-password placeholder="至少 8 位，字母+数字" />
            </el-form-item>
            <el-form-item label="确认新密码" required>
              <el-input v-model="pwdForm.confirm" type="password" show-password placeholder="再次输入新密码"
                        @keyup.enter="changePassword" />
            </el-form-item>
          </el-form>
          <div style="display:flex;justify-content:flex-end">
            <el-button type="primary" :loading="savingPwd" @click="changePassword">修改密码</el-button>
          </div>
        </el-tab-pane>

        <el-tab-pane label="通知与安装" name="notify">
          <div class="notify-pane">
            <div class="notify-row">
              <div>
                <div class="notify-title">桌面通知</div>
                <div class="notify-desc">
                  页面或已安装的 PWA 保持运行时，收到新任务、验收、@ 提醒会弹出系统通知。
                  <template v-if="!notifySupported">当前浏览器不支持通知。</template>
                  <template v-else-if="notifyPermission === 'denied'">通知权限已被浏览器拒绝，请在浏览器设置中允许本网站通知。</template>
                </div>
              </div>
              <el-switch :model-value="notifyOn" :disabled="!notifySupported || notifyPermission === 'denied'"
                         @change="toggleNotify" />
            </div>
            <div class="notify-actions">
              <el-button size="small" :disabled="!notifyOn" @click="sendTestNotification">发送测试通知</el-button>
            </div>

            <div class="pwa-box">
              <div>
                <div class="notify-title">安装到桌面</div>
                <div class="notify-desc">
                  安装后可像应用一样从桌面/任务栏启动，无需输入域名。
                  <template v-if="isStandalone || installedApp">当前已以应用模式运行。</template>
                  <template v-else>Chrome / Edge 可点击地址栏右侧「安装」图标；iOS Safari 使用「分享 → 添加到主屏幕」。</template>
                </div>
              </div>
              <el-button size="small" type="primary" plain @click="installPwa"
                         :disabled="isStandalone || installedApp">安装应用</el-button>
            </div>
            <div class="notify-hint">
              提示：关闭页面或退出应用后将无法接收桌面通知；首次开启会从当前最新消息开始，不弹出历史消息。
            </div>
          </div>
        </el-tab-pane>
      </el-tabs>
    </el-dialog>

    <GlobalSearch v-model="searchOpen" />

    <!-- 强制修改初始密码 -->
    <el-dialog :model-value="forcePwdOpen" title="请修改初始密码" width="460px"
               :close-on-click-modal="false" :close-on-press-escape="false" :show-close="false" append-to-body>
      <div style="font-size:13px;color:#5a6478;line-height:1.7;margin-bottom:14px">
        为了账号安全，首次登录必须修改密码后才能继续使用。新密码至少 8 位，且同时包含字母和数字。
      </div>
      <el-form label-width="80px">
        <el-form-item label="原密码">
          <el-input v-model="forceForm.oldPassword" type="password" show-password placeholder="请输入当前密码" />
        </el-form-item>
        <el-form-item label="新密码">
          <el-input v-model="forceForm.newPassword" type="password" show-password placeholder="至少 8 位，字母+数字" />
        </el-form-item>
        <el-form-item label="确认密码">
          <el-input v-model="forceForm.confirm" type="password" show-password placeholder="再次输入新密码" @keyup.enter="submitForcePassword" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button type="primary" :loading="forcing" @click="submitForcePassword">确认修改并重新登录</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.profile-head {
  display: flex; align-items: center; gap: 12px;
  padding: 12px 14px; background: #f8fafd; border: 1px solid #eef0f5; border-radius: 10px;
}
.demo-banner {
  display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: #9a6a12;
  background: #fff8e8; border: 1px solid #f5e3c0; border-radius: 8px;
  padding: 8px 12px; margin-bottom: 14px;
}
.demo-banner .close { margin-left: auto; cursor: pointer; color: #b8a06a; }
.notify-banner {
  display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: #1f4fa8;
  background: #eef4ff; border: 1px solid #dbe7ff; border-radius: 8px;
  padding: 8px 12px; margin-bottom: 14px;
}
.notify-banner .el-icon:first-child { color: #2f6bff; }
.notify-banner .close { margin-left: auto; cursor: pointer; color: #8aa4cf; }
.notify-pane { padding: 2px; }
.notify-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 18px; padding: 12px 14px; background: #f8fafd; border: 1px solid #eef0f5; border-radius: 10px; }
.notify-title { font-size: 13.5px; font-weight: 600; color: #1f2d3d; }
.notify-desc { font-size: 12px; color: #6b778c; line-height: 1.7; margin-top: 5px; }
.notify-actions { margin-top: 10px; }
.pwa-box { display: flex; justify-content: space-between; align-items: flex-start; gap: 18px; margin-top: 14px; padding: 12px 14px; border: 1px solid #eef0f5; border-radius: 10px; }
.notify-hint { font-size: 11.5px; color: #9aa5b8; line-height: 1.7; margin-top: 12px; }
.search-trigger {
  display: flex; align-items: center; gap: 6px; cursor: pointer;
  background: #f4f6fa; border: 1px solid #e6eaf1; border-radius: 8px;
  padding: 5px 10px; color: #6b778c; font-size: 12.5px;
}
.search-trigger:hover { background: #eef3ff; border-color: #d8e3fb; color: #2f6bff; }
.search-trigger kbd {
  font-size: 10.5px; color: #9aa5b8; background: #fff; border: 1px solid #e6eaf1;
  border-radius: 4px; padding: 0 4px; line-height: 16px;
}
</style>
