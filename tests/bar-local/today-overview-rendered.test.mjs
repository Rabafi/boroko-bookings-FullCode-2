import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { chromium } from 'playwright'
import esbuild from 'esbuild'
import { renderedFixtureLifecycle } from './fixtures/rendered-fixture-lifecycle.mjs'
import { captureSyntheticReview } from './fixtures/capture-synthetic-review.mjs'

const cache = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ms-playwright') : ''
const executable = process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || (existsSync(chromium.executablePath())
  ? chromium.executablePath() : cache && existsSync(cache)
    ? readdirSync(cache).filter(name => /^chromium_headless_shell-\d+$/.test(name))
      .map(name => join(cache, name, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe')).find(existsSync) : '')

const entry = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router'
import { AccessContext, AuthContext, SettingsContext } from './src/renderer/src/app-context.jsx'
import HposManageHub from './src/renderer/src/components/hospitality-pos/HposManageHub.jsx'
import './src/renderer/src/styles/hospitality-pos.css'
const mode = new URLSearchParams(location.search).get('mode') || 'manager'
const cashier = mode === 'cashier'
const f = window.fixture = { calls: [], mode, business: '11111111-1111-4111-8111-111111111111',
  outlet: '22222222-2222-4222-8222-222222222222', actor: '33333333-3333-4333-8333-333333333333',
  device: '44444444-4444-4444-8444-444444444444' }
const role = cashier ? 'cashier' : 'owner'
const scope = { business_id: f.business, outlet_id: f.outlet, actor_staff_id: f.actor, device_id: f.device, role }
let release
const gate = new Promise(resolve => { release = resolve })
window.releaseTodayFixture = () => release()
async function read(name, value) {
  f.calls.push(name)
  if (mode === 'loading') await gate
  if (mode === 'unavailable') throw Error('Local service unavailable')
  return value
}
const envelope = data => ({ complete: true, unavailable: [], pagination: { has_more: false, next_cursor: null },
  scope, snapshot_watermark: 1, as_of: '2026-12-26T10:00:00Z', data })
const bridge = {
  async query(name, filters = {}) {
    const day = '2026-12-26'
    if (name === 'bootstrap') return read(name, envelope({ business: { id: f.business, currency: 'BWP', timezone: 'Africa/Gaborone' },
      settings: { timezone: { value: 'Africa/Gaborone', version: 2 }, currency: { value: 'BWP', version: 2 } } }))
    if (name === 'reports.sales_controls') return read(name, envelope({ dataset_complete: true,
      from: filters.from || day, to: day, gross_sales: '125.00', returns: '5.00', net_recorded_sales: '120.00',
      tax: '10.00', tips: '2.00', completed_sale_count: 3 }))
    if (name === 'cashup.mine') return read(name, envelope({ shift: null, submission: null }))
    if (name === 'drawer.period') return read(name, envelope({ period: { status: 'open' }, movements: [], counts: [] }))
    if (['tabs.list', 'stock.list', 'cashup.pending', 'cashup.delegated_candidates', 'workforce.attendance.current'].includes(name)) {
      return read(name, envelope([]))
    }
    throw Error('Unexpected query ' + name)
  },
  async getOpenIntents() {
    return read('getOpenIntents', mode === 'manager' ? [
      { command: 'sale.commit', operation_id: 'synthetic-sale-1' },
      { command: 'tab.settle', operation_id: 'synthetic-tab-2' }
    ] : [])
  },
  async refreshReadiness() { return read('refreshReadiness', { ready: true, blockers: [], authority_epoch: 1,
    business_id: f.business, outlet_id: f.outlet, authority_id: '55555555-5555-4555-8555-555555555555',
    schema_version: '0297', commit_sequence: 1, cloud_export: 'integration_disabled' }) }
}
window.api = { barLocal: bridge, pos: new Proxy({}, { get(_, key) { throw Error('Cloud call ' + String(key)) } }) }
const access = { capabilities: cashier ? { 'pos.view': true, 'pos.manage': true, 'inventory.view': true } : {
  'pos.view': true, 'pos.manage': true, 'pos.reports': true, 'pos.cashup': true, 'staff.manage': true, 'inventory.view': true,
  'settings.manage': true }, entitlement: { product_id: 'hospitality-pos', commercial_package_key: 'bar_pos',
  status: 'trial', local_entitlement_status: 'verified', owned_addons: [],
  enterprise_addons: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'] } }
const settings = { authority_mode: 'bar_local', hospitality_mode: 'bar_only', lodge_id: f.business, outlet_id: f.outlet,
  device_id: f.device, outlet_name: 'Main', cash_model: 'shared_drawer', currency: 'BWP' }
function Destination() { const location = useLocation(); return <div data-testid="destination">{location.pathname}{location.search}</div> }
createRoot(document.getElementById('root')).render(<AuthContext.Provider value={{ user: { id: f.actor, name: 'Fixture operator', role, localAuthority: true } }}>
  <SettingsContext.Provider value={{ settings }}><AccessContext.Provider value={access}>
    <MemoryRouter initialEntries={['/hpos/manage']}><div className="hpos-app-shell" data-bar-only="true">
      <div className="hpos-workspace-body"><aside className="hpos-primary-rail" aria-hidden="true"></aside>
        <main className="hpos-app-main"><Routes><Route path="/hpos/manage" element={<HposManageHub />} />
          <Route path="*" element={<Destination />} /></Routes></main></div></div></MemoryRouter>
  </AccessContext.Provider></SettingsContext.Provider></AuthContext.Provider>)
`

test('Today overview renders scoped current-day evidence and safe actions across screen sizes', {
  timeout: 120000, skip: !executable && 'No installed Chromium found; this test never downloads a browser.'
}, async t => {
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, outfile: 'today-fixture.js', platform: 'browser', format: 'iife', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' } })
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js')).text
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css')).text
  const server = createServer((req, res) => {
    if (req.url === '/fixture.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(js)
    if (req.url === '/fixture.css') return res.writeHead(200, { 'content-type': 'text/css' }).end(css)
    return res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><html data-product="hospitality-pos"><head><link rel="stylesheet" href="/fixture.css"><style>*{box-sizing:border-box}body{margin:0;font-family:Arial,sans-serif}</style></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>`)
  })
  const lifecycle = renderedFixtureLifecycle(t, server, { closeTimeoutMs: 15000 })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const browser = await chromium.launch({ headless: true, executablePath: executable })
  await lifecycle.setBrowser(browser)
  const base = `http://127.0.0.1:${server.address().port}`
  for (const [width, height, zoom] of [[1366, 768, 100], [900, 600, 100], [768, 600, 125]]) {
    const context = await browser.newContext({ viewport: { width, height } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(base + '/?mode=manager')
    await page.evaluate(value => { document.documentElement.style.zoom = value + '%' }, zoom)
    const today = page.getByRole('region', { name: 'Today', exact: true })
    await today.getByRole('heading', { name: 'Today', exact: true }).waitFor()
    await today.getByText('BWP 120.00', { exact: true }).waitFor()
    if (width === 1366 && zoom === 100) await captureSyntheticReview(page, 'today-1366')
    await today.locator('[aria-label="Unresolved payments"]').waitFor()
    assert.equal(await today.getByRole('button', { name: /Unresolved payment — check previous result/ }).count(), 2)
    assert.match(await today.innerText(), /Business date · 2026-12-26 · Africa\/Gaborone/)
    assert.doesNotMatch(await today.innerText(), /practice|trial|request this add-on|calendar/i)
    assert.equal(await page.getByText('Request this add-on', { exact: true }).count(), 0)
    const dimensions = await page.evaluate(() => {
      const main = document.querySelector('.hpos-app-main')
      const overview = document.querySelector('.bar-today-overview')
      const rect = overview.getBoundingClientRect()
      return { doc: document.documentElement.scrollWidth, viewport: document.documentElement.clientWidth,
        main: main.scrollWidth, mainClient: main.clientWidth, left: rect.left, right: rect.right, inner: innerWidth }
    })
    assert.ok(dimensions.doc <= dimensions.viewport + 1, JSON.stringify({ width, zoom, ...dimensions }))
    assert.ok(dimensions.main <= dimensions.mainClient + 1, JSON.stringify({ width, zoom, ...dimensions }))
    assert.ok(dimensions.left >= -1 && dimensions.right <= dimensions.inner + 1, JSON.stringify({ width, zoom, ...dimensions }))
    const primary = today.locator('.bar-today-recommendation').getByRole('button', { name: 'Review' })
    await primary.focus()
    await page.keyboard.press('Enter')
    assert.equal(await page.getByTestId('destination').innerText(), '/hpos/pos')
    assert.deepEqual(errors, [])
    await context.close()
  }
  const touch = await browser.newContext({ viewport: { width: 900, height: 600 }, hasTouch: true })
  const touchPage = await touch.newPage()
  await touchPage.goto(base + '/?mode=manager')
  const touchReview = touchPage.locator('.bar-today-recommendation').getByRole('button', { name: 'Review' })
  await touchReview.waitFor()
  assert.ok((await touchReview.boundingBox()).height >= 40)
  await touchReview.tap()
  assert.equal(await touchPage.getByTestId('destination').innerText(), '/hpos/pos')
  await touch.close()

  const page = await browser.newPage()
  await page.goto(base + '/?mode=loading')
  const today = page.getByRole('region', { name: 'Today', exact: true })
  await today.getByText('Loading…', { exact: true }).first().waitFor()
  await page.evaluate(() => window.releaseTodayFixture())
  await today.getByText('BWP 120.00', { exact: true }).waitFor()
  await page.goto(base + '/?mode=unavailable')
  await today.getByText('Unavailable', { exact: true }).first().waitFor()
  await today.getByText('No verified action to recommend yet').waitFor()
  assert.equal(await today.getByRole('button', { name: 'Review sales' }).count(), 0)
  await page.goto(base + '/?mode=cashier')
  await today.getByText('Open your Till shift').waitFor()
  assert.ok(await today.getByText('Access required', { exact: true }).count() >= 1)
  const calls = await page.evaluate(() => window.fixture.calls)
  for (const name of ['bootstrap', 'reports.sales_controls', 'cashup.pending', 'cashup.delegated_candidates', 'workforce.attendance.current']) {
    assert.equal(calls.includes(name), false, 'Cashier must not request ' + name)
  }
  await page.close()
})
