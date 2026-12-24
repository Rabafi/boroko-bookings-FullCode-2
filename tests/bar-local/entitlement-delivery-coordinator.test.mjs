import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createEntitlementDeliveryCoordinator,
  entitlementDeliveryId,
  entitlementRequestDigest
} from '../../src/main/bar-local/entitlementDelivery.js'

// §5 item 2: the trusted Main-process licence delivery coordinator replaces
// the renderer daily timer (LocalBarHposShell). Pure injected deps — no
// Electron, no network, no Supabase client in the renderer.

const SCOPE = Object.freeze({
  business_id: '11111111-1111-4111-8111-111111111111',
  authority_id: '22222222-2222-4222-8222-222222222222',
  authority_epoch: 3,
  device_id: '33333333-3333-4333-8333-333333333333',
  owner_eligible: true
})

const FEATURES = Object.freeze(['bar_stock_purchasing_pro', 'bar_accounting_workforce', 'bar_growth_multi_outlet'])

function makeCoordinator(overrides = {}) {
  const state = { current: null, saves: 0 }
  let now = 1_700_000_000_000
  const calls = { refresh: 0 }
  const coordinator = createEntitlementDeliveryCoordinator({
    getScope: () => overrides.scope === undefined ? SCOPE : overrides.scope,
    supportedFeatures: overrides.supportedFeatures ?? [...FEATURES],
    getPolicy: async () => overrides.policy ?? 'full',
    refresh: overrides.refresh ?? (async (identity) => {
      calls.refresh += 1
      return { ok: true, delivery_id: identity.delivery_id, request_digest: identity.request_digest, entitlement: { version: 7 } }
    }),
    store: {
      load: () => state.current === null ? null : JSON.parse(JSON.stringify(state.current)),
      save: (next) => { state.saves += 1; state.current = JSON.parse(JSON.stringify(next)) }
    },
    now: () => now
  })
  return {
    coordinator, state, calls,
    advance: (ms) => { now += ms },
    setNow: (value) => { now = value }
  }
}

test('delivery ID is deterministic from business+authority+device scope (stable across retries)', () => {
  const first = entitlementDeliveryId(SCOPE)
  assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(entitlementDeliveryId({ ...SCOPE }), first)
  assert.equal(entitlementDeliveryId(SCOPE), entitlementDeliveryId(SCOPE))
  assert.notEqual(entitlementDeliveryId({ ...SCOPE, device_id: '44444444-4444-4444-8444-444444444444' }), first)
  assert.notEqual(entitlementDeliveryId({ ...SCOPE, authority_epoch: 4 }), first)
  assert.match(entitlementRequestDigest(SCOPE, FEATURES), /^[a-f0-9]{64}$/)
  assert.equal(entitlementRequestDigest(SCOPE, FEATURES), entitlementRequestDigest({ ...SCOPE }, FEATURES))
  // §3/V02: the digest binds the exact supported-feature closure — order and
  // duplicates canonicalize away, any real change mints a different digest.
  assert.equal(
    entitlementRequestDigest(SCOPE, [...FEATURES].reverse()),
    entitlementRequestDigest(SCOPE, FEATURES)
  )
  assert.notEqual(
    entitlementRequestDigest(SCOPE, [...FEATURES, 'bar_extra_feature']),
    entitlementRequestDigest(SCOPE, FEATURES)
  )
  assert.throws(() => entitlementRequestDigest(SCOPE, []), { code: 'WRONG_AUTHORITY' })
  assert.throws(() => entitlementRequestDigest(SCOPE, ['']), { code: 'WRONG_AUTHORITY' })
  assert.throws(() => entitlementRequestDigest(SCOPE, undefined), { code: 'WRONG_AUTHORITY' })
})

test('manual successes persist nonsecret outcome; a later independent check mints a fresh identity (NEXT-13)', async () => {
  const h = makeCoordinator()
  const one = await h.coordinator.runManual()
  assert.equal(one.ok, true)
  assert.equal(one.delivery_status, 'installed')
  assert.equal(one.delivery_id, entitlementDeliveryId(SCOPE))
  h.advance(60_000)
  const two = await h.coordinator.runManual()
  assert.equal(two.ok, true, JSON.stringify(two))
  // Post-success checks are independent deliveries (issuer replays the
  // signed grant when terms are unchanged); unresolved retries reuse theirs.
  assert.notEqual(two.delivery_id, one.delivery_id)
  assert.equal(h.calls.refresh, 2)
  const persisted = h.state.current.deliveries[one.delivery_id]
  assert.equal(persisted.last_outcome, 'installed')
  assert.equal(persisted.consecutive_failures, 0)
  assert.equal(typeof persisted.last_success_at, 'string')
  assert.deepEqual(Object.keys(persisted).sort(), [
    'base_delivery_id', 'consecutive_failures', 'delivery_id', 'generation', 'last_attempt_at', 'last_error_code',
    'last_outcome', 'last_success_at', 'request_digest', 'scope'
  ].sort())
})

test('policy off makes zero refresh calls (scheduled skips, manual refuses NETWORK_POLICY)', async () => {
  const h = makeCoordinator({ policy: 'offline' })
  const scheduled = await h.coordinator.runScheduled()
  assert.deepEqual({ status: scheduled.status, reason: scheduled.reason }, { status: 'skipped', reason: 'policy_off' })
  await assert.rejects(h.coordinator.runManual(), { code: 'NETWORK_POLICY' })
  assert.equal(h.calls.refresh, 0)
  assert.equal(h.state.current, null)
})

test('a failed renewal retains the last verified receipt and backs off scheduled retries', async () => {
  let calls = 0
  const h = makeCoordinator({ refresh: async identity => {
    calls += 1
    if (calls > 1) throw Object.assign(new Error('offline'), { code: 'SERVICE_UNAVAILABLE' })
    return { ok: true, delivery_id: identity.delivery_id, request_digest: identity.request_digest }
  } })
  await h.coordinator.runManual()
  const first = h.coordinator.status().last_verified_success_at
  h.advance(86_400_001)
  await assert.rejects(h.coordinator.runManual(), { code: 'SERVICE_UNAVAILABLE' })
  const status = h.coordinator.status()
  assert.equal(status.last_verified_success_at, first)
  assert.equal(status.last_outcome, 'failed')
  assert.equal(Date.parse(status.next_eligible_attempt_at) - Date.parse(status.last_attempt_at), 3_600_000)
  assert.equal((await h.coordinator.runScheduled()).reason, 'backoff')
  assert.equal(calls, 2)
  h.advance(3_600_001)
  assert.equal((await h.coordinator.runScheduled()).status, 'failed')
  assert.equal(calls, 3)
})

test('non-owner-eligible scope makes zero refresh calls', async () => {
  const h = makeCoordinator({ scope: { ...SCOPE, owner_eligible: false } })
  const scheduled = await h.coordinator.runScheduled()
  assert.equal(scheduled.reason, 'not_owner_eligible')
  await assert.rejects(h.coordinator.runManual(), { code: 'CAPABILITY_DENIED' })
  assert.equal(h.calls.refresh, 0)
})

test('single-flight: concurrent scheduled + manual attempts share one refresh', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let refreshCalls = 0
  const h = makeCoordinator({
    refresh: async (identity) => { refreshCalls += 1; await gate; return { ok: true, delivery_id: identity.delivery_id, request_digest: identity.request_digest } }
  })
  const scheduledPromise = h.coordinator.runScheduled()
  const manualPromise = h.coordinator.runManual()
  release()
  const [scheduled, manual] = await Promise.all([scheduledPromise, manualPromise])
  assert.equal(refreshCalls, 1)
  assert.equal(scheduled.status, 'ok')
  assert.equal(manual.delivery_status, 'installed')
  assert.equal(scheduled.delivery_id, manual.delivery_id)
})

test('scheduled attempts are due-gated daily after success and back off after failure', async () => {
  const h = makeCoordinator()
  assert.equal((await h.coordinator.runScheduled()).status, 'ok')
  h.advance(3_600_000)
  assert.equal((await h.coordinator.runScheduled()).reason, 'not_due')
  assert.equal(h.calls.refresh, 1)
  h.advance(86_400_000)
  assert.equal((await h.coordinator.runScheduled()).status, 'ok')
  assert.equal(h.calls.refresh, 2)
})

test('failed attempts persist only a nonsecret error code, back off, and manual rethrows', async () => {
  const secretMessage = 'token refresh exploded for owner@example.test'
  let refreshCalls = 0
  const h = makeCoordinator({
    refresh: async () => {
      refreshCalls += 1
      const error = new Error(secretMessage)
      error.code = 'SERVICE_UNAVAILABLE'
      throw error
    }
  })
  const failed = await h.coordinator.runScheduled()
  assert.equal(failed.status, 'failed')
  assert.equal(h.state.current.deliveries[failed.delivery_id].last_error_code, 'SERVICE_UNAVAILABLE')
  assert.equal(h.state.current.deliveries[failed.delivery_id].consecutive_failures, 1)
  assert.doesNotMatch(JSON.stringify(h.state.current), /owner@example\.test|token refresh exploded/)
  // Backoff: an immediate scheduled retry performs no further network call.
  assert.equal((await h.coordinator.runScheduled()).reason, 'backoff')
  assert.equal(refreshCalls, 1)
  // Manual attempts surface the underlying failure to the operator.
  await assert.rejects(h.coordinator.runManual(), (error) => error.code === 'SERVICE_UNAVAILABLE')
  assert.equal(refreshCalls, 2)
})

test('changed terms mint a superseding attempt delivery instead of rebinding the base', async () => {
  const seen = []
  const h = makeCoordinator({
    refresh: async (identity) => {
      seen.push(identity)
      return { ok: true, delivery_id: identity.delivery_id, request_digest: identity.request_digest, entitlement: { version: 7 } }
    }
  })
  const first = await h.coordinator.runManual()
  assert.equal(first.ok, true)
  const id = entitlementDeliveryId(SCOPE)
  assert.equal(first.delivery_id, id)
  // Stored digest no longer matches the current request digest (terms
  // changed since the base delivery): the coordinator must NOT rebind the
  // base delivery — it mints a fresh attempt delivery superseding it.
  h.state.current.deliveries[id].request_digest = '0'.repeat(64)
  const second = await h.coordinator.runManual()
  assert.equal(second.ok, true, JSON.stringify(second))
  assert.notEqual(second.delivery_id, id)
  assert.equal(seen.length, 2)
  assert.equal(seen[1].delivery_id, second.delivery_id)
  assert.notEqual(seen[1].request_digest, '0'.repeat(64))
  // Base record is preserved untouched (never rebound to new terms).
  assert.equal(h.state.current.deliveries[id].request_digest, '0'.repeat(64))
  assert.equal(h.state.current.deliveries[second.delivery_id].base_delivery_id, id)
})

test('invalid supported features fail closed with zero refresh calls', async () => {
  const h = makeCoordinator({ supportedFeatures: [] })
  const scheduled = await h.coordinator.runScheduled()
  assert.equal(scheduled.status, 'failed')
  assert.equal(scheduled.reason, 'invalid_delivery_identity')
  assert.equal(h.calls.refresh, 0)
  await assert.rejects(h.coordinator.runManual(), { code: 'WRONG_AUTHORITY' })
  assert.equal(h.calls.refresh, 0)
})

test('NEXT-13: independent check after terminal success mints a fresh delivery identity', async () => {
  const h = makeCoordinator()
  const first = await h.coordinator.runManual()
  assert.equal(first.ok, true)
  h.advance(60_000)
  const second = await h.coordinator.runManual()
  assert.equal(second.ok, true, JSON.stringify(second))
  assert.notEqual(second.delivery_id, first.delivery_id)
  assert.equal(h.state.current.deliveries[second.delivery_id].generation, 1)
  assert.equal(h.state.current.deliveries[second.delivery_id].base_delivery_id, first.delivery_id)
  // The successful prior record is preserved untouched.
  assert.equal(h.state.current.deliveries[first.delivery_id].last_outcome, 'installed')
})

test('NEXT-13: intent is persisted pending before dispatch and resumed after a lost reply', async () => {
  let observedDuringDispatch = null
  const h = makeCoordinator({
    refresh: async (identity) => {
      const persisted = h.state.current?.deliveries?.[identity.delivery_id]
      observedDuringDispatch = persisted ? { ...persisted } : null
      throw Object.assign(new Error('response lost'), { code: 'SERVICE_UNAVAILABLE' })
    }
  })
  const failed = await h.coordinator.runScheduled()
  assert.equal(failed.status, 'failed')
  assert.equal(observedDuringDispatch?.last_outcome, 'pending')
  assert.equal(observedDuringDispatch?.request_digest, failed.request_digest)
})

test('NEXT-13: missing or wrong echo never marks the attempt installed', async () => {
  const missingEcho = makeCoordinator({ refresh: async () => ({ ok: true, entitlement: { version: 7 } }) })
  const missing = await missingEcho.coordinator.runScheduled()
  assert.equal(missing.status, 'failed')
  assert.equal(missingEcho.state.current.deliveries[missing.delivery_id].last_outcome, 'failed')

  const wrongDigest = makeCoordinator({
    refresh: async (identity) => ({ ok: true, delivery_id: identity.delivery_id, request_digest: '0'.repeat(64), entitlement: { version: 7 } })
  })
  const wrong = await wrongDigest.coordinator.runScheduled()
  assert.equal(wrong.status, 'failed')
  assert.equal(wrongDigest.state.current.deliveries[wrong.delivery_id].last_outcome, 'failed')
})

test('missing scope performs no refresh', async () => {
  const h = makeCoordinator({ scope: null })
  assert.equal((await h.coordinator.runScheduled()).reason, 'no_scope')
  await assert.rejects(h.coordinator.runManual(), { code: 'WRONG_AUTHORITY' })
  assert.equal(h.calls.refresh, 0)
})
