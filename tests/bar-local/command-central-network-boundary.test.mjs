import test from 'node:test'
import assert from 'node:assert/strict'
import { state } from '../../src/main/state.js'
import { registerLocalBarModeDetector, assertDirectHostedIntegrationAllowed } from '../../src/main/barNetworkPolicy.js'
import { readFileSync } from 'node:fs'
import { checkForReleases } from '../../src/main/domains/taskcenter.js'
import '../helpers/domain-test-setup.mjs'
const { getEffectiveFeatureFlags, getActivationHistory, getPendingUpgradeRequests, deactivateEnterpriseAddon } = await import('../../src/main/domains/commandCentral.js')

test('Command Central never uses hosted RPC for local or unknown Bar authority', async () => {
  const previous = { supabase: state.supabase, adminDb: state.adminDb }
  let calls = 0
  const db = { rpc: async () => { calls++; return { data: [], error: null } } }
  state.supabase = db
  state.adminDb = db
  let mode = true
  const unregister = registerLocalBarModeDetector(() => mode)
  try {
    for (const value of [true, null]) {
      mode = value
      for (const request of [() => getEffectiveFeatureFlags('business'), () => getActivationHistory('license'),
        () => getPendingUpgradeRequests('pending'), () => deactivateEnterpriseAddon('business', 'addon')]) {
        await assert.rejects(request(), { code: 'NETWORK_POLICY' })
      }
    }
    assert.equal(calls, 0)
    mode = false
    await getEffectiveFeatureFlags('hosted-fixture')
    assert.equal(calls, 1)
  } finally {
    unregister()
    state.supabase = previous.supabase
    state.adminDb = previous.adminDb
  }
})

test('direct release discovery refuses local or unknown authority before contacting a feed', async () => {
  let mode = true
  const unregister = registerLocalBarModeDetector(() => mode)
  try {
    for (const value of [true, null]) {
      mode = value
      const result = await checkForReleases('hospitality-pos')
      assert.equal(result.ok, false)
      assert.equal(result.code, 'NETWORK_POLICY')
    }
  } finally { unregister() }
})

test('external AI and guest email are gated before provider access on local Bar', () => {
  let mode = true
  const unregister = registerLocalBarModeDetector(() => mode)
  try {
    for (const value of [true, null]) {
      mode = value
      assert.throws(() => assertDirectHostedIntegrationAllowed('Provider'), { code:'NETWORK_POLICY' })
    }
    mode = false
    assert.doesNotThrow(() => assertDirectHostedIntegrationAllowed('Provider'))
  } finally { unregister() }
  const ai = readFileSync(new URL('../../src/main/ai/aiOrchestrator.js', import.meta.url),'utf8')
  const guest = readFileSync(new URL('../../src/main/domains/guestMessaging.js', import.meta.url),'utf8')
  assert.ok(ai.indexOf("assertDirectHostedIntegrationAllowed('External AI providers')") < ai.indexOf('const apiKey = readAiApiKey(db)'))
  assert.ok(guest.indexOf("assertDirectHostedIntegrationAllowed('Guest email sending')") < guest.indexOf("require('nodemailer')"))
})
