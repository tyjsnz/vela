<script setup>
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { get, post } from '../api.js'
import { loginSuccess } from '../store.js'
import { tenantCode, isAppPortal, rememberTenantCode, buildPortalAuthUrl } from '../entry.js'

const router = useRouter()
const form = ref({ tenantCode, username: '', password: '' })
const loading = ref(false)
const error = ref('')
const captchaOn = ref(false)
const captcha = ref({ id: '', image: '' })
const captchaCode = ref('')
const captchaLoading = ref(false)

async function loadConfig() {
  try {
    const cfg = await get('/auth/config')
    captchaOn.value = !!cfg.captcha
    if (captchaOn.value) await refreshCaptcha()
  } catch {
    // 配置读取失败时按关闭验证码处理，登录接口会给出明确错误
  }
}

async function refreshCaptcha() {
  captchaLoading.value = true
  try {
    const data = await get('/auth/captcha')
    captcha.value = { id: data.id, image: data.image }
    captchaCode.value = ''
  } catch (e) {
    error.value = e.message
  } finally {
    captchaLoading.value = false
  }
}

async function submit() {
  error.value = ''
  const code = String(form.value.tenantCode || '').trim().toLowerCase()
  if (!code) {
    error.value = '请输入企业代码'
    return
  }
  if (!form.value.username || !form.value.password) {
    error.value = '请输入账号和密码'
    return
  }
  if (captchaOn.value && !captchaCode.value.trim()) {
    error.value = '请输入图形验证码'
    return
  }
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
      // 门户模式：不在 app 域名保留登录态，交接给企业域名后跳转
      location.href = buildPortalAuthUrl(homeCode, data.token, data.user)
    } else {
      loginSuccess(data.token, data.user)
      router.push({ name: 'projects' })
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
  <div class="login-page">
    <div class="login-box">
      <h1>项目管理系统</h1>
      <div class="sub">项目 · 任务 · 甘特图 · 进度统计与每日汇总</div>
      <div class="tenant-hint" :class="{ portal: isAppPortal }">
        <template v-if="isAppPortal">首次使用请输入管理员提供的企业代码，将自动记住</template>
        <template v-else>企业入口：{{ tenantCode }} <span>· 仅可登录本企业账号</span></template>
      </div>
      <el-form @submit.prevent="submit">
        <el-form-item v-if="isAppPortal">
          <el-input v-model="form.tenantCode" size="large" placeholder="企业代码（如 lskj）" clearable
                    autocomplete="organization" @blur="form.tenantCode = form.tenantCode.trim().toLowerCase()">
            <template #prefix><el-icon><OfficeBuilding /></el-icon></template>
          </el-input>
        </el-form-item>
        <el-form-item>
          <el-input v-model="form.username" size="large" placeholder="账号" clearable autocomplete="username">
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
                      autocomplete="off" style="flex:1" @keyup.enter="submit">
              <template #prefix><el-icon><Picture />
              </el-icon></template>
            </el-input>
            <div class="captcha-img" title="点击刷新" @click="refreshCaptcha">
              <img v-if="captcha.image" :src="captcha.image" alt="验证码" />
              <el-icon v-else v-loading="captchaLoading"><Loading /></el-icon>
            </div>
          </div>
        </el-form-item>
        <div v-if="error" style="color:#f56c6c;font-size:12.5px;margin:-6px 0 10px">{{ error }}</div>
        <el-button type="primary" size="large" style="width:100%" :loading="loading" @click="submit">登 录</el-button>
      </el-form>
      <div class="login-foot">
        忘记密码？请联系项目管理员重置
        <span class="login-version">Vela v1.1</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tenant-hint {
  margin: -2px 0 16px; padding: 8px 12px; border-radius: 8px;
  background: #f4f7ff; color: #2f6bff; font-size: 12.5px; text-align: center;
}
.tenant-hint.portal { text-align: left; line-height: 1.6; }
.tenant-hint span { color: #9aa5b8; }
.captcha-img {
  width: 128px; height: 44px; flex-shrink: 0; cursor: pointer;
  border: 1px solid #dfe6f2; border-radius: 8px; overflow: hidden;
  display: flex; align-items: center; justify-content: center; background: #f6f9ff;
}
.captcha-img img { width: 100%; height: 100%; display: block; }
.login-foot {
  margin-top: 16px; font-size: 12px; color: #9aa5b8;
  display: flex; align-items: center; justify-content: space-between;
}
.login-version { color: #c0c8d6; }
</style>
