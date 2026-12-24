// Local-only packaged Practice UI probe. Requires --execute and BAR_PACKAGED_EXE.
// Never opens a live workspace. Retains the owned fixture on failure.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statfsSync } from 'node:fs'
import path from 'node:path'
import { createServer } from 'node:net'
import { chromium } from 'playwright'

if (process.platform !== 'win32' || !process.argv.includes('--execute')) throw Error('Windows and explicit --execute required.')
const exe = realpathSync(process.env.BAR_PACKAGED_EXE || '')
const dist = realpathSync('dist')
assert.equal(path.basename(exe), 'Tsa Bonno Restaurant & Bar POS.exe')
assert.ok(path.relative(dist, exe).split(path.sep).includes('win-unpacked') && !path.relative(dist, exe).startsWith('..'))
const tmp = realpathSync('.tmp')
const volume = statfsSync(tmp, { bigint: true })
assert.ok(volume.bavail * volume.bsize >= 4n * 1024n ** 3n, 'At least 4 GiB free is required.')
const root = mkdtempSync(path.join(tmp, 'bar-packaged-practice-probe-'))
const rootIdentity = lstatSync(root)
const token = randomUUID()
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
let owned, child, page, success = false, phase = 'launch', output = ''
const redact = value => String(value ?? '')
  .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[id]')
  .replace(/\b[0-9a-f]{32,}\b/gi, '[redacted]')
  .replace(/\b\d{4,12}\b/g, '[number]')
  .replace(/(password|secret|token|authorization|pin)\s*[:=]\s*\S+/gi, '$1=[redacted]')
  .replace(/[^\s@]+@[^\s@]+/g, '[email]')
  .slice(0, 500)
const diagnostics = () => output.replace(/[a-f0-9]{32,}/gi, '[redacted]')
  .replace(/(password|secret|token|authorization)\s*[:=]\s*\S+/gi, '$1=[redacted]').slice(-1500)
function processPath(pid) {
  assert.ok(Number.isSafeInteger(pid) && pid > 0)
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `(Get-Process -Id ${pid} -ErrorAction Stop).Path`], {
    encoding: 'utf8', windowsHide: true, timeout: 4000, stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}
async function port() {
  const server = createServer()
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') { server.close(); reject(Error('No loopback port')); return }
      server.close(() => resolve(address.port))
    })
  })
}
const debugPort = await port()
async function verify(browser) {
  const session = await browser.newBrowserCDPSession()
  try {
    const { arguments: args } = await session.send('Browser.getBrowserCommandLine')
    assert.ok(args.includes('--bar-training') && args.includes(`--bar-fixture-token=${token}`)
      && args.includes(`--remote-debugging-port=${debugPort}`), 'Unexpected CDP process')
    const { processInfo } = await session.send('SystemInfo.getProcessInfo')
    const ids = processInfo.filter(p => p.type === 'browser')
    assert.equal(ids.length, 1)
    const pid = Number(ids[0].id)
    assert.equal(realpathSync(processPath(pid)).toLowerCase(), exe.toLowerCase(), 'Unexpected executable')
    return pid
  } finally { await session.detach().catch(() => {}) }
}
async function connect(previous = 0) {
  const deadline = Date.now() + 60000
  let lastFailure = 'No CDP connection'
  while (Date.now() < deadline) {
    if (!previous && child && (!child.pid || child.exitCode !== null || child.signalCode !== null)) {
      throw Error(`Initial process exited or failed to spawn. ${diagnostics()}`)
    }
    let browser
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`, { timeout: 1000 })
      const pid = await verify(browser)
      if (pid !== previous) return { browser, pid }
      lastFailure = 'Previous process remains connected'
    } catch (error) {
      lastFailure = error instanceof Error ? error.message.split('\n')[0].slice(0, 300) : 'CDP verification failed'
    }
    await browser?.close().catch(() => {})
    await sleep(500)
  }
  throw Error(`Owned packaged Practice browser unavailable. ${lastFailure}. ${diagnostics()}`)
}
async function pageFor(browser) {
  for (let i = 0; i < 120; i++) {
    const page = browser.contexts()[0]?.pages().find(p => !p.isClosed() && p.url().includes('renderer/index.html'))
    if (page) return page
    await sleep(500)
  }
  throw Error('Owned renderer unavailable')
}
async function assertTraining(page) {
  const status = await page.evaluate(() => window.api?.barLocal?.getStatus?.())
  assert.equal(status?.training, true, 'Refusing any non-Practice workspace')
}
async function route(page, hash) {
  await assertTraining(page)
  await page.evaluate(h => { window.location.hash = h }, hash)
}
async function uiDiagnostics() {
  if (!page || page.isClosed()) return { renderer: 'unavailable' }
  try {
    await assertTraining(page)
    // Never read input values, storage, or full page text. This is an owned
    // synthetic Practice session and only visible control text is collected.
    const view = await page.evaluate(() => {
      const visible = el => Boolean(el.getClientRects().length)
      const texts = selector => [...document.querySelectorAll(selector)].filter(visible)
        .map(el => (el.textContent || '').trim().replace(/\s+/g, ' ')).filter(Boolean).slice(0, 12)
      return { route: location.hash.split('?')[0], headings: texts('h1,h2,h3'),
        notices: texts('[role="alert"],[role="status"]'), buttons: texts('button').filter(t => !/^\d+$/.test(t)) }
    })
    return Object.fromEntries(Object.entries(view).map(([key, value]) => [key,
      Array.isArray(value) ? value.map(redact) : redact(value)]))
  } catch { return { renderer: 'diagnostics unavailable or Practice not verified' } }
}
function waitStopped(pid) {
  return (async () => {
    for (let i = 0; i < 120; i++) {
      try { process.kill(pid, 0) } catch (error) { if (error.code === 'ESRCH') return; throw error }
      await sleep(250)
    }
    throw Error(`Owned process ${pid} remains active`)
  })()
}
async function closeOwned() {
  if (!owned) return
  assert.equal(await verify(owned.browser), owned.pid)
  const session = await owned.browser.newBrowserCDPSession()
  try { await session.send('Browser.close') } catch {}
  await owned.browser.close().catch(() => {})
  await waitStopped(owned.pid)
  owned = null
}
try {
  const env = {}
  const allowed = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|COMSPEC|PROCESSOR_ARCHITECTURE|PROGRAMFILES(?:\(X86\))?|COMMONPROGRAMFILES)$/i
  for (const [k, v] of Object.entries(process.env)) if (allowed.test(k)) env[k] = v
  env.BOROKO_TEST_USER_DATA_DIR = root
  child = spawn(exe, ['--bar-training', '--enable-automation', `--bar-fixture-token=${token}`,
    `--remote-debugging-port=${debugPort}`, '--remote-debugging-address=127.0.0.1',
    '--disable-gpu', '--disable-gpu-compositing', '--disable-gpu-sandbox',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'],
  { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const capture = data => { output = (output + data.toString()).slice(-2500) }
  child.stdout.on('data', capture)
  child.stderr.on('data', capture)
  child.on('error', error => capture(error.message))
  owned = await connect()
  assert.equal(owned.pid, child.pid)
  page = await pageFor(owned.browser)
  await assertTraining(page)
  phase = 'practice setup'
  await page.getByRole('heading', { name: 'Set up your practice Bar' }).waitFor({ timeout: 30000 })
  await page.getByLabel('Practice owner PIN').fill('456789')
  await page.getByRole('button', { name: 'Create or resume practice Bar' }).click()
  const previous = owned
  owned = await connect(previous.pid)
  await previous.browser.close().catch(() => {})
  await waitStopped(previous.pid)
  page = await pageFor(owned.browser)
  await assertTraining(page)
  phase = 'practice sign-in'
  await page.getByRole('radio', { name: 'Staff sign-in' }).waitFor({ timeout: 90000 })
  await page.getByRole('radio', { name: 'Staff sign-in' }).click()
  await page.getByTestId('login-staff-name-input').fill('Practice owner')
  await page.getByTestId('login-password-input').fill('456789')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('status').filter({ hasText: 'TRAINING' }).waitFor({ timeout: 30000 })
  await page.getByRole('radio', { name: 'Staff sign-in' }).waitFor({ state: 'hidden', timeout: 30000 })
  phase = 'shared drawer opening'
  await route(page, '/hpos/shift-close')
  await page.getByLabel('Starting change counted').fill('20.00', { timeout: 30000 })
  await page.getByRole('button', { name: 'Open drawer', exact: true }).click()
  await page.getByText('Drawer period opened. Record drops, paid-outs and handovers here through the day.').waitFor({ timeout: 30000 })
  phase = 'attendance clock-in'
  await route(page, '/hpos/my-shift')
  const attendance = page.getByPlaceholder('4–12 digit PIN')
  await attendance.fill('456789', { timeout: 30000 })
  await page.getByRole('button', { name: 'Clock in for attendance' }).click()
  await attendance.waitFor({ state: 'hidden', timeout: 30000 })
  phase = 'till unlock and shared shift'
  await route(page, '/hpos/pos')
  const unlock = page.getByRole('button', { name: 'Unlock Till', exact: true })
  const dialog = page.getByRole('dialog', { name: 'Who is taking this order?' })
  await unlock.or(dialog).first().waitFor({ timeout: 30000 })
  if (!(await dialog.isVisible())) await unlock.click()
  await dialog.getByRole('button', { name: /Practice owner/ }).click()
  for (const digit of '456789') await dialog.getByRole('button', { name: digit, exact: true }).click()
  await dialog.getByRole('button', { name: 'Unlock Till', exact: true }).click()
  await dialog.waitFor({ state: 'hidden', timeout: 30000 })
  await page.getByText(/Serving as Practice owner/).first().waitFor({ timeout: 30000 })
  phase = 'practice cash sale'
  const product = page.getByRole('button', { name: 'Add Practice water to order' })
  await product.waitFor({ timeout: 30000 })
  await product.click()
  await page.getByRole('button', { name: 'Cash', exact: true }).click()
  await page.getByLabel('Cash amount received').fill('10.00')
  await page.getByRole('button', { name: 'Take payment', exact: true }).click()
  await page.getByText(/Payment recorded on this Bar.s local authority|Payment recorded/).first().waitFor({ timeout: 30000 })
  phase = 'shared drawer handover observation'
  await route(page, '/hpos/shift-close')
  await page.getByPlaceholder('Counted drawer').fill('30.00', { timeout: 30000 })
  await page.getByPlaceholder('Proves this handover').fill('456789')
  await page.getByRole('button', { name: 'Record handover', exact: true }).click()
  await page.getByText('Handover recorded. This count changes no balances — it narrows any later variance to a time window.').waitFor({ timeout: 30000 })
  phase = 'practice reset'
  await assertTraining(page)
  await page.getByRole('button', { name: 'Reset practice' }).click()
  await page.getByLabel('Type RESET_TRAINING to confirm practice reset').fill('RESET_TRAINING')
  await page.getByRole('button', { name: 'Confirm reset' }).click()
  const previousReset = owned
  owned = await connect(previousReset.pid)
  await previousReset.browser.close().catch(() => {})
  await waitStopped(previousReset.pid)
  page = await pageFor(owned.browser)
  await assertTraining(page)
  await page.getByRole('heading', { name: 'Set up your practice Bar' }).waitFor({ timeout: 30000 })
  success = true
  phase = 'complete'
} catch (error) {
  console.error(JSON.stringify({ phase, failure: redact(error?.message), ui: await uiDiagnostics() }))
  throw Error(`Practice probe failed during ${phase}: ${redact(error?.message)}`)
} finally {
  await closeOwned().catch(error => console.error('Owned shutdown unconfirmed:', error.message))
  console.log(JSON.stringify({ phase, success, fixture: root, scope: 'Practice UI only; no paid Basic or installed upgrade proof' }))
  // Only remove a positively stopped, exclusively created, non-linked fixture after success.
  if (success && !owned) {
    const stat = lstatSync(root)
    assert.ok(!stat.isSymbolicLink() && stat.dev === rootIdentity.dev && stat.ino === rootIdentity.ino)
    assert.equal(realpathSync(root), root)
    function check(dir) {
      for (const name of readdirSync(dir)) {
        const file = path.join(dir, name), info = lstatSync(file)
        assert.ok(!info.isSymbolicLink(), 'Linked fixture entry')
        if (info.isDirectory()) { assert.ok(!existsSync(path.join(file, 'postmaster.pid')), 'PostgreSQL not stopped'); check(file) }
      }
    }
    check(root)
    rmSync(root, { recursive: true, force: false })
  }
}
