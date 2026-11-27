<script setup>
import { ref, onMounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import { platformGet, platformPost, platformPut, getPlatformUser, setPlatformUser, clearPlatformAuth } from './api.js'

const route = useRoute()
const admin = ref(getPlatformUser())
const forceForm = ref({ oldPassword: '', newPassword: '', confirm: '' })
const forcing = ref(false)
const forceOpen = ref(!!admin.value?.must_change_password)

const settingsOpen = ref(false)
const settingsForm = ref({ name: '', oldPassword: '', newPassword: '', confirm: '' })
const saving = ref(false)

async function loadMe() {
  try {
    const me = await platformGet('/auth/me')
    admin.value = me
    forceOpen.value = !!me?.must_change_password
  } catch { /* 请求层会处理 401 */ }
}
onMounted(loadMe)

// 根组件在登录页已挂载；登录后进入控制台时重新读取平台账号状态（含强制改密标记）
watch(() => route.name, name => {
  if (name !== 'platform-home') return
  const user = getPlatformUser()
  admin.value = user
  forceOpen.value = !!user?.must_change_password
  loadMe()
})

function openSettings() {
  settingsForm.value = { name: admin.value?.name || '', oldPassword: '', newPassword: '', confirm: '' }
  settingsOpen.value = true
}

async function submitSettings() {
  if (saving.value) return
  const f = settingsForm.value
  const name = String(f.name || '').trim()
  if (!name) return ElMessage.warning('请输入名称')
  const wantsPassword = !!(f.oldPassword || f.newPassword || f.confirm)
  if (wantsPassword) {
    if (!f.oldPassword) return ElMessage.warning('请输入原密码')
    if (!f.newPassword || f.newPassword.length < 8 || !/[A-Za-z]/.test(f.newPassword) || !/[0-9]/.test(f.newPassword)) {
      return ElMessage.warning('新密码至少 8 位，且同时包含字母和数字')
    }
    if (f.newPassword !== f.confirm) return ElMessage.warning('两次输入的新密码不一致')
  }
  saving.value = true
  try {
    if (name !== admin.value?.name) {
      const updated = await platformPut('/auth/profile', { name })
      admin.value = updated
      setPlatformUser(updated)
    }
    if (wantsPassword) {
      await platformPost('/auth/change-password', { oldPassword: f.oldPassword, newPassword: f.newPassword })
      ElMessage.success('密码已修改，请重新登录')
      settingsOpen.value = false
      clearPlatformAuth()
      location.href = '/platform/login'
      return
    }
    ElMessage.success('账号设置已保存')
    settingsOpen.value = false
  } catch (e) { ElMessage.error(e.message) } finally { saving.value = false }
}

async function submitForce() {
  const f = forceForm.value
  if (!f.oldPassword) return ElMessage.warning('请输入原密码')
  if (!f.newPassword || f.newPassword.length < 8 || !/[A-Za-z]/.test(f.newPassword) || !/[0-9]/.test(f.newPassword)) {
    return ElMessage.warning('新密码至少 8 位，且同时包含字母和数字')
  }
  if (f.newPassword !== f.confirm) return ElMessage.warning('两次输入的新密码不一致')
  forcing.value = true
  try {
    await platformPost('/auth/change-password', { oldPassword: f.oldPassword, newPassword: f.newPassword })
    ElMessage.success('密码已修改，请重新登录')
    admin.value = { ...admin.value, must_change_password: 0 }
    forceOpen.value = false
    clearPlatformAuth()
    location.href = '/platform/login'
  } catch (e) { ElMessage.error(e.message) } finally { forcing.value = false }
}

function onCommand(cmd) {
  if (cmd === 'logout') onLogout()
  else openSettings()
}

function onLogout() {
  clearPlatformAuth()
  location.href = '/platform/login'
}
</script>

<template>
  <el-dialog v-model="forceOpen" title="首次登录请修改密码" width="420px" :close-on-click-modal="false" :show-close="false">
    <el-form label-width="90px">
      <el-form-item label="原密码"><el-input v-model="forceForm.oldPassword" type="password" show-password placeholder="原密码" /></el-form-item>
      <el-form-item label="新密码"><el-input v-model="forceForm.newPassword" type="password" show-password placeholder="新密码" /></el-form-item>
      <el-form-item label="确认密码"><el-input v-model="forceForm.confirm" type="password" show-password placeholder="确认密码" /></el-form-item>
    </el-form>
    <template #footer>
      <el-button type="primary" :loading="forcing" @click="submitForce">确认修改</el-button>
    </template>
  </el-dialog>

  <el-dialog v-model="settingsOpen" title="平台账号设置" width="460px" destroy-on-close>
    <el-form label-width="90px">
      <el-form-item label="账号">{{ admin?.username }}</el-form-item>
      <el-form-item label="名称">
        <el-input v-model="settingsForm.name" maxlength="20" placeholder="平台管理员显示名称" />
      </el-form-item>
      <el-divider content-position="left">修改密码（不修改请留空）</el-divider>
      <el-form-item label="原密码"><el-input v-model="settingsForm.oldPassword" type="password" show-password placeholder="原密码" autocomplete="old-password" /></el-form-item>
      <el-form-item label="新密码"><el-input v-model="settingsForm.newPassword" type="password" show-password placeholder="新密码" autocomplete="new-password" /></el-form-item>
      <el-form-item label="确认密码"><el-input v-model="settingsForm.confirm" type="password" show-password placeholder="确认密码" autocomplete="new-password" /></el-form-item>
      <div class="form-tip">新密码至少 8 位，且同时包含字母和数字。修改后当前会话立即失效，需要重新登录。</div>
    </el-form>
    <template #footer>
      <el-button @click="settingsOpen = false">取消</el-button>
      <el-button type="primary" :loading="saving" @click="submitSettings">保存</el-button>
    </template>
  </el-dialog>

  <router-view v-if="$route.meta.bare" />
  <div v-else class="platform-layout">
    <aside class="platform-sidebar">
      <div class="logo"><span class="badge">平</span><span class="txt">平台后台</span></div>
      <nav class="menu">
        <router-link to="/platform" :class="{ active: $route.name === 'platform-home' }">
          <el-icon><OfficeBuilding /></el-icon><span>企业管理</span>
        </router-link>
        <router-link to="/platform/stats" :class="{ active: $route.name === 'platform-stats' }">
          <el-icon><DataAnalysis /></el-icon><span>统计趋势</span>
        </router-link>
        <router-link to="/platform/audit" :class="{ active: $route.name === 'platform-audit' }">
          <el-icon><Document /></el-icon><span>审计日志</span>
        </router-link>
      </nav>
      <div class="foot">Vela Enterprise v1.0</div>
    </aside>
    <div class="platform-main">
      <header class="platform-topbar">
        <div class="title">平台超级后台 <span>· 企业管理与授权</span></div>
        <el-dropdown trigger="click" @command="onCommand">
          <div class="user">
            <span class="avatar">{{ (admin?.name || '平').slice(0, 1) }}</span>
            <span>{{ admin?.name || '平台管理员' }}</span>
            <el-icon><ArrowDown /></el-icon>
          </div>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="settings">账号设置 / 修改密码</el-dropdown-item>
              <el-dropdown-item command="logout" divided>退出登录</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </header>
      <main class="platform-content">
        <router-view />
      </main>
    </div>
  </div>
</template>

<style scoped>
.platform-layout { display:flex; min-height:100vh; background:#f4f6fa; }
.platform-sidebar { width:210px; flex-shrink:0; background:#1f2d3d; color:#fff; display:flex; flex-direction:column; }
.platform-sidebar .logo { height:60px; display:flex; align-items:center; gap:10px; padding:0 18px; border-bottom:1px solid rgba(255,255,255,.08); font-weight:600; }
.platform-sidebar .badge { width:28px; height:28px; border-radius:8px; background:#2f6bff; display:inline-flex; align-items:center; justify-content:center; }
.platform-sidebar .menu { padding:14px 10px; }
.platform-sidebar .menu a { display:flex; align-items:center; gap:10px; padding:11px 12px; color:#cfd8e6; text-decoration:none; border-radius:8px; font-size:14px; }
.platform-sidebar .menu a.active, .platform-sidebar .menu a:hover { background:#2f6bff; color:#fff; }
.platform-sidebar .foot { margin-top:auto; padding:16px; font-size:11px; color:#7f8fa6; }
.platform-main { flex:1; min-width:0; }
.platform-topbar { height:60px; background:#fff; border-bottom:1px solid #e8edf5; display:flex; align-items:center; justify-content:space-between; padding:0 22px; }
.platform-topbar .title { font-size:16px; font-weight:600; }
.platform-topbar .title span { font-size:12px; font-weight:400; color:#9aa5b8; }
.platform-topbar .user { display:flex; align-items:center; gap:10px; font-size:13px; cursor:pointer; }
.platform-topbar .avatar { width:28px; height:28px; border-radius:50%; background:#2f6bff; color:#fff; display:inline-flex; align-items:center; justify-content:center; }
.platform-content { padding:20px; }
.form-tip { font-size:11.5px; color:#8a97aa; line-height:1.6; }
@media (max-width: 700px) {
  .platform-sidebar { width:64px; }
  .platform-sidebar .logo .txt, .platform-sidebar .menu a span, .platform-sidebar .foot { display:none; }
  .platform-sidebar .logo { padding:0 18px; }
  .platform-sidebar .menu a { justify-content:center; }
  .platform-topbar { padding:0 14px; }
}
</style>
