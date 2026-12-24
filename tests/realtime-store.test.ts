import { createPinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeServer } from '@/services/cfsm/adapters'
import { apiSource } from '@/services/cfsm/config'
import { useRealtimeStore } from '@/stores/realtime'
import { useServersStore } from '@/stores/servers'
import type { ServerCollection } from '@/types/cfsm'

const BASE = 'https://status.example'

function collection(base = BASE): ServerCollection {
  const source = apiSource(base)
  return {
    source,
    servers: [normalizeServer({
      id: 'node-1', name: 'Node 1', cpu: 10, is_online: true, last_updated: 1_700_000_000,
    }, source, 1_700_000_000_000)],
    stats: {},
  }
}

/** 惰性的连接桩：建得起来、不会真的连上，足以让 store 跑完一次状态回调。 */
function stubSocket(): void {
  vi.stubGlobal('WebSocket', class {
    static readonly OPEN = 1
    readyState = 0
    onopen: (() => void) | null = null
    onmessage: ((event: { data: string }) => void) | null = null
    onerror: (() => void) | null = null
    onclose: ((event: { code: number, reason: string }) => void) | null = null
    close(): void {}
    send(): void {}
  })
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('realtime source health', () => {
  it('expires only silent nodes on connected sources and preserves disconnected snapshots', () => {
    vi.useFakeTimers()
    stubSocket()
    setActivePinia(createPinia())
    const servers = useServersStore()
    const other = 'https://other.example'
    servers.collections = [collection(), collection(other)]
    const realtime = useRealtimeStore()
    realtime.start(async () => {})
    vi.advanceTimersByTime(29_999)
    realtime.sourceStates[BASE] = 'backoff'
    realtime.sourceStates[other] = 'open'
    vi.advanceTimersByTime(1)
    expect(servers.servers.map((node) => node.online)).toEqual([true, false])
    realtime.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps partial failures visible and removes closed sources', () => {
    stubSocket()
    setActivePinia(createPinia())
    const servers = useServersStore()
    servers.collections = [collection()]
    const realtime = useRealtimeStore()
    expect(realtime.status).toBe('idle')
    realtime.start(async () => {})
    expect(realtime.status).toBe('connecting')
    realtime.sourceStates[BASE] = 'open'
    const other = 'https://other.example'
    realtime.sourceStates[other] = 'backoff'
    expect(realtime.status).toBe('reconnecting')
    realtime.sourceStates[other] = 'unavailable'
    expect(realtime.status).toBe('unavailable')
    realtime.sourceStates[other] = 'open'
    expect(realtime.status).toBe('live')
    servers.collections = []
    realtime.sync()
    expect(realtime.sourceStates).not.toHaveProperty([BASE])
    realtime.stop()
    expect(realtime.status).toBe('idle')
    expect(realtime.sourceCount).toBe(0)
  })
})
