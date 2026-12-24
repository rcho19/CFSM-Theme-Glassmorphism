import { expect, it } from 'vitest'
import { offlineLabel } from '@/utils/format'
import { mergeRealtimeSample, normalizeServer } from '@/services/cfsm/adapters'
import { apiSource } from '@/services/cfsm/config'
import { applyLifecycle } from '@/domain/realtime-state'

it('estimates offline duration only from usable reports and respects the five minute boundary', () => {
  const at = 1_800_000_000_000
  const server = normalizeServer({ id: 'node', last_updated: at / 1000 }, apiSource('https://a.example'), at)
  expect(server.online).toBe(true)
  expect(!applyLifecycle(server, { type: 'check', at: at + 300_000 }).online).toBe(false)
  expect(!applyLifecycle(server, { type: 'check', at: at + 300_001 }).online).toBe(true)
  const offline = mergeRealtimeSample(server, { serverId: 'node', timestamp: at + 600_000, data: { is_online: false } }, at + 600_000)
  expect(offlineLabel(offline.lastUpdated, at + 600_000)).toBe('离线 10分钟')
  expect(offlineLabel(at, at + 90_000_000)).toBe('离线 1天1小时')
  for (const invalid of [null, 0, -1, NaN, at + 1000]) expect(offlineLabel(invalid, at)).toBe('离线')
})

it('离线事件不伪造上报时间，拒绝重放和过期样本', () => {
  const at = 1_800_000_000_000
  const node = normalizeServer({ id: 'n', is_online: true }, apiSource('https://a.example'), at)
  const offline = mergeRealtimeSample(node, { serverId: 'n', timestamp: at, data: { is_online: false } }, at)
  expect(offline.lastUpdated ?? offline.timestamp).toBeNull()
  expect(offlineLabel(offline.lastUpdated, at)).toBe('离线')
  for (const timestamp of [at - 1, (at - 900_000) / 1000, at + 900_000]) {
    expect(mergeRealtimeSample(offline, { serverId: 'n', timestamp, data: { cpu: 90 } }, at)).toBe(offline)
  }
  const old = { serverId: 'n', timestamp: at - 300_001, data: { cpu: 80 } }
  expect(mergeRealtimeSample(node, old, at)).toBe(node)
  const newer = mergeRealtimeSample(offline, { serverId: 'n', timestamp: at + 20, data: { cpu: 27 } }, at + 50)
  expect(newer).toMatchObject({ online: true, lastUpdated: at + 20, cpu: 27 })
})

it('过滤空帧、旧指标与未来基准，纯状态不构造上报时间', () => {
  const at = Date.now()
  const source = apiSource('https://a.example')
  const node = normalizeServer({ id: 'n', is_online: false }, source, at)
  const push = (server: typeof node, data: Record<string, unknown>, timestamp: number | null = at) =>
    mergeRealtimeSample(server, { serverId: 'n', timestamp, data }, at)
  expect(push(node, {})).toBe(node)
  expect(push(node, { last_updated: at - 1800000, net_out_speed: 8 })).toBe(node)
  const offline = push(push(node, { is_online: true }, null), { is_online: false })
  expect(offline.lastUpdated ?? offline.timestamp).toBeNull()
  const future = normalizeServer({ id: 'n', last_updated: at + 3600000, is_online: false }, source, at)
  expect(push(future, { cpu: 42 })).toMatchObject({ online: true, cpu: 42 })
  const recent = normalizeServer({ id: 'n', last_updated: at - 10000 }, source, at)
  expect(push(recent, { is_online: false, last_updated: at - 3600000 }).lastUpdated).toBe(at - 10000)
})
