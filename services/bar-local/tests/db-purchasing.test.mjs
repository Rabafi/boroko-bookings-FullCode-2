import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, sha256Json } from './harness.mjs'

async function createProduct(h, sku, name, taxRate = '0.14') {
  const env = h.envelope('catalogue.upsert', {
    sku,
    name,
    category: 'Stock',
    price: '10.00',
    tax_rate: taxRate,
    track_stock: true
  })
  const result = await h.call('cmd_catalogue_upsert', env)
  assert.equal(result.ok, true, JSON.stringify(result.error))
  return result.result
}

async function createSupplier(h, name) {
  const env = h.envelope('supplier.upsert', { name, contact_name: 'Buyer', phone: '+26770000001' })
  const result = await h.call('cmd_supplier_upsert', env)
  assert.equal(result.ok, true, JSON.stringify(result.error))
  return result.result
}

async function createPurchaseOrder(h, supplierId, lines, operationId = undefined) {
  const env = h.envelope('purchase_order.create', {
    supplier_id: supplierId,
    notes: 'Weekly order',
    lines
  }, operationId)
  const hash = sha256Json(env.payload)
  env.payload.approval_id = await h.approve('inventory.approve', hash, { targetType: 'purchase_order' })
  const result = await h.call('cmd_purchase_order_create', env, { approvalHash: hash })
  return { env, result }
}

test('purchasing supports suppliers, approved orders, partial receipts and guarded completion', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro'] })
  const productA = await createProduct(h, 'PUR-A', 'Purchase Product A')
  const productB = await createProduct(h, 'PUR-B', 'Purchase Product B', '0')

  const supplier = await createSupplier(h, 'Acme Distributors')
  const duplicate = await h.call('cmd_supplier_upsert', h.envelope('supplier.upsert', { name: 'acme distributors' }))
  assert.equal(duplicate.ok, false)
  assert.equal(duplicate.error.code, 'DUPLICATE_RECORD')

  const supplierUpdate = h.envelope('supplier.upsert', {
    supplier_id: supplier.supplier_id,
    expected_version: supplier.version,
    name: 'Acme Distributors Ltd',
    contact_name: 'Updated Buyer'
  })
  const updated = await h.call('cmd_supplier_upsert', supplierUpdate)
  assert.equal(updated.ok, true, JSON.stringify(updated.error))
  assert.equal(updated.result.version, 2)

  const staleUpdate = h.envelope('supplier.upsert', {
    supplier_id: supplier.supplier_id,
    expected_version: 1,
    name: 'Stale Name'
  })
  const stale = await h.call('cmd_supplier_upsert', staleUpdate)
  assert.equal(stale.ok, false)
  assert.equal(stale.error.code, 'SUPPLIER_VERSION_CONFLICT')

  const { env: orderEnv, result: order } = await createPurchaseOrder(h, supplier.supplier_id, [
    { product_id: productA.product_id, quantity: '10', unit_cost: '4.5000' },
    { product_id: productB.product_id, quantity: '3', unit_cost: '2.0000' }
  ])
  assert.equal(order.ok, true, JSON.stringify(order.error))
  assert.match(order.result.po_number, /^PO-\d{6}$/)
  assert.equal(order.result.status, 'ordered')
  assert.equal(order.result.line_count, 2)

  const replay = await h.call('cmd_purchase_order_create', orderEnv, { approvalHash: sha256Json({ ...orderEnv.payload, approval_id: undefined }) })
  assert.equal(replay.replayed, true)
  assert.equal(replay.result.purchase_order_id, order.result.purchase_order_id)

  const list = await h.query('purchase_orders.list', { status: 'ordered' })
  assert.equal(list.data.length, 1)
  assert.equal(list.data[0].purchase_order_id, order.result.purchase_order_id)

  const detail = await h.query('purchase_order.get', { purchase_order_id: order.result.purchase_order_id })
  assert.equal(detail.data.lines.length, 2)
  assert.equal(Number(detail.data.total), 57.30)
  const lineA = detail.data.lines.find((line) => line.product_id === productA.product_id)
  const lineB = detail.data.lines.find((line) => line.product_id === productB.product_id)

  const overReceipt = await h.call('cmd_purchase_order_receive', h.envelope('purchase_order.receive', {
    purchase_order_id: order.result.purchase_order_id,
    expected_version: order.result.version,
    lines: [{ purchase_order_line_id: lineA.purchase_order_line_id, quantity: '11' }]
  }))
  assert.equal(overReceipt.ok, false)
  assert.equal(overReceipt.error.code, 'PURCHASE_OVER_RECEIPT')

  const partialEnvelope = h.envelope('purchase_order.receive', {
    purchase_order_id: order.result.purchase_order_id,
    expected_version: order.result.version,
    supplier_reference: 'INV-100',
    lines: [
      { purchase_order_line_id: lineA.purchase_order_line_id, quantity: '4', lot_code: 'LOT-A', expires_on: '2027-01-31' },
      { purchase_order_line_id: lineB.purchase_order_line_id, quantity: '3' }
    ]
  })
  const partial = await h.call('cmd_purchase_order_receive', partialEnvelope)
  assert.equal(partial.ok, true, JSON.stringify(partial.error))
  assert.equal(partial.result.status, 'partially_received')
  assert.equal(partial.result.line_count, 2)
  assert.equal(Number(partial.result.total), 26.52)

  // S2 lost-reply: replaying the exact receipt operation resolves the
  // original receipt (same receipt id + PO version) and creates no second
  // receipt or stock movement.
  const partialReplay = await h.call('cmd_purchase_order_receive', partialEnvelope)
  assert.equal(partialReplay.replayed, true)
  assert.equal(partialReplay.result.receipt_id, partial.result.receipt_id)
  assert.equal(partialReplay.result.version, partial.result.version)
  const receiptCount = await h.migrator.query(
    'SELECT count(*)::integer AS n FROM bar_local.purchase_receipts WHERE purchase_order_id = $1',
    [order.result.purchase_order_id]
  )
  assert.equal(receiptCount.rows[0].n, 1)

  const stock = await h.query('stock.list', {})
  const stockA = stock.data.find((row) => row.product_id === productA.product_id)
  const stockB = stock.data.find((row) => row.product_id === productB.product_id)
  assert.equal(Number(stockA.quantity), 4)
  assert.equal(Number(stockB.quantity), 3)

  const lots = await h.migrator.query(
    `SELECT product_id, delta, unit_cost, lot_code, expires_on, reference
       FROM bar_local.stock_movements WHERE reason = 'purchase.receive' ORDER BY product_id`
  )
  assert.equal(lots.rows.length, 2)
  assert.equal(lots.rows.find((row) => row.product_id === productA.product_id).lot_code, 'LOT-A')
  assert.equal(lots.rows.find((row) => row.product_id === productA.product_id).reference, 'INV-100')

  const staleReceipt = await h.call('cmd_purchase_order_receive', h.envelope('purchase_order.receive', {
    purchase_order_id: order.result.purchase_order_id,
    expected_version: order.result.version,
    lines: [{ purchase_order_line_id: lineA.purchase_order_line_id, quantity: '1' }]
  }))
  assert.equal(staleReceipt.ok, false)
  assert.equal(staleReceipt.error.code, 'PURCHASE_ORDER_VERSION_CONFLICT')

  const finishEnvelope = h.envelope('purchase_order.receive', {
    purchase_order_id: order.result.purchase_order_id,
    expected_version: partial.result.version,
    lines: [{ purchase_order_line_id: lineA.purchase_order_line_id, quantity: '6', lot_code: 'LOT-B' }]
  })
  const finished = await h.call('cmd_purchase_order_receive', finishEnvelope)
  assert.equal(finished.ok, true, JSON.stringify(finished.error))
  assert.equal(finished.result.status, 'received')

  const receivedDetail = await h.query('purchase_order.get', { purchase_order_id: order.result.purchase_order_id })
  assert.equal(receivedDetail.data.status, 'received')
  assert.equal(receivedDetail.data.receipts.length, 2)
  assert.equal(Number(receivedDetail.data.lines.find((line) => line.product_id === productA.product_id).quantity_received), 10)

  const cancelReceived = h.envelope('purchase_order.cancel', {
    purchase_order_id: order.result.purchase_order_id,
    expected_version: finished.result.version,
    reason: 'Should not be cancellable'
  })
  const cancelHash = sha256Json(cancelReceived.payload)
  cancelReceived.payload.approval_id = await h.approve('inventory.approve', cancelHash, { targetType: 'purchase_order' })
  const cancelRefused = await h.call('cmd_purchase_order_cancel', cancelReceived, { approvalHash: cancelHash })
  assert.equal(cancelRefused.ok, false)
  assert.equal(cancelRefused.error.code, 'PURCHASE_ORDER_STATE_CONFLICT')

  const second = await createPurchaseOrder(h, supplier.supplier_id, [
    { product_id: productA.product_id, quantity: '2', unit_cost: '5.0000' }
  ])
  assert.equal(second.result.ok, true, JSON.stringify(second.result.error))
  const cancelEnvelope = h.envelope('purchase_order.cancel', {
    purchase_order_id: second.result.result.purchase_order_id,
    expected_version: second.result.result.version,
    reason: 'Supplier cancelled delivery'
  })
  const secondHash = sha256Json(cancelEnvelope.payload)
  cancelEnvelope.payload.approval_id = await h.approve('inventory.approve', secondHash, { targetType: 'purchase_order' })
  const cancelled = await h.call('cmd_purchase_order_cancel', cancelEnvelope, { approvalHash: secondHash })
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled.error))
  assert.equal(cancelled.result.status, 'cancelled')

  const audit = await h.migrator.query(
    `SELECT action FROM bar_local.audit_log
      WHERE action IN ('supplier.created','supplier.updated','purchase_order.created','purchase_order.received','purchase_order.cancelled')
      ORDER BY id`
  )
  assert.deepEqual(audit.rows.map((row) => row.action), [
    'supplier.created', 'supplier.updated', 'purchase_order.created', 'purchase_order.received',
    'purchase_order.received', 'purchase_order.created', 'purchase_order.cancelled'
  ])

  // S2 concurrent cancel: two distinct cancel operations race on the same
  // expected version. The first commits; the second (stale version) is
  // refused and cannot overwrite the cancellation. Replaying the winning
  // cancel exactly resolves its receipt instead of cancelling twice.
  const third = await createPurchaseOrder(h, supplier.supplier_id, [
    { product_id: productA.product_id, quantity: '5', unit_cost: '3.0000' }
  ])
  assert.equal(third.result.ok, true, JSON.stringify(third.result.error))
  const thirdId = third.result.result.purchase_order_id
  const thirdVersion = third.result.result.version
  const buildCancel = async (reason) => {
    const envelope = h.envelope('purchase_order.cancel', {
      purchase_order_id: thirdId, expected_version: thirdVersion, reason
    })
    const hash = sha256Json(envelope.payload)
    envelope.payload.approval_id = await h.approve('inventory.approve', hash, { targetType: 'purchase_order' })
    return { envelope, hash }
  }
  const cancelA = await buildCancel('Concurrent cancel A')
  const cancelledA = await h.call('cmd_purchase_order_cancel', cancelA.envelope, { approvalHash: cancelA.hash })
  assert.equal(cancelledA.ok, true, JSON.stringify(cancelledA.error))
  assert.equal(cancelledA.result.status, 'cancelled')
  assert.equal(cancelledA.result.version, thirdVersion + 1)
  const cancelB = await buildCancel('Concurrent cancel B')
  const cancelledB = await h.call('cmd_purchase_order_cancel', cancelB.envelope, { approvalHash: cancelB.hash })
  assert.equal(cancelledB.ok, false)
  assert.equal(cancelledB.error.code, 'PURCHASE_ORDER_VERSION_CONFLICT')
  const cancelReplay = await h.call('cmd_purchase_order_cancel', cancelA.envelope, { approvalHash: cancelA.hash })
  assert.equal(cancelReplay.replayed, true)
  assert.equal(cancelReplay.result.version, thirdVersion + 1)
  const thirdDetail = await h.query('purchase_order.get', { purchase_order_id: thirdId })
  assert.equal(thirdDetail.data.status, 'cancelled')
  assert.equal(thirdDetail.data.version, thirdVersion + 1)

  // F21 (0229): suppliers.list search predicates execute with empty, partial
  // and no-match filters. KNOWN DEFECT proven by execution 2026-12-14: 0229
  // parenthesised the concatenated pattern but not the ->> extraction, and
  // || binds tighter than ->>, so '%' || v_filters casts '%' to jsonb and
  // every search (including empty filters) fails with 22P02. Fix in a NEW
  // migration: parenthesise (v_filters->>'search') in both ILIKE patterns;
  // do not edit applied 0229. Kept at the end so the defect cannot mask the
  // purchasing flow above.
  const otherSupplier = await h.call('cmd_supplier_upsert', h.envelope('supplier.upsert', {
    name: 'Bokosi Beverages', contact_name: 'Kagiso Molefe', phone: '+26771112222'
  }))
  assert.equal(otherSupplier.ok, true, JSON.stringify(otherSupplier.error))
  const otherSupplierId = otherSupplier.result.supplier_id

  const allSuppliers = await h.query('suppliers.list', {})
  assert.equal(allSuppliers.complete, true)
  assert.equal(allSuppliers.scope.business_id, h.businessId)
  assert.equal(allSuppliers.pagination.has_more, false)
  assert.deepEqual(
    new Set(allSuppliers.data.map((row) => row.supplier_id)),
    new Set([supplier.supplier_id, otherSupplierId])
  )

  const byName = await h.query('suppliers.list', { search: 'acme' })
  assert.deepEqual(byName.data.map((row) => row.supplier_id), [supplier.supplier_id])

  const byContact = await h.query('suppliers.list', { search: 'KAGISO' })
  assert.deepEqual(byContact.data.map((row) => row.supplier_id), [otherSupplierId])

  const noMatch = await h.query('suppliers.list', { search: 'zzz-no-such-supplier' })
  assert.equal(noMatch.complete, true)
  assert.deepEqual(noMatch.data, [])

  // S1 timeline: reports.stock returns the scoped movement timeline in
  // stable order with balances and valuation distinct from missing cost.
  const timeline = await h.query('reports.stock', { from: '2020-01-01', to: '2100-01-01' })
  assert.equal(timeline.complete, true)
  assert.equal(timeline.scope.business_id, h.businessId)
  assert.equal(timeline.scope.outlet_id, h.outletId)
  const movements = timeline.data.movements
  const receiveMovements = movements.filter((m) => m.reason === 'purchase.receive')
  assert.equal(receiveMovements.length, 3, 'two receipt operations produced three receive movements (replay added none)')
  const movementKeys = movements.map((m) => `${m.business_date}|${m.created_at}|${m.product_id}`)
  assert.deepEqual(movementKeys, [...movementKeys].sort(), 'movements are in stable timeline order')
  const balanceA = timeline.data.balances.find((b) => b.product_id === productA.product_id)
  assert.equal(Number(balanceA.quantity), 10)
  const balanceB = timeline.data.balances.find((b) => b.product_id === productB.product_id)
  assert.equal(Number(balanceB.quantity), 3)
  assert.ok(timeline.data.valuation_totals.valued_products >= 2, 'received products carry known cost')
  assert.equal(timeline.data.valuation_totals.missing_cost_products, 0)

  // A window outside the receipts is a verified empty timeline, not an error.
  const emptyWindow = await h.query('reports.stock', { from: '1990-01-01', to: '1990-12-31' })
  assert.equal(emptyWindow.complete, true)
  assert.deepEqual(emptyWindow.data.movements, [])
})
