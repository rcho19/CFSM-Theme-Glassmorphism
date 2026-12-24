import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createDashboardRealtime,
  type DashboardRealtimeSource,
  type VisibilitySource,
} from '@/services/cfsm/dashboard-realtime'
import type {
  CfsmSocketConnection,
  CfsmSocketOptions,
} from '@/services/cfsm/websocket'

class FakeVisibility implements VisibilitySource {
  hidden = false
  private readonly listeners = new Set<() => void>()

  addEventListener(_type: 'visibilitychange', listener: () => void): void {
    this.listeners.add(listener)
  }

  removeEventListener(_type: 'visibilitychange', listener: () => void): void {
    this.listeners.delete(listener)
  }

  emit(): void {
    for (const listener of this.listeners) listener()
  }
}

function connectionFactory() {
  const options: CfsmSocketOptions[] = []
  const connections: Array<CfsmSocketConnection & {
    close: ReturnType<typeof vi.fn>
    updateIds: ReturnType<typeof vi.fn>
  }> = []
  const createSocket = (socketOptions: CfsmSocketOptions): CfsmSocketConnection => {
    options.push(socketOptions)
    const connection = {
      close: vi.fn(),
      updateIds: vi.fn(),
    }
    connections.push(connection)
    return connection
  }
  return { options, connections, createSocket }
}

afterEach(() => vi.useRealTimers())

describe('dashboard realtime coordination', () => {
  it.each([false, true])('recovers after two visibility cycles during one REST refresh (dispose=%s)', async (dispose) => {
    const visibility = new FakeVisibility()
    const factory = connectionFactory()
    let finish: (() => void) | undefined
    const refreshRest = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    const controller = createDashboardRealtime({
      getSources: () => [{ base: 'https://a.example', ids: ['a-1'] }],
      getTimeoutMinutes: () => 0,
      refreshRest,
      onSampleBatches: vi.fn(), onSourceState: vi.fn(),
      onTimeoutChange: vi.fn(), onPausedChange: vi.fn(),
      createSocket: factory.createSocket, documentRef: visibility,
    })
    controller.start()
    for (let i = 0; i < 2; i += 1) {
      visibility.hidden = true
      visibility.emit()
      visibility.hidden = false
      visibility.emit()
    }
    expect(refreshRest).toHaveBeenCalledOnce()
    expect(factory.connections).toHaveLength(1)
    if (dispose) controller.dispose()
    finish?.()
    await vi.waitFor(() => expect(factory.connections).toHaveLength(dispose ? 1 : 2))
    controller.dispose()
  })

  it('creates exactly one connection per API base with only source-owned IDs', () => {
    let sources: DashboardRealtimeSource[] = [
      { base: 'https://a.example', ids: ['a-1', 'same-id'] },
      { base: 'https://b.example', ids: ['b-1', 'same-id'] },
    ]
    const factory = connectionFactory()
    const controller = createDashboardRealtime({
      getSources: () => sources,
      getTimeoutMinutes: () => 20,
      refreshRest: async () => undefined,
      onSampleBatches: vi.fn(),
      onSourceState: vi.fn(),
      onTimeoutChange: vi.fn(),
      onPausedChange: vi.fn(),
      createSocket: factory.createSocket,
    })

    controller.start()
    expect(factory.options.map(({ base, ids }) => ({ base, ids }))).toEqual([
      { base: 'https://a.example', ids: ['a-1', 'same-id'] },
      { base: 'https://b.example', ids: ['b-1', 'same-id'] },
    ])
    expect(factory.options.every((option) => option.timeoutMinutes === 20)).toBe(true)

    sources = [{ base: 'https://a.example', ids: ['a-2'] }]
    controller.sync()
    expect(factory.connections[0]?.updateIds).toHaveBeenCalledWith(['a-2'])
    expect(factory.connections[1]?.close).toHaveBeenCalledOnce()
    controller.dispose()
  })

  it('closes while hidden and waits for REST refresh before reconnecting', async () => {
    const visibility = new FakeVisibility()
    const factory = connectionFactory()
    let finishRefresh: (() => void) | undefined
    const refreshRest = vi.fn(() => new Promise<void>((resolve) => {
      finishRefresh = resolve
    }))
    const controller = createDashboardRealtime({
      getSources: () => [{ base: 'https://a.example', ids: ['a-1'] }],
      getTimeoutMinutes: () => 0,
      refreshRest,
      onSampleBatches: vi.fn(),
      onSourceState: vi.fn(),
      onTimeoutChange: vi.fn(),
      onPausedChange: vi.fn(),
      createSocket: factory.createSocket,
      documentRef: visibility,
    })

    controller.start()
    visibility.hidden = true
    visibility.emit()
    expect(factory.connections[0]?.close).toHaveBeenCalledOnce()

    visibility.hidden = false
    visibility.emit()
    expect(refreshRest).toHaveBeenCalledOnce()
    expect(factory.connections).toHaveLength(1)
    finishRefresh?.()
    await vi.waitFor(() => expect(factory.connections).toHaveLength(2))
    controller.dispose()
  })

  it('requires an explicit decision after the configured connection lifetime', () => {
    const factory = connectionFactory()
    const onTimeoutChange = vi.fn()
    const onPausedChange = vi.fn()
    const controller = createDashboardRealtime({
      getSources: () => [{ base: 'https://a.example', ids: ['a-1'] }],
      getTimeoutMinutes: () => 5,
      refreshRest: async () => undefined,
      onSampleBatches: vi.fn(),
      onSourceState: vi.fn(),
      onTimeoutChange,
      onPausedChange,
      createSocket: factory.createSocket,
    })

    controller.start()
    factory.options[0]?.onTimeout()
    expect(factory.connections[0]?.close).toHaveBeenCalledOnce()
    expect(onTimeoutChange).toHaveBeenLastCalledWith(true)

    controller.continueAfterTimeout()
    expect(factory.connections).toHaveLength(2)
    expect(onTimeoutChange).toHaveBeenLastCalledWith(false)

    factory.options[1]?.onTimeout()
    controller.pauseAfterTimeout()
    expect(onPausedChange).toHaveBeenLastCalledWith(true)
    expect(factory.connections).toHaveLength(2)
    controller.dispose()
  })

  it('never polls REST after a 503 while WebSocket recovery backs off', async () => {
    vi.useFakeTimers()
    const factory = connectionFactory()
    const unavailable = Object.assign(new Error('temporarilyUnavailable'), { status: 503 })
    const refreshRest = vi.fn(async () => {
      throw unavailable
    })
    const controller = createDashboardRealtime({
      getSources: () => [{ base: 'https://a.example', ids: ['a-1'] }],
      getTimeoutMinutes: () => 0,
      refreshRest,
      onSampleBatches: vi.fn(),
      onSourceState: vi.fn(),
      onTimeoutChange: vi.fn(),
      onPausedChange: vi.fn(),
      createSocket: factory.createSocket,
    })

    controller.start()
    factory.options[0]?.onState('unavailable')
    factory.options[0]?.onState('backoff')

    await vi.advanceTimersByTimeAsync(29_999)
    expect(refreshRest).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(refreshRest).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(refreshRest).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('shows the first speeds immediately and batches subsequent updates once per second', async () => {
    vi.useFakeTimers()
    const factory = connectionFactory()
    const onSampleBatches = vi.fn()
    const controller = createDashboardRealtime({
      getSources: () => [
        { base: 'https://a.example', ids: ['a-1', 'a-2'] },
        { base: 'https://b.example', ids: ['b-1'] },
      ],
      getTimeoutMinutes: () => 0,
      refreshRest: async () => undefined,
      onSampleBatches,
      onSourceState: vi.fn(),
      onTimeoutChange: vi.fn(),
      onPausedChange: vi.fn(),
      createSocket: factory.createSocket,
    })

    controller.start()
    const first = { serverId: 'a-1', timestamp: 0, data: { net_in_speed: 5, net_out_speed: 8 } }
    factory.options[0]?.onSamples([first])
    expect(onSampleBatches).toHaveBeenCalledWith([{ base: 'https://a.example', samples: [first] }])
    onSampleBatches.mockClear()
    await vi.advanceTimersByTimeAsync(100)
    factory.options[0]?.onSamples([{ serverId: 'a-1', timestamp: 1, data: { net_out_speed: 1 } }])
    await vi.advanceTimersByTimeAsync(350)
    factory.options[1]?.onSamples([{ serverId: 'b-1', timestamp: 1, data: { net_out_speed: 2 } }])
    await vi.advanceTimersByTimeAsync(350)
    factory.options[0]?.onSamples([{ serverId: 'a-2', timestamp: 1, data: { net_out_speed: 3 } }])

    await vi.advanceTimersByTimeAsync(199)
    expect(onSampleBatches).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(onSampleBatches).toHaveBeenCalledOnce()
    expect(onSampleBatches).toHaveBeenCalledWith([
      {
        base: 'https://a.example',
        samples: [
          { serverId: 'a-1', timestamp: 1, data: { net_out_speed: 1 } },
          { serverId: 'a-2', timestamp: 1, data: { net_out_speed: 3 } },
        ],
      },
      {
        base: 'https://b.example',
        samples: [{ serverId: 'b-1', timestamp: 1, data: { net_out_speed: 2 } }],
      },
    ])

    factory.options[0]?.onSamples([{ serverId: 'a-1', timestamp: 2, data: { net_out_speed: 4 } }])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(onSampleBatches).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1_200)
    const idle = { serverId: 'a-1', timestamp: 3, data: { net_in_speed: 0, net_out_speed: 0 } }
    factory.options[0]?.onSamples([idle])
    expect(onSampleBatches).toHaveBeenLastCalledWith([{ base: 'https://a.example', samples: [idle] }])
    controller.dispose()
  })

  it('drops an unfinished aggregate cycle when the page becomes hidden', async () => {
    vi.useFakeTimers()
    const visibility = new FakeVisibility()
    const factory = connectionFactory()
    const onSampleBatches = vi.fn()
    const controller = createDashboardRealtime({
      getSources: () => [{ base: 'https://a.example', ids: ['a-1'] }],
      getTimeoutMinutes: () => 0,
      refreshRest: async () => undefined,
      onSampleBatches,
      onSourceState: vi.fn(),
      onTimeoutChange: vi.fn(),
      onPausedChange: vi.fn(),
      createSocket: factory.createSocket,
      documentRef: visibility,
    })

    controller.start()
    factory.options[0]?.onSamples([{ serverId: 'a-1', timestamp: 0, data: { cpu: 0 } }])
    expect(onSampleBatches).toHaveBeenCalledOnce()
    onSampleBatches.mockClear()
    factory.options[0]?.onSamples([{ serverId: 'a-1', timestamp: 1, data: { cpu: 1 } }])
    visibility.hidden = true
    visibility.emit()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(onSampleBatches).not.toHaveBeenCalled()
    controller.dispose()
  })
})

it('刷新同步保留仍在订阅的增量，重试仅替换已停止的来源', () => {
  vi.useFakeTimers()
  const factory = connectionFactory()
  const onSampleBatches = vi.fn()
  const sources = [{ base: 'https://a.example', ids: ['a', 'old'] }, { base: 'https://b.example', ids: ['b'] }]
  const controller = createDashboardRealtime({
    getSources: () => sources, getTimeoutMinutes: () => 0, refreshRest: vi.fn(),
    onSampleBatches, onSourceState: vi.fn(), onTimeoutChange: vi.fn(), onPausedChange: vi.fn(),
    createSocket: factory.createSocket,
  })
  controller.start()
  const first = { serverId: 'a', timestamp: Date.now(), data: { net_out_speed: 5 } }
  const latest = { ...first, data: { net_out_speed: 9 } }
  factory.options[0]?.onSamples([first])
  factory.options[0]?.onSamples([latest, { ...latest, serverId: 'old' }])
  sources[0]!.ids = ['a']
  controller.sync()
  vi.advanceTimersByTime(1000)
  expect(onSampleBatches).toHaveBeenLastCalledWith([{ base: 'https://a.example', samples: [latest] }])
  factory.options[1]?.onState('denied')
  controller.retry('https://a.example')
  expect(factory.options).toHaveLength(2)
  controller.retry('https://b.example')
  controller.retry('https://b.example')
  expect(factory.options).toHaveLength(3)
  expect(factory.options[2]?.recovering).toBe(true)
  expect(factory.options[2]?.base).toBe('https://b.example')
  expect(factory.connections[0]?.close).not.toHaveBeenCalled()
  controller.dispose()
})

it('离线事件立即生效，断线清空余下缓冲', () => {
  vi.useFakeTimers()
  const factory = connectionFactory()
  const onSampleBatches = vi.fn()
  const base = 'https://a.example'
  const controller = createDashboardRealtime({
    getSources: () => [{ base, ids: ['a'] }], getTimeoutMinutes: () => 0, refreshRest: vi.fn(),
    onSampleBatches, onSourceState: vi.fn(), onTimeoutChange: vi.fn(), onPausedChange: vi.fn(),
    createSocket: factory.createSocket,
  })
  controller.start()
  const socket = factory.options[0]!
  const first = { serverId: 'a', timestamp: Date.now(), data: { cpu: 10 } }
  socket.onSamples([first])
  socket.onSamples([{ ...first, data: { net_out_speed: 9 } }, { ...first, data: { is_online: false } }])
  expect(onSampleBatches).toHaveBeenCalledTimes(2)
  socket.onSamples([first])
  socket.onState('backoff')
  expect(onSampleBatches).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(1000)
  expect(onSampleBatches).toHaveBeenLastCalledWith([{ base, samples: [
    { ...first, data: { net_out_speed: 9 } },
    { ...first, data: { is_online: false } },
  ] }])
  controller.dispose()
})

it.each([120, 999, 1100])('节流后 %i ms 同步订阅，已接收的无时间推送只提交一次且保留接收时间', (delay) => {
  vi.useFakeTimers()
  const factory = connectionFactory()
  const base = 'https://a.example'
  const onSampleBatches = vi.fn()
  const controller = createDashboardRealtime({
    getSources: () => [{ base, ids: ['a'] }], getTimeoutMinutes: () => 0, refreshRest: vi.fn(),
    onSampleBatches, onSourceState: vi.fn(), onTimeoutChange: vi.fn(), onPausedChange: vi.fn(),
    createSocket: factory.createSocket,
  })
  controller.start()
  const socket = factory.options[0]!
  socket.onSamples([{ serverId: 'a', timestamp: Date.now(), data: { cpu: 10 } }])
  vi.advanceTimersByTime(90)
  const sample = { serverId: 'a', timestamp: null, data: { net_out_speed: 9 } }
  const receivedAt = Date.now()
  socket.onSamples([sample])
  vi.advanceTimersByTime(delay - 90)
  controller.sync()
  vi.advanceTimersByTime(1000)
  expect(onSampleBatches).toHaveBeenLastCalledWith([{ base, samples: [{ ...sample, receivedAt }] }])
  vi.advanceTimersByTime(1500)
  expect(onSampleBatches).toHaveBeenCalledTimes(2)
  controller.dispose()
})

it('1008 后切后台再返回不自动重连', async () => {
  const visibility = new FakeVisibility()
  const factory = connectionFactory()
  const controller = createDashboardRealtime({
    getSources: () => [{ base: 'https://a.example', ids: ['a'] }], getTimeoutMinutes: () => 0,
    refreshRest: async () => {}, onSampleBatches: vi.fn(), onSourceState: vi.fn(),
    onTimeoutChange: vi.fn(), onPausedChange: vi.fn(), createSocket: factory.createSocket, documentRef: visibility,
  })
  controller.start()
  factory.options[0]!.onState('denied')
  visibility.hidden = true
  visibility.emit()
  visibility.hidden = false
  visibility.emit()
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(factory.connections).toHaveLength(1)
  controller.retry('https://a.example')
  expect(factory.connections).toHaveLength(2)
  controller.dispose()
})
