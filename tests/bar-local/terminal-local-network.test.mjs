import test from 'node:test'
import assert from 'node:assert/strict'
import { isLocalTerminalBridgeUrl, sendPaymentTerminalTotal, sendRawEscPos } from '../../src/main/hardware/posHardwareAdapter.js'
import { registerLocalBarModeDetector } from '../../src/main/barNetworkPolicy.js'
import { isLocalHardwareTarget } from '../../src/shared/localHardwareNetwork.js'
import { sendRawEscPos as legacyPrint, sendPaymentTerminalTotal as legacyPayment,
  setLegacyLocalHardwarePolicy } from '../../legacy-pos/src/main/hardware/posHardwareAdapter.js'

test('local terminal bridges require literal private or loopback addresses', () => {
  for (const url of ['http://127.0.0.1:8000', 'https://10.2.3.4', 'http://172.16.1.2',
    'http://172.31.255.1', 'http://192.168.1.4', 'http://[::1]:8000', 'http://[fd00::1]']) {
    assert.equal(isLocalTerminalBridgeUrl(url), true, url)
  }
  for (const url of ['https://example.com', 'http://terminal.local', 'http://172.32.0.1',
    'http://192.168.1.1@example.com', 'http://user@127.0.0.1', 'file:///tmp/bridge', 'not a URL']) {
    assert.equal(isLocalTerminalBridgeUrl(url), false, url)
  }
})

test('commissioned Bar refuses public terminal dispatch before fetch and rejects local redirects', async () => {
  const unregister = registerLocalBarModeDetector(() => true)
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options })
    throw new Error('fixture redirect refused')
  }
  try {
    const settings = { payment_terminal_mode: 'local_bridge', payment_terminal_provider: 'fixture',
      payment_terminal_bridge_url: 'https://example.com/charge' }
    const refused = await sendPaymentTerminalTotal(settings, { amount: 10, test: true })
    assert.equal(refused.not_charged_local_bridge_required, true)
    assert.equal(calls.length, 0)
    const local = await sendPaymentTerminalTotal({ ...settings, payment_terminal_bridge_url: 'http://127.0.0.1:8000/charge' }, { amount: 10, test: true })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].options.redirect, 'error')
    assert.equal(local.success, false)
  } finally {
    globalThis.fetch = originalFetch
    unregister()
  }
})

test('commissioned Bar refuses public printer and network share destinations before opening a socket', async () => {
  const unregister = registerLocalBarModeDetector(() => true)
  try {
    for (const settings of [
      { escpos_connection_type: 'network', escpos_network_host: 'example.com' },
      { escpos_connection_type: 'network', escpos_network_host: '8.8.8.8' },
      { escpos_connection_type: 'share', escpos_printer_path: '\\\\public.example\\printer' }
    ]) {
      const result = await sendRawEscPos({ ...settings, escpos_enabled: true }, Buffer.from('fixture'))
      assert.equal(result.success, false)
      assert.match(result.error, /local printer address/)
    }
  } finally { unregister() }
})

test('Legacy local peripherals use the same address restrictions', async () => {
  assert.equal(isLocalHardwareTarget({ type: 'path', path: '\\\\?\\UNC\\public.example\\printer' }), false)
  assert.equal(isLocalHardwareTarget({ type: 'path', path: '\\\\.\\COM1' }), true)
  setLegacyLocalHardwarePolicy(() => true)
  const result = await legacyPrint({ escpos_enabled: true, escpos_connection_type: 'network', escpos_network_host: 'example.com' }, Buffer.from('fixture'))
  assert.equal(result.success, false)
  const payment = await legacyPayment({ payment_terminal_mode: 'local_bridge', payment_terminal_provider: 'fixture',
    payment_terminal_bridge_url: 'https://example.com' }, { amount: 10, test: true })
  assert.equal(payment.not_charged_local_bridge_required, true)
})
