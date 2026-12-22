// Local CPU projections only. This does not measure the Electron UI, hardware,
// database, bridge, installed application or a cold application launch.
import { performance } from 'node:perf_hooks'
import os from 'node:os'
import assert from 'node:assert/strict'
import { buildProductSearchIndex, filterIndexedProducts, lookupBarcode } from '../src/renderer/src/components/hospitality-pos/bar-local/productSearchIndex.js'
import { parseQuickQuantity, createBasketInverse, applyBasketInverse } from '../src/renderer/src/components/hospitality-pos/bar-local/basketEdits.js'
import { evaluateTenders, validateTabSettlementQuote } from '../src/renderer/src/components/hospitality-pos/bar-local/tenderMath.js'
import { deriveWorkAction } from '../src/renderer/src/components/hospitality-pos/bar-local/workAction.js'
import { deriveDrawerCloseBlockers } from '../src/renderer/src/components/hospitality-pos/bar-local/drawerCloseBlockers.js'

const samples = 30
const percentile = (sorted, p) => sorted[Math.ceil(sorted.length * p) - 1]
function measure(name, operation) {
  const run = () => { const start = performance.now(); operation(); return performance.now() - start }
  const firstMs = run()
  for (let i = 0; i < 5; i++) operation()
  const warm = Array.from({ length: samples }, run).sort((a, b) => a - b)
  return { name, firstMs, warmSamples: samples, p50Ms: percentile(warm, 0.5), p95Ms: percentile(warm, 0.95) }
}

const results = []
for (const size of [100, 1000, 5000]) {
  const products = Array.from({ length: size }, (_, i) => ({ id: `p${i}`, name: `Product ${i} ${i % 3 ? 'Drink' : 'Food'}`,
    barcode: String(i).padStart(8, '0'), category: i % 3 ? 'Drinks' : 'Food' }))
  const index = buildProductSearchIndex(products)
  const search = () => filterIndexedProducts(index, { query: 'drink', category: 'All', favouriteIdSet: new Set(),
    favouritesCategory: 'Favourites', topSellersCategory: 'Top Sellers', topSellerPopularity: 10 })
  assert.equal(lookupBarcode(index, '00000000')[0].id, 'p0')
  assert.equal(search().length, products.filter((p) => p.name.includes('Drink')).length)
  const lines = [{ id: 'line', menu_item_id: 'p0', quantity: 2 }]
  const inverse = createBasketInverse([{ ...lines[0], quantity: 1 }], lines, 'Change quantity')
  assert.equal(applyBasketInverse(lines, inverse)[0].quantity, 1)
  const tenders = { totalCents: 2500, rows: [{ method: 'cash', amount: '10.00', tendered: '20.00' },
    { method: 'card', amount: '15.00', reference: 'fixture', provider_status: 'locally_asserted' }] }
  assert.equal(evaluateTenders(tenders).changeCents, 1000)
  const quote = { tab_id: 'tab', tab_version: 1, tax_mode: 'exclusive', quote_hash: 'a'.repeat(64),
    subtotal_cents: 1000, tax_cents: 0, tip_cents: 0, total_cents: 1000, gross_subtotal_cents: 1000,
    gross_discount_cents: 0, discount_cents: 0,
    lines: [{ tab_line_id: 'line', tax_included: false, gross_subtotal: '10.00', line_subtotal: '10.00', line_tax: '0.00' }] }
  const expected = { tabId: 'tab', expectedVersion: 1, tipCents: 0, tabLineIds: ['line'] }
  assert.equal(validateTabSettlementQuote(quote, expected).ok, true)
  const work = { authorityReachable: true, sessionVerified: true, canTrade: true, cashModel: 'personal_bank',
    attendanceState: 'verified-none', shiftState: 'verified-open', drawerState: 'verified-none' }
  const close = { openTabState: 'verified', openTabCount: 2, openShiftState: 'verified', openShiftCount: 1 }
  assert.equal(deriveWorkAction(work).action, 'resume-selling')
  assert.equal(deriveDrawerCloseBlockers(close).first.kind, 'open-tabs')
  assert.equal(parseQuickQuantity('6'), 6)
  results.push({ catalogueSize: size, paths: [
    measure('index-build', () => buildProductSearchIndex(products)),
    measure('barcode-lookup', () => lookupBarcode(index, '00000000')),
    measure('search', search), measure('scan-lookup', () => lookupBarcode(index, '00000000')),
    measure('quantity-validation', () => parseQuickQuantity('6')),
    measure('basket-undo', () => applyBasketInverse(lines, inverse)),
    measure('operator-switch-projection', () => deriveWorkAction(work)),
    measure('payment-feedback-projection', () => evaluateTenders(tenders)),
    measure('close-blocker-preview', () => deriveDrawerCloseBlockers(close)),
    measure('close-quote-validation', () => validateTabSettlementQuote(quote, expected))
  ] })
}
console.log(JSON.stringify({ scope: 'Local CPU projections only', recordedAt: new Date().toISOString(),
  host: { platform: os.platform(), release: os.release(), arch: os.arch(), cpu: os.cpus()[0]?.model, node: process.version },
  method: 'First invocation, five warm-ups, then 30 samples per path', results }, null, 2))
