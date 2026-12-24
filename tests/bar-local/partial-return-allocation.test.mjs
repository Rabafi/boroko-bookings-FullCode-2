import test from 'node:test'
import assert from 'node:assert/strict'
import { calculatePartialReturnAllocation as calculate } from '../../src/shared/partialReturnAllocation.js'

const unit = 1_000_000
const original = { lineId: 'line-1', quantityMicros: 3 * unit, grossCents: 100, discountCents: 10, taxCents: 7,
  postedCostCents: 100, lots: [{ id: 'lot-a', quantityMicros: unit, costCents: 10 },
    { id: 'lot-b', quantityMicros: 2 * unit, costCents: 90 }] }
const request = (operationId, lot = 'lot-b', quantityMicros = unit) => ({ operationId, quantityMicros, lots: [{ id: lot, quantityMicros }] })
const run = (prior, req, extra = {}) => calculate({ original, prior, request: req, revision: prior.length, expectedRevision: prior.length, ...extra })

test('cumulative rounding lands exactly on the original across differently costed linked lots', () => {
  const prior = []
  for (const req of [request('op-1', 'lot-a'), request('op-2'), request('op-3')]) {
    const result = run(prior, req)
    assert.equal(result.status, 'allocated')
    prior.push(result.allocation)
  }
  assert.deepEqual(prior.map(x => x.grossCents), [33, 34, 33])
  assert.deepEqual(prior.map(x => x.costCents), [10, 45, 45])
  for (const [field, total] of [['grossCents', 100], ['discountCents', 10], ['taxCents', 7], ['netCents', 90], ['costCents', 100]]) {
    assert.equal(prior.reduce((sum, x) => sum + x[field], 0), total)
  }
  assert.throws(() => run(prior, request('op-4')), { code: 'RETURN_EXCEEDS_ORIGINAL' })
})

test('replays keep the original allocation and reject changed payloads or stale revisions', () => {
  const first = run([], request('op-1', 'lot-a')).allocation
  assert.deepEqual(run([first], request('op-1', 'lot-a'), { expectedRevision: 0 }).allocation, first)
  assert.equal(run([first], request('op-1', 'lot-a')).status, 'replay')
  assert.throws(() => run([first], request('op-1', 'lot-b')), { code: 'RETURN_OPERATION_CONFLICT' })
  assert.throws(() => run([first], request('op-2'), { expectedRevision: 0 }), { code: 'RETURN_REVISION_CHANGED' })
  assert.throws(() => run([first], request('op-2', 'lot-a')), { code: 'RETURN_EXCEEDS_ORIGINAL' })
})

test('rounds partial lot costs cumulatively and rejects missing or inconsistent evidence', () => {
  const single = { ...original, lots: [{ id: 'lot-a', quantityMicros: 3 * unit, costCents: 100 }] }
  const prior = []
  for (let i = 1; i <= 3; i++) prior.push(run(prior, request(`op-${i}`, 'lot-a'), { original: single }).allocation)
  assert.deepEqual(prior.map(x => x.costCents), [33, 34, 33])
  assert.throws(() => run([], request('op-1', 'missing')), { code: 'RETURN_LINKAGE_UNSUPPORTED' })
  assert.throws(() => run([], request('op-1'), { original: { ...original, postedCostCents: 99 } }), { code: 'RETURN_LINKAGE_UNSUPPORTED' })
  const broken = { ...prior[0], costCents: 0 }
  assert.throws(() => run([broken], request('op-2', 'lot-a'), { original: single }), { code: 'RETURN_ALLOCATION_INVALID' })
})
