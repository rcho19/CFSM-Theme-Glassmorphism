// 使用仓库外的 Playwright 与本机 Chrome，所有 HTTP/WS 请求均在浏览器内拦截。
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { strict as assert } from 'node:assert'

const { chromium } = createRequire(import.meta.url)('playwright')
const sites = ['a.example', 'b.example']
const index = (await readFile('dist/index.html', 'utf8')).replace('<head>',
  '<head><meta name="apiBase" content="https://a.example,https://b.example">')
const mb = 1024 * 1024
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(8000)
  await page.clock.install()
  const errors = []
  const connections = new Map()
  const requests = []
  const initial = Date.now() - 10000
  let snapshot = initial
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', async route => {
    const { hostname, pathname } = new URL(route.request().url())
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: index })
    if (/^\/assets\/[\w.-]+$/.test(pathname)) return route.fulfill({ path: 'dist' + pathname })
    if (!sites.includes(hostname) || !pathname.startsWith('/api/')) return route.abort()
    const node = { id: 'n', name: hostname, is_online: true, last_updated: snapshot, net_out_speed: 3 * mb }
    const config = { is_public: true, site_title: 'Fixture', frontend_ws_timeout_minutes: 1,
      theme_options: { hideEarth: true, themeMode: 'light', generalCardPreset: '流量' } }
    if (pathname === '/api/servers') {
      requests.push(hostname)
    }
    const json = pathname === '/api/config' ? config : pathname === '/api/servers'
      ? { servers: [node], stats: { online: 1, offline: 0 } } : []
    await route.fulfill({ json, headers: { 'access-control-allow-origin': '*' } })
  })
  await page.routeWebSocket('**/api/ws*', socket => {
    const key = new URL(socket.url()).hostname
    socket.onMessage(raw => {
      const message = JSON.parse(raw)
      if (message.type === 'subscribe') {
        assert.equal(message.scope, 'all')
        const list = connections.get(key) ?? []
        list.push(socket)
        connections.set(key, list)
      }
      if (message.type === 'ping') socket.send('{"type":"pong"}')
    })
  })
  const push = (site, data, ts) => connections.get(site).at(-1).send(JSON.stringify({
    type: 'batchUpdate', updates: [{ serverId: 'n', samples: [{ data, ts }] }],
  }))
  const up = page.locator('[data-general-card-key="uploadSpeed"]')
  const rate = async pattern => up.filter({ hasText: pattern }).waitFor()
  const now = () => page.evaluate(() => Date.now())
  const visibility = hidden => page.evaluate(value => {
    Object.defineProperty(document, 'hidden', { configurable: true, value })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
  await page.goto('https://a.example/')
  await page.locator('.node-card').nth(1).waitFor()
  await rate(/6\.0\s*MB/)
  assert.equal(connections.size, 2)
  const notice = page.locator('.realtime-notice')
  push(sites[0], { net_out_speed: 7 * mb }, await now())
  await rate(/10\.0\s*MB/)
  push(sites[0], { net_out_speed: 9 * mb }, await now())
  await visibility(true)
  await page.clock.fastForward(2000)
  assert.equal(await notice.count(), 0)
  snapshot = await now()
  await visibility(false)
  await rate(/6\.0\s*MB/)
  await page.clock.fastForward(1500)
  await rate(/6\.0\s*MB/)
  assert.equal(await notice.count(), 0)
  for (const site of sites) assert.equal(connections.get(site).length, 2)
  await connections.get(sites[0]).at(-1).close({ code: 1011 })
  await notice.getByText(/正在重连/).waitFor()
  await rate(/3\.0\s*MB/)
  await page.clock.fastForward(1500)
  await page.waitForTimeout(300)
  connections.get(sites[0]).at(-1).send('{"type":"hello"}')
  await notice.getByText(/已恢复/).waitFor()
  await rate(/3\.0\s*MB/)
  push(sites[0], { net_out_speed: 4 * mb }, await now())
  await rate(/7\.0\s*MB/)

  // 仅 A 离线，B 继续提供 3 MB/s。随后分别注入同刻和较旧的速率。
  await page.clock.runFor(200)
  const at = await now()
  push(sites[0], { is_online: false, sample_timestamp: at })
  await rate(/3\.0\s*MB/)
  push(sites[0], { net_out_speed: 8 * mb }, at)
  await page.clock.runFor(1200)
  await rate(/3\.0\s*MB/)
  push(sites[0], { is_online: true }, at + 100)
  await page.locator('.node-card__offline').waitFor({ state: 'hidden' })
  const counts = sites.map(site => connections.get(site).length)
  snapshot = at - 1
  await visibility(true)
  await visibility(false)
  await page.waitForTimeout(400)
  sites.forEach((site, i) => assert.equal(connections.get(site).length, counts[i] + 1))
  await rate(/3\.0\s*MB/)
  push(sites[0], { net_out_speed: 4 * mb }, at + 200)
  await rate(/7\.0\s*MB/)
  push(sites[0], { net_out_speed: null }, at + 400)
  await rate(/3\.0\s*MB/)
  push(sites[0], { net_out_speed: 8 * mb }, at + 300)
  await page.clock.runFor(1200)
  await rate(/3\.0\s*MB/)
  assert.deepEqual(requests.sort(), [...sites, ...sites, ...sites].sort())
  assert.deepEqual(errors, [])
  console.log('PASS 同 ID 多来源、前后台切换清空队列、无误报、握手不恢复旧值、单向恢复、同刻离线、拒绝旧 REST 与清空前的速率')
} finally {
  await browser.close()
}
