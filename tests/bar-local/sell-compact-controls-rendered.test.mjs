import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { captureSyntheticReview } from './fixtures/capture-synthetic-review.mjs'

test('local Sell keeps secondary controls compact and price check inside its card', { timeout: 90000 }, async (t) => {
  const bundle = await build({ entryPoints: ['tests/fixtures/bar-next38-terminal-paths.jsx'], bundle: true,
    write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
    loader: { '.png': 'dataurl', '.svg': 'dataurl' }, plugins: [{ name: 'synthetic-till-only', setup(b) {
      b.onResolve({ filter: /\.\/bar-local\/nativeTillApi\.js$/ }, () => ({ path: 'till', namespace: 'synthetic' }))
      b.onLoad({ filter: /.*/, namespace: 'synthetic' }, () => ({ contents: 'export const createLocalHposTillApi=()=>window.__tillApi', loader: 'js' }))
    } }] })
  const css = readFileSync('src/renderer/src/styles/hospitality-pos.css')
  const server = createServer((req, res) => {
    if (req.url === '/fixture.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle.outputFiles[0].contents)
    if (req.url === '/fixture.css') return res.writeHead(200, { 'content-type': 'text/css' }).end(css)
    return res.writeHead(200, { 'content-type': 'text/html' }).end('<html data-product="hospitality-pos"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script src="/fixture.js"></script></html>')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, hasTouch: true })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  for (const width of [1366, 900, 768]) for (const zoom of [1, 1.25]) {
  await page.setViewportSize({ width, height: 768 })
  await page.goto(`http://127.0.0.1:${server.address().port}/?mode=payment`)
  await page.evaluate(zoom => { document.documentElement.style.zoom = String(zoom) }, zoom)
  await page.getByRole('button', { name: 'Add Fixture Lemonade to order' }).waitFor()
  if (width === 1366 && zoom === 1) await captureSyntheticReview(page, 'sell-1366')
  const more = page.locator('details.hpos-sell-more')
  await more.locator('summary').focus()
  await page.keyboard.press('Enter')
  await more.getByRole('button', { name: 'Scan quantity' }).click()
  await more.getByLabel('Quantity for next scan').fill('3')
  await more.getByRole('button', { name: 'Arm next scan' }).click()
  await more.getByRole('button', { name: /3 × next scan/ }).waitFor()
  await more.locator('summary').click()
  assert.equal(await more.evaluate(el => el.open), false)
  const price = page.getByRole('button', { name: 'Price check for Fixture Lemonade' })
  await price.waitFor()
  const insideCard = await price.evaluate(el => {
    const button = el.getBoundingClientRect(), card = el.closest('.hpos-product-card').getBoundingClientRect()
    return button.width > 0 && button.height > 0 && button.left >= card.left && button.right <= card.right
      && button.top >= card.top && button.bottom <= card.bottom
  })
  assert.equal(insideCard, true)
  if (width === 768 && zoom === 1.25) await price.tap()
  else { await price.focus(); await page.keyboard.press('Enter') }
  await page.getByRole('dialog', { name: 'Price check for Fixture Lemonade' }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog', { name: 'Price check for Fixture Lemonade' }).waitFor({ state: 'hidden' })
  }
  assert.deepEqual(errors, [])
})
