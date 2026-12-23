import test from 'node:test'
import assert from 'node:assert/strict'
import { planStock, cycleCountShortlist } from '../../src/renderer/src/components/hospitality-pos/bar-local/stockPlanning.js'

const dateOffset = (date, offset) => new Date(Date.parse(date + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10)
const fixture = () => ({
  needDate: '2026-12-25',
  balance: { verified: true, conversionVerified: true, onHand: 100, unusable: [{ id: 'hold', quantity: 20 }] },
  days: Array.from({ length: 21 }, (_, i) => ({ businessDate: dateOffset('2026-12-25', -i - 1),
    complete: true, open: true, stockout: false, verified: true, comparisonKey: 'normal', depletion: 50 })),
  futureDays: Array.from({ length: 3 }, (_, i) => ({ businessDate: dateOffset('2026-12-25', i),
    verified: true, open: true, comparisonKey: 'normal' })),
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
  const stockout = fixture(); stockout.days.filter(day => new Date(day.businessDate + 'T00:00:00Z').getUTCDay() === 5).forEach(day => { day.stockout = true })
  assert.equal(planStock(stockout).reason, 'Insufficient history')
  const zero = fixture(); zero.days.forEach((day) => { day.depletion = 0 })
  assert.equal(planStock(zero).reason, 'No recent sales')
  const partial = fixture(); partial.inbound[0].remaining = 5
  assert.equal(planStock(partial).eligibleInbound, 5)
})

test('sums matching weekdays across the verified schedule and rounds once before pack sizing', () => {
  const f = fixture()
  f.leadDays = 5
  f.futureDays = Array.from({ length: 5 }, (_, i) => ({ businessDate: dateOffset(f.needDate, i),
    verified: true, open: i !== 1 && i !== 4, comparisonKey: 'normal' }))
  const values = { 5: [10, 20, 30], 0: [4, 5, 6], 1: [6, 9, 10] }
  const index = {}
  for (const day of f.days) {
    const weekday = new Date(day.businessDate + 'T00:00:00Z').getUTCDay()
    if (values[weekday]) { day.depletion = values[weekday][index[weekday] ?? 0]; index[weekday] = (index[weekday] ?? 0) + 1 }
  }
  f.balance = { verified: true, conversionVerified: true, onHand: 10, unusable: [] }
  f.inbound = [{ id: 'partial', status: 'confirmed', expectedDate: f.needDate, remaining: 5, conversionVerified: true }]
  const result = planStock(f)
  // Friday 20 + Sunday 5 + Monday 25/3 = 33 1/3, rounded to 34.
  assert.equal(result.target, 44)
  assert.equal(result.gap, 29)
  assert.equal(result.orderQuantity, 36)
  assert.equal(result.forecasts.length, 3)
  assert.equal(result.forecasts[2].demandNumerator, '25')
  assert.equal(result.forecasts[2].demandDenominator, 3)
  assert.equal(result.dailyRate, (20 + 5 + 25 / 3) / 3)
})

test('missing dates, unverified schedules and incomparable histories cannot produce orders', () => {
  const missing = fixture(); missing.futureDays.pop()
  assert.equal(planStock(missing).reason, 'Unverified future trading schedule')
  const unverified = fixture(); unverified.futureDays[1].verified = false
  assert.equal(planStock(unverified).available, false)
  const duplicate = fixture(); duplicate.futureDays[1].businessDate = duplicate.futureDays[0].businessDate
  assert.equal(planStock(duplicate).available, false)
  const holiday = fixture(); holiday.futureDays[0].comparisonKey = 'holiday'
  assert.equal(planStock(holiday).reason, 'Insufficient history')
  const unknown = fixture(); unknown.days[0].comparisonKey = ''
  assert.equal(planStock(unknown).reason, 'Unverified usage')
  const closed = fixture(); closed.futureDays.forEach(day => { day.open = false })
  assert.equal(planStock(closed).reason, 'No scheduled open trading days')
})

test('oversized results are rejected before conversion to a number', () => {
  const f = fixture(); f.days.forEach(day => { day.depletion = Number.MAX_SAFE_INTEGER })
  assert.equal(planStock(f).reason, 'Recommendation exceeds supported range')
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
