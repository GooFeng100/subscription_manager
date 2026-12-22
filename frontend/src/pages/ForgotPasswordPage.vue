<template>
  <AuthLayout title="找回密码">
    <form class="form" @submit.prevent="resetPassword">
      <p v-if="!emailEnabled" class="feature-hint">邮件服务尚未配置，邮箱找回密码暂不可用。可联系管理员处理。</p>
      <FormField v-model="email" label="已绑定邮箱" id="reset-email" name="email" type="email" autocomplete="email" placeholder="请输入已验证邮箱" :disabled="!emailEnabled" />
      <TurnstileChallenge v-if="emailEnabled" ref="turnstile" v-model="turnstileToken" action="email_reset" />
      <button class="secondary-button" type="button" :disabled="!emailEnabled || sending || !email" @click="sendCode">{{ sending ? '发送中...' : '发送验证码' }}</button>
      <FormField v-model="code" label="验证码" id="reset-code" name="code" autocomplete="one-time-code" inputmode="numeric" placeholder="6 位验证码" :disabled="!emailEnabled" />
      <FormField v-model="password" label="新密码" id="reset-password" name="password" type="password" autocomplete="new-password" placeholder="至少 8 位" :disabled="!emailEnabled" />
      <LoadingButton :loading="loading" :disabled="!emailEnabled || !email || !code || !password" loading-text="提交中..." @click="resetPassword">重置密码</LoadingButton>
      <p role="status" :class="{ err: error }">{{ message }}</p>
      <RouterLink to="/login">返回登录</RouterLink>
    </form>
  </AuthLayout>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { RouterLink } from 'vue-router';
import AuthLayout from '../components/auth/AuthLayout.vue';
import FormField from '../components/ui/FormField.vue';
import LoadingButton from '../components/ui/LoadingButton.vue';
import TurnstileChallenge from '../components/auth/TurnstileChallenge.vue';
import { postAuthJson } from '../lib/auth-request';

const email = ref('');
const code = ref('');
const password = ref('');
const sending = ref(false);
const turnstileToken = ref('');
const turnstile = ref<{ reset: () => void } | null>(null);
const loading = ref(false);
const message = ref('');
const error = ref(false);
const emailEnabled = ref(false);

onMounted(() => {
  void fetch('/config').then((response) => response.json()).then((config: { emailEnabled?: boolean }) => {
    emailEnabled.value = Boolean(config.emailEnabled);
  }).catch(() => { message.value = '暂时无法读取邮箱服务状态，请刷新页面'; error.value = true; });
});

async function sendCode() {
  if (!emailEnabled.value || sending.value || !email.value) return;
  sending.value = true;
  const result = await postAuthJson('register', '/api/auth/email/reset-code', { email: email.value.trim(), turnstileToken: turnstileToken.value });
  turnstile.value?.reset();
  message.value = result.ok ? String(result.data.message || '验证码请求已提交') : result.message;
  error.value = !result.ok;
  sending.value = false;
}

async function resetPassword() {
  if (!emailEnabled.value || loading.value || !email.value || !code.value || !password.value) return;
  loading.value = true;
  const result = await postAuthJson('register', '/api/auth/email/reset-password', { email: email.value.trim(), code: code.value.trim(), password: password.value });
  message.value = result.ok ? String(result.data.message || '密码已重置') : result.message;
  error.value = !result.ok;
  loading.value = false;
}
</script>

<style scoped>
.form { display: grid; gap: 12px; }
.secondary-button { min-height: 42px; border: 1px solid #1d4ed8; border-radius: 8px; color: #1d4ed8; background: #eff6ff; cursor: pointer; font-weight: 600; }
.secondary-button:disabled { opacity: .55; cursor: not-allowed; }
.feature-hint { margin: 0; padding: 10px 12px; border: 1px solid #d8deea; border-radius: 8px; background: #f8faff; color: #5f6f8a; font-size: 13px; line-height: 1.5; }
.err { color: #b91c1c; }
</style>
