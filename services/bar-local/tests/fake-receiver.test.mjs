import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import {
  buildSyntheticBundle, manifestHashOf, signBatch, signLinkProof, startFakeReceiver, syntheticEvent
} from './fake-receiver.mjs'

// §5 reporting verification against a disposable receiver (F10/F17/CC08 deps).
// These tests exercise the in-memory fake receiver only; the DB-backed
// offline-trade -> ingest -> projection proof lives in
// reporting-scenarios.test.mjs. Production transport stays hard-refused.

const SECRET = 'fake-receiver-scenario-secret-0123456789abcdef01'
const AUTHORITY = randomUUID()
const BUSINESS = randomUUID()
const OUTLET_A = randomUUID()
const OUTLET_B = randomUUID()
const KEY_A = 'fake-link-a'
const KEY_B = 'fake-link-b'
const T1 = '2026-12-13T10:00:00.000Z'
const T2 = '2026-12-13T10:05:00.000Z'

function saleEvent(sequence, { total = '29.75', tax = '3.50', tip = '1.25', businessDate = '2026-12-13' } = {}) {
  return syntheticEvent({
    eventId: randomUUID(), commitSequence: sequence, eventType: 'sale.committed',
    operationId: randomUUID(), businessDate,
    payload: { receipt: { sale_id: randomUUID(), status: 'completed', total, tax, tip } }
  })
}

async function postBatch(urls, { keyId = KEY_A, outletId = OUTLET_A, bundle, secret = SECRET, signature } = {}) {
  const response = await fetch(urls.batchesUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-bar-transport-version': '1',
      'x-bar-key-id': keyId,
      'x-bar-signature': signature ?? signBatch(secret, keyId, bundle.batch_id, bundle.manifest_hash),
      'x-bar-manifest-hash': bundle.manifest_hash,
      'x-bar-batch-id': bundle.batch_id,
      'x-bar-authority-id': bundle.authority_id
    },
    body: JSON.stringify(bundle)
  })
  let body = null
  try { body = await response.json() } catch { body = null }
  return { status: response.status, body }
}

async function startFixture(t) {
  const receiver = startFakeReceiver({
    links: [
      { key_id: KEY_A, secret: SECRET, authority_id: AUTHORITY, business_id: BUSINESS, outlet_id: OUTLET_A },
      { key_id: KEY_B, secret: SECRET, authority_id: AUTHORITY, business_id: BUSINESS, outlet_id: OUTLET_B }
    ]
  })
  const urls = await receiver.start()
  t.after(() => receiver.close())
  return { receiver, urls }
}

function bundleFor(outletId, events, batchId = randomUUID()) {
  return buildSyntheticBundle({
    batchId, authorityId: AUTHORITY, businessId: BUSINESS, outletId, events
  })
}

test('fake receiver validates signed scoped manifests and link proofs', async (t) => {
  const { receiver, urls } = await startFixture(t)
  receiver.state.setClock(T1)
  const bundle = bundleFor(OUTLET_A, [saleEvent(1)])

  // Valid signed batch for the link scope ingests.
  const ok = await postBatch(urls, { bundle })
  assert.equal(ok.status, 200, JSON.stringify(ok.body))
  assert.equal(ok.body.state, 'ingested')
  assert.ok(ok.body.received_at)

  // Bad signature is refused before ingest and counted.
  const badSig = await postBatch(urls, { bundle: bundleFor(OUTLET_A, [saleEvent(2)]), secret: 'wrong-secret-wrong-secret-0123456789ab' })
  assert.equal(badSig.status, 401)
  assert.equal(badSig.body.code, 'SIGNATURE_INVALID')
  assert.ok(receiver.state.counters.signatureRejected >= 1)

  // A batch scoped to the other outlet under this link is refused.
  const wrongScope = await postBatch(urls, { bundle: bundleFor(OUTLET_B, [saleEvent(2)]) })
  assert.equal(wrongScope.status, 403)
  assert.equal(wrongScope.body.code, 'SCOPE_MISMATCH')

  // Tampered payload with a recomputed manifest hash (so only the per-event
  // payload hash is wrong) is refused.
  const tampered = bundleFor(OUTLET_A, [saleEvent(2)])
  tampered.events[0].payload.receipt.total = '999.99'
  tampered.manifest_hash = manifestHashOf(tampered)
  const tamperedResult = await postBatch(urls, { bundle: tampered })
  assert.equal(tamperedResult.status, 409)
  assert.equal(tamperedResult.body.code, 'BATCH_EVENT_HASH_MISMATCH')

  // Link status proof: correct HMAC over {key_id, nonce} returns scoped proof.
  const nonce = randomUUID()
  const proofResponse = await fetch(urls.linkStatusUrl, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key_id: KEY_A, nonce, signature: signLinkProof(SECRET, { key_id: KEY_A, nonce }) })
  })
  assert.equal(proofResponse.status, 200)
  const proof = await proofResponse.json()
  assert.equal(proof.outlet_id, OUTLET_A)
  assert.equal(proof.active, true)
  assert.equal(proof.signature, signLinkProof(SECRET, {
    key_id: KEY_A, nonce, authority_id: AUTHORITY, business_id: BUSINESS, outlet_id: OUTLET_A, active: true, revoked: false
  }))
})

test('fake receiver keeps exact stable batch ids: replay dedupes, changed content conflicts', async (t) => {
  const { receiver, urls } = await startFixture(t)
  receiver.state.setClock(T1)
  const bundle = bundleFor(OUTLET_A, [saleEvent(1), saleEvent(2)])

  const first = await postBatch(urls, { bundle })
  assert.equal(first.status, 200)
  assert.equal(first.body.inserted_events, 2)
  const reference = first.body.receiver_reference

  const replay = await postBatch(urls, { bundle })
  assert.equal(replay.status, 200)
  assert.equal(replay.body.state, 'ingested')
  assert.equal(replay.body.receiver_reference, reference)
  assert.equal(replay.body.inserted_events, 0)
  assert.equal(replay.body.replayed_events, 2)
  assert.equal(receiver.state.events.size, 2, 'replay must not duplicate events')

  const changed = bundleFor(OUTLET_A, [saleEvent(1, { total: '1.00' }), saleEvent(2)], bundle.batch_id)
  const conflict = await postBatch(urls, { bundle: changed })
  assert.equal(conflict.status, 409)
  assert.equal(conflict.body.code, 'BATCH_PAYLOAD_CONFLICT')
  assert.equal(receiver.state.events.size, 2)
})

test('fake receiver refuses sequence gaps and accepts the filling batch in order', async (t) => {
  const { receiver, urls } = await startFixture(t)
  receiver.state.setClock(T1)
  const first = bundleFor(OUTLET_A, [saleEvent(10), saleEvent(11)])
  assert.equal((await postBatch(urls, { bundle: first })).status, 200)

  const gapped = bundleFor(OUTLET_A, [saleEvent(13)])
  const gap = await postBatch(urls, { bundle: gapped })
  assert.equal(gap.status, 409)
  assert.equal(gap.body.code, 'SEQUENCE_GAP')
  assert.equal(gap.body.expected_from_sequence, 12)
  assert.equal(receiver.state.counters.gapRefused, 1)
  assert.equal(receiver.state.events.size, 2, 'gapped batch must not be ingested')

  const filler = bundleFor(OUTLET_A, [saleEvent(12)])
  assert.equal((await postBatch(urls, { bundle: filler })).status, 200)

  // The exact gapped batch resends unchanged and now ingests.
  const retried = await postBatch(urls, { bundle: gapped })
  assert.equal(retried.status, 200, JSON.stringify(retried.body))
  assert.equal(receiver.state.events.size, 4)

  const bars = await (await fetch(`${urls.baseUrl}/v1/owner/bars`)).json()
  const barA = bars.bars.find((bar) => bar.key_id === KEY_A)
  assert.equal(barA.freshness.contiguous_watermark, 13)
})

test('per-category freshness and quiet outlet: busy outlet does not refresh the quiet one (F17)', async (t) => {
  const { receiver, urls } = await startFixture(t)
  receiver.state.setClock(T1)
  const saleBundle = bundleFor(OUTLET_A, [saleEvent(1)])
  assert.equal((await postBatch(urls, { bundle: saleBundle })).status, 200)

  receiver.state.setClock(T2)
  const stockBundle = bundleFor(OUTLET_A, [syntheticEvent({
    eventId: randomUUID(), commitSequence: 2, eventType: 'stock.received',
    operationId: randomUUID(), payload: { receipt: { product_id: randomUUID(), delta: '5' } }
  })])
  assert.equal((await postBatch(urls, { bundle: stockBundle })).status, 200)

  let bars = await (await fetch(`${urls.baseUrl}/v1/owner/bars`)).json()
  const a = bars.bars.find((bar) => bar.key_id === KEY_A)
  const b = bars.bars.find((bar) => bar.key_id === KEY_B)
  assert.equal(a.freshness.by_category.sales, T1)
  assert.equal(a.freshness.by_category.stock, T2)
  assert.equal(a.freshness.by_category.cashup, null, 'sales/stock ingest must not claim cashup freshness')
  assert.equal(a.last_ingested_at, T2)
  assert.equal(a.stale, false)
  assert.equal(b.last_ingested_at, null)
  assert.equal(b.stale, true)
  assert.equal(b.freshness.by_category.sales, null)

  // 21 minutes pass with no ingest anywhere: A ages stale on its own
  // timestamps; nothing refreshes B.
  receiver.state.setClock('2026-12-13T10:26:00.000Z')
  bars = await (await fetch(`${urls.baseUrl}/v1/owner/bars`)).json()
  const aLater = bars.bars.find((bar) => bar.key_id === KEY_A)
  const bLater = bars.bars.find((bar) => bar.key_id === KEY_B)
  assert.equal(aLater.stale, true)
  assert.equal(aLater.last_ingested_at, T2, 'quiet passage of time must not move the evidence timestamp')
  assert.equal(bLater.last_ingested_at, null)

  // B trades once: only B refreshes now; A keeps its older evidence.
  receiver.state.setClock('2026-12-13T10:27:00.000Z')
  const bBundle = bundleFor(OUTLET_B, [saleEvent(1)], randomUUID())
  assert.equal((await postBatch(urls, { keyId: KEY_B, outletId: OUTLET_B, bundle: bBundle })).status, 200)
  bars = await (await fetch(`${urls.baseUrl}/v1/owner/bars`)).json()
  assert.equal(bars.bars.find((bar) => bar.key_id === KEY_B).freshness.by_category.sales, '2026-12-13T10:27:00.000Z')
  assert.equal(bars.bars.find((bar) => bar.key_id === KEY_A).freshness.by_category.sales, T1)
})

test('dropped ACK: resend of the same batch id dedupes at the receiver', async (t) => {
  const { receiver, urls } = await startFixture(t)
  receiver.state.setClock(T1)
  const bundle = bundleFor(OUTLET_A, [saleEvent(1), saleEvent(2)])

  receiver.state.setMode('drop-ack')
  await assert.rejects(postBatch(urls, { bundle }), 'the dropped acknowledgement must surface as a failed request')
  assert.equal(receiver.state.events.size, 2, 'receiver ingested before the ACK was lost')

  receiver.state.setMode('ingest')
  const resent = await postBatch(urls, { bundle })
  assert.equal(resent.status, 200)
  assert.equal(resent.body.state, 'ingested')
  assert.equal(resent.body.inserted_events, 0, 'resend must be a deduped replay, not a second ingest')
  assert.equal(receiver.state.events.size, 2)
  const batchIds = receiver.state.bodies.map((body) => JSON.parse(body).batch_id)
  assert.ok(batchIds.length >= 2 && batchIds.every((id) => id === bundle.batch_id))
})

test('received/validated acknowledgements do not ingest; later ingest of the same batch completes', async (t) => {
  const { receiver, urls } = await startFixture(t)
  receiver.state.setClock(T1)
  const bundle = bundleFor(OUTLET_A, [saleEvent(1)])

  receiver.state.setMode('received')
  const received = await postBatch(urls, { bundle })
  assert.equal(received.body.state, 'received')
  assert.equal(receiver.state.events.size, 0)

  receiver.state.setMode('validated')
  const validated = await postBatch(urls, { bundle })
  assert.equal(validated.body.state, 'validated')
  assert.equal(receiver.state.events.size, 0)

  receiver.state.setMode('ingest')
  const ingested = await postBatch(urls, { bundle })
  assert.equal(ingested.body.state, 'ingested')
  assert.equal(ingested.body.inserted_events, 1)
  assert.equal(receiver.state.events.size, 1)
})

test('projection read-back equals the ingested sale totals per outlet', async (t) => {
  const { receiver, urls } = await startFixture(t)
  receiver.state.setClock(T1)
  const a = bundleFor(OUTLET_A, [
    saleEvent(1, { total: '29.75', tax: '3.50', tip: '1.25' }),
    saleEvent(2, { total: '14.75', tax: '1.75', tip: '0.50' })
  ])
  assert.equal((await postBatch(urls, { bundle: a })).status, 200)
  const b = bundleFor(OUTLET_B, [saleEvent(1, { total: '10.00', tax: '0.00', tip: '0.00' })])
  assert.equal((await postBatch(urls, { keyId: KEY_B, outletId: OUTLET_B, bundle: b })).status, 200)

  const salesA = await (await fetch(`${urls.baseUrl}/v1/owner/bars/${KEY_A}/sales?from=2026-12-13&to=2026-12-13`)).json()
  assert.equal(salesA.complete, true)
  assert.equal(salesA.totals.gross_sales, '44.50')
  assert.equal(salesA.totals.net_sales, '44.50')
  assert.equal(salesA.totals.tax, '5.25')
  assert.equal(salesA.totals.tips, '1.75')
  assert.equal(salesA.totals.committed_sales, 2)
  assert.equal(salesA.freshness.by_category.sales, T1)
  assert.equal(salesA.freshness.by_category.stock, null)

  const salesB = await (await fetch(`${urls.baseUrl}/v1/owner/bars/${KEY_B}/sales?from=2026-12-13&to=2026-12-13`)).json()
  assert.equal(salesB.totals.gross_sales, '10.00')
  assert.equal(salesB.totals.committed_sales, 1)
})

test('revoked link is refused at ingest and hides its projection', async (t) => {
  const { receiver, urls } = await startFixture(t)
  receiver.state.setClock(T1)
  const bundle = bundleFor(OUTLET_A, [saleEvent(1)])
  assert.equal((await postBatch(urls, { bundle })).status, 200)

  receiver.state.setLinkRevoked(KEY_A, true)
  const refused = await postBatch(urls, { bundle: bundleFor(OUTLET_A, [saleEvent(2)]) })
  assert.equal(refused.status, 403)
  const sales = await fetch(`${urls.baseUrl}/v1/owner/bars/${KEY_A}/sales?from=2026-12-13&to=2026-12-13`)
  assert.equal(sales.status, 403)
})
