import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { inspectGlobalListeners } from './helpers/reviewed-till-listeners.mjs'
import { createBarcodeScannerDecoder, isScannerEditableTarget } from '../src/shared/barcodeScanner.js'
import { passScannerKeyToPage } from '../src/renderer/src/components/hospitality-pos/bar-local/scannerKeyboardPolicy.js'

const file = 'src/renderer/src/components/hospitality-pos/HposTerminal.jsx'
const effects = inspectGlobalListeners(fs.readFileSync(file, 'utf8'), file)

// Execute only the reviewed effect with an isolated event target. This tests
// registration, handler behavior and cleanup without mounting the POS shell.
function mountEffect(callback, overrides = {}) {
  const registrations = new Map()
  const window = {
    addEventListener: (name, fn, capture = false) => registrations.set(`${name}:${capture}`, fn),
    removeEventListener: (name, fn, capture = false) => {
      const key = `${name}:${capture}`
      if (registrations.get(key) === fn) registrations.delete(key)
    },
    setTimeout: () => 1, clearTimeout: () => {}
  }
  const completed = []
  const scope = {
    useEffect: fn => fn(), window, document: { activeElement: null }, Boolean, Date, Math,
    barcodeDecoderRef: { current: createBarcodeScannerDecoder() }, scannerIdleTimerRef: { current: null },
    scannerSettings: { barcode_scanner_enabled: true }, searchRef: { current: {} },
    isScannerEditableTarget, passScannerKeyToPage, handleCompletedScan: result => completed.push(result),
    cart: [], setShowPayment: value => completed.push(['payment', value]),
    setSearch: value => completed.push(['search', value]), setShowSearchKeyboard: value => completed.push(['keyboard', value]),
    setShowShiftStart: value => completed.push(['shift', value]), setModifierLineId: value => completed.push(['modifier', value]),
    ...overrides
  }
  const effect = effects.find(item => item.event === 'keydown' && item.callback === callback)
  assert.ok(effect)
  // The effect is parsed from our own source. Missing dependency-array values
  // are immaterial to this one synchronous invocation.
  const context = new Proxy(scope, { has: () => true, get: (target, key) => key === Symbol.unscopables ? undefined : target[key] })
  const cleanup = Function('scope', `with (scope) { return (${effect.effectText}) }`)(context)
  const send = (key, extra = {}, capture = false) => {
    const event = { key, target: {}, timeStamp: 100, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true }, stopPropagation() { this.stopped = true }, ...extra }
    registrations.get(`keydown:${capture}`)?.(event)
    return event
  }
  return { scope, completed, send, cleanup, registrations }
}

test('terminal scanner leaves controls and shortcuts alone while completing a wedge scan', () => {
  const h = mountEffect('onKeyDown')
  for (const key of [' ', 'Enter', 'Tab', '/']) assert.equal(h.send(key, {}, true).defaultPrevented, false)
  assert.equal(h.send('c', { ctrlKey: true }, true).defaultPrevented, false)
  for (const [i, key] of [...'AB12'].entries()) h.send(key, { timeStamp: 200 + i * 5 }, true)
  assert.equal(h.send('Enter', { timeStamp: 225 }, true).defaultPrevented, true)
  assert.equal(h.completed[0].barcode, 'AB12')
  h.scope.showPayment = true
  assert.equal(h.send('1', {}, true).defaultPrevented, false)
  h.cleanup()
  assert.equal(h.registrations.size, 0)
})

test('terminal shortcuts respect consumed events and blocking overlays', () => {
  const h = mountEffect('handler', { cart: [{}] })
  h.send('F2', { defaultPrevented: true })
  h.scope.showSearchKeyboard = true
  h.send('Escape')
  assert.deepEqual(h.completed, [['keyboard', false]])
  h.scope.showSearchKeyboard = false
  h.scope.pendingConfirm = {}
  h.send('F2')
  assert.deepEqual(h.completed, [['keyboard', false]])
  h.scope.pendingConfirm = null
  assert.equal(h.send('F2').defaultPrevented, true)
  assert.deepEqual(h.completed.at(-1), ['payment', true])
  h.cleanup()
  assert.equal(h.registrations.size, 0)
})
