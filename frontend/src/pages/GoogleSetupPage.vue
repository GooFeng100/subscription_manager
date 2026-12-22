<template>
  <AuthLayout title="完成 Google 注册">
    <form class="form" @submit.prevent="complete">
      <p>请设置用户名和备用密码。以后也可以使用用户名和密码登录。</p>
      <FormField v-model="username" label="用户名" id="google-username" name="username" autocomplete="username" placeholder="8-64 位字母或数字，以字母开头" />
      <FormField v-model="password" label="备用密码" id="google-password" name="password" type="password" autocomplete="new-password" placeholder="至少 8 位" />
      <FormField v-model="confirm" label="确认密码" id="google-confirm" name="confirm" type="password" autocomplete="new-password" placeholder="再次输入密码" />
      <LoadingButton :loading="loading" :disabled="!username || !password || password !== confirm" loading-text="创建中..." @click="complete">完成注册</LoadingButton>
      <p role="status" class="error">{{ message }}</p>
    </form>
  </AuthLayout>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import AuthLayout from '../components/auth/AuthLayout.vue';
import FormField from '../components/ui/FormField.vue';
import LoadingButton from '../components/ui/LoadingButton.vue';
import { postAuthJson } from '../lib/auth-request';
import { validatePassword, validateUsername } from '../lib/validators';

const router = useRouter();
const username = ref('');
const password = ref('');
const confirm = ref('');
const loading = ref(false);
const message = ref('');
async function complete() {
  message.value = validateUsername(username.value) || validatePassword(password.value) || (password.value !== confirm.value ? '两次密码不一致' : '');
  if (message.value) return;
  loading.value = true;
  const result = await postAuthJson('register', '/api/auth/google/complete', { username: username.value.trim(), password: password.value });
  if (result.ok) await router.replace('/dashboard');
  else message.value = result.message;
  loading.value = false;
}
</script>

<style scoped>
.form { display: grid; gap: 12px; }
.error { color: #b91c1c; }
</style>
