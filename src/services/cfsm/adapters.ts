import { copyMetrics, metrics } from '@/domain/realtime-metrics'
import { normalizeTimestampMilliseconds as millis } from '@/utils/format'
import { applyLifecycle, FIVE_MINUTES_MS, presenceAt, rate, snapshotRates, type Lifecycle } from '@/domain/realtime-state'
export { isDisconnected } from '@/domain/realtime-state'
import { splitProviderTags } from './provider-tags'
import type {
  ApiSource,
  CfsmRealtimeSample,
  CfsmServer,
  DiskIoMetrics,
  GpuMetrics,
  HistoryPoint,
  LatencyCarrier,
  LatencyWindowSample,
  LatestReportUpdate,
  ProbeValue,
  ProbeValues,
  ServerCollection,
  ServerSystemConfig,
  SiteConfig,
  ThemeOptionsSaveResult,
} from '@/types/cfsm'
import {
  DEFAULT_PROBE_LABELS,
  LEGACY_PROBE_TARGETS,
  PROBE_TARGETS,
} from '@/constants/probes'


export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringValue(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function numberValue(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string' || value.trim() === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function booleanValue(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'true'
}

function objectValue(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

function preferredThemeValue(value: unknown): SiteConfig['preferredTheme'] {
  return value === 'dark' || value === 'light' ? value : 'auto'
}

function liveSocketTimeoutMinutes(value: unknown): number {
  const minutes = numberValue(value)
  return minutes !== null && Number.isInteger(minutes) && minutes >= 0 && minutes <= 1440
    ? minutes
    : 0
}

function defaultLanguageValue(value: unknown): SiteConfig['defaultLanguage'] {
  return value === 'zh' || value === 'en' ? value : 'auto'
}

function reachabilityValue(value: unknown): '0' | '1' | null {
  if (value === '1' || value === 1 || value === true) return '1'
  if (value === '0' || value === 0 || value === false) return '0'
  return null
}

function splitTags(value: unknown): string[] {
  const values = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
  return [...new Set(values.map(stringValue).filter((item): item is string => item !== null))]
}

function loadValues(value: unknown): [number | null, number | null, number | null] {
  const values = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.trim().split(/\s+/)
      : []
  return [numberValue(values[0]), numberValue(values[1]), numberValue(values[2])]
}

function probeValue(value: unknown): ProbeValue {
  if (value === null) return null
  if (value === false || value === undefined) return false
  return numberValue(value) ?? false
}

function probeValues(value: Record<string, unknown>, prefix: 'ping' | 'loss'): ProbeValues {
  return {
    ct: probeValue(value[`${prefix}_ct`]),
    cu: probeValue(value[`${prefix}_cu`]),
    cm: probeValue(value[`${prefix}_cm`]),
    bd: probeValue(value[`${prefix}_bd`]),
    node_1: probeValue(value[`${prefix}_node_1`]),
    node_2: probeValue(value[`${prefix}_node_2`]),
    node_3: probeValue(value[`${prefix}_node_3`]),
    node_4: probeValue(value[`${prefix}_node_4`]),
  }
}

/**
 * 解析 `/api/servers` 的延迟 / 丢包窗口。
 *
 * 服务端会给每个点写入全部 8 个探测目标，因此这里也必须读全 8 个——
 * 只读旧四线路会静默丢掉 `node_1`～`node_4`，而 CFSM 2.8.5 起这四个是正式功能。
 * 点顺序服务端已保证升序，这里按 `ts` 再稳一次，避免旧库或缓存返回乱序。
 */
function latencyWindow(value: unknown): LatencyWindowSample[] {
  if (!Array.isArray(value)) return []

  return value
    .flatMap((entry) => {
      if (!isRecord(entry)) return []
      const timestamp = numberValue(entry.ts)
      if (timestamp === null) return []
      return [{
        timestamp,
        ...Object.fromEntries(PROBE_TARGETS.map((target) => [target, probeValue(entry[target])])),
      } as LatencyWindowSample]
    })
    .sort((left, right) => left.timestamp - right.timestamp)
}

/*
 * 与 CFSM 服务端 `hasDiskMetricsPayload` 一致：六项全为 0 或缺失视为没有磁盘 IO 数据。
 * 服务端把这种采样以 null 写入历史、输出时去掉 `disk` 对象；这里同样返回 undefined，
 * 实时与历史因此表现一致（图上是缺口，而不是一条 0 线）。
 */
function diskIoValue(value: unknown): DiskIoMetrics | undefined {
  if (!isRecord(value)) return undefined
  const disk = {
    readBps: numberValue(value.read_bps) ?? 0,
    writeBps: numberValue(value.write_bps) ?? 0,
    readIops: numberValue(value.read_iops) ?? 0,
    writeIops: numberValue(value.write_iops) ?? 0,
    awaitMs: numberValue(value.await_ms) ?? 0,
    utilization: numberValue(value.util) ?? 0,
  }
  return Object.values(disk).some((metric) => metric !== 0) ? disk : undefined
}

function legacyHistoryDiskIoValue(value: Record<string, unknown>): DiskIoMetrics | undefined {
  return diskIoValue({
    read_bps: value.disk_read_bps,
    write_bps: value.disk_write_bps,
    read_iops: value.disk_read_iops,
    write_iops: value.disk_write_iops,
    await_ms: value.disk_await_ms,
    util: value.disk_util,
  })
}

function gpuValues(value: unknown): GpuMetrics[] {
  let candidate = value
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate) as unknown
    } catch {
      return []
    }
  }
  if (!Array.isArray(candidate)) return []

  return candidate.flatMap((entry) => {
    if (!isRecord(entry)) return []
    const id = stringValue(entry.id)
    const name = stringValue(entry.name)
    if (id === null || name === null) return []
    return [{ id, name, utilization: numberValue(entry.info) }]
  })
}

function latestReportUpdates(value: unknown): LatestReportUpdate[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    if (!isRecord(entry)) return []
    const serverId = stringValue(entry.serverId)
    if (serverId === null) return []
    const samples = Array.isArray(entry.samples)
      ? entry.samples.flatMap((sample) => {
          if (!isRecord(sample)) return []
          const timestamp = numberValue(sample.ts)
          const data = objectValue(sample.data)
          return timestamp === null ? [] : [{ timestamp, data }]
        })
      : []
    return [{
      serverId,
      reportTimestamp: numberValue(entry.reportTs),
      reportAgeMs: numberValue(entry.reportAgeMs),
      samples,
    }]
  })
}

function systemConfig(value: unknown): ServerSystemConfig | undefined {
  if (!isRecord(value)) return undefined
  const result: ServerSystemConfig = {}
  if ('show_price' in value) result.showPrice = booleanValue(value.show_price)
  if ('show_expire' in value) result.showExpire = booleanValue(value.show_expire)
  if ('show_tf' in value) result.showTraffic = booleanValue(value.show_tf)
  if ('show_three_net_details' in value) result.showThreeNet = booleanValue(value.show_three_net_details)
  const historyPoints = numberValue(value.long_history_points)
  if (historyPoints !== null) result.longHistoryPoints = historyPoints
  return Object.keys(result).length > 0 ? result : undefined
}

function onlineFlag(value: unknown): boolean | null {
  if (booleanValue(value)) return true
  return [false, 0, '0', 'false'].some(item => item === value) ? false : null
}

export function isOfflineSample(sample: CfsmRealtimeSample): boolean {
  return onlineFlag(sample.data.is_online) === false
}

function speed(value: unknown): number | null {
  const n = numberValue(value)
  return n !== null && n >= 0 ? n : null
}

function report(input: Record<string, unknown>): number | null {
  return millis(numberValue(input.sample_timestamp)) ?? millis(numberValue(input.last_updated))
}

function requiredRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(label + ' response must be an object')
  return value
}

export function normalizeSiteConfig(value: unknown): SiteConfig {
  const input = requiredRecord(value, 'Config')
  const latencyConfig = objectValue(input.latency_window)
  const title = stringValue(input.site_title)

  return {
    version: stringValue(input.version),
    latestWorkersVersion: stringValue(input.last_workers_version),
    latestAgentVersion: stringValue(input.last_agent_version),
    isPublic: booleanValue(input.is_public),
    authorization: booleanValue(input.authorization),
    turnstileEnabled: booleanValue(input.turnstile_enabled),
    turnstileLoginEnabled: booleanValue(input.turnstile_login_enabled),
    turnstileSiteKey: stringValue(input.turnstile_site_key),
    probeLabels: {
      ct: stringValue(input.custom_ct_name) ?? DEFAULT_PROBE_LABELS.ct,
      cu: stringValue(input.custom_cu_name) ?? DEFAULT_PROBE_LABELS.cu,
      cm: stringValue(input.custom_cm_name) ?? DEFAULT_PROBE_LABELS.cm,
      bd: stringValue(input.custom_bd_name) ?? DEFAULT_PROBE_LABELS.bd,
      node_1: stringValue(input.node_1_name) ?? DEFAULT_PROBE_LABELS.node_1,
      node_2: stringValue(input.node_2_name) ?? DEFAULT_PROBE_LABELS.node_2,
      node_3: stringValue(input.node_3_name) ?? DEFAULT_PROBE_LABELS.node_3,
      node_4: stringValue(input.node_4_name) ?? DEFAULT_PROBE_LABELS.node_4,
    },
    siteTitle: title ?? 'CF Server Monitor',
    preferredTheme: preferredThemeValue(input.preferred_theme),
    defaultLanguage: defaultLanguageValue(input.default_language),
    themeOptions: objectValue(input.theme_options),
    verified: booleanValue(input.verified),
    turnstileVerified: stringValue(input.turnstile_verified),
    frontendWebsocketTimeoutMinutes: liveSocketTimeoutMinutes(input.frontend_ws_timeout_minutes),
    longHistoryPoints: numberValue(input.long_history_points) ?? 120,
    latencyWindow: {
      points: numberValue(latencyConfig.points) ?? 20,
      hours: numberValue(latencyConfig.hours) ?? 2,
    },
  }
}

export function normalizeServer(
  value: unknown,
  source: ApiSource,
  now = Date.now(),
): CfsmServer {
  const input = requiredRecord(value, 'Server')
  const id = stringValue(input.id)
  if (id === null) throw new Error('Server response is missing a valid id')
  const [load1, load5, load15] = loadValues(input.load_avg)
  const { tags, providerTags } = splitProviderTags(splitTags(input.tags))

  const time = report(input) ?? millis(numberValue(input.timestamp))
  const lastUpdated = time !== null && time <= now + FIVE_MINUTES_MS ? time : null
  const presence = presenceAt(onlineFlag(input.is_online), lastUpdated, now)
  const networkInSpeed = speed(input.net_in_speed)
  const networkOutSpeed = speed(input.net_out_speed)
  const server: CfsmServer = {
    id,
    source,
    presence,
    rates: {
      in: rate(networkInSpeed, lastUpdated, 'net_in_speed' in input),
      out: rate(networkOutSpeed, lastUpdated, 'net_out_speed' in input),
    },
    name: stringValue(input.name) ?? id,
    group: stringValue(input.server_group) ?? '',
    tags,
    providerTags,
    price: stringValue(input.price),
    billingCycle: stringValue(input.billing_cycle),
    autoRenewal: stringValue(input.auto_renewal),
    currency: stringValue(input.currency),
    expireDate: stringValue(input.expire_date),
    trafficLimit: stringValue(input.traffic_limit),
    trafficCalculationType: stringValue(input.traffic_calc_type),
    resetDay: numberValue(input.reset_day),
    reportInterval: numberValue(input.report_interval),
    websocketReportInterval: numberValue(input.wss_report_interval),
    hidden: booleanValue(input.is_hidden),
    sortOrder: numberValue(input.sort_order),
    online: presence.state === 'online',
    cpu: numberValue(input.cpu),
    load1,
    load5,
    load15,
    networkInSpeed,
    networkOutSpeed,
    networkReceived: numberValue(input.net_rx),
    networkTransmitted: numberValue(input.net_tx),
    monthlyNetworkReceived: numberValue(input.net_rx_monthly),
    monthlyNetworkTransmitted: numberValue(input.net_tx_monthly),
    processes: numberValue(input.processes),
    tcpConnections: numberValue(input.tcp_conn),
    udpConnections: numberValue(input.udp_conn),
    latency: probeValues(input, 'ping'),
    packetLoss: probeValues(input, 'loss'),
    latencyWindowUpdatedAt: Array.isArray(input.ping) ? now : undefined,
    latencyWindow: latencyWindow(input.ping),
    packetLossWindow: latencyWindow(input.loss),
    memoryTotal: numberValue(input.ram_total),
    memoryUsed: numberValue(input.ram_used),
    swapTotal: numberValue(input.swap_total),
    swapUsed: numberValue(input.swap_used),
    diskTotal: numberValue(input.disk_total),
    diskUsed: numberValue(input.disk_used),
    diskIo: diskIoValue(input.disk),
    cpuCores: numberValue(input.cpu_cores),
    cpuInfo: stringValue(input.cpu_info),
    gpus: gpuValues(input.gpu_info),
    architecture: stringValue(input.arch),
    operatingSystem: stringValue(input.os),
    kernelVersion: stringValue(input.kernel_version),
    region: stringValue(input.region),
    ipV4Reachable: reachabilityValue(input.ip_v4),
    ipV6Reachable: reachabilityValue(input.ip_v6),
    bootTime: numberValue(input.boot_time),
    agentVersion: stringValue(input.agent_version),
    lastUpdated,
    timestamp: numberValue(input.timestamp),
    latestReportUpdates: latestReportUpdates(input.latestReportUpdates),
    systemConfig: systemConfig(input.sysConfig),
  }
  return server.online ? server : snapshotRates(server)
}

/*
 * `/api/servers` 把 `show_price` / `show_expire` / `show_tf` 放在**响应顶层**的
 * `sysConfig` 里，而不是每台节点上（见 CFSM `handleServersAPI`）。
 * 这里把站点级开关下发到每台节点，节点自身若带同名字段则以节点为准。
 * 不下发的话这些开关会被解析后直接丢弃，运营方隐藏价格 / 到期 / 流量的设置将完全失效。
 */
function withSiteVisibility(
  server: CfsmServer,
  site: ServerSystemConfig | undefined,
): CfsmServer {
  if (!site) return server
  const merged: ServerSystemConfig = { ...site, ...server.systemConfig }
  return { ...server, systemConfig: merged }
}

export function normalizeServerCollection(
  value: unknown,
  source: ApiSource,
  now = Date.now(),
): ServerCollection {
  const input = requiredRecord(value, 'Servers')
  if (!Array.isArray(input.servers)) throw new Error('Servers response is missing the servers array')

  const site = systemConfig(input.sysConfig)

  return {
    source,
    servers: input.servers.flatMap((server) => {
      if (!isRecord(server) || stringValue(server.id) === null) return []
      return [withSiteVisibility(normalizeServer(server, source, now), site)]
    }),
    stats: objectValue(input.stats),
    systemConfig: site,
  }
}

function realtimeSampleData(value: Record<string, unknown>): Record<string, unknown> | null {
  const candidates = [value.data, value.payload, value.metrics]
  return candidates.find(isRecord) ?? null
}

export function normalizeSocketBatch(value: unknown): CfsmRealtimeSample[] {
  if (!isRecord(value) || value.type !== 'batchUpdate' || !Array.isArray(value.updates)) return []
  const messageTimestamp = numberValue(value.ts) ?? numberValue(value.timestamp)

  return value.updates.flatMap((rawUpdate) => {
    if (!isRecord(rawUpdate) || !Array.isArray(rawUpdate.samples)) return []
    const serverId = stringValue(rawUpdate.serverId)
    if (serverId === null) return []
    const updateTimestamp = numberValue(rawUpdate.ts)
      ?? numberValue(rawUpdate.timestamp)
      ?? messageTimestamp

    return rawUpdate.samples
      .flatMap((rawSample, index) => {
        if (!isRecord(rawSample)) return []
        const data = realtimeSampleData(rawSample)
        if (data === null) return []
        const frame = numberValue(rawSample.ts) ?? numberValue(rawSample.timestamp)
        // 纯状态帧中的 last_updated 可能只是上一次指标采集时间。
        const statusOnly = onlineFlag(data.is_online) !== null && !sampleFields(data).length
        const own = numberValue(data.sample_timestamp) ?? (statusOnly ? null : numberValue(data.last_updated))
          ?? frame ?? numberValue(data.timestamp)
        return [{ serverId, timestamp: own ?? updateTimestamp, data: { ...data }, index,
          envelopeTime: own === null && updateTimestamp !== null }]
      })
      .sort((left, right) => {
        if (left.timestamp === null && right.timestamp === null) return left.index - right.index
        if (left.timestamp === null) return 1
        if (right.timestamp === null) return -1
        return (millis(left.timestamp) ?? 0) - (millis(right.timestamp) ?? 0) || left.index - right.index
      })
      .map((sample) => ({
        serverId: sample.serverId,
        timestamp: sample.timestamp,
        data: sample.data,
        ...(sample.envelopeTime ? { envelopeTime: true } : {}),
      }))
  })
}

function sampleFields(input: Record<string, unknown>): string[] {
  return Object.keys(input).filter(key => {
    if (!metrics.has(key)) return false
    const value = input[key]
    if (value === null) return true
    if (key === 'net_in_speed' || key === 'net_out_speed') return speed(value) !== null
    if (key.startsWith('ping_') || key.startsWith('loss_')) return value === false || numberValue(value) !== null
    if (key === 'disk') return diskIoValue(value) !== undefined
    if (key === 'gpu_info') return gpuValues(value).length > 0
    if (key === 'load_avg') return loadValues(value).some(n => n !== null)
    return numberValue(value) !== null
  })
}

// 两个入口共用方向时间。纯上线事件不更新 lastUpdated，恢复速率也要对照事件时间。
function canRestoreRate(server: CfsmServer, key: 'in' | 'out', at: number): boolean {
  const prior = server.rates[key]
  if (prior.state !== 'stale' && prior.state !== 'cleared') return true
  const { source, at: eventAt } = server.presence
  return at > (prior.measuredAt ?? server.lastUpdated ?? 0)
    && (source !== 'event' || at >= (eventAt ?? 0))
}

function inspectSample(sample: CfsmRealtimeSample, now: number, server?: CfsmServer) {
  const input = sample.data
  const flag = onlineFlag(input.is_online)
  const frame = millis(sample.timestamp)
  const valid = sampleFields(input)
  const reportAt = valid.length ? report(input) : null
  const at = reportAt ?? (sample.envelopeTime ? null : frame)
  // 外层时间可以淘汰旧消息，但不能记作末次采集。
  const time = at ?? frame
  if (time !== null && Math.abs(now - time) > FIVE_MINUTES_MS) return null

  // 旧速率不能单独使节点上线。明确清空和其他指标仍各自生效。
  const fields = valid.filter(key => {
    if (!server || at === null || input[key] === null) return true
    if (key === 'net_in_speed') return canRestoreRate(server, 'in', at)
    if (key === 'net_out_speed') return canRestoreRate(server, 'out', at)
    return true
  })
  if (!fields.length && flag === null && Object.keys(input).every(key => metrics.has(key)
    || key === 'sample_timestamp' || key === 'timestamp' || key === 'last_updated')) return null
  return { fields, flag, measured: fields.some(key => input[key] !== null), at }
}

export function confirmsRealtime(sample: CfsmRealtimeSample, now: number): boolean {
  const event = inspectSample(sample, now)
  return event !== null && (event.flag !== null || event.measured)
}

export function mergeRealtimeSample(server: CfsmServer, sample: CfsmRealtimeSample, receivedAt: number): CfsmServer {
  return acceptRealtimeSample(server, sample, receivedAt)?.server ?? server
}

export function acceptRealtimeSample(server: CfsmServer, sample: CfsmRealtimeSample, receivedAt: number) {
  if (server.id !== sample.serverId) return null
  const event = inspectSample(sample, receivedAt, server)
  if (!event) return null
  const { fields, flag, measured, at } = event
  const input = sample.data
  const prior = server.presence
  const boundary = prior.source === 'receipt' ? server.lastUpdated : prior.at
  if (at !== null && boundary !== null) {
    if (at < boundary || (at === boundary && prior.state === 'offline-explicit' && flag !== false)) return null
  }

  const normalized = normalizeServer({ ...input, id: server.id }, server.source, receivedAt)
  const next = { ...server, rates: { ...server.rates } }
  if (measured || flag !== null) {
    next.presence = presenceAt(flag ?? true, at, receivedAt, !measured)
    next.online = next.presence.state === 'online'
  }
  if (measured && at !== null) {
    next.lastUpdated = at
    next.timestamp = sample.timestamp
  }
  if (fields.includes('net_in_speed')) next.rates.in = rate(normalized.networkInSpeed, at, true)
  if (fields.includes('net_out_speed')) next.rates.out = rate(normalized.networkOutSpeed, at, true)

  const name = stringValue(input.name)
  if (name !== null) next.name = name
  if ('server_group' in input) next.group = normalized.group
  if ('tags' in input) {
    next.tags = normalized.tags
    next.providerTags = normalized.providerTags
  }
  if ('price' in input) next.price = normalized.price
  if ('billing_cycle' in input) next.billingCycle = normalized.billingCycle
  if ('auto_renewal' in input) next.autoRenewal = normalized.autoRenewal
  if ('currency' in input) next.currency = normalized.currency
  if ('expire_date' in input) next.expireDate = normalized.expireDate
  if ('traffic_limit' in input) next.trafficLimit = normalized.trafficLimit
  if ('traffic_calc_type' in input) next.trafficCalculationType = normalized.trafficCalculationType
  if ('reset_day' in input) next.resetDay = normalized.resetDay
  if ('report_interval' in input) next.reportInterval = normalized.reportInterval
  if ('wss_report_interval' in input) next.websocketReportInterval = normalized.websocketReportInterval
  if ('is_hidden' in input) next.hidden = normalized.hidden
  if ('sort_order' in input) next.sortOrder = normalized.sortOrder
  copyMetrics(next, normalized, fields)
  if ('cpu_cores' in input) next.cpuCores = normalized.cpuCores
  if ('cpu_info' in input) next.cpuInfo = normalized.cpuInfo
  if ('arch' in input) next.architecture = normalized.architecture
  if ('os' in input) next.operatingSystem = normalized.operatingSystem
  if ('kernel_version' in input) next.kernelVersion = normalized.kernelVersion
  if ('region' in input) next.region = normalized.region
  if ('ip_v4' in input) next.ipV4Reachable = normalized.ipV4Reachable
  if ('ip_v6' in input) next.ipV6Reachable = normalized.ipV6Reachable
  if ('boot_time' in input) next.bootTime = normalized.bootTime
  if ('agent_version' in input) next.agentVersion = normalized.agentVersion

  return { server: next.online ? next : snapshotRates(next), fields, at }
}

type Change = Lifecycle | { type: 'sample', sample: CfsmRealtimeSample, receivedAt: number }

/** 每个节点只记录请求在途期间的输入，回放与正常更新共用同一组纯函数。 */
export class RefreshTransaction {
  private readonly events: Change[] = []

  constructor(private readonly before: CfsmServer) {}

  record(event: Change): void {
    this.events.push(structuredClone(event))
  }

  finish(fresh: CfsmServer, now: number): CfsmServer {
    const before = this.before
    const time = fresh.lastUpdated ?? 0
    const older = time < (before.lastUpdated ?? 0)
    let current = { ...fresh, rates: { ...fresh.rates } }
    if (older) {
      copyMetrics(current, before, [...metrics])
      current.lastUpdated = before.lastUpdated
      current.timestamp = before.timestamp
    }
    // 指标和上下线事件各自比较。无时标事件只保护到下一次真实上报。
    const prior = before.presence
    const boundary = prior.source === 'receipt' ? before.lastUpdated ?? 0 : prior.at ?? 0
    const keepTie = prior.state === 'offline-explicit' || prior.source === 'receipt'
    if (older || time < boundary || (time === boundary && keepTie)) {
      current.presence = prior
      current.online = before.online
    }
    for (const key of ['in', 'out'] as const) {
      const column = key === 'in' ? 'networkInSpeed' : 'networkOutSpeed'
      if (older || fresh.rates[key].state === 'missing' || !canRestoreRate(before, key, time)) {
        current.rates[key] = before.rates[key]
        current[column] = before[column]
      }
    }
    if (!current.online) current = snapshotRates(current)
    for (const event of this.events) {
      current = event.type === 'sample'
        ? mergeRealtimeSample(current, event.sample, event.receivedAt)
        : applyLifecycle(current, event)
    }
    return applyLifecycle(current, { type: 'check', at: now })
  }
}

export function normalizeHistory(value: unknown): HistoryPoint[] {
  if (!Array.isArray(value)) throw new Error('History response must be an array')

  return value.flatMap((entry) => {
    if (!isRecord(entry)) return []
    const timestamp = numberValue(entry.timestamp)
    if (timestamp === null) return []
    const [load1, load5, load15] = loadValues(entry.load_avg)

    return [{
      timestamp,
      cpu: numberValue(entry.cpu),
      gpus: gpuValues(entry.gpu_info),
      memoryUsed: numberValue(entry.ram_used),
      memoryTotal: numberValue(entry.ram_total),
      swapUsed: numberValue(entry.swap_used),
      swapTotal: numberValue(entry.swap_total),
      diskUsed: numberValue(entry.disk_used),
      diskTotal: numberValue(entry.disk_total),
      networkInSpeed: numberValue(entry.net_in_speed),
      networkOutSpeed: numberValue(entry.net_out_speed),
      networkReceived: numberValue(entry.net_rx),
      networkTransmitted: numberValue(entry.net_tx),
      processes: numberValue(entry.processes),
      tcpConnections: numberValue(entry.tcp_conn),
      udpConnections: numberValue(entry.udp_conn),
      load1,
      load5,
      load15,
      temperature: numberValue(entry.temperature),
      latency: probeValues(entry, 'ping'),
      packetLoss: probeValues(entry, 'loss'),
      diskIo: diskIoValue(entry.disk) ?? legacyHistoryDiskIoValue(entry),
    }]
  })
}

export function normalizeThemeOptionsSave(value: unknown): ThemeOptionsSaveResult {
  const input = requiredRecord(value, 'Theme options save')
  return {
    success: input.success === true,
    themeOptions: objectValue(input.theme_options),
    message: stringValue(input.message),
  }
}

export function latencyCarrierKeys(): readonly LatencyCarrier[] {
  return LEGACY_PROBE_TARGETS
}
