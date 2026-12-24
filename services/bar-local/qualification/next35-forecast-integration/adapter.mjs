import { createHash } from 'node:crypto'
import { computeCertifiedReplenishmentForecast, stockMicros } from '../../../../src/renderer/src/components/restaurant/replenishmentPlan.js'

// Candidate service-side orchestration. tx is a single authenticated PostgreSQL
// transaction. Dependencies are trusted service implementations, never IPC input.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const isId = value => typeof value === 'string' && UUID.test(value)
const safe = value => Number.isSafeInteger(value) && value >= 0
const fail = reason => { throw new Error(reason) }
const encode = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? v.toString() : v)
const fingerprint = value => createHash('sha256').update(encode(value)).digest('hex')
const day = (date, offset) => new Date(Date.parse(date) + offset * 86400000).toISOString().slice(0, 10)
async function scalar(tx, sql, args) {
  const reply = await tx.query(sql, args)
  if (reply.rows.length !== 1) fail('invalid-service-reply')
  return reply.rows[0].value
}
function sessionArgs(session) {
  if (!session || typeof session.tokenHash !== 'string' || !isId(session.deviceId) ||
      !isId(session.authorityId) || !Number.isSafeInteger(session.authorityEpoch) || session.authorityEpoch < 1 ||
      !isId(session.businessId) || !isId(session.outletId) || !isId(session.actorId)) fail('invalid-session')
  return [session.tokenHash, session.deviceId, session.authorityId, session.authorityEpoch]
}
function sameSession(reply, s) {
  return reply && reply.authority_id === s.authorityId && reply.authority_epoch === s.authorityEpoch &&
    reply.business_id === s.businessId && reply.outlet_id === s.outletId &&
    reply.actor_staff_id === s.actorId && reply.device_id === s.deviceId
}
function quantity(value) {
  const parsed = stockMicros(value)
  if (parsed === null || parsed < 0n) fail('invalid-quantity')
  return parsed
}
function integerQuantity(value) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,17})$/.test(value)) fail('invalid-policy-quantity')
  return BigInt(value)
}

export async function previewForecast(tx, session, request, dependencies) {
  const args = sessionArgs(session)
  if (!isId(request?.productId) || !isId(request?.supplierId)) fail('invalid-request')
  if (typeof dependencies?.verifyObservation !== 'function') {
    return { status: 'unavailable', reason: 'authority-verifier-unavailable' }
  }
  const evidence = await scalar(tx, 'SELECT bar_local.query_stock_forecast_evidence($1,$2,$3,$4,$5::jsonb) AS value',
    [...args, encode({ outlet_id: session.outletId, product_id: request.productId,
      supplier_id: request.supplierId })])
  if (evidence?.status !== 'unqualified-evidence') return { status: 'unavailable', reason: 'facts-unverified' }
  if (!sameSession(evidence, session) || !safe(evidence.watermark) || !/^\d{4}-\d{2}-\d{2}$/.test(evidence.business_date) ||
      evidence.facts?.product_id !== request.productId || evidence.facts?.supplier_id !== request.supplierId ||
      evidence.facts?.business_date !== evidence.business_date || !isId(evidence.facts?.unit_id) ||
      !Number.isSafeInteger(evidence.facts?.unit_revision) || evidence.facts.unit_revision < 1 ||
      !Number.isSafeInteger(evidence.facts?.policy_version) || evidence.facts.policy_version < 1 ||
      !Array.isArray(evidence.facts.inbound)) fail('incompatible-evidence')
  // Only the authenticated, owner-approved database revision supplies terms.
  const spec = evidence.facts.policy
  if (!spec || spec.enabled !== true || spec.product_id !== request.productId || spec.supplier_id !== request.supplierId) {
    return { status: 'unavailable', reason: 'policy-unverified' }
  }
  const policy = { lookbackDays: spec.lookback_days, minSamplesPerWeekday: spec.min_samples_per_weekday,
    minPositiveDays: spec.min_positive_days, reviewDays: spec.review_days, safetyStockMicros: integerQuantity(spec.safety_stock_micros) }
  const supplier = { id: request.supplierId, verified: true, leadTimeDays: spec.lead_time_days,
    packMicros: integerQuantity(spec.pack_micros), minimumOrderMicros: integerQuantity(spec.minimum_order_micros) }
  if (!Number.isSafeInteger(policy.lookbackDays) || policy.lookbackDays < 1 || policy.lookbackDays > 90 ||
      !Number.isSafeInteger(policy.reviewDays) || policy.reviewDays < 1 || policy.reviewDays > 60 ||
      !Number.isSafeInteger(supplier.leadTimeDays) || supplier.leadTimeDays < 0 || supplier.leadTimeDays > 60 ||
      supplier.leadTimeDays + policy.reviewDays > 61 || !Array.isArray(evidence.history) ||
      evidence.history.length !== policy.lookbackDays) fail('invalid-policy')
  const scope = { authorityId: session.authorityId, authorityEpoch: session.authorityEpoch,
    businessId: session.businessId, outletId: session.outletId, productId: request.productId,
    unitId: evidence.facts.unit_id, unitRevision: evidence.facts.unit_revision }
  const observations = []
  for (let i = 0; i < evidence.history.length; i++) {
    const item = evidence.history[i]
    if (item?.date !== day(evidence.business_date, i - policy.lookbackDays)) fail('incompatible-history')
    // The verifier must authenticate the exact raw evidence and current signed
    // till proofs. Missing proof remains unknown even if raw rows look complete.
    const result = item.attestation && item.raw?.status === 'raw-unverified'
      ? await dependencies.verifyObservation({ session, scope, date: item.date, raw: item.raw,
        attestation: item.attestation, watermark: evidence.watermark })
      : null
    observations.push({ date: item.date, result: result || { status: 'unknown', reason: 'authority-evidence-missing' } })
  }
  const calendar = []
  const coverDays = supplier.leadTimeDays + policy.reviewDays
  for (let i = 0; i < coverDays; i++) {
    const date = day(evidence.business_date, i)
    const reply = await scalar(tx, "SELECT bar_local.query_dispatch($1,$2,$3,$4,'stock.trading_calendar_day',$5::jsonb) AS value",
      [...args, encode({ outlet_id: session.outletId, business_date: date })])
    if (!reply?.complete || reply.snapshot_watermark !== evidence.watermark ||
        reply.scope?.business_id !== session.businessId || reply.scope?.outlet_id !== session.outletId ||
        reply.scope?.actor_staff_id !== session.actorId || reply.scope?.device_id !== session.deviceId ||
        reply.data?.business_date !== date || !Array.isArray(reply.data?.scheduled_intervals)) {
      return { status: 'unavailable', reason: 'calendar-incomplete' }
    }
    calendar.push({ scope: { ...scope, businessDate: date, calendarRevision: reply.data.calendar_version },
      watermark: evidence.watermark, verified: true, isOpen: reply.data.scheduled_intervals.length > 0 })
  }
  const lines = evidence.facts.inbound.map(line => ({ id: line.id, status: line.status,
    confirmed: true, expectedDate: line.expected_on, orderedMicros: quantity(line.ordered),
    receivedMicros: quantity(line.received) }))
  const plan = computeCertifiedReplenishmentForecast({ scope, watermark: evidence.watermark,
    windowStart: evidence.business_date, policy, supplier, observations, calendar,
    stock: { scope, watermark: evidence.watermark, verified: true, usableMicros: quantity(evidence.facts.usable) },
    inbound: { scope, watermark: evidence.watermark, verified: true, lines } })
  if (plan.status !== 'ready') return plan
  const bound = { scope, watermark: evidence.watermark, date: evidence.business_date, facts: evidence.facts,
    policyRevision: evidence.facts.policy_version, policy, supplier, observations, calendar, plan }
  return { status: 'ready', plan, reviewFingerprint: fingerprint(bound), facts: evidence.facts,
    watermark: evidence.watermark, date: evidence.business_date }
}

// Recompute each line on the server. Only fingerprints from the displayed
// preview cross the boundary; quantities and facts are never client inputs.
export async function stageReviewedDraft(tx, session, request, dependencies) {
  const args = sessionArgs(session)
  if (!isId(request?.supplierId) || !safe(request.expectedDraftVersion) || !Array.isArray(request.lines) ||
      request.lines.length < 1 || request.lines.length > 100) fail('invalid-review')
  const seen = new Set(), lines = []
  let watermark, start, end
  for (const line of request.lines) {
    if (!isId(line?.productId) || seen.has(line.productId) || !/^[0-9a-f]{64}$/.test(line.reviewFingerprint ?? '')) fail('invalid-review')
    seen.add(line.productId)
    const fresh = await previewForecast(tx, session, { productId: line.productId, supplierId: request.supplierId }, dependencies)
    if (fresh.status !== 'ready' || fresh.reviewFingerprint !== line.reviewFingerprint ||
        fresh.plan.orderedMicros <= 0n) fail('RECOMMENDATION_STALE')
    const last = day(fresh.plan.windowEndExclusive, -1)
    if (watermark !== undefined && (watermark !== fresh.watermark || start !== fresh.date || end !== last)) fail('mixed-snapshot')
    watermark = fresh.watermark; start = fresh.date; end = last
    lines.push({ product_id: line.productId, ordered_micros: fresh.plan.orderedMicros.toString(),
      facts: fresh.facts, explanation: encode(fresh.plan) })
  }
  return scalar(tx, 'SELECT bar_local.stage_stock_forecast_review($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb) AS value',
    [...args, session.outletId, request.supplierId, start, end, request.expectedDraftVersion, watermark, encode(lines)])
}
