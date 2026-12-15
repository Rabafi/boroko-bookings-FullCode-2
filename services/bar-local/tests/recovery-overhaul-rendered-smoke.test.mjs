import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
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

const AUTHORITY_ID = '11111111-1111-4111-8111-111111111111'
const BUSINESS_ID = '22222222-2222-4222-8222-222222222222'
const OUTLET_ID = '33333333-3333-4333-8333-333333333333'
const STAFF_ID = '44444444-4444-4444-8444-444444444444'
const USER_ID = '55555555-5555-4555-8555-555555555555'

const entry = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import BarRecoveryPanel from './src/renderer/src/components/hospitality-pos/BarRecoveryPanel.tsx'

const scenario = new URLSearchParams(location.search).get('scenario') || 'unconfigured'
const authority = { authority_id: '${AUTHORITY_ID}', authority_epoch: 1, business_id: '${BUSINESS_ID}', active_outlet_id: '${OUTLET_ID}' }
const profile = { business_name: 'Taung Bar', adapter: { authority }, session: { staff: { staff_id: '${STAFF_ID}' }, outlet_id: '${OUTLET_ID}' } }
const disabledBody = { status: 'disabled', enabled: false, owner_link: 'not_configured', automatic_backup: 'not_configured',
  last_recoverable_at: null, last_acknowledged_at: null, pending_packages: null, restore_available: false,
  business_id: '${BUSINESS_ID}', separate_from_reporting: true, reason: 'not configured' }
const protectedBody = { status: 'protected', enabled: true, owner_link: 'verified', automatic_backup: 'enabled',
  restore_available: true, last_recoverable_at: '2026-12-09T08:00:00Z', last_acknowledged_at: '2026-12-09T08:05:00Z',
  pending_packages: 0, business_id: '${BUSINESS_ID}', authority_id: '${AUTHORITY_ID}', authority_epoch: 1,
  separate_from_reporting: true, reason: 'ok', last_error: null }
const configuredAuth = { configured: true, project_origin: 'https://testproj.supabase.co', publishable_key: 'x'.repeat(40),
  owner_link_available: true, upload_available: scenario === 'protected',
  automatic_upload_status: { status: scenario === 'protected' ? 'protected' : 'unprotected' } }
const bridge = {
  async getStatus() { return profile },
  async showWorkspaceChooser() {},
  async cloudRecoveryCheckpointSessionStatus() { return { checkpoint_session: { enabled: false } } },
  async cloudRecoverySessionStatus() {
    return scenario === 'protected'
      ? { signed_in: true, project_origin: 'https://testproj.supabase.co', email: 'owner@example.test', user_id: '${USER_ID}' }
      : { signed_in: false }
  },
  async adminCloudRecoveryStatus() {
    if (scenario === 'read_failed') throw new Error('authority unavailable (fixture)')
    if (scenario === 'unconfigured') return { ok: true,
      recovery_auth: { configured: false, reason: 'Cloud recovery is not configured on this service.',
        automatic_upload_status: { status: 'not_configured', reason: 'scheduler not provisioned', missing_primitives: ['scheduler'] } },
      cloud_recovery: disabledBody }
    return { ok: true, recovery_auth: configuredAuth, cloud_recovery: scenario === 'protected' ? disabledBody : {} }
  },
  async adminCloudRecoveryStatusSavedSession() { return { ok: true, cloud_recovery: protectedBody } }
}
window.api = { barLocal: bridge }
createRoot(document.getElementById('root')).render(
  <BarRecoveryPanel
    blocked={false}
    statusSnapshot={{ packages: [], current_system_identifier: '12345678901234567', current_postgres_major: '17',
      recovery_copy: { state: 'not_configured', message: 'No separate recovery folder is configured.' }, restore_evidence_status: 'none' }}
    statusState="verified"
    backupSnapshot={{ schedule: { health: 'never', run_log_status: 'unavailable' } }}
    backupState="verified"
    onRefresh={() => {}}
    onJobComplete={() => {}}
  />
)
`

test('rendered Local Recovery overhaul: unconfigured first viewport, stages, protected and read-failed states', {
  timeout: 180000,
  skip: !browserExecutable && 'No installed Chromium found; this smoke never downloads a browser.'
}, async (t) => {
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: root, loader: 'tsx' }, bundle: true,
    write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' } })
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable })
  t.after(() => browser.close())
  const cssText = readFileSync(join(root, 'src/renderer/src/components/hospitality-pos/bar-recovery.css'), 'utf8')
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><style>${cssText}</style><div id="root"></div><script>${bundle.outputFiles[0].text}</script>`))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)) })
  const evidenceDir = join(root, 'docs', 'engineering', 'bar-local-first', 'evidence', 'recovery-overhaul-2026-12-10')
  mkdirSync(evidenceDir, { recursive: true })

  const openScenario = async (scenario) => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } })
    page.setDefaultTimeout(15000)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(`http://127.0.0.1:${server.address().port}/?scenario=${scenario}`)
    return { page, errors }
  }

  // Unconfigured (Taung fixture): one Setup required status, no credential
  // form, no raw scheduler diagnostic in the visible first viewport.
  {
    const { page, errors } = await openScenario('unconfigured')
    t.after(() => page.close())
    await page.getByText('Setup required', { exact: true }).first().waitFor()
    await page.getByText('Backup on this PC', { exact: true }).waitFor()
    await page.getByText('Copy on another drive', { exact: true }).waitFor()
    await page.getByText('Standby PC', { exact: true }).first().waitFor()
    await page.getByText('Cloud backup', { exact: true }).first().waitFor()
    assert.equal(await page.getByText('Reason for backup', { exact: false }).count(), 0, 'audit reason is asked inside the chosen action, not in a global field')
    assert.equal(await page.locator('input[type="password"]:visible').count(), 0, 'no visible password form when unconfigured')
    assert.equal(await page.locator('input[type="email"]:visible').count(), 0, 'no visible email form when unconfigured')
    const visible = await page.locator('body').innerText()
    assert.ok(!visible.includes('scheduler not provisioned'), 'raw scheduler reason stays in collapsed support details')
    assert.ok(!visible.includes('missing_primitives'), 'no raw implementation keys visible')
    await page.screenshot({ path: join(evidenceDir, 'unconfigured-1366x768.png') })
    assert.deepEqual(errors, [])
    // Stage opens from the card; still no credential inputs.
    await page.getByRole('button', { name: 'Review setup' }).click()
    await page.getByRole('heading', { name: 'Cloud backup — Setup required' }).waitFor()
    assert.equal(await page.locator('input[type="password"]:visible').count(), 0)
  }

  // Configured but signed out: only the current step's inputs.
  {
    const { page, errors } = await openScenario('signed_out')
    t.after(() => page.close())
    await page.getByText('Not signed in', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Set up cloud backup' }).click()
    await page.getByRole('heading', { name: 'Create or sign in' }).waitFor()
    assert.equal(await page.locator('input[type="email"]:visible').count(), 1)
    assert.equal(await page.locator('input[type="password"]:visible').count(), 1)
    assert.equal(await page.getByLabel('Email verification code').count(), 0, 'verification code hidden until a verification is pending')
    await page.screenshot({ path: join(evidenceDir, 'signed-out-stage-1366x768.png') })
    assert.deepEqual(errors, [])
  }

  // Protected: card and stage agree; Back up now is the single action.
  {
    const { page, errors } = await openScenario('protected')
    t.after(() => page.close())
    await page.getByText('Protected', { exact: true }).first().waitFor()
    await page.getByRole('button', { name: 'Back up now' }).first().waitFor()
    assert.deepEqual(errors, [])
  }

  // Read failed: distinct Retry state, never Setup required.
  {
    const { page, errors } = await openScenario('read_failed')
    t.after(() => page.close())
    await page.getByText('Status unavailable', { exact: true }).waitFor()
    assert.equal(await page.getByText('Setup required', { exact: true }).count(), 0)
    await page.getByRole('button', { name: 'Retry' }).first().waitFor()
    assert.deepEqual(errors.filter((e) => !e.includes('fixture')), [])
  }
})
