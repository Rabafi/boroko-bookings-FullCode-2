import test from 'node:test'
import assert from 'node:assert/strict'
import { registerLocalDesktopUpdateStatus } from '../../src/main/bar-local/desktopUpdateStatus.js'

function dispatchFixture(getVersion = () => '1.2.3') {
  const handlers = new Map()
  const updater = { checks: 0, downloads: 0, installs: 0 }
  registerLocalDesktopUpdateStatus({ ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) }, getVersion })
  return { handlers, updater }
}

test('update IPC fallback fails closed when the authenticated Bar update runtime is unavailable', async () => {
  const { handlers, updater } = dispatchFixture()
  const check = await handlers.get('update:check')()
  const download = await handlers.get('update:download')()
  const install = await handlers.get('update:install')()
  const state = handlers.get('update:getState')()
  assert.equal(check.success, false)
  assert.equal(check.code, 'UPDATE_RUNTIME_UNAVAILABLE')
  assert.equal(check.state.availability, 'failed')
  assert.equal(check.state.currentVersion, '1.2.3')
  assert.equal(check.state.version, null)
  assert.match(check.error, /Sign in to the saved local Bar/)
  assert.equal(download.code, 'UPDATE_RUNTIME_UNAVAILABLE')
  assert.equal(install.code, 'UPDATE_RUNTIME_UNAVAILABLE')
  assert.equal(state.phase, 'error')
  assert.equal(state.availability, 'failed')
  assert.match(state.error, /Sign in to the saved local Bar/)
  assert.equal(updater.checks + updater.downloads + updater.installs, 0)
})

test('local update status surfaces runtime version-provider failures instead of claiming a successful check', () => {
  const { handlers } = dispatchFixture(() => { throw new Error('Version unavailable') })
  assert.throws(() => handlers.get('update:getState')(), /Version unavailable/)
  assert.throws(() => handlers.get('update:check')(), /Version unavailable/)
})
