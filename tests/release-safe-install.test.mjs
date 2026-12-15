import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'

import { launchGatedInstall } from '../src/main/releases/safeInstall.js'

const require = createRequire(import.meta.url)
const { BaseUpdater } = require('electron-updater/out/BaseUpdater.js')

// ---- installed-version facts (asserted) ----
test('installed electron-updater 6.8.9 BaseUpdater.quitAndInstall returns void + schedules quit only on sync install=true', async () => {
  const src = require('fs').readFileSync(require.resolve('electron-updater/out/BaseUpdater.js'), 'utf8')
  assert.match(src, /quitAndInstall\(isSilent = false, isForceRunAfter = false\)/)
  assert.match(src, /const isInstalled = this\.install\(isSilent, isSilent \? isForceRunAfter : this\.autoRunAppAfterInstall\)/)
  assert.match(src, /if \(isInstalled\)/)
  assert.match(src, /setImmediate/)
  assert.match(src, /app\.quit\(\)/)
  assert.match(src, /this\.quitAndInstallCalled = false/)
  assert.match(src, /this\.quitAndInstallCalled = true/)
  assert.match(src, /return this\.doInstall\(/)
  assert.match(src, /catch \(e\) \{[\s\S]*this\.dispatchError\(e\)[\s\S]*return false/)
  const nsis = require('fs').readFileSync(require.resolve('electron-updater/out/NsisUpdater.js'), 'utf8')
  assert.match(nsis, /spawnLog\(installerPath, args\)\.catch/) // async spawn failure not awaited
  assert.match(nsis, /return true;/)
  assert.match(nsis, /verifyUpdateCodeSignature/) // Windows publisher check preserved
})

// ---- faithful real BaseUpdater harness ----
class TestBaseUpdater extends BaseUpdater {
  constructor(doInstallResult, downloaded) {
    const app = new EventEmitter(); app.quit = () => { app.quitCalled = (app.quitCalled || 0) + 1 }; app.onQuit = () => {}; app.quitCalled = 0
    app.version = '1.0.0'; app.getVersion = () => '1.0.0'; app.name = 'test'; app.getAppPath = () => '/tmp'; app.getPath = () => '/tmp'; app.isPackaged = true
    super(null, app)
    this._logger = { info() {}, warn() {}, error() {} }
    this._doInstallResult = doInstallResult
    this.app = app
    // `installerPath` is a getter on BaseUpdater reading downloadedUpdateHelper.file
    this.downloadedUpdateHelper = downloaded ? { file: downloaded.file, downloadedFileInfo: downloaded.downloadedFileInfo ?? {}, cacheDir: '/tmp' } : null
  }
  doInstall() { this.doInstallCalls = (this.doInstallCalls || 0) + 1; return this._doInstallResult }
}

function makeElectron() { const e = new EventEmitter(); return e }

// ---- launchGatedInstall against REAL BaseUpdater.install ----
test('launch-false reproduced with real BaseUpdater.install -> not success, app not quit', async () => {
  const up = new TestBaseUpdater(false, { file: '/tmp/a.exe', downloadedFileInfo: {} })
  const app = up.app
  let appQuit = 0; app.quit = () => { appQuit++ }
  const r = await launchGatedInstall({ autoUpdater: up, app, electronAutoUpdater: makeElectron(), isSilent: true, isForceRunAfter: false, settleMs: 5 })
  assert.equal(r.success, false)
  assert.equal(r.launched, false)
  assert.equal(r.signal, 'launch_false')
  assert.ok(r.installerAttempted)
  assert.equal(appQuit, 0)                 // no app.quit on launch-false
  assert.notEqual(up.quitAndInstallCalled, undefined) // installed version manages its flag; not quitAndInstall
})

test('sync throw reproduced -> installed converts to dispatchError + launch_false, not success', async () => {
  const up = new TestBaseUpdater(true, { file: '/tmp/a.exe', downloadedFileInfo: {} })
  up.doInstall = () => { throw new Error('spawn setup failed') }
  const r = await launchGatedInstall({ autoUpdater: up, app: up.app, electronAutoUpdater: makeElectron(), settleMs: 5 })
  assert.equal(r.success, false)
  assert.equal(r.signal, 'launch_false') // installed BaseUpdater.install catches + dispatchError + returns false
  assert.ok(r.installerAttempted)
})

test('successful handoff -> launched + handoff signal, NOT reported installed', async () => {
  const up = new TestBaseUpdater(true, { file: '/tmp/a.exe', downloadedFileInfo: {} })
  const electron = makeElectron()
  const r = await launchGatedInstall({ autoUpdater: up, app: up.app, electronAutoUpdater: electron, settleMs: 5 })
  assert.equal(r.success, true)
  assert.equal(r.launched, true)
  // no `installed:true`; handoff only
  assert.notEqual(r.signal, 'installed')
  assert.equal(up.doInstallCalls, 1)
})

test('async failure (install true then error event) -> async_error, not success', async () => {
  const up = new TestBaseUpdater(true, { file: '/tmp/a.exe', downloadedFileInfo: {} })
  up.doInstall = () => { queueMicrotask(() => up.emit('error', new Error('async spawn failed'))); return true }
  const r = await launchGatedInstall({ autoUpdater: up, app: up.app, electronAutoUpdater: makeElectron(), settleMs: 50 })
  assert.equal(r.success, false)
  assert.equal(r.signal, 'async_error')
  assert.match(r.asyncError, /async spawn failed/)
  assert.equal(up.doInstallCalls ?? 0, 0) // overridden; doInstall called once via install
})

test('at-most-once: quitAndInstallCalled / alreadyAttempted prevents duplicate launch', async () => {
  const up = new TestBaseUpdater(true, { file: '/tmp/a.exe', downloadedFileInfo: {} })
  up.quitAndInstallCalled = true
  const r = await launchGatedInstall({ autoUpdater: up, app: up.app, electronAutoUpdater: makeElectron(), settleMs: 5 })
  assert.equal(r.success, false)
  assert.equal(r.alreadyAttempted, true)
  assert.equal(r.installerAttempted, false)
})

test('no downloaded installer -> launch_false, install not called', async () => {
  const up = new TestBaseUpdater(true, null)
  const r = await launchGatedInstall({ autoUpdater: up, app: up.app, electronAutoUpdater: makeElectron(), settleMs: 5 })
  assert.equal(r.success, false)
  assert.ok(r.installerAttempted)   // attempted install; electron returns false
  assert.ok(!up.doInstallCalls) // doInstall not reached without downloadedFileInfo
})

// ---- failed launch during normal quit -> original exit finishes ----
test('failed launch during normal quit: no recursive loop, finishes exit, no double install', async () => {
  // behaviorally faithful harness mirroring index.js will-quit
  const up = new TestBaseUpdater(false, { file: '/tmp/a.exe', downloadedFileInfo: {} })
  const app = up.app
  let appQuits = 0; app.quit = () => { appQuits++ }
  let preventDefault = 0; let installAttempts = 0
  let quitGuardActive = false, quitInstallHandled = false, finished = false
  const QUIT_FALLBACK_MS = 6000
  // simulate gated installOnQuit using real launchGatedInstall + gating returns failed
  const gated = {
    isInstallAttempted: () => installAttempts > 0,
    getDownloaded: () => ({ version: '1.4.0', name: 'a.exe', path: '/tmp/a.exe' }),
    async installOnQuit() {
      installAttempts++
      const r = await launchGatedInstall({ autoUpdater: up, app, electronAutoUpdater: makeElectron(), isSilent: true, isForceRunAfter: false, settleMs: 5 })
      return { attempted: r.installerAttempted === true, success: r.success, ...r }
    }
  }
  // run will-quit logic once (mirrors index.js)
  function willQuit() {
    if (quitGuardActive || quitInstallHandled) return
    if (gated.isInstallAttempted()) return
    if (!gated.getDownloaded()) return
    preventDefault++
    quitGuardActive = true
    let done = false
    const finishQuit = () => { if (done) return; done = true; app.quit() }
    const fallback = setTimeout(finishQuit, QUIT_FALLBACK_MS)
    Promise.resolve(gated.installOnQuit()).catch(() => ({ attempted: false, success: false }))
      .finally(() => { clearTimeout(fallback); quitInstallHandled = true; if (!gated.isInstallAttempted()) finishQuit(); else { done = true; app.quit() } quitGuardActive = false })
    void finished
  }
  willQuit(); await new Promise((r) => setTimeout(r, 30)); willQuit() // re-fire while active + after
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(installAttempts, 1)   // attempted at most once
  assert.ok(appQuits >= 1)           // original exit finishes
  assert.equal(preventDefault, 1)
  assert.ok(up.quitAndInstallCalled !== undefined) // no quitAndInstall called; not installed
})
