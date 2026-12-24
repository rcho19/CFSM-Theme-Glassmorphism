<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import type { ConnectionNotice } from '@/composables/useRealtimeNotices'
import { elapsedText } from '@/utils/format'

defineOptions({ inheritAttrs: false })
const props = defineProps<{ notice: ConnectionNotice }>()
const phases = {
  retry: { icon: 'tabler:refresh', title: '实时连接中断，正在重连…' },
  restored: { icon: 'lucide:circle-check', title: '实时连接已恢复' },
  denied: { icon: 'tabler:plug-connected-x', title: '访问受限，已停止重试' },
  stopped: { icon: 'tabler:plug-connected-x', title: '实时连接不可用，已停止重试' },
} as const
const status = computed(() => phases[props.notice.phase])
const now = ref(Date.now())
watch(() => props.notice.phase, (phase, _, cleanup) => {
  now.value = Date.now()
  if (phase === 'restored') return
  const timer = setInterval(() => { now.value = Date.now() }, 1000)
  cleanup(() => clearInterval(timer))
}, { immediate: true })
</script>

<template>
  <div class="realtime-notice" :data-phase="notice.phase">
    <span class="realtime-notice__icon">
      <AppIcon :name="status.icon" :size="18" />
    </span>
    <div class="realtime-notice__body">
      <strong>{{ status.title }}</strong>
      <div class="realtime-notice__meta">
        <button v-if="notice.phase === 'stopped'" type="button" class="retry-action" @click="notice.retry?.()">
          重新连接
        </button>
        <span v-if="notice.label" class="realtime-notice__source">{{ notice.label }}</span>
        <span aria-live="off">
          {{ notice.phase === 'restored' ? '中断' : '已中断' }} {{ elapsedText(now - notice.since) }}
        </span>
      </div>
    </div>
    <button
      v-if="notice.phase === 'stopped' || notice.phase === 'denied'"
      type="button"
      :aria-label="notice.label ? '关闭连接提示 ' + notice.label : '关闭连接提示'"
      title="关闭提示。请检查网络或访问权限后刷新页面。"
      @click="notice.close()"
    >
      <AppIcon name="tabler:x" :size="16" />
    </button>
  </div>
</template>

<style scoped>
.realtime-notice {
  --tone: var(--amber);
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--tone) 32%, var(--glass-border));
  border-radius: 14px;
  color: var(--ink);
  background: var(--glass-strong);
  box-shadow: var(--shadow-soft);
  backdrop-filter: blur(18px) saturate(145%);
  -webkit-backdrop-filter: blur(18px) saturate(145%);
  transition: border-color 180ms ease;
}

.realtime-notice[data-phase='restored'] { --tone: var(--emerald); }
.realtime-notice[data-phase='denied'],
.realtime-notice[data-phase='stopped'] { --tone: var(--red); }
.realtime-notice__icon,
button {
  display: grid;
  place-items: center;
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 50%;
}

.realtime-notice__icon {
  color: var(--tone);
  background: color-mix(in srgb, var(--tone) 13%, transparent);
  transition: color 180ms ease, background-color 180ms ease;
}

.realtime-notice[data-phase='retry'] svg {
  animation: app-spin 1.4s linear infinite;
}

.realtime-notice__body {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  line-height: 20px;
}

.realtime-notice__meta {
  display: flex;
  gap: 8px;
  font-size: 12px;
  line-height: 18px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.realtime-notice__source {
  overflow: hidden;
  text-overflow: ellipsis;
}

button {
  pointer-events: auto;
  border: none;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.retry-action {
  width: auto;
  height: auto;
  padding: 0;
  font: inherit;
  color: var(--ink);
  text-decoration: underline;
  border-radius: 4px;
}

button:hover,
button:focus-visible {
  background: var(--glass-soft);
  color: var(--ink);
}

@media (prefers-reduced-motion: reduce) {
  .realtime-notice[data-phase='retry'] svg { animation: none; }
}
</style>
