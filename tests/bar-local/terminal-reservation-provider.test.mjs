import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  sendPaymentTerminalTotal,
  setTerminalReservationServiceProvider
} from '../../src/main/hardware/posHardwareAdapter.js'
import { setTerminalDispatchJournalPath } from '../../src/main/hardware/terminalDispatchJournal.js'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const read = (rel) => readFileSync(resolve(repo, rel), 'utf8')
const settings = {
  payment_terminal_mode: 'local_bridge',
  payment_terminal_provider: 'Synthetic',
  payment_terminal_bridge_url: 'http://127.0.0.1:9876/no-network',
  payment_terminal_timeout_ms: 1000
}
const baseReservation = () => ({
  amount: 20, currency: 'BWP', request_id: randomUUID(), checkout_id: randomUUID(),
  fingerprint: 'v2:' + 'a'.repeat(64), planned_operation_id: randomUUID(),
  // Scope identity matches the fake provider context below (the adapter
  // refuses renderer claims bound to a different Bar/outlet than the
  // verified serving session before any reserve call).
  business_id: 'biz-context', authority_id: 'authority-context', authority_epoch: 3,
  outlet_id: 'outlet-context', device_id: 'device-context', operator_id: 'operator-context',
  shift_id: randomUUID(), quote_hash: 'b'.repeat(64), binding_kind: 'sale',
  tip_amount: '0.00', split_cash_amount: '0.00'
})

function setup(t, providerOverrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bar-reservation-provider-'))
  const calls = []
  let dispatches = 0
  const provider = {
    context: async () => ({
      business_id: 'biz-context', outlet_id: 'outlet-context', device_id: 'device-context',
      operator_id: 'operator-context', authority_id: 'authority-context', authority_epoch: 3
    }),
    reserve: async (payload) => { calls.push(['reserve', payload.phase]); return { outcome: 'committed_local' } },
    markSent: async (payload) => { calls.push(['markSent', payload.phase]); return { outcome: 'committed_local' } },
    record: async (payload) => { calls.push(['record', payload.phase]); return { outcome: 'committed_local' } },
    releaseNoCharge: async (payload) => { calls.push(['release', payload.phase]); return { outcome: 'committed_local' } },
    ...providerOverrides
  }
  setTerminalDispatchJournalPath(join(dir, 'journal.jsonl'))
  setTerminalReservationServiceProvider(provider)
  const savedFetch = globalThis.fetch
  globalThis.fetch = async (_url, init) => {
    dispatches += 1
    calls.push(['fetch', dispatches])
    const body = JSON.parse(init.body)
    return new Response(JSON.stringify({
      status: 'approved', approval_code: 'synthetic',
      amount: body.amount, currency: body.currency, request_id: body.request_id
    }))
  }
  t.after(() => {
    globalThis.fetch = savedFetch
    setTerminalReservationServiceProvider(null)
    setTerminalDispatchJournalPath(null)
    rmSync(dir, { recursive: true, force: true })
  })
  return { calls, provider, dispatches: () => dispatches }
}

test('qualified dispatch reserves + marks sent BEFORE provider invocation, records after approval', async (t) => {
  const { calls } = setup(t)
  const reservation = baseReservation()
  const result = await sendPaymentTerminalTotal(settings, reservation)
  assert.equal(result.approved, true, JSON.stringify(result))
  assert.deepEqual(calls.map(([name]) => name), ['reserve', 'markSent', 'fetch', 'record'])
  assert.equal(calls[0][1], 'reserve')
  assert.equal(calls[1][1], 'mark_sent')
})

test('reserve refusal means the terminal is never charged', async (t) => {
  const { dispatches } = setup(t, {
    reserve: async () => ({ outcome: 'refused', error: { message: 'checkout already active' } })
  })
  const result = await sendPaymentTerminalTotal(settings, baseReservation())
  assert.equal(result.approved, false)
  assert.equal(result.not_charged_service, true)
  assert.equal(dispatches(), 0)
})

test('mark_sent refusal means the terminal is never charged', async (t) => {
  const { dispatches } = setup(t, {
    markSent: async () => ({ outcome: 'refused', error: { message: 'stale reservation' } })
  })
  const result = await sendPaymentTerminalTotal(settings, baseReservation())
  assert.equal(result.approved, false)
  assert.equal(dispatches(), 0)
})

test('missing verified context refuses dispatch (no session, no charge)', async (t) => {
  const { dispatches } = setup(t, { context: async () => null })
  const result = await sendPaymentTerminalTotal(settings, baseReservation())
  assert.equal(result.approved, false)
  assert.equal(result.not_charged_service_unavailable, true)
  assert.equal(dispatches(), 0)
})

test('changed fingerprint/operator/quote on the same request never returns the old approval', async (t) => {
  const { dispatches } = setup(t)
  const reservation = baseReservation()
  // Context tuple is overridden from the provider context, so write the
  // reservation with the context identity the provider will supply.
  reservation.business_id = 'biz-context'
  reservation.outlet_id = 'outlet-context'
  reservation.device_id = 'device-context'
  reservation.operator_id = 'operator-context'
  reservation.authority_id = 'authority-context'
  const first = await sendPaymentTerminalTotal(settings, reservation)
  assert.equal(first.approved, true, JSON.stringify(first))
  const changed = await sendPaymentTerminalTotal(settings, {
    ...reservation,
    fingerprint: 'v2:' + 'c'.repeat(64),
    operator_id: randomUUID(),
    quote_hash: 'd'.repeat(64)
  })
  assert.equal(changed.approved, false)
  assert.equal(changed.unresolved, true)
  assert.equal(changed.tuple_conflict, true)
  assert.equal(changed.approval_code ?? null, null, 'approval evidence must not be exposed on conflict')
  assert.equal(dispatches(), 1)
})

test('a second request for the same checkout/planned operation is suppressed (one dispatch)', async (t) => {
  const { dispatches } = setup(t)
  const reservation = baseReservation()
  const first = await sendPaymentTerminalTotal(settings, reservation)
  assert.equal(first.approved, true, JSON.stringify(first))
  const second = await sendPaymentTerminalTotal(settings, { ...reservation, request_id: randomUUID() })
  assert.equal(second.approved, false)
  assert.equal(second.duplicate_suppressed, true)
  assert.equal(dispatches(), 1)
})

test('electronRuntime registers the 0267 provider and clears it on adapter close', () => {
  const runtime = read('src/main/bar-local/electronRuntime.js')
  assert.match(runtime, /setTerminalReservationServiceProvider\(\{\s*context:/)
  assert.match(runtime, /terminal\.intent_record/)
  assert.match(runtime, /terminal\.reconcile_no_charge/)
  assert.match(runtime, /#registerTerminalReservationProvider\(\)/)
  assert.match(runtime, /setTerminalReservationServiceProvider\(null\)/)
  const client = read('src/main/bar-local/client.js')
  assert.match(client, /async terminalReservationContext\(\)/)
  assert.match(client, /#localRoute\('command:terminal\.intent_record', false\)/)
})

test('Legacy production automatic dispatch is gated (journal-only cannot perform the protocol)', () => {
  const legacy = read('legacy-pos/src/main/hardware/posHardwareAdapter.js')
  assert.match(legacy, /Automatic card payment is unavailable in this Legacy till build/)
  assert.match(legacy, /hasTerminalDispatchElectronApp\(\)/)
})
