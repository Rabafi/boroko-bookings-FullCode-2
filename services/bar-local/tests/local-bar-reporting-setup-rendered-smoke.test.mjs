import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { chromium } from 'playwright'
import esbuild from 'esbuild'

const root = process.cwd()
const cache = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ms-playwright') : ''
const browserExecutable = process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || (() => {
  if (existsSync(chromium.executablePath())) return chromium.executablePath()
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
import LocalBarReportingSetup from './src/renderer/src/components/hospitality-pos/LocalBarReportingSetup.jsx'

const scenario = new URLSearchParams(location.search).get('scenario') || 'disabled'
window.__savedConfig = null
let saved = false
const base = { available: true, transport: 'approved', signing_secret_configured: true, configured: false,
  enabled: false, pending_events: 3, failed_batches: 0, acknowledged_watermark: null, last_success_at: null,
  last_error_code: null, last_error_message: null, next_due_at: null, receiver_url: null }
const bridge = {
  async adminCloudSyncStatus() {
    if (scenario === 'disabled') return { ok: true, status: { ...base, transport: 'disabled' } }
    if (scenario === 'read_failed') throw new Error("Error invoking remote method 'barLocal:adminCloudSyncStatus': BarLocalAdapterError: SERVICE_UNAVAILABLE: worker down")
    if (scenario === 'success_no_ack') return { ok: true, status: { ...base, configured: true, enabled: true,
      acknowledged_watermark: null, receiver_acknowledged: false, last_success_at: '2026-12-10T08:00:00Z', receiver_url: 'https://receiver.example…' } }
    if (scenario === 'active') return { ok: true, status: { ...base, configured: true, enabled: true,
      acknowledged_watermark: 42, last_success_at: '2026-12-10T08:00:00Z', receiver_url: 'https://receiver.example…' } }
    return { ok: true, status: saved ? { ...base, configured: true, enabled: true, receiver_url: 'https://receiver.example…' } : base }
  },
  async adminCloudSyncConfig(request) { window.__savedConfig = request; saved = true; return { ok: true, status: {} } },
  async adminCloudSyncRun() { return { ok: true, status: 'ok' } }
}
window.api = { barLocal: bridge }
createRoot(document.getElementById('root')).render(<LocalBarReportingSetup isOwner={true} />)
`

test('rendered reporting setup: not provisioned, setup flow, active only with receipts, read failure', {
  timeout: 120000,
  skip: !browserExecutable && 'No installed Chromium found; this smoke never downloads a browser.'
}, async (t) => {
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: root, loader: 'jsx' }, bundle: true,
    write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' } })
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable })
  t.after(() => browser.close())
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><div id="root"></div><script>${bundle.outputFiles[0].text}</script>`))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)) })

  const open = async (scenario) => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } })
    page.setDefaultTimeout(15000)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(`http://127.0.0.1:${server.address().port}/?scenario=${scenario}`)
    return { page, errors }
  }

  // Transport not provisioned: no receiver input is asked for.
  {
    const { page, errors } = await open('disabled')
    t.after(() => page.close())
    await page.getByText('Reporting status: Not set up on this service').waitFor()
    assert.equal(await page.getByLabel(/Reporting receiver address/).count(), 0)
    assert.deepEqual(errors, [])
  }

  // F10: approved transport is not authorised yet — setup must say so and
  // must not invite receiver configuration that can never deliver.
  {
    const { page, errors } = await open('setup')
    t.after(() => page.close())
    await page.getByText('Reporting status: Transport not authorised yet').waitFor()
    assert.equal(await page.getByLabel(/Reporting receiver address/).count(), 0)
    assert.deepEqual(errors, [])
  }

  // Acknowledged watermark = receipt evidence -> Active.
  {
    const { page, errors } = await open('active')
    t.after(() => page.close())
    await page.getByText('Reporting status: Active').waitFor()
    await page.getByRole('button', { name: 'Send sales now' }).waitFor()
    assert.deepEqual(errors, [])
  }

  // A local pass that uploaded nothing (success time but no receiver
  // acknowledgement) is NOT Active.
  {
    const { page, errors } = await open('success_no_ack')
    t.after(() => page.close())
    await page.getByText('Reporting status: Transport not authorised yet').waitFor()
    assert.equal(await page.getByText('Reporting status: Active', { exact: true }).count(), 0)
    assert.deepEqual(errors, [])
  }

  // Read failure: distinct unavailable state with Retry.
  {
    const { page, errors } = await open('read_failed')
    t.after(() => page.close())
    await page.getByText('Reporting status unavailable').waitFor()
    await page.getByRole('button', { name: 'Retry' }).waitFor()
    assert.deepEqual(errors, [])
  }
})
