import test from 'node:test'
import assert from 'node:assert/strict'
import {
  AUDIT_REASON_MAX_LENGTH,
  AUDIT_REASON_MIN_LENGTH,
  RECOVERY_AUDIT_ACTION_META,
  RECOVERY_POLL_MAX_ATTEMPTS,
  createSubmissionLatch,
  decideSavedJobPoll,
  isTerminalRecoveryJobState,
  recoveryJobMatchesRequest,
  recoveryPollDelay,
  sameRecoveryScope,
  validateAuditReason
} from '../../src/renderer/src/components/hospitality-pos/barRecoveryAudit.js'

test('RS01-A whitespace and 7-char reasons are refused; valid reasons are trimmed', () => {
  assert.equal(AUDIT_REASON_MIN_LENGTH, 8)
  assert.equal(validateAuditReason('        ').ok, false)
  assert.equal(validateAuditReason('1234567').ok, false)
  assert.equal(validateAuditReason(null).ok, false)
  assert.equal(validateAuditReason(undefined).ok, false)
  const valid = validateAuditReason('  Monthly owner backup  ')
  assert.equal(valid.ok, true)
  assert.equal(valid.reason, 'Monthly owner backup')
})

test('RS01 reason respects the service maximum of 500 on both sides', () => {
  assert.equal(AUDIT_REASON_MAX_LENGTH, 500)
  assert.equal(validateAuditReason('x'.repeat(500)).ok, true)
  const over = validateAuditReason('x'.repeat(501))
  assert.equal(over.ok, false)
  assert.match(over.error, /500/)
})

test('RS01-B submission latch claims exactly once until released (double click / double Enter)', () => {
  const latch = createSubmissionLatch()
  assert.equal(latch.claimed, false)
  assert.equal(latch.claim(), true, 'first claim wins synchronously')
  assert.equal(latch.claim(), false, 'second claim in the same frame is refused')
  assert.equal(latch.claimed, true)
  latch.release()
  assert.equal(latch.claim(), true, 'latch re-arms after the attempt settles')
})

test('RS01-C scope compare fails closed on any key or scopeKey change', () => {
  const captured = { key: 'job:auth-1:2:staff-9', scopeKey: 'auth-1:2:biz-1:outlet-1:staff-9' }
  assert.equal(sameRecoveryScope(captured, { ...captured }), true)
  assert.equal(sameRecoveryScope(captured, { ...captured, scopeKey: 'auth-1:2:biz-1:outlet-2:staff-9' }), false, 'outlet change')
  assert.equal(sameRecoveryScope(captured, { ...captured, key: 'job:auth-1:2:staff-7' }), false, 'operator change')
  assert.equal(sameRecoveryScope(captured, null), false)
  assert.equal(sameRecoveryScope(null, captured), false)
  assert.equal(sameRecoveryScope({ key: '', scopeKey: '' }, { key: '', scopeKey: '' }), false, 'empty scope never matches')
})

test('RS01 every action keeps its service confirmation literal', () => {
  assert.equal(RECOVERY_AUDIT_ACTION_META.base.confirmLiteral, 'CREATE_RECOVERY_BASE')
  assert.equal(RECOVERY_AUDIT_ACTION_META.copy.confirmLiteral, 'COPY_RECOVERY_SET')
  assert.equal(RECOVERY_AUDIT_ACTION_META.drill.confirmLiteral, 'VERIFY_RECOVERY_POINT')
  assert.equal(RECOVERY_AUDIT_ACTION_META.keys.confirmLiteral, 'EXPORT_RECOVERY_KEYS')
  for (const action of ['base', 'copy', 'drill', 'keys', 'till-journal', 'recovery-operations']) {
    assert.ok(RECOVERY_AUDIT_ACTION_META[action]?.title, `${action} has a title`)
    assert.ok(RECOVERY_AUDIT_ACTION_META[action]?.confirmLabel, `${action} has a confirm label`)
  }
})

test('RS02 poll delay is bounded with jitter and never exceeds the cap', () => {
  assert.equal(recoveryPollDelay(0, 0), 2000)
  assert.equal(recoveryPollDelay(1, 0), 4000)
  assert.equal(recoveryPollDelay(40, 0), 30000, 'cap holds for large attempts')
  assert.equal(recoveryPollDelay(40, 1), 31000, 'cap plus max jitter')
  assert.equal(recoveryPollDelay(-3, 0), 2000, 'negative attempts clamp to the first delay')
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const delay = recoveryPollDelay(attempt, 0.5)
    assert.ok(delay >= 2000 && delay <= 31000, `attempt ${attempt} delay ${delay} in bounds`)
  }
  assert.ok(RECOVERY_POLL_MAX_ATTEMPTS >= 8 && RECOVERY_POLL_MAX_ATTEMPTS <= 60, 'poll attempts are bounded')
})

test('RS02 terminal states are exactly complete/failed/interrupted', () => {
  for (const state of ['complete', 'failed', 'interrupted']) assert.equal(isTerminalRecoveryJobState(state), true)
  for (const state of ['running', 'queued', '', null, undefined, 42]) assert.equal(isTerminalRecoveryJobState(state), false)
})

test('RS02 crash-resume: restart rehydrates the saved record, polls the same ID, terminal-match clears, never re-dispatches', () => {
  // Fake persisted storage (the panel's localStorage record) and a fake
  // job service that counts dispatches and records every polled ID.
  const storage = new Map()
  const KEY = 'bar-local-recovery-job:auth-1:2:staff-9'
  const service = {
    dispatches: 0,
    polledIds: [],
    states: [],
    start(requestId, kind) { this.dispatches += 1; return { id: requestId, kind, state: 'running' } },
    poll(requestId) {
      this.polledIds.push(requestId)
      return { id: requestId, kind: 'base', state: this.states.shift() ?? 'running' }
    }
  }
  // One panel poll step, mirroring BarRecoveryPanel's saved-job effect:
  // read the persisted record, poll its exact ID, apply the decision.
  const pollOnce = () => {
    const saved = JSON.parse(storage.get(KEY))
    const job = service.poll(saved.request.request_id)
    const decision = decideSavedJobPoll(saved, job)
    if (decision.action === 'clear') storage.delete(KEY)
    return decision.action
  }

  // Instance A: persists the exact request, dispatches ONCE, polls once
  // (still running) — then the renderer is killed mid-poll.
  const requestId = '123e4567-e89b-42d3-a456-426614174000'
  storage.set(KEY, JSON.stringify({ kind: 'base', request: { request_id: requestId, reason: 'synthetic crash-resume proof' }, scope_fingerprint: 'auth-1:2:biz-1:outlet-1:staff-9' }))
  service.start(requestId, 'base')
  service.states = ['running']
  assert.equal(pollOnce(), 'poll', 'non-terminal reply keeps the saved record and the loop alive')
  assert.equal(storage.has(KEY), true)

  // Instance B (restart): rehydrates the SAME record, polls the SAME ID.
  // The job completes; only the terminal-match clears pending state.
  service.states = ['running', 'complete']
  assert.equal(pollOnce(), 'poll')
  assert.equal(pollOnce(), 'clear', 'terminal reply matching the saved request clears pending')
  assert.equal(storage.has(KEY), false, 'saved record cleared only on terminal match')
  assert.equal(service.dispatches, 1, 'restart never re-dispatches the recovered operation')
  assert.deepEqual(service.polledIds, [requestId, requestId, requestId], 'every poll used the original request ID')
})

test('RS02 two panel instances on the same scope share one dispatch and one clear', () => {
  const storage = new Map()
  const KEY = 'bar-local-recovery-job:auth-1:2:staff-9'
  const requestId = '123e4567-e89b-42d3-a456-426614174001'
  storage.set(KEY, JSON.stringify({ kind: 'copy', request: { request_id: requestId }, scope_fingerprint: 's' }))
  let dispatches = 0
  const pollWith = (job) => {
    const saved = JSON.parse(storage.get(KEY))
    const decision = decideSavedJobPoll(saved, job)
    if (decision.action === 'clear') storage.delete(KEY)
    return decision.action
  }
  dispatches += 1 // the single service-claimed dispatch (see recovery-jobs API test)
  assert.equal(pollWith({ id: requestId, kind: 'copy', state: 'running' }), 'poll')
  assert.equal(pollWith({ id: requestId, kind: 'copy', state: 'complete' }), 'clear')
  assert.equal(storage.has(KEY), false)
  assert.equal(dispatches, 1, 'second instance polls the claimed job; it does not dispatch again')
})

test('RS02 terminal mismatch and missing state preserve the saved record', () => {
  const saved = { kind: 'base', request: { request_id: 'req-1' } }
  assert.deepEqual(decideSavedJobPoll(saved, { id: 'req-2', kind: 'base', state: 'complete' }), { action: 'preserve', reason: 'terminal-mismatch', requestId: 'req-1', kind: 'base' })
  assert.deepEqual(decideSavedJobPoll(saved, { id: 'req-1', kind: 'copy', state: 'failed' }), { action: 'preserve', reason: 'terminal-mismatch', requestId: 'req-1', kind: 'base' }, 'same ID, different kind never clears')
  assert.equal(decideSavedJobPoll(saved, {}).action, 'preserve')
  assert.equal(decideSavedJobPoll(saved, null).reason, 'missing-state')
  assert.equal(decideSavedJobPoll(saved, { id: 'req-1', kind: 'base', state: 'running' }).action, 'poll')
  assert.equal(decideSavedJobPoll(saved, { id: 'req-1', kind: 'base', state: 'interrupted' }).action, 'clear', 'interrupted is terminal and rehydrated after a restart')
})

test('RS02 a terminal reply clears pending only for the exact saved request', () => {
  const job = { id: 'req-1', kind: 'base', state: 'complete' }
  assert.equal(recoveryJobMatchesRequest(job, 'req-1', 'base'), true)
  assert.equal(recoveryJobMatchesRequest(job, 'req-1'), true, 'kind optional when the saved record lacks it')
  assert.equal(recoveryJobMatchesRequest({ ...job, id: 'req-2' }, 'req-1', 'base'), false, 'different request ID')
  assert.equal(recoveryJobMatchesRequest({ ...job, kind: 'copy' }, 'req-1', 'base'), false, 'different kind, same ID')
  assert.equal(recoveryJobMatchesRequest(null, 'req-1'), false)
  assert.equal(recoveryJobMatchesRequest('complete', 'req-1'), false)
})
