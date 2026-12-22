import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { chromium } from 'playwright'
import esbuild from 'esbuild'

// NEXT-12 (A): mounted HposMySales behavioural retest.
// - A delayed operator-A response must never overwrite operator B's view.
// - Reprint and compensating-correction entry points exist in the local
//   Bar and are permission-gated (pos.view/pos.manage to reprint,
//   pos.manage to request a correction); a denied operator gets neither.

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
import { AuthContext, SettingsContext, AccessContext, FeaturesContext } from './src/renderer/src/app-context.jsx'
import HposMySales from './src/renderer/src/components/hospitality-pos/HposMySales.jsx'

const BUS = '11111111-1111-4111-8111-111111111111'
const OUT = '22222222-2222-4222-8222-222222222222'
const DEV = '44444444-4444-4444-8444-444444444444'
const ACTOR_A = '55555555-5555-4555-8555-555555555555'
const ACTOR_B = '66666666-6666-4666-8666-666666666666'
const SALE_A = '77777777-7777-4777-8777-777777777777'
const SALE_B = '88888888-8888-4888-8888-888888888888'
const LINE_A = '99999999-9999-4999-8999-999999999999'
const LINE_B = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const todayParts = new Intl.DateTimeFormat('en', { timeZone: 'Africa/Gaborone', year: 'numeric', month: '2-digit', day: '2-digit' })
  .formatToParts(new Date()).reduce((acc, part) => ({ ...acc, [part.type]: part.value }), {})
const TODAY = todayParts.year + '-' + todayParts.month + '-' + todayParts.day

function saleRow(actor, saleId, receipt, itemName, lineId) {
  return {
    id: saleId, actor_staff_id: actor, receipt_number: receipt, receipt_series: 'A',
    business_date: TODAY, status: 'completed', total: 42, tip_total: 0,
    created_at: new Date().toISOString(), table_name: 'Counter', service_mode: 'Counter',
    original_sale_id: null,
    payment_breakdown: [{ method: 'cash', amount: 42 }],
    pos_order_items: [{ id: lineId, item_name: itemName, quantity: 1, net_subtotal: 42 }],
  }
}
const ROW_A = saleRow(ACTOR_A, SALE_A, '100', 'Alpha Ale', LINE_A)
const ROW_B = saleRow(ACTOR_B, SALE_B, '200', 'Bravo Bitter', LINE_B)

function envelope(actor, data) {
  return {
    complete: true, unavailable: [], pagination: { has_more: false, next_cursor: null },
    scope: { business_id: BUS, outlet_id: OUT, device_id: DEV, actor_staff_id: actor, role: 'cashier' },
    snapshot_watermark: 3, data,
  }
}

window.__commands = []
window.__currentActor = ACTOR_A
window.__holdA = true
const bridge = {
  async query(name, filters) {
    if (name === 'sales.mine') {
      const actor = window.__currentActor
      if (actor === ACTOR_A && window.__holdA) {
        return new Promise((resolve) => { window.__releaseA = () => resolve(envelope(ACTOR_A, [ROW_A])) })
      }
      return envelope(actor, actor === ACTOR_A ? [ROW_A] : [ROW_B])
    }
    if (name === 'sale.get') {
      const actor = filters.sale_id === SALE_B ? ACTOR_B : ACTOR_A
      const lineId = filters.sale_id === SALE_B ? LINE_B : LINE_A
      return {
        ...envelope(actor, {}),
        data: {
          sale_id: filters.sale_id, original_sale_id: null, status: 'completed',
          lines: [{ sale_line_id: lineId, name: actor === ACTOR_B ? 'Bravo Bitter' : 'Alpha Ale', sku: null, quantity: '1', returned_quantity: '0', post_close_corrected_quantity: '0', remaining_quantity: '1' }],
        },
      }
    }
    throw new Error('Unexpected local query ' + name)
  },
  async command(request) { window.__commands.push(request); throw new Error('No mutations expected in this probe') },
  async getControlRecovery() { return null },
  async setControlRecovery() {},
  async clearControlRecovery() {},
  async getOpenIntents() { return [] },
  async retryOperation() { throw new Error('No retry expected') },
  async getOperation() { return null },
  async requestApprovalForCommand() { return { approval_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' } },
}
window.api = { barLocal: bridge, pos: {} }

const rootEl = createRoot(document.getElementById('root'))
window.__render = (actorId, capabilities) => {
  window.__currentActor = actorId
  rootEl.render(
    <AuthContext.Provider value={{ user: { id: actorId, lodge_id: BUS, name: 'Operator', role: 'cashier', localAuthority: true } }}>
      <SettingsContext.Provider value={{ settings: { authority_mode: 'bar_local', lodge_id: BUS, outlet_id: OUT, device_id: DEV, currency: 'BWP', timezone: 'Africa/Gaborone' } }}>
        <AccessContext.Provider value={{ capabilities, role: 'cashier' }}>
          <FeaturesContext.Provider value={{}}>
            <HposMySales />
          </FeaturesContext.Provider>
        </AccessContext.Provider>
      </SettingsContext.Provider>
    </AuthContext.Provider>,
  )
}
`

const FULL = { 'pos.view': true, 'pos.manage': true }

test('delayed operator-A My Sales response never overwrites operator B; reprint/correction are permission-gated', { timeout: 90000, skip: !browserExecutable && 'No installed Chromium found; this rendered test never downloads a browser.' }, async (t) => {
  const bundle = await esbuild.build({
    stdin: { contents: entry, resolveDir: root, loader: 'jsx' }, bundle: true, write: false,
    platform: 'browser', format: 'iife', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
    loader: { '.png': 'dataurl', '.svg': 'dataurl', '.css': 'empty' },
  })
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><div id="root"></div><script>' + bundle.outputFiles.find((f) => !f.path.endsWith('.css')).text + '</script>'))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)) })
  await page.goto('http://127.0.0.1:' + server.address().port + '/')

  const ACTOR_A = '55555555-5555-4555-8555-555555555555'
  const ACTOR_B = '66666666-6666-4666-8666-666666666666'

  // Operator A signs in; their read is held open (delayed response).
  await page.evaluate(([a, caps]) => window.__render(a, caps), [ACTOR_A, FULL])
  await page.waitForTimeout(400)

  // Operator B takes over on the same mounted screen; B's read completes.
  await page.evaluate(([b, caps]) => window.__render(b, caps), [ACTOR_B, FULL])
  await page.getByRole('button', { name: 'Open receipt A-200' }).waitFor()
  await page.getByText('Bravo Bitter', { exact: false }).waitFor().catch(() => {})

  // A's delayed response finally lands: B's view must be untouched.
  await page.evaluate(() => window.__releaseA && window.__releaseA())
  await page.waitForTimeout(700)
  assert.equal(await page.getByRole('button', { name: 'Open receipt A-200' }).count(), 1, 'operator B receipt A-200 must survive the delayed A response')
  assert.equal(await page.getByRole('button', { name: 'Open receipt A-100' }).count(), 0, 'operator A receipt A-100 must never appear in operator B view')

  // Allowed operator: reprint entry points exist (row + detail) and the
  // compensating local correction form is available for a verified sale.
  assert.equal(await page.getByRole('button', { name: 'Print receipt A-200', exact: true }).count(), 1, 'row reprint entry point must exist for a permitted operator')
  await page.getByRole('button', { name: 'Open receipt A-200' }).click()
  await page.getByText('Correct this local sale').waitFor()
  assert.equal(await page.getByRole('button', { name: 'Print receipt', exact: true }).count(), 1, 'detail reprint entry point must exist for a permitted operator')
  assert.equal(await page.getByRole('button', { name: 'Approve local correction' }).count(), 1, 'correction entry point must exist for a pos.manage operator')
  assert.deepEqual(await page.evaluate(() => window.__commands), [], 'opening a receipt must dispatch no correction command')

  // Denied operator (no pos.view / pos.manage): list still shows only B's
  // own receipt, but neither reprint nor correction entry points exist.
  await page.evaluate((b) => window.__render(b, {}), ACTOR_B)
  await page.waitForTimeout(400)
  assert.equal(await page.getByRole('button', { name: 'Print receipt A-200', exact: true }).count(), 0, 'denied operator must get no row reprint entry point')
  assert.equal(await page.getByRole('button', { name: 'Print receipt', exact: true }).count(), 0, 'denied operator must get no detail reprint entry point')
  assert.equal(await page.getByRole('button', { name: 'Approve local correction' }).count(), 0, 'denied operator must get no correction entry point')
  await page.getByText('cannot request a correction').waitFor()
  assert.deepEqual(await page.evaluate(() => window.__commands), [], 'denied operator must dispatch nothing')
  assert.deepEqual(errors, [])
})
