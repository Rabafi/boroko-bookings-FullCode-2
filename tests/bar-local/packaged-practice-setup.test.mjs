import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, statfsSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'

// Explicitly opt in with a locally built hospitality-pos executable. Never use an
// installed customer profile. Failed or uncertain runs retain their fixture.
const enabled = process.env.BAR_PACKAGED_PRACTICE_INTEGRATION === '1'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const normalized = p => realpathSync(p).toLowerCase()
async function bounded(promise, ms, label) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(`${label} timed out`)), ms)
    })])
  } finally { clearTimeout(timer) }
}
async function step(name, work) {
  const started = Date.now()
  console.log(`Practice step: ${name} started`)
  try {
    const result = await work()
    console.log(`Practice step: ${name} passed (${Date.now() - started} ms)`)
    return result
  } catch (error) {
    console.log(`Practice step: ${name} failed (${Date.now() - started} ms)`)
    throw error
  }
}
function processPath(pid) {
  assert.ok(Number.isSafeInteger(pid) && pid > 0)
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `(Get-Process -Id ${pid} -ErrorAction Stop).Path`], {
    encoding: 'utf8', windowsHide: true, timeout: 4000, stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}
function alive(pid) {
  try { process.kill(pid, 0); return true } catch (error) { return error.code !== 'ESRCH' }
}
async function waitStopped(pid) {
  const deadline = Date.now() + 20000
  while (Date.now() < deadline && alive(pid)) await sleep(250)
  if (alive(pid)) throw Error(`Owned process ${pid} has not stopped`)
}
async function unusedPort() {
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
async function verifyBrowser(browser, executable, token, port) {
  const session = await bounded(browser.newBrowserCDPSession(), 5000, 'CDP session')
  try {
    const { arguments: args } = await bounded(session.send('Browser.getBrowserCommandLine'), 5000, 'CDP command line')
    assert.ok(args.includes(`--bar-fixture-token=${token}`) && args.includes('--bar-training')
      && args.includes(`--remote-debugging-port=${port}`), 'CDP endpoint is not the owned practice process')
    const { processInfo } = await bounded(session.send('SystemInfo.getProcessInfo'), 5000, 'CDP process list')
    const browsers = processInfo.filter(p => p.type === 'browser')
    assert.equal(browsers.length, 1)
    const pid = Number(browsers[0].id)
    assert.equal(normalized(processPath(pid)), normalized(executable), 'Unexpected browser executable')
    return pid
  } finally { await bounded(session.detach(), 2000, 'CDP detach').catch(() => {}) }
}
async function connectOwned(executable, token, port, { previousPid = 0, initialChild = null, diagnostics = () => '', timeout = 45000 } = {}) {
  const deadline = Date.now() + timeout
  let lastFailure = 'No CDP connection'
  while (Date.now() < deadline) {
    if (initialChild && !initialChild.pid) throw Error(`Could not spawn practice process. ${diagnostics()}`)
    if (initialChild && (initialChild.exitCode !== null || initialChild.signalCode !== null)) {
      throw Error(`Initial practice process exited (${initialChild.exitCode ?? initialChild.signalCode}). ${diagnostics()}`)
    }
    let browser
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 1000 })
      const pid = await verifyBrowser(browser, executable, token, port)
      if (pid !== previousPid) return { browser, pid }
      lastFailure = 'Previous practice process is still connected'
    } catch (error) {
      // A process can exit between the CDP process list and the Windows path check.
      lastFailure = error instanceof Error ? error.message.split('\n')[0].slice(0, 300) : 'CDP verification failed'
    }
    if (browser) await bounded(browser.close(), 2000, 'CDP disconnect').catch(() => {})
    await sleep(500)
  }
  throw Error(`Owned practice browser did not become ready. ${lastFailure}. ${diagnostics()}`)
}
async function renderer(browser) {
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    const page = browser.contexts()[0]?.pages().find(p => !p.isClosed() && p.url().includes('renderer/index.html'))
    if (page) { page.setDefaultTimeout(12000); return page }
    await sleep(500)
  }
  throw Error('Owned practice renderer unavailable')
}
async function loginFailureDetails(page) {
  const alerts = await bounded(page.getByRole('alert').allTextContents(), 3000, 'Login alerts').catch(() => [])
  return alerts.join(' | ').replace(/[a-f0-9]{32,}/gi, '[redacted]').slice(0, 700) || 'No visible error was reported.'
}
async function waitForSetupExit(page, pid) {
  // initdb, provisioning and migrations can each take time on Windows.
  const deadline = Date.now() + 300000
  while (Date.now() < deadline && alive(pid)) {
    if (!page.isClosed()) {
      const alerts = await bounded(page.getByRole('alert').allTextContents(), 3000, 'Setup alerts').catch(() => [])
      if (alerts.length) throw Error(`Practice setup reported: ${alerts.join(' | ').replace(/[a-f0-9]{32,}/gi, '[redacted]').slice(0, 700)}`)
    }
    await sleep(1000)
  }
  if (alive(pid)) throw Error('Practice setup did not relaunch within five minutes.')
}

// The application normally stops its own PostgreSQL process on before-quit.
// A fallback stop is allowed only for the exact owned data directory and binary.
function stopOwnedPostgres(root, executable) {
  const data = path.join(root, 'bar-training', 'workspace', 'practice-server', 'pg-data')
  const pidFile = path.join(data, 'postmaster.pid')
  if (!existsSync(pidFile)) return
  const lines = readFileSync(pidFile, 'utf8').trim().split(/\r?\n/)
  const pid = Number(lines[0]), port = Number(lines[3])
  assert.ok(Number.isSafeInteger(pid) && pid > 0 && port >= 1024 && port <= 65535)
  assert.equal(normalized(lines[1]), normalized(data), 'Postmaster data directory mismatch')
  const pgBin = path.join(path.dirname(executable), 'resources', 'bar-local-server', 'postgres', 'bin')
  assert.equal(normalized(processPath(pid)), normalized(path.join(pgBin, 'postgres.exe')), 'Postmaster executable mismatch')
  execFileSync(path.join(pgBin, 'pg_ctl.exe'), ['-D', data, '-m', 'fast', '-w', '-t', '30', 'stop'], {
    windowsHide: true, timeout: 40000, stdio: 'pipe'
  })
  assert.equal(existsSync(pidFile), false, 'Postmaster is still active')
}

test('packaged Practice provisions and signs in after an owned relaunch', {
  skip: !enabled, timeout: 420000
}, async t => {
  assert.equal(process.platform, 'win32', 'This gate requires Windows')
  const executable = realpathSync(process.env.BAR_PACKAGED_EXE || '')
  assert.equal(path.basename(executable), 'Tsa Bonno Restaurant & Bar POS.exe')
  const volume = statfsSync(tmpdir(), { bigint: true })
  assert.ok(volume.bavail * volume.bsize >= 4n * 1024n ** 3n, 'Practice requires 4 GiB free')
  const root = mkdtempSync(path.join(tmpdir(), 'bar-packaged-practice-owned-'))
  const rootIdentity = lstatSync(root)
  const token = randomUUID(), port = await unusedPort()
  let owned = null, child = null, complete = false, relaunchRequested = false
  t.after(async () => {
    try {
      // Reconnect rather than awaiting a stale CDP handle from before relaunch.
      let current = null
      try { current = await connectOwned(executable, token, port, { timeout: 8000 }) } catch {}
      if (current) {
        const session = await bounded(current.browser.newBrowserCDPSession(), 5000, 'Shutdown CDP session')
        try { await bounded(session.send('Browser.close'), 5000, 'Browser close') } catch {}
        await bounded(current.browser.close(), 2000, 'CDP disconnect').catch(() => {})
        await waitStopped(current.pid)
      } else if (child?.pid && child.exitCode === null && child.signalCode === null && !relaunchRequested) {
        // Only the original ChildProcess handle may be terminated without CDP.
        assert.equal(normalized(processPath(child.pid)), normalized(executable))
        child.kill()
        await waitStopped(child.pid)
      } else if (owned && alive(owned.pid)) {
        throw Error('Verified browser still active but CDP shutdown unavailable')
      } else if (relaunchRequested && !complete) {
        throw Error('Relaunched browser shutdown could not be confirmed')
      }
      stopOwnedPostgres(root, executable)
      if (!complete) { console.log(`Practice fixture retained at ${root}`); return }
      const currentRoot = lstatSync(root)
      assert.ok(!currentRoot.isSymbolicLink() && currentRoot.dev === rootIdentity.dev && currentRoot.ino === rootIdentity.ino)
      assert.equal(normalized(root), path.resolve(root).toLowerCase(), 'Fixture root changed')
      // Reject linked descendants before removing this exclusively created tree.
      const { readdirSync } = await import('node:fs')
      const check = dir => {
        for (const name of readdirSync(dir)) {
          const p = path.join(dir, name), s = lstatSync(p)
          if (s.isSymbolicLink()) throw Error('Linked fixture entry')
          if (s.isDirectory()) check(p)
        }
      }
      check(root)
      rmSync(root, { recursive: true, force: false })
    } catch (error) {
      throw Error(`Practice fixture retained at ${root}: ${error.message}`)
    }
  })
  const env = {}
  const allowed = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|COMSPEC|PROCESSOR_ARCHITECTURE|PROGRAMFILES(?:\(X86\))?|COMMONPROGRAMFILES)$/i
  for (const [key, value] of Object.entries(process.env)) if (allowed.test(key)) env[key] = value
  env.BOROKO_TEST_USER_DATA_DIR = root
  child = spawn(executable, ['--bar-training', '--enable-automation', `--bar-fixture-token=${token}`,
    `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1',
    '--disable-gpu', '--disable-gpu-compositing', '--disable-gpu-sandbox',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'], {
    env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  })
  let output = ''
  const capture = data => { output = (output + data.toString()).slice(-2500) }
  child.stdout.on('data', capture)
  child.stderr.on('data', capture)
  child.on('error', error => capture(error.message))
  const diagnostics = () => output.replace(/[a-f0-9]{32,}/gi, '[redacted]')
    .replace(/(password|secret|token|authorization)\s*[:=]\s*\S+/gi, '$1=[redacted]').slice(-1500)
  owned = await step('verify initial process', () => connectOwned(executable, token, port, { initialChild: child, diagnostics }))
  assert.equal(owned.pid, child.pid, 'Initial browser must be the process spawned by the test')
  const page = await renderer(owned.browser)
  await step('submit isolated Practice setup', async () => {
    await page.getByRole('heading', { name: 'Set up your practice Bar' }).waitFor({ timeout: 30000 })
    await page.getByLabel('Practice owner PIN').fill('456789')
    relaunchRequested = true
    await page.getByRole('button', { name: 'Create or resume practice Bar' }).click()
  })
  const original = owned
  await step('wait for Practice provisioning and exit', () => waitForSetupExit(page, original.pid))
  owned = await step('verify relaunched process', () => connectOwned(executable, token, port, { previousPid: original.pid, diagnostics }))
  await bounded(original.browser.close(), 2000, 'Previous CDP disconnect').catch(() => {})
  await step('confirm previous process stopped', () => waitStopped(original.pid))
  const resumed = await renderer(owned.browser)
  await step('sign in as Practice owner', async () => {
    const status = await bounded(resumed.evaluate(() => window.api?.barLocal?.getStatus?.()), 5000, 'Practice status')
    assert.equal(status?.training, true, 'Refusing non-Practice workspace')
    await resumed.getByRole('radio', { name: 'Staff sign-in' }).waitFor({ timeout: 20000 })
    await resumed.getByRole('radio', { name: 'Staff sign-in' }).click()
    await resumed.getByTestId('login-staff-name-input').fill('Practice owner')
    await resumed.getByTestId('login-password-input').fill('456789')
    await resumed.getByTestId('login-submit-button').click()
    try {
      await resumed.waitForFunction(async () => (await window.api?.barLocal?.getStatus?.())?.session_active === true,
        null, { timeout: 20000, polling: 500 })
    } catch {
      throw Error(`Practice sign-in was not confirmed. ${await loginFailureDetails(resumed)}`)
    }
    await resumed.getByRole('button', { name: 'Reset practice' }).waitFor({ timeout: 15000 })
    await resumed.getByRole('radio', { name: 'Staff sign-in' }).waitFor({ state: 'hidden', timeout: 15000 })
  })
  const assertTraining = async label => {
    const status = await bounded(resumed.evaluate(() => window.api?.barLocal?.getStatus?.()), 5000, `Practice status ${label}`)
    assert.equal(status?.training, true, `Refusing non-Practice workspace at ${label}`)
  }
  const openCommand = async (query, resultName) => {
    await assertTraining(`before ${resultName}`)
    await resumed.getByRole('button', { name: 'Search bar workspaces and actions' }).click()
    const dialog = resumed.getByRole('dialog', { name: 'Search Tsa Bonno Restaurant and Bar POS' })
    await dialog.getByLabel('Search commands').fill(query)
    await dialog.getByRole('option', { name: new RegExp(resultName, 'i') }).click()
    await assertTraining(`after ${resultName}`)
  }
  const visibleUiSummary = async () => bounded(resumed.evaluate(() => ({
    route: location.hash,
    headings: [...document.querySelectorAll('h1,h2,h3')].filter(node => {
      const rect = node.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    }).map(node => (node.textContent || '').trim()).filter(Boolean).slice(0, 16),
    notices: [...document.querySelectorAll('[role="alert"],[role="status"]')].filter(node => {
      const rect = node.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    }).map(node => (node.textContent || '').trim()).filter(Boolean).slice(0, 12),
    buttons: [...document.querySelectorAll('button')].filter(node => {
      const rect = node.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    }).map(node => (node.getAttribute('aria-label') || node.textContent || '').trim()).filter(Boolean).slice(0, 20)
  })), 3000, 'Visible Practice UI diagnostics').then(value => JSON.stringify(value)
    .replace(/[a-f0-9]{32,}/gi, '[redacted]')
    .replace(/(password|secret|token|authorization|pin)\s*[:=]\s*\S+/gi, '$1=[redacted]')
    .slice(0, 1800)).catch(() => 'Visible Practice UI diagnostics unavailable.')

  await step('create a saleable Practice test product', async () => {
    await openCommand('Menu and availability', 'Menu and availability')
    const managerDialog = resumed.getByRole('dialog', { name: /Enter manager PIN/i })
    if (await managerDialog.count()) {
      await managerDialog.getByRole('textbox', { name: 'Manager PIN' }).fill('456789')
      await managerDialog.getByRole('button', { name: 'Unlock Manage' }).click()
    }
    const addProduct = resumed.getByRole('button', { name: 'Add product' })
    await addProduct.waitFor({ timeout: 20000 })
    await addProduct.click()
    const productDialog = resumed.getByRole('dialog', { name: 'Add a product' })
    await productDialog.getByLabel('Product name').fill('Practice Gate Test Drink')
    await productDialog.getByRole('spinbutton', { name: 'Selling price (BWP)', exact: true }).fill('1.00')
    await productDialog.getByLabel('Stock source').selectOption('none')
    await assertTraining('before saving the Practice product')
    await productDialog.getByRole('button', { name: 'Save product' }).click()
    await productDialog.waitFor({ state: 'hidden', timeout: 20000 })
    await assertTraining('after saving the Practice product')
  })

  await step('open the shared Practice drawer', async () => {
    await openCommand('Settings and devices', 'Management.*Settings and devices')
    const cashModel = resumed.getByLabel('Cash handling model')
    await cashModel.waitFor({ timeout: 20000 })
    const initialCashModel = await cashModel.inputValue()
    assert.ok(['personal_bank', 'shared_drawer'].includes(initialCashModel), 'Practice outlet cash model must be verified')
    console.log(`Practice outlet cash model before drawer test: ${initialCashModel}`)
    if (initialCashModel !== 'shared_drawer') {
      await cashModel.selectOption('shared_drawer')
      await assertTraining('before saving shared Practice drawer setup')
      await resumed.getByRole('button', { name: 'Save cash handling' }).click()
      await resumed.getByText(/Current model: One shared drawer/).waitFor({ timeout: 20000 })
    }
    assert.equal(await cashModel.inputValue(), 'shared_drawer')
    await assertTraining('after configuring the shared Practice drawer')
    await openCommand('Staff shift close', 'Team.*Staff shift close')
    try {
      await resumed.waitForFunction(() => location.hash === '#/hpos/shift-close', null, { timeout: 10000 })
      await resumed.getByRole('heading', { name: 'Drawer not opened' }).waitFor({ timeout: 20000 })
    } catch (error) {
      throw Error(`Team Staff shift close did not show its shared drawer prompt (${error.message}). ${await visibleUiSummary()}`)
    }
    await resumed.getByRole('spinbutton', { name: 'Starting change counted' }).fill('100.00')
    await assertTraining('before opening the Practice drawer')
    await resumed.getByRole('button', { name: 'Open drawer' }).click()
    await resumed.getByRole('heading', { name: /Drawer ·/ }).waitFor({ timeout: 20000 })
    await assertTraining('after opening the Practice drawer')
  })

  await step('clock the Practice owner in', async () => {
    await resumed.getByRole('link', { name: 'Open Team and attendance' }).click()
    await resumed.getByRole('heading', { name: 'Bar shift board' }).waitFor({ timeout: 20000 })
    await resumed.getByLabel('Staff member').selectOption({ label: 'Practice owner' })
    await resumed.getByLabel('Staff attendance PIN').fill('456789')
    await assertTraining('before Practice clock-in')
    await resumed.getByRole('button', { name: 'Clock in' }).click()
    await resumed.getByText(/1 people currently accountable/).waitFor({ timeout: 20000 })
    await assertTraining('after Practice clock-in')
  })

  await step('unlock the Practice Till and start the shift', async () => {
    await openCommand('Start a sale', 'Start a sale')
    await resumed.getByRole('button', { name: 'Unlock Till' }).click()
    const unlock = resumed.getByRole('dialog', { name: 'Who is taking this order?' })
    await unlock.getByRole('button', { name: /Practice owner/ }).click()
    for (const digit of '456789') await unlock.getByRole('button', { name: digit, exact: true }).click()
    await assertTraining('before Till operator PIN verification')
    await unlock.getByRole('button', { name: 'Unlock Till' }).click()
    await resumed.getByText(/is now serving on this till/).waitFor({ timeout: 20000 })
    await assertTraining('after Till operator PIN verification')
    if (await resumed.getByRole('button', { name: 'Start my till shift' }).count()) {
      await resumed.getByRole('button', { name: 'Start my till shift' }).click()
    }
    await resumed.getByText('Shift open', { exact: true }).waitFor({ timeout: 20000 })
    await assertTraining('after starting the Practice Till shift')
  })

  await step('record an actual Practice cash sale', async () => {
    await resumed.getByRole('button', { name: 'Add Practice Gate Test Drink to order' }).click()
    await resumed.getByRole('button', { name: 'Cash', exact: true }).click()
    await resumed.getByRole('button', { name: 'Exact', exact: true }).click()
    await assertTraining('before the Practice cash sale')
    await resumed.getByRole('button', { name: 'Take payment' }).click()
    await resumed.getByText('Payment recorded on this Bar’s local authority.', { exact: true }).waitFor({ timeout: 30000 })
    await assertTraining('after the Practice cash sale')
  })

  await step('record and inspect a shared drawer handover', async () => {
    await openCommand('Staff shift close', 'Team.*Staff shift close')
    await resumed.getByLabel('Handover count (changes nothing)').fill('101.00')
    await resumed.getByLabel('Operator Staff PIN').fill('456789')
    await assertTraining('before the Practice drawer handover count')
    await resumed.getByRole('button', { name: 'Record handover' }).click()
    await resumed.getByText(/Handover recorded\. This count changes no balances/).waitFor({ timeout: 20000 })
    await assertTraining('after the Practice drawer handover count')
    await resumed.getByRole('heading', { name: 'Staff shift close' }).waitFor()
    await resumed.getByText('Open', { exact: true }).waitFor()
  })
  complete = true
})
