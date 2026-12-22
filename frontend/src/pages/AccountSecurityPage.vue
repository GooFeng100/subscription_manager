<template>
  <UserMobileLayout title="账号安全" subtitle="管理登录方式、密码与登录设备">
    <section class="panel" aria-labelledby="security-email-title">
      <div class="panel-heading">
        <h2 id="security-email-title">邮箱验证</h2>
        <span class="status-pill" :class="{ active: emailEnabled }">{{ emailEnabled ? '已启用' : '待启用' }}</span>
      </div>
      <p class="summary">当前邮箱：<strong>{{ identities.email || '尚未绑定' }}</strong></p>
      <p v-if="!emailEnabled && !identities.email" class="hint-box">邮件服务尚未配置，邮箱绑定暂不可用。</p>
      <button v-if="identityReady && !identities.email && emailEnabled && !emailFormOpen" class="btn primary" type="button" :disabled="busy" @click="openEmailForm">绑定</button>
      <button v-if="identityReady && identities.email && !emailUnbindOpen" class="btn secondary" type="button" :disabled="busy" @click="openEmailUnbind">解除绑定</button>
      <p v-if="emailNotice" role="status" class="feedback">{{ emailNotice }}</p>
      <div v-if="!identities.email && emailEnabled && emailFormOpen" class="panel-fields">
        <label for="security-email">邮箱</label>
        <input id="security-email" v-model="email" type="email" autocomplete="email" placeholder="请输入邮箱" :disabled="sendingBindCode" />
        <label v-if="identities.hasPassword" for="security-password">当前密码</label>
        <input v-if="identities.hasPassword" id="security-password" v-model="password" type="password" autocomplete="current-password" placeholder="用于确认本人操作" :disabled="sendingBindCode" />
        <p v-if="sameEmailBound" class="summary">该邮箱已绑定当前账号，无需重复绑定。</p>
        <TurnstileChallenge ref="turnstile" v-model="turnstileToken" action="email_bind" />
        <button class="btn secondary" type="button" :disabled="busy || sendingBindCode || resendSeconds > 0 || !validEmail || (identities.hasPassword && !password) || sameEmailBound" @click="sendBindCode">{{ sendingBindCode ? '发送中...' : resendSeconds > 0 ? `请 ${resendCountdown} 后重发` : '发送邮箱验证码' }}</button>
        <p v-if="sendMessage" :role="sendError ? 'alert' : 'status'" class="feedback" :class="{ error: sendError }">{{ sendMessage }}</p>
        <label for="security-code">邮箱验证码</label>
        <input id="security-code" v-model="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="6 位验证码" />
        <button class="btn primary" type="button" :disabled="busy || sendingBindCode || !/^\d{6}$/.test(code.trim()) || !validEmail || (identities.hasPassword && !password) || sameEmailBound" @click="bindEmail">{{ busy ? '处理中...' : '确认绑定' }}</button>
        <p v-if="bindMessage" :role="bindError ? 'alert' : 'status'" class="feedback" :class="{ error: bindError }">{{ bindMessage }}</p>
        <button class="btn secondary" type="button" :disabled="busy || sendingBindCode" @click="closeEmailForm">取消</button>
      </div>
      <div v-if="identities.email && emailUnbindOpen" class="panel-fields" role="group" aria-label="解除邮箱绑定确认">
        <p class="hint-box">确定解除绑定 {{ identities.email }} 吗？解除后将无法通过该邮箱登录或找回密码。</p>
        <button class="btn primary" type="button" :disabled="busy" @click="unbindEmail">{{ busy ? '处理中...' : '确认解除绑定' }}</button>
        <p v-if="unbindMessage" :role="unbindError ? 'alert' : 'status'" class="feedback" :class="{ error: unbindError }">{{ unbindMessage }}</p>
        <button class="btn secondary" type="button" :disabled="busy" @click="closeEmailUnbind">取消</button>
      </div>
    </section>

    <section class="panel" aria-labelledby="security-google-title">
      <div class="panel-heading">
        <h2 id="security-google-title">Google 账号</h2>
        <span class="status-pill" :class="{ active: googleEnabled }">{{ googleEnabled ? '已启用' : '待启用' }}</span>
      </div>
      <p class="summary">绑定状态：<strong>{{ identities.google ? '已绑定' : '尚未绑定' }}</strong></p>
      <p v-if="identities.google" class="summary">Google 账号：<strong>{{ identities.googleEmail || '下次使用 Google 登录后显示' }}</strong></p>
      <p v-if="!googleEnabled && !identities.google" class="hint-box">Google 登录尚未配置，绑定功能暂不可用。</p>
      <p v-if="identities.google && !identities.hasPassword" class="hint-box">这是当前账号的登录方式。请先绑定邮箱并设置密码，再解除 Google 绑定。</p>
      <div v-if="(googleEnabled || identities.google) && identities.hasPassword" class="panel-fields">
        <label for="security-google-password">当前密码</label>
        <input id="security-google-password" v-model="googlePassword" type="password" autocomplete="current-password" placeholder="用于确认本人操作" />
        <button v-if="!identities.google && googleEnabled" class="btn primary google-bind" type="button" :disabled="busy || !googlePassword" @click="bindGoogle"><img :src="googleIcon" alt="" aria-hidden="true" />使用 Google 授权绑定</button>
        <button v-else-if="identities.google" class="btn secondary" type="button" :disabled="busy || !googlePassword" @click="unbindGoogle">解绑 Google 账号</button>
      </div>
    </section>

    <section class="panel" aria-labelledby="security-password-title">
      <h2 id="security-password-title">账号密码</h2>
      <p v-if="!identities.hasPassword" class="summary">此账号通过 Google 创建，尚未设置本站密码。</p>
      <RouterLink v-if="!identities.hasPassword && identities.email" class="btn secondary" to="/forgot-password">通过邮箱验证码设置密码</RouterLink>
      <p v-else-if="!identities.hasPassword" class="hint-box">先绑定邮箱，再通过邮箱验证码设置密码。Google 登录不需要本站密码。</p>
      <p v-else class="summary">定期更新密码，修改后需要重新登录。</p>
      <form v-if="identities.hasPassword" class="panel-fields" @submit.prevent="changePassword">
        <label for="security-old-password">当前密码</label>
        <input id="security-old-password" v-model="oldPassword" name="oldPassword" type="password" autocomplete="current-password" placeholder="请输入当前密码" />
        <label for="security-new-password">新密码</label>
        <input id="security-new-password" v-model="newPassword" name="newPassword" type="password" autocomplete="new-password" placeholder="至少 8 位" />
        <p class="summary">密码至少 8 位。</p>
        <button class="btn primary" type="submit" :disabled="busy || changingPassword">{{ changingPassword ? '提交中...' : '确认修改' }}</button>
        <p v-if="passwordMessage" role="status" class="feedback" :class="{ error: passwordError }">{{ passwordMessage }}</p>
      </form>
    </section>

    <section class="panel" aria-labelledby="security-sessions-title">
      <div class="panel-heading">
        <h2 id="security-sessions-title">登录设备</h2>
        <span class="status-pill active">{{ sessions.length }} 台</span>
      </div>
      <p class="summary">查看当前设备并退出不再使用的会话。</p>
      <ul v-if="sessions.length" class="session-list">
        <li v-for="item in sessions" :key="item.id">
          <div class="session-detail">
            <strong>{{ item.userAgent || '未知设备' }}</strong>
            <span>{{ item.ip || '未知位置' }} · {{ item.loginAt ? new Date(item.loginAt).toLocaleString() : '时间未知' }}</span>
            <span v-if="item.current" class="current-label">当前设备</span>
          </div>
          <button v-if="!item.current" class="btn secondary session-action" type="button" :disabled="busy" @click="revoke(item.id)">退出</button>
        </li>
      </ul>
      <p v-else class="hint-box">暂无可显示的登录设备。</p>
      <button class="btn secondary" type="button" :disabled="busy || !sessions.some((item) => !item.current)" @click="revokeOthers">退出其他设备</button>
    </section>
    <p role="status" class="feedback" :class="{ error }">{{ message }}</p>
  </UserMobileLayout>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import UserMobileLayout from '../components/user/UserMobileLayout.vue';
import TurnstileChallenge from '../components/auth/TurnstileChallenge.vue';
import { api } from '../lib/api';
import { redirectToLogin } from '../lib/auth-navigation';
import googleIcon from '../assets/icons/google.png';

type SessionItem = { id: string; current: boolean; ip: string | null; userAgent: string | null; loginAt: number | null };
const identities = ref<{ email: string | null; google: boolean; googleEmail: string | null; hasPassword: boolean }>({ email: null, google: false, googleEmail: null, hasPassword: true });
const sessions = ref<SessionItem[]>([]);
const googleEnabled = ref(false);
const emailEnabled = ref(false);
const identityReady = ref(false);
const emailFormOpen = ref(false);
const emailUnbindOpen = ref(false);
const emailNotice = ref('');
const email = ref('');
const password = ref('');
const unbindMessage = ref('');
const unbindError = ref(false);
const sendingBindCode = ref(false);
const sendMessage = ref('');
const sendError = ref(false);
const bindMessage = ref('');
const bindError = ref(false);
const cooldownEmail = ref('');
const cooldownUntil = ref(0);
const cooldownNow = ref(Date.now());
const normalizedEmail = computed(() => email.value.trim().toLowerCase());
const validEmail = computed(() => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail.value));
const sameEmailBound = computed(() => Boolean(identities.value.email && identities.value.email.toLowerCase() === normalizedEmail.value));
const resendSeconds = computed(() => cooldownEmail.value === normalizedEmail.value ? Math.max(0, Math.ceil((cooldownUntil.value - cooldownNow.value) / 1000)) : 0);
const resendCountdown = computed(() => `${Math.floor(resendSeconds.value / 60)}:${String(resendSeconds.value % 60).padStart(2, '0')}`);
let cooldownTimer: number | undefined;
const googlePassword = ref('');
const oldPassword = ref('');
const newPassword = ref('');
const changingPassword = ref(false);
const passwordMessage = ref('');
const passwordError = ref(false);
const code = ref('');
const busy = ref(false);
const turnstileToken = ref('');
const turnstile = ref<{ reset: () => void } | null>(null);
const message = ref('');
const error = ref(false);

async function load() {
  try {
    const current = await api<{ email: string | null; google: boolean; googleEmail?: string | null; hasPassword?: boolean }>('/api/auth/identities');
    identities.value = { ...current, googleEmail: current.googleEmail ?? null, hasPassword: current.hasPassword !== false };
    identityReady.value = true;
    sessions.value = (await api<{ sessions: SessionItem[] }>('/api/auth/sessions')).sessions;
    const config = await api<{ googleEnabled?: boolean; emailEnabled?: boolean }>('/config');
    googleEnabled.value = Boolean(config.googleEnabled);
    emailEnabled.value = Boolean(config.emailEnabled);
  } catch (e) { message.value = (e as Error).message; error.value = true; }
}

function openEmailForm() {
  emailNotice.value = '';
  emailFormOpen.value = true;
}

function closeEmailForm() {
  emailFormOpen.value = false;
  email.value = '';
  password.value = '';
  code.value = '';
  sendMessage.value = '';
  bindMessage.value = '';
  turnstileToken.value = '';
}

function openEmailUnbind() {
  emailNotice.value = '';
  unbindMessage.value = '';
  emailUnbindOpen.value = true;
}

function closeEmailUnbind() {
  emailUnbindOpen.value = false;
  unbindMessage.value = '';
}

async function action(task: () => Promise<void>) {
  busy.value = true;
  message.value = '';
  try { await task(); error.value = false; await load(); }
  catch (e) { message.value = (e as Error).message; error.value = true; }
  finally { busy.value = false; }
}

function startBindCooldown(address: string) {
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
async function sendBindCode() {
  if (busy.value || sendingBindCode.value || resendSeconds.value > 0 || !validEmail.value || (identities.value.hasPassword && !password.value) || sameEmailBound.value) return;
  const address = normalizedEmail.value;
  sendingBindCode.value = true;
  sendMessage.value = '正在发送验证码...';
  sendError.value = false;
  try {
    const result = await api<{ ok?: boolean; message?: string }>('/api/auth/email/bind-code', {
      method: 'POST',
      body: JSON.stringify({ email: address, ...(identities.value.hasPassword ? { password: password.value } : {}), turnstileToken: turnstileToken.value })
    });
    if (result.ok === false) throw new Error(result.message || '发送失败，请稍后再试');
    startBindCooldown(address);
    sendMessage.value = `验证码已发送至 ${address}，5 分钟内有效，1 分钟后可重发；请检查收件箱和垃圾邮件。`;
  } catch (e) {
    sendMessage.value = (e as Error).message;
    sendError.value = true;
  } finally {
    turnstile.value?.reset();
    sendingBindCode.value = false;
  }
}
async function bindEmail() {
  if (busy.value || sendingBindCode.value || !validEmail.value || !/^\d{6}$/.test(code.value.trim()) || (identities.value.hasPassword && !password.value) || sameEmailBound.value) return;
  busy.value = true;
  bindMessage.value = '正在验证邮箱...';
  bindError.value = false;
  try {
    const result = await api<{ email: string }>('/api/auth/email/bind', { method: 'POST', body: JSON.stringify({ email: normalizedEmail.value, code: code.value.trim(), ...(identities.value.hasPassword ? { password: password.value } : {}) }) });
    identities.value = { ...identities.value, email: result.email };
    closeEmailForm();
    emailNotice.value = '邮箱已验证并绑定';
  } catch (e) {
    bindMessage.value = (e as Error).message;
    bindError.value = true;
  } finally {
    busy.value = false;
  }
}
async function unbindEmail() {
  if (busy.value || !emailUnbindOpen.value || !identities.value.email) return;
  busy.value = true;
  unbindMessage.value = '正在解除绑定...';
  unbindError.value = false;
  try {
    await api('/api/auth/email/unbind', { method: 'POST', body: JSON.stringify({ confirm: true }) });
    identities.value = { ...identities.value, email: null };
    closeEmailUnbind();
    emailNotice.value = '邮箱已解除绑定';
  } catch (e) {
    unbindMessage.value = (e as Error).message;
    unbindError.value = true;
  } finally {
    busy.value = false;
  }
}
function bindGoogle() {
  void action(async () => {
    const result = await api<{ url: string }>('/api/auth/google/bind/start', { method: 'POST', body: JSON.stringify({ password: googlePassword.value }) });
    window.location.assign(result.url);
  });
}
function unbindGoogle() {
  void action(async () => {
    await api('/api/auth/google/unbind', { method: 'POST', body: JSON.stringify({ password: googlePassword.value }) });
    message.value = 'Google 账号已解绑';
    googlePassword.value = '';
  });
}
async function changePassword() {
  if (busy.value || changingPassword.value) return;
  if (oldPassword.value.length < 8 || newPassword.value.length < 8) {
    passwordMessage.value = '当前密码和新密码都至少需要 8 位';
    passwordError.value = true;
    return;
  }
  changingPassword.value = true;
  passwordMessage.value = '';
  try {
    const result = await api<{ ok?: boolean; message?: string }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ oldPassword: oldPassword.value, newPassword: newPassword.value })
    });
    if (result.ok === false) {
      passwordMessage.value = result.message || '修改失败，请检查当前密码';
      passwordError.value = true;
      return;
    }
    oldPassword.value = '';
    newPassword.value = '';
    passwordMessage.value = result.message || '密码已修改，请重新登录';
    passwordError.value = false;
    window.setTimeout(redirectToLogin, 600);
  } catch (e) {
    const detail = (e as Error).message;
    passwordMessage.value = detail === 'Invalid request payload' ? '请输入 8–128 位的新旧密码' : detail;
    passwordError.value = true;
  } finally {
    changingPassword.value = false;
  }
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
watch(email, () => {
  code.value = '';
  sendMessage.value = '';
  sendError.value = false;
  bindMessage.value = '';
  bindError.value = false;
});
onBeforeUnmount(() => { if (cooldownTimer !== undefined) window.clearInterval(cooldownTimer); });
</script>

<style scoped>
.panel { display: grid; gap: 12px; padding: 16px; margin-bottom: 14px; border: 1px solid #d9e3f2; border-radius: 16px; background: linear-gradient(180deg, #fff 0%, #fbfcff 100%); box-shadow: 0 8px 24px rgba(42, 83, 151, .06); }
.panel h2 { margin: 0; color: #173c85; font-size: 18px; line-height: 1.2; }
.panel-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.status-pill { padding: 4px 9px; border-radius: 999px; background: #e8edf5; color: #52627b; font-size: 12px; font-weight: 700; white-space: nowrap; }
.status-pill.active { background: #eaf7ef; color: #15803d; }
.summary { margin: 0; color: #52627b; font-size: 13px; line-height: 1.5; }
.summary strong { color: #142c52; font-weight: 600; overflow-wrap: anywhere; }
.hint-box { margin: 0; padding: 10px 12px; border: 1px solid #d8deea; border-radius: 10px; background: #f8faff; color: #5f6f8a; font-size: 13px; line-height: 1.5; }
.panel-fields { display: grid; gap: 9px; }
.panel-fields label { color: #364a70; font-size: 13px; }
.panel-fields input { width: 100%; min-height: 42px; box-sizing: border-box; padding: 9px 11px; border: 1px solid #c8d4ea; border-radius: 10px; background: #fff; color: #142c52; }
.panel-fields input:focus-visible { outline: 2px solid #2c63de; outline-offset: 1px; }
.google-bind { display: flex; align-items: center; justify-content: center; gap: 8px; }
.google-bind img { width: 20px; height: 20px; object-fit: contain; }
.btn { min-height: 42px; padding: 9px 12px; border: 1px solid #2c63de; border-radius: 10px; font-weight: 700; cursor: pointer; }
.btn.primary { color: #fff; background: #2c63de; }
.btn.secondary { color: #1d4ed8; background: #eff6ff; }
.btn:disabled { opacity: .55; cursor: not-allowed; }
.session-list { list-style: none; padding: 0; margin: 0; }
.session-list li { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 0; border-bottom: 1px solid #e6ebf5; }
.session-detail { display: grid; gap: 4px; min-width: 0; overflow-wrap: anywhere; }
.session-detail strong { color: #142c52; font-size: 13px; }
.session-detail span { color: #5f6f8a; font-size: 12px; }
.session-detail .current-label { color: #15803d; font-weight: 700; }
.session-action { flex: 0 0 auto; }
.feedback { margin: 0; min-height: 20px; color: #3760af; font-size: 13px; }
.feedback.error { color: #b91c1c; }
@media (max-width: 640px) { .panel { padding: 14px; border-radius: 14px; } .panel h2 { font-size: 19px; } .panel-fields input, .btn { font-size: 16px; } }
</style>
