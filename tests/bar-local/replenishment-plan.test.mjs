import test from 'node:test'
import assert from 'node:assert/strict'
import { stockMicros, stockQuantityFromMicros } from '../../src/renderer/src/components/restaurant/purchaseSuggestionClassifier.js'
import { computeReplenishmentPlan, computeCertifiedReplenishmentForecast } from '../../src/renderer/src/components/restaurant/replenishmentPlan.js'

test('acceptance fixture: target 36, usable 8, inbound 12, pack 12 -> need 16, 2 packs / 24, surplus 8 (W11)', () => {
  const plan = computeReplenishmentPlan({
    onHandMicros: stockMicros('8'), targetMicros: stockMicros('36'), inboundConfirmedMicros: stockMicros('12'),
    netDemandMicros: stockMicros('0'), tradingDays: 0, positiveDemandDays: 0, packMicros: stockMicros('12')
  })
  assert.equal(stockQuantityFromMicros(plan.gapMicros), '16')
  assert.equal(plan.packs, 2n)
  assert.equal(stockQuantityFromMicros(plan.orderedMicros), '24')
  assert.equal(stockQuantityFromMicros(plan.surplusMicros), '8')
})

test('days of cover from sufficient history', () => {
  const plan = computeReplenishmentPlan({
    onHandMicros: stockMicros('36'), targetMicros: stockMicros('40'), inboundConfirmedMicros: stockMicros('0'),
    netDemandMicros: stockMicros('168'), tradingDays: 28, positiveDemandDays: 20, packMicros: null
  })
  assert.equal(plan.reliable, true)
  assert.equal(plan.meanDailyText, '6.00')
  assert.equal(plan.daysCoverTenths, 60)
})

test('insufficient history suppresses forecast but keeps arithmetic gap', () => {
  const plan = computeReplenishmentPlan({
    onHandMicros: stockMicros('2'), targetMicros: stockMicros('10'), inboundConfirmedMicros: stockMicros('0'),
    netDemandMicros: stockMicros('30'), tradingDays: 5, positiveDemandDays: 4, packMicros: null
  })
  assert.equal(plan.reliable, false)
  assert.equal(plan.insufficientHistory, true)
  assert.equal(plan.daysCoverTenths, null)
  assert.equal(stockQuantityFromMicros(plan.gapMicros), '8')
})

test('verified zero demand is an explicit no-sales label, not a division', () => {
  const plan = computeReplenishmentPlan({
    onHandMicros: stockMicros('9'), targetMicros: stockMicros('10'), inboundConfirmedMicros: stockMicros('0'),
    netDemandMicros: 0n, tradingDays: 20, positiveDemandDays: 0, packMicros: null
  })
  assert.equal(plan.noRecordedSales, true)
  assert.equal(plan.daysCoverTenths, null)
})

test('unknown inbound suppresses the numeric recommendation', () => {
  const plan = computeReplenishmentPlan({
    onHandMicros: stockMicros('2'), targetMicros: stockMicros('10'), inboundConfirmedMicros: null,
    netDemandMicros: stockMicros('56'), tradingDays: 14, positiveDemandDays: 10, packMicros: stockMicros('6')
  })
  assert.equal(plan.gapMicros, null)
  assert.equal(plan.orderedMicros, null)
})

test('exact ceiling pack division with fractional quantities', () => {
  const plan = computeReplenishmentPlan({
    onHandMicros: stockMicros('1.5'), targetMicros: stockMicros('10'), inboundConfirmedMicros: stockMicros('0'),
    netDemandMicros: stockMicros('0'), tradingDays: 0, positiveDemandDays: 0, packMicros: stockMicros('4')
  })
  assert.equal(stockQuantityFromMicros(plan.gapMicros), '8.5')
  assert.equal(plan.packs, 3n)
  assert.equal(stockQuantityFromMicros(plan.orderedMicros), '12')
  assert.equal(stockQuantityFromMicros(plan.surplusMicros), '3.5')
})

function certifiedFixture() {
  const scope = { authorityId: 'authority-1', authorityEpoch: 1, businessId: 'business-1', outletId: 'outlet-1',
    productId: 'product-1', unitId: 'unit-1', unitRevision: 1 }
  const watermark = 42
  const dayScope = date => ({ ...scope, businessDate: date, calendarRevision: 1 })
  const observation = (date, status, quantity) => ({
    date, result: { status, scope: dayScope(date), watermark, depletionMicros: stockMicros(quantity),
      openMilliseconds: 3600000, stockoutIntervals: status === 'stockout' ? [{ start: 1, end: 2 }] : [] }
  })
  return {
    scope, watermark, windowStart: '2026-02-02',
    policy: { lookbackDays: 28, minSamplesPerWeekday: 2, minPositiveDays: 2, reviewDays: 1, safetyStockMicros: stockMicros('24') },
    supplier: { id: 'supplier-1', verified: true, leadTimeDays: 0, packMicros: stockMicros('12'), minimumOrderMicros: 0n },
    observations: [
      observation('2026-01-26', 'stocked', '12'), observation('2026-01-19', 'stocked', '24'),
      observation('2026-01-12', 'stocked-zero', '0'), observation('2026-01-05', 'stockout', '3')
    ],
    calendar: [{ scope: dayScope('2026-02-02'), watermark, verified: true, isOpen: true }],
    stock: { scope, watermark, verified: true, usableMicros: stockMicros('8') },
    inbound: { scope, watermark, verified: true, lines: [
      { id: 'line-1', status: 'ordered', confirmed: true, expectedDate: '2026-02-02',
        orderedMicros: stockMicros('12'), receivedMicros: 0n }
    ] }
  }
}

test('certified matching weekdays include true zero and exclude stockouts, then calculate exact packs', () => {
  const input = certifiedFixture()
  const result = computeCertifiedReplenishmentForecast(input)
  assert.equal(result.status, 'ready')
  assert.equal(result.samples.length, 3)
  assert.deepEqual(result.excluded, [{ date: '2026-01-05', reason: 'stockout' }])
  assert.equal(result.projectedDemandMicros, stockMicros('12'))
  assert.equal(result.targetMicros, stockMicros('36'))
  assert.equal(result.gapMicros, stockMicros('16'))
  assert.equal(result.packs, 2n)
  assert.equal(result.orderedMicros, stockMicros('24'))
  assert.equal(result.surplusMicros, stockMicros('8'))
  assert.equal(result.daysCoverTenths, 7)
  input.stock.usableMicros = stockMicros('12')
  input.inbound.lines[0].status = 'partially_received'
  input.inbound.lines[0].receivedMicros = stockMicros('4')
  assert.equal(computeCertifiedReplenishmentForecast(input).gapMicros, stockMicros('16'))
  input.inbound.lines[0].expectedDate = '2026-02-03'
  assert.equal(computeCertifiedReplenishmentForecast(input).gapMicros, stockMicros('24'))
})

test('certified cover uses actual open dates and each weekday rate over lead and review', () => {
  const input = certifiedFixture()
  input.supplier.leadTimeDays = 1
  input.policy.reviewDays = 2
  input.policy.minSamplesPerWeekday = 1
  input.policy.minPositiveDays = 1
  const scopeFor = date => ({ ...input.scope, businessDate: date, calendarRevision: 2 })
  input.calendar.push(...['2026-02-03', '2026-02-04'].map(date => ({
    scope: scopeFor(date), watermark: input.watermark, verified: true, isOpen: date !== '2026-02-04'
  })))
  input.observations.push({ date: '2026-01-27', result: {
    status: 'stocked', scope: scopeFor('2026-01-27'), watermark: input.watermark,
    depletionMicros: stockMicros('5'), openMilliseconds: 3600000, stockoutIntervals: []
  } })
  const result = computeCertifiedReplenishmentForecast(input)
  assert.equal(result.status, 'ready')
  assert.equal(result.openDays, 2)
  assert.equal(result.deliveryDate, '2026-02-03')
  assert.equal(result.windowEndExclusive, '2026-02-05')
  assert.equal(result.projectedDemandMicros, stockMicros('17'))
})

test('missing, incompatible and duplicated evidence fails closed', () => {
  const input = certifiedFixture()
  input.observations = input.observations.slice(0, 1)
  assert.equal(computeCertifiedReplenishmentForecast(input).status, 'insufficient-history')
  const mismatch = certifiedFixture()
  mismatch.observations[0].result.scope.unitRevision = 2
  assert.equal(computeCertifiedReplenishmentForecast(mismatch).reason, 'observation-incompatible')
  const stale = certifiedFixture()
  stale.stock.watermark++
  assert.equal(computeCertifiedReplenishmentForecast(stale).reason, 'stock-unverified')
  const duplicate = certifiedFixture()
  duplicate.inbound.lines.push({ ...duplicate.inbound.lines[0] })
  assert.equal(computeCertifiedReplenishmentForecast(duplicate).reason, 'inbound-incompatible')
  const undated = certifiedFixture()
  undated.inbound.lines[0].expectedDate = null
  assert.equal(computeCertifiedReplenishmentForecast(undated).reason, 'inbound-date-unknown')
})

test('minimum order applies only to positive gaps, with exact fractional ceiling', () => {
  const input = certifiedFixture()
  input.supplier.minimumOrderMicros = stockMicros('25')
  const result = computeCertifiedReplenishmentForecast(input)
  assert.equal(result.packs, 3n)
  assert.equal(result.orderedMicros, stockMicros('36'))
  input.stock.usableMicros = stockMicros('50')
  assert.equal(computeCertifiedReplenishmentForecast(input).orderedMicros, 0n)
  input.stock.usableMicros = stockMicros('19.999999')
  input.supplier.minimumOrderMicros = 0n
  input.supplier.packMicros = stockMicros('0.000002')
  const fractional = computeCertifiedReplenishmentForecast(input)
  assert.equal(fractional.gapMicros, stockMicros('4.000001'))
  assert.equal(fractional.orderedMicros, stockMicros('4.000002'))
})

test('verified zero demand has no numeric cover; unknown days cannot become zero', () => {
  const input = certifiedFixture()
  input.policy.minPositiveDays = 2
  for (const item of input.observations.slice(0, 3)) {
    item.result.status = 'stocked-zero'
    item.result.depletionMicros = 0n
  }
  const result = computeCertifiedReplenishmentForecast(input)
  assert.equal(result.status, 'ready')
  assert.equal(result.projectedDemandMicros, 0n)
  assert.equal(result.daysCoverTenths, null)
  input.observations[0].result = { status: 'unknown', reason: 'missing-till' }
  input.observations[1].result = { status: 'unknown', reason: 'missing-till' }
  assert.equal(computeCertifiedReplenishmentForecast(input).status, 'insufficient-history')
})
