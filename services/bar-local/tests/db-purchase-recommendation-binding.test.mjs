import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHarness, sha256Json } from './harness.mjs'

async function boundCreate(h, supplierId, lines) {
  const env = h.envelope('purchase_order.create', { supplier_id: supplierId, notes: 'bound', lines })
  const hash = sha256Json(env.payload)
  env.payload.approval_id = await h.approve('inventory.approve', hash, { targetType: 'purchase_order' })
  const result = await h.call('cmd_purchase_order_create', env, { approvalHash: hash })
  return { env, hash, result }
}

test('purchase suggestion binding refuses stale recommendations atomically (W04)', async (t) => {
  const h = await createHarness(t)
  await h.openShift()

  const product = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
    sku: 'BIND-A', name: 'Binding Product', category: 'Stock', price: '10.00', tax_rate: '0', track_stock: true
  }))
  assert.equal(product.ok, true, JSON.stringify(product.error))
  const supplier = await h.call('cmd_supplier_upsert', h.envelope('supplier.upsert', { name: 'BindCo' }))
  assert.equal(supplier.ok, true, JSON.stringify(supplier.error))
  const supplierId = supplier.result.supplier_id

  // Preferred-supplier preference with a reviewed cost (fixture row).
  await h.migrator.query(
    `INSERT INTO bar_local.supplier_items
       (business_id, outlet_id, product_id, supplier_id, last_unit_cost, version, created_by, updated_by, created_operation_id, updated_operation_id)
     VALUES ($1,$2,$3,$4, 4.5000, 7, $5, $5, $6, $6)`,
    [h.businessId, h.outletId, product.result.product_id, supplierId, h.ownerStaffId, randomUUID()]
  )
  const productRow = await h.migrator.query('SELECT version FROM bar_local.products WHERE id = $1', [product.result.product_id])
  const productVersion = productRow.rows[0].version

  const baseLine = { product_id: product.result.product_id, quantity: '5', unit_cost: '4.5000' }

  // Correct binding commits.
  const ok = await boundCreate(h, supplierId, [{
    ...baseLine, expected_product_version: productVersion, expected_supplier_item_version: 7, expected_unit_cost: '4.5000'
  }])
  assert.equal(ok.result.ok, true, JSON.stringify(ok.result.error))
  const countAfterOk = await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.purchase_orders WHERE business_id = $1', [h.businessId])
  assert.equal(countAfterOk.rows[0].n, 1)

  // Stale product version refuses and creates nothing.
  const staleProduct = await boundCreate(h, supplierId, [{
    ...baseLine, expected_product_version: productVersion + 5, expected_supplier_item_version: 7, expected_unit_cost: '4.5000'
  }])
  assert.equal(staleProduct.result.ok, false)
  assert.equal(staleProduct.result.error?.code, 'RECOMMENDATION_STALE', JSON.stringify(staleProduct.result))
  const countAfterStale = await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.purchase_orders WHERE business_id = $1', [h.businessId])
  assert.equal(countAfterStale.rows[0].n, 1)

  // Same-id replay returns the recorded refusal, never a late order.
  const replay = await h.call('cmd_purchase_order_create', staleProduct.env, { approvalHash: staleProduct.hash })
  assert.equal(replay.ok, false)
  assert.equal(replay.error?.code, 'RECOMMENDATION_STALE')
  assert.equal(replay.replayed, true)

  // Stale cost refuses the same way.
  const staleCost = await boundCreate(h, supplierId, [{
    ...baseLine, expected_product_version: productVersion, expected_supplier_item_version: 7, expected_unit_cost: '9.9900'
  }])
  assert.equal(staleCost.result.ok, false)
  assert.equal(staleCost.result.error?.code, 'RECOMMENDATION_STALE')

  // Mixed bound/unbound lines refuse (unreviewed lines cannot ride along).
  const product2 = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
    sku: 'BIND-B', name: 'Binding Product B', category: 'Stock', price: '2.00', tax_rate: '0', track_stock: true
  }))
  assert.equal(product2.ok, true, JSON.stringify(product2.error))
  const mixed = await boundCreate(h, supplierId, [
    { ...baseLine, expected_product_version: productVersion },
    { product_id: product2.result.product_id, quantity: '1', unit_cost: '1.0000' }
  ])
  assert.equal(mixed.result.ok, false)
  assert.equal(mixed.result.error?.code, 'RECOMMENDATION_STALE')

  // Legacy unbound payload still commits (existing callers unchanged).
  const legacy = await boundCreate(h, supplierId, [baseLine])
  assert.equal(legacy.result.ok, true, JSON.stringify(legacy.result.error))
})
