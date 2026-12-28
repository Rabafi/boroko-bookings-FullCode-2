import test from 'node:test'
import assert from 'node:assert/strict'
import { buildReviewedReplenishmentDraft } from '../../src/renderer/src/components/restaurant/reviewedReplenishmentDraft.js'

const micros = n => BigInt(n) * 1000000n
function fixture() {
  return {
    scopeKey: 'business:outlet:actor',
    authorityId: '11111111-1111-4111-8111-111111111111', authorityEpoch: 1,
    snapshot: { snapshot_watermark: 42, businessDate: '2026-12-26', horizonDays: 14 },
    suggestionWatermark: 42,
    supplier: { id: 'supplier-1', name: 'Supplier', is_active: true, version: 2 },
    entries: [{
      planRow: { product_id: 'product-1', name: 'Drink', unit: 'bottle' },
      suggestionRow: { inventory_item_id: 'product-1', unit: 'bottle', kind: 'orderable', problems: [],
        supplier_id: 'supplier-1', supplier_active: true, supplier_version: 2,
        product_version: 3, supplier_item_version: 4, last_unit_cost: '2.5000' },
      balance: { usable: micros(8), inbound: micros(12), expiring: [
        { lot_id: 'lot-1', expires_on: '2026-12-30', amount: micros(2) }
      ] },
      targetText: '36', packText: '12', selectedQuantity: '24'
    }]
  }
}

test('review shows exact gap, whole packs, surplus and expiry without changing inputs', () => {
  const input = fixture()
  const review = buildReviewedReplenishmentDraft(input)
  assert.equal(review.needDate, '2027-01-09')
  assert.deepEqual([review.lines[0].gap, review.lines[0].packs, review.lines[0].quantity, review.lines[0].surplus],
    ['16', '2', '24', '8'])
  assert.equal(review.lines[0].expiry[0].lotId, 'lot-1')
  assert.equal(input.entries[0].balance.usable, micros(8))
  input.entries[0].balance.usable = micros(12)
  input.entries[0].balance.inbound = micros(8)
  assert.equal(buildReviewedReplenishmentDraft(input).lines[0].gap, '16')
  input.entries[0].balance.inbound = 0n
  input.entries[0].selectedQuantity = '24'
  assert.equal(buildReviewedReplenishmentDraft(input).lines[0].gap, '24')
})

test('review rejects stale, unknown, duplicate and mismatched supplier evidence', () => {
  for (const change of [
    x => { x.suggestionWatermark++ },
    x => { x.authorityEpoch = 0 },
    x => { x.entries[0].balance.inbound = null },
    x => { x.entries[0].suggestionRow.supplier_version++ },
    x => { x.entries[0].suggestionRow.supplier_id = 'other' },
    x => { x.entries[0].suggestionRow.problems = ['version-conflict'] },
    x => { x.entries[0].selectedQuantity = '12' },
    x => { x.entries.push(x.entries[0]) },
    x => { x.entries[0].planRow.unit = 'case' }
  ]) {
    const input = fixture()
    change(input)
    assert.throws(() => buildReviewedReplenishmentDraft(input))
  }
})
