<script setup lang="ts">
import { computed } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import defaultBackground from '@/assets/background/default-background-v2.webp'
import { useBackgroundMedia } from '@/composables/use-background-media'
import { useThemeSettingsStore } from '@/stores/theme-settings'
import { resolveBackgroundSource } from '@/theme/settings'
import { readSiteBackground } from '@/theme/site-background'

/**
 * Komari Background.vue 的媒体与过渡层。CFSM 特有的只有 Vite 默认图 URL、
 * 后台注入背景继承、内嵌图片、配置返回前的冷启动请求门，以及无 Referer 的图片请求。
 */
const theme = useThemeSettingsStore()
const mobile = useMediaQuery('(max-width: 767px)')
const siteBackground = computed(() => {
  // 视口越过断点后，重新读取 CFSM 的桌面/手机背景规则。
  void mobile.value
  return theme.configResolved && typeof document !== 'undefined' ? readSiteBackground(document) : ''
})
const selectedSource = computed(() => theme.runtime.backgroundEnabled ? resolveBackgroundSource(
  theme.resolvedTheme === 'dark'
    ? theme.runtime.darkBackgroundUrl
    : theme.runtime.lightBackgroundUrl,
) : '')
const currentUrl = computed(() => selectedSource.value || siteBackground.value)
const showBackground = computed(() => theme.configResolved && !!currentUrl.value)
const backgroundType = computed(() => selectedSource.value ? theme.runtime.backgroundType : 'image')
const blur = computed(() => theme.runtime.backgroundBlur)
const overlay = computed(() => theme.runtime.backgroundOverlay)
const configResolved = computed(() => theme.configResolved)

const {
  hasCustomBackground,
  showBackgroundOverlay,
  backgroundStyle,
  backgroundContainerStyle,
  overlayStyle,
  showDefaultBackground,
  showLoadingBackground,
  showFallbackBackground,
  showMediaBackground,
  videoRef,
  handleVideoLoaded,
  handleVideoError,
} = useBackgroundMedia(
  showBackground,
  currentUrl,
  backgroundType,
  blur,
  overlay,
  configResolved,
  theme.coldStartBackgroundEnabled,
)
</script>

<template>
  <div
    class="dynamic-background"
    :class="{ 'dynamic-background--custom': hasCustomBackground }"
    :style="backgroundContainerStyle"
    aria-hidden="true"
  >
    <Transition name="fade">
      <div
        v-if="showDefaultBackground"
        class="dynamic-background__default"
        :style="{ backgroundImage: `url(${defaultBackground})` }"
      />
    </Transition>
    <Transition name="fade">
      <div v-if="showLoadingBackground" class="dynamic-background__loading" />
    </Transition>
    <Transition name="fade">
      <div v-if="showFallbackBackground" class="dynamic-background__loading" />
    </Transition>
    <Transition name="fade">
      <div
        v-if="showMediaBackground"
        :key="`${backgroundType}:${currentUrl}`"
        class="dynamic-background__media"
        :style="backgroundStyle"
      >
        <img
          v-if="backgroundType === 'image'"
          class="dynamic-background__image"
          :src="currentUrl"
          alt=""
          decoding="async"
          referrerpolicy="no-referrer"
        >
        <video
          v-else-if="backgroundType === 'video'"
          ref="videoRef"
          class="dynamic-background__video"
          :src="currentUrl"
          loop
          muted
          preload="auto"
          playsinline
          @loadeddata="handleVideoLoaded"
          @canplay="handleVideoLoaded"
          @error="handleVideoError"
        />
      </div>
    </Transition>
    <div v-if="showBackgroundOverlay" class="dynamic-background__overlay" :style="overlayStyle" />
  </div>
</template>
