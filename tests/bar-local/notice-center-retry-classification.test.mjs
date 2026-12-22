import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  classifyReadFailure,
  isPermanentReadFailure,
  isTransientReadFailure,
  useSelfHealingReadRetry,
} from '../../src/renderer/src/utils/selfHealingRetry.js'
import { createNoticeState, listNotices } from '../../src/shared/noticeCenter.js'
import {
  collapsedIssueToNoticeInput,
  healthIssueToNoticeInput,
  noticeInputSignature,
  pendingOperationToNoticeInput,
  reconcileNotices,
} from '../../src/shared/noticeCenterAdapter.js'
import { collapseHealthIssues } from '../../src/shared/systemHealthIssues.js'

// NEXT-05 retry classification + adapter wiring.
//
// CENTRAL INTEGRATION STILL REQUIRED (these files are owned by other
// agents; deliberately NOT edited here). Replace each generic
// Boolean(error) gate with isTransientReadFailure(<raw read error>),
// keeping the existing dirty-form guards verbatim, and retain the raw
// caught error instead of only its message string:
// 1. HposMyShift.jsx:356
//    active: Boolean(error) && !saving && !shift
//    -> active: isTransientReadFailure(readError) && !saving && !shift
//    Raw error site: refresh() catch (~L338-346) currently stores only
//    loadError?.message in `error`. Retain e.g. setReadError(loadError)
//    alongside setError(message); clear it on success. refresh() also
//    overwrites shift-dependent state, hence the !shift guard must stay.
// 2. HposMyCashup.jsx:46
//    active: Boolean(error) && !shift && cashCount === '' && !correctionShiftId && !saving
//    -> isTransientReadFailure(readError) && !shift && cashCount === '' && !correctionShiftId && !saving
//    Raw error site: refresh() catch (~L28) stores only e?.message.
//    WARNING: the errorAnchorRef effect (~L50-54) scrolls + focuses on
//    every new `error` value — gate it off for transient read retries
//    (or remove focus/scroll for retried reads) so a poll never steals
//    focus from the cash count. refresh() rewrites cashCount/notes on
//    rejected submissions, hence cashCount === '' guard must stay.
// 3. HposStock.jsx:303-306
//    active: Boolean(error) && !saving && !showCreate && !stockAction && !countAllOpen && !deliveryOpen
//    -> isTransientReadFailure(readError) && !saving && !showCreate && !stockAction && !countAllOpen && !deliveryOpen
//    Raw error sites: loadItems() stores only messages (~L223
//    outletError?.message, ~L244 authenticated-outlet literal, ~L273
//    itemsResult.reason?.message). Retain the raw reason/error object
//    (fail-closed: the L244 scope-verification error classifies
//    'unknown'/'manual' and will correctly stop auto-retrying).
// Equivalent hook form at each site:
//    useSelfHealingReadRetry({ error: readError, active: <same guards>, retry })

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const readRepo = (relativePath) => fs.readFileSync(path.join(repoRoot, relativePath), 'utf8')

test('classifier: network and 5xx read failures are transient auto-read', () => {
  const cases = [
    [new TypeError('Failed to fetch'), 'transient-read-failed'],
    [{ status: 503, message: 'Service Unavailable' }, 'server-unavailable'],
    [{ status: 500 }, 'server-unavailable'],
    [{ status: 502 }, 'server-unavailable'],
    [{ status: 429 }, 'transient-read-failed'],
    [{ status: 408 }, 'transient-read-failed'],
    [{ code: 'ECONNRESET' }, 'transient-read-failed'],
    [{ code: 'ETIMEDOUT', message: 'timed out' }, 'transient-read-failed'],
    [{ name: 'TimeoutError', message: 'timed out' }, 'transient-read-failed'],
    [{ response: { status: 504 } }, 'server-unavailable'],
    ['Stock could not be refreshed.', 'transient-read-failed'],
    ['Could not load your shift. Refresh and try again.', 'transient-read-failed'],
    ['Menu could not be loaded while offline.', 'transient-read-failed'],
  ]
  for (const [input, code] of cases) {
    const classified = classifyReadFailure(input)
    assert.equal(classified.transient, true, `${code} case must be transient: ${JSON.stringify(input)}`)
    assert.equal(classified.code, code)
    assert.equal(classified.kind, 'transient-read')
    assert.equal(classified.retryPolicy, 'auto-read')
    assert.equal(isTransientReadFailure(input), true)
    assert.equal(isPermanentReadFailure(input), false)
  }
})

test('classifier: validation and permission failures are permanent and never auto-retried', () => {
  const cases = [
    [{ status: 422, message: 'qty invalid' }, 'validation-failed', 'field-error'],
    [{ status: 400 }, 'validation-failed', 'field-error'],
    [{ code: 'VALIDATION_ERROR' }, 'validation-failed', 'field-error'],
    [{ name: 'ValidationError', message: 'bad field' }, 'validation-failed', 'field-error'],
    ['Enter a valid non-negative quantity for every line.', 'validation-failed', 'field-error'],
    ['Enter your Staff PIN to clock out.', 'validation-failed', 'field-error'],
    [{ status: 403 }, 'permission-denied', 'action-result'],
    [{ status: 401 }, 'permission-denied', 'action-result'],
    [{ code: 'PERMISSION_DENIED' }, 'permission-denied', 'action-result'],
    [new Error('Permission denied for this outlet'), 'permission-denied', 'action-result'],
    [{ status: 404 }, 'not-found', 'action-result'],
    [{ status: 409 }, 'conflict', 'action-result'],
    // Permanent wording wins even when transient words appear alongside.
    ['Permission denied after a network timeout', 'permission-denied', 'action-result'],
    [{ status: 403, message: 'network down, forbidden' }, 'permission-denied', 'action-result'],
  ]
  for (const [input, code, kind] of cases) {
    const classified = classifyReadFailure(input)
    assert.equal(classified.transient, false, `${code} case must not be transient`)
    assert.equal(classified.code, code)
    assert.equal(classified.kind, kind)
    assert.equal(classified.retryPolicy, 'never')
    assert.equal(isTransientReadFailure(input), false)
    assert.equal(isPermanentReadFailure(input), true)
  }
})

test('classifier: unknown and empty errors fail closed to manual, with secret-free diagnostic ids', () => {
  for (const empty of [null, undefined, '']) {
    const classified = classifyReadFailure(empty)
    assert.equal(classified.transient, false)
    assert.equal(classified.code, 'no-error')
    assert.equal(classified.retryPolicy, 'none')
  }
  const unknownInputs = [
    new Error('something odd happened'),
    { name: 'AbortError', message: 'The operation was aborted' },
    'The authenticated Bar outlet could not be verified. Refresh the local outlet list before relying on stock.',
    'PIN 9876 token super-secret-value rejected',
  ]
  for (const input of unknownInputs) {
    const classified = classifyReadFailure(input)
    assert.equal(classified.transient, false, 'unknown errors are never auto-retried by default')
    assert.equal(classified.code, 'unknown-read-failure')
    assert.equal(classified.kind, 'unknown')
    assert.equal(classified.retryPolicy, 'manual')
    assert.match(classified.diagnosticId, /^diag-[0-9a-f]{8}$/)
    const serialized = JSON.stringify(classified)
    assert.ok(!serialized.includes('9876') && !serialized.includes('super-secret'), 'no message content leaks into the classification')
  }
  // Unknown diagnostics depend only on code/status/name, never message text.
  assert.equal(
    classifyReadFailure('PIN 9876 token super-secret-value rejected').diagnosticId,
    classifyReadFailure('an entirely different unrecognised sentence').diagnosticId,
  )
  assert.equal(typeof useSelfHealingReadRetry, 'function')
})

test('adapter: producers emit NEXT-05 typed inputs (transient/denied/unknown/pending-intent)', () => {
  const scope = { businessId: 'biz-1', outletId: 'outlet-1' }
  const transient = healthIssueToNoticeInput({
    businessId: 'biz-1', source: 'readiness', cause: 'transient', deviceOrJobId: 'this-bar-service',
    severity: 'warning', message: 'Readiness could not be verified.', evidenceRevision: 7, generation: 'gen-9',
  }, scope)
  assert.equal(transient.kind, 'transient-read')
  assert.equal(transient.retryPolicy, 'auto-read')
  assert.equal(transient.code, 'transient')
  assert.equal(transient.evidenceRevision, 7)
  assert.equal(transient.generation, 'gen-9')
  assert.equal(transient.source, 'readiness')

  const denied = healthIssueToNoticeInput({
    businessId: 'biz-1', source: 'readiness', cause: 'denied', deviceOrJobId: 'this-bar-service',
    severity: 'danger', message: 'Permission refused.',
  }, scope)
  assert.equal(denied.kind, 'action-result')
  assert.equal(denied.retryPolicy, 'never')

  const odd = healthIssueToNoticeInput({
    businessId: 'biz-1', source: 'readiness', cause: 'mystery-cause', deviceOrJobId: 'this-bar-service',
    severity: 'warning', message: 'Something odd.',
  }, scope)
  assert.equal(odd.kind, 'unknown')
  assert.equal(odd.retryPolicy, 'manual')

  const groups = collapseHealthIssues([
    { business_id: 'biz-9', scope: 'financial_pos', message: 'Sale 12 failed', severity: 'error', at: '2026-12-13T10:00:00.000Z' },
  ])
  const collapsed = collapsedIssueToNoticeInput(groups[0], scope)
  assert.equal(collapsed.generation, String(groups[0].key).split('|')[1], 'RS09 epoch becomes the fingerprint generation')
  assert.equal(collapsed.kind, 'unknown')
  assert.equal(collapsed.retryPolicy, 'manual')

  const pending = pendingOperationToNoticeInput({ operation_id: 'op-pay-9', command: 'sale.commit' }, scope)
  assert.equal(pending.kind, 'pending-intent')
  assert.equal(pending.code, 'unresolved-payment')
  assert.equal(pending.retryPolicy, 'never')
  assert.deepEqual(pending.blockingActions, ['charge-again'])
  assert.equal(pending.source, 'payments')
  assert.equal(pending.audience, 'operator')
})

test('adapter reconcile: absent notices resolve only on strictly newer evidenceRevision', () => {
  const scope = { businessId: 'biz-1', outletId: 'outlet-1' }
  const degraded = { ...healthIssueToNoticeInput({
    businessId: 'biz-1', source: 'backup-list', cause: 'transient', deviceOrJobId: 'this-bar-service',
    severity: 'warning', message: 'Backups unverified.',
  }, scope), evidenceRevision: 10 }
  const money = { ...pendingOperationToNoticeInput({ operation_id: 'op-pay-1', command: 'sale.commit' }, scope), evidenceRevision: 10 }

  let state = reconcileNotices(createNoticeState(), [degraded, money], 6000).state
  assert.equal(listNotices(state).length, 2)
  // Same/stale evidence revision: producer absence proves nothing yet.
  state = reconcileNotices(state, [], 6100, { moneyJournalVerified: true, evidenceRevision: 10 }).state
  assert.equal(listNotices(state).length, 2)
  state = reconcileNotices(state, [], 6150, { moneyJournalVerified: true, evidenceRevision: 4 }).state
  assert.equal(listNotices(state).length, 2)
  // Strictly newer verified load: read resolves, and (journal verified) money settles.
  state = reconcileNotices(state, [], 6200, { moneyJournalVerified: true, evidenceRevision: 11 }).state
  assert.equal(listNotices(state).length, 0)

  // Signature tracks evidenceRevision so consumers re-sync on newer evidence.
  assert.notEqual(
    noticeInputSignature([{ ...degraded, evidenceRevision: 1 }]),
    noticeInputSignature([{ ...degraded, evidenceRevision: 2 }]),
  )
})

test('classifier contract: delay ladder unchanged, hook + predicate exported, banner shows occurrences/diagnostic without persistence', () => {
  const retrySource = readRepo('src/renderer/src/utils/selfHealingRetry.js')
  assert.match(retrySource, /\[2000, 5000, 10000, 20000, 30000\]/, 'existing 2/5/10/20/30s ladder is preserved')
  assert.match(retrySource, /export function classifyReadFailure/)
  assert.match(retrySource, /export function isTransientReadFailure/)
  assert.match(retrySource, /export function useSelfHealingReadRetry/)
  assert.match(retrySource, /export function useSelfHealingRetry/, 'existing hook export preserved for current callers')

  const banner = readRepo('src/renderer/src/components/hospitality-pos/HposNoticeCenter.jsx')
  assert.match(banner, /occurrences/, 'banner displays coalesced occurrence count')
  assert.match(banner, /diagnosticId/, 'banner exposes the support diagnostic id')
  assert.doesNotMatch(banner, /localStorage|sessionStorage/)
})
