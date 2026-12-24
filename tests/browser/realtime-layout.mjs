// 在本地 dist 上运行。Playwright 与 Chrome 由仓库外提供。
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright')
const url = 'http://127.0.0.1:4178/'
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const server = spawn(process.execPath, ['tests/browser/mock-server.mjs'], { stdio: ['ignore', 'pipe', 'inherit'] })

async function check(mode, width, detail) {
  const page = await browser.newPage({ viewport: { width, height: 900 } })
  page.setDefaultTimeout(8000)
  const errors = []
  const sockets = []
  const list = !detail && mode === 'dark' && width === 768
  const selector = detail ? '.detail-topbar' : list ? '.node-list__row' : '.node-card'
  const size = { 320: 'mini', 375: 'compact', 768: 'comfortable', 1440: 'large' }[width]
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', async route => {
    const request = route.request().url()
    if (!request.startsWith(url)) return route.abort()
    if (!request.endsWith('/api/config')) return route.continue()
    const response = await route.fetch()
    const json = await response.json()
    Object.assign(json.theme_options, { themeMode: mode, nodeCardSize: size, defaultViewMode: list ? 'list' : 'card' })
    await route.fulfill({ response, json })
  })
  await page.routeWebSocket('**/api/ws*', socket => {
    sockets.push(socket)
    socket.onMessage(() => {})
  })
  await page.goto(url + (detail ? '#/server/fixture-1' : ''))
  await page.locator(selector).first().waitFor()
  await page.waitForTimeout(700)
  assert.equal(await page.locator('html').getAttribute('data-theme'), mode)
  const position = () => page.locator(selector).first().evaluate(el => [
    el.getBoundingClientRect().top, scrollY, document.documentElement.scrollWidth - innerWidth,
  ])
  const initial = await position()
  assert.equal(initial[2], 0)
  const notice = page.locator('.realtime-notice')
  async function verify(text) {
    await notice.getByText(text).waitFor()
    await page.waitForTimeout(300)
    assert.deepEqual(await position(), initial)
    assert.ok(await notice.evaluate(el => {
      const box = el.getBoundingClientRect()
      return box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth
    }))
  }
  await sockets[0].close({ code: 1011 })
  await verify(/正在重连/)
  await page.waitForTimeout(1000)
  sockets[1].send('{"type":"hello"}')
  await verify(/已恢复/)
  await sockets[1].close({ code: 1008 })
  await verify(/已停止重试/)
  const refreshed = page.waitForResponse(res => new URL(res.url()).pathname === (detail ? '/api/server' : '/api/servers'))
  for (const hidden of [true, false]) {
    await page.evaluate(value => {
      Object.defineProperty(document, 'hidden', { configurable: true, value })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
  }
  await refreshed
  await verify(/已停止重试/)
  assert.equal(sockets.length, 2)
  await notice.getByRole('button').click()
  await notice.waitFor({ state: 'hidden' })
  assert.deepEqual(await position(), initial)
  assert.deepEqual(errors, [])
  await page.close()
  console.log('PASS', mode, width, selector)
}

try {
  await Promise.race([once(server.stdout, 'data'), once(server, 'exit').then(() => { throw Error('预览启动失败') })])
  for (const mode of ['light', 'dark']) {
    for (const width of [320, 375, 768, 1440]) {
      await Promise.all([check(mode, width, false), check(mode, width, true)])
    }
  }
} finally {
  server.kill()
  await browser.close()
}
