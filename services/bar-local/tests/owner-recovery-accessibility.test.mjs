import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import esbuild from 'esbuild'

// Mount the installed owner recovery controls with a synthetic local bridge.
const entry = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import BarRecoveryPanel from './src/renderer/src/components/hospitality-pos/BarRecoveryPanel.tsx'
import BarRecoveryHelp from './src/renderer/src/components/hospitality-pos/BarRecoveryHelp.jsx'
import './src/renderer/src/styles/hospitality-pos.css'
window.__writes = []
const profile = {
  adapter: { authority: { authority_id: '11111111-1111-4111-8111-111111111111',
    business_id: '22222222-2222-4222-8222-222222222222', authority_epoch: 1, active_outlet_id: 'outlet' } },
  session: { staff: { id: 'owner', name: 'Fixture owner' } }, business_name: 'Fixture Bar'
}
window.api = { barLocal: { getStatus: async () => profile, adminBackup: async () => { window.__writes.push('backup') } } }
const status = { ...profile, current_system_identifier: '123456789', current_postgres_major: '17',
  packages: [], recovery_copy: { state: 'not_configured' }, restore_evidence_status: 'none' }
createRoot(document.getElementById('root')).render(<>
  <BarRecoveryHelp />
  <BarRecoveryPanel blocked={false} statusSnapshot={status} statusState="verified"
    backupSnapshot={{ packages: [], schedule: {} }} backupState="verified"
    onRefresh={() => {}} onJobComplete={() => {}} />
</>)
`

test('owner recovery and signed-out help remain keyboard usable on a narrow high-contrast screen', { timeout: 90000 }, async (t) => {
  const executablePath = process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH ?? process.env.LUNA_CHROMIUM_EXECUTABLE_PATH ?? chromium.executablePath()
  assert.ok(existsSync(executablePath), 'An installed Chromium is required for this gate.')
  const bundle = await esbuild.build({ stdin: { contents: entry, loader: 'tsx', resolveDir: process.cwd() },
    bundle: true, write: false, outfile: 'app.js', platform: 'browser', format: 'iife', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' } })
  const js = bundle.outputFiles.find((file) => file.path.endsWith('.js') || file.path === '<stdout>') ?? bundle.outputFiles[0]
  const css = bundle.outputFiles.find((file) => file.path.endsWith('.css'))?.text ?? ''
  const server = createServer((request, response) => {
    if (request.url === '/app.js') { response.writeHead(200, { 'content-type': 'text/javascript' }); response.end(js.text); return }
    if (request.url === '/app.css') { response.writeHead(200, { 'content-type': 'text/css' }); response.end(css); return }
    response.writeHead(200, { 'content-type': 'text/html' })
    response.end('<!doctype html><html lang="en"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const browser = await chromium.launch({ headless: true, executablePath })
  t.after(async () => {
    await browser.close()
    await new Promise((resolve) => server.close(resolve))
  })
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, forcedColors: 'active' })
  const errors = []
  const external = []
  page.on('pageerror', (error) => errors.push(error.message))
  const base = 'http://127.0.0.1:' + server.address().port
  await page.route('**/*', (route) => {
    if (new URL(route.request().url()).origin !== base) { external.push(route.request().url()); return route.abort() }
    return route.continue()
  })
  await page.goto(base)
  await page.addStyleTag({ content: 'html { zoom: 1.5; }' })
  const help = page.getByText('Offline recovery help', { exact: true }).first()
  await help.focus()
  await page.keyboard.press('Enter')
  assert.equal(await help.evaluate((element) => element.parentElement.open), true)
  assert.ok(await page.getByText(/This help is available offline/).first().isVisible())
  await page.keyboard.press('Enter')
  assert.equal(await help.evaluate((element) => element.parentElement.open), false)
  const advanced = page.getByText('Protection controls and advanced details', { exact: true })
  assert.equal(await advanced.evaluate((element) => element.parentElement.open), false)
  const primary = page.getByRole('button', { name: 'Save a backup now' })
  await primary.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  assert.equal(await dialog.locator('textarea').evaluate((element) => element === document.activeElement), true)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await primary.evaluate((element) => element === document.activeElement), true)
  assert.deepEqual(await page.evaluate(() => window.__writes), [])
  await advanced.focus()
  await page.keyboard.press('Space')
  assert.equal(await advanced.evaluate((element) => element.parentElement.open), true)
  assert.deepEqual(errors, [])
  assert.deepEqual(external, [])
})
