<template>
  <AuthLayout title="创建账号">
    <form class="form" @submit.prevent="submit">
      <FormField
        v-model="username"
        label="用户名"
        id="register-username"
        name="username"
        placeholder="请输入用户名"
        autocomplete="username"
        :icon-src="usernameIcon"
      />
      <section class="feature-panel" aria-labelledby="register-email-title">
        <div class="feature-heading">
          <h2 id="register-email-title">邮箱验证</h2>
          <span class="feature-status" :class="{ available: emailEnabled }">{{ emailEnabled ? '已启用' : '待启用' }}</span>
        </div>
        <p v-if="!emailEnabled" class="feature-hint">邮件服务尚未配置，当前可先用用户名和密码注册。启用后需要邮箱验证码。</p>
        <FormField v-model="email" label="邮箱" id="register-email" name="email" type="email" placeholder="用于验证和找回密码" autocomplete="email" :disabled="!emailEnabled" />
        <div class="code-row">
          <FormField v-model="code" label="邮箱验证码" id="register-code" name="code" placeholder="6 位验证码" autocomplete="one-time-code" inputmode="numeric" :disabled="!emailEnabled" />
          <button class="code-button" type="button" :disabled="!emailEnabled || sending || loading || resendSeconds > 0 || !validEmail" @click="sendCode">{{ sending ? '发送中...' : resendSeconds > 0 ? `请 ${resendCountdown} 后重发` : '发送验证码' }}</button>
        </div>
        <p v-if="codeMessage" :role="codeMessageType === 'err' ? 'alert' : 'status'" class="code-message" :class="{ ok: codeMessageType === 'ok', err: codeMessageType === 'err' }">{{ codeMessage }}</p>
        <TurnstileChallenge v-if="emailEnabled" ref="turnstile" v-model="turnstileToken" action="email_register" />
      </section>
      <FormField
        v-model="password"
        label="密码"
        id="register-password"
        name="password"
        type="password"
        placeholder="至少 8 位密码"
        autocomplete="new-password"
        :icon-src="passwordIcon"
      />
      <FormField
        v-model="confirmPassword"
        label="确认密码"
        id="register-confirm-password"
        name="confirmPassword"
        type="password"
        placeholder="请再次输入密码"
        autocomplete="new-password"
        :icon-src="passwordIcon"
      />
      <LoadingButton
        :loading="loading"
        loading-text="注册中..."
        @click="submit"
      >
        注册
      </LoadingButton>
      <p class="msg" :role="msgType === 'err' ? 'alert' : 'status'" :class="{ ok: msgType === 'ok', err: msgType === 'err' }">{{ msg }}</p>
      <hr class="divider" />
      <p class="switch">已有账号？<RouterLink to="/login">立即登录</RouterLink></p>
    </form>
  </AuthLayout>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import AuthLayout from '../components/auth/AuthLayout.vue';
import FormField from '../components/ui/FormField.vue';
import LoadingButton from '../components/ui/LoadingButton.vue';
import TurnstileChallenge from '../components/auth/TurnstileChallenge.vue';
import { api } from '../lib/api';
import { postAuthJson } from '../lib/auth-request';
import { getHomePath } from '../lib/auth-navigation';
import { validatePassword, validateUsername } from '../lib/validators';
import usernameIcon from '../assets/icons/username.png';
import passwordIcon from '../assets/icons/password.png';

type Session = {
  authenticated?: boolean;
  userType?: 'admin' | 'user';
  dashboard?: string;
};

const router = useRouter();
const username = ref('');
const email = ref('');
const code = ref('');
const password = ref('');
const confirmPassword = ref('');
const loading = ref(false);
const sending = ref(false);
const turnstileToken = ref('');
const turnstile = ref<{ reset: () => void } | null>(null);
const emailEnabled = ref(false);
const configLoaded = ref(false);
const msg = ref('');
const msgType = ref<'ok' | 'err' | ''>('');
const codeMessage = ref('');
const codeMessageType = ref<'ok' | 'err' | ''>('');
const cooldownEmail = ref('');
const cooldownUntil = ref(0);
const cooldownNow = ref(Date.now());
const normalizedEmail = computed(() => email.value.trim().toLowerCase());
const validEmail = computed(() => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail.value));
const resendSeconds = computed(() => cooldownEmail.value === normalizedEmail.value ? Math.max(0, Math.ceil((cooldownUntil.value - cooldownNow.value) / 1000)) : 0);
const resendCountdown = computed(() => `${Math.floor(resendSeconds.value / 60)}:${String(resendSeconds.value % 60).padStart(2, '0')}`);
let cooldownTimer: number | undefined;

function clearMessage() {
  if (!msg.value) return;
  msg.value = '';
  msgType.value = '';
}

watch([username, email, code, password, confirmPassword], () => {
  if (msgType.value === 'err') {
    clearMessage();
  }
});
watch(email, () => {
  code.value = '';
  codeMessage.value = '';
  codeMessageType.value = '';
});

async function redirectIfAuthenticated() {
  try {
    const session = await api<Session>('/api/auth/session');
    if (session.authenticated && session.userType) {
      await router.replace(getHomePath(session.userType, session.dashboard));
    }
  } catch {
    // No active session, stay on the register page.
  }
}

async function sendCode() {
  if (!emailEnabled.value || sending.value || loading.value || resendSeconds.value > 0 || !validEmail.value) return;
  const address = normalizedEmail.value;
  sending.value = true;
  codeMessage.value = '正在发送验证码...';
  codeMessageType.value = '';
  try {
    const result = await postAuthJson('register', '/api/auth/email/register-code', { email: address, turnstileToken: turnstileToken.value });
    if (result.ok || result.status === 429) startCooldown(address);
    if (normalizedEmail.value === address) {
      codeMessage.value = result.ok ? '验证码已发送，5 分钟内有效，1 分钟后可重发；请检查收件箱和垃圾邮件。' : result.status === 429 ? '验证码发送过于频繁，请稍后再试' : result.message;
      codeMessageType.value = result.ok ? 'ok' : 'err';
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

async function submit() {
  if (loading.value) return;
  function showError(message: string, fieldId?: string) {
    msg.value = message;
    msgType.value = 'err';
    if (fieldId) document.getElementById(fieldId)?.focus();
  }
  if (!configLoaded.value) {
    showError('注册配置尚未加载，请刷新页面重试');
    return;
  }
  const uErr = validateUsername(username.value);
  if (uErr) {
    showError(uErr, 'register-username');
    return;
  }
  if (emailEnabled.value) {
    if (!email.value.trim()) {
      showError('请输入邮箱', 'register-email');
      return;
    }
    if (!validEmail.value || normalizedEmail.value.length > 254) {
      showError('请输入正确的邮箱地址', 'register-email');
      return;
    }
    if (!code.value.trim()) {
      showError('请输入邮箱验证码', 'register-code');
      return;
    }
    if (!/^\d{6}$/.test(code.value.trim())) {
      showError('请输入 6 位数字邮箱验证码', 'register-code');
      return;
    }
  }
  const pErr = validatePassword(password.value);
  if (pErr) {
    showError(pErr, 'register-password');
    return;
  }
  if (password.value.length > 128) {
    showError('密码不能超过 128 位', 'register-password');
    return;
  }
  if (!confirmPassword.value) {
    showError('请再次输入密码', 'register-confirm-password');
    return;
  }
  if (password.value !== confirmPassword.value) {
    showError('两次输入的密码不一致', 'register-confirm-password');
    return;
  }

  loading.value = true;
  clearMessage();

  const result = await postAuthJson('register', '/api/auth/register', {
    username: username.value.trim(),
    password: password.value,
    ...(emailEnabled.value ? { email: email.value.trim(), code: code.value.trim() } : {})
  });
  if (!result.ok) {
    msg.value = result.message;
    msgType.value = 'err';
    loading.value = false;
    return;
  }

  msg.value = '注册成功，正在跳转登录页...';
  msgType.value = 'ok';
  await router.replace('/login');
  loading.value = false;
}

onMounted(() => {
  void redirectIfAuthenticated();
  void fetch('/config').then((response) => response.json()).then((config: { emailEnabled?: boolean }) => {
    emailEnabled.value = Boolean(config.emailEnabled);
    configLoaded.value = true;
  }).catch(() => { msg.value = '暂时无法读取注册配置，请刷新页面'; msgType.value = 'err'; });
});
onBeforeUnmount(() => { if (cooldownTimer !== undefined) window.clearInterval(cooldownTimer); });
</script>

<style scoped>
.form {
  display: grid;
  gap: 12px;
}
.feature-panel { display: grid; gap: 10px; padding: 12px; border: 1px solid #d8deea; border-radius: 10px; background: #f8faff; }
.feature-heading { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
.feature-heading h2 { margin: 0; color: #173c85; font-size: 15px; }
.feature-status { padding: 3px 8px; border-radius: 999px; background: #e8edf5; color: #52627b; font-size: 12px; font-weight: 600; white-space: nowrap; }
.feature-status.available { background: #eaf7ef; color: #15803d; }
.feature-hint { margin: 0; color: #5f6f8a; font-size: 12px; line-height: 1.5; }
.code-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: 8px; }
.code-button { min-height: 42px; padding: 8px 12px; border: 1px solid #1d4ed8; border-radius: 8px; color: #1d4ed8; background: #eff6ff; cursor: pointer; font-size: 13px; font-weight: 600; }
.code-button:disabled { opacity: .55; cursor: not-allowed; }
.code-message { margin: 0; color: #5f6f8a; font-size: 12px; line-height: 1.5; }
.code-message.ok { color: #15803d; }
.code-message.err { color: #b91c1c; }

.divider {
  border: 0;
  border-top: 1px solid #d5dbe6;
  margin: 2px 0 0;
}

.msg {
  margin: 0;
  min-height: 18px;
  font-size: 13px;
  text-align: center;
}

.msg.ok {
  color: #15803d;
}

.msg.err {
  color: #b91c1c;
}

.switch {
  margin: 0;
  color: #111827;
  font-size: 13px;
  text-align: center;
}

.switch a {
  color: #1d4ed8;
  text-decoration: none;
  font-weight: 600;
}

@media (max-width: 640px) {
  .code-row { grid-template-columns: 1fr; }
  .code-button { width: 100%; }
  .msg,
  .switch {
    font-size: 14px;
  }

  .divider {
    margin-top: 4px;
  }
}
</style>
