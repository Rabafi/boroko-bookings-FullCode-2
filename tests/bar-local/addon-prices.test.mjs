import test from 'node:test'
import assert from 'node:assert/strict'
import { BAR_POS_ADDON_CATALOG, getBarAddonDisplayPrice } from '../../src/shared/commercialEntitlements.js'

test('bundled Bar add-on prices carry complete versioned provenance (F40)', () => {
  const byKey = Object.fromEntries(BAR_POS_ADDON_CATALOG.map((addon) => [addon.addonKey, getBarAddonDisplayPrice(addon)]))
  assert.deepEqual(byKey.bar_stock_purchasing_pro, { amount: 2500, currency: 'BWP', catalogVersion: '2026-07-commercial-1', effectiveFrom: '2026-10-21' })
  assert.deepEqual(byKey.bar_accounting_workforce, { amount: 3500, currency: 'BWP', catalogVersion: '2026-07-commercial-1', effectiveFrom: '2026-10-21' })
  assert.deepEqual(byKey.bar_growth_multi_outlet, { amount: 2000, currency: 'BWP', catalogVersion: '2026-07-commercial-1', effectiveFrom: '2026-10-21' })
})

test('pinned older and newer catalogues price independently', () => {
  const legacy = { annualPriceBwp: 3000, priceCatalogVersion: '2025-01-01', priceCurrency: 'BWP', priceEffectiveFrom: '2025-01-01' }
  const current = { annualPriceBwp: 2500, priceCatalogVersion: '2026-10-21', priceCurrency: 'BWP', priceEffectiveFrom: '2026-10-21' }
  assert.equal(getBarAddonDisplayPrice(legacy).amount, 3000)
  assert.equal(getBarAddonDisplayPrice(current).amount, 2500)
  assert.notEqual(getBarAddonDisplayPrice(legacy).catalogVersion, getBarAddonDisplayPrice(current).catalogVersion)
})

test('missing or malformed provenance yields no displayable price', () => {
  assert.equal(getBarAddonDisplayPrice({ annualPriceBwp: 2500 }), null)
  assert.equal(getBarAddonDisplayPrice({ annualPriceBwp: 2500, priceCatalogVersion: '2026-10-21' }), null)
  assert.equal(getBarAddonDisplayPrice({ annualPriceBwp: 2500, priceCatalogVersion: '2026-10-21', priceCurrency: 'BWP' }), null)
  assert.equal(getBarAddonDisplayPrice({ annualPriceBwp: -1, priceCatalogVersion: 'v1', priceCurrency: 'BWP', priceEffectiveFrom: '2026-10-21' }), null)
  assert.equal(getBarAddonDisplayPrice({ annualPriceBwp: '2500', priceCatalogVersion: 'v1', priceCurrency: 'BWP', priceEffectiveFrom: '2026-10-21' }), null)
  assert.equal(getBarAddonDisplayPrice({ annualPriceBwp: 2500, priceCatalogVersion: 'v1', priceCurrency: 'BWP', priceEffectiveFrom: 'not-a-date' }), null)
  assert.equal(getBarAddonDisplayPrice({ annualPriceBwp: 2500, priceCatalogVersion: 'v1', priceCurrency: 'BWP', priceEffectiveFrom: '2026-02-31' }), null)
  assert.equal(getBarAddonDisplayPrice({ annualPriceBwp: 2500, priceCatalogVersion: 'v1', priceCurrency: 'BWP', priceEffectiveFrom: '2026-10-21', billingBasis: 'one_time_addon' }), null)
  assert.equal(getBarAddonDisplayPrice(null), null)
  assert.equal(getBarAddonDisplayPrice(undefined), null)
})
