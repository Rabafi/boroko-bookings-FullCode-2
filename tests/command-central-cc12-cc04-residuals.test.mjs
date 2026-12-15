import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import {
  createSubmitGuard,
  fingerprintLicensingAssignmentPayload,
  freezeLicensingAssignmentIntent,
  resolveLicensingAssignmentIntent
} from '../src/renderer/src/utils/licensingAssignmentIntent.js'
import { buildAccessDecisionChain } from '../src/renderer/src/utils/commandCentralCards.js'

const read = (relative) => fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8')

// ── CC12: frozen licensing assignment intent (synthetic fixtures only) ─────

function syntheticCreatePayload(overrides = {}) {
  return {
    lodge_id: 'lodge-synthetic-1',
    lodge_name: 'Synthetic Lodge',
    business_type: 'lodge',
    product_id: 'lodge-camp',
    commercial_package_key: 'pro',
    subscription_plan: 'Pro',
    payment_status: 'active',
    monthly_fee: 0,
    currency: 'BWP',
    selected_addon_keys: ['accounting'],
    expires_at: null,
    next_due_date: '2027-01-01',
    notes: 'synthetic assignment reason',
    activation_reason: 'synthetic assignment reason',
    ...overrides
  }
}

test('CC12 identical retry reuses the frozen operation ID and payload', () => {
  const payload = syntheticCreatePayload()
  const first = resolveLicensingAssignmentIntent({ existingIntent: null, operationId: 'op-synthetic-1', payload })
  assert.equal(first.ok, true)
  assert.equal(first.reused, false)

  // Same business fields in a different key order must still reconcile.
  const reordered = Object.fromEntries(Object.entries(payload).reverse())
  const retry = resolveLicensingAssignmentIntent({ existingIntent: first.intent, operationId: 'op-must-not-win', payload: reordered })
  assert.equal(retry.ok, true)
  assert.equal(retry.reused, true)
  assert.equal(retry.intent.operationId, 'op-synthetic-1', 'an ambiguous-outcome retry must reuse the original operation ID')
  assert.deepEqual(retry.intent.payload, payload)

  // Later mutation of the source object cannot change the frozen payload.
  payload.selected_addon_keys.push('stock')
  payload.monthly_fee = 999
  assert.deepEqual(first.intent.payload.selected_addon_keys, ['accounting'])
  assert.equal(first.intent.payload.monthly_fee, 0)
})

test('CC12 changed payload after failure conflicts and never dispatches under the pending ID', () => {
  const first = resolveLicensingAssignmentIntent({
    existingIntent: null, operationId: 'op-synthetic-1', payload: syntheticCreatePayload()
  })
  assert.equal(first.ok, true)

  for (const changed of [
    syntheticCreatePayload({ selected_addon_keys: ['accounting', 'stock'] }),
    syntheticCreatePayload({ monthly_fee: 250 }),
    syntheticCreatePayload({ lodge_id: 'lodge-synthetic-2' }),
    syntheticCreatePayload({ commercial_package_key: 'starter', subscription_plan: 'Starter' }),
    syntheticCreatePayload({ notes: 'edited reason text', activation_reason: 'edited reason text' })
  ]) {
    const blocked = resolveLicensingAssignmentIntent({ existingIntent: first.intent, operationId: 'op-synthetic-1', payload: changed })
    assert.equal(blocked.ok, false, JSON.stringify(changed))
    assert.equal(blocked.conflict, true, 'a changed payload under a pending intent must conflict, never mint a fresh key')
    assert.match(blocked.error, /reconcile/i)
  }
})

test('CC12 fingerprint is canonical and a missing operation ID fails closed', () => {
  const a = fingerprintLicensingAssignmentPayload(syntheticCreatePayload())
  const b = fingerprintLicensingAssignmentPayload(Object.fromEntries(Object.entries(syntheticCreatePayload()).reverse()))
  assert.equal(a, b)
  assert.notEqual(a, fingerprintLicensingAssignmentPayload(syntheticCreatePayload({ currency: 'USD' })))

  const noId = resolveLicensingAssignmentIntent({ existingIntent: null, operationId: '', payload: syntheticCreatePayload() })
  assert.equal(noId.ok, false)
  assert.equal(noId.conflict, false)

  const frozen = freezeLicensingAssignmentIntent({ operationId: 'op-synthetic-9', payload: syntheticCreatePayload() })
  assert.equal(frozen.operationId, 'op-synthetic-9')
  assert.equal(frozen.fingerprint, a)
})

test('CC12 submit guard is synchronous', () => {
  const guard = createSubmitGuard()
  assert.equal(guard.tryStart(), true)
  assert.equal(guard.tryStart(), false, 'double-click in the same tick must be refused')
  assert.equal(guard.isInFlight(), true)
  guard.finish()
  assert.equal(guard.tryStart(), true)
})

test('CC12 submit freezes before dispatch and keeps pending_remediation rotation', () => {
  const component = read('src/renderer/src/components/LicensingWorkbench.jsx')
  const start = component.indexOf('const submit = async')
  const end = component.indexOf('const applyUserRemediation', start)
  assert.notEqual(start, -1)
  const fn = component.slice(start, end)

  const guardAt = fn.indexOf('assignmentSubmitGuardRef.current.tryStart()')
  const dispatchAt = fn.indexOf('window.api.admin.assignCommercialSubscription')
  const resolveAt = fn.indexOf('resolveLicensingAssignmentIntent')
  assert.ok(guardAt > -1 && dispatchAt > guardAt, 'the synchronous guard must precede dispatch')
  assert.ok(resolveAt > -1 && resolveAt < dispatchAt, 'the payload must be frozen/fingerprinted before dispatch')
  assert.match(fn, /if \(!resolved\.ok\) \{ setError\(resolved\.error\); return \}/, 'a fingerprint conflict must block dispatch')
  assert.equal(fn.split('operation_id: resolved.intent.operationId').length - 1, 2, 'both create and edit must dispatch the frozen intent ID')
  assert.doesNotMatch(fn, /operation_id:\s*crypto\.randomUUID\(\)/, 'no per-submit UUID may be minted at dispatch')
  assert.match(fn, /assignmentSubmitGuardRef\.current\.finish\(\)/, 'the guard must release in finally')

  // Deliberate pending_remediation rotations stay: the server completes those
  // operations, so re-saving after remediation must use a fresh operation ID
  // and release the frozen intent (both branches).
  assert.equal(fn.split("result?.status === 'pending_remediation'").length - 1, 2)
  assert.equal(fn.split('setAssignmentOperationId(crypto.randomUUID())').length - 1, 2,
    'both pending_remediation branches must keep their deliberate rotation')
  assert.equal(fn.split('assignmentIntentRef.current = null').length - 1, 2,
    'both pending_remediation branches must release the frozen intent on rotation')

  // Fresh-review and remediation-application sites also release the intent.
  assert.ok(component.split('assignmentIntentRef.current = null').length - 1 >= 6,
    'prefill, startCreate, startEdit, both pending_remediation branches and applyUserRemediation must clear the intent')
})

test('CC12 applyUserRemediation has the synchronous submit guard and a stable per-review operation ID', () => {
  const component = read('src/renderer/src/components/LicensingWorkbench.jsx')
  const start = component.indexOf('const applyUserRemediation')
  assert.notEqual(start, -1)
  const fn = component.slice(start, start + 2400)
  const guardAt = fn.indexOf('remediationSubmitGuardRef.current.tryStart()')
  const dispatchAt = fn.indexOf('window.api.admin.applyCommercialUserRemediation')
  assert.ok(guardAt > -1 && dispatchAt > guardAt, 'the synchronous guard must precede dispatch')
  assert.match(fn, /remediationSubmitGuardRef\.current\.finish\(\)/, 'the guard must release in finally')
  assert.match(fn, /operation_id: remediationOperationRef\.current/, 'dispatch must reuse the stable per-review operation ID')
  assert.doesNotMatch(fn, /operation_id:\s*crypto\.randomUUID\(\)/, 'no per-click UUID may be minted at dispatch')
  assert.ok(component.split('remediationOperationRef.current = crypto.randomUUID()').length - 1 >= 3,
    'the remediation operation ID rotates on fresh reviews (both branches) and confirmed success only')
})

test('CC12 server claim refuses the same operation ID with a different payload digest', () => {
  const foundation = read('supabase/migrations/20260721150000_command_central_control_plane_foundation.sql')
  const claim = foundation.slice(foundation.indexOf('create or replace function public.command_central_claim_operation'))
  assert.match(claim, /v_existing\.request_hash <> p_request_hash/)
  assert.match(claim, /DUPLICATE_OPERATION/)
  assert.match(claim, /replayed', true/, 'same key + same digest replays the original result')

  const governed = read('supabase/migrations/20261021090000_bar_addon_dependencies_and_prices.sql')
  assert.match(governed, /admin_governed_assign_commercial_subscription/)
  assert.match(governed, /md5\(p_payload::text\)/, 'the assignment claim hashes the whole payload')
})

test('CC12 decision chain: granted only when plan, period, scope, signed grant and owner choice all confirm', () => {
  const now = Date.parse('2026-12-15T00:00:00Z')
  const chain = buildAccessDecisionChain({
    companyId: 'co-1', productId: 'bar-pos', now,
    license: { lodge_id: 'co-1', subscription_plan: 'Pro', commercial_package_key: 'pro', is_active: true, expires_at: '2027-06-01' },
    entitlement: { version: 4, features: ['pos', 'reports'], expires_at: '2027-06-01' },
    ownerSwitch: { enabled: true, confirmed_at: '2026-12-10T08:00:00Z' },
    actorRoles: ['super_admin']
  })
  assert.equal(chain.summary.effectiveAccess, 'granted')
  assert.equal(chain.summary.primaryBlocker, null)
  assert.deepEqual(chain.steps.map((s) => s.key), ['plan', 'period', 'scope', 'signed_grant', 'overrides', 'owner_choice', 'role_evidence'].filter((k) => k !== 'overrides'))
  assert.ok(chain.steps.every((s) => s.state === 'satisfied' || s.state === 'info'))
})

test('CC12 decision chain: unknown evidence is never granted and remediation never flips the owner switch', () => {
  const now = Date.parse('2026-12-15T00:00:00Z')
  const unloaded = buildAccessDecisionChain({ companyId: 'co-1', productId: 'bar-pos', now })
  assert.equal(unloaded.summary.effectiveAccess, 'unknown')
  assert.equal(unloaded.summary.primaryBlocker, null)

  const noLicense = buildAccessDecisionChain({ companyId: 'co-1', productId: 'bar-pos', now, license: null })
  assert.equal(noLicense.summary.effectiveAccess, 'denied')
  assert.equal(noLicense.summary.primaryBlocker, 'plan')

  const expired = buildAccessDecisionChain({
    companyId: 'co-1', productId: 'bar-pos', now,
    license: { lodge_id: 'co-1', subscription_plan: 'Pro', is_active: true, expires_at: '2026-01-01' }
  })
  assert.equal(expired.summary.primaryBlocker, 'period')
  assert.match(expired.summary.nextAction, /Renew or reassign/)

  const wrongScope = buildAccessDecisionChain({
    companyId: 'co-1', productId: 'bar-pos', now,
    license: { lodge_id: 'co-2', subscription_plan: 'Pro', is_active: true, expires_at: '2027-06-01' }
  })
  assert.equal(wrongScope.summary.primaryBlocker, 'scope')

  const ownerOff = buildAccessDecisionChain({
    companyId: 'co-1', productId: 'bar-pos', now,
    license: { lodge_id: 'co-1', subscription_plan: 'Pro', is_active: true, expires_at: '2027-06-01' },
    entitlement: { version: 1, features: ['pos'], expires_at: '2027-06-01' },
    ownerSwitch: { enabled: false }
  })
  assert.equal(ownerOff.summary.effectiveAccess, 'denied')
  assert.equal(ownerOff.summary.primaryBlocker, 'owner_choice')
  assert.match(ownerOff.summary.nextAction, /owner to turn this on at the Bar/)
  assert.match(ownerOff.summary.nextAction, /cannot flip the local owner switch/)
})

test('CC12 decision chain: expired overrides are ignored; missing prerequisites block', () => {
  const now = Date.parse('2026-12-15T00:00:00Z')
  const base = {
    companyId: 'co-1', productId: 'bar-pos', now,
    license: { lodge_id: 'co-1', subscription_plan: 'Pro', is_active: true, expires_at: '2027-06-01' },
    entitlement: { version: 1, features: ['pos'], expires_at: '2027-06-01' },
    ownerSwitch: { enabled: true, confirmed_at: '2026-12-10T08:00:00Z' }
  }
  const expiredOnly = buildAccessDecisionChain({ ...base, overrides: [{ feature_key: 'reports', expires_at: '2026-01-01' }] })
  const overrideStep = expiredOnly.steps.find((s) => s.key === 'overrides')
  assert.equal(overrideStep.state, 'info')
  assert.match(overrideStep.detail, /ignored/)
  assert.equal(expiredOnly.summary.effectiveAccess, 'granted', 'expired overrides do not block package access')

  const missingPrereq = buildAccessDecisionChain({ ...base, prerequisites: [{ key: 'accounting', label: 'Accounting dependency', satisfied: false, detail: 'Accounting is not installed.' }] })
  assert.equal(missingPrereq.summary.effectiveAccess, 'denied')
  assert.equal(missingPrereq.summary.primaryBlocker, 'prereq:accounting')
})

test('CC12 OverrideDesk renders the evidence chain with remediation kept separate', () => {
  const workbench = read('src/renderer/src/components/LicensingWorkbench.jsx')
  assert.match(workbench, /buildAccessDecisionChain\(\{ companyId: selectedLodge, productId: selectedProduct, license: activeLicense, overrides/)
  assert.match(workbench, /data-testid="access-decision-chain"/)
  assert.match(workbench, /never changes entitlement or the owner switch/)
})

// ── CC04 residuals: loadAll failure states + bounded ping ───────────────────

test('CC04 loadAll preserves last-good rows and names failed slots instead of mapping failure to []', () => {
  const component = read('src/renderer/src/components/AdminCentral.jsx')
  const start = component.indexOf('const loadAll = useCallback')
  const end = component.indexOf('useEffect(() => { loadAll() }', start)
  assert.notEqual(start, -1)
  const fn = component.slice(start, end)

  for (const deadPattern of [
    /Array\.isArray\(c\) \? c : \[\]/,
    /Array\.isArray\(l\) \? l : \[\]/,
    /Array\.isArray\(t\) \? t : \[\]/,
    /Array\.isArray\(a\) \? a : \[\]/
  ]) {
    assert.doesNotMatch(fn, deadPattern, 'a failed slot must never be overwritten with []')
  }
  assert.match(fn, /errors\[0\] \|\| !Array\.isArray\(c\)/)
  assert.match(fn, /errors\[1\] \|\| !Array\.isArray\(l\)/)
  assert.match(fn, /errors\[2\] \|\| !Array\.isArray\(t\)/)
  assert.match(fn, /errors\[3\] \|\| !Array\.isArray\(a\)/)
  assert.match(fn, /else setCompanies\(/, 'only a validated array replaces companies (valid empty included)')
  assert.match(fn, /else setLicenses\(/)
  assert.match(fn, /else setTickets\(/)
  assert.match(fn, /else setActivityLogs\(/)
  assert.match(fn, /Showing last known results where available/, 'the warning state must say last-known rows are shown')
  assert.match(component, /<button onClick=\{loadAll\}[^>]*>Retry<\/button>/, 'the failure banner keeps a Retry action')
})

test('CC04 connection ping is bounded by backoff and hidden-skip, and never writes data state', () => {
  const component = read('src/renderer/src/components/AdminCentral.jsx')
  const start = component.indexOf('// Connection status ping')
  const end = component.indexOf('const reauthExpiresMs', start)
  assert.notEqual(start, -1)
  const fn = component.slice(start, end)

  assert.doesNotMatch(fn, /setInterval\(ping, 120000\)/, 'the blind fixed-interval full fetch must stay removed')
  assert.match(fn, /PING_INTERVAL_MS = 120000/)
  assert.match(fn, /PING_MAX_BACKOFF_MS = 900000/)
  assert.match(fn, /Math\.min\(PING_INTERVAL_MS \* 2 \*\* consecutiveFailures, PING_MAX_BACKOFF_MS\)/,
    'consecutive failures must back off exponentially up to the cap')
  assert.match(fn, /document\.visibilityState === 'hidden'/, 'the ping must skip while hidden')
  assert.match(fn, /visibilitychange/, 'returning to visible re-checks immediately')
  assert.match(fn, /clearTimeout\(timer\)/, 'only one scheduled ping may be outstanding and cleanup clears it')
  assert.doesNotMatch(fn, /setCompanies|setLicenses|setTickets|setActivityLogs/,
    'the ping result is discarded; it must never drive data state (loadAll is the refresh path)')
  assert.match(fn, /Array\.isArray\(result\)/, 'a resolved non-array must not read as connected')
})
