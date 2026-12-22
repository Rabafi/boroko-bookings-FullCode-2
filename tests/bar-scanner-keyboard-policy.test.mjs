import test from 'node:test'
import assert from 'node:assert/strict'
import { createBarcodeScannerDecoder } from '../src/shared/barcodeScanner.js'
import { passScannerKeyToPage } from '../src/renderer/src/components/hospitality-pos/bar-local/scannerKeyboardPolicy.js'

function feed(keys) {
  const decoder = createBarcodeScannerDecoder()
  const passed = [], results = []
  for (const [index, event] of keys.entries()) {
    if (passScannerKeyToPage(event, decoder.getBuffer().length, decoder.getOptions().minLength)) {
      passed.push(event.key)
      decoder.reset()
    } else {
      const result = decoder.consumeKey({ ...event, timeStamp: index * 5 })
      if (result.type === 'completed') results.push(result.result)
    }
  }
  return { passed, results, buffer: decoder.getBuffer() }
}

test('focused controls retain Space, Enter, Tab and the search shortcut', () => {
  assert.deepEqual(feed([{ key: ' ' }, { key: 'Enter' }, { key: 'Tab' }, { key: '/' }]),
    { passed: [' ', 'Enter', 'Tab', '/'], results: [], buffer: '' })
  assert.deepEqual(feed([{ key: 'a' }, { key: 'Tab' }]), { passed: ['Tab'], results: [], buffer: '' })
})

test('short input and keyboard shortcuts cannot leak into a later scan', () => {
  const result = feed([{ key: '1' }, { key: '2' }, { key: 'c', ctrlKey: true },
    ...[...'00012345'].map(key => ({ key })), { key: 'Enter' }])
  assert.deepEqual(result.passed, ['c'])
  assert.equal(result.results.length, 1)
  assert.equal(result.results[0].barcode, '00012345')
})

test('wedge scans still complete with Enter or Tab and shifted characters', () => {
  assert.equal(passScannerKeyToPage({ key: '/' }, 0, 4, '/'), false, 'configured slash prefix remains scannable')
  for (const terminator of ['Enter', 'Tab']) {
    const result = feed([...['A', 'B', '1', '2'].map(key => ({ key, shiftKey: /[A-Z]/.test(key) })), { key: terminator }])
    assert.deepEqual(result.passed, [])
    assert.equal(result.results[0].barcode, 'AB12')
    assert.equal(result.results[0].terminator, terminator)
  }
})
