import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'
import {
  consumeResetPreviewBindingOnce,
  createResetPreviewBinding,
  evaluateTestResetEligibility,
  GOVERNED_TEST_RESET_CONTRACT_ABSENT_MESSAGE
} from '../src/shared/testResetGuard.js'
import { createTestResetRunner } from '../src/main/domains/testResetExecution.js'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

const LODGE_A = '11111111-1111-4111-8111-111111111111'
const LODGE_B = '22222222-2222-4222-8222-222222222222'
const COUNTS = { bookings: 2, customers: 1 }
const REVISION = 'full_demo_reset|2026-12-01'

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function makeHarness(overrides = {}) {
  const bindings = new Map()
  const binding = createResetPreviewBinding({
    id: 'binding-1', actorId: 'actor-1', targetId: LODGE_A, mode: 'full_demo_reset', days: 30,
    counts: COUNTS, revision: REVISION, auditIdentity: 'audit:none',
    previewId: '33333333-3333-4333-8333-333333333333', previewDigest: 'digest-1',
    governedContractAvailable: true, nowMs: 1000
  })
  bindings.set(binding.id, binding)
  const calls = { recheck: 0, verifyElevation: 0, dispatch: 0, dispatchArgs: [], lookup: 0, lookupArgs: [], refresh: 0 }
  const deps = {
    bindings,
    isOnline: () => true,
    getActorId: () => 'actor-1',
    nowMs: () => 2000,
    operationIdFactory: () => 'op-fixed-1',
    recheckPreview: async () => {
      calls.recheck += 1
      return { counts: { ...COUNTS }, revision: REVISION, auditIdentity: 'audit:none' }
    },
    verifyElevation: () => { calls.verifyElevation += 1 },
    dispatchGovernedReset: async (input) => {
      calls.dispatch += 1
      calls.dispatchArgs.push(input)
      return { success: true, status: 'committed', operation_id: 'op-fixed-1',
        preview_id: '33333333-3333-4333-8333-333333333333', preview_digest: 'digest-1', deleted_counts: { ...COUNTS } }
    },
    lookupReceipt: async (input) => {
      calls.lookup += 1
      calls.lookupArgs.push(input)
      return null
    },
    refreshAfterCommit: async () => { calls.refresh += 1; return 'ok' },
    ...overrides
  }
  // Allow per-test deps to share the same counters object when overridden.
  const runner = createTestResetRunner(deps)
  const payload = () => ({
    preview_binding_id: 'binding-1', mode: 'full_demo_reset', days: 30,
    reason: 'disposable fixture cleanup', confirmation: 'RESET TEST DATA',
    actor_id: 'actor-1', actor_email: 'a@example.com',
    fresh_auth_at: new Date(2000).toISOString()
  })
  return { runner, bindings, binding, calls, deps, payload }
}

// ── Probe interleaving (red-before in audit probe: 1 binding, 2 concurrent
// calls, recheck held open, OLD code dispatched twice). The runner consumes
// the binding sync-first, so the second call never reaches the recheck. ──

test('CC24 probe interleaving: two concurrent calls, recheck held open -> exactly one dispatch', async () => {
  const gate = deferred()
  const harness = makeHarness()
  let recheckArrivals = 0
  harness.deps.recheckPreview = async () => {
    recheckArrivals += 1
    await gate.promise
    return { counts: { ...COUNTS }, revision: REVISION, auditIdentity: 'audit:none' }
  }
  const runner = createTestResetRunner(harness.deps)

  const first = runner(LODGE_A, harness.payload())
  const second = runner(LODGE_A, harness.payload())
  const secondOutcome = second.then(
    () => ({ ok: true }),
    (error) => ({ ok: false, error })
  )

  // Both sync prefixes ran; the loser was already refused at consume time,
  // so only the winner is parked inside the held-open recheck.
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(recheckArrivals, 1, 'second concurrent call must be consumed-refused before any recheck RPC')
  const settledSecond = await secondOutcome
  assert.equal(settledSecond.ok, false)
  assert.match(settledSecond.error.message, /bound reset preview is required.*No reset was performed/)

  gate.resolve()
  const result = await first
  assert.equal(result.success, true)
  assert.equal(result.operation_id, 'op-fixed-1')
  assert.equal(harness.calls.dispatch, 1, 'exactly one governed dispatch for one preview')
  assert.equal(harness.calls.lookup, 0)
})

test('CC24 double-click: sequential replay of a consumed preview dispatches nothing', async () => {
  const harness = makeHarness()
  const first = await harness.runner(LODGE_A, harness.payload())
  assert.equal(first.success, true)
  await assert.rejects(harness.runner(LODGE_A, harness.payload()), /bound reset preview is required.*No reset was performed/)
  assert.equal(harness.calls.dispatch, 1)
})

test('CC24 sync-consume helper honours the delete result (no read-then-await window)', () => {
  const binding = { id: 'b1' }
  const stuck = { get: () => binding, delete: () => false }
  assert.equal(consumeResetPreviewBindingOnce(stuck, 'b1'), null, 'failed delete must refuse, never trust the read object')

  const map = new Map([['b1', binding]])
  assert.equal(consumeResetPreviewBindingOnce(map, 'b1'), binding)
  assert.equal(consumeResetPreviewBindingOnce(map, 'b1'), null, 'second consume of the same preview loses')
  assert.equal(consumeResetPreviewBindingOnce(map, ''), null)
  assert.equal(consumeResetPreviewBindingOnce(map, 'missing'), null)
  assert.equal(consumeResetPreviewBindingOnce(null, 'b1'), null)
})

// ── Scope / actor / elevation refusals (zero dispatches) ─────────────────────

test('CC24 cross-target refusal: payload target differs from bound preview', async () => {
  const harness = makeHarness()
  await assert.rejects(
    harness.runner(LODGE_B, harness.payload()),
    /preview_target_mismatch.*No reset was performed/
  )
  assert.equal(harness.calls.dispatch, 0)
  assert.equal(harness.calls.recheck, 0, 'sync scope check precedes any recheck RPC')
  assert.equal(harness.bindings.has('binding-1'), false, 'failed attempt still spends the preview')
})

test('CC24 actor-change refusal: session actor differs from bound preview actor', async () => {
  const harness = makeHarness({ getActorId: () => 'actor-2' })
  await assert.rejects(
    harness.runner(LODGE_A, harness.payload()),
    /preview_actor_mismatch.*No reset was performed/
  )
  assert.equal(harness.calls.dispatch, 0)
})

test('CC24 scope-change refusal: mode or days edited after preview', async () => {
  for (const patch of [{ mode: 'recent_activity' }, { days: 7 }]) {
    const harness = makeHarness()
    await assert.rejects(
      harness.runner(LODGE_A, { ...harness.payload(), ...patch }),
      /preview_(mode|days)_mismatch.*No reset was performed/
    )
    assert.equal(harness.calls.dispatch, 0)
  }
})

test('CC24 revoked elevation refusal: elevation verification failure dispatches nothing', async () => {
  const harness = makeHarness({
    verifyElevation: () => { throw new Error('Fresh Command Central elevation is required. No reset was performed.') }
  })
  await assert.rejects(harness.runner(LODGE_A, harness.payload()), /Fresh Command Central elevation/)
  assert.equal(harness.calls.dispatch, 0)
  assert.equal(harness.bindings.has('binding-1'), false)
})

test('CC24 out-of-band data change refusal: same counts, different revision/target set', async () => {
  // Main-layer revision check: counts are identical, but the recheck
  // revision (target-set identity) changed, so the fingerprint diverges.
  const harness = makeHarness()
  harness.deps.recheckPreview = async () => ({
    counts: { ...COUNTS }, revision: 'full_demo_reset|2026-12-02', auditIdentity: 'audit:none'
  })
  const runner = createTestResetRunner(harness.deps)
  await assert.rejects(
    runner(LODGE_A, harness.payload()),
    /preview_counts_mismatch.*No reset was performed/
  )
  assert.equal(harness.calls.dispatch, 0)
})

// ── Governed contract absence ────────────────────────────────────────────────

test('CC24 diagnostics binding (no server preview) can never execute', async () => {
  const harness = makeHarness()
  const diagnosticsBinding = createResetPreviewBinding({
    id: 'binding-1', actorId: 'actor-1', targetId: LODGE_A, mode: 'full_demo_reset', days: 30,
    counts: COUNTS, revision: REVISION, auditIdentity: 'audit:none', nowMs: 1000,
    previewId: null, previewDigest: null, governedContractAvailable: false
  })
  harness.bindings.set('binding-1', diagnosticsBinding)
  await assert.rejects(harness.runner(LODGE_A, harness.payload()), (error) => {
    assert.match(error.message, /governed transactional test-reset contract is not deployed/)
    assert.match(error.message, /No reset was performed/)
    return true
  })
  assert.equal(harness.calls.dispatch, 0)
  assert.equal(harness.calls.recheck, 0, 'contract guard precedes the recheck RPC')
})

test('CC24 contract-absent dispatch error: precise reason, no receipt lookup, no legacy fallback', async () => {
  const harness = makeHarness()
  harness.deps.dispatchGovernedReset = async () => {
    harness.calls.dispatch += 1
    const error = new Error('Could not find the function public.cc_run_governed_test_reset(payload) in the schema cache')
    error.code = 'PGRST202'
    throw error
  }
  const runner = createTestResetRunner(harness.deps)
  await assert.rejects(runner(LODGE_A, harness.payload()), (error) => {
    assert.equal(error.message, GOVERNED_TEST_RESET_CONTRACT_ABSENT_MESSAGE)
    return true
  })
  assert.equal(harness.calls.dispatch, 1, 'one governed attempt, zero commits')
  assert.equal(harness.calls.lookup, 0, 'missing RPC is a certain refusal, not an ambiguous outcome')
})

// ── Lost response -> receipt recovery; refresh failure state ─────────────────

test('CC24 timeout-after-commit recovers the exact receipt under the same operation id (no second send)', async () => {
  const harness = makeHarness()
  const committed = new Map()
  harness.deps.dispatchGovernedReset = async (input) => {
    harness.calls.dispatch += 1
    committed.set(input.operationId, {
      success: true, status: 'committed', operation_id: input.operationId,
      preview_id: input.binding.previewId, preview_digest: input.binding.previewDigest,
      deleted_counts: { ...COUNTS }
    })
    throw new Error('network timeout: response lost after commit')
  }
  harness.deps.lookupReceipt = async (input) => {
    harness.calls.lookup += 1
    harness.calls.lookupArgs.push(input)
    const result = committed.get(input.operationId)
    return result ? { success: true, found: true, status: 'completed', operation_id: input.operationId, result } : null
  }
  const runner = createTestResetRunner(harness.deps)
  const result = await runner(LODGE_A, harness.payload())
  assert.equal(result.success, true)
  assert.equal(result.status, 'committed')
  assert.equal(result.recovered_from_lost_response, true)
  assert.equal(harness.calls.dispatch, 1, 'recovery must never re-dispatch')
  assert.equal(harness.calls.lookup, 1)
  assert.equal(harness.calls.lookupArgs[0].operationId, 'op-fixed-1')
  assert.equal(harness.calls.lookupArgs[0].previewId, '33333333-3333-4333-8333-333333333333')
})

test('CC24 malformed response reconciles only an explicit matching committed receipt', async () => {
  for (const receipt of [
    null,
    { success: true, status: 'completed', operation_id: 'other', result: { success: true } },
    { success: true, status: 'completed', operation_id: 'op-fixed-1', result: {} }
  ]) {
    const harness = makeHarness()
    harness.deps.dispatchGovernedReset = async () => { harness.calls.dispatch++; return {} }
    harness.deps.lookupReceipt = async () => { harness.calls.lookup++; return receipt }
    const runner = createTestResetRunner(harness.deps)
    await assert.rejects(runner(LODGE_A, harness.payload()), /outcome is unknown \(operation op-fixed-1\)/)
    assert.equal(harness.calls.dispatch, 1)
    assert.equal(harness.calls.lookup, 1)
    assert.equal(harness.calls.refresh, 0)
  }
  const harness = makeHarness()
  harness.deps.dispatchGovernedReset = async () => { harness.calls.dispatch++; return null }
  harness.deps.lookupReceipt = async () => ({ success: true, status: 'completed', operation_id: 'op-fixed-1',
    result: { success: true, status: 'committed', operation_id: 'op-fixed-1', preview_id: harness.binding.previewId, preview_digest: harness.binding.previewDigest } })
  const result = await createTestResetRunner(harness.deps)(LODGE_A, harness.payload())
  assert.equal(result.recovered_from_lost_response, true)
  assert.equal(harness.calls.dispatch, 1)
})

test('CC24 a committed response for a different preview remains unknown', async () => {
  const harness = makeHarness()
  harness.deps.dispatchGovernedReset = async () => {
    harness.calls.dispatch++
    return { success: true, status: 'committed', operation_id: 'op-fixed-1', preview_id: 'other', preview_digest: 'digest-1' }
  }
  await assert.rejects(createTestResetRunner(harness.deps)(LODGE_A, harness.payload()), /outcome is unknown/)
  assert.equal(harness.calls.lookup, 1)
  assert.equal(harness.calls.refresh, 0)
})

test('CC24 lost response with no receipt stays unknown under the same operation id', async () => {
  const harness = makeHarness()
  harness.deps.dispatchGovernedReset = async () => {
    harness.calls.dispatch += 1
    throw new Error('fetch failed')
  }
  const runner = createTestResetRunner(harness.deps)
  await assert.rejects(runner(LODGE_A, harness.payload()), (error) => {
    assert.match(error.message, /outcome is unknown \(operation op-fixed-1\)/)
    assert.doesNotMatch(error.message, /No reset was performed/, 'renderer must classify this as unknown, not refused')
    return true
  })
  assert.equal(harness.calls.dispatch, 1)
  assert.equal(harness.calls.lookup, 1)
})

test('CC24 cache-refresh failure after commit reports committed_refresh_pending and never re-runs', async () => {
  const harness = makeHarness({ refreshAfterCommit: async () => 'pending' })
  const result = await harness.runner(LODGE_A, harness.payload())
  assert.equal(result.success, true)
  assert.equal(result.cache_refresh, 'pending')
  assert.equal(result.refresh_pending, true)
  assert.equal(harness.calls.dispatch, 1)
  await assert.rejects(harness.runner(LODGE_A, harness.payload()), /bound reset preview is required/)
  assert.equal(harness.calls.dispatch, 1, 'refresh-pending retry must not send a second reset')
})

test('CC24 server refusal (success:false) is a certain refusal with zero committed effect', async () => {
  const harness = makeHarness()
  harness.deps.dispatchGovernedReset = async () => {
    harness.calls.dispatch += 1
    return { success: false, error: 'Reset preview target set changed since preview. Preview the impact again.' }
  }
  const runner = createTestResetRunner(harness.deps)
  await assert.rejects(runner(LODGE_A, harness.payload()), /target set changed.*No reset was performed/)
  assert.equal(harness.calls.dispatch, 1)
  assert.equal(harness.calls.lookup, 0)
})

// ── Eligibility: governed contract gate ──────────────────────────────────────

test('CC24 eligibility: contract absent blocks execution but retains preview diagnostics', () => {
  const binding = createResetPreviewBinding({
    id: 'b1', actorId: 'a1', targetId: LODGE_A, mode: 'full_demo_reset', days: 30,
    counts: COUNTS, revision: REVISION, auditIdentity: 'audit:none', nowMs: 1000
  })
  const absent = evaluateTestResetEligibility({
    featureState: 'enabled', auditState: 'ok', binding, resetApproved: true, confirmationValid: true
  })
  assert.equal(absent.canPreview, true, 'diagnostics preview stays available without the contract')
  assert.equal(absent.canExecute, false)
  assert.ok(absent.blockedReasons.includes('governed_contract_absent'))

  const governedBinding = createResetPreviewBinding({
    id: 'b1', actorId: 'a1', targetId: LODGE_A, mode: 'full_demo_reset', days: 30,
    counts: COUNTS, revision: REVISION, auditIdentity: 'audit:none', nowMs: 1000,
    governedContractAvailable: true
  })
  // Top-level availability without the binding flag (stale/foreign preview) fails closed.
  const mismatched = evaluateTestResetEligibility({
    featureState: 'enabled', auditState: 'ok', binding, resetApproved: true, confirmationValid: true,
    governedContractAvailable: true
  })
  assert.equal(mismatched.canExecute, false)
  assert.ok(mismatched.blockedReasons.includes('governed_contract_absent'))

  const ok = evaluateTestResetEligibility({
    featureState: 'enabled', auditState: 'ok', binding: governedBinding, resetApproved: true,
    confirmationValid: true, governedContractAvailable: true
  })
  assert.equal(ok.canExecute, true)
})

// ── Source contracts: every layer consumes/latches before competing awaits ──

test('CC24 source: IPC handler latches synchronously before capability await and injects trusted identity', () => {
  const index = read('src/main/index.js')
  assert.match(index, /const testResetBindingsInFlight = new Set\(\)/)
  const handler = index.slice(
    index.indexOf("ipcMain.handle('admin:runTestDataReset'"),
    index.indexOf("ipcMain.handle('admin:getTestDataResetAudit'")
  )
  const latchAt = handler.indexOf('testResetBindingsInFlight.add(bindingId)')
  const capabilityAt = handler.indexOf("await requireCapability('command_central.destructive.manage')")
  assert.ok(latchAt > -1 && capabilityAt > -1 && latchAt < capabilityAt, 'latch must be taken before the first competing await')
  assert.match(handler, /testResetBindingsInFlight\.delete\(bindingId\)/)
  assert.match(handler, /actor_id: admin\.id/)
  assert.match(handler, /fresh_auth_at: new Date\(\)\.toISOString\(\)/)
  assert.match(handler, /already in progress\. No reset was performed/)
})

test('CC24 source: renderer double-click latch flips before any await; preview binds the reason', () => {
  const renderer = read('src/renderer/src/components/AdminCentral.jsx')
  const resetSlice = renderer.slice(
    renderer.indexOf('const runReset = async () => {'),
    renderer.indexOf('const loadLodgeState') === -1
      ? renderer.indexOf('return (', renderer.indexOf('const runReset = async () => {'))
      : renderer.indexOf('return (', renderer.indexOf('const runReset = async () => {'))
  )
  const latchAt = resetSlice.indexOf('runResetLatchRef.current = true')
  const firstAwaitAt = resetSlice.indexOf('await window.api.admin.runTestDataReset')
  assert.ok(latchAt > -1 && firstAwaitAt > -1 && latchAt < firstAwaitAt, 'renderer latch must flip synchronously before dispatch')
  assert.match(renderer, /governedContractAvailable/)
  assert.match(renderer, /reason: form\.reason/)
  assert.match(renderer, /onChange=\{\(e\) => editForm\(\{ reason: e\.target\.value \}\)\}/)
  assert.match(renderer, /recovered_from_lost_response/)
})

test('CC24 source: main domain dispatches only the governed RPCs, never the legacy reset', () => {
  const admin = read('src/main/domains/admin.js')
  assert.doesNotMatch(admin, /\.rpc\('reset_test_data'/, 'legacy RPC dispatch must be gone from the domain')
  assert.match(admin, /\.rpc\('cc_create_test_reset_preview'/)
  assert.match(admin, /\.rpc\('cc_run_governed_test_reset'/)
  assert.match(admin, /\.rpc\('cc_get_test_reset_receipt'/)
  assert.match(admin, /governedContractAvailable: false/, 'diagnostics fallback binding must be unexecutable')
  assert.match(admin, /createTestResetRunner/)
})

test('CC24 SQL source contract: governed transaction binds exact previewed set, audits atomically, retires legacy', () => {
  const files = readdirSync(new URL('../supabase/migrations', import.meta.url))
  const name = files.find((f) => f.includes('command_central_governed_test_reset'))
  assert.ok(name, 'governed migration present')
  assert.ok(name > '20261210120000_bar_pos_entitlement_projection.sql', `migration timestamp must follow the previous maximum, got ${name}`)
  const sql = read(`supabase/migrations/${name}`)

  assert.match(sql, /create table if not exists public\.cc_disposable_test_lodges/)
  assert.match(sql, /environment_marker = 'disposable_test'/)
  assert.match(sql, /create table if not exists public\.cc_test_reset_previews/)
  assert.match(sql, /DEPLOYMENT GATE/)

  const runStart = sql.indexOf('create or replace function public.cc_run_governed_test_reset')
  const receiptStart = sql.indexOf('create or replace function public.cc_get_test_reset_receipt')
  assert.ok(runStart > -1 && receiptStart > runStart)
  const runSql = sql.slice(runStart, receiptStart)

  // Fresh elevation + disposable classification revalidated in-transaction.
  assert.match(runSql, /_command_central_require_fresh_master_admin/)
  assert.match(runSql, /cc_disposable_test_lodges/)
  assert.match(runSql, /test_mode_enabled_for_lodge/)
  // Preview identity/scope bound and single-use marking.
  assert.match(runSql, /preview_digest/)
  assert.match(runSql, /status = 'used'/)
  assert.match(runSql, /already been used/)
  // Exact-set locking (preview row + every target table), no recompute-as-selection.
  assert.match(runSql, /for update/)
  assert.match(runSql, /target set changed since preview/)
  assert.doesNotMatch(runSql, /_cc_test_reset_preview_targets/, 'execution must not re-select targets via the preview-time helper')
  assert.doesNotMatch(runSql, /delete from public\.financial_audit_log/i, 'original audit evidence is never deleted')
  // One operation claim + terminal receipt + immutable audit rows, same function/transaction.
  assert.match(runSql, /command_central_claim_operation/)
  assert.match(runSql, /command_central_complete_operation/)
  assert.match(runSql, /insert into public\.test_data_reset_audit/)
  assert.match(runSql, /insert into public\.lodge_reset_event/)
  assert.match(runSql, /insert into public\.command_central_audit_events/)
  assert.match(runSql, /'test_data_reset\.run'/)
  assert.match(runSql, /replayed/)

  // Receipt lookup exists for lost-response recovery under the same operation id.
  const receiptSql = sql.slice(receiptStart)
  assert.match(receiptSql, /command_central_operations/)
  assert.match(receiptSql, /'found', (true|false)/)

  // Legacy entry points: reset retired to a stub; diagnostics/audit service-role only.
  assert.match(sql, /Legacy reset_test_data is retired/)
  assert.match(sql, /revoke all on function public\.reset_test_data\(uuid, text, integer, text, text, uuid\) from public, anon, authenticated/)
  assert.match(sql, /revoke all on function public\.get_test_data_reset_preview\(uuid, text, integer\) from public, anon, authenticated/)
  assert.match(sql, /revoke all on function public\.get_test_data_reset_audit\(uuid, integer\) from public, anon, authenticated/)
  assert.match(sql, /grant execute on function public\.cc_run_governed_test_reset\(jsonb\) to service_role/)
  assert.match(sql, /grant execute on function public\.cc_create_test_reset_preview\(jsonb\) to service_role/)
  assert.match(sql, /grant execute on function public\.cc_get_test_reset_receipt\(jsonb\) to service_role/)
})
