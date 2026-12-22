import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, sha256Json, sha256Text } from './harness.mjs'

test('count evidence never moves stock and a separately approved variance applies once at the original revision', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro'] })
  const created = await h.call('cmd_catalogue_stock_item_save', h.envelope('catalogue.stock_item.save', {
    name: 'Count fixture', category: 'Drinks', unit: 'bottle', reorder_level: '1', opening_stock: '10'
  }))
  assert.equal(created.ok, true, JSON.stringify(created.error))
  const productId = created.result.product_id
  const stock = async () => (await h.query('stock.list')).data.find((row) => row.product_id === productId)
  const balance = await stock()
  const sheet = await h.query('stock.blind_count_sheet')
  const forbidden = /quantity|cost|price|value|balance/i
  assert.equal(sheet.data.every((row) => Object.keys(row).every((key) => !forbidden.test(key))), true)
  const count = h.envelope('stock.batch.record', { mode: 'count', lines: [{ product_id: productId,
    quantity: '8', expected_stock_version: balance.version, reason: 'Physical count' }] })
  const observed = await h.call('cmd_stock_batch_record', count)
  assert.equal(observed.ok, true, JSON.stringify(observed.error))
  assert.equal((await stock()).quantity, balance.quantity)
  assert.equal((await h.call('cmd_stock_batch_record', count)).replayed, true)
  const countId = observed.result.lines[0].count_id
  const review = (await h.query('stock.counts')).data.find((row) => row.id === countId)
  assert.equal(review.status, 'pending')
  assert.equal(Number(review.baseline_quantity), 10)
  assert.equal(Number(review.counted_quantity), 8)
  const apply = h.envelope('stock.count.apply', { count_id: countId, reason: 'Verified recount' })
  const approvalHash = sha256Text('count-approval-' + countId)
  apply.payload.approval_id = await h.approve('inventory.approve', approvalHash)
  const applied = await h.call('cmd_stock_count_apply', apply, { approvalHash, hash: sha256Json(apply.payload) })
  assert.equal(applied.ok, true, JSON.stringify(applied.error))
  assert.equal(Number((await stock()).quantity), 8)
  assert.equal((await h.call('cmd_stock_count_apply', apply, { approvalHash })).replayed, true)
  assert.equal(Number((await stock()).quantity), 8)
  const duplicate = h.envelope('stock.count.apply', { count_id: countId, reason: 'Duplicate' })
  duplicate.payload.approval_id = await h.approve('inventory.approve', sha256Text('duplicate-' + countId))
  const refused = await h.call('cmd_stock_count_apply', duplicate, { approvalHash: sha256Text('duplicate-' + countId) })
  assert.equal(refused.ok, false)
  assert.equal(refused.error.code, 'STOCK_VERSION_CONFLICT')

  const current = await stock()
  const staleCount = await h.call('cmd_stock_batch_record', h.envelope('stock.batch.record', { mode: 'count',
    lines: [{ product_id: productId, quantity: '7', expected_stock_version: current.version, reason: 'Count again' }] }))
  assert.equal(staleCount.ok, true, JSON.stringify(staleCount.error))
  await h.call('cmd_stock_receive', h.envelope('stock.receive', { product_id: productId, quantity: '1' }))
  const staleHash = sha256Text('stale-' + countId)
  const stale = h.envelope('stock.count.apply', { count_id: staleCount.result.lines[0].count_id, reason: 'Stale review',
    approval_id: await h.approve('inventory.approve', staleHash) })
  const staleResult = await h.call('cmd_stock_count_apply', stale, { approvalHash: staleHash })
  assert.equal(staleResult.ok, false)
  assert.equal(staleResult.error.code, 'STOCK_VERSION_CONFLICT')
  assert.equal(Number((await stock()).quantity), 9)
})

test('lot count records a blind observation and separately applies only the selected lot', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro'] })
  const created = await h.call('cmd_catalogue_stock_item_save', h.envelope('catalogue.stock_item.save', {
    name: 'Lot fixture', category: 'Drinks', unit: 'bottle', reorder_level: '1', opening_stock: '10', unit_cost: '0'
  }))
  assert.equal(created.ok, true, JSON.stringify(created.error))
  const productId = created.result.product_id
  const received = await h.call('cmd_stock_receive', h.envelope('stock.receive', { product_id: productId, quantity: '5' }))
  assert.equal(received.ok, true, JSON.stringify(received.error))
  const sheet = (await h.query('stock.blind_count_sheet')).data.filter((row) => row.product_id === productId)
  assert.equal(sheet.length, 2)
  const selected = sheet[0]
  const before = (await h.migrator.query('SELECT id,remaining_quantity,version FROM bar_local.stock_lots WHERE product_id=$1 ORDER BY id', [productId])).rows
  const target = before.find((row) => row.id === selected.lot_id)
  const count = h.envelope('stock.batch.record', { mode: 'lot_count', lines: [{ product_id: productId, lot_id: selected.lot_id,
    expected_product_version: selected.expected_product_version, expected_lot_version: selected.expected_lot_version,
    expected_stock_version: selected.expected_stock_version, expected_conversion_version: null,
    quantity: String(Number(target.remaining_quantity) - 1), reason: 'Blind physical count' }] })
  const observed = await h.call('cmd_stock_batch_record', count)
  assert.equal(observed.ok, true, JSON.stringify(observed.error))
  const rows = async () => (await h.migrator.query('SELECT id,remaining_quantity,version FROM bar_local.stock_lots WHERE product_id=$1 ORDER BY id', [productId])).rows
  assert.deepEqual(await rows(), before)
  const countId = observed.result.lines[0].count_id
  const hash = sha256Text('lot-approval-' + countId)
  const apply = h.envelope('stock.liquor_count', { count_id: countId, reason: 'Verified shortage', disposition_code: 'unexplained',
    approval_id: await h.approve('inventory.approve', hash) })
  const result = await h.call('cmd_stock_liquor_count', apply, { approvalHash: hash })
  assert.equal(result.ok, true, JSON.stringify(result.error))
  const after = await rows()
  assert.equal(Number(after.find((row) => row.id === selected.lot_id).remaining_quantity), Number(target.remaining_quantity) - 1)
  assert.deepEqual(after.find((row) => row.id !== selected.lot_id), before.find((row) => row.id !== selected.lot_id))
  assert.equal((await h.call('cmd_stock_liquor_count', apply, { approvalHash: hash })).replayed, true)
  const record = (await h.query('reports.liquor_count_variance')).data.find((row) => row.lot_id === selected.lot_id)
  assert.ok(record, 'the separately approved lot count remains in the existing variance report')
  const origin = (await h.migrator.query('SELECT m.unit_cost FROM bar_local.stock_lots l LEFT JOIN bar_local.stock_movements m ON m.id=l.origin_movement_id WHERE l.id=$1', [selected.lot_id])).rows[0]
  assert.equal(record.cost_complete, origin.unit_cost !== null, 'zero cost remains distinct from unknown cost')
  const old = await h.call('cmd_stock_liquor_count', h.envelope('stock.liquor_count', { product_id: productId }))
  assert.equal(old.ok, false, 'old immediate-adjustment requests cannot create new movements')
})
