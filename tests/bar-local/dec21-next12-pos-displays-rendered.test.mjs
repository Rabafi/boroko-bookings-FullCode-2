import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { chromium } from 'playwright'
import esbuild from 'esbuild'

// NEXT-12 (C): mounted CustomerDisplay / PrepDisplay behavioural retest.
// - Idle, live-preview and committed states are distinct; a preview never
//   presents its estimated total as a confirmed "Total Due".
// - A delayed earlier read must never overwrite a newer customer/station
//   view (sequence guard), and on scope change the previous customer's
//   totals are cleared even when the new scope read is denied/unverified.
// - Prep board load failures surface as boardError (role=alert).

const root = process.cwd()
const cache = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ms-playwright') : ''
const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const browserExecutable = process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH
  || process.env.LUNA_CHROMIUM_EXECUTABLE_PATH
  || (existsSync(chromium.executablePath()) ? chromium.executablePath() : '')
  || (existsSync(chromePath) ? chromePath : '')
  || (() => {
    if (!cache || !existsSync(cache)) return ''
    for (const name of readdirSync(cache).filter((entry) => /^chromium_headless_shell-\d+$/.test(entry)).sort((a, b) => Number(b.split('-').at(-1)) - Number(a.split('-').at(-1)))) {
      const candidate = join(cache, name, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe')
      if (existsSync(candidate)) return candidate
    }
    return ''
  })()

const entry = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { AuthContext, SettingsContext } from './src/renderer/src/app-context.jsx'
import { CustomerDisplay, PrepDisplay } from './src/renderer/src/components/POSDisplays.jsx'

const BUS = '11111111-1111-4111-8111-111111111111'
const OUT1 = '22222222-2222-4222-8222-222222222222'
const OUT2 = '33333333-3333-4333-8333-333333333333'
const DEV = '44444444-4444-4444-8444-444444444444'
const ACTOR = '55555555-5555-4555-8555-555555555555'
const SALE_OLD = '66666666-6666-4666-8666-666666666666'
const TICKET_K = '77777777-7777-4777-8777-777777777777'
const TICKET_B = '88888888-8888-4888-8888-888888888888'
const params = new URLSearchParams(window.location.search)
const VIEW = params.get('view') || 'customer'
const SCENE = params.get('scene') || 'idle'

function displayEnvelope(outletId, data) {
  return {
    complete: true, data, unavailable: [],
    scope: { business_id: BUS, outlet_id: outletId, device_id: DEV, actor_staff_id: ACTOR, role: 'cashier' },
    snapshot_watermark: 5, pagination: { has_more: false, next_cursor: null },
  }
}
function listEnvelope(outletId, data) {
  return {
    complete: true, data, unavailable: [],
    scope: { business_id: BUS, outlet_id: outletId, device_id: DEV, actor_staff_id: ACTOR, role: 'cashier' },
    snapshot_watermark: 5, pagination: { has_more: false, next_cursor: null },
  }
}
const nowIso = () => new Date().toISOString()
const previewRow = (itemName, price) => ({
  source: 'live_basket', estimated: true, sale_id: null, table_name: 'T9', staff_name: 'Naledi',
  items: [{ item_name: itemName, quantity: 2, unit_price: price }],
  subtotal: 2 * price, discount_total: 0, tax_total: 0, tip_total: 0, total: 2 * price,
  cash_received: null, change_due: null, message: null, created_at: nowIso(),
})
const committedRow = (itemName) => ({
  source: 'committed_sale', estimated: false, sale_id: SALE_OLD, table_name: 'T3', staff_name: 'Naledi',
  items: [{ item_name: itemName, quantity: 1, unit_price: 99 }],
  subtotal: 99, discount_total: 0, tax_total: 0, tip_total: 0, total: 99,
  cash_received: 100, change_due: 1, message: 'Paid', created_at: nowIso(),
})
const ticketRow = (id, table, item) => ({
  id, order_number: 7, table_name: table, service_mode: 'counter', station: 'kitchen',
  status: 'new', version: 1, items: [{ item_name: item, quantity: 1 }],
  notes: null, waiter_name: 'Naledi', created_at: nowIso(),
})

window.__customerCalls = 0
window.__ticketCalls = 0
const bridge = {
  async query(name, filters) {
    if (name === 'device.till_profile') {
      return { complete: true, data: { preferences: {} }, scope: { business_id: BUS, outlet_id: OUT1, device_id: DEV, actor_staff_id: ACTOR }, snapshot_watermark: 1, pagination: { has_more: false, next_cursor: null }, unavailable: [] }
    }
    if (name === 'pos.customer_display') {
      window.__customerCalls += 1
      const outletId = filters.outlet_id || OUT1
      if (SCENE === 'switch' && outletId === OUT2) {
        return { ...displayEnvelope(outletId, null), complete: false }
      }
      if (SCENE === 'delayed' && window.__customerCalls === 1) {
        return new Promise((resolve) => { window.__releaseFirst = () => resolve(displayEnvelope(outletId, committedRow('Stale Stew'))) })
      }
      if (SCENE === 'delayed') return displayEnvelope(outletId, previewRow('Fresh Fries', 10))
      if (SCENE === 'preview') return displayEnvelope(outletId, previewRow('Preview Pie', 15))
      if (SCENE === 'committed') return displayEnvelope(outletId, committedRow('Settled Soup'))
      if (SCENE === 'switch') return displayEnvelope(outletId, previewRow('Old Outlet Item', 12))
      return displayEnvelope(outletId, null)
    }
    if (name === 'pos.tickets') {
      window.__ticketCalls += 1
      const outletId = filters.outlet_id || OUT1
      if (SCENE === 'prep-denied') return { ...listEnvelope(outletId, []), complete: false }
      if (SCENE === 'prep-delayed' && window.__ticketCalls === 1) {
        return new Promise((resolve) => { window.__releaseTickets = () => resolve(listEnvelope(outletId, [ticketRow(TICKET_K, 'KitchenTable1', 'KitchenStew')])) })
      }
      if (SCENE === 'prep-delayed' && filters.station === 'bar') return listEnvelope(outletId, [ticketRow(TICKET_B, 'BarTable9', 'BarBitter')])
      if (SCENE === 'prep-delayed') return listEnvelope(outletId, [ticketRow(TICKET_K, 'KitchenTable1', 'KitchenStew')])
      return listEnvelope(outletId, [])
    }
    throw new Error('Unexpected local query ' + name)
  },
  async command() { throw new Error('No mutations expected in this probe') },
  async getOpenIntents() { return [] },
  async retryOperation() { throw new Error('No retry expected') },
  async toggleFullScreen() { return { success: true, fullScreen: false } },
}
window.api = { barLocal: bridge, pos: {} }

const rootEl = createRoot(document.getElementById('root'))
const user = { id: ACTOR, lodge_id: BUS, name: 'Operator', role: 'cashier', localAuthority: true }
function tree(outletId, station) {
  const settings = { authority_mode: 'bar_local', lodge_id: BUS, outlet_id: outletId, device_id: DEV, currency: 'BWP', timezone: 'Africa/Gaborone' }
  const page = VIEW === 'prep'
    ? <PrepDisplay station={station || 'kitchen'} />
    : <CustomerDisplay />
  return (
    <MemoryRouter>
      <AuthContext.Provider value={{ user }}>
        <SettingsContext.Provider value={{ settings }}>
          {page}
        </SettingsContext.Provider>
      </AuthContext.Provider>
    </MemoryRouter>
  )
}
window.__renderCustomer = (outletId) => rootEl.render(tree(outletId))
window.__renderPrep = (station) => rootEl.render(tree(OUT1, station))
if (VIEW === 'prep') window.__renderPrep('kitchen')
else window.__renderCustomer(new URLSearchParams(window.location.search).get('outlet') || OUT1)
`

async function openPage(browser, t, query) {
  const page = await browser.newPage()
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><div id="root"></div><script>' + bundleText + '</script>'))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)) })
  await page.goto('http://127.0.0.1:' + server.address().port + '/?' + query)
  return { page, errors }
}

let bundleText = ''

test('customer display states are distinct and a delayed earlier read never overwrites the newer customer', { timeout: 120000, skip: !browserExecutable && 'No installed Chromium found; this rendered test never downloads a browser.' }, async (t) => {
  const bundle = await esbuild.build({
    stdin: { contents: entry, resolveDir: root, loader: 'jsx' }, bundle: true, write: false,
    platform: 'browser', format: 'iife', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
    loader: { '.png': 'dataurl', '.svg': 'dataurl', '.css': 'empty' },
  })
  bundleText = bundle.outputFiles.find((f) => !f.path.endsWith('.css')).text
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable })
  t.after(() => browser.close())

  // Idle: verified-empty feed shows the welcome state, no totals at all.
  {
    const { page, errors } = await openPage(browser, t, 'view=customer&scene=idle')
    await page.getByRole('heading', { name: 'Welcome' }).waitFor()
    const text = await page.locator('body').innerText()
    assert.equal(text.includes('Total Due'), false, 'idle display must show no confirmed total')
    assert.equal(text.includes('Estimated total'), false, 'idle display must show no preview total')
    assert.deepEqual(errors, [])
    await page.close()
  }

  // Live preview: items shown, explicitly estimated, never "Total Due".
  {
    const { page, errors } = await openPage(browser, t, 'view=customer&scene=preview')
    await page.getByText('Your Order').waitFor()
    await page.getByText('Preview Pie').waitFor()
    const text = await page.locator('body').innerText()
    assert.equal(text.includes('Order preview'), true, 'preview must be labelled as a preview')
    assert.equal(text.includes('Estimated total'), true, 'preview total must be labelled estimated')
    assert.equal(text.includes('Total Due'), false, 'preview must never present a confirmed Total Due')
    assert.deepEqual(errors, [])
    await page.close()
  }

  // Committed sale: confirmed total due with the authoritative amount.
  {
    const { page, errors } = await openPage(browser, t, 'view=customer&scene=committed')
    await page.getByText('Settled Soup').waitFor()
    const text = await page.locator('body').innerText()
    assert.equal(text.includes('Total Due'), true, 'committed display must show Total Due')
    assert.equal(text.includes('99.00'), true, 'committed display must show the confirmed total')
    assert.equal(text.includes('Change due'), true, 'committed display must show change due')
    assert.deepEqual(errors, [])
    await page.close()
  }

  // Delayed earlier poll (previous customer's committed receipt) lands
  // after the newer customer's preview: the preview must survive.
  {
    const { page, errors } = await openPage(browser, t, 'view=customer&scene=delayed')
    await page.getByText('Fresh Fries').waitFor()
    await page.evaluate(() => window.__releaseFirst && window.__releaseFirst())
    await page.waitForTimeout(700)
    assert.equal(await page.getByText('Fresh Fries').count(), 1, 'newer customer preview must survive the delayed earlier read')
    assert.equal(await page.getByText('Stale Stew').count(), 0, 'previous customer items must never reappear from a delayed read')
    assert.deepEqual(errors, [])
    await page.close()
  }
})

test('customer display clears the previous outlet totals when the new scope read is denied', { timeout: 90000, skip: !browserExecutable && 'No installed Chromium found; this rendered test never downloads a browser.' }, async (t) => {
  if (!bundleText) {
    const bundle = await esbuild.build({
      stdin: { contents: entry, resolveDir: root, loader: 'jsx' }, bundle: true, write: false,
      platform: 'browser', format: 'iife', jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"development"' },
      loader: { '.png': 'dataurl', '.svg': 'dataurl', '.css': 'empty' },
    })
    bundleText = bundle.outputFiles.find((f) => !f.path.endsWith('.css')).text
  }
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable })
  t.after(() => browser.close())
  const { page, errors } = await openPage(browser, t, 'view=customer&scene=switch')
  await page.getByText('Old Outlet Item').waitFor()

  // Switch outlet/device scope; the new scope read is denied (incomplete).
  await page.evaluate(() => window.__renderCustomer('33333333-3333-4333-8333-333333333333'))
  await page.getByRole('heading', { name: 'Welcome' }).waitFor()
  assert.equal(await page.getByText('Old Outlet Item').count(), 0, 'previous outlet customer must be cleared on scope change, even when the new read fails')
  assert.deepEqual(errors, [])
})

test('prep board surfaces load failures and a delayed kitchen read never overwrites the bar board', { timeout: 90000, skip: !browserExecutable && 'No installed Chromium found; this rendered test never downloads a browser.' }, async (t) => {
  if (!bundleText) {
    const bundle = await esbuild.build({
      stdin: { contents: entry, resolveDir: root, loader: 'jsx' }, bundle: true, write: false,
      platform: 'browser', format: 'iife', jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"development"' },
      loader: { '.png': 'dataurl', '.svg': 'dataurl', '.css': 'empty' },
    })
    bundleText = bundle.outputFiles.find((f) => !f.path.endsWith('.css')).text
  }
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable })
  t.after(() => browser.close())
  const { page, errors } = await openPage(browser, t, 'view=prep&scene=prep-delayed')
  await page.waitForTimeout(400)

  // Operator opens the bar board while the kitchen read is still delayed.
  await page.evaluate(() => window.__renderPrep('bar'))
  await page.getByText('BarTable9').waitFor()
  await page.evaluate(() => window.__releaseTickets && window.__releaseTickets())
  await page.waitForTimeout(700)
  assert.equal(await page.getByText('BarTable9').count(), 1, 'bar board tickets must survive the delayed kitchen read')
  assert.equal(await page.getByText('KitchenTable1').count(), 0, 'kitchen tickets must never appear on the bar board from a delayed read')
  assert.deepEqual(errors, [])
  await page.close()

  // A denied/incomplete ticket load surfaces boardError, not a silent board.
  const denied = await openPage(browser, t, 'view=prep&scene=prep-denied')
  const alert = denied.page.getByRole('alert')
  await alert.waitFor()
  assert.match(await alert.innerText(), /incomplete|verified|refresh/i)
  assert.deepEqual(denied.errors, [])
})
