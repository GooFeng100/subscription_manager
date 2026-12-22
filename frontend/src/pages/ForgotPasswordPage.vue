<template>
  <AuthLayout title="找回密码">
    <form class="form" @submit.prevent="resetPassword">
      <p v-if="!emailEnabled" class="feature-hint">邮件服务尚未配置，邮箱找回密码暂不可用。可联系管理员处理。</p>
      <FormField v-model="email" label="已绑定邮箱" id="reset-email" name="email" type="email" autocomplete="email" placeholder="请输入已验证邮箱" :disabled="!emailEnabled" />
      <TurnstileChallenge v-if="emailEnabled" ref="turnstile" v-model="turnstileToken" action="email_reset" />
      <button class="secondary-button" type="button" :disabled="!emailEnabled || sending || loading || resendSeconds > 0 || !validEmail" @click="sendCode">{{ sending ? '发送中...' : resendSeconds > 0 ? `请 ${resendCountdown} 后重发` : '发送验证码' }}</button>
      <p v-if="sendMessage" :role="sendError ? 'alert' : 'status'" class="send-message" :class="{ err: sendError }">{{ sendMessage }}</p>
      <FormField v-model="code" label="验证码" id="reset-code" name="code" autocomplete="one-time-code" inputmode="numeric" placeholder="6 位验证码" :disabled="!emailEnabled" />
      <FormField v-model="password" label="新密码" id="reset-password" name="password" type="password" autocomplete="new-password" placeholder="至少 8 位" :disabled="!emailEnabled" />
      <LoadingButton :loading="loading" :disabled="!emailEnabled || !email || !code || !password" loading-text="提交中..." @click="resetPassword">重置密码</LoadingButton>
      <p role="status" :class="{ err: error }">{{ message }}</p>
      <RouterLink to="/login">返回登录</RouterLink>
    </form>
  </AuthLayout>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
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
const sendMessage = ref('');
const sendError = ref(false);
const cooldownEmail = ref('');
const cooldownUntil = ref(0);
const cooldownNow = ref(Date.now());
const normalizedEmail = computed(() => email.value.trim().toLowerCase());
const validEmail = computed(() => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail.value));
const resendSeconds = computed(() => cooldownEmail.value === normalizedEmail.value ? Math.max(0, Math.ceil((cooldownUntil.value - cooldownNow.value) / 1000)) : 0);
const resendCountdown = computed(() => `${Math.floor(resendSeconds.value / 60)}:${String(resendSeconds.value % 60).padStart(2, '0')}`);
let cooldownTimer: number | undefined;

watch(email, () => {
  code.value = '';
  sendMessage.value = '';
  sendError.value = false;
});

onMounted(() => {
  void fetch('/config').then((response) => response.json()).then((config: { emailEnabled?: boolean }) => {
    emailEnabled.value = Boolean(config.emailEnabled);
  }).catch(() => { message.value = '暂时无法读取邮箱服务状态，请刷新页面'; error.value = true; });
});

async function sendCode() {
  if (!emailEnabled.value || sending.value || loading.value || resendSeconds.value > 0 || !validEmail.value) return;
  const address = normalizedEmail.value;
  sending.value = true;
  sendMessage.value = '正在发送验证码...';
  sendError.value = false;
  try {
    const result = await postAuthJson<{ message?: string }>('register', '/api/auth/email/reset-code', { email: address, turnstileToken: turnstileToken.value });
    if (result.ok || result.status === 429) startCooldown(address);
    if (normalizedEmail.value === address) {
      sendMessage.value = result.ok ? `${result.data.message || '验证码请求已提交'}。验证码 5 分钟内有效，1 分钟后可重发。` : result.status === 429 ? '验证码发送过于频繁，请稍后再试' : result.message;
      sendError.value = !result.ok;
    }
  } finally {
    turnstile.value?.reset();
    sending.value = false;
  }
}

function startCooldown(address: string) {
  cooldownEmail.value = address;
  cooldownUntil.value = Date.now() + 60_000;
  cooldownNow.value = Date.now();
  if (cooldownTimer !== undefined) window.clearInterval(cooldownTimer);
  cooldownTimer = window.setInterval(() => {
    cooldownNow.value = Date.now();
    if (cooldownNow.value >= cooldownUntil.value && cooldownTimer !== undefined) {
      window.clearInterval(cooldownTimer);
      cooldownTimer = undefined;
    }
  }, 1000);
}

onBeforeUnmount(() => { if (cooldownTimer !== undefined) window.clearInterval(cooldownTimer); });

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
.send-message { margin: 0; color: #15803d; font-size: 13px; }
.err { color: #b91c1c; }
</style>
