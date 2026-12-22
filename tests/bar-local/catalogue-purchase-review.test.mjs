import test from 'node:test'
import assert from 'node:assert/strict'
import { loadCatalogueOpenPurchases } from '../../src/renderer/src/components/hospitality-pos/bar-local/cataloguePurchaseReview.js'

const expected = { businessId: 'business', outletId: 'outlet', actorStaffId: 'staff' }
const scope = { business_id: 'business', outlet_id: 'outlet', actor_staff_id: 'staff', device_id: 'device' }
const envelope = data => ({ complete: true, unavailable: [], scope: { ...scope }, snapshot_watermark: 42, data,
  pagination: { has_more: false, next_cursor: null } })
const row = { purchase_order_id: 'po', po_number: 'PO-1', supplier_id: 'supplier', outlet_id: 'outlet',
  status: 'partially_received', version: 2, line_count: 2 }
const order = { ...row, supplier: { supplier_id: 'supplier' }, lines: [
  { purchase_order_line_id: 'a', product_id: 'water', name_snapshot: 'Water', quantity_ordered: '6.000000', quantity_received: '2.000000' },
  { purchase_order_line_id: 'b', product_id: 'juice', name_snapshot: 'Juice', quantity_ordered: '2', quantity_received: '2' }
] }
function fixture(change = () => {}) {
  const calls = []
  return { calls, query: async (name, filters) => {
    calls.push([name, filters])
    const result = name === 'purchase_order.get' ? envelope(structuredClone(order))
      : envelope(filters.status === row.status ? [structuredClone(row)] : [])
    change(result, name, filters)
    return result
  } }
}
test('reviews only outstanding scoped lines without mutating orders', async () => {
  const f = fixture(), before = structuredClone(order)
  assert.deepEqual(await loadCatalogueOpenPurchases(f.query, expected), [{ productId: 'water', name: 'Water',
    orderId: 'po', orderNumber: 'PO-1', status: 'partially_received', ordered: '6.000000', received: '2.000000' }])
  assert.deepEqual(order, before)
  assert.deepEqual(f.calls.map(([name]) => name), ['purchase_orders.list', 'purchase_orders.list', 'purchase_order.get'])
})
test('scope, watermark, version and incomplete evidence fail closed', async () => {
  for (const change of [
    (r, n) => { if (n === 'purchase_order.get') r.scope.actor_staff_id = 'other' },
    (r, n) => { if (n === 'purchase_order.get') r.snapshot_watermark++ },
    (r, n) => { if (n === 'purchase_order.get') r.data.version++ },
    (r, n) => { if (n === 'purchase_order.get') r.data.lines.pop() },
    r => { r.complete = false },
    (r, n) => { if (n === 'purchase_order.get') r.data.lines[0].quantity_received = '7' },
    (r, n) => { if (n === 'purchase_order.get') r.data.lines[1].purchase_order_line_id = 'a' }
  ]) await assert.rejects(loadCatalogueOpenPurchases(fixture(change).query, expected))
})
test('pagination must finish with unique orders and a progressing cursor', async () => {
  const f = fixture((r, n, filters) => {
    if (n === 'purchase_orders.list' && filters.status === 'ordered') {
      r.data = [{ ...row, status: 'ordered' }]; r.pagination = { has_more: true, next_cursor: 'same' }
    }
  })
  await assert.rejects(loadCatalogueOpenPurchases(f.query, expected))
})
test('denied and unscoped requests cannot be treated as empty', async () => {
  await assert.rejects(loadCatalogueOpenPurchases(async () => { throw Error('denied') }, expected), /denied/)
  await assert.rejects(loadCatalogueOpenPurchases(async () => envelope([]), { ...expected, outletId: '' }))
})
