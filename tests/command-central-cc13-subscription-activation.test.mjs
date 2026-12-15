import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import {
  buildSubscriptionActivationPayload,
  clearSubscriptionActivationIntent,
  createSubmitGuard,
  getOrCreateSubscriptionActivationIntent,
  SUBSCRIPTION_ACTIVATION_REASON
} from '../src/renderer/src/utils/subscriptionActivationIntent.js'

const read = (relative) => fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8')

// ── CC13: frozen activation intent (synthetic fixtures only) ────────────────

function memoryStorage() {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: (k) => { map.delete(k) }
  }
}
let seq = 0
const factory = () => `op-${++seq}`

const syntheticRequest = {
  id: 'req-synthetic-1',
  lodge_id: 'lodge-synthetic-1',
  requested_plan: 'Growth',
  product_id: 'hotel',
  commercial_package_key: 'hotel-growth',
  requested_addons: ['accounting', 'stock']
}

function syntheticPayload(overrides = {}) {
  return buildSubscriptionActivationPayload({
    request: { ...syntheticRequest, ...overrides.request },
    licenseId: overrides.licenseId || 'license-synthetic-1',
    lodgeId: overrides.lodgeId || 'lodge-synthetic-1'
  })
}

test('CC13 frozen payload binds license, company, product, package and add-ons', () => {
  const payload = syntheticPayload()
  assert.deepEqual(payload, {
    license_id: 'license-synthetic-1',
    lodge_id: 'lodge-synthetic-1',
    plan: 'Growth',
    product_id: 'hotel',
    commercial_package_key: 'hotel-growth',
    enterprise_addons: ['accounting', 'stock'],
    activation_reason: SUBSCRIPTION_ACTIVATION_REASON
  })
  // The frozen add-on list is a copy: later mutation of the source row must
  // not silently change what an unresolved intent will dispatch.
  const addons = ['accounting']
  const frozen = buildSubscriptionActivationPayload({
    request: { ...syntheticRequest, requested_addons: addons },
    licenseId: 'license-synthetic-1',
    lodgeId: 'lodge-synthetic-1'
  })
  addons.push('stock')
  assert.deepEqual(frozen.enterprise_addons, ['accounting'])
})

test('CC13 same intent reuses the operation ID; changed payload conflicts; clear rotates', () => {
  const storage = memoryStorage()
  const payload = syntheticPayload()
  const first = getOrCreateSubscriptionActivationIntent({ requestId: 'req-synthetic-1', payload, storage, operationIdFactory: factory })
  assert.equal(first.ok, true)

  const retry = getOrCreateSubscriptionActivationIntent({ requestId: 'req-synthetic-1', payload, storage, operationIdFactory: factory })
  assert.equal(retry.ok, true)
  assert.equal(retry.operationId, first.operationId, 'an ambiguous-outcome retry must reuse the original operation ID')
  assert.equal(retry.reused, true)

  const changedLicense = getOrCreateSubscriptionActivationIntent({
    requestId: 'req-synthetic-1', storage, operationIdFactory: factory,
    payload: syntheticPayload({ licenseId: 'license-synthetic-2' })
  })
  assert.equal(changedLicense.ok, false)
  assert.equal(changedLicense.conflict, true, 'a different license under a pending intent must conflict, never mint a fresh key')

  assert.equal(clearSubscriptionActivationIntent({ requestId: 'req-synthetic-1', storage }), true)
  const fresh = getOrCreateSubscriptionActivationIntent({ requestId: 'req-synthetic-1', payload, storage, operationIdFactory: factory })
  assert.equal(fresh.ok, true)
  assert.notEqual(fresh.operationId, first.operationId)
})

test('CC13 durable-write failure blocks sending; submit guard is synchronous', () => {
  const broken = {
    getItem: () => null,
    setItem: () => { throw new Error('quota') },
    removeItem: () => {}
  }
  const result = getOrCreateSubscriptionActivationIntent({
    requestId: 'req-synthetic-1', storage: broken, operationIdFactory: factory,
    payload: syntheticPayload()
  })
  assert.equal(result.ok, false, 'an unsaved intent must never produce a dispatchable operation ID')

  const guard = createSubmitGuard()
  assert.equal(guard.tryStart(), true)
  assert.equal(guard.tryStart(), false, 'double-click in the same tick must be refused')
  guard.finish()
  assert.equal(guard.tryStart(), true)
})

// ── CC13 source contracts: component + main bridge ──────────────────────────

test('CC13 activation dispatches only through the confirmed frozen intent', () => {
  const component = read('src/renderer/src/components/SubscriptionRequests.jsx')
  const start = component.indexOf('const activateRequest = async')
  const end = component.indexOf('const exportDocumentPdf', start)
  assert.notEqual(start, -1)
  const fn = component.slice(start, end)

  assert.doesNotMatch(fn, /operation_id:\s*crypto\.randomUUID\(\)/, 'no per-click UUID may be minted for activation')
  const intentAt = fn.indexOf('getOrCreateSubscriptionActivationIntent')
  const guardAt = fn.indexOf('if (!intent.ok) throw new Error(intent.error)')
  const dispatchAt = fn.indexOf('subscriptionRequests.activate')
  assert.ok(intentAt > -1 && dispatchAt > intentAt, 'the frozen intent must be obtained before any dispatch')
  assert.ok(guardAt > intentAt && guardAt < dispatchAt, 'an intent conflict/failure must block dispatch')
  assert.match(fn, /operation_id: intent\.operationId/, 'the dispatched key must be the frozen intent ID')
  assert.match(fn, /tryStart\(\)/, 'a synchronous submit guard must precede dispatch')

  const catchAt = fn.indexOf('} catch (err) {')
  const finallyAt = fn.indexOf('} finally {', catchAt)
  assert.ok(catchAt > -1 && finallyAt > catchAt)
  assert.doesNotMatch(fn.slice(catchAt, finallyAt), /clearSubscriptionActivationIntent/,
    'ambiguous failures must retain the intent for reconciliation')
  assert.equal(fn.split('clearSubscriptionActivationIntent').length - 1, 2,
    'exactly the known-refusal and confirmed-success branches may clear the intent')

  // No dispatch without the confirmation dialog: activateRequest is invoked
  // only from DarkConfirmDialog onConfirm, never directly from a button.
  assert.doesNotMatch(component, /onClick=\{[^}]*activateRequest\(/, 'activation must not dispatch directly from a click handler')
  assert.match(component, /onConfirm=\{\(\) => \{[\s\S]{0,200}?activateRequest\(selected\.id\)/,
    'activation must dispatch only from the confirmation dialog')
})

test('CC13 list paging is wired to page, page-size and filter state', () => {
  const component = read('src/renderer/src/components/SubscriptionRequests.jsx')
  assert.match(component, /const \[page, setPage\] = useState\(1\)/)
  assert.match(component, /const \[pageSize, setPageSize\] = useState\(50\)/)
  assert.match(component, /const offset = \(page - 1\) \* pageSize/)
  assert.match(component, /getAll\(statusFilter, pageSize, offset\)/)
  assert.doesNotMatch(component, /getAll\(statusFilter, 50, 0\)/)
  assert.match(component, /setPage\(1\)/, 'filter/page-size changes must restart at page 1')
  assert.match(component, />\s*Previous\s*</)
  assert.match(component, />\s*Next\s*</)
  assert.match(component, /Page \{page\} of \{totalPages\}/)
  // Bridge contract (preload -> IPC -> domain): status, limit, offset order.
  const preload = read('src/preload/index.js')
  assert.match(preload, /getAll: \(status, limit, offset\) => invoke\('subscriptionRequests:getAll', status, limit, offset\)/)
})

test('CC13 main activation is fail-closed and replay-hash stable', () => {
  const domain = read('src/main/domains/subscriptionRequests.js')
  const start = domain.indexOf('async function _activateSubscriptionRequest')
  const end = domain.indexOf('/** @param {unknown} requestId @param {unknown} [type]', start)
  const fn = domain.slice(start, end === -1 ? undefined : end)
  assert.match(fn, /stable operation ID is required/i)
  assert.doesNotMatch(fn, /randomUUID\(\)/, 'main must never mint a per-call activation operation ID')
  assert.doesNotMatch(fn, /activated_at: new Date\(\)/, 'per-attempt timestamps break claim-hash replay')
  assert.match(fn, /if \(data\?\.success === false\) return data;/,
    'known refusals must return their envelope so the renderer can settle its intent')
  assert.match(fn, /admin_governed_activate_subscription_request/)
})
