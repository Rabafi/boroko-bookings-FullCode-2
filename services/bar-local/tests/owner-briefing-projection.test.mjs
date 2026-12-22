import test from 'node:test'
import assert from 'node:assert/strict'
import { projectPublishedBriefing } from '../dist/ownerBriefingProjection.js'
import { parsePublishedBriefing, formatBriefingCents } from '../../../manager-pwa/src/lib/publishedBriefing.js'
import { createProjectionMemory } from '../../../manager-pwa/src/lib/barOwnerVault.js'
import { saveBarOwnerProjection, loadBarOwnerProjection } from '../../../manager-pwa/src/lib/barOwner.js'

const ids = ['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333']
const scope = { authorityId: ids[0], businessId: ids[1], outletId: ids[2], epoch: 1, date: '2026-12-21' }
const snapshot = () => ({ version: 1, calculation_version: 1, revision: 2, business_date: scope.date,
  authority_id: ids[0], authority_epoch: 1, business_id: ids[1], outlet_id: ids[2], source_watermark: 42,
  currency: 'BWP', timezone: 'Africa/Gaborone', published_at: '2026-12-22T08:00:00.000Z', count: 2, average_cents: 1000,
  amounts: { gross_sales: 2000, returns: 100, net_recorded_sales: 1900, tax: 100, tips: 0 },
  coverage: { closed_shift_windows: true, comparable_weekdays: 4, expense: false, profit: false },
  comparison: { days: ['2026-12-14','2026-12-07','2026-11-30','2026-11-23'].map((date, i) => ({ date, netCents: [1000,1200,1400,1600][i] })),
    medianCents: 1300, deltaCents: 600, percentBps: 4615 }, private_field: 'must not leave' })

test('owner briefing is scoped, redacted and accepted by the phone without recalculation drift', () => {
  const projected = projectPublishedBriefing(snapshot(), scope)
  assert.ok(projected)
  assert.equal('private_field' in projected, false)
  const response = { ok: true, bar: { key_id: 'bar-1', business_id: ids[1], outlet_id: ids[2] },
    period: { from: scope.date, to: scope.date }, snapshot: projected, received_at: '2026-12-22T08:01:00.000Z' }
  assert.deepEqual(parsePublishedBriefing(response).snapshot, projected)
  assert.equal(formatBriefingCents(-101), '-1.01')
  assert.equal(projectPublishedBriefing(snapshot(), { ...scope, epoch: 2 }), null)
  assert.equal(projectPublishedBriefing(snapshot(), { ...scope, outletId: ids[1] }), null)
  const invalid = snapshot(); invalid.amounts.net_recorded_sales++
  assert.equal(projectPublishedBriefing(invalid, scope), null)
  assert.equal(parsePublishedBriefing({ ...response, snapshot: invalid }), null)
  const storage = createProjectionMemory()
  const selected = { key_id: 'bar-1', authority_id: ids[0], business_id: ids[1], outlet_id: ids[2],
    business_name: 'Synthetic Bar', from: scope.date, to: scope.date }
  const input = { accountEmail: 'owner@example.test', purpose: 'briefing', scope: selected }
  assert.ok(saveBarOwnerProjection(storage, { ...input, projection: response }))
  assert.deepEqual(loadBarOwnerProjection(storage, input).projection.snapshot, projected)
  assert.equal(loadBarOwnerProjection(storage, { ...input, scope: { ...selected, authority_id: ids[1] } }), null)
  assert.equal(loadBarOwnerProjection(storage, input), null)
  assert.equal(saveBarOwnerProjection(storage, { ...input, scope: { ...selected, authority_id: ids[1] }, projection: response }), null)
})

test('receiver and phone agree with PostgreSQL numeric rounding at safe integer limits', () => {
  const s = snapshot(), max = Number.MAX_SAFE_INTEGER
  s.count = 3
  s.average_cents = 3002399751580330
  s.amounts = { gross_sales: max, returns: 0, net_recorded_sales: max, tax: 0, tips: 0 }
  s.comparison = { days: s.comparison.days.map((d, i) => ({ ...d, netCents: max - 3 + i })),
    medianCents: max - 1, deltaCents: 1, percentBps: 0 }
  const projected = projectPublishedBriefing(s, scope)
  assert.ok(projected)
  const response = { ok: true, bar: { key_id: 'bar-1', business_id: ids[1], outlet_id: ids[2] },
    period: { from: scope.date, to: scope.date }, snapshot: projected, received_at: '2026-12-22T08:01:00.000Z' }
  assert.deepEqual(parsePublishedBriefing(response).snapshot, projected)
  assert.equal(projectPublishedBriefing({ ...s, average_cents: s.average_cents + 1 }, scope), null)
  assert.equal(parsePublishedBriefing({ ...response, snapshot: { ...s, comparison: { ...s.comparison, deltaCents: 2 } } }), null)
})
