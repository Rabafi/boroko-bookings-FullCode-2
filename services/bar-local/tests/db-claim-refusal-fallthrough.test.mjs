import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, sha256Text } from './harness.mjs'

// 0259: claim-chain recorded refusals (0241: SALE_QUOTE_STALE etc.) return
// (replayed=false, operation_status='refused'). cmd_sale_commit used to
// branch only on replayed and fall through into execution, so a stale-quote
// sale could commit despite the recorded refusal. The body must now return
// the recorded refusal immediately.

async function callOk(h, fn, command, payload) {
  const result = await h.call(fn, h.envelope(command, payload))
  assert.equal(result.ok, true, `${command}: ${JSON.stringify(result.error)}`)
  return result.result
}

test('stale-quote sale is refused by the claim guard and never commits (0259)', async (t) => {
  const h = await createHarness(t)
  const shiftId = await h.openShift()
  const product = await callOk(h, 'cmd_catalogue_upsert', 'catalogue.upsert', {
    sku: 'STALE-1', name: 'Stale quote drink', category: 'Drinks', price: '10.00', tax_rate: '0', track_stock: false
  })
  const productId = product.product_id

  const quote = await h.query('sales.quote', {
    shift_id: shiftId,
    items: [{ product_id: productId, quantity: '1' }],
    tip_amount: '0.00'
  })
  const staleHash = quote.data?.quote_hash
  assert.match(String(staleHash || ''), /^[0-9a-f]{64}$/)

  // Price moves after the quote: any commit using the old hash is stale.
  await h.migrator.query('UPDATE bar_local.products SET price = 12.00 WHERE id = $1', [productId])

  const salePayload = (tenderAmount) => ({
    shift_id: shiftId,
    items: [{ product_id: productId, quantity: '1' }],
    discount_amount: '0',
    tip_amount: '0',
    quote_hash: staleHash,
    tenders: [{ method: 'cash', amount: tenderAmount, tendered: tenderAmount }]
  })

  // Tendered at the OLD total: refused as stale, no sale row, refusal recorded.
  const refusedOld = await h.call('cmd_sale_commit', h.envelope('sale.commit', salePayload('10.00')))
  assert.equal(refusedOld.ok, false, JSON.stringify(refusedOld))
  assert.equal(refusedOld.error?.code, 'SALE_QUOTE_STALE', JSON.stringify(refusedOld.error))
  assert.equal((await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.sales')).rows[0].n, 0)

  // Tendered at the NEW total: still refused as stale (guard precedes tender
  // equality; the recorded refusal is not bypassed by a matching tender).
  const refusedNew = await h.call('cmd_sale_commit', h.envelope('sale.commit', salePayload('12.00')))
  assert.equal(refusedNew.ok, false, JSON.stringify(refusedNew))
  assert.equal(refusedNew.error?.code, 'SALE_QUOTE_STALE', JSON.stringify(refusedNew.error))
  assert.equal((await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.sales')).rows[0].n, 0)

  // The recorded refusal is durable and not overwritten to committed.
  const ops = await h.migrator.query(
    `SELECT status, error->>'code' AS code FROM bar_local.operations
      WHERE command = 'sale.commit' ORDER BY created_at`
  )
  assert.equal(ops.rows.length, 2)
  assert.ok(ops.rows.every((row) => row.status === 'refused' && row.code === 'SALE_QUOTE_STALE'), JSON.stringify(ops.rows))

  // Control: a fresh quote commits exactly once at the new price.
  const fresh = await h.query('sales.quote', {
    shift_id: shiftId,
    items: [{ product_id: productId, quantity: '1' }],
    tip_amount: '0.00'
  })
  const committed = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    ...salePayload('12.00'), quote_hash: fresh.data.quote_hash
  }))
  assert.equal(committed.ok, true, JSON.stringify(committed.error))
  assert.equal(Number(committed.result.receipt.total), 12)
  assert.equal((await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.sales')).rows[0].n, 1)
})


test('R11: a quote fetched by one operator cannot be committed by another serving operator', async (t) => {
  const h = await createHarness(t)
  const shiftId = await h.openShift()
  const product = await callOk(h, 'cmd_catalogue_upsert', 'catalogue.upsert', {
    sku: 'REQ-1', name: 'Requote drink', category: 'Drinks', price: '10.00', tax_rate: '0', track_stock: false
  })
  const productId = product.product_id
  const other = await h.insertStaff('Requote Other', 'cashier', ['pos.view', 'pos.manage'])
  const otherToken = sha256Text('requote-operator')
  await h.runtime.query('SELECT bar_local.service_create_session($1,$2,$3,$4)', [other, h.deviceId, h.outletId, otherToken])
  const otherShift = await h.call('cmd_shift_open', h.envelope('shift.open', { opening_float: '50.00' }), { tokenHash: otherToken })
  assert.equal(otherShift.ok, true, JSON.stringify(otherShift.error))

  // Owner quotes; the other serving operator tries to commit that quote.
  const quote = await h.query('sales.quote', {
    shift_id: shiftId,
    items: [{ product_id: productId, quantity: '1' }],
    tip_amount: '0.00'
  })
  const foreign = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: otherShift.result.shift_id,
    items: [{ product_id: productId, quantity: '1' }],
    discount_amount: '0',
    tip_amount: '0',
    quote_hash: quote.data.quote_hash,
    tenders: [{ method: 'cash', amount: '10.00', tendered: '10.00' }]
  }), { tokenHash: otherToken })
  assert.equal(foreign.ok, false, 'foreign-operator quote reuse must refuse')
  assert.equal((await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.sales')).rows[0].n, 0)
})
