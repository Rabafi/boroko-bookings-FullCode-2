// Explicit guarded database qualification only. No production migration is changed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHarness, sha256Json } from '../../tests/harness.mjs'

test('candidate rejects cross-product rounding and ambiguous multi-line restocks atomically', async t => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'] })
  for (const name of ['candidate.sql', 'line-guard.sql']) {
    await h.migrator.query(await readFile(new URL('./' + name, import.meta.url), 'utf8'))
  }
  await h.migrator.query("INSERT INTO bar_local.accounting_accounts(code,name,type) VALUES ('1000','Cash','asset'),('1200','Inventory','asset'),('4000','Sales','revenue'),('5000','COGS','expense')")
  const shift = await h.openShift('0.00')
  const products = []
  for (const sku of ['ROUND-A', 'ROUND-B']) {
    const product = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
      sku, name: sku, category: 'Stock', price: '1.00', tax_rate: '0', track_stock: true }))
    assert.equal(product.ok, true, JSON.stringify(product.error))
    products.push(product.result.product_id)
    const received = await h.call('cmd_stock_receive', h.envelope('stock.receive', {
      product_id: product.result.product_id, quantity: '3', unit_cost: '0.3333', lot_code: sku }))
    assert.equal(received.ok, true, JSON.stringify(received.error))
  }
  const sale = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: shift, items: products.map(product_id => ({ product_id, quantity: '3' })),
    tenders: [{ method: 'cash', amount: '6.00', tendered: '6.00' }] }))
  assert.equal(sale.ok, true, JSON.stringify(sale.error))
  const saleId = sale.result.sale_id
  const lines = (await h.migrator.query('SELECT id,product_id FROM bar_local.sale_lines WHERE sale_id=$1', [saleId])).rows
  const a = lines.find(l => l.product_id === products[0]).id
  const b = lines.find(l => l.product_id === products[1]).id
  async function prepare(ids) {
    const payload = { sale_id: saleId, lines: ids.map(sale_line_id => ({ sale_line_id, quantity: '1' })),
      reason: 'Candidate qualification', disposition: 'restock' }
    const hash = sha256Json(payload)
    const approval = await h.approve('pos.void', hash, { targetType: 'sale', targetId: saleId })
    return { env: h.envelope('sale.return', { ...payload, approval_id: approval }), hash }
  }
  const send = p => h.callWith(h.runtime, 'cmd_sale_return', p.env, { hash: p.hash, approvalHash: p.hash })
  async function quantity(line) {
    return Number((await h.migrator.query('SELECT returned_quantity FROM bar_local.sale_lines WHERE id=$1', [line])).rows[0].returned_quantity)
  }
  const firstRequest = await prepare([a])
  const first = await send(firstRequest)
  assert.equal(first.ok, true, JSON.stringify(first.error))
  assert.equal((await send(firstRequest)).replayed, true)
  // Global rounding would reverse 0.34 on B after 0.33 on A. B has
  // only 0.3333 of raw cost restored and must not absorb A's fraction.
  for (const ids of [[b], [a, b]]) {
    const refused = await send(await prepare(ids))
    assert.equal(refused.ok, false)
    assert.equal(refused.error?.code, 'RETURN_COST_RECONCILIATION_REQUIRED')
    assert.equal(await quantity(a), 1)
    assert.equal(await quantity(b), 0)
  }
  const second = await send(await prepare([a]))
  assert.equal(second.ok, true, JSON.stringify(second.error))
  assert.equal(await quantity(a), 2)
  const denied = await h.runtime.query("SELECT has_function_privilege(current_user,'bar_local.sale_source_cogs_amount(uuid,uuid)','EXECUTE') AS allowed")
  assert.equal(denied.rows[0].allowed, false)
})
