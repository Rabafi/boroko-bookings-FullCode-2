import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'
import { OWNER_VAULT_KEY, OWNER_VAULT_TTL_MS, unlockOwnerVault } from '../manager-pwa/src/lib/barOwnerVault.js'

const root = path.resolve(import.meta.dirname, '..')
const candidates = [
  process.env.PWA_TEST_CHROMIUM_PATH,
  chromium.executablePath(),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe'
].filter(Boolean)
async function browserExecutable() {
  for (const candidate of candidates) {
    try { await access(candidate); return candidate } catch { /* try next local browser */ }
  }
  return null
}
async function buildFixture(outDir, apiUrl) {
  const vite = path.join(root, 'manager-pwa', 'node_modules', 'vite', 'bin', 'vite.js')
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [vite, 'build', '--outDir', outDir, '--emptyOutDir'], {
      cwd: path.join(root, 'manager-pwa'),
      env: { ...process.env, VITE_BAR_OWNER_API_URL: apiUrl, VITE_BUILD_ID: 'offline-browser-fixture' },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let output = ''
    child.stdout.on('data', chunk => { output += chunk })
    child.stderr.on('data', chunk => { output += chunk })
    child.on('error', reject)
    child.on('exit', code => code === 0 ? resolve() : reject(new Error(output)))
  })
}

test('owner shell installs, survives a cold offline browser restart and removes revoked snapshots', { timeout: 120000 }, async t => {
  const executablePath = await browserExecutable()
  if (!executablePath) { t.skip('A locally installed Chromium browser is required. Set PWA_TEST_CHROMIUM_PATH.'); return }
  const temp = await mkdtemp(path.join(tmpdir(), 'tsa-owner-browser-'))
  const out = path.join(temp, 'build'), profile = path.join(temp, 'profile')
  const link = { key_id: 'bar-1', business_id: '11111111-1111-4111-8111-111111111111',
    authority_id: '22222222-2222-4222-8222-222222222222', business_name: 'Fixture Bar', active: true,
    revoked: false, stale: true, last_ingested_at: new Date().toISOString(), max_ingested_sequence: '1' }
  const outlet = '33333333-3333-4333-8333-333333333333'
  let revoked = false, context
  const hits = [], external = []
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1')
      hits.push(url.pathname)
      if (url.pathname.startsWith('/owner-fixture/')) {
        let body
        if (url.pathname.endsWith('/v1/login')) body = { ok: true, token: 'fixture-token-'.repeat(5), email: 'owner@example.com' }
        else if (url.pathname.endsWith('/v1/owner/bars')) body = { ok: true, bars: [{ ...link, active: !revoked, revoked }] }
        else if (url.pathname.endsWith('/revoke')) { revoked = true; body = { ok: true } }
        else if (url.pathname.endsWith('/sales') || url.pathname.endsWith('/operations')) {
          const period = { from: url.searchParams.get('from'), to: url.searchParams.get('to') }
          const common = { ok: true, complete: true, stale: true,
            bar: { key_id: link.key_id, business_id: link.business_id, outlet_id: outlet }, period,
            received_at: new Date().toISOString(), last_ingested_at: link.last_ingested_at, max_ingested_sequence: '1' }
          body = url.pathname.endsWith('/sales') ? { ...common,
            totals: { gross_sales: '123.45', returns: '0', voids: '0', other_corrections_signed: '0',
              net_sales: '123.45', committed_sales: 1, tax: '0', tips: '0' },
            by_day: [{ business_date: period.to, gross_sales: '123.45', signed_adjustments: '0', net_sales: '123.45', committed_sales: 1 }],
            transactions: [] } : { ...common, truncated: false, summary: { stock_movement_count: 0, cashup_count: 0, submitted_variance_total: '0' },
            stock_movements: [], stock_lot_events: [], cashups: [] }
        } else { res.writeHead(404); res.end(); return }
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); return
      }
      const file = path.resolve(out, '.' + (url.pathname === '/' ? '/index.html' : url.pathname))
      if (!file.startsWith(out + path.sep)) { res.writeHead(403); res.end(); return }
      const content = await readFile(file)
      const type = ({ '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' })[path.extname(file)] || 'application/octet-stream'
      res.writeHead(200, { 'content-type': type, 'content-security-policy': "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'" }); res.end(content)
    } catch { res.writeHead(404); res.end() }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  async function launch(offline = false, offset = 0) {
    context = await chromium.launchPersistentContext(profile, { executablePath, headless: true,
      args: ['--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run', '--no-default-browser-check'] })
    await context.route('**/*', async route => {
      if (new URL(route.request().url()).origin !== origin) { external.push(route.request().url()); await route.abort(); return }
      await route.continue()
    })
    if (offset) await context.addInitScript(ms => { const now = Date.now; Date.now = () => now() + ms }, offset)
    if (offline) await context.setOffline(true)
    const page = context.pages()[0] || await context.newPage()
    await page.goto(origin + '/#/bar-owner')
    await page.getByRole('heading', { name: 'Bar Owner View' }).waitFor()
    return page
  }
  async function signIn(page) {
    const form = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Owner sign-in' }) })
    await form.getByLabel('Email').fill('owner@example.com')
    await form.getByLabel('Password').fill('fixture-password-123')
    await form.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.getByText('123.45 (currency unavailable)').first().waitFor()
  }
  try {
    await buildFixture(out, origin + '/owner-fixture')
    const page = await launch()
    await page.getByRole('button', { name: 'Install offline shell' }).click()
    await page.getByRole('button', { name: 'Install offline shell' }).waitFor({ state: 'hidden' })
    await page.getByText('Checking or installing the offline shell…').waitFor({ state: 'hidden', timeout: 45000 })
    assert.equal(await page.getByText('Offline shell installation is unavailable', { exact: false }).count(), 0)
    await signIn(page)
    const enable = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Enable protected offline view' }) })
    await enable.getByLabel('Local passphrase').fill('fixture local passphrase')
    await enable.getByRole('button', { name: 'Enable offline access' }).click()
    await page.getByText('Protected offline access is enabled', { exact: false }).waitFor({ timeout: 10000 }).catch(async error => {
      throw new Error(`Enable failed: ${await page.locator('body').innerText()}\nRegistration: ${JSON.stringify(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map(r => ({ scope: r.scope, active: r.active?.state, installing: r.installing?.state, waiting: r.waiting?.state }))))}`, { cause: error })
    })
    const envelope = await page.evaluate(key => localStorage.getItem(key), OWNER_VAULT_KEY)
    assert.ok(envelope && !envelope.includes('123.45') && !envelope.includes('owner@example.com'))
    const vault = await unlockOwnerVault(envelope, 'fixture local passphrase')
    assert.equal(vault.entries.length, 2)
    await context.close(); context = null
    const priorHits = hits.length
    const cold = await launch(true)
    const unlock = cold.locator('form').filter({ has: cold.getByRole('heading', { name: 'Unlock saved offline view' }) })
    await unlock.getByLabel('Local passphrase').fill('fixture local passphrase')
    await unlock.getByRole('button', { name: 'Unlock locally' }).click()
    await cold.getByText('123.45 (currency unavailable)').first().waitFor()
    await cold.getByText('Offline view · Last received figures only.', { exact: false }).waitFor()
    assert.deepEqual(hits.slice(priorHits), [], 'cold offline opening must not reach the fixture server')
    await context.close(); context = null
    const expired = await launch(true, OWNER_VAULT_TTL_MS + 60000)
    const expiredForm = expired.locator('form').filter({ has: expired.getByRole('heading', { name: 'Unlock saved offline view' }) })
    await expiredForm.getByLabel('Local passphrase').fill('fixture local passphrase')
    await expiredForm.getByRole('button', { name: 'Unlock locally' }).click()
    await expired.getByText('Offline access is locked.', { exact: false }).first().waitFor()
    assert.equal(await expired.getByText('123.45 (currency unavailable)').count(), 0)
    await context.close(); context = null
    const online = await launch()
    await signIn(online)
    const reenable = online.locator('form').filter({ has: online.getByRole('heading', { name: 'Enable protected offline view' }) })
    await reenable.getByLabel('Local passphrase').fill('fixture local passphrase')
    await reenable.getByRole('button', { name: 'Enable offline access' }).click()
    await online.getByText('Protected offline access is enabled', { exact: false }).waitFor()
    online.once('dialog', dialog => dialog.accept())
    await online.getByRole('button', { name: 'Revoke', exact: true }).click()
    await online.getByText('The link is revoked.', { exact: false }).waitFor()
    await online.waitForFunction(key => !!localStorage.getItem(key), OWNER_VAULT_KEY)
    const reduced = await online.evaluate(key => localStorage.getItem(key), OWNER_VAULT_KEY)
    const reducedVault = await unlockOwnerVault(reduced, 'fixture local passphrase')
    assert.equal(reducedVault.entries.length, 0)
    assert.equal(reducedVault.links.length, 0)
    assert.deepEqual(external, [])
  } finally {
    if (context) await context.close()
    await new Promise(resolve => server.close(resolve))
    await rm(temp, { recursive: true, force: true })
  }
})
