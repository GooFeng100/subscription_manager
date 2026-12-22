<template>
  <AuthLayout title="订阅分发系统">
    <form class="form" @submit.prevent="submit">
      <FormField
        v-model="username"
        label="用户名或邮箱"
        id="login-username"
        name="username"
        placeholder="请输入用户名或已绑定邮箱"
        autocomplete="username"
        :icon-src="usernameIcon"
      />
      <div v-if="isEmail" class="email-mode">
        <span class="mode-label">邮箱登录方式</span>
        <div class="mode-options" role="group" aria-label="邮箱登录方式">
          <button type="button" :class="{ active: mode === 'password' }" :aria-pressed="mode === 'password'" @click="mode = 'password'">密码</button>
          <button type="button" :class="{ active: mode === 'code' }" :aria-pressed="mode === 'code'" :disabled="!emailEnabled || !validEmail" @click="mode = 'code'">验证码{{ emailEnabled ? '' : '（待启用）' }}</button>
        </div>
        <p v-if="!emailEnabled" class="mode-hint">邮箱验证码暂未启用，可使用已绑定邮箱和密码登录。</p>
      </div>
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
        <button type="button" :disabled="sending || !validEmail || !emailEnabled" @click="sendCode">{{ sending ? '发送中...' : '发送验证码' }}</button>
      </div>
      <TurnstileChallenge v-if="mode === 'code'" ref="turnstile" v-model="turnstileToken" action="email_login" />
      <LoadingButton :loading="loading" :disabled="!username || (mode === 'password' ? !password : !validEmail || !emailEnabled || !code)" loading-text="登录中..." @click="submit">
        登录
      </LoadingButton>
      <div class="google-method">
        <span>其他登录方式</span>
        <a v-if="googleEnabled" class="google-button" href="/api/auth/google/start"><img :src="googleIcon" alt="" aria-hidden="true" />使用 Google 登录</a>
        <button v-else class="google-button" type="button" disabled><img :src="googleIcon" alt="" aria-hidden="true" />Google 登录（待启用）</button>
      </div>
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
import { computed, onMounted, ref, watch } from 'vue';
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
import googleIcon from '../assets/icons/google.png';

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
const isEmail = computed(() => username.value.trim().includes('@'));
const validEmail = computed(() => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(username.value.trim()));

function clearMessage() {
  if (!msg.value) return;
  msg.value = '';
  msgType.value = '';
}

watch(username, () => {
  code.value = '';
  turnstileToken.value = '';
  if (!isEmail.value) mode.value = 'password';
});

watch([username, password, code], () => {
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
  if (!username.value || (mode.value === 'password' ? !password.value : !validEmail.value || !emailEnabled.value || !code.value) || loading.value) return;
  if (!username.value.trim()) {
    msg.value = '请输入用户名或邮箱';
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
  if (sending.value || !emailEnabled.value || !validEmail.value) return;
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
.code-row button { min-height: 42px; padding: 8px 12px; border: 1px solid #1d4ed8; border-radius: 8px; color: #1d4ed8; background: #eff6ff; cursor: pointer; font-size: 13px; font-weight: 600; }
.code-row button:disabled { opacity: .55; cursor: not-allowed; }
.email-mode { display: grid; gap: 7px; }
.mode-label { color: #111827; font-size: 14px; font-weight: 600; }
.mode-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.mode-options button { min-height: 42px; border: 1px solid #c8d0dd; border-radius: 8px; background: #fff; color: #364a70; cursor: pointer; font-weight: 600; }
.mode-options button.active { border-color: #2f64df; background: #eff6ff; color: #1d4ed8; }
.mode-options button:disabled { opacity: .55; cursor: not-allowed; }
.mode-hint { margin: 0; color: #5f6f8a; font-size: 12px; line-height: 1.5; }
.google-method { display: grid; gap: 8px; text-align: center; }
.google-method > span { color: #64748b; font-size: 12px; }
.google-button { display: flex; align-items: center; justify-content: center; gap: 10px; min-height: 42px; box-sizing: border-box; padding: 8px 12px; border: 1px solid #dadce0; border-radius: 8px; background: #fff; color: #1f1f1f; cursor: pointer; font-size: 14px; font-weight: 600; text-decoration: none; }
.google-button img { display: block; width: 20px; height: 20px; object-fit: contain; }
.google-button:disabled { opacity: .55; cursor: not-allowed; }
.google-button:not(:disabled):hover { background: #f8faff; }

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
