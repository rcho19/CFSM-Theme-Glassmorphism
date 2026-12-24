import type { CfsmServer } from '@/types/cfsm'
import { PROBE_TARGETS } from '@/constants/probes'
import type { GlassServer } from '@/types/glassmorphism'

/** 卡片直接读快照，统计、排序和峰值只读此出口。 */
export function liveRate(server: GlassServer, direction: 'in' | 'out'): number | null {
  if (!server.online) return null
  const network = server.network
  if (direction === 'in') return network.staleInSpeed ? null : network.inSpeed
  return network.staleOutSpeed ? null : network.outSpeed
}

export function combinedRate(server: GlassServer, peak = false): number | null {
  const down = liveRate(server, 'in')
  const up = liveRate(server, 'out')
  if (down === null || up === null) return down ?? up
  return peak ? Math.max(down, up) : down + up
}

const columns = {
  net_in_speed: ['networkInSpeed'], net_out_speed: ['networkOutSpeed'],
  cpu: ['cpu'], load_avg: ['load1', 'load5', 'load15'],
  net_rx: ['networkReceived'], net_tx: ['networkTransmitted'],
  net_rx_monthly: ['monthlyNetworkReceived'], net_tx_monthly: ['monthlyNetworkTransmitted'],
  processes: ['processes'], tcp_conn: ['tcpConnections'], udp_conn: ['udpConnections'],
  ram_total: ['memoryTotal'], ram_used: ['memoryUsed'], swap_total: ['swapTotal'], swap_used: ['swapUsed'],
  disk_total: ['diskTotal'], disk_used: ['diskUsed'], disk: ['diskIo'], gpu_info: ['gpus'],
} as const satisfies Record<string, readonly (keyof CfsmServer)[]>

export const metrics = new Set([
  ...Object.keys(columns),
  ...PROBE_TARGETS.flatMap(key => ['ping_' + key, 'loss_' + key]),
])

type MetricValues = Partial<Pick<CfsmServer, (typeof columns)[keyof typeof columns][number]>> &
  Pick<CfsmServer, 'latency' | 'packetLoss'>

export function copyMetrics(target: MetricValues, source: MetricValues, fields: readonly string[]): void {
  const copy = <K extends keyof MetricValues>(key: K) => {
    if (key in source || key in target) target[key] = source[key]
  }
  for (const [wire, keys] of Object.entries(columns)) {
    if (fields.includes(wire)) keys.forEach(copy)
  }
  for (const key of PROBE_TARGETS) {
    if (fields.includes('ping_' + key)) target.latency = { ...target.latency, [key]: source.latency[key] }
    if (fields.includes('loss_' + key)) target.packetLoss = { ...target.packetLoss, [key]: source.packetLoss[key] }
  }
}
