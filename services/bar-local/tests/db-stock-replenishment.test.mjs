import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHarness, sha256Json } from './harness.mjs'

test('stock.replenishment aggregates demand, inbound and lots in one snapshot (W11)', async (t) => {
  // Replenishment is a Stock Pro workflow and requires the signed local grant.
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro'] })
  await h.openShift()
  const todayRow = await h.migrator.query('SELECT bar_local.current_business_date() AS today')
  const todayRaw = todayRow.rows[0].today
  const today = todayRaw instanceof Date ? todayRaw.toISOString().slice(0, 10) : String(todayRaw).slice(0, 10)
  const day = (offset) => {
    const d = new Date(`${today}T00:00:00Z`)
    d.setUTCDate(d.getUTCDate() + offset)
    return d.toISOString().slice(0, 10)
  }

  const product = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
    sku: 'REPL-A', name: 'Replenish Product', category: 'Stock', price: '10.00', tax_rate: '0', track_stock: true
  }))
  assert.equal(product.ok, true, JSON.stringify(product.error))
  const productId = product.result.product_id

  await h.migrator.query(
    `INSERT INTO bar_local.stock_balances (business_id, outlet_id, product_id, quantity, version)
     VALUES ($1,$2,$3, 8, 1)
     ON CONFLICT (business_id, outlet_id, product_id)
     DO UPDATE SET quantity = EXCLUDED.quantity`,
    [h.businessId, h.outletId, productId]
  )

  // Seed lot coverage so the lot-ledger trigger accepts depletion fixtures.
  await h.migrator.query(
    `INSERT INTO bar_local.stock_lots
       (business_id, outlet_id, product_id, expires_on, received_quantity, remaining_quantity, source_kind, sale_eligible, provenance)
     VALUES ($1,$2,$3,$4, 100000, 100000, 'legacy_unallocated', true, 'test-seed')`,
    [h.businessId, h.outletId, productId, day(365)]
  )

  // 20 demand days in window: -4 each; one evidenced restock +2; waste and
  // purchase receipt movements must not count as demand.
  const movements = []
  for (let i = 1; i <= 20; i += 1) {
    movements.push([h.businessId, h.outletId, productId, -4, 'sale.depletion', randomUUID(), day(-i)])
  }
  movements.push([h.businessId, h.outletId, productId, 2, 'sale.return.restock', randomUUID(), day(-3)])
  movements.push([h.businessId, h.outletId, productId, -5, 'stock.waste', randomUUID(), day(-2)])
  movements.push([h.businessId, h.outletId, productId, 50, 'purchase.receive', randomUUID(), day(-2)])
  movements.push([h.businessId, h.outletId, productId, -99, 'sale.depletion', randomUUID(), day(-40)]) // outside window
  for (const m of movements) {
    await h.migrator.query(
      'INSERT INTO bar_local.stock_movements (business_id, outlet_id, product_id, delta, reason, operation_id, business_date) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      m
    )
  }

  // Lots: one eligible expiring in 10 days, one held expiring in 5.
  const lotBase = [h.businessId, h.outletId, productId]
  await h.migrator.query(
    `INSERT INTO bar_local.stock_lots
       (business_id, outlet_id, product_id, expires_on, received_quantity, remaining_quantity, source_kind, sale_eligible, provenance)
     VALUES ($1,$2,$3,$4, 9, 6, 'purchase.receive', true, 'test')`,
    [...lotBase, day(10)]
  )
  await h.migrator.query(
    `INSERT INTO bar_local.stock_lots
       (business_id, outlet_id, product_id, expires_on, received_quantity, remaining_quantity, source_kind, sale_eligible, provenance)
     VALUES ($1,$2,$3,$4, 4, 4, 'sale_return_quarantine', false, 'test')`,
    [...lotBase, day(5)]
  )

  // Before any purchase order exists: inbound state is honestly unknown.
  const before = await h.query('stock.replenishment', { horizon_days: 14 })
  assert.equal(before.complete, true)
  assert.equal(before.data.inbound_state, 'unknown')
  const beforeRow = before.data.rows.find((row) => row.product_id === productId)
  assert.ok(beforeRow, 'product row present')
  assert.equal(Number(beforeRow.net_demand_units), 78)
  assert.equal(Number(beforeRow.positive_demand_days), 20)
  assert.equal(Number(beforeRow.on_hand), 8)
  assert.ok(before.data.trading_days >= 20)
  assert.equal(beforeRow.expiring_lots.length, 2)
  assert.equal(beforeRow.expiring_lots[0].expires_on, day(5), 'FEFO order: held lot expires first')
  assert.equal(beforeRow.expiring_lots[0].sale_eligible, false)
  // Held = fixture quarantined lot (4) + the +2 restock the lot trigger
  // correctly quarantines as a sale return.
  assert.equal(Number(beforeRow.held_units), 6)

  // Confirmed inbound: dated PO within horizon counts; undated separated.
  const supplier = await h.call('cmd_supplier_upsert', h.envelope('supplier.upsert', { name: 'ReplCo' }))
  assert.equal(supplier.ok, true, JSON.stringify(supplier.error))
  const makePo = async (expectedOn, quantity) => {
    const payload = {
      supplier_id: supplier.result.supplier_id, notes: 'plan',
      ...(expectedOn ? { expected_on: expectedOn } : {}),
      lines: [{ product_id: productId, quantity, unit_cost: '3.0000' }]
    }
    const env = h.envelope('purchase_order.create', payload)
    const hash = sha256Json(env.payload)
    env.payload.approval_id = await h.approve('inventory.approve', hash, { targetType: 'purchase_order' })
    const result = await h.call('cmd_purchase_order_create', env, { approvalHash: hash })
    assert.equal(result.ok, true, JSON.stringify(result.error))
    return result
  }
  await makePo(day(7), '20')
  await makePo(null, '6')
  await makePo(day(60), '3') // beyond horizon -> undated/late bucket

  const after = await h.query('stock.replenishment', { horizon_days: 14 })
  assert.equal(after.data.inbound_state, 'known')
  const afterRow = after.data.rows.find((row) => row.product_id === productId)
  assert.equal(Number(afterRow.inbound_confirmed_units), 20)
  assert.equal(Number(afterRow.inbound_undated_units), 9)

  const narrow = await h.query('stock.replenishment', { horizon_days: 3 })
  const narrowRow = narrow.data.rows.find((row) => row.product_id === productId)
  assert.equal(Number(narrowRow.inbound_confirmed_units), 0)
  assert.equal(Number(narrowRow.inbound_undated_units), 29)
})

test('stock.replenishment keyset pages cover equal names without repeats', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro'] })
  for (const sku of ['PAGE-A', 'PAGE-B', 'PAGE-C', 'PAGE-D']) {
    const result = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
      sku, name: 'Same display name', category: 'Stock', price: '10.00', tax_rate: '0', track_stock: true
    }))
    assert.equal(result.ok, true, JSON.stringify(result.error))
  }
  const full = await h.query('stock.replenishment', { limit: 500 })
  const rows = []
  let cursor
  for (let page = 0; page < 20; page++) {
    const result = await h.query('stock.replenishment', { limit: 2, ...(cursor ? { cursor } : {}) })
    assert.equal(result.snapshot_watermark, full.snapshot_watermark)
    rows.push(...result.data.rows)
    if (!result.pagination.has_more) break
    cursor = result.pagination.next_cursor
    assert.equal(cursor, rows.at(-1).product_id)
  }
  assert.deepEqual(rows.map(row => row.product_id), full.data.rows.map(row => row.product_id))
  assert.equal(new Set(rows.map(row => row.product_id)).size, rows.length)
  await assert.rejects(h.query('stock.replenishment', { cursor: 'invalid' }), /cursor/i)
  await assert.rejects(h.query('stock.replenishment', { cursor: randomUUID() }), /cursor/i)
})
