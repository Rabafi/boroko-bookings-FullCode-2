import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness } from './harness.mjs'

// Run through the guarded isolated runner only. The candidate is never
// installed in the runtime migration chain by this test.
test('candidate rejects balanced historical COGS that disagrees with source cost', async t => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'] })
  await h.migrator.query("INSERT INTO bar_local.accounting_accounts(code,name,type) VALUES ('1000','Cash','asset'),('1200','Inventory','asset'),('4000','Sales','revenue'),('5000','COGS','expense')")
  const product = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
    sku: 'JOURNAL-GUARD', name: 'Synthetic journal item', category: 'Stock', price: '10.00', tax_rate: '0', track_stock: true
  }))
  assert.equal(product.ok, true, JSON.stringify(product.error))
  const productId = product.result.product_id
  const stock = await h.call('cmd_stock_receive', h.envelope('stock.receive', {
    product_id: productId, quantity: '2', unit_cost: '3.0000', lot_code: 'JOURNAL-GUARD-LOT'
  }))
  assert.equal(stock.ok, true, JSON.stringify(stock.error))
  const shift = await h.openShift('0.00')
  const sale = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: shift, items: [{ product_id: productId, quantity: '2' }],
    tenders: [{ method: 'cash', amount: '20.00', tendered: '20.00' }]
  }))
  assert.equal(sale.ok, true, JSON.stringify(sale.error))
  const saleId = sale.result.receipt?.sale_id ?? sale.result.sale_id
  const day = (await h.migrator.query('SELECT business_date::text AS day FROM bar_local.sales WHERE id=$1', [saleId])).rows[0].day
  const read = async () => (await h.migrator.query(
    'SELECT bar_local.briefing_posted_profit($1,$2,$3,20,1,0) AS result', [h.businessId, h.outletId, day])).rows[0].result
  assert.equal((await read()).profit.cost_of_goods_sold_cents, 600)
  const altered = await h.migrator.query(`UPDATE bar_local.journal_lines l
    SET debit=CASE WHEN l.description='Cost of goods sold' THEN l.debit+1 ELSE l.debit END,
        credit=CASE WHEN l.description='Inventory relieved' THEN l.credit+1 ELSE l.credit END
    FROM bar_local.journal_entries j WHERE j.id=l.entry_id AND j.source_id=$1 AND j.source_type='sale'
      AND l.description IN ('Cost of goods sold','Inventory relieved')`, [saleId])
  assert.equal(altered.rowCount, 2)
  assert.equal(await read(), null, 'balanced historical entries with unsupported source cost must fail closed')
})
