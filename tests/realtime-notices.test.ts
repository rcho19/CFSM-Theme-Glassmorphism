import { effectScope, nextTick, ref } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useRealtimeNotices, type ConnectionNotice } from '@/composables/useRealtimeNotices'
import type { CfsmSocketState } from '@/types/cfsm'

const { notices, dismiss } = vi.hoisted(() => ({
  notices: [] as ConnectionNotice[],
  dismiss: vi.fn(),
}))

vi.mock('vue-sonner', () => ({
  toast: {
    custom: (_component: unknown, options: { componentProps: { notice: ConnectionNotice } }) =>
      notices.push(options.componentProps.notice),
    dismiss,
  },
}))

function setup() {
  const scope = effectScope()
  const states = ref<Record<string, CfsmSocketState>>({ a: 'connecting', b: 'open' })
  scope.run(() => useRealtimeNotices(() => Object.entries(states.value).map(([key, state]) =>
    ({ key, state, label: key }))))
  return { states, scope }
}

beforeEach(() => {
  vi.useFakeTimers()
  notices.length = 0
  dismiss.mockClear()
})
afterEach(() => { vi.useRealTimers() })

it('重试复用通知，恢复后的三秒内再次断开不会被旧定时器清除', async () => {
  const { states, scope } = setup()
  expect(notices).toHaveLength(0)
  states.value.a = 'backoff'
  await nextTick()
  const start = Date.now()
  vi.advanceTimersByTime(1000)
  states.value.a = 'reconnecting'
  await nextTick()
  expect(notices[0]).toMatchObject({ phase: 'retry', since: start })
  states.value.a = 'open'
  await nextTick()
  expect(notices[0]?.phase).toBe('restored')
  vi.advanceTimersByTime(2999)
  states.value.a = 'backoff'
  await nextTick()
  expect(notices[0]?.since).toBe(Date.now())
  vi.advanceTimersByTime(1000)
  expect(dismiss).not.toHaveBeenCalled()
  expect(notices).toHaveLength(1)
  states.value.a = 'open'
  await nextTick()
  vi.advanceTimersByTime(3000)
  expect(dismiss).toHaveBeenCalledWith(1)
  scope.stop()
  expect(dismiss).toHaveBeenCalledTimes(1)
})

it('来源独立，隐藏、时限到达、移除和离开页面及时清理', async () => {
  const { states, scope } = setup()
  states.value = { a: 'backoff', b: 'unavailable' }
  await nextTick()
  expect(notices.map(n => [n.label, n.phase])).toEqual([['a', 'retry'], ['b', 'stopped']])
  states.value = { a: 'closed', b: 'unavailable' }
  await nextTick()
  expect(dismiss.mock.calls).toEqual([[1]])
  states.value = { a: 'backoff' }
  await nextTick()
  expect(dismiss).toHaveBeenLastCalledWith(2)
  states.value = { a: 'timed-out', b: 'reconnecting' }
  await nextTick()
  expect(dismiss).toHaveBeenLastCalledWith(3)
  states.value.b = 'open'
  await nextTick()
  scope.stop()
  expect(dismiss).toHaveBeenLastCalledWith(4)
  expect(vi.getTimerCount()).toBe(0)
})

it('四来源异常合并为一条，手动重连只针对网络重试耗尽的来源', async () => {
  const scope = effectScope()
  const retry = vi.fn()
  const states = ref<CfsmSocketState[]>(['denied', 'unavailable', 'denied', 'unavailable'])
  scope.run(() => useRealtimeNotices(() => states.value.map((state, i) => ({ state, key: String(i) })), retry))
  expect(notices).toHaveLength(1)
  expect(notices[0]).toMatchObject({ phase: 'stopped', label: '4 个来源异常' })
  notices[0]?.retry?.()
  expect(retry.mock.calls).toEqual([['1'], ['3']])
  states.value = ['denied', 'open', 'open', 'open']
  await nextTick()
  expect(notices[0]?.phase).toBe('denied')
  states.value = ['open', 'open', 'open', 'open']
  await nextTick()
  expect(notices[0]?.phase).toBe('restored')
  scope.stop()
})

it('双来源通知只重连点击的来源', () => {
  const scope = effectScope()
  const retry = vi.fn()
  scope.run(() => useRealtimeNotices(() => ['a', 'b'].map(key => ({ key, state: 'unavailable' as const })), retry))
  notices[1]?.retry?.()
  expect(retry.mock.calls).toEqual([['b']])
  scope.stop()
})

it('关闭后同一故障保持安静，主动重试后再次拒绝仍有提示', async () => {
  const { states, scope } = setup()
  states.value.a = 'denied'
  await nextTick()
  notices[0]?.close()
  states.value.b = 'connecting'
  await nextTick()
  expect(notices).toHaveLength(1)
  states.value.a = 'reconnecting'
  await nextTick()
  states.value.a = 'denied'
  await nextTick()
  expect(notices.at(-1)).toMatchObject({ phase: 'denied', id: 2 })
  scope.stop()
})

it('关闭汇总通知后第二个来源断线会创建新通知', async () => {
  const { states, scope } = setup()
  states.value = { a: 'denied', b: 'open', c: 'open' }
  await nextTick()
  notices[0]?.close()
  states.value.b = 'backoff'
  await nextTick()
  expect(notices[1]).toMatchObject({ phase: 'retry', id: 2 })
  states.value.b = 'open'
  await nextTick()
  expect(notices[1]).toMatchObject({ phase: 'restored', label: 'b' })
  vi.advanceTimersByTime(3000)
  expect(dismiss).toHaveBeenLastCalledWith(2)
  scope.stop()
})

it('汇总恢复只检查本次异常来源，未订阅和来源移除不产生虚假恢复', async () => {
  const { states, scope } = setup()
  states.value = { a: 'backoff', b: 'idle', c: 'open' }
  await nextTick()
  states.value.a = 'open'
  await nextTick()
  expect(notices[0]?.phase).toBe('restored')
  states.value.a = 'backoff'
  await nextTick()
  states.value = { b: 'open', c: 'open', d: 'open' }
  await nextTick()
  expect(dismiss).toHaveBeenCalledWith(1)
  expect(notices[0]?.phase).toBe('retry')
  scope.stop()
})
