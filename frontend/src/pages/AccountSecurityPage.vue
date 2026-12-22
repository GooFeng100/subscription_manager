<template>
  <UserMobileLayout title="账号安全" subtitle="管理邮箱、Google 账号和登录设备">
    <section v-if="emailEnabled" class="panel">
      <h2>邮箱</h2>
      <p>当前邮箱：{{ identities.email || '尚未绑定' }}</p>
      <label for="security-email">新邮箱</label>
      <input id="security-email" v-model="email" type="email" autocomplete="email" placeholder="请输入邮箱" />
      <label for="security-password">当前密码</label>
      <input id="security-password" v-model="password" type="password" autocomplete="current-password" placeholder="用于确认本人操作" />
      <TurnstileChallenge ref="turnstile" v-model="turnstileToken" action="email_bind" />
      <button type="button" :disabled="busy || !email || !password" @click="sendBindCode">发送邮箱验证码</button>
      <label for="security-code">验证码</label>
      <input id="security-code" v-model="code" inputmode="numeric" autocomplete="one-time-code" placeholder="6 位验证码" />
      <button type="button" :disabled="busy || !code || !password" @click="bindEmail">{{ identities.email ? '更换邮箱' : '绑定邮箱' }}</button>
    </section>

    <section v-if="googleEnabled || identities.google" class="panel">
      <h2>Google 账号</h2>
      <p>{{ identities.google ? '已绑定' : '尚未绑定' }}</p>
      <button v-if="!identities.google && googleEnabled" type="button" :disabled="busy || !password" @click="bindGoogle">绑定 Google 账号</button>
      <button v-else-if="identities.google" type="button" :disabled="busy || !password" @click="unbindGoogle">解绑 Google 账号</button>
      <p class="hint">绑定和解绑时需要在上方输入当前密码。</p>
    </section>

    <section class="panel">
      <h2>登录设备</h2>
      <button type="button" :disabled="busy" @click="revokeOthers">退出其他设备</button>
      <ul>
        <li v-for="item in sessions" :key="item.id">
          <span>{{ item.userAgent || '未知设备' }} · {{ item.ip || '未知位置' }}<br />{{ item.loginAt ? new Date(item.loginAt).toLocaleString() : '' }} {{ item.current ? '（当前设备）' : '' }}</span>
          <button v-if="!item.current" type="button" :disabled="busy" @click="revoke(item.id)">退出</button>
        </li>
      </ul>
    </section>
    <p role="status" :class="{ error }">{{ message }}</p>
  </UserMobileLayout>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import UserMobileLayout from '../components/user/UserMobileLayout.vue';
import TurnstileChallenge from '../components/auth/TurnstileChallenge.vue';
import { api } from '../lib/api';

type SessionItem = { id: string; current: boolean; ip: string | null; userAgent: string | null; loginAt: number | null };
const identities = ref<{ email: string | null; google: boolean }>({ email: null, google: false });
const sessions = ref<SessionItem[]>([]);
const googleEnabled = ref(false);
const emailEnabled = ref(false);
const email = ref('');
const password = ref('');
const code = ref('');
const busy = ref(false);
const turnstileToken = ref('');
const turnstile = ref<{ reset: () => void } | null>(null);
const message = ref('');
const error = ref(false);

async function load() {
  try {
    identities.value = await api('/api/auth/identities');
    sessions.value = (await api<{ sessions: SessionItem[] }>('/api/auth/sessions')).sessions;
    const config = await api<{ googleEnabled?: boolean; emailEnabled?: boolean }>('/config');
    googleEnabled.value = Boolean(config.googleEnabled);
    emailEnabled.value = Boolean(config.emailEnabled);
  } catch (e) { message.value = (e as Error).message; error.value = true; }
}

async function action(task: () => Promise<void>) {
  busy.value = true;
  message.value = '';
  try { await task(); error.value = false; await load(); }
  catch (e) { message.value = (e as Error).message; error.value = true; }
  finally { busy.value = false; }
}

function sendBindCode() {
  void action(async () => {
    try { await api('/api/auth/email/bind-code', { method: 'POST', body: JSON.stringify({ email: email.value.trim(), password: password.value, turnstileToken: turnstileToken.value }) }); }
    finally { turnstile.value?.reset(); }
    message.value = '验证码已发送';
  });
}
function bindEmail() {
  void action(async () => {
    await api('/api/auth/email/bind', { method: 'POST', body: JSON.stringify({ email: email.value.trim(), code: code.value.trim(), password: password.value }) });
    message.value = '邮箱已验证并绑定';
    code.value = '';
  });
}
function bindGoogle() {
  void action(async () => {
    const result = await api<{ url: string }>('/api/auth/google/bind/start', { method: 'POST', body: JSON.stringify({ password: password.value }) });
    window.location.assign(result.url);
  });
}
function unbindGoogle() {
  void action(async () => {
    await api('/api/auth/google/unbind', { method: 'POST', body: JSON.stringify({ password: password.value }) });
    message.value = 'Google 账号已解绑';
  });
}
function revokeOthers() {
  void action(async () => {
    await api('/api/auth/sessions/revoke-others', { method: 'POST', body: '{}' });
    message.value = '其他设备已退出';
  });
}
function revoke(id: string) {
  void action(async () => {
    await api(`/api/auth/sessions/${id}`, { method: 'DELETE' });
    message.value = '设备已退出';
  });
}

onMounted(() => {
  void load();
  const query = new URLSearchParams(window.location.search);
  if (query.has('error')) { message.value = 'Google 账号绑定失败或已被使用'; error.value = true; }
  else if (query.has('google')) message.value = 'Google 账号已绑定';
});
</script>

<style scoped>
.panel { display: grid; gap: 9px; padding: 16px; margin-bottom: 14px; border: 1px solid #d8deea; border-radius: 12px; }
.panel h2 { margin: 0; font-size: 18px; }
.panel p { margin: 0; }
.panel label { font-size: 13px; }
.panel input { min-height: 42px; padding: 8px; border: 1px solid #c8d4ea; border-radius: 8px; }
.panel button { min-height: 42px; padding: 8px 12px; color: #fff; background: #2c63de; border: 0; border-radius: 8px; cursor: pointer; }
.panel button:disabled { opacity: .5; cursor: not-allowed; }
.panel ul { list-style: none; padding: 0; margin: 0; }
.panel li { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 0; border-bottom: 1px solid #e6ebf5; overflow-wrap: anywhere; }
.panel li span { min-width: 0; }
.panel .hint { font-size: 12px; color: #687b98; }
.error { color: #b91c1c; }
</style>
