import test from 'node:test'
import assert from 'node:assert/strict'
import { productMarginPreview } from '../../src/renderer/src/components/hospitality-pos/bar-local/productMargin.js'

const input = { landedCost: '240', saleableUnits: '24', price: '18', targetPercent: '40', taxBasis: 'exclusive' }

test('margin uses comparable unit cost and exact ratios', () => {
  assert.deepEqual(productMarginPreview(input), {
    unitCost: '10.00', grossProfit: '8.00', marginPercent: '44.44', suggestedNet: '16.67', suggestedPrice: '16.67', effectiveMargin: '40.01'
  })
  const third = productMarginPreview({ ...input, landedCost: '1', saleableUnits: '3', price: '1', targetPercent: '50' })
  assert.equal(third.unitCost, '0.33')
  assert.equal(third.marginPercent, '66.67')
  assert.equal(third.suggestedPrice, '0.67')
})

test('inclusive tax is removed for margin and applied to suggested price', () => {
  const result = productMarginPreview({ ...input, price: '19.80', taxBasis: 'inclusive', taxPercent: '10' })
  assert.equal(result.marginPercent, '44.44')
  assert.equal(result.suggestedPrice, '18.34')
})

test('missing, invalid and unsupported values never create a suggestion', () => {
  for (const change of [
    { landedCost: '' }, { saleableUnits: '0' }, { saleableUnits: '1e3' }, { price: '0' },
    { targetPercent: '100' }, { taxBasis: '' }, { taxBasis: 'inclusive', taxPercent: '' }
  ]) assert.equal(productMarginPreview({ ...input, ...change }), null)
  assert.equal(productMarginPreview({ ...input, landedCost: '0' }).unitCost, '0.00')
})
