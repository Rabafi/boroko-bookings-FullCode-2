// Disposable in-memory fake reporting receiver for tests ONLY.
//
// This fixture implements the same wire contract as the PG-backed fakes in
// cloud-sync.test.mjs / owner-receiver.test.mjs (signed scoped manifests,
// /v1/links/status proofs, /v1/cloud/batches ingestion) without PostgreSQL,
// so scenario tests can run fast and can simulate dropped acknowledgements,
// held responses, sequence gaps and per-category freshness cheaply.
//
// Deliberate divergences from the PG contract in db/cloud-receiver/0001
// (documented, test-only):
//   * Strict ordered-contiguous ingest: a NEW batch whose from_sequence
//     skips past the outlet's contiguous watermark is refused with
//     SEQUENCE_GAP. The PG contract instead records late-sequence batches.
//     The first batch for an outlet establishes the baseline watermark.
//   * Manifest/payload hashes are recomputed with the JS canonicalJson, so
//     this fixture is authoritative only for bundles built by the helpers
//     below (string decimals, integer sequences). DB-produced batches are
//     exercised against the PG receiver in reporting-scenarios.test.mjs.
//   * Owner projection endpoints are unauthenticated and simplified; they
//     exist to assert read-back totals and freshness fields, not sessions.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import http from 'node:http'
import { canonicalJson } from '@tsa-bonno/bar-contracts'

export const FAKE_RECEIVER_TRANSPORT_FIELDS = [
  'manifest_hash', 'signature', 'signature_key_id', 'signature_algorithm',
  'signature_status', 'status', 'transport_status'
]

export function sha256Text(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function signBatch(secret, keyId, batchId, manifestHash) {
  return createHmac('sha256', secret).update(`${keyId}.${batchId}.${manifestHash}`, 'utf8').digest('hex')
}

export function signLinkProof(secret, proof) {
  return createHmac('sha256', secret).update(canonicalJson(proof), 'utf8').digest('hex')
}

export function manifestHashOf(bundle) {
  const manifest = { ...bundle }
  for (const field of FAKE_RECEIVER_TRANSPORT_FIELDS) delete manifest[field]
  return sha256Text(canonicalJson(manifest))
}

export function fakeReceiverCategory(eventType) {
  if (typeof eventType !== 'string') return 'other'
  if (eventType.startsWith('sale.')) return 'sales'
  if (eventType.startsWith('stock.')) return 'stock'
  if (eventType.startsWith('cashup.')) return 'cashup'
  return 'other'
}

/** Build one synthetic outbox event with a correct payload hash. */
export function syntheticEvent({
  eventId, commitSequence, eventIndex = 0, eventType, operationId,
  authorityEpoch = 1, businessDate = '2026-12-13', payload, createdAt = '2026-12-13T10:00:00.000Z'
}) {
  return {
    event_id: eventId,
    commit_sequence: commitSequence,
    event_index: eventIndex,
    event_type: eventType,
    operation_id: operationId,
    authority_epoch: authorityEpoch,
    business_date: businessDate,
    payload,
    payload_hash: sha256Text(canonicalJson(payload)),
    created_at: createdAt
  }
}

/** Build a complete signed-bundle object (manifest fields + manifest_hash). */
export function buildSyntheticBundle({
  batchId, authorityId, businessId, outletId, authorityEpoch = 1, events,
  createdAt = '2026-12-13T10:01:00.000Z'
}) {
  const sequences = events.map((event) => event.commit_sequence)
  const bundle = {
    schema: 'bar-local-export-bundle',
    schema_version: 1,
    batch_id: batchId,
    authority_id: authorityId,
    authority_epoch: authorityEpoch,
    business_id: businessId,
    outlet_id: outletId,
    from_sequence: Math.min(...sequences),
    to_sequence: Math.max(...sequences),
    checkpoint: Math.max(...sequences),
    event_count: events.length,
    created_at: createdAt,
    events
  }
  return { ...bundle, manifest_hash: manifestHashOf(bundle) }
}

function toCents(value) {
  if (typeof value !== 'string' || !/^-?\d+(?:\.\d{1,2})?$/.test(value)) return null
  const negative = value.startsWith('-')
  const [whole, decimals = ''] = value.replace(/^-/, '').split('.')
  const cents = BigInt(whole) * 100n + BigInt(decimals.padEnd(2, '0') || '0')
  return negative ? -cents : cents
}

function fromCents(cents) {
  const negative = cents < 0n
  const absolute = negative ? -cents : cents
  return `${negative ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`
}

function timingSafeHexEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  try { return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex')) } catch { return false }
}

const outletKey = (authorityId, businessId, outletId) => `${authorityId}|${businessId}|${outletId}`

/**
 * @param {{links: Array<{key_id:string, secret:string, authority_id:string, business_id:string, outlet_id:string, active?:boolean, revoked?:boolean}>, businessName?: string}} options
 */
export function startFakeReceiver(options) {
  const links = new Map()
  for (const link of options.links ?? []) {
    links.set(link.key_id, { active: true, revoked: false, ...link })
  }
  const state = {
    mode: 'ingest',
    counters: { total: 0, byPath: {}, linkStatus: 0, batches: 0, signatureRejected: 0, gapRefused: 0 },
    bodies: [],
    batches: new Map(),
    events: new Map(),
    outlets: new Map(),
    clockIso: null,
    held: null,
    nowIso() { return this.clockIso ?? new Date().toISOString() },
    setClock(iso) { this.clockIso = iso },
    setMode(mode) { this.mode = mode },
    setLinkRevoked(keyId, revoked = true) {
      const link = links.get(keyId)
      if (link) { link.revoked = revoked; link.active = !revoked }
    },
    resetCounters() {
      state.counters = { total: 0, byPath: {}, linkStatus: 0, batches: 0, signatureRejected: 0, gapRefused: 0 }
    },
    holdNextAck() {
      let release
      let signalHeld
      const gate = new Promise((resolve) => { release = resolve })
      const heldSignal = new Promise((resolve) => { signalHeld = resolve })
      state.held = { gate, release, signalHeld }
      return state.held
    },
    releaseHeld() { state.held?.release() },
    outletState(link) {
      const key = outletKey(link.authority_id, link.business_id, link.outlet_id)
      if (!state.outlets.has(key)) {
        state.outlets.set(key, {
          seenSequences: new Set(),
          baseline: null,
          contiguousWatermark: null,
          lastIngestedAt: null,
          byCategory: { sales: null, stock: null, cashup: null, other: null },
          ingestedEvents: 0
        })
      }
      return state.outlets.get(key)
    },
    freshness(link) {
      const outlet = state.outletState(link)
      const now = Date.parse(state.nowIso())
      const last = outlet.lastIngestedAt
      return {
        last_ingested_at: last,
        by_category: { ...outlet.byCategory },
        contiguous_watermark: outlet.contiguousWatermark,
        ingested_events: outlet.ingestedEvents,
        stale: !last || !Number.isFinite(now) || now - Date.parse(last) > 20 * 60_000
      }
    },
    ingestedEventsFor(link, from, to) {
      return [...state.events.values()].filter((event) =>
        event.authority_id === link.authority_id && event.business_id === link.business_id
        && event.outlet_id === link.outlet_id
        && (!from || event.business_date >= from) && (!to || event.business_date <= to))
        .sort((a, b) => a.commit_sequence - b.commit_sequence || a.event_index - b.event_index)
    }
  }

  function sendJson(res, status, body) {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }

  function receiptOf(event) {
    const payload = event.payload
    return payload && typeof payload === 'object' && payload.receipt && typeof payload.receipt === 'object'
      ? payload.receipt : payload
  }

  function advanceWatermark(outlet) {
    if (outlet.contiguousWatermark === null) {
      outlet.contiguousWatermark = outlet.baseline
    }
    while (outlet.seenSequences.has(outlet.contiguousWatermark + 1)) {
      outlet.contiguousWatermark += 1
    }
  }

  async function ingestBundle(link, parsed) {
    const batchKey = `${parsed.authority_id}|${parsed.batch_id}`
    const existing = state.batches.get(batchKey)
    if (existing) {
      if (existing.manifest_hash !== parsed.manifest_hash) {
        return { status: 409, body: { ok: false, code: 'BATCH_PAYLOAD_CONFLICT', message: 'This batch id was already received with different content.' } }
      }
      if (existing.state === 'ingested') {
        return { status: 200, body: ackBody(existing, parsed, { insertedEvents: 0, replayedEvents: existing.events.length, idempotent: true }) }
      }
    }
    if (state.mode === 'received' || state.mode === 'validated') {
      const record = {
        manifest_hash: parsed.manifest_hash, state: state.mode,
        outlet_id: parsed.outlet_id, events: [], receiver_reference: receiverReference(parsed)
      }
      state.batches.set(batchKey, record)
      return { status: 200, body: ackBody(record, parsed, { insertedEvents: 0, replayedEvents: 0, idempotent: false }) }
    }
    // Ordered-contiguous rule (fixture contract): refuse a new batch that
    // skips past the outlet watermark. The refused batch is not stored, so
    // the identical resend is accepted once the gap batch arrives.
    const outlet = state.outletState(link)
    if (outlet.baseline !== null && parsed.from_sequence > outlet.contiguousWatermark + 1) {
      state.counters.gapRefused += 1
      return {
        status: 409,
        body: {
          ok: false, code: 'SEQUENCE_GAP',
          message: `Batch starts at sequence ${parsed.from_sequence} but the contiguous watermark for this outlet is ${outlet.contiguousWatermark}; expected from_sequence ${outlet.contiguousWatermark + 1}.`,
          expected_from_sequence: outlet.contiguousWatermark + 1
        }
      }
    }
    // Validate every event before inserting any (atomic fixture ingest).
    for (const event of parsed.events) {
      const prior = state.events.get(`${parsed.authority_id}|${event.event_id}`)
      if (prior && (prior.payload_hash !== event.payload_hash || prior.commit_sequence !== event.commit_sequence || prior.event_index !== event.event_index)) {
        return { status: 409, body: { ok: false, code: 'EVENT_PAYLOAD_CONFLICT', message: `Event ${event.event_id} was already received with different content.` } }
      }
    }
    const receivedAt = state.nowIso()
    if (outlet.baseline === null) outlet.baseline = parsed.from_sequence
    let inserted = 0
    let replayed = 0
    for (const event of parsed.events) {
      const eventKey = `${parsed.authority_id}|${event.event_id}`
      if (state.events.has(eventKey)) { replayed += 1; continue }
      state.events.set(eventKey, {
        ...event, authority_id: parsed.authority_id, business_id: parsed.business_id,
        outlet_id: parsed.outlet_id, batch_id: parsed.batch_id, received_at: receivedAt
      })
      outlet.seenSequences.add(event.commit_sequence)
      inserted += 1
    }
    advanceWatermark(outlet)
    if (inserted > 0) {
      outlet.lastIngestedAt = receivedAt
      outlet.ingestedEvents += inserted
      for (const event of parsed.events) {
        if (state.events.get(`${parsed.authority_id}|${event.event_id}`)?.received_at === receivedAt) {
          outlet.byCategory[fakeReceiverCategory(event.event_type)] = receivedAt
        }
      }
    }
    const record = {
      manifest_hash: parsed.manifest_hash, state: 'ingested', outlet_id: parsed.outlet_id,
      events: parsed.events, receiver_reference: receiverReference(parsed), received_at: receivedAt
    }
    state.batches.set(batchKey, record)
    return { status: 200, body: ackBody(record, parsed, { insertedEvents: inserted, replayedEvents: replayed, idempotent: inserted === 0 }) }
  }

  function receiverReference(parsed) {
    return `fake-receiver:${parsed.authority_id}:${parsed.batch_id}`
  }

  function ackBody(record, parsed, { insertedEvents, replayedEvents, idempotent }) {
    void parsed
    return {
      ok: true,
      state: record.state,
      receiver_reference: record.receiver_reference,
      manifest_hash: record.manifest_hash,
      received_at: record.received_at ?? state.nowIso(),
      inserted_events: insertedEvents,
      replayed_events: replayedEvents,
      idempotent
    }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    state.counters.total += 1
    state.counters.byPath[url.pathname] = (state.counters.byPath[url.pathname] ?? 0) + 1
    try {
      if (req.method === 'POST' && url.pathname === '/v1/links/status') {
        state.counters.linkStatus += 1
        const chunks = []
        for await (const chunk of req) chunks.push(Buffer.from(chunk))
        let body
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { body = null }
        const link = body ? links.get(body.key_id) : null
        if (!link || !timingSafeHexEquals(body.signature, signLinkProof(link.secret, { key_id: body.key_id, nonce: body.nonce }))) {
          state.counters.signatureRejected += 1
          sendJson(res, 401, { ok: false, code: 'LINK_UNAUTHENTICATED' })
          return
        }
        const proof = {
          key_id: link.key_id, nonce: body.nonce, authority_id: link.authority_id,
          business_id: link.business_id, outlet_id: link.outlet_id,
          active: link.active && !link.revoked, revoked: link.revoked
        }
        sendJson(res, 200, { ...proof, signature: signLinkProof(link.secret, proof) })
        return
      }

      if (req.method === 'POST' && url.pathname === '/v1/cloud/batches') {
        state.counters.batches += 1
        const chunks = []
        for await (const chunk of req) chunks.push(Buffer.from(chunk))
        const rawBody = Buffer.concat(chunks).toString('utf8')
        state.bodies.push(rawBody)
        let parsed
        try { parsed = JSON.parse(rawBody) } catch {
          sendJson(res, 400, { ok: false, code: 'BODY_INVALID' }); return
        }
        const keyId = req.headers['x-bar-key-id']
        const link = links.get(keyId)
        if (!link) {
          state.counters.signatureRejected += 1
          sendJson(res, 401, { ok: false, code: 'SIGNATURE_INVALID' }); return
        }
        if (!link.active || link.revoked) {
          sendJson(res, 403, { ok: false, code: 'OWNER_LINK_REVOKED', message: 'The owner link is not active.' }); return
        }
        const expected = signBatch(link.secret, keyId, parsed.batch_id, parsed.manifest_hash)
        if (!timingSafeHexEquals(req.headers['x-bar-signature'], expected)
          || req.headers['x-bar-manifest-hash'] !== parsed.manifest_hash
          || req.headers['x-bar-batch-id'] !== parsed.batch_id
          || req.headers['x-bar-authority-id'] !== parsed.authority_id) {
          state.counters.signatureRejected += 1
          sendJson(res, 401, { ok: false, code: 'SIGNATURE_INVALID' }); return
        }
        if (parsed.authority_id !== link.authority_id || parsed.business_id !== link.business_id || parsed.outlet_id !== link.outlet_id) {
          sendJson(res, 403, { ok: false, code: 'SCOPE_MISMATCH', message: 'The signed batch scope does not match this owner link.' }); return
        }
        if (parsed.schema !== 'bar-local-export-bundle' || parsed.schema_version !== 1) {
          sendJson(res, 409, { ok: false, code: 'BATCH_SCHEMA_UNSUPPORTED' }); return
        }
        if (manifestHashOf(parsed) !== parsed.manifest_hash) {
          sendJson(res, 409, { ok: false, code: 'BATCH_MANIFEST_HASH_MISMATCH' }); return
        }
        if (!Array.isArray(parsed.events) || parsed.event_count !== parsed.events.length) {
          sendJson(res, 409, { ok: false, code: 'BATCH_EVENT_COUNT_MISMATCH' }); return
        }
        let previousKey = ''
        for (const event of parsed.events) {
          if (event.commit_sequence < parsed.from_sequence || event.commit_sequence > parsed.to_sequence) {
            sendJson(res, 409, { ok: false, code: 'BATCH_EVENT_OUT_OF_RANGE' }); return
          }
          if (sha256Text(canonicalJson(event.payload)) !== event.payload_hash) {
            sendJson(res, 409, { ok: false, code: 'BATCH_EVENT_HASH_MISMATCH', message: `Event ${event.event_id} payload hash does not match its payload.` }); return
          }
          const orderKey = `${String(event.commit_sequence).padStart(20, '0')}:${String(event.event_index).padStart(10, '0')}`
          if (orderKey <= previousKey) {
            sendJson(res, 409, { ok: false, code: 'BATCH_EVENT_ORDER_INVALID' }); return
          }
          previousKey = orderKey
        }

        const outcome = await ingestBundle(link, parsed)
        if (state.mode === 'drop-ack' && outcome.status === 200) {
          // Ingested above; the acknowledgement is deliberately lost.
          req.socket.destroy()
          return
        }
        if (state.mode === 'hold-ack' && outcome.status === 200 && state.held) {
          const held = state.held
          held.signalHeld()
          await held.gate
        }
        let { body } = outcome
        if (state.mode === 'ingest-no-received-at' && outcome.status === 200) {
          const { received_at: _omitted, ...rest } = body
          body = rest
        }
        sendJson(res, outcome.status, body)
        return
      }

      const barsMatch = req.method === 'GET' && url.pathname === '/v1/owner/bars'
      if (barsMatch) {
        const bars = [...links.values()].map((link) => {
          const freshness = state.freshness(link)
          return {
            key_id: link.key_id, authority_id: link.authority_id, business_id: link.business_id,
            outlet_id: link.outlet_id, business_name: options.businessName ?? 'Fake Receiver Bar',
            active: link.active && !link.revoked, revoked: link.revoked,
            last_ingested_at: freshness.last_ingested_at, stale: freshness.stale, freshness
          }
        })
        sendJson(res, 200, { ok: true, server_time: state.nowIso(), bars })
        return
      }

      const projectionMatch = /^\/v1\/owner\/bars\/([^/]+)\/(sales|operations)$/.exec(url.pathname)
      if (req.method === 'GET' && projectionMatch) {
        const [, keyId, kind] = projectionMatch
        const link = links.get(decodeURIComponent(keyId))
        if (!link) { sendJson(res, 404, { ok: false, message: 'This Bar was not found.' }); return }
        if (!link.active || link.revoked) { sendJson(res, 403, { ok: false, message: 'This Bar connection is not active.' }); return }
        const from = url.searchParams.get('from')
        const to = url.searchParams.get('to')
        const events = state.ingestedEventsFor(link, from, to)
        const freshness = state.freshness(link)
        if (kind === 'sales') {
          const saleEvents = events.filter((e) => ['sale.committed', 'sale.returned', 'sale.voided', 'sale.corrected_after_close'].includes(e.event_type))
          let complete = true
          let gross = 0n; let returns = 0n; let voids = 0n; let corrections = 0n; let tax = 0n; let tips = 0n; let committed = 0
          for (const event of saleEvents) {
            const receipt = receiptOf(event)
            const total = toCents(receipt?.total)
            const eventTax = toCents(receipt?.tax) ?? 0n
            const eventTip = toCents(receipt?.tip) ?? 0n
            if (total === null || !receipt?.sale_id) { complete = false; break }
            if (event.event_type === 'sale.committed') { gross += total; tax += eventTax; tips += eventTip; committed += 1 } else if (event.event_type === 'sale.returned') returns -= total
            else if (event.event_type === 'sale.voided') voids -= total
            else corrections += total
          }
          // Net mirrors the PG projection: the signed sum of every receipt
          // total in range (committed positive, adjustments as signed).
          let signedNet = 0n
          if (complete) {
            for (const event of saleEvents) signedNet += toCents(receiptOf(event).total)
          }
          sendJson(res, 200, {
            ok: true,
            bar: { key_id: link.key_id, business_id: link.business_id, outlet_id: link.outlet_id },
            period: { from, to },
            complete,
            totals: complete ? {
              gross_sales: fromCents(gross), returns: fromCents(returns), voids: fromCents(voids),
              other_corrections_signed: fromCents(corrections), net_sales: fromCents(signedNet),
              committed_sales: committed, tax: fromCents(tax), tips: fromCents(tips)
            } : null,
            by_day: [],
            transactions: saleEvents.map((e) => ({
              event_type: e.event_type, operation_id: e.operation_id,
              commit_sequence: String(e.commit_sequence), business_date: e.business_date,
              total: receiptOf(e).total ?? null, received_at: e.received_at
            })),
            last_ingested_at: freshness.last_ingested_at,
            stale: freshness.stale,
            received_at: state.nowIso(),
            freshness
          })
          return
        }
        const stockEvents = events.filter((e) => e.event_type.startsWith('stock.') && e.event_type !== 'stock.lot.released')
        const cashupEvents = events.filter((e) => e.event_type === 'cashup.submitted')
        let variance = 0n
        for (const event of cashupEvents) {
          const receipt = receiptOf(event)
          const declared = toCents(receipt?.variance)
          if (declared !== null) variance += declared
          else {
            const counted = toCents(receipt?.counted_cash); const expected = toCents(receipt?.expected_cash)
            if (counted !== null && expected !== null) variance += counted - expected
          }
        }
        sendJson(res, 200, {
          ok: true,
          bar: { key_id: link.key_id, business_id: link.business_id, outlet_id: link.outlet_id },
          period: { from, to },
          complete: true, truncated: false,
          summary: {
            stock_movement_count: stockEvents.length, cashup_count: cashupEvents.length,
            submitted_variance_total: fromCents(variance)
          },
          stock_movements: stockEvents.map((e) => ({
            event_type: e.event_type, operation_id: e.operation_id, commit_sequence: String(e.commit_sequence),
            business_date: e.business_date, delta: receiptOf(e).delta ?? null, received_at: e.received_at
          })),
          stock_lot_events: [], cashups: [],
          last_ingested_at: freshness.last_ingested_at, stale: freshness.stale,
          received_at: state.nowIso(), freshness
        })
        return
      }

      sendJson(res, 404, { ok: false, code: 'NOT_FOUND' })
    } catch (error) {
      if (!res.destroyed) sendJson(res, 500, { ok: false, code: 'FAKE_RECEIVER_ERROR', message: String(error?.message ?? error) })
    }
  })

  return {
    state,
    server,
    async start() {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      const baseUrl = `http://127.0.0.1:${address.port}`
      return { baseUrl, batchesUrl: `${baseUrl}/v1/cloud/batches`, linkStatusUrl: `${baseUrl}/v1/links/status` }
    },
    async close() {
      server.closeAllConnections?.()
      await new Promise((resolve) => server.close(() => resolve()))
    }
  }
}
