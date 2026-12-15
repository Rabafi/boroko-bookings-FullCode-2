// @ts-check
/**
 * Installed electron-updater 6.8.9 launch semantics, isolated + made safe.
 *
 * What the installed version ACTUALLY does (verified against node_modules
 * electron-updater 6.8.9 BaseUpdater.js + NsisUpdater.js):
 *
 *   BaseUpdater.quitAndInstall(isSilent, isForceRunAfter): VOID
 *     const isInstalled = this.install(...)
 *     if (isInstalled) setImmediate(() => { electron.autoUpdater.emit('before-quit-for-update'); app.quit(); })
 *     else this.quitAndInstallCalled = false
 *     // NO throw, NO return value, NO success/async callback.
 *
 *   BaseUpdater.install(isSilent, isForceRunAfter): boolean
 *     false if quitAndInstallCalled already; false if no installer/downloadedFileInfo;
 *     sets quitAndInstallCalled=true BEFORE attempting;
 *     returns doInstall(...) inside try; on sync throw dispatchError(e) + return false;
 *     on doInstall returning false returns false.
 *
 *   NsisUpdater.doInstall(): boolean
 *     returns false if no installerPath;
 *     spawnLog(installer, args).catch(e => { ...elevate/openPath/dispatchError... })   // ASYNC, not awaited
 *     returns true SYNCHRONOUSLY regardless of async spawn outcome.
 *
 *   BaseUpdater spawnLog(): Promise<boolean> resolves true when `p.pid !== undefined`
 *     BUT it also rejects on async spawn 'error'; spawnLog resolves first, so the
 *     rejection cannot be observed by the caller. The only async signal available
 *     is `dispatchError(e)` -> emits 'error' on the updater (in some paths), and
 *     `electron.autoUpdater.emit('before-quit-for-update')` on scheduled handoff.
 *
 * Conclusion: a void return / absence of exception is NOT proof of installer
 * launch or installation. The sync `install()` boolean IS a supported signal for
 * "electron-updater attempted handoff", NOT proof the installer process started
 * successfully, NOT proof installation completed. There is NO installed
 * async-success callback. We therefore:
 *   - call `install()` directly (not blind `quitAndInstall`),
 *   - read its synchronous boolean (`launch_false` when false),
 *   - observe `error` events + a bounded settle window for async `dispatchError`,
 *   - NOT report `installed`, only `launched/handoff`, and surface async error,
 *   - bound everything so app exit can't hang, install at most once, no recursion.
 */
export const SAFE_INSTALL_DEFAULTS = Object.freeze({ settleMs: 250, timeoutMs: 4000 })

/**
 * @param {{
 *   autoUpdater:any, app?:any, electronAutoUpdater?:any,
 *   isSilent?:boolean, isForceRunAfter?:boolean,
 *   settleMs?:number, timeoutMs?:number, logger?:any,
 * }} opts
 * @returns {Promise<{ launched:boolean, success:boolean, alreadyAttempted?:boolean, syncInstalled?:boolean, asyncError?:string|null, syncError?:string|null, signal?:string, installerAttempted?:boolean }>}
 */
export async function launchGatedInstall(opts) {
  const { autoUpdater, app, electronAutoUpdater, logger = console } = opts
  const isSilent = opts.isSilent !== false
  const isForceRunAfter = opts.isForceRunAfter === true
  const settleMs = clamp(opts.settleMs ?? SAFE_INSTALL_DEFAULTS.settleMs, 0, 30000)
  const timeoutMs = clamp(opts.timeoutMs ?? SAFE_INSTALL_DEFAULTS.timeoutMs, 1, 120000)

  /** @type {(e?:any)=>void} */
  let onAsyncError = () => {}
  /** @type {Promise<void>} */
  const asyncError = new Promise((resolve) => { onAsyncError = resolve })

  let asyncErr = null
  let scheduledHandoff = false
  const errorListener = (err) => { asyncErr = err?.message || String(err); onAsyncError() }
  const handoffListener = () => { scheduledHandoff = true }
  // dispatchError emits 'error' on the updater; electron-updater schedules handoff on electron.autoUpdater
  try { autoUpdater.on?.('error', errorListener) } catch {}
  try { electronAutoUpdater?.on?.('before-quit-for-update', handoffListener) } catch {}

  let syncInstalled = false
  let syncError = null
  let installerAttempted = false
  /** @type {ReturnType<typeof setTimeout>|null} */
  let timer = null

  try {
    // at-most-once at the electron-updater level too
    if (autoUpdater.quitAndInstallCalled === true) {
      return { launched: false, success: false, alreadyAttempted: true, installerAttempted: false, signal: 'already_attempted' }
    }
    installerAttempted = true
    // `install` (sync) is the supported signal; do NOT call quitAndInstall blindly.
    syncInstalled = autoUpdater.install(isSilent, isForceRunAfter) === true
  } catch (err) {
    syncError = err?.message || String(err)
    try { logger.warn?.('[Updater] installer launch threw', syncError) } catch {}
  }

  if (!syncInstalled) {
    // launch reported false / threw: do NOT report success, do NOT quit-for-update
    // reset electron-updater's flag (quitAndInstall would) so a re-validated retry can launch once
    try { autoUpdater.quitAndInstallCalled = false } catch {}
    removeListener(autoUpdater, 'error', errorListener)
    removeListener(electronAutoUpdater, 'before-quit-for-update', handoffListener)
    return { launched: false, success: false, syncInstalled, syncError, asyncError: asyncErr ?? null, installerAttempted, signal: syncError ? 'sync_throw' : 'launch_false' }
  }

  // sync handoff ok. bounded settle for async `dispatchError` + bounded hard timeout.
  await new Promise((resolve) => {
    let settled = false
    const finish = () => { if (!settled) { settled = true; if (timer) clearTimeout(timer); resolve() } }
    // settle quickly, but a dispatchError within the window flips asyncErr
    const settle = setTimeout(finish, settleMs)
    // hard bound
    timer = setTimeout(finish, timeoutMs)
    // resolve early if async error arrives
    asyncError.then(() => { clearTimeout(settle); finish() })
  })

  removeListener(autoUpdater, 'error', errorListener)
  removeListener(electronAutoUpdater, 'before-quit-for-update', handoffListener)

  if (asyncErr) {
    return { launched: true, success: false, syncInstalled: true, asyncError: asyncErr, installerAttempted, signal: 'async_error' }
  }
  // NOT "installed". electron-updater does not confirm installation; report handoff only.
  return { launched: true, success: true, syncInstalled: true, asyncError: null, installerAttempted, signal: scheduledHandoff ? 'before_quit_for_update' : 'sync_installed', ...(app ? {} : {}) }
}

/** @param {number} n @param {number} lo @param {number} hi */
function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, Number.isFinite(n) ? n : lo)) }

/** @param {any} emitter @param {string} event @param {Function} fn */
function removeListener(emitter, event, fn) { try { (emitter.off || emitter.removeListener)?.call(emitter, event, fn) } catch {} }
