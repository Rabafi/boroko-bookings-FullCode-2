import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { resolve, extname } from 'node:path'
import { chromium } from 'playwright'

let server, origin, browser
const root = process.cwd()
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.webp': 'image/webp', '.avif': 'image/avif', '.svg': 'image/svg+xml' }
before(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const path = resolve(root, '.' + url.pathname)
    if (!path.startsWith(root)) return res.writeHead(403).end()
    try { const data = await readFile(path); res.writeHead(200, { 'content-type': types[extname(path)] || 'application/octet-stream' }); res.end(data) } catch { res.writeHead(404).end() }
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  origin = `http://127.0.0.1:${server.address().port}`
  const paths = [process.env.MARKETING_CHROMIUM_EXECUTABLE, chromium.executablePath(), process.env['ProgramFiles(x86)'] && resolve(process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'), process.env.ProgramFiles && resolve(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'), '/usr/bin/chromium'].filter(Boolean)
  const executablePath = paths.find(existsSync)
  if (!executablePath) throw Error('No Chromium executable found')
  browser = await chromium.launch({ headless: true, executablePath })
  await mkdir(resolve(root, '.tmp/marketing-review'), { recursive: true })
})
after(async () => {
  const closed = new Promise((done) => server?.close(done))
  server?.closeAllConnections()
  await browser?.close()
  await closed
})

test('source and generated product pages and pricing render at desktop and mobile widths', async () => {
  const routes = [
    ['home', 'marketing-site/index.html', 'output/marketing/hub/index.html'],
    ['lodge', 'marketing-site/lodge-app.html', 'output/marketing/lodge/index.html'],
    ['restaurant', 'marketing-site/restaurant-pos.html', 'output/marketing/restaurant/index.html'],
    ['bar', 'marketing-site/bar-pos.html', 'output/marketing/bar/index.html'],
    ['pricing', 'marketing-site/packages.html', 'output/marketing/lodge/packages.html']
  ]
  for (const [name, source, generated] of routes) for (const [kind, route] of [['source',source],['generated',generated]]) for (const [size,width,height] of [['desktop',1366,768],['mobile',390,844],['narrow',320,700]]) {
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' })
    await context.route('**/*', r => r.request().url().startsWith(origin) ? r.continue() : r.abort())
    try {
      const page = await context.newPage()
      assert.equal((await page.goto(`${origin}/${route}`, { waitUntil: 'domcontentloaded' })).status(), 200)
      await page.evaluate(() => document.fonts.ready)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${name} ${kind} ${size} overflow`)
      if (name === 'home') {
        await page.locator('#product-apps').scrollIntoViewIfNeeded()
        const clipped = await page.locator('.simple-product-card').evaluateAll(cards => cards.some(card => {
          const box=card.getBoundingClientRect(), action=card.querySelector('a').getBoundingClientRect(), badge=card.querySelector('.product-status').getBoundingClientRect()
          return action.bottom > box.bottom + 1 || badge.right > box.right + 1 || badge.top < box.top - 1
        }))
        assert.equal(clipped, false, `${kind} ${size} product card clipping`)
      }
      if (name === 'pricing') {
        await page.locator('.comparison-card').scrollIntoViewIfNeeded()
        const color = await page.locator('.comparison-row:not(.comparison-head) span').first().evaluate(el => getComputedStyle(el).color)
        assert.equal(color, 'rgb(36, 43, 38)', `${kind} ${size} comparison text`)
        const bg = await page.locator('.comparison-row:not(.comparison-head)').first().evaluate(el => getComputedStyle(el).backgroundColor)
        assert.equal(bg, 'rgb(255, 250, 244)', `${kind} ${size} comparison background`)
      }
      if (name === 'restaurant') {
        await page.evaluate(() => document.querySelectorAll('details').forEach(el => { el.open = true }))
        const card = page.locator('.feature-card').filter({ has: page.locator('h3').filter({ hasText: 'What you get' }) }).first()
        await card.scrollIntoViewIfNeeded()
        if (width <= 700) assert.ok((await card.boundingBox()).width >= width * .75, `${kind} ${size} restaurant card should use one column`)
        const contrast = await card.locator('li').first().evaluate(el => {
          const parse = value => value.match(/[\d.]+/g).slice(0,3).map(Number)
          const luminance = rgb => rgb.map(c => { c /= 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4 }).reduce((sum,c,i) => sum + c * [.2126,.7152,.0722][i], 0)
          const foreground = luminance(parse(getComputedStyle(el).color))
          const background = luminance(parse(getComputedStyle(el.closest('.feature-card')).backgroundColor))
          return (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05)
        })
        assert.ok(contrast >= 4.5, `${kind} ${size} restaurant card contrast ${contrast}`)
        await page.screenshot({ path: resolve(root, `.tmp/marketing-review/${kind}-restaurant-card-${size}.png`), animations: 'disabled' })
      }
      if (name === 'bar' || name === 'lodge') {
        const id = name === 'bar' ? '#bar-shift' : '#lodge-owner'
        await page.locator(`a[href="${id}"]`).first().click()
        const top = await page.locator(id).evaluate(el => el.getBoundingClientRect().top)
        assert.ok(top >= 75, `${kind} ${size} anchor hidden under header: ${top}`)
        if (name === 'lodge') {
          const color = await page.locator('#lodge-owner .story-cards p').first().evaluate(el => getComputedStyle(el).color)
          assert.equal(color, 'rgb(32, 58, 41)', `${kind} ${size} owner card text`)
        }
      }
      await page.screenshot({ path: resolve(root, `.tmp/marketing-review/${kind}-${name}-${size}.png`), animations: 'disabled' })
    } finally { await context.close() }
  }
})
