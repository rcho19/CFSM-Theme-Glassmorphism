import type { CfsmServer, CfsmSocketState, Presence, RateState } from '@/types/cfsm'

export const FIVE_MINUTES_MS = 300_000

export function isDisconnected(state: CfsmSocketState): boolean {
  return ['backoff', 'unavailable', 'denied', 'timed-out'].includes(state)
}

export function rate(value: number | null, measuredAt: number | null, present: boolean): RateState {
  const state = value === null ? (present ? 'cleared' : 'missing') : 'fresh'
  return { state, measuredAt: present ? measuredAt : null }
}

function stale(direction: RateState): RateState {
  return direction.state === 'fresh' ? { ...direction, state: 'stale' } : direction
}

export function snapshotRates(server: CfsmServer): CfsmServer {
  const rates = { in: stale(server.rates.in), out: stale(server.rates.out) }
  return { ...server, rates }
}

/** 接收时间只用于无时标事件的活跃窗口，永不写入 lastUpdated。 */
export function presenceAt(flag: boolean | null, at: number | null, now: number, event = false): Presence {
  if (flag === null && at === null) return { state: 'unknown', source: 'unknown', at: null }
  const expired = at !== null && Math.abs(now - at) > FIVE_MINUTES_MS
  return {
    state: flag === false ? 'offline-explicit' : expired ? 'offline-expired' : 'online',
    source: at === null ? 'receipt' : event ? 'event' : 'report',
    at: at ?? now,
  }
}

export type Lifecycle = { type: 'disconnect' } | { type: 'check', at: number }

export function applyLifecycle(server: CfsmServer, event: Lifecycle): CfsmServer {
  if (event.type === 'disconnect') return snapshotRates(server)
  const { at } = server.presence
  if (!server.online || at === null || event.at - at <= FIVE_MINUTES_MS) return server
  const presence: Presence = { ...server.presence, state: 'offline-expired' }
  return { ...snapshotRates(server), online: false, presence }
}
