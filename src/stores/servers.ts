import { applyLifecycle, isDisconnected, type Lifecycle } from '@/domain/realtime-state'
import { computed, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import type {
  CfsmRealtimeBatch,
  CfsmRealtimeSample,
  CfsmServer,
  CfsmSocketState,
  ServerCollection,
  ServerSourceFailure,
  ServerSystemConfig,
} from '@/types/cfsm'
import { fetchAllServerSources, getApiBases, mergeRealtimeSample, RefreshTransaction } from '@/services/cfsm'
import type { LoadState } from './app'

function serverKey(base: string, id: string): string {
  return base + '::' + id
}

export const useServersStore = defineStore('servers', () => {
  const collections = shallowRef<ServerCollection[]>([])
  const state = ref<LoadState>('idle')
  const error = ref<string | null>(null)
  const sourceFailures = ref<ServerSourceFailure[]>([])
  const loadedAt = ref<number | null>(null)
  const lastRealtimeAt = ref<number | null>(null)
  let loadInFlight: Promise<void> | null = null
  let loadRevision = 0
  const sourceStates = ref<Record<string, CfsmSocketState>>({})
  let pending: Map<string, RefreshTransaction> | undefined

  const servers = computed<CfsmServer[]>(() => collections.value.flatMap((item) => item.servers))
  const bySourceAndId = computed(() => new Map(
    servers.value.map((server) => [serverKey(server.source.base, server.id), server]),
  ))

  function findServer(base: string, id: string): CfsmServer | undefined {
    return bySourceAndId.value.get(serverKey(base, id))
  }

  /*
   * 站点级展示开关（show_price / show_expire / show_tf）只出现在 `/api/servers`
   * 响应的顶层 `sysConfig` 里，`/api/config` 与 `/api/server` 都不返回它们。
   * 详情页因此需要按 owning source 回来取，否则运营方隐藏这些字段的设置在详情页失效。
   */
  function siteVisibility(base: string): ServerSystemConfig | undefined {
    return collections.value.find((item) => item.source.base === base)?.systemConfig
  }

  function hasLoadedSource(base: string): boolean {
    return collections.value.some((item) => item.source.base === base)
  }

  async function performLoad(bases: string[], expectedRevision: number): Promise<void> {
    const replay = new Map(servers.value.map(node => [
      serverKey(node.source.base, node.id), new RefreshTransaction(node),
    ]))
    pending = replay
    state.value = 'loading'
    error.value = null
    sourceFailures.value = []
    try {
      const result = await fetchAllServerSources(bases)
      if (expectedRevision !== loadRevision) return
      const previousByBase = new Map(
        collections.value.map((collection) => [collection.source.base, collection]),
      )
      const now = Date.now()
      const refreshedByBase = new Map(
        result.collections.map((collection) => [collection.source.base, {
          ...collection,
          servers: collection.servers.map((refreshed) => {
            const key = serverKey(collection.source.base, refreshed.id)
            const node = replay.get(key)?.finish(refreshed, now) ?? refreshed
            const link = sourceStates.value[collection.source.base]
            return link && (isDisconnected(link) || link === 'paused' || link === 'reconnecting')
              ? applyLifecycle(node, { type: 'disconnect' }) : node
          }),
        }]),
      )
      for (const failure of result.failures) {
        const previous = previousByBase.get(failure.source.base)
        if (previous && failure.status !== 401 && failure.status !== 403) refreshedByBase.set(failure.source.base, previous)
      }
      collections.value = bases.flatMap((base) => {
        const collection = refreshedByBase.get(base)
        return collection ? [collection] : []
      })
      sourceFailures.value = result.failures
      if (result.collections.length > 0) loadedAt.value = Date.now()

      if (result.failures.length === 0) {
        state.value = 'ready'
      } else if (collections.value.length > 0) {
        state.value = 'partial'
      } else {
        state.value = 'error'
        error.value = result.failures.map((failure) => failure.message).join('; ')
      }
    } catch (reason) {
      if (expectedRevision !== loadRevision) return
      state.value = collections.value.length > 0 ? 'partial' : 'error'
      error.value = reason instanceof Error ? reason.message : 'Unknown CFSM server error'
    } finally {
      if (pending === replay) pending = undefined
    }
  }

  function load(bases = getApiBases()): Promise<void> {
    if (loadInFlight) return loadInFlight
    const expectedRevision = ++loadRevision
    const pending = performLoad([...bases], expectedRevision)
    loadInFlight = pending
    void pending.then(
      () => {
        if (loadInFlight === pending) loadInFlight = null
      },
      () => {
        if (loadInFlight === pending) loadInFlight = null
      },
    )
    return pending
  }

  function applyRealtimeBatches(
    batches: readonly CfsmRealtimeBatch[],
    receivedAt = Date.now(),
  ): void {
    const samplesByBase = new Map<string, CfsmRealtimeSample[]>()
    for (const batch of batches) {
      if (batch.samples.length === 0) continue
      const pending = samplesByBase.get(batch.base)
      if (pending) pending.push(...batch.samples)
      else samplesByBase.set(batch.base, [...batch.samples])
    }
    if (samplesByBase.size === 0) return

    let changed = false
    const nextCollections = collections.value.map((collection) => {
      const samples = samplesByBase.get(collection.source.base)
      if (!samples) return collection
      const updated = new Map(collection.servers.map((server) => [server.id, server]))
      let collectionChanged = false
      for (const sample of samples) {
        const current = updated.get(sample.serverId)
        if (!current) continue
        const at = sample.receivedAt ?? receivedAt
        const next = mergeRealtimeSample(current, sample, at)
        if (next === current) continue
        pending?.get(serverKey(collection.source.base, sample.serverId))?.record({ type: 'sample', sample, receivedAt: at })
        updated.set(sample.serverId, next)
        collectionChanged = true
      }
      if (!collectionChanged) return collection
      changed = true
      return {
        ...collection,
        servers: collection.servers.map((server) => updated.get(server.id) ?? server),
      }
    })
    if (!changed) return
    collections.value = nextCollections
    lastRealtimeAt.value = receivedAt
  }

  function applyRealtimeSamples(
    base: string,
    samples: readonly CfsmRealtimeSample[],
    receivedAt = Date.now(),
  ): void {
    applyRealtimeBatches([{ base, samples }], receivedAt)
  }

  function lifecycle(event: Lifecycle, includes: (node: CfsmServer) => boolean): void {
    let changed = false
    const next = collections.value.map(collection => ({
      ...collection,
      servers: collection.servers.map(node => {
        if (!includes(node)) return node
        pending?.get(serverKey(node.source.base, node.id))?.record(event)
        const result = applyLifecycle(node, event)
        if (result !== node) changed = true
        return result
      }),
    }))
    if (changed) collections.value = next
  }

  function setSourceState(base: string, state: CfsmSocketState): void {
    if (state === 'closed') {
      if (sourceStates.value[base] !== 'timed-out') delete sourceStates.value[base]
      return
    }
    sourceStates.value[base] = state
    if (isDisconnected(state)) lifecycle({ type: 'disconnect' }, node => node.source.base === base)
  }

  function expireStaleServers(now = Date.now(), includes: (node: CfsmServer) => boolean = () => true): void {
    lifecycle({ type: 'check', at: now }, includes)
  }

  function clear(): void {
    loadRevision += 1
    loadInFlight = null
    pending = undefined
    sourceStates.value = {}
    collections.value = []
    state.value = 'idle'
    error.value = null
    sourceFailures.value = []
    loadedAt.value = null
    lastRealtimeAt.value = null
  }

  return {
    collections,
    sourceStates,
    setSourceState,
    servers,
    state,
    error,
    sourceFailures,
    loadedAt,
    lastRealtimeAt,
    findServer,
    siteVisibility,
    hasLoadedSource,
    load,
    applyRealtimeBatches,
    applyRealtimeSamples,
    expireStaleServers,
    clear,
  }
})
