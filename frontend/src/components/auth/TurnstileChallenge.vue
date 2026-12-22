<template>
  <div v-if="enabled" class="challenge">
    <div ref="container" aria-label="人机验证" />
    <p v-if="error" role="alert">人机验证加载失败，请刷新页面重试。</p>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';

type TurnstileApi = {
  render: (element: HTMLElement, options: Record<string, unknown>) => string;
  reset: (id: string) => void;
  remove: (id: string) => void;
};
declare global { interface Window { turnstile?: TurnstileApi } }

const props = defineProps<{ action: string; modelValue: string }>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();
const container = ref<HTMLElement | null>(null);
const enabled = ref(false);
const error = ref(false);
let widgetId: string | null = null;

async function loadScript() {
  if (window.turnstile) return;
  let script = document.querySelector<HTMLScriptElement>('script[data-sm-turnstile]');
  if (!script) {
    script = document.createElement('script');
    script.dataset.smTurnstile = 'true';
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    document.head.append(script);
  }
  await new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => reject(new Error('Turnstile timeout')), 10000);
    const ready = () => { window.clearTimeout(timeout); resolve(); };
    const failed = () => { window.clearTimeout(timeout); reject(new Error('Turnstile load failed')); };
    if (window.turnstile) return ready();
    script!.addEventListener('load', ready, { once: true });
    script!.addEventListener('error', failed, { once: true });
  });
}

function reset() {
  emit('update:modelValue', '');
  if (widgetId && window.turnstile) window.turnstile.reset(widgetId);
}
defineExpose({ reset });

onMounted(async () => {
  try {
    const response = await fetch('/config');
    const config = await response.json() as { turnstileEnabled?: boolean; turnstileSiteKey?: string };
    if (!config.turnstileEnabled) return;
    enabled.value = true;
    await loadScript();
    if (!container.value || !config.turnstileSiteKey || !window.turnstile) throw new Error('Turnstile unavailable');
    widgetId = window.turnstile.render(container.value, {
      sitekey: config.turnstileSiteKey,
      action: props.action,
      callback: (value: string) => emit('update:modelValue', value),
      'expired-callback': () => emit('update:modelValue', ''),
      'error-callback': () => emit('update:modelValue', '')
    });
  } catch { error.value = true; enabled.value = true; }
});
onBeforeUnmount(() => { if (widgetId && window.turnstile) window.turnstile.remove(widgetId); });
</script>

<style scoped>
.challenge { min-height: 64px; }
.challenge p { color: #b91c1c; font-size: 13px; }
</style>
