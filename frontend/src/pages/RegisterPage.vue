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
          <button class="code-button" type="button" :disabled="!emailEnabled || sending || !email" @click="sendCode">{{ sending ? '发送中...' : '发送验证码' }}</button>
        </div>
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
        :disabled="!configLoaded || !username || (emailEnabled && (!email || !code)) || !password || !confirmPassword || password !== confirmPassword"
        loading-text="注册中..."
        @click="submit"
      >
        注册
      </LoadingButton>
      <div class="alternative-method">
        <span>其他注册方式</span>
        <a v-if="googleEnabled" class="google-button" href="/api/auth/google/start">使用 Google 注册</a>
        <button v-else class="google-button" type="button" disabled>Google 注册待启用</button>
      </div>
      <p class="msg" :class="{ ok: msgType === 'ok', err: msgType === 'err' }">{{ msg }}</p>
      <hr class="divider" />
      <p class="switch">已有账号？<RouterLink to="/login">立即登录</RouterLink></p>
    </form>
  </AuthLayout>
</template>

<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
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
const googleEnabled = ref(false);
const configLoaded = ref(false);
const msg = ref('');
const msgType = ref<'ok' | 'err' | ''>('');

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
  if (!emailEnabled.value || sending.value || !email.value) return;
  sending.value = true;
  const result = await postAuthJson('register', '/api/auth/email/register-code', { email: email.value.trim(), turnstileToken: turnstileToken.value });
  turnstile.value?.reset();
  msg.value = result.ok ? '验证码已发送，请检查邮箱' : result.message;
  msgType.value = result.ok ? 'ok' : 'err';
  sending.value = false;
}

async function submit() {
  if (!configLoaded.value || !username.value || !password.value || !confirmPassword.value || loading.value || (emailEnabled.value && (!email.value || !code.value))) return;
  const uErr = validateUsername(username.value);
  if (uErr) {
    msg.value = uErr;
    msgType.value = 'err';
    return;
  }
  const pErr = validatePassword(password.value);
  if (pErr) {
    msg.value = pErr;
    msgType.value = 'err';
    return;
  }
  if (password.value !== confirmPassword.value) {
    msg.value = '两次输入的密码不一致';
    msgType.value = 'err';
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
  void fetch('/config').then((response) => response.json()).then((config: { emailEnabled?: boolean; googleEnabled?: boolean }) => {
    emailEnabled.value = Boolean(config.emailEnabled);
    googleEnabled.value = Boolean(config.googleEnabled);
    configLoaded.value = true;
  }).catch(() => { msg.value = '暂时无法读取注册配置，请刷新页面'; msgType.value = 'err'; });
});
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
.code-button, .google-button { min-height: 42px; padding: 8px 12px; border: 1px solid #1d4ed8; border-radius: 8px; color: #1d4ed8; background: #eff6ff; cursor: pointer; font-size: 13px; font-weight: 600; }
.code-button:disabled, .google-button:disabled { opacity: .55; cursor: not-allowed; }
.alternative-method { display: grid; gap: 8px; text-align: center; }
.alternative-method span { color: #64748b; font-size: 12px; }
.google-button { display: grid; place-items: center; text-decoration: none; }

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
