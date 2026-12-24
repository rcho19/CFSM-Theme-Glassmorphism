import { isDisconnected } from './adapters'
import type { CfsmRealtimeSample, CfsmSocketState } from '@/types/cfsm'
import {
  createCfsmSocket,
  type CfsmSocketConnection,
  type CfsmSocketOptions,
} from './websocket'
import type { VisibilitySource } from './dashboard-realtime'

export type DetailSocketFactory = (options: CfsmSocketOptions) => CfsmSocketConnection

export interface DetailRealtimeOptions {
  recovering?: boolean
  base: string
  serverId: string
  timeoutMinutes: number
  refreshRest(): Promise<void>
  onSamples(samples: CfsmRealtimeSample[]): void
  onState(state: CfsmSocketState): void
  onTimeoutChange(timedOut: boolean): void
  onPausedChange(paused: boolean): void
  createSocket?: DetailSocketFactory
  documentRef?: VisibilitySource
}

export interface DetailRealtimeController {
  start(): void
  continueAfterTimeout(): void
  pauseAfterTimeout(): void
  resume(): void
  dispose(): void
}

function defaultDocument(): VisibilitySource | undefined {
  return typeof document === 'undefined' ? undefined : document
}

export function createDetailRealtime(options: DetailRealtimeOptions): DetailRealtimeController {
  const createSocket = options.createSocket ?? createCfsmSocket
  const documentRef = options.documentRef ?? defaultDocument()
  let failure: CfsmSocketState | undefined = options.recovering ? 'reconnecting' : undefined
  let connection: CfsmSocketConnection | null = null
  let refreshInFlight: Promise<void> | null = null
  let started = false
  let disposed = false
  let timedOut = false
  let paused = false
  let visibilityRevision = 0

  function visible(): boolean {
    return documentRef?.hidden !== true
  }

  async function refreshRest(): Promise<void> {
    if (disposed || !visible() || timedOut || paused) return
    // All callers must await the active refresh before a new socket may deliver samples.
    refreshInFlight ??= (async () => {
      try {
        await options.refreshRest()
      } catch {
        // The detail store owns the visible error while retaining its last real snapshot.
      }
    })()
    const pending = refreshInFlight
    await pending
    if (refreshInFlight === pending) refreshInFlight = null
  }

  function closeConnection(): void {
    const current = connection
    connection = null
    current?.close()
  }

  function connect(): void {
    if (!started || disposed || connection || !visible() || timedOut || paused) return
    connection = createSocket({
      base: options.base,
      recovering: failure !== undefined,
      ids: [options.serverId],
      subscribe: options.serverId,
      timeoutMinutes: options.timeoutMinutes,
      onSamples: options.onSamples,
      onState(state) {
        if (isDisconnected(state)) failure = state
        if (state === 'open') failure = undefined
        options.onState(state)
      },
      onTimeout: () => {
        if (disposed || timedOut) return
        timedOut = true
        paused = false
        connection = null
        options.onPausedChange(false)
        options.onTimeoutChange(true)
      },
    })
  }

  async function refreshAndReconnect(revision: number): Promise<void> {
    await refreshRest()
    if (revision === visibilityRevision) connect()
  }

  function handleVisibilityChange(): void {
    visibilityRevision += 1
    if (!visible()) {
      if (failure !== 'denied') closeConnection()
      return
    }
    if (timedOut || paused) return
    void refreshAndReconnect(visibilityRevision)
  }

  return {
    start() {
      if (started || disposed) return
      started = true
      documentRef?.addEventListener('visibilitychange', handleVisibilityChange)
      connect()
    },
    continueAfterTimeout() {
      if (disposed) return
      timedOut = false
      paused = false
      options.onTimeoutChange(false)
      options.onPausedChange(false)
      connect()
    },
    pauseAfterTimeout() {
      if (disposed) return
      timedOut = false
      paused = true
      options.onTimeoutChange(false)
      options.onPausedChange(true)
      closeConnection()
    },
    resume() {
      if (disposed) return
      timedOut = false
      paused = false
      options.onTimeoutChange(false)
      options.onPausedChange(false)
      connect()
    },
    dispose() {
      if (disposed) return
      disposed = true
      visibilityRevision += 1
      documentRef?.removeEventListener('visibilitychange', handleVisibilityChange)
      closeConnection()
    },
  }
}
