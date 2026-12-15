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
import DatabaseRecoveryPanel from './src/renderer/src/components/hospitality-pos/DatabaseRecoveryPanel.jsx'

const scenario = new URLSearchParams(location.search).get('scenario') || 'down'
window.__ensureCalls = 0
let probes = 0
const gb = 1024 ** 3
const bridge = {
  async databaseRecoveryStatus() {
    probes += 1
    if (scenario === 'disk-warning') {
      return { phase: 'ready', service_reachable: true, database: { state: 'up', attempts: 0 },
        disk: { state: 'warning', free_bytes: 1.2 * gb, volumes: [] } }
    }
    if (scenario === 'disk-critical') {
      return { phase: 'ready', service_reachable: true, database: { state: 'up', attempts: 0 },
        disk: { state: 'critical', free_bytes: 120 * 1024 ** 2, volumes: [] } }
    }
    if (probes <= 2) return { phase: 'database_down', service_reachable: true, database: { state: 'down', attempts: 1 }, disk: { state: 'critical', free_bytes: 80 * 1024 ** 2, volumes: [] } }
    if (probes <= 4) return { phase: 'restarting', service_reachable: true, database: { state: 'restarting', attempts: 1 }, disk: { state: 'critical', free_bytes: 80 * 1024 ** 2, volumes: [] } }
    return { phase: 'ready', service_reachable: true, database: { state: 'up', attempts: 0 }, disk: { state: 'critical', free_bytes: 80 * 1024 ** 2, volumes: [] } }
  },
  async ensureDatabaseRunning() { window.__ensureCalls += 1; return { started: true, message: 'Database services are starting.' } }
}
window.api = { barLocal: bridge }
createRoot(document.getElementById('root')).render(<DatabaseRecoveryPanel />)
`

test('rendered database recovery panel: progress through restart, then disk warnings', {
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
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } })
    page.setDefaultTimeout(15000)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(`http://127.0.0.1:${server.address().port}/?scenario=${scenario}`)
    return { page, errors }
  }

  // Down -> restarting -> ready, with progress bar and disk warning visible.
  {
    const { page, errors } = await open('down')
    t.after(() => page.close())
    await page.getByText('Reconnecting to the local database').waitFor()
    const bar = page.getByRole('progressbar', { name: 'Database recovery progress' })
    assert.equal(await bar.getAttribute('aria-valuenow'), '50')
    await page.getByText('Critically low disk space').waitFor()
    await page.getByText('Local database is recovering').waitFor()
    assert.equal(await bar.getAttribute('aria-valuenow'), '70')
    await page.getByText('Local database ready — you can sign in now.').waitFor()
    assert.equal(await page.evaluate(() => window.__ensureCalls), 0, 'panel never starts services itself (Windows SCM owns restart)')
    assert.deepEqual(errors, [])
  }

  // Healthy database with low disk: warning only, no progress bar.
  {
    const { page, errors } = await open('disk-warning')
    t.after(() => page.close())
    await page.getByText('Low disk space').waitFor()
    assert.equal(await page.getByRole('progressbar').count(), 0)
    assert.deepEqual(errors, [])
  }
  {
    const { page, errors } = await open('disk-critical')
    t.after(() => page.close())
    await page.getByText('Critically low disk space').waitFor()
    assert.deepEqual(errors, [])
  }
})
