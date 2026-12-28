import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { chromium } from 'playwright'
import esbuild from 'esbuild'
import { renderedFixtureLifecycle } from './fixtures/rendered-fixture-lifecycle.mjs'

const cache = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ms-playwright') : ''
const executable = process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || (existsSync(chromium.executablePath())
  ? chromium.executablePath() : cache && existsSync(cache)
    ? readdirSync(cache).filter(name => /^chromium_headless_shell-\d+$/.test(name))
      .map(name => join(cache, name, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe')).find(existsSync) : '')

const entry = `
import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { AccessContext, AuthContext, SettingsContext } from './src/renderer/src/app-context.jsx'
import HposMyShift from './src/renderer/src/components/hospitality-pos/HposMyShift.jsx'
import HposSharedShiftClose from './src/renderer/src/components/hospitality-pos/HposSharedShiftClose.jsx'
const f = window.fixture = {
  business: '11111111-1111-4111-8111-111111111111', outlet: '22222222-2222-4222-8222-222222222222',
  actor: '33333333-3333-4333-8333-333333333333', device: '44444444-4444-4444-8444-444444444444',
  authority: '55555555-5555-4555-8555-555555555555', shift: null, period: null, calls: [], recovery: {}
}
const scope = { business_id: f.business, outlet_id: f.outlet, actor_staff_id: f.actor, device_id: f.device, role: 'cashier',
  authority_id: f.authority, authority_epoch: 1 }
const bridge = {
  async query(name, filters) {
    f.calls.push(['query', name, filters])
    if (!['cashup.mine', 'drawer.period', 'reports.sales', 'tabs.active'].includes(name)) throw Error('Unapproved Basic query: ' + name)
    return { complete: true, unavailable: [], pagination: { has_more: false, next_cursor: null }, scope, snapshot_watermark: 1,
      data: name === 'cashup.mine' ? { shift: f.shift, submission: null }
        : name === 'drawer.period' ? { period: f.period, movements: [], counts: [], expected: null } : [] }
  },
  async command(request) {
    f.calls.push(['command', request])
    if (request.command === 'shift.open') f.shift = { id: '66666666-6666-4666-8666-666666666666', staff_id: f.actor,
      status: 'open', version: 1, opening_float: request.payload.opening_float, opened_at: '2026-12-22T10:00:00Z' }
    else if (request.command === 'drawer.period.open') f.period = { id: '77777777-7777-4777-8777-777777777777',
      status: 'open', version: 1, opening_float: request.payload.opening_float }
    else throw Error('Unexpected mutation: ' + request.command)
    return { ok: true, outcome: 'committed_local', result: { shift_id: f.shift?.id, period_id: f.period?.id } }
  },
  async getStatus() { return { authority_mode: 'bar_local', adapter: { authority: { authority_mode: 'bar_local',
    business_id: f.business, active_outlet_id: f.outlet, authority_id: f.authority, authority_epoch: 1 } } } },
  async getCatalogueSnapshot() { return { complete: true, scope } },
  async getOpenIntents() { return [] }, async retryOperation() { throw Error('Unexpected retry') },
  async requestApprovalForCommand() { throw Error('Unexpected approval') },
  async getControlRecovery(key) { return f.recovery[key] || null },
  async setControlRecovery({ key, record }) { f.recovery[key] = structuredClone(record) },
  async clearControlRecovery({ key }) { delete f.recovery[key] }, async listDrawerRecovery() { return [] }
}
const deny = new Proxy({}, { get(_, name) { throw Error('Cloud call: ' + String(name)) } })
window.api = { barLocal: bridge, pos: deny, outlets: deny }
const access = { capabilities: { 'pos.view': true, 'pos.manage': true }, entitlement: {
  product_id: 'hospitality-pos', commercial_package_key: 'bar_pos', enterprise_addons: [], owned_addons: [], status: 'licensed', local_entitlement_status: 'verified' } }
function App() {
  const [model, setModel] = useState('personal_bank')
  const [route, setRoute] = useState(location.hash)
  useEffect(() => { const update = () => setRoute(location.hash); addEventListener('hashchange', update); return () => removeEventListener('hashchange', update) }, [])
  const settings = { authority_mode: 'bar_local', hospitality_mode: 'bar_only', lodge_id: f.business, outlet_id: f.outlet,
    outlet_name: 'Main', device_id: f.device, cash_model: model, currency: 'BWP' }
  return <AuthContext.Provider value={{ user: { id: f.actor, name: 'Cashier', role: 'cashier', localAuthority: true } }}>
    <SettingsContext.Provider value={{ settings }}><AccessContext.Provider value={access}>
      <button onClick={() => { f.shift = null; setModel('shared_drawer'); location.hash = '/hpos/my-shift' }}>Shared fixture</button>
      {route.includes('/shift-close') ? <HposSharedShiftClose /> : <HposMyShift key={model} localAuthority />}
    </AccessContext.Provider></SettingsContext.Provider>
  </AuthContext.Provider>
}
createRoot(document.getElementById('root')).render(<App />)
`

test('paid Basic cashier starts a personal shift and opens a shared drawer without workforce or delegated cash-up access', {
  timeout: 120000, skip: !executable && 'No installed Chromium found; this test never downloads a browser.'
}, async t => {
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' } })
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' })
    .end(`<!doctype html><div id="root"></div><script>${bundle.outputFiles[0].text}</script>`))
  const lifecycle = renderedFixtureLifecycle(t, server, { closeTimeoutMs: 15000 })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const browser = await chromium.launch({ headless: true, executablePath: executable })
  await lifecycle.setBrowser(browser)
  const page = await browser.newPage()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByRole('spinbutton', { name: 'Opening cash float' }).fill('25.50')
  await page.getByRole('button', { name: 'Start my shift' }).click()
  await page.getByText('Till shift started. You can now take payments.', { exact: false }).waitFor()
  await page.getByRole('button', { name: 'Shared fixture' }).click()
  await page.getByRole('button', { name: 'Go to Staff shift close' }).click()
  await page.getByRole('heading', { name: 'Drawer not opened' }).waitFor()
  await page.getByRole('spinbutton', { name: 'Starting change counted' }).fill('100.00')
  await page.getByRole('button', { name: 'Open drawer' }).click()
  await page.getByRole('heading', { name: 'Drawer · today' }).waitFor()
  const calls = await page.evaluate(() => window.fixture.calls)
  assert.deepEqual(calls.filter(([kind]) => kind === 'command').map(([, request]) => request.command),
    ['shift.open', 'drawer.period.open'])
  assert.equal(calls.some(([kind, name]) => kind === 'query' && (name.startsWith('workforce.') || name === 'cashup.delegated_candidates')), false)
  assert.equal(await page.getByTestId('shared-shift-close-error-anchor').count(), 0)
  assert.deepEqual(errors, [])
  await page.close()
})
