type Coordinates = readonly [latitude: number, longitude: number]

const REGION_CENTERS: Readonly<Record<string, Coordinates>> = {
  AD: [42.55, 1.58], AE: [24.4, 54.3], AR: [-38.4, -63.6], AT: [47.5, 14.5], AU: [-25.3, 133.8],
  BD: [23.7, 90.4], BE: [50.5, 4.5], BG: [42.7, 25.5], BH: [26.1, 50.6], BR: [-14.2, -51.9],
  CA: [56.1, -106.3], CH: [46.8, 8.2], CL: [-35.7, -71.5], CN: [35.9, 104.2], CO: [4.6, -74.3],
  CZ: [49.8, 15.5], DE: [51.2, 10.5], DK: [56.3, 9.5], EE: [58.6, 25.0], EG: [26.8, 30.8],
  ES: [40.5, -3.7], FI: [61.9, 25.7], FR: [46.2, 2.2], GB: [55.4, -3.4], GR: [39.1, 21.8],
  HK: [22.3, 114.2], HR: [45.1, 15.2], HU: [47.2, 19.5], ID: [-0.8, 113.9], IE: [53.1, -8.2],
  IL: [31.0, 34.9], IN: [20.6, 79.0], IS: [65.0, -18.6], IT: [41.9, 12.6], JP: [36.2, 138.3],
  KR: [35.9, 127.8], KW: [29.3, 47.5], KZ: [48.0, 66.9], LT: [55.2, 23.9], LU: [49.8, 6.1],
  LV: [56.9, 24.6], MO: [22.2, 113.5], MX: [23.6, -102.6], MY: [4.2, 101.98], NL: [52.1, 5.3],
  NO: [60.5, 8.5], NZ: [-40.9, 174.9], PE: [-9.2, -75.0], PH: [12.9, 121.8], PK: [30.4, 69.3],
  PL: [51.9, 19.1], PT: [39.4, -8.2], QA: [25.4, 51.2], RO: [45.9, 24.97], RS: [44.0, 21.0],
  RU: [61.5, 105.3], SA: [23.9, 45.1], SE: [60.1, 18.6], SG: [1.35, 103.8], SI: [46.2, 14.8],
  SK: [48.7, 19.7], TH: [15.9, 100.99], TR: [39.0, 35.2], TW: [23.7, 121.0], UA: [48.4, 31.2],
  US: [37.1, -95.7], VN: [14.1, 108.3], ZA: [-30.6, 22.9],
}

const REGION_ALIASES: Readonly<Record<string, string>> = {
  'UNITED STATES': 'US', USA: 'US', 美国: 'US',
  'UNITED KINGDOM': 'GB', UK: 'GB', 英国: 'GB',
  CHINA: 'CN', 中国: 'CN',
  'HONG KONG': 'HK', 香港: 'HK',
  JAPAN: 'JP', 日本: 'JP',
  SINGAPORE: 'SG', 新加坡: 'SG',
  GERMANY: 'DE', 德国: 'DE',
  FRANCE: 'FR', 法国: 'FR',
  CANADA: 'CA', 加拿大: 'CA',
  AUSTRALIA: 'AU', 澳大利亚: 'AU',
  TAIWAN: 'TW', 台湾: 'TW',
  KOREA: 'KR', 'SOUTH KOREA': 'KR', 韩国: 'KR',
  NETHERLANDS: 'NL', 荷兰: 'NL',
}

export function resolveRegionCoordinates(region: string | null): { code: string, latitude: number, longitude: number } | null {
  const normalized = region?.normalize('NFKC').trim().toUpperCase()
  if (!normalized) return null
  const code = REGION_CENTERS[normalized] ? normalized : REGION_ALIASES[normalized]
  const coordinates = code ? REGION_CENTERS[code] : undefined
  if (!code || !coordinates) return null
  return { code, latitude: coordinates[0], longitude: coordinates[1] }
}
