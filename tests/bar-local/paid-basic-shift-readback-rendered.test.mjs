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
import React from 'react'
import { createRoot } from 'react-dom/client'
import { AccessContext, AuthContext, SettingsContext } from './src/renderer/src/app-context.jsx'
import HposMyShift from './src/renderer/src/components/hospitality-pos/HposMyShift.jsx'
const f = window.fixture = {
  business: '11111111-1111-4111-8111-111111111111', outlet: '22222222-2222-4222-8222-222222222222',
  actor: '33333333-3333-4333-8333-333333333333', device: '44444444-4444-4444-8444-444444444444',
  shiftId: '66666666-6666-4666-8666-666666666666', shift: null, attendance: null, recovery: {}, calls: []
}
const scope = { business_id: f.business, outlet_id: f.outlet, actor_staff_id: f.actor, device_id: f.device, role: 'cashier' }
const bridge = {
  async getServingPrincipal() {
    return { kind: 'base', staff_id: f.actor, business_id: f.business, outlet_id: f.outlet, generation: 0 }
  },
  async query(name, filters) {
    f.calls.push(['query', name, filters])
    if (name === 'workforce.attendance.self' && Object.keys(filters || {}).length === 0) {
      return { complete: true, unavailable: [], pagination: { has_more: false }, scope, snapshot_watermark: 1,
        data: f.attendance ? [f.attendance] : [] }
    }
    if (name !== 'cashup.mine' || filters?.outlet_id !== f.outlet) throw Error('Unexpected Basic query: ' + name)
    return { complete: true, unavailable: [], pagination: { has_more: false, next_cursor: null }, scope,
      snapshot_watermark: 1, data: { shift: f.shift, submission: null } }
  },
  async command(request) {
    f.calls.push(['command', request])
    if (request.command === 'workforce.attendance.self.clock.in') {
      f.attendance = { attendance_id: '77777777-7777-4777-8777-777777777777', staff_id: f.actor,
        display_name: 'Cashier', status: 'open', clocked_in_at: '2026-12-22T10:00:00Z' }
      return { ok: true, outcome: 'committed_local', result: f.attendance }
    }
    if (request.command !== 'shift.open') throw Error('Unexpected Basic command: ' + request.command)
    f.shift = { id: f.shiftId, staff_id: f.actor, status: 'open', version: 1,
      opening_float: request.payload.opening_float, opened_at: '2026-12-22T10:00:00Z' }
    return { ok: true, outcome: 'committed_local', result: { shift_id: f.shiftId } }
  },
  async getOpenIntents() { return [] },
  async retryOperation() { throw Error('Unexpected retry') },
  async requestApprovalForCommand(request) {
    if (request.approver_staff_id !== f.actor) throw Error('Unexpected approver')
    return { approval_id: '88888888-8888-4888-8888-888888888888' }
  },
  async getControlRecovery(key) { return f.recovery[key] || null },
  async setControlRecovery({ key, record }) { f.recovery[key] = structuredClone(record) },
  async clearControlRecovery({ key }) { delete f.recovery[key] }
}
const deny = new Proxy({}, { get(_, name) { throw Error('Cloud call: ' + String(name)) } })
window.api = { barLocal: bridge, pos: deny, outlets: deny }
const access = { capabilities: { 'pos.view': true, 'pos.manage': true }, entitlement: {
  product_id: 'hospitality-pos', commercial_package_key: 'bar_pos', enterprise_addons: [], owned_addons: [], status: 'licensed', local_entitlement_status: 'verified' } }
const settings = { authority_mode: 'bar_local', hospitality_mode: 'bar_only', lodge_id: f.business,
  outlet_id: f.outlet, outlet_name: 'Main', device_id: f.device, cash_model: 'personal_bank', currency: 'BWP' }
createRoot(document.getElementById('root')).render(
  <AuthContext.Provider value={{ user: { id: f.actor, name: 'Cashier', role: 'cashier', localAuthority: true } }}>
    <SettingsContext.Provider value={{ settings }}><AccessContext.Provider value={access}>
      <HposMyShift localAuthority />
    </AccessContext.Provider></SettingsContext.Provider>
  </AuthContext.Provider>)
`

test('paid Basic cashier starts and reads back their own Till shift without workforce access', {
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
  await page.getByRole('button', { name: 'Start selling' }).waitFor()
  await page.getByRole('spinbutton', { name: 'Opening cash float' }).fill('25.50')
  await page.getByRole('button', { name: 'Start selling' }).click()
  await page.getByText('Till shift started. You can now take payments.', { exact: false }).waitFor()
  await page.getByRole('button', { name: 'Refresh' }).click()
  await page.getByRole('button', { name: 'Go to Till' }).waitFor()
  const fixture = await page.evaluate(() => ({ calls: window.fixture.calls, shift: window.fixture.shift,
    actor: window.fixture.actor, outlet: window.fixture.outlet }))
  const commands = fixture.calls.filter(([kind]) => kind === 'command').map(([, request]) => request)
  assert.deepEqual(commands.map(command => command.command), ['shift.open'])
  assert.equal(commands[0].payload.opening_float, '25.50')
  assert.equal(fixture.shift.staff_id, fixture.actor)
  assert.equal(fixture.shift.status, 'open')
  const queries = fixture.calls.filter(([kind]) => kind === 'query')
  assert.ok(queries.length >= 3, 'initial read, commit confirmation and refresh must read the shift')
  assert.ok(queries.every(([, name, filters]) => name === 'cashup.mine' && filters.outlet_id === fixture.outlet))
  assert.deepEqual(errors, [])
  await page.close()
})
