import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createServer } from 'node:net'
import { spawn } from 'node:child_process'
import { chromium } from 'playwright'

// Opt-in only. Every launch gets a fresh profile and no inherited service credentials.
const executablePath = process.env.BAR_PACKAGED_EXE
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

test('packaged Bar starts isolated and exposes practice setup and guarded reset', {
  skip: !executablePath, timeout: 150000
}, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'bar-packaged-ui-'))
  const env = {}
  const allowed = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|COMSPEC|PROCESSOR_ARCHITECTURE|PROGRAMFILES(?:\(X86\))?|COMMONPROGRAMFILES)$/i
  for (const [key, value] of Object.entries(process.env)) if (allowed.test(key)) env[key] = value
  env.BOROKO_TEST_USER_DATA_DIR = root
  t.after(() => rm(root, { recursive: true, force: true }))
  const launch = async (args) => {
    const port = await unusedPort()
    const child = spawn(executablePath, [
      '--disable-gpu', '--disable-gpu-compositing', '--disable-gpu-sandbox',
      '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + port,
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost', ...args
    ], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', data => { output = (output + data).slice(-3000) })
    child.stderr.on('data', data => { output = (output + data).slice(-3000) })
    let browser
    for (let attempt = 0; attempt < 40 && child.exitCode === null; attempt++) {
      try { browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { timeout: 1000 }); break }
      catch { await new Promise(resolve => setTimeout(resolve, 500)) }
    }
    const close = async () => {
      if (browser) {
        try { const session = await browser.newBrowserCDPSession(); await session.send('Browser.close') } catch {}
        await browser.close().catch(() => {})
      }
      if (child.exitCode === null) {
        await Promise.race([new Promise(resolve => child.once('exit', resolve)), new Promise(resolve => setTimeout(resolve, 3000))])
        if (child.exitCode === null) child.kill()
      }
    }
    if (!browser) { await close(); throw Error('Packaged CDP unavailable. ' + output) }
    const context = browser.contexts()[0]
    let page
    for (let attempt = 0; attempt < 60; attempt++) {
      page = context.pages().find(candidate => !candidate.isClosed() && candidate.url().includes('renderer/index.html'))
      if (page) break
      if (child.exitCode !== null) break
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    if (!page) { await close(); throw Error('Packaged renderer unavailable. ' + output) }
    return { page, close }
  }
  const basic = await launch([])
  try {
    await basic.page.getByText(/choose (a |your )?(business|workspace)|welcome|select (a |your )?business/i).first().waitFor({ timeout: 30000 })
    console.log('Isolated packaged welcome:', (await basic.page.locator('body').innerText()).slice(0, 1200))
  } finally { await basic.close() }
  const practice = await launch(['--bar-training'])
  try {
    const page = practice.page
    await page.getByRole('heading', { name: 'Set up your practice Bar' }).waitFor({ timeout: 30000 })
    assert.match(await page.getByRole('status').innerText(), /No live money, stock or cloud sync/)
    await page.getByRole('button', { name: 'Reset practice' }).click()
    const confirm = page.getByRole('button', { name: 'Confirm reset' })
    assert.equal(await confirm.isDisabled(), true)
    await page.getByLabel('Type RESET_TRAINING to confirm practice reset').fill('RESET_LIVE')
    assert.equal(await confirm.isDisabled(), true)
    await page.getByRole('button', { name: 'Cancel' }).click()
    await page.getByLabel('Practice owner PIN').fill('456789')
    assert.equal(await page.getByRole('button', { name: 'Create or resume practice Bar' }).isEnabled(), true)
  } finally { await practice.close() }
})
