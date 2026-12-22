<template>
  <AuthLayout title="订阅分发系统">
    <form class="form" @submit.prevent="submit">
      <FormField
        v-model="username"
        :label="mode === 'code' ? '邮箱' : emailEnabled ? '用户名或邮箱' : '用户名'"
        id="login-username"
        name="username"
        :placeholder="mode === 'code' ? '请输入已绑定邮箱' : emailEnabled ? '请输入用户名或邮箱' : '请输入用户名'"
        autocomplete="username"
        :icon-src="usernameIcon"
      />
      <FormField v-if="mode === 'password'"
        v-model="password"
        label="密码"
        id="login-password"
        name="password"
        type="password"
        placeholder="请输入密码"
        autocomplete="current-password"
        :icon-src="passwordIcon"
      />
      <div v-else class="code-row">
        <FormField v-model="code" label="邮箱验证码" id="login-code" name="code" placeholder="6 位验证码" autocomplete="one-time-code" inputmode="numeric" />
        <button type="button" :disabled="sending || !username" @click="sendCode">{{ sending ? '发送中...' : '发送验证码' }}</button>
      </div>
      <TurnstileChallenge v-if="mode === 'code'" ref="turnstile" v-model="turnstileToken" action="email_login" />
      <LoadingButton :loading="loading" :disabled="!username || (mode === 'password' ? !password : !code)" loading-text="登录中..." @click="submit">
        登录
      </LoadingButton>
      <section class="alternative-methods" aria-labelledby="login-methods-title">
        <h2 id="login-methods-title">其他登录方式</h2>
        <button class="mode-button" type="button" :disabled="!emailEnabled" @click="mode = mode === 'password' ? 'code' : 'password'">{{ mode === 'password' ? '邮箱验证码登录' : '返回密码登录' }}{{ emailEnabled ? '' : '（待启用）' }}</button>
        <a v-if="googleEnabled" class="mode-button google-link" href="/api/auth/google/start">使用 Google 登录</a>
        <button v-else class="mode-button" type="button" disabled>Google 登录（待启用）</button>
        <p v-if="!emailEnabled || !googleEnabled" class="feature-hint">未配置的登录方式暂不可用，用户名和密码仍可正常登录。</p>
      </section>
      <p class="msg" :class="{ ok: msgType === 'ok', err: msgType === 'err' }">{{ msg }}</p>
      <hr class="divider" />
      <p class="switch">没有账号？<RouterLink to="/register">立即注册</RouterLink></p>
      <p class="switch"><RouterLink to="/forgot-password">忘记密码？</RouterLink></p>
      <div class="actions">
        <RouterLink class="help-button" to="/help">使用帮助</RouterLink>
      </div>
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
import usernameIcon from '../assets/icons/username.png';
import passwordIcon from '../assets/icons/password.png';

type Session = {
  authenticated?: boolean;
  userType?: 'admin' | 'user';
  dashboard?: string;
};

const router = useRouter();
const username = ref('');
const password = ref('');
const code = ref('');
const mode = ref<'password' | 'code'>('password');
const sending = ref(false);
const turnstileToken = ref('');
const turnstile = ref<{ reset: () => void } | null>(null);
const googleEnabled = ref(false);
const emailEnabled = ref(false);
const loading = ref(false);
const msg = ref('');
const msgType = ref<'ok' | 'err' | ''>('');

function clearMessage() {
  if (!msg.value) return;
  msg.value = '';
  msgType.value = '';
}

watch([username, password], () => {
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
    // No active session, stay on the login page.
  }
}

async function submit() {
  if (!username.value || (mode.value === 'password' ? !password.value : !code.value) || loading.value) return;
  if (!username.value.trim()) {
    msg.value = '请输入用户名';
    msgType.value = 'err';
    return;
  }
  loading.value = true;
  clearMessage();

  const result = mode.value === 'password'
    ? await postAuthJson<{ message?: string; dashboard?: string; userType?: string }>('login', '/api/auth/login', { username: username.value.trim(), password: password.value })
    : await postAuthJson<{ message?: string; dashboard?: string; userType?: string }>('login', '/api/auth/email/login', { email: username.value.trim(), code: code.value.trim() });
  if (!result.ok) {
    msg.value = result.message;
    msgType.value = 'err';
    loading.value = false;
    return;
  }

  msg.value = '登录成功，正在跳转...';
  msgType.value = 'ok';
  await router.replace(getHomePath(result.data.userType as 'admin' | 'user' | undefined, result.data.dashboard));
  loading.value = false;
}

async function sendCode() {
  if (sending.value || !username.value) return;
  sending.value = true;
  const result = await postAuthJson('login', '/api/auth/email/login-code', { email: username.value.trim(), turnstileToken: turnstileToken.value });
  turnstile.value?.reset();
  msg.value = result.ok ? String(result.data.message || '验证码请求已提交') : result.message;
  msgType.value = result.ok ? 'ok' : 'err';
  sending.value = false;
}

onMounted(() => {
  void redirectIfAuthenticated();
  void fetch('/config').then((resp) => resp.json()).then((data: { googleEnabled?: boolean; emailEnabled?: boolean }) => {
    googleEnabled.value = Boolean(data.googleEnabled);
    emailEnabled.value = Boolean(data.emailEnabled);
  }).catch(() => undefined);
  const error = new URLSearchParams(window.location.search).get('error');
  if (error) {
    msg.value = error === 'link_existing_account' ? '此邮箱已有账号，请先用原方式登录后绑定 Google' : 'Google 登录未完成，请重试';
    msgType.value = 'err';
  }
});
</script>

<style scoped>
.form {
  display: grid;
  gap: 12px;
}
.code-row { display: grid; grid-template-columns: 1fr auto; align-items: end; gap: 8px; }
.code-row button, .mode-button { min-height: 42px; padding: 8px 12px; border: 1px solid #1d4ed8; border-radius: 8px; color: #1d4ed8; background: #eff6ff; cursor: pointer; font-size: 13px; font-weight: 600; }
.google-link { display: grid; place-items: center; text-decoration: none; }
.code-row button:disabled, .mode-button:disabled { opacity: .55; cursor: not-allowed; }
.alternative-methods { display: grid; gap: 8px; padding: 12px; border: 1px solid #d8deea; border-radius: 10px; background: #f8faff; }
.alternative-methods h2 { margin: 0; color: #173c85; font-size: 15px; }
.feature-hint { margin: 0; color: #5f6f8a; font-size: 12px; line-height: 1.5; }

.divider {
  border: 0;
  border-top: 1px solid #d5dbe6;
  margin: 2px 0 0;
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

.actions {
  display: flex;
  justify-content: center;
  margin-top: 6px;
}

.help-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 40px;
  padding: 0 16px;
  border: 1px solid #1d4ed8;
  border-radius: 10px;
  background: #eff6ff;
  color: #1d4ed8;
  font-size: 14px;
  font-weight: 600;
  text-decoration: none;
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

@media (max-width: 640px) {
  .code-row { grid-template-columns: 1fr; }
  .msg,
  .switch {
    font-size: 14px;
  }

  .divider {
    margin-top: 4px;
  }

  .help-button {
    width: 100%;
    font-size: 15px;
  }
}
</style>
