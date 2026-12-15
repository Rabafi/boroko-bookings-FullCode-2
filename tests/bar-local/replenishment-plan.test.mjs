import test from 'node:test'
import assert from 'node:assert/strict'
import { stockMicros, stockQuantityFromMicros } from '../../src/renderer/src/components/restaurant/purchaseSuggestionClassifier.js'
import { computeReplenishmentPlan } from '../../src/renderer/src/components/restaurant/replenishmentPlan.js'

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
