import test from 'node:test'
import assert from 'node:assert/strict'
import { createLocalBarDeviceDiagnostics } from '../../src/main/bar-local/deviceDiagnostics.js'

const status = { authority_mode: 'bar_local', session_active: true, session: {
  business_id: 'business', outlet_id: 'outlet', device_id: 'device',
  staff: { staff_id: 'staff', capabilities: ['settings.manage'] }
} }

function fixture() {
  const windows = []
  const timers = []
  class Window {
    constructor(options) { this.options = options; this.destroyed = false; windows.push(this) }
    isDestroyed() { return this.destroyed }
    destroy() { this.destroyed = true }
    async loadURL(url) { this.url = url }
    showInactive() { this.shown = true }
  }
  const screen = { getAllDisplays: () => [
    { id: 10, bounds: { x: 0, y: 0, width: 1200, height: 800 } },
    { id: 20, workArea: { x: -1000, y: 0, width: 1000, height: 700 } }
  ] }
  return { windows, timers, run: createLocalBarDeviceDiagnostics({
    BrowserWindow: Window, screen, localMode: 'bar_local', setTimer: (fn) => { timers.push(fn); return 0 }
  }) }
}

test('preview is nonfinancial and rejects unsupported actions and extra fields', async () => {
  const { run, windows } = fixture()
  for (const paperWidth of ['58mm', '80mm', 'A4']) {
    const result = await run(status, { kind: 'receipt-preview', paperWidth })
    assert.equal(result.paperWidth, paperWidth)
    assert.ok(result.lines.includes('NOT A SALE'))
  }
  await assert.rejects(run(status, { kind: 'receipt-preview', paperWidth: 'A3' }))
  await assert.rejects(run(status, { kind: 'receipt-preview', paperWidth: '80mm', openDrawer: true }))
  for (const kind of ['drawer', 'payment-terminal', 'print']) await assert.rejects(run(status, { kind }))
  assert.equal(windows.length, 0)
})

test('diagnostics require an active scoped local settings manager', async () => {
  const { run } = fixture()
  for (const invalid of [
    { ...status, authority_mode: 'cloud' }, { ...status, session_active: false },
    { ...status, session: { ...status.session, device_id: '' } },
    { ...status, session: { ...status.session, staff: { staff_id: 'staff', capabilities: [] } } }
  ]) await assert.rejects(run(invalid, { kind: 'receipt-preview', paperWidth: '80mm' }))
})

test('identify uses only a connected OS display and closes the temporary overlay', async () => {
  const { run, windows, timers } = fixture()
  await assert.rejects(run(status, { kind: 'identify-display', displayId: 'missing' }))
  await assert.rejects(run(status, { kind: 'identify-display', displayId: '20', html: 'unsafe' }))
  assert.deepEqual(await run(status, { kind: 'identify-display', displayId: '20' }),
    { success: true, kind: 'identify-display', displayId: '20' })
  assert.equal(windows[0].options.x, -680)
  assert.equal(windows[0].options.webPreferences.nodeIntegration, false)
  assert.equal(windows[0].shown, true)
  await run(status, { kind: 'identify-display', displayId: '10' })
  assert.equal(windows[0].destroyed, true)
  timers[1]()
  assert.equal(windows[1].destroyed, true)
})
