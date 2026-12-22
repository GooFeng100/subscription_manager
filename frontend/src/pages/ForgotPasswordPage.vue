<template>
  <AuthLayout title="找回密码">
    <form class="form" @submit.prevent="resetPassword">
      <FormField v-model="email" label="已绑定邮箱" id="reset-email" name="email" type="email" autocomplete="email" placeholder="请输入已验证邮箱" />
      <TurnstileChallenge ref="turnstile" v-model="turnstileToken" action="email_reset" />
      <button type="button" :disabled="sending || !email" @click="sendCode">{{ sending ? '发送中...' : '发送验证码' }}</button>
      <FormField v-model="code" label="验证码" id="reset-code" name="code" autocomplete="one-time-code" placeholder="6 位验证码" />
      <FormField v-model="password" label="新密码" id="reset-password" name="password" type="password" autocomplete="new-password" placeholder="至少 8 位" />
      <LoadingButton :loading="loading" :disabled="!email || !code || !password" loading-text="提交中..." @click="resetPassword">重置密码</LoadingButton>
      <p role="status" :class="{ err: error }">{{ message }}</p>
      <RouterLink to="/login">返回登录</RouterLink>
    </form>
  </AuthLayout>
</template>

<script setup lang="ts">
import { ref } from 'vue';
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

async function sendCode() {
  sending.value = true;
  const result = await postAuthJson('register', '/api/auth/email/reset-code', { email: email.value.trim(), turnstileToken: turnstileToken.value });
  turnstile.value?.reset();
  message.value = result.ok ? String(result.data.message || '验证码请求已提交') : result.message;
  error.value = !result.ok;
  sending.value = false;
}

async function resetPassword() {
  loading.value = true;
  const result = await postAuthJson('register', '/api/auth/email/reset-password', { email: email.value.trim(), code: code.value.trim(), password: password.value });
  message.value = result.ok ? String(result.data.message || '密码已重置') : result.message;
  error.value = !result.ok;
  loading.value = false;
}
</script>

<style scoped>
.form { display: grid; gap: 12px; }
button { min-height: 42px; border: 1px solid #1d4ed8; border-radius: 8px; color: #1d4ed8; background: #eff6ff; cursor: pointer; }
button:disabled { opacity: .5; cursor: not-allowed; }
.err { color: #b91c1c; }
</style>
