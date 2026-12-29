import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHarness } from './harness.mjs'

// This candidate is only installed after the harness verifies the disposable DB.
test('recipe evidence requires a scoped posted sale and complete frozen component chain', async t => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'] })
  await h.migrator.query(await readFile(new URL('../qualification/next36-recipe-attribution/recipe-sale-evidence.sql', import.meta.url), 'utf8'))
  await h.migrator.query("INSERT INTO bar_local.accounting_accounts(code,name,type) VALUES ('1000','Cash','asset'),('1200','Inventory','asset'),('4000','Sales','revenue'),('5000','COGS','expense')")
  async function product(sku, price, track_stock) {
    const r = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
      sku, name: sku, category: 'Stock', price, tax_rate: '0', track_stock
    }))
    assert.equal(r.ok, true, JSON.stringify(r.error))
    return r.result.product_id
  }
  const dish = await product('EVIDENCE-DISH', '10.00', false)
  const ingredient = await product('EVIDENCE-INGREDIENT', '1.00', true)
  const received = await h.call('cmd_stock_receive', h.envelope('stock.receive', { product_id: ingredient, quantity: '5', unit_cost: '1.00' }))
  assert.equal(received.ok, true, JSON.stringify(received.error))
  const recipe = await h.call('cmd_catalogue_recipe_set', h.envelope('catalogue.recipe.set', {
    product_id: dish, expected_version: 0, lines: [{ ingredient_product_id: ingredient, quantity: '2', unit_cost: '1.00' }]
  }))
  assert.equal(recipe.ok, true, JSON.stringify(recipe.error))
  const shift = await h.openShift('0.00')
  const sale = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: shift, items: [{ product_id: dish, quantity: '1' }], tenders: [{ method: 'cash', amount: '10.00', tendered: '10.00' }]
  }))
  assert.equal(sale.ok, true, JSON.stringify(sale.error))
  const saleId = sale.result.receipt?.sale_id ?? sale.result.sale_id
  const journal = (await h.migrator.query("SELECT id FROM bar_local.journal_entries WHERE source_id=$1 AND source_type='sale'", [saleId])).rows[0].id
  async function evidence(outlet = h.outletId) {
    return (await h.migrator.query('SELECT bar_local.next36_recipe_sale_raw_evidence($1,$2,$3) AS evidence',
      [h.businessId, outlet, journal])).rows[0].evidence
  }
  const valid = await evidence()
  assert.equal(valid?.basis, 'verified_recipe_sale_raw_v1')
  assert.equal(valid.rows[0].product_id, dish)
  assert.equal(Number(valid.rows[0].raw_cost), 2)
  assert.equal(await evidence(ingredient), null, 'another outlet cannot read the evidence')
  // Balanced journal corruption must not be assigned to a menu product.
  const changed = await h.migrator.query(`UPDATE bar_local.journal_lines l
    SET debit=CASE WHEN l.description='Cost of goods sold' THEN l.debit+1 ELSE l.debit END,
        credit=CASE WHEN l.description='Inventory relieved' THEN l.credit+1 ELSE l.credit END
    FROM bar_local.journal_entries j WHERE j.id=l.entry_id AND j.id=$1
      AND l.description IN ('Cost of goods sold','Inventory relieved')`, [journal])
  assert.equal(changed.rowCount, 2)
  assert.equal(await evidence(), null)
})
