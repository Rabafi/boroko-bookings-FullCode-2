import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  availableManagedSetupWorkflows,
  decodePaymentDashboardResult,
  decodeProviderConfigResult,
  decodeVerificationResult,
  legacyManagedDraftKey,
  managedSetupFormKey,
  managedSetupUnavailableNotice,
  migrateAmbiguousManagedDraft,
  readManagedDraft,
  redactProviderConfigRow,
  reviewManagedDraftKey,
  sanitizeManagedDraft,
  scopedManagedDraftKey,
  writeManagedDraft
} from '../src/renderer/src/utils/managedSetup.js'
import {
  createResetPreviewBinding,
  evaluateTestResetEligibility,
  maskDiagnosticId,
  resetPreviewFingerprint,
  validateResetPreviewBinding
} from '../src/shared/testResetGuard.js'
import { destinationForSection, CC_ADVANCED_DESTINATIONS } from '../src/renderer/src/components/command-central/destinations.js'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)) },
    removeItem: (key) => { map.delete(key) }
  }
}

// ── CC22: product-scoped workflow availability ──────────────────────────────

test('CC22 managed setup shows workflows only for the selected product', () => {
  assert.deepEqual(availableManagedSetupWorkflows('lodge-camp').map((w) => w.id), ['website', 'payment-readiness', 'gateway'])
  assert.deepEqual(availableManagedSetupWorkflows('hotel').map((w) => w.id), ['website', 'payment-readiness', 'gateway'])
  // Bar/Restaurant: no managed-setup catalogue, no hosted-payment dependency.
  assert.deepEqual(availableManagedSetupWorkflows('hospitality-pos'), [])
  assert.deepEqual(availableManagedSetupWorkflows(''), [])
  assert.deepEqual(availableManagedSetupWorkflows(null), [])

  const notice = managedSetupUnavailableNotice('Bar')
  assert.match(notice, /not a Bar add-on catalogue/)
  assert.match(notice, /does not depend on hosted payment setup/)
})

test('CC22 form key separates operator, tenant, product and workflow (no fallback)', () => {
  const base = { operatorId: 'op-1', tenantId: 'tenant-a', productId: 'hotel', workflowId: 'website' }
  const key = managedSetupFormKey(base)
  assert.equal(key, managedSetupFormKey({ ...base }))
  assert.notEqual(key, managedSetupFormKey({ ...base, operatorId: 'op-2' }))
  assert.notEqual(key, managedSetupFormKey({ ...base, tenantId: 'tenant-b' }))
  assert.notEqual(key, managedSetupFormKey({ ...base, productId: 'lodge-camp' }))
  assert.notEqual(key, managedSetupFormKey({ ...base, workflowId: 'payment-readiness' }))
  // Encoded separators cannot smuggle one component into another.
  assert.notEqual(
    managedSetupFormKey({ ...base, operatorId: 'a:b', tenantId: 'c' }),
    managedSetupFormKey({ ...base, operatorId: 'a', tenantId: 'b:c' })
  )
  for (const missing of ['operatorId', 'tenantId', 'productId', 'workflowId']) {
    assert.equal(managedSetupFormKey({ ...base, [missing]: '' }), null, `${missing} must fail closed`)
    assert.equal(managedSetupFormKey({ ...base, [missing]: '  ' }), null, `${missing} blank must fail closed`)
  }
  assert.equal(managedSetupFormKey({}), null)
})

// ── CC22: nonsecret drafts and ambiguous legacy migration ───────────────────

test('CC22 drafts are nonsecret-only (allowlist strips secrets and unknown fields)', () => {
  const dirty = {
    owner: 'Ada',
    targetDate: '2026-12-20',
    notes: 'provider details pending',
    completed: ['task one', 'task one', 42, ''],
    secret_key: 'sk_live_should_never_persist',
    webhook_secret: 'whsec_should_never_persist',
    api_token: 'tok_should_never_persist',
    unexpected: { nested: true }
  }
  const clean = sanitizeManagedDraft(dirty)
  assert.equal(clean.owner, 'Ada')
  assert.equal(clean.targetDate, '2026-12-20')
  assert.deepEqual(clean.completed, ['task one'])
  assert.equal(JSON.stringify(clean).includes('should_never_persist'), false)
  assert.equal('secret_key' in clean, false)
  assert.equal('unexpected' in clean, false)
  assert.equal(sanitizeManagedDraft({ targetDate: '20/12/2026' }).targetDate, '')
  assert.deepEqual(sanitizeManagedDraft(null), { owner: '', targetDate: '', notes: '', completed: [], updatedAt: null, operationId: null })
})

test('CC22-A ambiguous legacy draft migrates to review and never displays under a new target', () => {
  const legacyKey = legacyManagedDraftKey('custom_website', 'tenant-a')
  const formKey = managedSetupFormKey({ operatorId: 'op-1', tenantId: 'tenant-a', productId: 'hotel', workflowId: 'website' })
  const storage = fakeStorage({
    [legacyKey]: JSON.stringify({ owner: 'Old Owner', notes: 'draft from before keying', secret_key: 'sk_hidden' })
  })

  const result = migrateAmbiguousManagedDraft(storage, { workflowKey: 'custom_website', lodgeId: 'tenant-a', nowIso: '2026-12-14T00:00:00.000Z' })
  assert.equal(result.migrated, true)
  assert.equal(result.reviewKey, reviewManagedDraftKey('custom_website', 'tenant-a'))
  assert.equal(storage.getItem(legacyKey), null, 'legacy entry removed after review copy is safe')

  const review = JSON.parse(storage.getItem(result.reviewKey))
  assert.equal(review.draft.owner, 'Old Owner')
  assert.equal(JSON.stringify(review).includes('sk_hidden'), false, 'review copy is nonsecret-only')

  // The new scoped form sees nothing: the migrated draft is not applied.
  assert.equal(readManagedDraft(storage, scopedManagedDraftKey(formKey)), null)
  // A second visit is a no-op (already migrated).
  assert.equal(migrateAmbiguousManagedDraft(storage, { workflowKey: 'custom_website', lodgeId: 'tenant-a' }).migrated, false)
})

test('CC22-A storage-full migration leaves the legacy entry in place and reports failure', () => {
  const legacyKey = legacyManagedDraftKey('payment_gateway', 'tenant-a')
  const storage = fakeStorage({ [legacyKey]: JSON.stringify({ owner: 'Ada' }) })
  storage.setItem = () => { throw new Error('QuotaExceededError') }
  const result = migrateAmbiguousManagedDraft(storage, { workflowKey: 'payment_gateway', lodgeId: 'tenant-a' })
  assert.equal(result.migrated, false)
  assert.match(result.error, /QuotaExceededError/)
  assert.notEqual(storage.getItem(legacyKey), null, 'legacy entry retained when the review copy cannot be written')

  const write = writeManagedDraft(storage, scopedManagedDraftKey('cc22:v1:x'), { owner: 'Ada', password: 'nope' })
  assert.equal(write.ok, false)
  assert.match(write.error, /QuotaExceededError/)
})

// ── CC22: payment decoding separates provider config from dashboard ─────────

test('CC22-B provider config decodes independently and redacts secrets without copying clean rows', () => {
  const cleanRows = [{ id: '1', provider: 'paygate', mode: 'test' }]
  const bare = decodeProviderConfigResult(cleanRows)
  assert.equal(bare.ok, true)
  assert.equal(bare.configs, cleanRows, 'unchanged rows keep identity')

  const wrapped = decodeProviderConfigResult({ data: [{ id: '2', provider: 'dpo', secret_key: 'sk_live', webhook_secret: 'whsec_x' }] })
  assert.equal(wrapped.ok, true)
  assert.equal(wrapped.configs[0].provider, 'dpo')
  assert.equal('secret_key' in wrapped.configs[0], false)
  assert.equal('webhook_secret' in wrapped.configs[0], false)

  const empty = decodeProviderConfigResult([])
  assert.equal(empty.ok, true)
  assert.equal(empty.empty, true, 'a valid empty list is a distinct success')

  for (const [result, message] of [
    [undefined, 'Provider configuration request failed'],
    [null, 'Provider configuration request returned no data'],
    [{ error: 'gateway refused' }, 'gateway refused'],
    [{ success: false, error: 'refused' }, 'refused'],
    [{ data: 'not-a-list' }, 'Provider configuration did not return a provider list']
  ]) {
    const decoded = decodeProviderConfigResult(result)
    assert.equal(decoded.ok, false, JSON.stringify(result))
    assert.equal(decoded.error, message)
    assert.deepEqual(decoded.configs, [])
  }
  assert.equal(decodeProviderConfigResult(undefined, 'socket lost').error, 'socket lost')
  assert.equal(redactProviderConfigRow('malformed-row'), 'malformed-row')
})

test('CC22-B a failed dashboard never hides known provider settings (and vice versa)', () => {
  const providers = decodeProviderConfigResult([{ id: '1', provider: 'paygate' }])
  const dashboard = decodePaymentDashboardResult(undefined, 'dashboard RPC timeout')
  assert.equal(providers.ok, true)
  assert.equal(providers.configs.length, 1, 'known settings stay known')
  assert.equal(dashboard.ok, false)
  assert.equal(dashboard.error, 'dashboard RPC timeout')
  assert.deepEqual(dashboard.dashboard, { recent_transactions: [], pending_transactions: [], failed_transactions: [] })

  const rawDashboard = { recent_transactions: [{ id: 't1' }], pending_transactions: [], failed_transactions: [] }
  const okDashboard = decodePaymentDashboardResult(rawDashboard)
  assert.equal(okDashboard.ok, true)
  assert.equal(okDashboard.dashboard, rawDashboard)
  assert.equal(decodePaymentDashboardResult({ error: 'cache refused' }).ok, false)
  assert.equal(decodePaymentDashboardResult(null).ok, false)
})

test('CC22 verification results decode to display-safe fields only', () => {
  const decoded = decodeVerificationResult({ verified: true, provider: 'paygate', reason: 'ok', signature: 'sig_raw', extra: 'drop-me' })
  assert.deepEqual(decoded, { verified: true, provider: 'paygate', reason: 'ok' })
  assert.equal(JSON.stringify(decoded).includes('sig_raw'), false)
  assert.equal(JSON.stringify(decoded).includes('drop-me'), false)
  assert.deepEqual(
    decodeVerificationResult({ verified: 'truthy', reason: 7 }),
    { verified: false, provider: null, reason: 'Verification failed.' }
  )
  assert.equal(decodeVerificationResult(null).verified, false)
})

// ── CC24: eligibility decisions ─────────────────────────────────────────────

test('CC24-A authorised enable is separate from approval to reset', () => {
  const binding = createResetPreviewBinding({
    id: 'binding-1', actorId: 'actor-1', targetId: 'lodge-a', mode: 'full_demo_reset', days: 30,
    counts: { bookings: 2 }, revision: 'full_demo_reset|', auditIdentity: 'audit:none', nowMs: 1000,
    governedContractAvailable: true
  })

  // Enabled + authorised to enable, but no bound preview / reset approval:
  // preview is allowed, execution is not.
  const enabledOnly = evaluateTestResetEligibility({
    featureState: 'enabled', auditState: 'ok', authorisedToEnable: true, resetApproved: false, confirmationValid: true
  })
  assert.equal(enabledOnly.canPreview, true)
  assert.equal(enabledOnly.canExecute, false)
  assert.ok(enabledOnly.blockedReasons.includes('preview_missing'))
  assert.ok(enabledOnly.blockedReasons.includes('reset_not_approved'))

  const approved = evaluateTestResetEligibility({
    featureState: 'enabled', auditState: 'ok', binding, resetApproved: true, confirmationValid: true, authorisedToEnable: true,
    governedContractAvailable: true
  })
  assert.equal(approved.canExecute, true)
  assert.deepEqual(approved.blockedReasons, [])

  const noConfirmation = evaluateTestResetEligibility({
    featureState: 'enabled', auditState: 'ok', binding, resetApproved: true, confirmationValid: false
  })
  assert.equal(noConfirmation.canExecute, false)
  assert.ok(noConfirmation.blockedReasons.includes('confirmation_missing'))
})

test('CC24-A unknown feature state and failed audit reads block preview and execution', () => {
  for (const [input, reason] of [
    [{ featureState: 'unknown', auditState: 'ok' }, 'feature_unknown'],
    [{ featureState: 'error', auditState: 'ok' }, 'feature_error'],
    [{ featureState: 'disabled', auditState: 'ok' }, 'feature_disabled'],
    [{ featureState: 'enabled', auditState: 'error' }, 'audit_failed'],
    [{ featureState: 'enabled', auditState: 'unknown' }, 'audit_unknown']
  ]) {
    const decision = evaluateTestResetEligibility({ ...input, binding: { id: 'b' }, resetApproved: true, confirmationValid: true, authorisedToEnable: true })
    assert.equal(decision.canPreview, false, JSON.stringify(input))
    assert.equal(decision.canExecute, false, JSON.stringify(input))
    assert.ok(decision.blockedReasons.includes(reason), JSON.stringify(input))
  }
  // Enable remains possible only from a known-disabled state by an authorised actor.
  assert.equal(evaluateTestResetEligibility({ featureState: 'disabled', auditState: 'ok', authorisedToEnable: true }).canEnable, true)
  assert.equal(evaluateTestResetEligibility({ featureState: 'disabled', auditState: 'ok', authorisedToEnable: false }).canEnable, false)
  assert.equal(evaluateTestResetEligibility({ featureState: 'unknown', auditState: 'ok', authorisedToEnable: true }).canEnable, false)
})

// ── CC24: bound preview validation / invalidation ───────────────────────────

test('CC24-A preview fingerprint is canonical across key order and count types', () => {
  const base = { actorId: 'actor-1', targetId: 'lodge-a', mode: 'recent_activity', days: 7, revision: 'r1', auditIdentity: 'a1' }
  assert.equal(
    resetPreviewFingerprint({ ...base, counts: { bookings: 2, customers: 1 } }),
    resetPreviewFingerprint({ ...base, counts: { customers: '1', bookings: '2' } })
  )
  assert.notEqual(
    resetPreviewFingerprint({ ...base, counts: { bookings: 2 } }),
    resetPreviewFingerprint({ ...base, counts: { bookings: 3 } })
  )
})

test('CC24-A any edit, scope change, new data, expiry or replay invalidates the binding', () => {
  const binding = createResetPreviewBinding({
    id: 'binding-1', actorId: 'actor-1', targetId: 'lodge-a', mode: 'recent_activity', days: 7,
    counts: { bookings: 2, customers: 1 }, revision: 'recent_activity|2026-11-01', auditIdentity: 'audit-9|2026-12-01',
    nowMs: 1000, ttlMs: 60000
  })
  const current = {
    binding, actorId: 'actor-1', targetId: 'lodge-a', mode: 'recent_activity', days: 7,
    counts: { customers: 1, bookings: 2 }, revision: 'recent_activity|2026-11-01', auditIdentity: 'audit-9|2026-12-01', nowMs: 2000
  }
  assert.deepEqual(validateResetPreviewBinding(current), { ok: true, reasons: [] })

  for (const [patch, reason] of [
    [{ actorId: 'actor-2' }, 'preview_actor_mismatch'],
    [{ targetId: 'lodge-b' }, 'preview_target_mismatch'],
    [{ mode: 'full_demo_reset' }, 'preview_mode_mismatch'],
    [{ days: 30 }, 'preview_days_mismatch'],
    [{ auditIdentity: 'audit-10|2026-12-02' }, 'preview_audit_mismatch'],
    [{ counts: { bookings: 2, customers: 2 } }, 'preview_counts_mismatch'],
    [{ nowMs: 1000 + 60000 + 1 }, 'preview_expired'],
    [{ consumed: true }, 'preview_consumed']
  ]) {
    const result = validateResetPreviewBinding({ ...current, ...patch })
    assert.equal(result.ok, false, JSON.stringify(patch))
    assert.ok(result.reasons.includes(reason), `${reason} expected in ${result.reasons.join(',')}`)
  }
  assert.deepEqual(validateResetPreviewBinding({ ...current, binding: null }), { ok: false, reasons: ['preview_missing'] })
})

test('CC24 masked diagnostics never render raw emails or full identifiers', () => {
  assert.equal(maskDiagnosticId('operator@example.com'), 'o***@example.com')
  assert.equal(maskDiagnosticId('12345678-1234-5678-1234-567812345678'), '1234…5678')
  assert.equal(maskDiagnosticId(''), '—')
  assert.equal(maskDiagnosticId(null), '—')
})

// ── CC22/CC24 source contracts ──────────────────────────────────────────────

test('CC22 source: Managed setup replaces the placeholder and keys every form', () => {
  const adminCentral = read('src/renderer/src/components/AdminCentral.jsx')
  assert.match(adminCentral, /function ManagedSetup\(/)
  assert.doesNotMatch(adminCentral, /Implementation & Add-ons/)
  assert.doesNotMatch(adminCentral, /reserved for Tsa Bonno-managed add-on setup/)
  assert.match(adminCentral, /key=\{formKeyFor\(activeWorkflow\.id\)\}/)
  assert.match(adminCentral, /<PaymentGatewayConfig key=\{formKeyFor\(activeWorkflow\.id\)\} lodgeId=\{selectedLodgeId\} commandCentral \/>/)
  assert.match(adminCentral, /<ManagedSetup companies=\{companies\} \/>/)

  const workspace = read('src/renderer/src/components/EnterpriseWorkflowWorkspace.jsx')
  assert.match(workspace, /migrateAmbiguousManagedDraft/)
  assert.match(workspace, /operation_id: operationId/)
  assert.match(workspace, /not a verified launch/)

  const gateway = read('src/renderer/src/components/PaymentGatewayConfig.jsx')
  assert.match(gateway, /disabled=\{commandCentral\}/)
  assert.match(gateway, /does not carry the selected lodge/)
  assert.doesNotMatch(gateway, /JSON\.stringify\(testResult/)
})

test('CC24 source: reset leaves the search/bulk group and execution requires the trusted binding', () => {
  const adminCentral = read('src/renderer/src/components/AdminCentral.jsx')
  const toolsSlice = adminCentral.slice(adminCentral.indexOf('function AdminTools'), adminCentral.indexOf('function FinanceOffice'))
  assert.doesNotMatch(toolsSlice, /test-reset/)
  assert.match(adminCentral, /section === 'test-reset' && <ErrorBoundary><TestResetMaintenance companies=\{companies\} \/>/)
  assert.match(adminCentral, /preview_binding_id: binding\.id/)
  const resetSlice = adminCentral.slice(adminCentral.indexOf('function TestResetMaintenance'), adminCentral.indexOf('// ═', adminCentral.indexOf('function TestResetMaintenance')))
  assert.doesNotMatch(resetSlice, /\.catch\(\(\) => \[\]\)/, 'feature/audit reads must not swallow failures into empty state')
  assert.doesNotMatch(resetSlice, /setTestModeEnabled\(/, 'no optimistic visibility flag as proof of state')

  const mainAdmin = read('src/main/domains/admin.js')
  const runSlice = mainAdmin.slice(mainAdmin.indexOf('export async function runTestDataReset'), mainAdmin.indexOf('export async function getTestDataResetAudit'))
  assert.match(runSlice, /runGovernedTestReset/)
  assert.doesNotMatch(mainAdmin, /\.rpc\('reset_test_data'/, 'legacy reset RPC must never be dispatched')
  assert.match(mainAdmin, /cc_run_governed_test_reset/)
  assert.match(mainAdmin, /cc_create_test_reset_preview/)
  assert.match(mainAdmin, /governed_contract_available/)
  assert.match(mainAdmin, /reset_preview_binding: binding/)

  // Execution orchestration lives in the injectable runner (testable
  // under plain node without Electron): sync consume first, validate,
  // single governed dispatch, receipt recovery, refresh-pending state.
  const runner = read('src/main/domains/testResetExecution.js')
  assert.match(runner, /consumeResetPreviewBindingOnce/)
  assert.match(runner, /validateResetPreviewBinding/)
  assert.match(runner, /preview_binding_id/)
  assert.match(runner, /No reset was performed/)
  assert.match(runner, /refresh_pending/)
  assert.match(runner, /lookupReceipt/)
  assert.match(runner, /recovered_from_lost_response/)

  assert.equal(destinationForSection('test-reset').itemId, 'test-reset')
  assert.ok(CC_ADVANCED_DESTINATIONS.some((d) => d.id === 'test-reset' && d.label === 'Test Reset'))
  assert.equal(CC_ADVANCED_DESTINATIONS.find((d) => d.id === 'admin-tools').tip.includes('test reset'), false)
})
