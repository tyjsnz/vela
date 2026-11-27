<script setup>
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { store } from '../../store.js'
import { useAccount } from '../useAccount.js'

const router = useRouter()
const acct = useAccount()
const {
  notifySupported, notifyOn, notifyPermission, isStandalone, installedApp,
  toggleNotify, sendTestNotification, installPwa, saveProfile, changePassword, doLogout
} = acct

const profileOpen = ref(false)
const pwdOpen = ref(false)
const saving = ref(false)
const profileForm = ref({ name: '', title: '', color: '#409EFF' })
const pwdForm = ref({ oldPassword: '', newPassword: '', confirm: '' })

function openProfile() {
  profileForm.value = { name: store.user?.name || '', title: store.user?.title || '', color: store.user?.color || '#409EFF' }
  profileOpen.value = true
}
function openPwd() {
  pwdForm.value = { oldPassword: '', newPassword: '', confirm: '' }
  pwdOpen.value = true
}
async function submitProfile() {
  saving.value = true
  const ok = await saveProfile(profileForm.value)
  saving.value = false
  if (ok) profileOpen.value = false
}
async function submitPwd() {
  saving.value = true
  await changePassword(pwdForm.value)
  saving.value = false
}

onMounted(() => acct.syncNotifyState())
</script>

<template>
  <div>
    <div class="m-user-card">
      <div class="avatar">{{ (store.user?.name || '?').slice(0, 1) }}</div>
      <div>
        <div class="name">{{ store.user?.name }}</div>
        <div class="meta">
          {{ store.user?.username }} ·
          {{ { admin: '管理员', manager: '项目经理', member: '成员' }[store.user?.role] || '' }}
          <template v-if="store.user?.title"> · {{ store.user.title }}</template>
        </div>
        <div v-if="store.user?.tenant_name" class="meta">企业：{{ store.user.tenant_name }}</div>
      </div>
    </div>

    <div class="m-section-title">通知与安装</div>
    <div class="m-action-list">
      <div class="m-action">
        <el-icon><Bell /></el-icon>
        <div class="grow">
          <div>桌面通知</div>
          <div class="m-tiny" style="margin-top:2px">
            <template v-if="!notifySupported">当前浏览器不支持</template>
            <template v-else-if="notifyPermission === 'denied'">权限被拒绝，请在浏览器设置中允许</template>
            <template v-else>页面或 PWA 运行时收到新提醒会弹出通知</template>
          </div>
        </div>
        <el-switch :model-value="notifyOn" :disabled="!notifySupported || notifyPermission === 'denied'"
                   @change="toggleNotify" />
      </div>
      <div v-if="notifyOn" class="m-action" @click="sendTestNotification">
        <el-icon><Promotion /></el-icon><div class="grow">发送测试通知</div><span class="arrow">›</span>
      </div>
      <div class="m-action" @click="installPwa">
        <el-icon><Download /></el-icon>
        <div class="grow">
          <div>安装到桌面</div>
          <div class="m-tiny" style="margin-top:2px">
            {{ isStandalone || installedApp ? '当前已以应用模式运行' : '像应用一样从桌面/主屏幕启动' }}
          </div>
        </div>
        <span class="arrow">›</span>
      </div>
    </div>

    <div class="m-section-title">账号设置</div>
    <div class="m-action-list">
      <div class="m-action" @click="openProfile">
        <el-icon><EditPen /></el-icon><div class="grow">个人资料</div><span class="arrow">›</span>
      </div>
      <div class="m-action" @click="openPwd">
        <el-icon><Lock /></el-icon><div class="grow">修改密码</div><span class="arrow">›</span>
      </div>
      <div class="m-action" @click="router.push('/help')">
        <el-icon><QuestionFilled /></el-icon><div class="grow">使用文档</div><span class="arrow">›</span>
      </div>
    </div>

    <div class="m-action-list" style="margin-top:16px">
      <div class="m-action danger" @click="doLogout">
        <el-icon><SwitchButton /></el-icon><div class="grow">退出登录</div>
      </div>
    </div>
    <div class="m-tiny" style="text-align:center;margin-top:18px">Vela v1.1 · 移动版</div>

    <el-dialog v-model="profileOpen" title="个人资料">
      <div class="m-form-row"><label>姓名</label><el-input v-model="profileForm.name" maxlength="20" show-word-limit /></div>
      <div class="m-form-row"><label>职务</label><el-input v-model="profileForm.title" maxlength="30" placeholder="如：高级前端工程师" /></div>
      <div class="m-form-row"><label>头像颜色</label><el-color-picker v-model="profileForm.color" /></div>
      <template #footer>
        <el-button @click="profileOpen = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitProfile">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="pwdOpen" title="修改密码">
      <div class="m-form-row"><label>原密码</label><el-input v-model="pwdForm.oldPassword" type="password" show-password /></div>
      <div class="m-form-row"><label>新密码</label><el-input v-model="pwdForm.newPassword" type="password" show-password placeholder="至少 8 位，字母+数字" /></div>
      <div class="m-form-row"><label>确认新密码</label><el-input v-model="pwdForm.confirm" type="password" show-password /></div>
      <template #footer>
        <el-button @click="pwdOpen = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitPwd">确认修改</el-button>
      </template>
    </el-dialog>
  </div>
</template>
