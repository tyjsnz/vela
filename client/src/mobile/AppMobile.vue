<script setup>
import { computed, ref, onMounted, onBeforeUnmount, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { store } from '../store.js'
import NotificationWatcher from '../components/NotificationWatcher.vue'
import TabBar from './components/TabBar.vue'
import { useAccount } from './useAccount.js'

const route = useRoute()
const router = useRouter()
const bare = computed(() => route.meta.bare)
const acct = useAccount()
const { forcePwdOpen } = acct

const titleMap = {
  projects: '项目',
  project: '项目详情',
  workbench: '工作台',
  'my-tasks': '我的任务',
  notifications: '消息',
  me: '我的',
  help: '使用文档'
}
const title = computed(() => titleMap[route.name] || '项目管理')

const demoBanner = ref(false)
const forceForm = ref({ oldPassword: '', newPassword: '', confirm: '' })
const forcing = ref(false)

function refreshDemo() {
  demoBanner.value = !!store.user?.is_demo_password && sessionStorage.getItem('pm_demo_banner_hidden') !== '1'
}
function hideDemo() {
  demoBanner.value = false
  sessionStorage.setItem('pm_demo_banner_hidden', '1')
}

async function submitForce() {
  const f = forceForm.value
  if (!f.oldPassword) return ElMessage.warning('请输入原密码')
  if (!f.newPassword || f.newPassword.length < 8) return ElMessage.warning('新密码至少 8 位')
  if (!/[A-Za-z]/.test(f.newPassword) || !/[0-9]/.test(f.newPassword)) return ElMessage.warning('新密码必须同时包含字母和数字')
  if (f.newPassword !== f.confirm) return ElMessage.warning('两次输入的新密码不一致')
  forcing.value = true
  try {
    await acct.changePassword(f)
  } finally {
    forcing.value = false
  }
}

onMounted(() => {
  refreshDemo()
  acct.syncNotifyState()
  window.addEventListener('beforeinstallprompt', acct.onBeforeInstall)
  window.addEventListener('appinstalled', acct.onInstalled)
})
onBeforeUnmount(() => {
  window.removeEventListener('beforeinstallprompt', acct.onBeforeInstall)
  window.removeEventListener('appinstalled', acct.onInstalled)
})
watch(() => store.user?.id, () => {
  refreshDemo()
  acct.syncNotifyState()
})
</script>

<template>
  <router-view v-if="bare" />
  <div v-else class="m-app">
    <header class="m-header">
      <div class="m-header-title">{{ title }}</div>
      <div class="m-header-actions">
        <div v-if="route.name !== 'notifications'" class="m-icon-btn" @click="router.push('/notifications')">
          <el-icon><Bell /></el-icon>
          <i class="m-dot" />
        </div>
        <div class="m-icon-btn" @click="router.push('/me')">
          <el-icon><User /></el-icon>
        </div>
      </div>
    </header>

    <main class="m-content">
      <div v-if="demoBanner && !forcePwdOpen" class="m-notice orange">
        <el-icon><WarningFilled /></el-icon>
        <span>演示密码存在风险，请尽快修改。</span>
        <span class="close" @click="hideDemo"><el-icon><Close /></el-icon></span>
      </div>
      <router-view />
    </main>

    <TabBar />
    <NotificationWatcher />

    <el-dialog :model-value="forcePwdOpen" title="请修改初始密码" width="90%"
               :close-on-click-modal="false" :close-on-press-escape="false" :show-close="false" append-to-body>
      <div class="m-sheet-sub" style="margin-bottom:12px">
        首次登录必须修改密码后才能继续使用。新密码至少 8 位，且同时包含字母和数字。
      </div>
      <div class="m-form-row">
        <label>原密码</label>
        <el-input v-model="forceForm.oldPassword" type="password" show-password placeholder="请输入当前密码" />
      </div>
      <div class="m-form-row">
        <label>新密码</label>
        <el-input v-model="forceForm.newPassword" type="password" show-password placeholder="至少 8 位，字母+数字" />
      </div>
      <div class="m-form-row">
        <label>确认密码</label>
        <el-input v-model="forceForm.confirm" type="password" show-password placeholder="再次输入新密码"
                  @keyup.enter="submitForce" />
      </div>
      <template #footer>
        <el-button type="primary" style="width:100%" :loading="forcing" @click="submitForce">确认修改并重新登录</el-button>
      </template>
    </el-dialog>
  </div>
</template>
