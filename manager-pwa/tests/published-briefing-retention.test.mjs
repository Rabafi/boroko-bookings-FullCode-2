import test from 'node:test'
import assert from 'node:assert/strict'
import { parsePublishedBriefing, selectPublishedBriefing } from '../src/lib/publishedBriefing.js'
import { loadBarOwnerProjection, saveBarOwnerProjection } from '../src/lib/barOwner.js'

const authority = '22222222-2222-4222-8222-222222222222'
const business = '11111111-1111-4111-8111-111111111111'
const outlet = '33333333-3333-4333-8333-333333333333'
const day = '2026-12-21'
const scope = { key_id: 'bar-1', authority_id: authority, business_id: business, outlet_id: outlet, from: day, to: day }
const input = { accountEmail: 'owner@example.test', purpose: 'briefing', scope }

function publication(changes = {}) {
  return parsePublishedBriefing({ ok: true, bar: { key_id: scope.key_id, business_id: business, outlet_id: outlet },
    period: { from: day, to: day }, received_at: '2026-12-22T08:01:00Z',
    snapshot: { version: 1, calculation_version: 1, revision: 2, authority_id: authority, authority_epoch: 1,
      business_id: business, outlet_id: outlet, business_date: day, source_watermark: 42, currency: 'BWP',
      timezone: 'Africa/Gaborone', published_at: '2026-12-22T08:00:00Z', count: 2, average_cents: 7500,
      amounts: { gross_sales: 15000, returns: 2000, net_recorded_sales: 13000, tax: 0, tips: 0 },
      coverage: { closed_shift_windows: true, comparable_weekdays: 0, expense: false, profit: false }, comparison: null,
      ...changes } })
}

function storage() {
  const data = new Map()
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) }
}

test('late, conflicting and regressed publications cannot replace the verified copy', () => {
  const current = publication()
  assert.ok(current)
  for (const changes of [{ revision: 1 }, { revision: 3, source_watermark: 41 },
    { revision: 2, count: 3, average_cents: 5000 }, { authority_epoch: 0 }]) {
    const incoming = publication(changes)
    if (incoming) assert.equal(selectPublishedBriefing(current, incoming), current)
  }
  const newer = publication({ revision: 3, source_watermark: 43 })
  assert.equal(selectPublishedBriefing(current, newer), newer)
  const nextEpoch = publication({ authority_epoch: 2, revision: 1, source_watermark: 0 })
  assert.equal(selectPublishedBriefing(current, nextEpoch), nextEpoch)
  assert.equal(selectPublishedBriefing(nextEpoch, current), nextEpoch)
})

test('cache preserves the newest accepted snapshot across repeat reads and writes', () => {
  const store = storage()
  const current = publication()
  saveBarOwnerProjection(store, { ...input, projection: current })
  saveBarOwnerProjection(store, { ...input, projection: publication({ revision: 1 }) })
  saveBarOwnerProjection(store, { ...input, projection: publication({ revision: 2, count: 3, average_cents: 5000 }) })
  assert.deepEqual(loadBarOwnerProjection(store, input).projection, current)
  assert.equal(loadBarOwnerProjection(store, { ...input, accountEmail: 'other@example.test' }), null)
  const next = publication({ revision: 3, source_watermark: 43 })
  saveBarOwnerProjection(store, { ...input, projection: next })
  assert.deepEqual(loadBarOwnerProjection(store, input).projection, next)
})
