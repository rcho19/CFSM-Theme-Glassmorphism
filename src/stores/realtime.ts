import { computed, ref } from 'vue'
import { defineStore, storeToRefs } from 'pinia'
import {
  createDashboardRealtime,
  sanitizeSubscriptionIds,
  type DashboardRealtimeController,
} from '@/services/cfsm'
import { useAppStore } from './app'
import { useServersStore } from './servers'

export type DashboardRealtimeStatus =
  | 'idle'
  | 'connecting'
  | 'live'
  | 'reconnecting'
  | 'unavailable'
  | 'timed-out'
  | 'paused'

export const useRealtimeStore = defineStore('realtime', () => {
  const app = useAppStore()
  const servers = useServersStore()
  const { sourceStates } = storeToRefs(servers)
  const timedOut = ref(false)
  const paused = ref(false)
  let controller: DashboardRealtimeController | null = null
  let staleTimer: ReturnType<typeof setInterval> | null = null

  const sourceCount = computed(() => Object.keys(sourceStates.value).length)
  const openSourceCount = computed(() => Object.values(sourceStates.value).filter(
    (state) => state === 'open',
  ).length)
  const status = computed<DashboardRealtimeStatus>(() => {
    if (timedOut.value) return 'timed-out'
    if (paused.value) return 'paused'
    const states = Object.values(sourceStates.value)
    if (states.includes('backoff') || states.includes('reconnecting')) return 'reconnecting'
    if (states.includes('unavailable') || states.includes('denied')) return 'unavailable'
    if (openSourceCount.value > 0 && openSourceCount.value === sourceCount.value) return 'live'
    if (states.includes('connecting')) return 'connecting'
    return 'idle'
  })

  function stop(): void {
    controller?.dispose()
    controller = null
    if (staleTimer !== null) globalThis.clearInterval(staleTimer)
    staleTimer = null
    sourceStates.value = {}
    timedOut.value = false
    paused.value = false
  }

  function start(refreshRest: () => Promise<void>): void {
    stop()
    controller = createDashboardRealtime({
      getSources: () => servers.collections.map((collection) => ({
        base: collection.source.base,
        ids: collection.servers.map((server) => server.id),
      })),
      getTimeoutMinutes: () => app.config?.frontendWebsocketTimeoutMinutes ?? 0,
      refreshRest,
      onSampleBatches: batches => servers.applyRealtimeBatches(batches),
      onSourceState: servers.setSourceState,
      onTimeoutChange: active => { timedOut.value = active },
      onPausedChange: active => {
        paused.value = active
        if (active) {
          for (const [base, state] of Object.entries(sourceStates.value)) {
            if (state === 'timed-out') servers.setSourceState(base, 'paused')
          }
        }
      },
    })
    controller.start()
    // 连接中断时只能保留来源快照，不能据此推断所有节点离线。
    staleTimer = globalThis.setInterval(() => {
      const active = new Map(servers.collections
        .filter(item => sourceStates.value[item.source.base] === 'open')
        .map(item => [item.source.base, new Set(sanitizeSubscriptionIds(item.servers.map(node => node.id)))]))
      servers.expireStaleServers(Date.now(), node => active.get(node.source.base)?.has(node.id) === true)
    }, 30_000)
  }

  function sync(): void {
    controller?.sync()
  }

  function retry(base: string): void {
    controller?.retry(base)
  }

  function continueAfterTimeout(): void {
    controller?.continueAfterTimeout()
  }

  function pauseAfterTimeout(): void {
    controller?.pauseAfterTimeout()
  }

  function resume(): void {
    controller?.resume()
  }

  return {
    sourceStates,
    sourceCount,
    openSourceCount,
    timedOut,
    paused,
    status,
    start,
    sync,
    retry,
    continueAfterTimeout,
    pauseAfterTimeout,
    resume,
    stop,
  }
})
