import test from 'node:test'
import assert from 'node:assert/strict'
import { createPublicBarRecoveryClient } from '../../src/main/bar-local/client.js'

test('direct public recovery refuses before any fetch', async () => {
  const original = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => { calls++; throw new Error('Unexpected network request') }
  try {
    const client = createPublicBarRecoveryClient()
    await assert.rejects(() => client.signIn('owner@example.invalid', 'fixture-password'), { code: 'NETWORK_POLICY' })
    await assert.rejects(() => client.signUp('owner@example.invalid', 'fixture-password'), { code: 'NETWORK_POLICY' })
    assert.equal(calls, 0)
  } finally { globalThis.fetch = original }
})
