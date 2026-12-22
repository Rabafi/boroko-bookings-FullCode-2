import test from 'node:test'
import assert from 'node:assert/strict'
import { observedOrderLeadTime, summarizeSupplierLeadTimes, loadSupplierLeadTimes } from '../../src/renderer/src/components/restaurant/supplierLeadTimeEvidence.js'

function order(id, ordered, received, supplier = 's1') {
  return { purchase_order_id: id, po_number: 'PO-' + id, outlet_id: 'outlet', version: 2, status: 'received',
    ordered_on: ordered, supplier: { supplier_id: supplier, name: 'Supplier ' + supplier },
    lines: [{ purchase_order_line_id: 'l' + id, product_id: 'p', quantity_ordered: '5', quantity_received: '5' }],
    receipts: [{ receipt_id: 'r' + id, received_on: received, lines: [
      { receipt_line_id: 'rl' + id, purchase_order_line_id: 'l' + id, product_id: 'p', quantity: '5' }
    ] }] }
}

test('observed lead time reconciles all receipts and rejects incomplete, duplicate and impossible evidence', () => {
  const sample = order('1', '2026-12-01', '2026-12-04')
  assert.equal(observedOrderLeadTime(sample, '2026-12-22').days, 3)
  sample.receipts[0].lines[0].quantity = '4'
  assert.equal(observedOrderLeadTime(sample, '2026-12-22'), null)
  const duplicate = order('2', '2026-12-01', '2026-12-04')
  duplicate.receipts.push(duplicate.receipts[0])
  assert.equal(observedOrderLeadTime(duplicate, '2026-12-22'), null)
  assert.equal(observedOrderLeadTime(order('3', '2026-12-05', '2026-12-04'), '2026-12-22'), null)
  assert.equal(observedOrderLeadTime({ ...order('4', '2026-12-01', '2026-12-04'), status: 'partially_received' }, '2026-12-22'), null)
})

test('partial receipts use the final receipt date; median requires three orders', () => {
  const sample = order('1', '2026-12-01', '2026-12-03')
  sample.receipts[0].lines[0].quantity = '2'
  sample.receipts.push({ receipt_id: 'r2', received_on: '2026-12-06', lines: [
    { receipt_line_id: 'rl2', purchase_order_line_id: 'l1', product_id: 'p', quantity: '3' }
  ] })
  const first = observedOrderLeadTime(sample, '2026-12-22')
  assert.equal(first.days, 5)
  assert.equal(summarizeSupplierLeadTimes([first])[0].medianDays, null)
  const all = [first, observedOrderLeadTime(order('2', '2026-12-02', '2026-12-04'), '2026-12-22'),
    observedOrderLeadTime(order('3', '2026-12-02', '2026-12-06'), '2026-12-22')]
  assert.equal(summarizeSupplierLeadTimes(all)[0].medianDays, 4)
})

test('loader binds every read to the same operator, outlet and watermark', async () => {
  const scope = { business_id: 'b', outlet_id: 'outlet', actor_staff_id: 'staff', device_id: 'd', role: 'manager' }
  const orders = [order('1', '2026-12-01', '2026-12-04'), order('2', '2026-12-03', '2026-12-07'), order('3', '2026-12-04', '2026-12-09')]
  const query = async (name, filters) => {
    const data = name === 'bootstrap' ? { business: { id: 'b', timezone: 'UTC' }, settings: { timezone: { value: 'UTC' } } }
      : name === 'purchase_orders.list' ? orders.map(o => ({ ...o, supplier_id: o.supplier.supplier_id }))
      : name === 'purchase_order.get' ? orders.find(o => o.purchase_order_id === filters.purchase_order_id) : null
    return { data, scope, snapshot_watermark: 10, complete: true, unavailable: [], pagination: { has_more: false }, as_of: '2026-12-22T12:00:00Z' }
  }
  const expected = { businessId: 'b', outletId: 'outlet', actorStaffId: 'staff' }
  const result = await loadSupplierLeadTimes(query, expected)
  assert.equal(result.suppliers[0].medianDays, 4)
  await assert.rejects(loadSupplierLeadTimes(query, { ...expected, actorStaffId: 'other' }), /scope/)
  const changed = async (name, filters) => {
    const result = await query(name, filters)
    return name === 'purchase_order.get' ? { ...result, snapshot_watermark: 11 } : result
  }
  await assert.rejects(loadSupplierLeadTimes(changed, expected), /changed/)
})
