<script setup>
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { get, post } from '../../api.js'
import { loginSuccess } from '../../store.js'
import { tenantCode, isAppPortal, rememberTenantCode, buildPortalAuthUrl } from '../../entry.js'

const router = useRouter()
const form = ref({ tenantCode, username: '', password: '' })
const loading = ref(false)
const error = ref('')
const captchaOn = ref(false)
const captcha = ref({ id: '', image: '' })
const captchaCode = ref('')

async function loadConfig() {
  try {
    const cfg = await get('/auth/config')
    captchaOn.value = !!cfg.captcha
    if (captchaOn.value) await refreshCaptcha()
  } catch { /* 按关闭验证码处理 */ }
}
async function refreshCaptcha() {
  try {
    const data = await get('/auth/captcha')
    captcha.value = { id: data.id, image: data.image }
    captchaCode.value = ''
  } catch (e) { error.value = e.message }
}
async function submit() {
  error.value = ''
  const code = String(form.value.tenantCode || '').trim().toLowerCase()
  if (!code) return (error.value = '请输入企业代码')
  if (!form.value.username || !form.value.password) return (error.value = '请输入账号和密码')
  if (captchaOn.value && !captchaCode.value.trim()) return (error.value = '请输入图形验证码')
  loading.value = true
  try {
    const payload = { ...form.value, tenantCode: code }
    if (captchaOn.value) {
      payload.captchaId = captcha.value.id
      payload.captchaCode = captchaCode.value.trim()
    }
    const data = await post('/auth/login', payload)
    const homeCode = data?.user?.tenant_code || code
    rememberTenantCode(homeCode)
    if (isAppPortal) {
      location.href = buildPortalAuthUrl(homeCode, data.token, data.user)
    } else {
      loginSuccess(data.token, data.user)
      router.replace({ name: 'projects' })
    }
  } catch (e) {
    error.value = e.message
    if (captchaOn.value) refreshCaptcha()
  } finally {
    loading.value = false
  }
}
onMounted(loadConfig)
</script>

<template>
  <div class="m-login">
    <div class="m-login-card">
      <h1>项目管理系统</h1>
      <div class="sub">项目 · 任务 · 进度 · 协作，随时随地掌握进展</div>
      <div class="m-tenant-hint" :class="{ portal: isAppPortal }">
        <template v-if="isAppPortal">首次请输入企业代码，将自动记住</template>
        <template v-else>企业入口：{{ tenantCode }} · 仅可登录本企业账号</template>
      </div>
      <div v-if="isAppPortal" class="m-form-row">
        <label>企业代码</label>
        <el-input v-model="form.tenantCode" size="large" placeholder="如 lskj" clearable
                  autocomplete="organization" @blur="form.tenantCode = form.tenantCode.trim().toLowerCase()">
          <template #prefix><el-icon><OfficeBuilding /></el-icon></template>
        </el-input>
      </div>
      <div class="m-form-row">
        <label>账号</label>
        <el-input v-model="form.username" size="large" placeholder="请输入账号" clearable autocomplete="username">
          <template #prefix><el-icon><User /></el-icon></template>
        </el-input>
      </div>
      <div class="m-form-row">
        <label>密码</label>
        <el-input v-model="form.password" size="large" type="password" placeholder="请输入密码" show-password
                  autocomplete="current-password" @keyup.enter="submit">
          <template #prefix><el-icon><Lock /></el-icon></template>
        </el-input>
      </div>
      <div v-if="captchaOn" class="m-form-row">
        <label>图形验证码</label>
        <div class="m-captcha">
          <el-input v-model="captchaCode" size="large" placeholder="4 位验证码" maxlength="4"
                    autocomplete="off" @keyup.enter="submit" />
          <img v-if="captcha.image" :src="captcha.image" alt="验证码" @click="refreshCaptcha" />
        </div>
      </div>
      <div v-if="error" style="color:#f56c6c;font-size:12.5px;margin:-4px 0 12px">{{ error }}</div>
      <el-button type="primary" size="large" style="width:100%;height:46px" :loading="loading" @click="submit">登 录</el-button>
      <div class="m-tiny" style="text-align:center;margin-top:16px">忘记密码？请联系项目管理员重置</div>
    </div>
  </div>
</template>

<style scoped>
.m-tenant-hint {
  margin-bottom: 14px; padding: 8px 10px; border-radius: 8px;
  background: #f4f7ff; color: #2f6bff; font-size: 12px; text-align: center;
}
.m-tenant-hint.portal { text-align: left; line-height: 1.6; }
</style>
