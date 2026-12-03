import { FREE_NODE_TAG, parseBillingPrice } from '@/domain/finance'
import { resolveNodeProvider } from '@/domain/provider'
import { resolveRegionCoordinates } from '@/domain/regions'
import { parseTrafficLimitBytes } from '@/domain/traffic-limit'
import type { GlassServer } from '@/types/glassmorphism'

function normalizedText(value: string): string {
  return value.normalize('NFKC').trim().toLocaleLowerCase('zh-CN')
}

export interface NodeSearchOptions {
  priceVisible?: boolean
  providerAliases?: string
}

type Match = boolean | null

export function compileNodeSearch(query: string, options: NodeSearchOptions) {
  const clauses = normalizedText(query).split(/\s+/).flatMap((word) => {
    const negated = /^[-!]./.test(word)
    const terms = (negated ? word.slice(1) : word).split(/[|,，]+/).filter(Boolean)
    return terms.length ? [{ negated, terms }] : []
  })
  if (clauses.length === 0) return () => true

  return (server: GlassServer): boolean => {
    const primary = [server.name, server.group, server.sourceLabel, ...server.tags]
      .map(normalizedText).join('\n')
    const region = normalizedText(server.region ?? '')
    const regionCode = resolveRegionCoordinates(server.region)?.code
    let technical: string | undefined

    function matches(term: string): Match {
      switch (term) {
        case 'online': case '在线': return server.online
        case 'offline': case '离线': return !server.online
        case 'ipv4': case 'v4': return server.connectivity.ipv4 === null ? null : server.connectivity.ipv4 === '1'
        case 'ipv6': case 'v6': return server.connectivity.ipv6 === null ? null : server.connectivity.ipv6 === '1'
        case 'gpu': return server.gpus.length > 0
        case 'free': case '免费': {
          if (server.tags.includes(FREE_NODE_TAG)) return true
          if (!options.priceVisible || !server.showPrice) return null
          const price = parseBillingPrice(server.price)
          return price.status === 'free' ? true : price.status === 'paid' ? false : null
        }
        case 'unlimited': case '无限流量':
          return server.showTraffic ? parseTrafficLimitBytes(server.trafficLimit) === null : null
      }

      const cores = /^(\d+)(?:c|核|cores?)$/.exec(term)
      if (cores) return server.cpuCores === null ? null : server.cpuCores === Number(cores[1])

      const memory = /^(\d+(?:\.\d+)?)(g(?:b)?|m(?:b)?)$/.exec(term)
      if (memory) {
        if (server.memory.total === null || server.memory.total <= 0) return null
        const gib = memory[2]?.startsWith('g')
        const target = Number(memory[1])
        const actual = server.memory.total / (gib ? 1024 : 1)
        return Math.abs(actual - target) <= Math.max(gib ? 0.25 : 64, target * 0.15)
      }

      const termRegion = resolveRegionCoordinates(term)?.code
      if (termRegion && termRegion === regionCode) return true
      if (primary.includes(term) || region.includes(term)) return true
      if (termRegion && /^[a-z]{2}$/.test(term)) return false
      if (technical === undefined) {
        const { provider } = resolveNodeProvider(server, options.providerAliases)
        technical = [
          server.id, server.cpuInfo, server.operatingSystem, server.architecture,
          server.kernelVersion, server.agentVersion, provider?.displayName,
          server.providerTags.asn, server.providerTags.org, ...server.gpus.map((gpu) => gpu.name),
        ].map((value) => normalizedText(value ?? '')).join('\n')
      }
      return technical.includes(term)
    }

    return clauses.every(({ negated, terms }) =>
      negated ? terms.every((term) => matches(term) === false) : terms.some((term) => matches(term) === true),
    )
  }
}
