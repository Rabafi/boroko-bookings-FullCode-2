import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPlanningBalances, recordedDemandEvidence } from '../../src/renderer/src/components/restaurant/stockPlanningReview.js'

test('recorded depletion is visible without claiming a complete demand calendar', () => {
  const window = { windowStart: '2026-11-24', windowEnd: '2026-12-21', businessDate: '2026-12-22', tradingDays: 28 }
  const row = { net_demand_units: '12.345678', positive_demand_days: 4, unit: 'litre' }
  const evidence = recordedDemandEvidence(row, window)
  assert.equal(evidence.netMicros, 12345678n)
  assert.equal(evidence.saleDays, 4)
  assert.equal(evidence.forecastAvailable, false)
  assert.match(evidence.reason, /stockout coverage is unverified/)
  assert.equal(recordedDemandEvidence({ ...row, net_demand_units: '-2' }, window).netMicros, -2000000n)
  for (const invalid of [{ ...row, positive_demand_days: 29 }, { ...row, positive_demand_days: -1 },
    { ...row, net_demand_units: 'unknown' }, { ...row, unit: '' }]) {
    assert.equal(recordedDemandEvidence(invalid, window), null)
  }
  assert.equal(recordedDemandEvidence(row, { ...window, windowEnd: '2026-12-22' }), null)
  assert.equal(recordedDemandEvidence(row, { ...window, windowStart: '2026-11-31' }), null)
})

const fixture = () => ({
  businessDate: '2026-12-22',
  horizonDays: 14,
  inboundState: 'known',
  orderRows: [
    { purchase_order_id: 'a', status: 'ordered', expected_on: '2026-12-24', lines: [
      { purchase_order_line_id: 'a1', product_id: 'p', base_unit: 'litre', quantity_ordered: '2', quantity_received: '0', quantity_remaining: '2' }
    ] },
    { purchase_order_id: 'b', status: 'partially_received', expected_on: '2026-12-25', lines: [
      { purchase_order_line_id: 'b1', product_id: 'p', base_unit: 'litre', quantity_ordered: '3', quantity_received: '2', quantity_remaining: '1' }
    ] },
    { purchase_order_id: 'c', status: 'cancelled', expected_on: '2026-12-24', lines: [] }
  ],
  stockRows: [{ product_id: 'p', active: true, track_stock: true, version: 1, unit: 'litre', quantity: '10' }],
  replenishmentRows: [{ product_id: 'p', unit: 'litre', on_hand: '10', inbound_confirmed_units: '3' }],
  lotRows: [
    { lot_id: 'a', product_id: 'p', remaining_quantity: '5', sale_eligible: true, expires_on: '2026-12-23' },
    { lot_id: 'b', product_id: 'p', remaining_quantity: '2', sale_eligible: false, expires_on: '2026-12-20' },
    { lot_id: 'c', product_id: 'p', remaining_quantity: '3', sale_eligible: true, expires_on: '2026-12-21' }
  ]
})

test('unknown inbound coverage cannot become a definite zero after an empty order read', () => {
  const input = fixture()
  input.orderRows = []
  input.inboundState = 'unknown'
  assert.equal(buildPlanningBalances(input).get('p').inbound, null)
  input.inboundState = undefined
  assert.equal(buildPlanningBalances(input).get('p').inbound, null)
  input.inboundState = 'known'
  assert.equal(buildPlanningBalances(input).get('p').inbound, 0n)
})

test('reconciles base units and excludes expired held lots only once', () => {
  const balance = buildPlanningBalances(fixture()).get('p')
  assert.equal(balance.usable, 5000000n)
  assert.equal(balance.unusable, 5000000n)
  assert.equal(balance.inbound, 3000000n)
  assert.deepEqual(balance.expiring.map(lot => lot.lot_id), ['a'])
})

test('missing opening, conflicting units, incomplete lots and invalid quantities suppress planning', () => {
  for (const change of [
    f => { f.stockRows[0].version = 0 },
    f => { f.stockRows[0].unit = 'bottle' },
    f => { f.lotRows.pop() },
    f => { f.lotRows[0].remaining_quantity = '-1' },
    f => { f.lotRows[0].expires_on = '2026-02-30' },
    f => { f.replenishmentRows[0].on_hand = '11' }
  ]) {
    const input = fixture(); change(input)
    assert.equal(buildPlanningBalances(input).get('p'), null)
  }
  const duplicate = fixture(); duplicate.lotRows.push({ ...duplicate.lotRows[0] })
  assert.throws(() => buildPlanningBalances(duplicate), /Conflicting stock lot/)
})

test('zero verified opening works and unknown inbound remains unknown', () => {
  const input = fixture()
  input.stockRows[0].quantity = '0'; input.replenishmentRows[0].on_hand = '0'
  input.orderRows[0].expected_on = null; input.lotRows = []
  const balance = buildPlanningBalances(input).get('p')
  assert.equal(balance.usable, 0n)
  assert.equal(balance.inbound, null)
})

test('late and unconfirmed orders are excluded and conflicting receipts fail closed', () => {
  const input = fixture()
  input.orderRows[0].expected_on = '2027-01-15'
  assert.equal(buildPlanningBalances(input).get('p').inbound, 1000000n)
  input.orderRows[0].expected_on = '2026-12-21'
  assert.equal(buildPlanningBalances(input).get('p').inbound, null)
  input.orderRows[0].expected_on = '2026-12-24'
  input.orderRows[0].lines[0].base_unit = 'bottle'
  assert.equal(buildPlanningBalances(input).get('p').inbound, null)
  input.orderRows[0].lines[0].base_unit = 'litre'
  input.orderRows[0].lines[0].quantity_remaining = '1'
  assert.throws(() => buildPlanningBalances(input), /Conflicting purchase order quantities/)
})
