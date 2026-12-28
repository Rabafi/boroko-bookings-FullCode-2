import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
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
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { AccessContext, AuthContext, SettingsContext } from './src/renderer/src/app-context.jsx'
import HposSystemHealth from './src/renderer/src/components/hospitality-pos/HposSystemHealth.jsx'
const params = new URLSearchParams(location.search)
const f = window.fixture = { calls: [], fail: params.has('fail'), hold: params.has('hold'), releases: [] }
const scope = { business_id: '11111111-1111-4111-8111-111111111111', outlet_id: '22222222-2222-4222-8222-222222222222',
  actor_staff_id: '33333333-3333-4333-8333-333333333333', device_id: '44444444-4444-4444-8444-444444444444', role: 'owner' }
const bridge = {
  async listPrinters() { return [{ name: 'Fixture Thermal Receipt' }, { name: 'Print to PDF' }] },
  async listDisplays() { return [{ id: 'screen-1', label: 'Fixture display', isPrimary: true }] },
  async query(name, filters) {
    f.calls.push(['query', name])
    if (name !== 'device.preferences' || f.fail) throw Error('Unavailable fixture read')
    const requestedOutlet = filters.outlet_id
    if (f.hold && requestedOutlet === scope.outlet_id) await new Promise(resolve => f.releases.push(resolve))
    const requestScope = { ...scope, outlet_id: requestedOutlet }
    return { complete: true, pagination: { has_more: false }, unavailable: [], snapshot_watermark: 1, scope: requestScope,
      data: { version: 0, preferences: { receipt_paper_width: '80mm', barcode_scanner_enabled: true } } }
  },
  async command(request) { f.calls.push(['command', request.command]); throw Error('Unexpected write') },
  async getOpenIntents() { return [] },
  async retryOperation() { throw Error('Unexpected retry') },
  async deviceTest(request) {
    f.calls.push(['deviceTest', request])
    if (request.kind === 'receipt-preview') return { success: true, kind: request.kind, paperWidth: request.paperWidth, lines: ['SYNTHETIC BAR', 'Receipt preview'] }
    return { success: true, kind: request.kind, displayId: request.displayId }
  }
}
const deny = new Proxy({ async listDisplays() { return [{ id: 'screen-1', label: 'Fixture display', isPrimary: true }] } },
  { get(target, key) { if (key in target) return target[key]; throw Error('Unexpected cloud access: ' + String(key)) } })
window.api = { barLocal: bridge, pos: deny }
const settings = { authority_mode: 'bar_local', hospitality_mode: 'bar_only', lodge_id: scope.business_id,
  outlet_id: scope.outlet_id, device_id: scope.device_id, cash_model: 'personal_bank' }
const access = { capabilities: { 'settings.manage': true, 'system.health': true, 'backup.manage': true },
  entitlement: { product_id: 'hospitality-pos', commercial_package_key: 'bar_pos', enterprise_addons: [], owned_addons: [], status: 'licensed' } }
if (f.hold) {
  localStorage.setItem('hpos:bar-local:device-preferences:' + scope.outlet_id + ':save:' + scope.business_id + ':' + scope.outlet_id + ':' + scope.device_id,
    JSON.stringify({ command: 'device.preferences.update', operation_id: '55555555-5555-4555-8555-555555555555',
      payload: { expected_version: 0, preferences: { receipt_paper_width: '58mm' } } }))
}
function Fixture() {
  const [outlet, setOutlet] = useState(scope.outlet_id)
  f.switchScope = () => setOutlet('66666666-6666-4666-8666-666666666666')
  f.release = () => { f.hold = false; f.releases.splice(0).forEach(resolve => resolve()) }
  return <MemoryRouter initialEntries={['/hpos/system-health?tab=devices']}>
  <AuthContext.Provider value={{ user: { id: scope.actor_staff_id, role: 'owner', localAuthority: true } }}>
    <SettingsContext.Provider value={{ settings: { ...settings, outlet_id: outlet } }}><AccessContext.Provider value={access}>
      <HposSystemHealth />
    </AccessContext.Provider></SettingsContext.Provider>
  </AuthContext.Provider>
</MemoryRouter>
}
createRoot(document.getElementById('root')).render(<Fixture />)
`

test('local Devices checks pending state and previews input without physical actions', {
  timeout: 120000, skip: !executable && 'No installed Chromium found; this test never downloads a browser.'
}, async t => {
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, outfile: 'fixture.js', platform: 'browser', format: 'iife', jsx: 'automatic',
    loader: { '.png': 'dataurl', '.svg': 'dataurl' }, define: { 'process.env.NODE_ENV': '"production"' } })
  const css = readFileSync('src/renderer/src/styles/hospitality-pos.css', 'utf8') + (bundle.outputFiles.find(file => file.path.endsWith('.css'))?.text || '')
  const script = bundle.outputFiles.find(file => file.path.endsWith('.js')).text
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' })
    .end('<!doctype html><html data-product="hospitality-pos"><style>' + css + '</style><div id="root"></div><script>' + script + '</script></html>'))
  const lifecycle = renderedFixtureLifecycle(t, server, { closeTimeoutMs: 15000 })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const browser = await chromium.launch({ headless: true, executablePath: executable })
  await lifecycle.setBrowser(browser)
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const url = 'http://127.0.0.1:' + server.address().port
  for (const viewport of [{ width: 1366, height: 768 }, { width: 900, height: 700 }]) {
    await page.setViewportSize(viewport)
    await page.goto(url)
    await page.evaluate(zoom => { document.documentElement.style.zoom = String(zoom) }, viewport.width === 900 ? 1.25 : 1)
    await page.getByRole('region', { name: 'Local device settings' }).waitFor()
    const save = page.getByRole('button', { name: 'Save device settings' })
    await save.waitFor()
    await assert.doesNotReject(() => save.click({ trial: true }))
    if (viewport.width === 1366) await captureSyntheticReview(page, 'devices-1366')
    assert.equal(await save.evaluate(element => {
      const rect = element.getBoundingClientRect()
      return rect.width > 0 && rect.left >= 0 && rect.right <= window.innerWidth
    }), true)
    assert.equal(await page.getByText('A saved device change needs recovery').count(), 0)
    await page.getByRole('button', { name: 'Find devices' }).click()
    await page.getByText('Device names refreshed. Physical operation still needs an on-site check.').waitFor()
    await page.getByRole('button', { name: 'Use Fixture Thermal Receipt' }).click()
    assert.equal(await page.getByLabel('Printer name').inputValue(), 'Fixture Thermal Receipt')
    assert.equal(await page.getByRole('button', { name: 'Use Print to PDF' }).count(), 0)
    await page.getByRole('button', { name: 'Preview receipt' }).click()
    await page.getByLabel('Receipt layout preview').getByText('SYNTHETIC BAR', { exact: false }).waitFor()
    await page.getByRole('button', { name: 'Identify' }).click()
    await page.getByText('Display identification requested on the selected screen.').waitFor()
    await page.getByRole('button', { name: 'Check scanner input' }).click()
    await page.keyboard.type('12345678', { delay: 8 })
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: 'Confirm input' }).click()
    await page.getByText('Keyboard input confirmed this session.').waitFor()
    const calls = await page.evaluate(() => window.fixture.calls)
    assert.ok(calls.some(([kind, request]) => kind === 'deviceTest' && request.kind === 'receipt-preview'))
    assert.ok(calls.some(([kind, request]) => kind === 'deviceTest' && request.kind === 'identify-display'))
    assert.ok(calls.every(([kind, request]) => kind === 'query' || (kind === 'deviceTest' && ['receipt-preview', 'identify-display'].includes(request.kind))))
  }
  await page.goto(url + '/?fail=1')
  await page.getByText('Device change status could not be verified.').waitFor()
  assert.equal(await page.getByRole('button', { name: 'Save device settings' }).isDisabled(), true)
  await page.getByRole('button', { name: 'Refresh status' }).click()
  await page.goto(url + '/?hold=1')
  await page.waitForFunction(() => window.fixture.releases.length > 0)
  await page.evaluate(() => window.fixture.switchScope())
  await page.getByRole('button', { name: 'Save device settings' }).click({ trial: true })
  await page.evaluate(() => window.fixture.release())
  await page.waitForTimeout(100)
  assert.equal(await page.getByText('A saved device change needs recovery').count(), 0)
  assert.deepEqual(errors, [])
})
