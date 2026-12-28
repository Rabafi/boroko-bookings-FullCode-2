import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'

const html = await readFile(new URL('../../src/renderer/index.html', import.meta.url), 'utf8')
const fallback = await readFile(new URL('../../src/renderer/public/startup-fallback.js', import.meta.url), 'utf8')

async function startServer(moduleHandler, pageHtml = html) {
  let pageLoads = 0
  const server = createServer(async (req, res) => {
    if (req.url === '/') {
      pageLoads += 1
      res.writeHead(200, { 'content-type': 'text/html' }).end(pageHtml)
    } else if (req.url === '/startup-fallback.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' }).end(fallback)
    } else if (req.url === '/src/main.jsx') {
      await moduleHandler(req, res)
    } else if (req.url === '/src/assets/tsa-bonno-restaurant-bar-os-logo-color.png') {
      res.writeHead(200, { 'content-type': 'image/png' }).end(await readFile(new URL('../../src/renderer/src/assets/tsa-bonno-restaurant-bar-os-logo-color.png', import.meta.url)))
    } else {
      res.writeHead(404).end()
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return { server, url: `http://127.0.0.1:${address.port}`, pageLoads: () => pageLoads }
}

test('Hospitality POS fallback uses the original Welcome colours and logo', { timeout: 120000 }, async () => {
  process.env.BOROKO_PRODUCT = 'hospitality-pos'
  const exported = (await import('../../electron.vite.config.js')).default
  const config = typeof exported === 'function' ? await exported({ command: 'build', mode: 'production' }) : exported
  const transform = config.renderer.plugins.find((plugin) => plugin.name === 'startup-product-style')
  const transformed = transform.transformIndexHtml(html)
  assert.match(transformed, /data-startup-product="hospitality-pos"/)
  let release
  const wait = new Promise((resolve) => { release = resolve })
  const fixture = await startServer(async (_req, res) => { await wait; res.writeHead(500).end() }, transformed)
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH })
  try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } })
    await page.goto(fixture.url, { waitUntil: 'commit' })
    await page.locator('.startup-logo').waitFor({ state: 'visible' })
    await page.waitForFunction(() => document.querySelector('.startup-logo').naturalWidth > 0)
    const style = await page.locator('.startup-card').evaluate((node) => ({ background: getComputedStyle(node).backgroundColor, radius: getComputedStyle(node).borderRadius }))
    assert.equal(style.background, 'rgba(255, 250, 244, 0.96)')
    assert.equal(style.radius, '28px')
    await mkdir(join(process.cwd(), '.tmp'), { recursive: true })
    process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1' // The deliberately stalled module keeps document loading open.
    await page.screenshot({ path: join(process.cwd(), '.tmp', 'bar-startup-welcome.png') })
  } finally {
    release()
    await browser.close()
    await new Promise((resolve) => fixture.server.close(resolve))
  }
})

test('development HTML allows Vite React preamble while production HTML keeps strict script CSP', async () => {
  process.env.BOROKO_PRODUCT = 'hospitality-pos'
  const exported = (await import('../../electron.vite.config.js')).default
  const configFor = async (command) => typeof exported === 'function'
    ? await exported({ command, mode: command === 'serve' ? 'development' : 'production' }) : exported
  const transformFor = async (command) => (await configFor(command)).renderer.plugins
    .find((plugin) => plugin.name === 'startup-product-style').transformIndexHtml(html)
  assert.match(await transformFor('serve'), /script-src 'self' 'unsafe-inline'/)
  assert.doesNotMatch(await transformFor('build'), /script-src 'self' 'unsafe-inline'/)
})

test('cold offline renderer paints local progress before the application module and replaces it on first UI commit', { timeout: 120000 }, async () => {
  let allowModule
  let moduleStarted
  const entered = new Promise((resolve) => { moduleStarted = resolve })
  const release = new Promise((resolve) => { allowModule = resolve })
  const fixture = await startServer(async (_req, res) => {
    moduleStarted()
    await release
    res.writeHead(200, { 'content-type': 'text/javascript' })
      .end("document.getElementById('root').innerHTML='<main role=\"main\">Usable Bar setup screen</main>'")
  })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH })
  try {
    const context = await browser.newContext()
    await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort())
    const page = await context.newPage()
    const pageErrors = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await page.goto(fixture.url, { waitUntil: 'commit' })
    await page.getByRole('heading', { name: 'Starting the application…' }).waitFor()
    await entered
    assert.match(await page.locator('#startup-message').textContent(), /without an internet connection/)
    assert.equal(await page.getByRole('button', { name: 'Try again' }).isVisible(), false)
    allowModule()
    await page.getByRole('main').getByText('Usable Bar setup screen').waitFor()
    assert.deepEqual(pageErrors, [])
  } finally {
    allowModule?.()
    await browser.close()
    await new Promise((resolve) => fixture.server.close(resolve))
  }
})

test('a failed renderer module exposes an actionable local retry instead of a blank screen', { timeout: 120000 }, async () => {
  const fixture = await startServer(async (_req, res) => { res.writeHead(500).end('module unavailable') })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH })
  try {
    const page = await browser.newPage()
    await page.addInitScript(() => {
      const original = window.setTimeout.bind(window)
      window.setTimeout = (fn, ms, ...args) => {
        if (ms === 45000) { window.__startupWatchdog = fn;return 0 }
        return original(fn, ms, ...args)
      }
    })
    await page.goto(fixture.url, { waitUntil: 'commit' })
    await page.getByRole('heading', { name: 'Starting the application…' }).waitFor()
    await page.getByText('The application screen could not be loaded. Your saved records are unchanged. Try again.').waitFor({ timeout: 10000 })
    await page.evaluate(() => window.__startupWatchdog())
    await page.getByText('The application screen could not be loaded. Your saved records are unchanged. Try again.').waitFor()
    const retry = page.getByRole('button', { name: 'Try again' })
    assert.equal(await retry.isVisible(), true)
    const [reloaded] = await Promise.all([
      page.waitForResponse(response => response.url() === `${fixture.url}/` && response.request().isNavigationRequest(), { timeout: 10000 }),
      retry.click({ noWaitAfter: true })
    ])
    assert.equal(reloaded.status(), 200)
    assert.ok(fixture.pageLoads() >= 2, 'retry reloads the same local application page')
  } finally {
    await browser.close()
    await new Promise((resolve) => fixture.server.close(resolve))
  }
})

test('stalled module offers recovery before React without naming another product', { timeout: 120000 }, async () => {
  let release
  const wait = new Promise((resolve) => { release = resolve })
  const fixture = await startServer(async (_req, res) => { await wait;res.writeHead(500).end() })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH })
  try {
    const page = await browser.newPage()
    await page.addInitScript(() => {
      const original = window.setTimeout.bind(window)
      window.setTimeout = (fn, ms, ...args) => {
        if (ms === 45000) { window.__startupWatchdog = fn;return 0 }
        return original(fn, ms, ...args)
      }
    })
    await page.goto(fixture.url, { waitUntil: 'commit' })
    await page.locator('#startup-message').waitFor()
    await page.evaluate(() => window.__startupWatchdog())
    await page.getByText('The screen is taking longer than expected. Your saved records are unchanged. Try again.').waitFor()
    assert.equal(await page.getByRole('button', { name: 'Try again' }).isVisible(), true)
    assert.doesNotMatch(await page.locator('#root').textContent(), /LodgingOS|Restaurant/i)
  } finally {
    release()
    await browser.close()
    await new Promise((resolve) => fixture.server.close(resolve))
  }
})
