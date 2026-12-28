import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { transform } from 'esbuild'
import { loadVerifiedPriceHistory } from '../../src/renderer/src/components/hospitality-pos/bar-local/cataloguePriceHistory.js'

const businessId = '11111111-1111-4111-8111-111111111111'
const outletId = '22222222-2222-4222-8222-222222222222'
const staffId = '33333333-3333-4333-8333-333333333333'
const product = '44444444-4444-4444-8444-444444444444'
const op = '55555555-5555-4555-8555-555555555555'
const op2 = '66666666-6666-4666-8666-666666666666'
const scope = { business_id: businessId, outlet_id: outletId, actor_staff_id: staffId }
const expected = { businessId, outletId, staffId }
const row = operation_id => ({ action: 'catalogue.price.batch', operation_id, created_at: '2026-12-26T10:00:00Z', after: { effective_date: '2026-12-26', reason: 'Supplier cost', rows: [{ product_id: product, price: '12.00', version: 2 }] } })
const page = data => ({ complete: true, unavailable: [], scope, snapshot_watermark: 4, data, pagination: { has_more: false, next_cursor: null } })

test('price history reads all scoped committed audit pages', async () => {
  const calls = []
  const bridge = { query: async (name, filters) => {
    calls.push({ name, filters })
    return filters.cursor ? page([row(op2)]) : { ...page([row(op)]), pagination: { has_more: true, next_cursor: '12' } }
  } }
  const result = await loadVerifiedPriceHistory(bridge, expected)
  assert.deepEqual(result.map(item => item.operationId), [op, op2])
  assert.equal(calls.length, 2)
  assert.equal(calls[0].name, 'audit.search')
  assert.equal(calls[0].filters.action, 'catalogue.price.batch')
  assert.equal(calls[1].filters.cursor, '12')
})

test('price history rejects foreign, incomplete, duplicate and malformed audit records', async () => {
  for (const response of [{ ...page([row(op)]), scope: { ...scope, outlet_id: staffId } },
    { ...page([row(op)]), unavailable: ['audit'] }, page([row(op), row(op)]),
    page([{ ...row(op), action: 'catalogue.price.reverse' }]), page([{ ...row(op), after: { rows: [] } }])]) {
    await assert.rejects(loadVerifiedPriceHistory({ query: async () => response }, expected))
  }
})

test('Products pricing components parse and use the dialog and verified history picker', async () => {
  const base = 'src/renderer/src/components/hospitality-pos/'
  for (const file of ['HposMenu.jsx', 'bar-local/CataloguePriceBatch.jsx', 'bar-local/CataloguePriceReversal.jsx']) {
    const source = await readFile(base + file, 'utf8')
    await transform(source, { loader: 'jsx', jsx: 'automatic' })
  }
  const menu = await readFile(base + 'HposMenu.jsx', 'utf8')
  const reversal = await readFile(base + 'bar-local/CataloguePriceReversal.jsx', 'utf8')
  assert.ok(menu.includes('aria-haspopup="dialog"') && menu.includes('<PriceToolsDialog'))
  assert.ok(reversal.includes('Confirmed price batch <select') && reversal.includes('Find an older batch by reference'))
})
