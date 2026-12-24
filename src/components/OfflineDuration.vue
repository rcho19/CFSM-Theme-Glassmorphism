<script lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { offlineLabel } from '@/utils/format'

// 卡片、列表与详情共用本地时钟，最后一个离线标记卸载时释放。
const now = ref(Date.now())
let users = 0
let timer: ReturnType<typeof setInterval> | undefined
</script>

<script setup lang="ts">
defineProps<{ lastUpdated: number | null }>()
onMounted(() => {
  if (++users === 1) {
    now.value = Date.now()
    timer = setInterval(() => { now.value = Date.now() }, 30_000)
  }
})
onUnmounted(() => {
  if (--users === 0) clearInterval(timer)
})
</script>

<template>
  <span title="离线时长按距末次上报的时间估算">{{ offlineLabel(lastUpdated, now) }}</span>
</template>
