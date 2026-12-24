import test from 'node:test'
import assert from 'node:assert/strict'
import { previewForecast, stageReviewedDraft } from './adapter.mjs'

const id = n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const session = { tokenHash: 'fixture-token', deviceId: id(1), authorityId: id(2), authorityEpoch: 1,
  businessId: id(3), outletId: id(4), actorId: id(5) }
const productId = id(6), supplierId = id(7), unitId = id(8)
const date = '2026-12-24'
const addDays = n => new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10)
function fixture() {
  const state = { usable: '8', received: '0', due: date, supplierId, mark: 10, missing: false, wrongScope: false,
    policyVersion: 1, packMicros: '12000000', stages: [] }
  const deps = {
    async verifyObservation({ scope, date: observed, watermark }) {
      // Synthetic authority proof exists only in this isolated test.
      return { status: 'stocked', scope: { ...scope, businessDate: observed, calendarRevision: 1 },
        watermark, depletionMicros: 12000000n, stockoutIntervals: [], openMilliseconds: 3600000 }
    }
  }
  const tx = { async query(sql, args) {
    let value
    if (sql.includes('query_stock_forecast_evidence')) {
      value = { status: 'unqualified-evidence', authority_id: session.authorityId, authority_epoch: 1,
        business_id: session.businessId, outlet_id: state.wrongScope ? id(99) : session.outletId,
        actor_staff_id: session.actorId, device_id: session.deviceId, business_date: date, watermark: state.mark,
        facts: { product_id: productId, supplier_id: state.supplierId, unit_id: unitId, unit_revision: 1,
          business_date: date, usable: state.usable, policy_version: state.policyVersion,
          policy: { product_id: productId, supplier_id: state.supplierId, enabled: true, lookback_days: 28,
            min_samples_per_weekday: 2, min_positive_days: 1, review_days: 2, safety_stock_micros: '0',
            lead_time_days: 1, pack_micros: state.packMicros, minimum_order_micros: '0' }, inbound: [
            { id: id(9), status: 'partially_received', expected_on: state.due, ordered: '12', received: state.received }
          ] },
        history: Array.from({ length: 28 }, (_, i) => ({ date: addDays(i - 28),
          raw: { status: 'raw-unverified' }, attestation: state.missing ? null : { fixture: true } })) }
    } else if (sql.includes('query_dispatch')) {
      const f = JSON.parse(args[4])
      value = { complete: true, snapshot_watermark: state.mark,
        scope: { business_id: session.businessId, outlet_id: session.outletId, actor_staff_id: session.actorId,
          device_id: session.deviceId }, data: { business_date: f.business_date, calendar_version: 1, scheduled_intervals: [{}] } }
    } else if (sql.includes('stage_stock_forecast_review')) {
      state.stages.push(args); value = id(10)
    } else throw new Error('Unexpected query')
    return { rows: [{ value }] }
  } }
  return { state, deps, tx }
}
const request = { productId, supplierId }

test('exact pack gap and partial receipt preserve recommendation; late inbound is excluded', async () => {
  const { state, deps, tx } = fixture()
  const first = await previewForecast(tx, session, request, deps)
  assert.equal(first.plan.targetMicros, 36000000n)
  assert.equal(first.plan.gapMicros, 16000000n)
  assert.equal(first.plan.orderedMicros, 24000000n)
  assert.equal(first.plan.surplusMicros, 8000000n)
  state.usable = '12'; state.received = '4'; state.mark++
  const partial = await previewForecast(tx, session, request, deps)
  assert.equal(partial.plan.gapMicros, first.plan.gapMicros)
  state.due = '2026-12-26'; state.mark++
  const late = await previewForecast(tx, session, request, deps)
  assert.equal(late.plan.eligibleInboundMicros, 0n)
  assert.equal(late.plan.gapMicros, 24000000n)
})

test('missing proof, missing policy and wrong scope never produce a review', async () => {
  const { state, deps, tx } = fixture()
  state.missing = true
  assert.equal((await previewForecast(tx, session, request, deps)).status, 'insufficient-history')
  assert.equal((await previewForecast(tx, session, request, {})).status, 'unavailable')
  state.wrongScope = true
  await assert.rejects(previewForecast(tx, session, request, deps), /incompatible-evidence/)
})

test('only a recomputed matching preview can stage a draft', async () => {
  const { state, deps, tx } = fixture()
  const preview = await previewForecast(tx, session, request, deps)
  const review = { supplierId, expectedDraftVersion: 0,
    lines: [{ productId, reviewFingerprint: preview.reviewFingerprint, orderedMicros: '999999999' }] }
  assert.equal(await stageReviewedDraft(tx, session, review, deps), id(10))
  const lines = JSON.parse(state.stages[0][10])
  assert.equal(lines[0].ordered_micros, '24000000')
  state.mark++
  await assert.rejects(stageReviewedDraft(tx, session, review, deps), /RECOMMENDATION_STALE/)
  state.mark--; state.policyVersion++; state.packMicros = '10000000'
  await assert.rejects(stageReviewedDraft(tx, session, review, deps), /RECOMMENDATION_STALE/)
  assert.equal(state.stages.length, 1)
})

test('a receipt after review makes the old forecast stale before a draft can be staged', async () => {
  const { state, deps, tx } = fixture()
  const beforeReceipt = await previewForecast(tx, session, request, deps)
  assert.equal(beforeReceipt.status, 'ready')

  state.usable = '12'
  state.received = '4'
  state.mark++
  const oldReview = { supplierId, expectedDraftVersion: 0,
    lines: [{ productId, reviewFingerprint: beforeReceipt.reviewFingerprint, orderedMicros: '24000000' }] }
  await assert.rejects(stageReviewedDraft(tx, session, oldReview, deps), /RECOMMENDATION_STALE/)
  assert.equal(state.stages.length, 0, 'stale reviewed quantities never reach private staging')

  const afterReceipt = await previewForecast(tx, session, request, deps)
  assert.equal(afterReceipt.status, 'ready')
  assert.equal(afterReceipt.plan.gapMicros, beforeReceipt.plan.gapMicros)
  const currentReview = { ...oldReview,
    lines: [{ productId, reviewFingerprint: afterReceipt.reviewFingerprint, orderedMicros: '1' }] }
  assert.equal(await stageReviewedDraft(tx, session, currentReview, deps), id(10))
  const stagedLines = JSON.parse(state.stages[0][10])
  assert.equal(stagedLines[0].ordered_micros, '24000000', 'the service recomputes the current pack quantity')
})

test('changing the selected supplier invalidates the prior product review', async () => {
  const { state, deps, tx } = fixture()
  const preview = await previewForecast(tx, session, request, deps)
  const changedSupplierId = id(11)
  state.supplierId = changedSupplierId
  state.mark++
  const changedRequest = { supplierId: changedSupplierId, expectedDraftVersion: 0,
    lines: [{ productId, reviewFingerprint: preview.reviewFingerprint, orderedMicros: '24000000' }] }
  await assert.rejects(stageReviewedDraft(tx, session, changedRequest, deps), /RECOMMENDATION_STALE/)
  assert.equal(state.stages.length, 0, 'supplier changes require a fresh review')
})
