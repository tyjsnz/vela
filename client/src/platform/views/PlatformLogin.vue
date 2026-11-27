<script setup>
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { platformPost, getCaptcha, setPlatformAuth } from '../api.js'

const router = useRouter()
const form = ref({ username: '', password: '' })
const loading = ref(false)
const error = ref('')
const captchaOn = ref(false)
const captcha = ref({ id: '', image: '' })
const captchaCode = ref('')

async function refreshCaptcha() {
  try {
    const data = await getCaptcha()
    captcha.value = { id: data.id, image: data.image }
    captchaCode.value = ''
  } catch (e) { error.value = e.message }
}

onMounted(async () => {
  try {
    const cfg = await fetch('/api/auth/config').then(r => r.json())
    captchaOn.value = !!cfg.captcha
    if (captchaOn.value) await refreshCaptcha()
  } catch { /* 配置失败时按无验证码处理，登录接口会给出错误 */ }
})

async function submit() {
  error.value = ''
  if (!form.value.username || !form.value.password) return (error.value = '请输入账号和密码')
  if (captchaOn.value && !captchaCode.value.trim()) return (error.value = '请输入图形验证码')
  loading.value = true
  try {
    const payload = { ...form.value }
    if (captchaOn.value) { payload.captchaId = captcha.value.id; payload.captchaCode = captchaCode.value.trim() }
    const data = await platformPost('/auth/login', payload)
    setPlatformAuth(data.token, data.user)
    // 首次登录的强制改密由平台控制台统一弹出，不影响进入控制台
    router.replace({ name: 'platform-home' })
  } catch (e) {
    error.value = e.message
    if (captchaOn.value) refreshCaptcha()
  } finally { loading.value = false }
}
</script>

<template>
  <div class="platform-login">
    <div class="platform-login-card">
      <div class="brand"><span class="badge">平</span><span>平台超级后台</span></div>
      <h1>企业管理控制台</h1>
      <div class="sub">仅平台超级管理员可登录 · 不提供项目与任务功能</div>
      <el-form @submit.prevent="submit">
        <el-form-item>
          <el-input v-model="form.username" size="large" placeholder="平台账号" clearable autocomplete="username">
            <template #prefix><el-icon><User /></el-icon></template>
          </el-input>
        </el-form-item>
        <el-form-item>
          <el-input v-model="form.password" size="large" type="password" placeholder="密码" show-password
                    autocomplete="current-password" @keyup.enter="submit">
            <template #prefix><el-icon><Lock /></el-icon></template>
          </el-input>
        </el-form-item>
        <el-form-item v-if="captchaOn">
          <div style="display:flex;gap:10px;width:100%;align-items:center">
            <el-input v-model="captchaCode" size="large" placeholder="图形验证码" maxlength="4"
                      autocomplete="off" style="flex:1" @keyup.enter="submit" />
            <div class="captcha-img" title="点击刷新" @click="refreshCaptcha">
              <img v-if="captcha.image" :src="captcha.image" alt="验证码" />
            </div>
          </div>
        </el-form-item>
        <div v-if="error" style="color:#f56c6c;font-size:12.5px;margin:-6px 0 10px">{{ error }}</div>
        <el-button type="primary" size="large" style="width:100%" :loading="loading" @click="submit">登 录</el-button>
      </el-form>
      <div class="foot">企业用户请使用平台分配的企业专属入口登录</div>
    </div>
  </div>
</template>

<style scoped>
.platform-login { min-height: 100vh; display: flex; align-items: center; justify-content: center; background: linear-gradient(135deg,#1f2d3d,#2f6bff); }
.platform-login-card { width: 420px; max-width: calc(100vw - 32px); padding: 32px; background: #fff; border-radius: 14px; box-shadow: 0 20px 60px rgba(0,0,0,.2); }
.brand { display:flex; align-items:center; gap:8px; font-size:13px; color:#2f6bff; font-weight:600; margin-bottom:18px; }
.brand .badge { width:26px; height:26px; border-radius:7px; background:#2f6bff; color:#fff; display:inline-flex; align-items:center; justify-content:center; }
h1 { font-size: 20px; margin: 0 0 6px; }
.sub, .foot { font-size: 12px; color: #9aa5b8; }
.foot { margin-top: 16px; text-align:center; }
.captcha-img { width:128px; height:44px; cursor:pointer; border:1px solid #dfe6f2; border-radius:8px; overflow:hidden; display:flex; align-items:center; justify-content:center; background:#f6f9ff; }
.captcha-img img { width:100%; height:100%; display:block; }
</style>
