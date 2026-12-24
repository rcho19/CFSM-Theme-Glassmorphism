// 在仓库外准备 Playwright 和 Chrome。参数为改造前构建的目录，省略时只测当前 dist。
import { createRequire } from 'node:module'
import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const { chromium } = createRequire(import.meta.url)('playwright')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const baseline = process.argv[2]

async function measure(root) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const sockets = []
  const requests = []
  const start = Date.now() - 10000
  const servers = Array.from({ length: 100 }, (_, i) => ({
    id: i === 0 ? 'node' : String(i), name: 'fixture' + i, last_updated: start,
    is_online: true, net_in_speed: 2097152, net_out_speed: 3145728, cpu: 10,
  }))
  await page.route('**/*', route => {
    const { pathname } = new URL(route.request().url())
    if (pathname === '/') return route.fulfill({ path: resolve(root, 'index.html') })
    if (/^\/assets\/[\w.-]+$/.test(pathname)) return route.fulfill({ path: resolve(root, pathname.slice(1)) })
    if (!pathname.startsWith('/api/')) return route.abort()
    requests.push(pathname)
    const json = pathname === '/api/config'
      ? { is_public: true, site_title: 'Fixture', theme_options: { hideEarth: true, themeMode: 'light' } }
      : { servers, stats: { total: 100, online: 100, offline: 0 } }
    return route.fulfill({ json })
  })
  await page.routeWebSocket('**/api/ws*', socket => {
    sockets.push(socket)
    socket.onMessage(() => {})
  })
  await page.goto('http://127.0.0.1:4183/')
  await page.locator('.node-card').first().waitFor()
  await wait(550)
  const session = await page.context().newCDPSession(page)
  await session.send('Performance.enable')
  const metrics = async () => Object.fromEntries(
    (await session.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]),
  )
  await page.evaluate(() => {
    window.bench = { changes: 0, longs: [] }
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) window.bench.longs.push(Math.round(entry.duration))
    }).observe({ type: 'longtask' })
    new MutationObserver(() => window.bench.changes++).observe(
      document.querySelector('[data-general-card-key="uploadSpeed"]'),
      { subtree: true, childList: true, characterData: true },
    )
  })
  const send = data => sockets[0].send(JSON.stringify({
    type: 'batchUpdate', updates: [{ serverId: 'node', samples: [{ ts: Date.now(), data }] }],
  }))
  await session.send('HeapProfiler.collectGarbage')
  const before = await metrics()
  const sent = Date.now()
  send({ net_out_speed: 9437184 })
  await page.waitForFunction(() => window.bench.changes > 0)
  const first = Date.now() - sent
  for (let k = 1; k <= 60; k++) {
    for (let j = 0; j < 10; j++) send({ cpu: j, net_out_speed: (10 + k) * 1048576 })
    await wait(50)
  }
  await wait(1100)
  const after = await metrics()
  await session.send('HeapProfiler.collectGarbage')
  const result = {
    version: root === 'dist' ? 'current' : 'before', requests, sockets: sockets.length, first,
    taskMs: Math.round((after.TaskDuration - before.TaskDuration) * 1000),
    heapMB: ((await metrics()).JSHeapUsedSize - before.JSHeapUsedSize) / 1e6,
    ...await page.evaluate(() => window.bench),
  }
  console.log(JSON.stringify(result))
  assert.equal(result.sockets, 1)
  assert.deepEqual(requests.slice().sort(), ['/api/config', '/api/servers'])
  assert.ok(first < 1000 && result.changes <= 1 + Math.ceil((Date.now() - sent) / 1000))
  await page.close()
}

try {
  for (let i = 0; i < 3; i++) {
    if (baseline) await measure(baseline)
    await measure('dist')
  }
} finally {
  await browser.close()
}
