const LOCAL_DESKTOP_UPDATE_MESSAGE = 'Local Bar update verification is unavailable in this workspace. Sign in to the saved local Bar and open Manage > System Health to check an approved offline package.'

/**
 * Fail-closed fallback for a local workspace without its registered update
 * runtime. The supported Bar runtime verifies and installs signed offline app
 * packages; signed local service packages remain a separate path.
 * @param {() => string} getVersion
 */
export function localDesktopUpdateState(getVersion) {
  return {
    phase: 'error', currentVersion: getVersion(), version: null, releaseName: '', releaseDate: '',
    releaseNotes: '', progress: null, error: LOCAL_DESKTOP_UPDATE_MESSAGE, availability: 'failed', message: LOCAL_DESKTOP_UPDATE_MESSAGE
  }
}

/**
 * Legacy fallback registration for a process that has no Bar-local runtime.
 * The normal desktop main process registers the signed offline application
 * update contract from `electronRuntime.js` instead.
 * @param {{ipcMain:{handle:(channel:string,listener:(...args:any[])=>unknown)=>unknown},getVersion:()=>string}} options
 */
export function registerLocalDesktopUpdateStatus({ ipcMain, getVersion }) {
  const message = LOCAL_DESKTOP_UPDATE_MESSAGE
  const state = () => localDesktopUpdateState(getVersion)
  ipcMain.handle('update:check', () => ({ success: false, code: 'UPDATE_RUNTIME_UNAVAILABLE', error: message, state: state() }))
  ipcMain.handle('update:download', () => ({ success: false, code: 'UPDATE_RUNTIME_UNAVAILABLE', error: message }))
  ipcMain.handle('update:install', () => ({ success: false, code: 'UPDATE_RUNTIME_UNAVAILABLE', error: message }))
  ipcMain.handle('update:getState', () => state())
}
