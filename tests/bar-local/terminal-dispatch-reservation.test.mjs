import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sendPaymentTerminalTotal } from '../../src/main/hardware/posHardwareAdapter.js'
import {
  appendTerminalDispatch,
  claimTerminalDispatch,
  normalizeTerminalReservation,
  readTerminalDispatchRecord,
  recoverTerminalDispatches,
  setTerminalDispatchJournalPath,
  transitionTerminalDispatch
} from '../../src/main/hardware/terminalDispatchJournal.js'

const settings = {
  payment_terminal_mode: 'local_bridge',
  payment_terminal_provider: 'Synthetic',
  payment_terminal_bridge_url: 'http://127.0.0.1:9876/no-network',
  payment_terminal_timeout_ms: 1000
}

function qualifiedData(overrides = {}) {
  return {
    amount: 20,
    currency: 'BWP',
    request_id: randomUUID(),
    fingerprint: 'v3:deadbeef',
    checkout_id: randomUUID(),
    planned_operation_id: randomUUID(),
    quote_hash: 'a'.repeat(64),
    tip_amount: '0.00',
    shift_id: randomUUID(),
    operator_id: randomUUID(),
    outlet_id: randomUUID(),
    binding_kind: 'sale',
    ...overrides
  }
}

function approvedEcho(count) {
  return async (url, init) => {
    count.n += 1
    const body = JSON.parse(init.body)
    return new Response(JSON.stringify({
      approved: true, auth_code: 'A-1', amount: 20, currency: 'BWP', request_id: body.request_id
    }))
  }
}

test('qualified concurrent sends for one request dispatch the provider exactly once', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tsa-terminal-reservation-'))
  const originalFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
    setTerminalDispatchJournalPath(null)
    rmSync(dir, { recursive: true, force: true })
  })
  setTerminalDispatchJournalPath(join(dir, 'journal.jsonl'))
  const count = { n: 0 }
  globalThis.fetch = approvedEcho(count)
  const data = qualifiedData()
  const [first, second] = await Promise.all([
    sendPaymentTerminalTotal(settings, data),
    sendPaymentTerminalTotal(settings, { ...data })
  ])
  assert.equal(count.n, 1, 'provider must be dispatched exactly once')
  const results = [first, second]
  assert.ok(results.some((r) => r.success === true && r.approval_code === 'A-1'))
  assert.ok(results.some((r) => r.duplicate_suppressed === true
    && ((r.success === true && r.approval_code === 'A-1') || r.unresolved === true)),
    'the concurrent duplicate is suppressed (inflight-unresolved, or journaled approval once final) without dispatching')
  const latest = readTerminalDispatchRecord(data.request_id)
  assert.equal(latest.state, 'approved')
  assert.equal(latest.journal_version, 2)
  assert.equal(latest.planned_operation_id, data.planned_operation_id)
  assert.equal(latest.quote_hash, 'a'.repeat(64))
})

test('failed journal storage refuses dispatch (terminal NOT charged)', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tsa-terminal-reservation-blocked-'))
  const originalFetch = globalThis.fetch
  const blocker = join(dir, 'blocker')
  writeFileSync(blocker, 'x')
  t.after(() => {
    globalThis.fetch = originalFetch
    setTerminalDispatchJournalPath(null)
    rmSync(dir, { recursive: true, force: true })
  })
  setTerminalDispatchJournalPath(join(blocker, 'journal.jsonl'))
  const count = { n: 0 }
  globalThis.fetch = approvedEcho(count)
  const result = await sendPaymentTerminalTotal(settings, qualifiedData())
  assert.equal(count.n, 0)
  assert.equal(result.not_charged_journal, true)
  assert.equal(result.success, false)
  assert.match(result.error, /NOT charged/)
})

test('crash before final outcome recovers the original reservation and never re-dispatches', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tsa-terminal-reservation-crash-'))
  const originalFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
    setTerminalDispatchJournalPath(null)
    rmSync(dir, { recursive: true, force: true })
  })
  setTerminalDispatchJournalPath(join(dir, 'journal.jsonl'))
  const data = qualifiedData()
  const reservation = normalizeTerminalReservation(data)
  const claim = claimTerminalDispatch(reservation)
  assert.equal(claim.ok, true)
  // Simulated crash: renderer storage is gone; only the Main journal (the
  // source) remains, with no final provider outcome recorded.
  const recovery = recoverTerminalDispatches()
  assert.equal(recovery.recoverable.length, 1)
  assert.equal(recovery.recoverable[0].recovery_reason, 'inflight_no_final_outcome')
  assert.equal(recovery.recoverable[0].request_id, data.request_id)
  assert.equal(recovery.recoverable[0].planned_operation_id, data.planned_operation_id)
  const count = { n: 0 }
  globalThis.fetch = approvedEcho(count)
  const suppressed = await sendPaymentTerminalTotal(settings, { ...data })
  assert.equal(count.n, 0, 'ambiguous inflight attempt must never be re-dispatched as fresh')
  assert.equal(suppressed.duplicate_suppressed, true)
  assert.equal(suppressed.unresolved, true)
  // The approval evidence is then journaled (recovered from the terminal);
  // a later qualified call returns it under the same planned operation.
  assert.equal(transitionTerminalDispatch(data.request_id, { state: 'approved', approval_code: 'A-9', provider_reference: 'TX-9' }), true)
  const recovered = await sendPaymentTerminalTotal(settings, { ...data })
  assert.equal(count.n, 0)
  assert.equal(recovered.success, true)
  assert.equal(recovered.recovered, true)
  assert.equal(recovered.approval_code, 'A-9')
  assert.equal(recovered.recovered_attempt.planned_operation_id, data.planned_operation_id)
})

test('legacy v1 pending record is quarantined explicitly and never re-dispatched', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tsa-terminal-reservation-legacy-'))
  const originalFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
    setTerminalDispatchJournalPath(null)
    rmSync(dir, { recursive: true, force: true })
  })
  setTerminalDispatchJournalPath(join(dir, 'journal.jsonl'))
  const requestId = randomUUID()
  assert.equal(appendTerminalDispatch({ request_id: requestId, amount: 20, currency: 'BWP', reference: 'POS-1', state: 'sent', at: new Date().toISOString() }), true)
  const recovery = recoverTerminalDispatches()
  assert.equal(recovery.quarantined.length, 1)
  assert.equal(recovery.quarantined[0].recovery_reason, 'legacy_missing_reservation')
  const count = { n: 0 }
  globalThis.fetch = approvedEcho(count)
  const result = await sendPaymentTerminalTotal(settings, qualifiedData({ request_id: requestId }))
  assert.equal(count.n, 0)
  assert.equal(result.duplicate_suppressed, true)
  assert.equal(result.unresolved, true)
  assert.match(result.error, /NOT dispatched again/)
})

test('failed final-evidence append downgrades an approval to unresolved (never settled)', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tsa-terminal-reservation-final-'))
  const originalFetch = globalThis.fetch
  const blocker = join(dir, 'blocker')
  writeFileSync(blocker, 'x')
  t.after(() => {
    globalThis.fetch = originalFetch
    setTerminalDispatchJournalPath(null)
    rmSync(dir, { recursive: true, force: true })
  })
  const journalFile = join(dir, 'journal.jsonl')
  setTerminalDispatchJournalPath(journalFile)
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    // Storage fails between the pre-dispatch claim and the final append.
    setTerminalDispatchJournalPath(join(blocker, 'journal.jsonl'))
    return new Response(JSON.stringify({
      approved: true, auth_code: 'A-5', amount: 20, currency: 'BWP', request_id: body.request_id
    }))
  }
  const result = await sendPaymentTerminalTotal(settings, qualifiedData())
  setTerminalDispatchJournalPath(journalFile)
  assert.equal(result.success, false)
  assert.equal(result.approved, false)
  assert.equal(result.unresolved, true)
  assert.equal(result.journal_finalize_failed, true)
  assert.equal(result.approval_code, 'A-5', 'operator still sees the approval reference to reconcile')
  assert.match(result.error, /must NOT be treated as settled/)
})

test('exact no-charge decline permits an explicit next attempt under a new request', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tsa-terminal-reservation-decline-'))
  const originalFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
    setTerminalDispatchJournalPath(null)
    rmSync(dir, { recursive: true, force: true })
  })
  setTerminalDispatchJournalPath(join(dir, 'journal.jsonl'))
  const count = { n: 0 }
  globalThis.fetch = async (url, init) => {
    count.n += 1
    const body = JSON.parse(init.body)
    return new Response(JSON.stringify({
      status: 'declined', request_id: body.request_id, amount: 20, currency: 'BWP'
    }))
  }
  const data = qualifiedData()
  const declined = await sendPaymentTerminalTotal(settings, data)
  assert.equal(declined.declined, true)
  assert.equal(count.n, 1)
  const reuse = await sendPaymentTerminalTotal(settings, { ...data })
  assert.equal(count.n, 1, 'the resolved request id is never re-dispatched')
  assert.equal(reuse.declined, true)
  assert.equal(reuse.duplicate_suppressed, true)
  const next = await sendPaymentTerminalTotal(settings, qualifiedData({ checkout_id: data.checkout_id }))
  assert.equal(count.n, 2, 'an explicit next attempt with a new request may dispatch')
  assert.equal(next.declined, true)
})
