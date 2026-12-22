import test from 'node:test'
import assert from 'node:assert/strict'
import '../helpers/domain-test-setup.mjs'
import { registerLocalBarModeDetector } from '../../src/main/barNetworkPolicy.js'

globalThis.__TEST_VITE_ENV__.VITE_SUPABASE_URL = 'https://hosted.example.invalid'
const { checkOnline } = await import('../../src/main/domains/connectivity.js')
const { state } = await import('../../src/main/state.js')
const { BrowserWindow } = await import('electron')

test('connectivity never probes hosted services for local or unverified Bar authority', async () => {
  const originalFetch = globalThis.fetch
  const originalForce = process.env.BOROKO_TEST_FORCE_OFFLINE
  const originalOnline = state.isOnline
  const originalFailures = state.consecutiveConnectivityFailures
  const originalGetAllWindows = BrowserWindow.getAllWindows
  BrowserWindow.getAllWindows = () => []
  const calls = []
  globalThis.fetch = async (...args) => { calls.push(args); return { status: 200 } }
  delete process.env.BOROKO_TEST_FORCE_OFFLINE
  let detector = () => true
  let unregister = registerLocalBarModeDetector(detector)
  try {
    for (const mode of [() => true, () => null, () => { throw new Error('unavailable') }]) {
      unregister()
      unregister = registerLocalBarModeDetector(mode)
      state.isOnline = true
      assert.equal(await checkOnline(), false)
      assert.equal(calls.length, 0)
    }
    unregister()
    assert.equal(await checkOnline(), false, 'no registered detector is unverified')
    assert.equal(calls.length, 0)

    let checks = 0
    unregister = registerLocalBarModeDetector(() => ++checks === 1 ? false : true)
    await checkOnline()
    assert.equal(calls.length, 0, 'a workspace switch before transport is fenced')

    unregister()
    unregister = registerLocalBarModeDetector(() => false)
    assert.equal(await checkOnline(), true)
    assert.equal(calls.length, 1)
    assert.equal(calls[0][0], 'https://hosted.example.invalid/auth/v1/health')
    assert.equal(calls[0][1].method, 'GET')
    process.env.BOROKO_TEST_FORCE_OFFLINE = 'true'
    assert.equal(await checkOnline(), false)
    assert.equal(calls.length, 1)
  } finally {
    unregister()
    globalThis.fetch = originalFetch
    if (originalGetAllWindows === undefined) delete BrowserWindow.getAllWindows
    else BrowserWindow.getAllWindows = originalGetAllWindows
    if (originalForce === undefined) delete process.env.BOROKO_TEST_FORCE_OFFLINE
    else process.env.BOROKO_TEST_FORCE_OFFLINE = originalForce
    state.isOnline = originalOnline
    state.consecutiveConnectivityFailures = originalFailures
  }
})
