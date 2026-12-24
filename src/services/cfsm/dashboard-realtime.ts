import { isDisconnected, isOfflineSample } from './adapters'
import type { CfsmRealtimeBatch, CfsmRealtimeSample, CfsmSocketState } from '@/types/cfsm'
import {
  createCfsmSocket,
  sanitizeSubscriptionIds,
  type CfsmSocketConnection,
  type CfsmSocketOptions,
} from './websocket'

// 依据 CFSM 主题额度约束，仅通过 WS 实时更新；REST 只用于允许的生命周期事件。
const MIN_COMMIT_INTERVAL_MS = 1_000

type TimeoutHandle = ReturnType<typeof setTimeout>

export interface DashboardRealtimeSource {
  base: string
  ids: readonly string[]
}

export interface VisibilitySource {
  readonly hidden: boolean
  addEventListener(type: 'visibilitychange', listener: () => void): void
  removeEventListener(type: 'visibilitychange', listener: () => void): void
}

export interface DashboardRealtimeScheduler {
  setTimeout(callback: () => void, delay: number): TimeoutHandle
  clearTimeout(handle: TimeoutHandle): void
}

export type DashboardSocketFactory = (options: CfsmSocketOptions) => CfsmSocketConnection

export interface DashboardRealtimeOptions {
  getSources(): readonly DashboardRealtimeSource[]
  getTimeoutMinutes(): number
  refreshRest(): Promise<void>
  onSampleBatches(batches: readonly CfsmRealtimeBatch[]): void
  onSourceState(base: string, state: CfsmSocketState): void
  onTimeoutChange(timedOut: boolean): void
  onPausedChange(paused: boolean): void
  createSocket?: DashboardSocketFactory
  documentRef?: VisibilitySource
  scheduler?: DashboardRealtimeScheduler
}

export interface DashboardRealtimeController {
  start(): void
  sync(): void
  retry(base: string): void
  continueAfterTimeout(): void
  pauseAfterTimeout(): void
  resume(): void
  dispose(): void
}

const defaultScheduler: DashboardRealtimeScheduler = {
  setTimeout: (callback, delay) => globalThis.setTimeout(callback, delay),
  clearTimeout: (handle) => globalThis.clearTimeout(handle),
}

function defaultDocument(): VisibilitySource | undefined {
  return typeof document === 'undefined' ? undefined : document
}

export function createDashboardRealtime(
  options: DashboardRealtimeOptions,
): DashboardRealtimeController {
  const createSocket = options.createSocket ?? createCfsmSocket
  const documentRef = options.documentRef ?? defaultDocument()
  const scheduler = options.scheduler ?? defaultScheduler
  let lastCommitAt: number | null = null
  const connections = new Map<string, CfsmSocketConnection>()
  const failures = new Map<string, CfsmSocketState>()
  const dirty = new Map<string, CfsmRealtimeSample[]>()
  let sampleFlushTimer: TimeoutHandle | null = null
  let refreshInFlight: Promise<void> | null = null
  let started = false
  let disposed = false
  let timedOut = false
  let paused = false
  let visibilityRevision = 0

  function visible(): boolean {
    return documentRef?.hidden !== true
  }

  function flushPendingSamples(): void {
    sampleFlushTimer = null
    if (dirty.size === 0 || disposed || !visible() || timedOut || paused) {
      dirty.clear()
      return
    }
    const batches = [...dirty].map(([base, samples]) => ({ base, samples }))
    dirty.clear()
    lastCommitAt = performance.now()
    options.onSampleBatches(batches)
  }

  function queueSamples(base: string, samples: readonly CfsmRealtimeSample[]): void {
    if (samples.length === 0 || disposed || !visible() || timedOut || paused) return
    const receivedAt = Date.now()
    const queued = samples.map(sample => sample.timestamp === null || sample.envelopeTime
      ? { ...sample, receivedAt } : sample)
    const pending = dirty.get(base) ?? []
    pending.push(...queued)
    dirty.set(base, pending)
    // 明确离线是状态切换，立即提交该节点的前序事件，其他节点仍按原节奏刷新。
    const offline = new Set(samples.filter(isOfflineSample).map(sample => sample.serverId))
    if (offline.size) {
      const remaining = pending.filter(sample => !offline.has(sample.serverId))
      if (remaining.length) dirty.set(base, remaining)
      else clearPendingSamples(base)
      options.onSampleBatches([{ base, samples: pending.filter(sample => offline.has(sample.serverId)) }])
      if (!remaining.length) return
    }
    if (sampleFlushTimer !== null) return
    // 空闲后立即显示新值。连续推送只等到上次提交满一秒，后续消息不重置计时。
    const remaining = lastCommitAt === null ? 0 : MIN_COMMIT_INTERVAL_MS - (performance.now() - lastCommitAt)
    if (remaining <= 0) flushPendingSamples()
    else sampleFlushTimer = scheduler.setTimeout(flushPendingSamples, Math.ceil(remaining))
  }

  function clearPendingSamples(base?: string): void {
    if (base !== undefined) dirty.delete(base)
    else {
      dirty.clear()
      lastCommitAt = null
    }
    if (dirty.size > 0 || sampleFlushTimer === null) return
    scheduler.clearTimeout(sampleFlushTimer)
    sampleFlushTimer = null
  }

  async function refreshAndSync(revision = visibilityRevision): Promise<void> {
    if (disposed || !visible() || timedOut || paused) return
    // A second visibility cycle must wait for the same REST request, not lose its reconnect.
    refreshInFlight ??= (async () => {
      try {
        await options.refreshRest()
      } catch {
        // The REST stores own their visible error state; existing data remains available.
      }
    })()
    const pending = refreshInFlight
    await pending
    if (refreshInFlight === pending) refreshInFlight = null
    if (revision === visibilityRevision && !disposed && visible() && !timedOut && !paused) {
      sync()
    }
  }

  function closeConnections(): void {
    for (const [base, connection] of connections) {
      // 1008 已关闭底层连接。保留拒绝状态，只有手动重试可替换它。
      if (!disposed && failures.get(base) === 'denied') continue
      connections.delete(base)
      connection.close()
    }
  }

  function handleTimeout(trigger: string): void {
    if (timedOut || disposed) return
    timedOut = true
    paused = false
    // 到期是整页决策。其他连接随后只收到 closed，必须先按到期保护每个来源。
    for (const base of connections.keys()) {
      if (failures.get(base) === 'denied') continue
      failures.set(base, 'timed-out')
      if (base !== trigger) options.onSourceState(base, 'timed-out')
    }
    options.onPausedChange(false)
    options.onTimeoutChange(true)
    clearPendingSamples()
    closeConnections()
  }

  function sync(): void {
    if (!started || disposed || !visible() || timedOut || paused) return
    const sources = new Map(
      options.getSources()
        .filter((source) => source.ids.length > 0)
        .map((source) => [source.base, source]),
    )

    for (const [base, connection] of connections) {
      const source = sources.get(base)
      if (source) {
        // 刷新同一来源时，保留聚合窗口内已收到且仍属于当前订阅的增量。
        const pending = dirty.get(base)
        if (pending) {
          const ids = new Set(sanitizeSubscriptionIds(source.ids))
          const retained = pending.filter(sample => ids.has(sample.serverId))
          if (retained.length) dirty.set(base, retained)
          else clearPendingSamples(base)
        }
        connection.updateIds(source.ids)
        sources.delete(base)
      } else {
        connections.delete(base)
        failures.delete(base)
        clearPendingSamples(base)
        connection.close()
      }
    }

    for (const source of sources.values()) {
      const connection = createSocket({
        base: source.base,
        recovering: failures.has(source.base),
        ids: source.ids,
        timeoutMinutes: options.getTimeoutMinutes(),
        onSamples: (samples) => queueSamples(source.base, samples),
        onState: (state) => {
          if (isDisconnected(state)) {
            failures.set(source.base, state)
            clearPendingSamples(source.base)
          } else if (state === 'open' || state === 'reconnecting') failures.delete(source.base)
          options.onSourceState(source.base, state)
        },
        onTimeout: () => handleTimeout(source.base),
      })
      connections.set(source.base, connection)
    }
  }

  function handleVisibilityChange(): void {
    visibilityRevision += 1
    if (!visible()) {
      clearPendingSamples()
      closeConnections()
      return
    }
    if (timedOut || paused) return
    void refreshAndSync(visibilityRevision)
  }

  return {
    start() {
      if (started || disposed) return
      started = true
      documentRef?.addEventListener('visibilitychange', handleVisibilityChange)
      if (visible()) sync()
    },
    sync,
    retry(base) {
      const failure = failures.get(base)
      if ((failure !== 'denied' && failure !== 'unavailable') || disposed || !visible() || timedOut || paused) return
      failures.set(base, 'reconnecting')
      connections.get(base)?.close()
      connections.delete(base)
      sync()
    },
    continueAfterTimeout() {
      if (disposed) return
      timedOut = false
      paused = false
      options.onTimeoutChange(false)
      options.onPausedChange(false)
      sync()
    },
    pauseAfterTimeout() {
      if (disposed) return
      timedOut = false
      paused = true
      options.onTimeoutChange(false)
      options.onPausedChange(true)
      clearPendingSamples()
      closeConnections()
    },
    resume() {
      if (disposed) return
      timedOut = false
      paused = false
      options.onTimeoutChange(false)
      options.onPausedChange(false)
      sync()
    },
    dispose() {
      if (disposed) return
      disposed = true
      visibilityRevision += 1
      documentRef?.removeEventListener('visibilitychange', handleVisibilityChange)
      clearPendingSamples()
      closeConnections()
    },
  }
}
