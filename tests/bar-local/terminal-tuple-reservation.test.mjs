import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  sendPaymentTerminalTotal as modernSend,
  setTerminalReservationServiceProvider as modernSetProvider
} from '../../src/main/hardware/posHardwareAdapter.js'
import {
  readTerminalDispatchRecord as modernReadRecord,
  recoverTerminalDispatches as modernRecover,
  setTerminalDispatchJournalPath as modernSetJournal
} from '../../src/main/hardware/terminalDispatchJournal.js'
import {
  sendPaymentTerminalTotal as legacySend
} from '../../legacy-pos/src/main/hardware/posHardwareAdapter.js'
import {
  setTerminalDispatchJournalPath as legacySetJournal
} from '../../legacy-pos/src/main/hardware/terminalDispatchJournal.js'

const settings = {
  payment_terminal_mode: 'local_bridge',
  payment_terminal_provider: 'Synthetic',
  payment_terminal_bridge_url: 'http://127.0.0.1:9876/no-network',
  payment_terminal_timeout_ms: 1000
}

function baseContext() {
  return {
    business_id: randomUUID(),
    outlet_id: randomUUID(),
    device_id: randomUUID(),
    operator_id: randomUUID(),
    authority_id: randomUUID(),
    authority_epoch: 3
  }
}

function qualifiedData(context, overrides = {}) {
  return {
    amount: 20,
    currency: 'BWP',
    request_id: randomUUID(),
    fingerprint: 'v3:tuple-original',
    checkout_id: randomUUID(),
    planned_operation_id: randomUUID(),
    quote_hash: 'a'.repeat(64),
    tip_amount: '0.00',
    split_cash_amount: '0.00',
    shift_id: randomUUID(),
    operator_id: context.operator_id,
    outlet_id: context.outlet_id,
    device_id: context.device_id,
    business_id: context.business_id,
    authority_id: context.authority_id,
    authority_epoch: context.authority_epoch,
    binding_kind: 'sale',
    ...overrides
  }
}

function approvedFetch(counter) {
  return async (url, init) => {
    counter.n += 1
    counter.sequence?.push('dispatch')
    const body = JSON.parse(init.body)
    return new Response(JSON.stringify({
      approved: true, auth_code: 'AUTH-TUPLE', amount: 20, currency: 'BWP', request_id: body.request_id
    }))
  }
}

function declinedFetch(counter) {
  return async (url, init) => {
    counter.n += 1
    counter.sequence?.push('dispatch')
    const body = JSON.parse(init.body)
    return new Response(JSON.stringify({
      status: 'declined', amount: 20, currency: 'BWP', request_id: body.request_id
    }))
  }
}

// In-memory stand-in for the 0267 service reservation lifecycle: one active
// (prepared/sent) attempt per checkout/planned operation across requests.
function fakeService(context, counter) {
  const intents = new Map()
  const calls = []
  const refused = (message) => ({ outcome: 'refused', error: { message } })
  const committed = (result) => ({ outcome: 'committed_local', result })
  const activeOther = (payload, excludeRequestId) => [...intents.values()].find((intent) =>
    intent.request_id !== excludeRequestId
    && ['prepared', 'sent'].includes(intent.state)
    && ((payload.checkout_id && intent.checkout_id === payload.checkout_id)
      || (payload.planned_operation_id && intent.planned_operation_id === payload.planned_operation_id)))
  return {
    intents,
    calls,
    async context() { return context.current },
    async reserve(payload) {
      calls.push(['reserve', payload.request_id])
      counter.sequence?.push('reserve')
      const existing = intents.get(payload.request_id)
      if (existing) return committed({ state: existing.state })
      if (activeOther(payload, payload.request_id)) {
        return refused('Another card attempt is already active for this checkout. Do not charge again — complete or reconcile the active attempt first.')
      }
      intents.set(payload.request_id, { ...payload, state: 'prepared', approval_ref: null })
      return committed({ state: 'prepared' })
    },
    async markSent(payload) {
      calls.push(['mark_sent', payload.request_id])
      counter.sequence?.push('mark_sent')
      const existing = intents.get(payload.request_id)
      if (!existing) return refused('Reserve the card request before dispatch; no reservation exists for this request reference.')
      if (activeOther(payload, payload.request_id)) {
        return refused('Another card attempt is already active for this checkout.')
      }
      existing.state = 'sent'
      return committed({ state: 'sent' })
    },
    async record(payload) {
      calls.push(['record', payload.request_id])
      counter.sequence?.push('record')
      let existing = intents.get(payload.request_id)
      if (!existing) {
        existing = { ...payload, state: 'sent', approval_ref: payload.approval_ref }
        intents.set(payload.request_id, existing)
        return committed({ state: 'sent' })
      }
      if (existing.approval_ref && existing.approval_ref !== payload.approval_ref) {
        return refused('This card request reference is already recorded for a different tender, operator or amount.')
      }
      existing.approval_ref = payload.approval_ref
      existing.state = 'sent'
      return committed({ state: 'sent' })
    },
    async releaseNoCharge(payload) {
      calls.push(['release_no_charge', payload.request_id])
      counter.sequence?.push('release_no_charge')
      const existing = intents.get(payload.request_id)
      if (!existing) return refused('No reservation exists for this request reference.')
      if (existing.approval_ref) return refused('This card attempt already has provider approval.')
      existing.state = 'resolved_no_charge'
      return committed({ state: 'resolved_no_charge' })
    }
  }
}

function setupTemp(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  const originalFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
    modernSetProvider(null)
    modernSetJournal(null)
    legacySetJournal(null)
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('Modern: changed trusted tuple on a reused request never recovers the old approval (table-driven)', async (t) => {
  const context = baseContext()
  const changes = [
    ['fingerprint', { fingerprint: 'v3:tuple-changed' }],
    ['operator', { operator_id: randomUUID() }],
    ['business', { business_id: randomUUID() }],
    ['outlet', { outlet_id: randomUUID() }],
    ['device', { device_id: randomUUID() }],
    ['shift', { shift_id: randomUUID() }],
    ['authority', { authority_id: randomUUID() }],
    ['authority_epoch', { authority_epoch: 9 }],
    ['quote', { quote_hash: 'b'.repeat(64) }],
    ['binding_kind', { binding_kind: 'tab', tab_id: randomUUID(), tab_version: 1 }],
    ['tip', { tip_amount: '5.00' }],
    ['split_cash', { split_cash_amount: '5.00' }],
    ['card_amount', { amount: 21 }],
    ['currency', { currency: 'USD' }],
    ['planned_operation', { planned_operation_id: randomUUID() }],
    ['checkout', { checkout_id: randomUUID() }]
  ]
  for (const [label, changed] of changes) {
    await t.test(label, async (sub) => {
      const dir = setupTemp(sub, 'tsa-tuple-change-')
      modernSetJournal(join(dir, 'journal.jsonl'))
      const counter = { n: 0 }
      globalThis.fetch = approvedFetch(counter)
      const data = qualifiedData(context)
      const first = await modernSend(settings, data)
      assert.equal(first.approved, true, label)
      const repeat = await modernSend(settings, { ...data, ...changed })
      assert.equal(counter.n, 1, `${label}: no second provider dispatch`)
      assert.equal(repeat.success === true && repeat.approved === true, false, `${label}: changed tuple must not be approved`)
      assert.equal(repeat.recovered === true, false, `${label}: changed tuple must not recover`)
      assert.equal(repeat.unresolved, true, `${label}: changed tuple stays unresolved`)
      assert.ok(!repeat.approval_code, `${label}: approval reference must NOT be exposed`)
      assert.ok(!repeat.reference, `${label}: provider reference must NOT be exposed`)
      const recoveredAttempt = repeat.recovered_attempt
      assert.ok(!recoveredAttempt?.approval_code && !recoveredAttempt?.provider_reference,
        `${label}: recovered_attempt must not carry approval evidence`)
    })
  }
})

test('Modern: tab_version change on a tab binding never recovers the old approval', async (t) => {
  const dir = setupTemp(t, 'tsa-tuple-tabver-')
  modernSetJournal(join(dir, 'journal.jsonl'))
  const context = baseContext()
  const counter = { n: 0 }
  globalThis.fetch = approvedFetch(counter)
  const data = qualifiedData(context, { binding_kind: 'tab', tab_id: randomUUID(), tab_version: 2 })
  assert.equal((await modernSend(settings, data)).approved, true)
  const repeat = await modernSend(settings, { ...data, tab_version: 3 })
  assert.equal(counter.n, 1)
  assert.equal(repeat.unresolved, true)
  assert.ok(!repeat.approval_code)
})

test('Modern: exact same tuple recovers the approval with zero dispatch', async (t) => {
  const dir = setupTemp(t, 'tsa-tuple-exact-')
  modernSetJournal(join(dir, 'journal.jsonl'))
  const context = baseContext()
  const counter = { n: 0 }
  globalThis.fetch = approvedFetch(counter)
  const data = qualifiedData(context)
  assert.equal((await modernSend(settings, data)).approved, true)
  const repeat = await modernSend(settings, { ...data })
  assert.equal(counter.n, 1)
  assert.equal(repeat.recovered, true)
  assert.equal(repeat.approval_code, 'AUTH-TUPLE')
})

test('Modern: two distinct request ids for one checkout/planned operation dispatch once', async (t) => {
  const dir = setupTemp(t, 'tsa-tuple-tworeq-')
  modernSetJournal(join(dir, 'journal.jsonl'))
  const context = baseContext()
  const counter = { n: 0 }
  globalThis.fetch = approvedFetch(counter)
  const data = qualifiedData(context)
  assert.equal((await modernSend(settings, data)).approved, true)
  const second = await modernSend(settings, { ...data, request_id: randomUUID() })
  assert.equal(counter.n, 1, 'second request for the same checkout must not dispatch')
  assert.equal(second.unresolved, true)
  assert.ok(!second.approval_code)
})

test('Modern service wiring: reserve before mark_sent before dispatch, record after; binding carried into approval', async (t) => {
  const dir = setupTemp(t, 'tsa-tuple-wire-')
  modernSetJournal(join(dir, 'journal.jsonl'))
  const context = { current: baseContext() }
  const counter = { n: 0, sequence: [] }
  const service = fakeService(context, counter)
  modernSetProvider(service)
  globalThis.fetch = approvedFetch(counter)
  const data = qualifiedData(context.current)
  const result = await modernSend(settings, data)
  assert.equal(result.approved, true, JSON.stringify(result))
  assert.equal(counter.n, 1)
  const sequence = counter.sequence.filter((entry) => ['reserve', 'mark_sent', 'dispatch', 'record'].includes(entry))
  assert.deepEqual(sequence, ['reserve', 'mark_sent', 'dispatch', 'record'])
  assert.equal(result.terminal_reservation.planned_operation_id, data.planned_operation_id)
  assert.equal(result.terminal_reservation.shift_id, data.shift_id)
  assert.equal(result.terminal_reservation.authority_id, context.current.authority_id)
  assert.equal(result.terminal_reservation.authority_epoch, context.current.authority_epoch)
  assert.equal(result.terminal_reservation.tip_cents, 0)
  const intent = service.intents.get(data.request_id)
  assert.equal(intent.state, 'sent')
  assert.equal(intent.approval_ref, 'AUTH-TUPLE')
  assert.equal(intent.planned_operation_id, data.planned_operation_id)
})

test('Modern service wiring: serving-context switch (operator/authority/outlet/device) blocks recovery', async (t) => {
  const mutations = [
    ['operator', (current) => ({ ...current, operator_id: randomUUID() })],
    ['authority', (current) => ({ ...current, authority_id: randomUUID() })],
    ['authority_epoch', (current) => ({ ...current, authority_epoch: 8 })],
    ['outlet', (current) => ({ ...current, outlet_id: randomUUID() })],
    ['device', (current) => ({ ...current, device_id: randomUUID() })],
    ['business', (current) => ({ ...current, business_id: randomUUID() })]
  ]
  for (const [label, mutate] of mutations) {
    await t.test(label, async (sub) => {
      const dir = setupTemp(sub, 'tsa-tuple-ctx-')
      modernSetJournal(join(dir, 'journal.jsonl'))
      const context = { current: baseContext() }
      const counter = { n: 0 }
      modernSetProvider(fakeService(context, counter))
      globalThis.fetch = approvedFetch(counter)
      const data = qualifiedData(context.current)
      assert.equal((await modernSend(settings, data)).approved, true, label)
      context.current = mutate(context.current)
      const repeat = await modernSend(settings, { ...data })
      assert.equal(counter.n, 1, label)
      assert.equal(repeat.unresolved, true, label)
      assert.equal(repeat.recovered === true, false, label)
      assert.ok(!repeat.approval_code, label)
    })
  }
})

test('Modern: two tills share one service — second reserve for the checkout is refused with zero dispatch', async (t) => {
  const dir = setupTemp(t, 'tsa-tuple-tills-')
  const context = { current: baseContext() }
  const counter = { n: 0 }
  const service = fakeService(context, counter)
  modernSetProvider(service)
  globalThis.fetch = approvedFetch(counter)
  const data = qualifiedData(context.current)
  modernSetJournal(join(dir, 'till-a.jsonl'))
  assert.equal((await modernSend(settings, data)).approved, true)
  // Till B: separate journal, same service, same checkout, new request.
  modernSetJournal(join(dir, 'till-b.jsonl'))
  const second = await modernSend(settings, { ...data, request_id: randomUUID() })
  assert.equal(counter.n, 1, 'till B must not dispatch while till A intent is active')
  assert.equal(second.approved === true, false)
  assert.equal(second.not_charged_service, true)
  assert.match(second.error, /NOT charged/)
  const recovery = modernRecover()
  assert.ok(recovery.resolved.some((record) => record.state === 'not_dispatched'),
    'till B journal records the refused attempt as not dispatched')
})

test('Modern: definitive no-charge releases the service reservation, then a new attempt may dispatch', async (t) => {
  const dir = setupTemp(t, 'tsa-tuple-release-')
  modernSetJournal(join(dir, 'journal.jsonl'))
  const context = { current: baseContext() }
  const counter = { n: 0, sequence: [] }
  const service = fakeService(context, counter)
  modernSetProvider(service)
  const data = qualifiedData(context.current)
  let mode = 'declined'
  globalThis.fetch = async (url, init) => {
    counter.n += 1
    counter.sequence?.push('dispatch')
    const body = JSON.parse(init.body)
    return new Response(JSON.stringify(mode === 'declined'
      ? { status: 'declined', amount: 20, currency: 'BWP', request_id: body.request_id }
      : { approved: true, auth_code: 'AUTH-SECOND', amount: 20, currency: 'BWP', request_id: body.request_id }))
  }
  const declined = await modernSend(settings, data)
  assert.equal(declined.declined, true, JSON.stringify(declined))
  assert.equal(service.intents.get(data.request_id).state, 'resolved_no_charge')
  mode = 'approved'
  const next = await modernSend(settings, {
    ...data, request_id: randomUUID(), planned_operation_id: randomUUID()
  })
  assert.equal(next.approved, true, JSON.stringify(next))
  assert.equal(counter.n, 2)
  assert.ok(counter.sequence.includes('release_no_charge'))
})

test('Modern: restart after lost response recovers same planned operation from Main journal (renderer wiped)', async (t) => {
  const dir = setupTemp(t, 'tsa-tuple-restart-')
  modernSetJournal(join(dir, 'journal.jsonl'))
  const context = { current: baseContext() }
  const counter = { n: 0 }
  const service = fakeService(context, counter)
  modernSetProvider(service)
  globalThis.fetch = approvedFetch(counter)
  const data = qualifiedData(context.current)
  assert.equal((await modernSend(settings, data)).approved, true)
  // Renderer storage wiped: rebuild the send solely from the Main journal record.
  const record = modernReadRecord(data.request_id)
  assert.ok(record)
  assert.equal(record.planned_operation_id, data.planned_operation_id)
  assert.equal(service.intents.get(data.request_id).approval_ref, 'AUTH-TUPLE')
  const recovered = await modernSend(settings, {
    ...data,
    fingerprint: record.fingerprint,
    planned_operation_id: record.planned_operation_id,
    quote_hash: record.quote_hash,
    shift_id: record.shift_id
  })
  assert.equal(counter.n, 1, 'recovery must not re-dispatch')
  assert.equal(recovered.recovered, true)
  assert.equal(recovered.terminal_reservation.planned_operation_id, data.planned_operation_id)
  assert.equal(service.intents.get(data.request_id).approval_ref, 'AUTH-TUPLE')
  assert.equal(service.calls.filter(([phase]) => phase === 'record').length, 2,
    'record replayed idempotently against the same service intent (consumes once downstream)')
})

test('Modern: failed journal storage still refuses dispatch before any service call', async (t) => {
  const dir = setupTemp(t, 'tsa-tuple-storage-')
  const blocker = join(dir, 'blocker')
  writeFileSync(blocker, 'x')
  modernSetJournal(join(blocker, 'journal.jsonl'))
  const context = { current: baseContext() }
  const counter = { n: 0 }
  const service = fakeService(context, counter)
  modernSetProvider(service)
  globalThis.fetch = approvedFetch(counter)
  const result = await modernSend(settings, qualifiedData(context.current))
  assert.equal(counter.n, 0)
  assert.equal(result.not_charged_journal, true)
  assert.equal(service.calls.length, 0, 'service must not be reserved when device storage fails first')
})

test('Legacy: changed operator on a reused request never recovers the old approval; exact match does', async (t) => {
  const dir = setupTemp(t, 'tsa-tuple-legacy-')
  legacySetJournal(join(dir, 'journal.jsonl'))
  const context = baseContext()
  const counter = { n: 0 }
  globalThis.fetch = approvedFetch(counter)
  const data = qualifiedData(context)
  assert.equal((await legacySend(settings, data)).approved, true)
  const changed = await legacySend(settings, { ...data, operator_id: randomUUID() })
  assert.equal(counter.n, 1)
  assert.equal(changed.unresolved, true)
  assert.equal(changed.recovered === true, false)
  assert.ok(!changed.approval_code)
  const exact = await legacySend(settings, { ...data })
  assert.equal(counter.n, 1)
  assert.equal(exact.recovered, true)
  assert.equal(exact.approval_code, 'AUTH-TUPLE')
})

test('Legacy: two distinct request ids for one checkout dispatch once', async (t) => {
  const dir = setupTemp(t, 'tsa-tuple-legacy-two-')
  legacySetJournal(join(dir, 'journal.jsonl'))
  const context = baseContext()
  const counter = { n: 0 }
  globalThis.fetch = approvedFetch(counter)
  const data = qualifiedData(context)
  assert.equal((await legacySend(settings, data)).approved, true)
  const second = await legacySend(settings, { ...data, request_id: randomUUID() })
  assert.equal(counter.n, 1)
  assert.equal(second.unresolved, true)
  assert.ok(!second.approval_code)
})

test('Legacy Local Bar automatic payment is refused at the shipped Main IPC boundary', async () => {
  const source = readFileSync(join(process.cwd(), 'legacy-pos/src/main/index.js'), 'utf8')
  const start = source.indexOf("handleLegacyPosIpc('pos:send-payment-terminal-total'")
  assert.ok(start >= 0)
  const handler = source.slice(start, source.indexOf("handleLegacyPosIpc('pos:get-receipt-printers'", start))
  assert.match(handler, /if \(hasLegacyLocalBarProfile\(\)\)/)
  assert.ok(handler.indexOf('not_charged_service_unavailable') < handler.indexOf('return sendPaymentTerminalTotal'))
  assert.match(handler, /Manual card entry remains available/)
})
