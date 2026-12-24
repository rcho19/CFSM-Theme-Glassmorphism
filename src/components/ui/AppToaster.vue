<script setup lang="ts">
import { Toaster } from 'vue-sonner'
import AppIcon from '@/components/ui/AppIcon.vue'
import 'vue-sonner/style.css'

/**
 * 对齐 Komari `components/ui/sonner`：同一套 `vue-sonner` Toaster，
 * 并用与上游一致的 lucide 图标填充各状态插槽（图标为构建期内联，无运行时 CDN）。
 * 颜色变量映射到本主题的玻璃层次令牌。
 */
</script>

<template>
  <Toaster
    class="app-toaster"
    position="top-center"
    :style="{
      '--normal-bg': 'var(--glass-strong)',
      '--normal-text': 'var(--ink)',
      '--normal-border': 'var(--glass-border)',
      '--border-radius': 'var(--radius-sm)',
    }"
  >
    <template #success-icon>
      <AppIcon name="lucide:circle-check" :size="16" />
    </template>
    <template #info-icon>
      <AppIcon name="lucide:info" :size="16" />
    </template>
    <template #warning-icon>
      <AppIcon name="lucide:triangle-alert" :size="16" />
    </template>
    <template #error-icon>
      <AppIcon name="lucide:octagon-x" :size="16" />
    </template>
    <template #loading-icon>
      <AppIcon class="app-toaster__spin" name="lucide:loader-circle" :size="16" />
    </template>
    <template #close-icon>
      <AppIcon name="lucide:x" :size="16" />
    </template>
  </Toaster>
  <Toaster
    id="realtime"
    class="realtime-toaster"
    position="top-center"
    container-aria-label="实时连接通知"
    :hotkey="['altKey', 'KeyR']"
    :offset="68"
    :mobile-offset="68"
    :gap="8"
    expand
  />
</template>

<style>
/* 独立于路由动画与滚动容器，给 56px 的吸顶导航留出间距。 */
.realtime-toaster[data-sonner-toaster][data-x-position='center'] {
  z-index: 80;
  left: 50%;
  right: auto;
  width: min(304px, 100% - 32px);
  transform: translateX(-50%);
  pointer-events: none;
  font-family: inherit;
}

.realtime-toaster[data-sonner-toaster] [data-sonner-toast] {
  width: 100%;
  pointer-events: none;
  transition: opacity 200ms ease, transform 200ms ease;
}

.realtime-toaster [data-sonner-toast][data-mounted='false'],
.realtime-toaster [data-sonner-toast][data-removed='true'][data-swipe-out='false'] {
  transform: translateY(calc(var(--offset) - 8px));
  transition-duration: 180ms;
}

.realtime-toaster [data-visible='false'] {
  visibility: hidden;
}

.realtime-toaster [data-visible='false'] button,
.realtime-toaster [data-removed='true'] button {
  pointer-events: none;
}

@media (prefers-reduced-motion: reduce) {
  .realtime-toaster[data-sonner-toaster] [data-sonner-toast] {
    transition: none;
  }
}
</style>
