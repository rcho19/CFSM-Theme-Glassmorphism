import { expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useServersStore } from '@/stores/servers'
import { mergeDetailLiveSamples } from '@/stores/server-detail'
import { buildLiveChartRows, seedLivePoints } from '@/domain/server-detail'
import { sortServers, summarizeServers } from '@/domain/dashboard'
import { applyLifecycle, isDisconnected } from '@/domain/realtime-state'
import { buildGeneralCards } from '@/domain/theme-presentation'
import { DEFAULT_THEME_SETTINGS } from '@/theme/settings'
import { confirmsRealtime, mergeRealtimeSample, normalizeServer, normalizeSocketBatch, RefreshTransaction, toGlassServer } from '@/services/cfsm'

const now = 1_800_000_000_000
const source = { base: 'https://a.example', label: 'A' }
const node = normalizeServer({ id: 'a', last_updated: now, net_in_speed: 9000, net_out_speed: 8000 }, source, now)
const sample = (data: Record<string, unknown>) => ({ serverId: 'a', timestamp: now + 1, data })

it('断线保留卡片快照，合计、峰值和排序只读有效方向，真实零可以独立恢复', () => {
  const stale = applyLifecycle(node, { type: 'disconnect' })
  const other = normalizeServer({ id: 'b', name: '在线节点', last_updated: now, net_in_speed: 1024 }, source, now)
  const list = [toGlassServer(stale, null), toGlassServer(other, null)]
  expect(list[0]?.network.outSpeed).toBe(8000)
  expect(summarizeServers(list)).toMatchObject({ networkInSpeed: 1024, networkOutSpeed: null })
  expect(sortServers(list, 'peak')[0]?.name).toBe('在线节点')
  const cards = buildGeneralCards(list, { ...DEFAULT_THEME_SETTINGS, generalCardPreset: '流量' }, now)
  expect(cards.find(card => card.key === 'trafficPeak')?.hint).toContain('在线节点')
  const recovered = mergeRealtimeSample(stale, sample({ net_out_speed: 0 }), now + 1)
  expect(summarizeServers([toGlassServer(recovered, null)])).toMatchObject({ networkInSpeed: null, networkOutSpeed: 0 })
  expect(mergeRealtimeSample(recovered, sample({ net_out_speed: null }), now + 1).rates.out.state).toBe('cleared')
})

it('仅故障使速率失效，事务保存独立的原始输入并按序重放', () => {
  expect(isDisconnected('closed')).toBe(false)
  const tx = new RefreshTransaction(node)
  const update = sample({ net_out_speed: 5 })
  tx.record({ type: 'disconnect' })
  tx.record({ type: 'sample', sample: update, receivedAt: now + 1 })
  update.data.net_out_speed = 90
  const fresh = { ...node, name: '新名称' }
  expect(tx.finish(fresh, now + 2)).toMatchObject({
    name: '新名称', networkOutSpeed: 5, rates: { in: { state: 'stale' }, out: { state: 'fresh' } },
  })
  expect(tx.finish(fresh, now + 300_002).presence.state).toBe('offline-expired')
  expect(tx.finish(fresh, now + 2).online).toBe(true)
})

it('外层时间不能替代真实采集时间，纯上线只更新活跃窗口', () => {
  const batch = (data: Record<string, unknown>) => normalizeSocketBatch({
    type: 'batchUpdate', ts: now + 10, updates: [{ serverId: 'a', samples: [{ data }] }],
  })[0]!
  const own = batch({ cpu: 20, sample_timestamp: now + 2 })
  expect(own.envelopeTime).toBeFalsy()
  const measured = mergeRealtimeSample(node, own, now + 10)
  const next = mergeRealtimeSample(measured, batch({ cpu: 30 }), now + 10)
  expect(next.lastUpdated).toBe(now + 2)
  const at = now + 400_000
  const [status] = normalizeSocketBatch({ type: 'batchUpdate', updates: [
    { serverId: 'a', samples: [{ ts: at, data: { is_online: true, last_updated: now } }] },
  ] })
  const online = mergeRealtimeSample(next, status!, at)
  expect(online.presence).toMatchObject({ at, source: 'event' })
  const untimed = mergeRealtimeSample(next, { ...sample({ is_online: true }), timestamp: null }, at)
  expect(new RefreshTransaction(untimed).finish(node, at + 1).online).toBe(true)
  expect(applyLifecycle(online, { type: 'check', at: now + 400_001 }).online).toBe(true)
  expect(online.lastUpdated).toBe(now + 2)
})

it('主动关闭不破坏正常快照，握手不会复活故障前的方向', () => {
  setActivePinia(createPinia())
  const store = useServersStore()
  store.collections = [{ source, servers: [node], stats: {} }]
  store.setSourceState(source.base, 'closed')
  expect(store.servers[0]?.rates.in.state).toBe('fresh')
  store.setSourceState(source.base, 'backoff')
  store.setSourceState(source.base, 'open')
  expect(store.servers[0]?.online).toBe(true)
  expect(store.servers[0]?.rates.in.state).toBe('stale')
})

it.each([{ is_online: false }, { is_online: true }, { net_out_speed: null }])(
  '旧 REST 不能撤销刷新前或在途事件 %o', data => {
    const at = now + (data.is_online === true ? 400_000 : 1)
    const event = { ...sample(data), timestamp: at }
    const rest = normalizeServer({ id: 'a', last_updated: now, net_out_speed: 8000 }, source, at)
    const next = mergeRealtimeSample(rest, event, at)
    const tx = new RefreshTransaction(rest)
    tx.record({ type: 'sample', sample: event, receivedAt: at })
    const before = new RefreshTransaction(next).finish(rest, at)
    expect(before).toEqual(tx.finish(rest, at))
    if (data.is_online === undefined) expect(before.rates.out.state).toBe('cleared')
    else expect(before.online).toBe(data.is_online)
  },
)

it('同刻离线优先，拒绝帧不入事务，下一刻有效样本可恢复', () => {
  const offline = mergeRealtimeSample(node, sample({ is_online: false }), now + 1)
  const tx = new RefreshTransaction(offline)
  const record = vi.spyOn(tx, 'record')
  const result = mergeDetailLiveSamples(offline, [], [
    sample({ is_online: true }), sample({ net_out_speed: 8000 }), { ...sample({ cpu: 1 }), timestamp: now },
  ], now + 1, tx)
  expect(result.server).toBe(offline)
  expect(record).not.toHaveBeenCalled()
  expect(mergeRealtimeSample(offline, { ...sample({ net_out_speed: 0 }), timestamp: now + 2 }, now + 2).online).toBe(true)
})

it('过期外层时间和无效复合指标均不能恢复连接、节点或速率', () => {
  const stale = applyLifecycle(node, { type: 'disconnect' })
  const offline = mergeRealtimeSample(node, sample({ is_online: false }), now + 1)
  const [expired] = normalizeSocketBatch({ type: 'batchUpdate', ts: now - 600_000,
    updates: [{ serverId: 'a', samples: [{ data: { net_out_speed: 99 } }] }] })
  expect(confirmsRealtime(expired!, now)).toBe(false)
  expect(mergeRealtimeSample(stale, expired!, now)).toBe(stale)
  for (const key of ['disk', 'gpu_info', 'load_avg']) {
    const bad = { ...sample({ [key]: 'oops' }), timestamp: now + 2 }
    expect(confirmsRealtime(bad, now + 2)).toBe(false)
    expect(mergeRealtimeSample(offline, bad, now + 2)).toBe(offline)
  }
})

it('同刻稀疏帧补载时合并有效字段并保留断点', () => {
  const { points } = mergeDetailLiveSamples(node, [], [sample({ net_out_speed: 3 }), sample({ net_in_speed: 0 })], now + 1)
  const merged = seedLivePoints([], [{ ...points[0]!, breakAfter: true }, points[1]!, { ...points[0]!, timestamp: now + 2 }], now + 2)
  expect(merged[0]).toMatchObject({ networkOutSpeed: 3, networkInSpeed: 0, sampleFields: ['net_out_speed', 'net_in_speed'] })
  expect(buildLiveChartRows(merged).map(row => row.point === null)).toEqual([false, true, false])
})

it('纯离线帧使用内部 sample_timestamp，同刻速率不能覆盖离线', () => {
  const [event] = normalizeSocketBatch({ type: 'batchUpdate', ts: now + 2, updates: [
    { serverId: 'a', samples: [{ data: { is_online: false, sample_timestamp: now + 1, last_updated: now } }] },
  ] })
  const offline = mergeRealtimeSample(node, event!, now + 2)
  expect(offline.presence).toEqual({ state: 'offline-explicit', source: 'event', at: now + 1 })
  expect(offline.lastUpdated).toBe(now)
  expect(mergeRealtimeSample(offline, sample({ net_out_speed: 88 }), now + 2)).toBe(offline)
})

it.each(['重新上线', '明确清空'])('%s后 REST 和 WS 均拒绝旧速率、接受更新的零值', scenario => {
  const offline = mergeRealtimeSample(node, { ...sample({ is_online: false }), timestamp: now + 2 }, now + 2)
  const online = scenario === '重新上线'
  const current = mergeRealtimeSample(online ? offline : node, {
    serverId: 'a', timestamp: now + 3, data: online ? { is_online: true } : { net_out_speed: null },
  }, now + 3)
  const both = (at: number, value: number) => [
    mergeRealtimeSample(current, { serverId: 'a', timestamp: at, data: { net_out_speed: value } }, now + 5),
    new RefreshTransaction(current).finish(normalizeServer({
      id: 'a', last_updated: at, net_out_speed: value,
    }, source, now + 5), now + 5),
  ]
  for (const result of both(now + 1, 88)) {
    expect(result.rates.out).toEqual(current.rates.out)
    expect(summarizeServers([toGlassServer(result, null)]).networkOutSpeed).toBeNull()
  }
  for (const result of both(now + 4, 0)) {
    expect(result.rates.out.state).toBe('fresh')
    expect(result.networkOutSpeed).toBe(0)
  }
})
