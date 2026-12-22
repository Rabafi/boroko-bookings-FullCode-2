import test from 'node:test'
import assert from 'node:assert/strict'
import { planStock, cycleCountShortlist } from '../../src/renderer/src/components/hospitality-pos/bar-local/stockPlanning.js'

const fixture = () => ({
  needDate: '2026-12-25',
  balance: { verified: true, conversionVerified: true, onHand: 100, unusable: [{ id: 'hold', quantity: 20 }] },
  days: ['2026-12-18', '2026-12-11', '2026-12-04'].map((businessDate) =>
    ({ businessDate, complete: true, open: true, stockout: false, verified: true, depletion: 50 })),
  inbound: [
    { id: 'a', status: 'confirmed', expectedDate: '2026-12-24', remaining: 25, conversionVerified: true },
    { id: 'b', status: 'confirmed', expectedDate: '2026-12-26', remaining: 100, conversionVerified: true },
    { id: 'c', status: 'draft', expectedDate: '2026-12-24', remaining: 100, conversionVerified: true }
  ], pack: 12, safety: 10, leadDays: 3
})

test('plans from comparable complete business days and confirmed remaining inbound', () => {
  const result = planStock(fixture())
  assert.equal(result.available, true)
  assert.equal(result.usable, 80)
  assert.equal(result.eligibleInbound, 25)
  assert.equal(result.target, 160)
  assert.equal(result.gap, 55)
  assert.equal(result.orderQuantity, 60)
  assert.equal(result.daysOfCover, 1.6)
})

test('unknowns, duplicate holds, censored days and zero demand never produce a definite order', () => {
  const unverified = fixture(); unverified.balance.conversionVerified = false
  assert.equal(planStock(unverified).available, false)
  const duplicated = fixture(); duplicated.balance.unusable.push({ id: 'hold', quantity: 20 })
  assert.equal(planStock(duplicated).available, false)
  const stockout = fixture(); stockout.days[0].stockout = true
  assert.equal(planStock(stockout).reason, 'Insufficient history')
  const zero = fixture(); zero.days.forEach((day) => { day.depletion = 0 })
  assert.equal(planStock(zero).reason, 'No recent sales')
  const partial = fixture(); partial.inbound[0].remaining = 5
  assert.equal(planStock(partial).eligibleInbound, 5)
})

test('count rotation is stable, bounded and excludes open jobs and unverified items', () => {
  const items = Array.from({ length: 25 }, (_, i) => ({
    id: String(i), verified: true, currentValue: 100 - i, varianceCount: i % 4, usageCount: i
  }))
  items.push({ id: 'open', verified: true, openJob: true, currentValue: 10000 }, { id: 'unknown', verified: false })
  const input = { items, businessDate: '2026-12-25', scope: 'business/outlet' }
  const first = cycleCountShortlist(input)
  assert.deepEqual(first, cycleCountShortlist({ ...input, items: [...items].reverse() }))
  assert.equal(first.length, 10)
  assert.equal(new Set(first.map((row) => row.id)).size, 10)
  assert.ok(first.every((row) => !['open', 'unknown'].includes(row.id)))
})
