import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createNoticeState,
  diagnosticIdFor,
  listNotices,
  normalizeNoticeInput,
  noticeFingerprint,
  noticeKey,
  noticeScopeKey,
  resolveNotice,
  upsertNotice,
} from '../../src/shared/noticeCenter.js'

// NEXT-05 typed issue store: kind/code/source/scopeKey/entityId/operationId/
// firstSeen/lastSeen/occurrences/severity/audience/blockingActions/
// retryPolicy/evidenceRevision, fingerprint coalescing, and resolution
// only on strictly newer evidence for the same scope+fingerprint.

const scope = { businessId: 'biz-1', outletId: 'outlet-1', generation: 'gen-1', audience: 'operator' }

const transientRead = (overrides = {}) => ({
  scope,
  subsystem: 'menu',
  entityId: 'menu-list',
  kind: 'transient-read',
  code: 'read-failed',
  reason: 'read-failed',
  severity: 'degraded',
  retryPolicy: 'auto-read',
  message: 'Menu could not be refreshed.',
  ...overrides,
})

test('typed store: 30 repeated polls coalesce to one issue with occurrences=30', () => {
  let state = createNoticeState()
  let announcedCount = 0
  for (let i = 0; i < 30; i += 1) {
    const result = upsertNotice(state, transientRead(), 1000 + i)
    state = result.state
    if (result.announced) announcedCount += 1
  }
  const notices = listNotices(state)
  assert.equal(notices.length, 1)
  assert.equal(notices[0].occurrences, 30)
  assert.equal(notices[0].count, 30, 'legacy count alias tracks occurrences')
  assert.equal(notices[0].firstSeen, 1000)
  assert.equal(notices[0].lastSeen, 1029)
  assert.equal(announcedCount, 1, 'only the first display announces; mere repeats do not re-announce')
  // Typed fields are present and stable.
  const notice = notices[0]
  for (const field of ['kind', 'code', 'source', 'scopeKey', 'entityId', 'operationId', 'firstSeen', 'lastSeen', 'occurrences', 'severity', 'audience', 'blockingActions', 'retryPolicy', 'evidenceRevision', 'diagnosticId', 'fingerprint']) {
    assert.ok(field in notice, `notice carries typed field ${field}`)
  }
  assert.equal(notice.kind, 'transient-read')
  assert.equal(notice.code, 'read-failed')
  assert.equal(notice.source, 'menu')
  assert.equal(notice.retryPolicy, 'auto-read')
  assert.equal(notice.audience, 'operator')
  assert.equal(notice.scopeKey, 'biz-1|gen-1|outlet-1|operator')
  assert.equal(notice.key, notice.fingerprint)
  assert.equal(notice.key, noticeKey(transientRead()))
})

test('typed store: malformed kinds/severities/audiences fall back safely, never to auto-retry', () => {
  const normalized = normalizeNoticeInput({
    scope: { businessId: 'biz-1', outletId: 'outlet-1' },
    subsystem: 'stock', reason: 'weird-thing', kind: 'bogus-kind',
    severity: 'catastrophic', audience: 'everybody', retryPolicy: 'sometimes',
    message: 'Odd producer output.',
  })
  assert.equal(normalized.kind, 'unknown')
  assert.equal(normalized.retryPolicy, 'manual', 'unknown kinds are manual-only for retry')
  assert.equal(normalized.severity, 'info')
  assert.equal(normalized.audience, 'operator')
  assert.equal(normalized.code, 'weird-thing')
  assert.equal(normalized.evidenceRevision, 0)

  const fieldError = normalizeNoticeInput(transientRead({ kind: 'field-error', retryPolicy: undefined }))
  assert.equal(fieldError.retryPolicy, 'never', 'field errors are never auto-retried by default')
  const pending = normalizeNoticeInput(transientRead({ kind: 'pending-intent', code: 'unresolved-payment', operationId: 'op-1', retryPolicy: undefined }))
  assert.equal(pending.retryPolicy, 'never', 'pending intents are never auto-retried by default')
  assert.deepEqual(pending.blockingActions, ['charge-again'])

  const blocked = normalizeNoticeInput(transientRead({ blockingActions: ['charge-again', ' charge-again ', 42, '', 'refund'] }))
  assert.deepEqual(blocked.blockingActions, ['charge-again', 'refund'], 'blocking actions are sanitised and de-duplicated')
})

test('typed store: two distinct operationIds never merge (pending intent or unresolved money)', () => {
  for (const flavour of [
    { kind: 'pending-intent', code: 'unresolved-payment', severity: 'degraded', reason: 'unresolved-payment' },
    { kind: 'pending-intent', code: 'outcome-unknown', severity: 'unresolved-money', reason: 'outcome-unknown' },
  ]) {
    let state = createNoticeState()
    for (let i = 0; i < 5; i += 1) {
      for (const operationId of ['op-pay-1', 'op-pay-2']) {
        state = upsertNotice(state, {
          scope, subsystem: 'payments', entityId: operationId, operationId, requestId: operationId,
          message: 'Unresolved payment operation — check before charging again.', ...flavour,
        }, 2000 + i).state
      }
    }
    const notices = listNotices(state)
    assert.equal(notices.length, 2, `${flavour.code}: distinct operations stay distinct`)
    assert.deepEqual(notices.map((notice) => notice.occurrences).sort(), [5, 5])
    assert.equal(new Set(notices.map((notice) => notice.fingerprint)).size, 2)
  }
  // An unidentified pending intent (producer contract violation) fails
  // closed: it coalesces with nothing, so it can never hide another one.
  let state = createNoticeState()
  const anonymous = { scope, subsystem: 'payments', kind: 'pending-intent', code: 'unresolved-payment', reason: 'unresolved-payment', severity: 'unresolved-money', message: 'Unresolved payment.' }
  state = upsertNotice(state, anonymous, 3000).state
  state = upsertNotice(state, anonymous, 3001).state
  assert.equal(listNotices(state).length, 2)
})

test('fingerprint: business/generation/outlet/audience/resource/cause/operation each split identity', () => {
  const base = transientRead({ operationId: 'op-1' })
  const variants = [
    transientRead({ operationId: 'op-1', scope: { ...scope, businessId: 'biz-2' } }),
    transientRead({ operationId: 'op-1', scope: { ...scope, generation: 'gen-2' } }),
    transientRead({ operationId: 'op-1', scope: { ...scope, outletId: 'outlet-2' } }),
    transientRead({ operationId: 'op-1', scope: { ...scope, audience: 'manager' } }),
    transientRead({ operationId: 'op-1', subsystem: 'stock' }),
    transientRead({ operationId: 'op-1', entityId: 'other-list' }),
    transientRead({ operationId: 'op-1', code: 'other-cause', reason: 'other-cause' }),
    transientRead({ operationId: 'op-2' }),
  ]
  const fingerprints = new Set([noticeFingerprint(base), ...variants.map((variant) => noticeFingerprint(variant))])
  assert.equal(fingerprints.size, 1 + variants.length, 'every typed dimension changes the fingerprint')
  assert.equal(noticeFingerprint(transientRead({ operationId: 'op-1' })), noticeFingerprint(base), 'identical typed identity coalesces')
  assert.equal(noticeScopeKey(base), 'biz-1|gen-1|outlet-1|operator')
  assert.notEqual(noticeScopeKey(transientRead({ scope: { ...scope, generation: 'gen-2' } })), noticeScopeKey(base))
})

test('resolution: only strictly newer evidenceRevision for the same scope+fingerprint resolves', () => {
  let state = upsertNotice(createNoticeState(), transientRead({ evidenceRevision: 5 }), 4000).state
  const notice = listNotices(state)[0]
  for (const stale of [4, 5]) {
    const after = resolveNotice(state, notice.key, { source: 'verified-read', evidenceRevision: stale })
    assert.equal(listNotices(after).length, 1, `evidenceRevision ${stale} is not newer than stored 5`)
  }
  // Wrong scope never resolves this fingerprint, even with newer evidence.
  const wrongScope = resolveNotice(state, notice.fingerprint, { source: 'verified-read', evidenceRevision: 99, scopeKey: 'biz-1|gen-1|outlet-2|operator' })
  assert.equal(listNotices(wrongScope).length, 1)
  const rightScope = resolveNotice(state, notice.fingerprint, { source: 'verified-read', evidenceRevision: 6, scopeKey: notice.scopeKey })
  assert.equal(listNotices(rightScope).length, 0)

  // Money additionally still requires receipt/provider evidence.
  let money = upsertNotice(createNoticeState(), {
    scope, subsystem: 'payments', entityId: 'op-m1', operationId: 'op-m1', requestId: 'op-m1',
    kind: 'pending-intent', code: 'unresolved-payment', reason: 'unresolved-payment',
    severity: 'unresolved-money', evidenceRevision: 5, message: 'Unresolved payment operation.',
  }, 4100).state
  money = resolveNotice(money, listNotices(money)[0].key, { source: 'verified-read', evidenceRevision: 99 })
  assert.equal(listNotices(money).length, 1, 'generic read never resolves money, whatever the revision')
  money = resolveNotice(money, listNotices(money)[0].fingerprint, { source: 'receipt', evidenceRevision: 5 })
  assert.equal(listNotices(money).length, 1, 'equal revision receipt is stale')
  money = resolveNotice(money, listNotices(money)[0].fingerprint, { source: 'receipt', evidenceRevision: 6 })
  assert.equal(listNotices(money).length, 0)

  // Legacy callers that supply no revision keep the source-only rules.
  let legacy = upsertNotice(createNoticeState(), transientRead(), 4200).state
  legacy = resolveNotice(legacy, listNotices(legacy)[0].key, { source: 'verified-read' })
  assert.equal(listNotices(legacy).length, 0)
})

test('typed store: stale re-observation neither lowers evidenceRevision nor downgrades severity', () => {
  let state = upsertNotice(createNoticeState(), transientRead({ severity: 'blocked-action', evidenceRevision: 10 }), 5000).state
  state = upsertNotice(state, transientRead({ severity: 'degraded', evidenceRevision: 3 }), 5100).state
  const notice = listNotices(state)[0]
  assert.equal(notice.evidenceRevision, 10)
  assert.equal(notice.severity, 'blocked-action')
  assert.equal(notice.occurrences, 2)
})

test('diagnostic ids are stable, fingerprint-derived, and never contain message secrets', () => {
  const withSecret = transientRead({ message: 'Staff PIN 9876 token super-secret-value rejected.' })
  const withoutSecret = transientRead({ message: 'Menu could not be refreshed.' })
  const a = upsertNotice(createNoticeState(), withSecret, 6000).notice
  const b = upsertNotice(createNoticeState(), withoutSecret, 6000).notice
  assert.match(a.diagnosticId, /^diag-[0-9a-f]{8}$/)
  assert.equal(a.diagnosticId, b.diagnosticId, 'message text never feeds the diagnostic id')
  assert.ok(!a.diagnosticId.includes('9876') && !a.diagnosticId.includes('super-secret'), 'diagnostic id carries no message content')
  assert.ok(!a.fingerprint.includes('9876') && !a.fingerprint.includes('super-secret'), 'fingerprint carries no message content')
  assert.equal(a.diagnosticId, diagnosticIdFor(a.fingerprint))
  const otherOperation = upsertNotice(createNoticeState(), transientRead({ operationId: 'op-other' }), 6000).notice
  assert.notEqual(a.diagnosticId, otherOperation.diagnosticId)
})
