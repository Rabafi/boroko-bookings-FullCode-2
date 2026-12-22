import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHarness, sha256Text } from './harness.mjs'

test('direct tracked sale product costs reconcile to the posted journal', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'], managerCapabilities: ['accounting.read'] })
  await h.migrator.query(`INSERT INTO bar_local.accounting_accounts(code,name,type) VALUES
    ('1000','Cash','asset'),('1200','Inventory','asset'),('4000','Sales','revenue'),('5000','COGS','expense')`)
  const products = []
  for (const [sku, price, cost] of [['PROFIT-A', '10.00', '3.00'], ['PROFIT-B', '20.00', '7.00']]) {
    const product = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
      sku, name: sku, category: 'Stock', price, tax_rate: '0', track_stock: true
    }))
    assert.equal(product.ok, true, JSON.stringify(product.error))
    const productId = product.result.product_id
    products.push(productId)
    const receipt = await h.call('cmd_stock_receive', h.envelope('stock.receive', {
      product_id: productId, quantity: '5', unit_cost: cost, lot_code: sku
    }))
    assert.equal(receipt.ok, true, JSON.stringify(receipt.error))
  }
  const shift = await h.openShift()
  const sale = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: shift, items: products.map(product_id => ({ product_id, quantity: '1' })),
    tenders: [{ method: 'cash', amount: '30.00', tendered: '30.00' }]
  }))
  assert.equal(sale.ok, true, JSON.stringify(sale.error))
  const plain = await h.query('accounting.journal_entries')
  const journal = plain.data.find(row => row.source_type === 'sale' && row.source_id === sale.result.sale_id)
  assert.ok(journal)
  assert.equal(journal.product_profit_evidence, undefined)
  const enriched = await h.query('accounting.journal_entries', { product_profit_evidence: true })
  const evidence = enriched.data.find(row => row.id === journal.id)?.product_profit_evidence
  assert.equal(evidence?.basis, 'posted_direct_sale_lot_cost_v1')
  const rows = new Map(evidence.rows.map(row => [row.product_id, row]))
  assert.equal(Number(rows.get(products[0]).revenue), 10)
  assert.equal(Number(rows.get(products[0]).cost), 3)
  assert.equal(Number(rows.get(products[1]).revenue), 20)
  assert.equal(Number(rows.get(products[1]).cost), 7)
  const accountingOnly = await h.query('accounting.journal_entries', { product_profit_evidence: true }, { tokenHash: h.managerTokenHash })
  assert.equal(accountingOnly.data.find(row => row.id === journal.id)?.product_profit_evidence, undefined,
    'accounting read alone does not grant product enrichment')
  const reportsStaff = await h.insertStaff('Reports only', 'manager', ['pos.reports'])
  const reportsToken = sha256Text(`reports-${randomUUID()}`)
  await h.runtime.query('SELECT bar_local.service_create_session($1,$2,$3,$4)', [reportsStaff, h.deviceId, h.outletId, reportsToken])
  await assert.rejects(h.query('accounting.journal_entries', { product_profit_evidence: true }, { tokenHash: reportsToken }),
    'reports permission cannot bypass accounting.read')
  const otherScope = await h.migrator.query(
    'SELECT bar_local.posted_direct_product_profit_evidence($1,$2,$3) AS evidence',
    [h.businessId, '00000000-0000-4000-8000-000000000000', journal.id]
  )
  assert.equal(otherScope.rows[0].evidence, null)
  await assert.rejects(h.runtime.query(
    'SELECT bar_local.posted_direct_product_profit_evidence($1,$2,$3)',
    [h.businessId, h.outletId, journal.id]
  ), error => error.code === '42501')

  // Corrupt only an isolated transaction to prove incomplete lot allocations
  // cannot be attributed even when a historical movement has a cost stamp.
  await h.migrator.query('BEGIN')
  try {
    const changed = await h.migrator.query(`UPDATE bar_local.stock_lot_events SET delta_quantity=delta_quantity/2
      WHERE id=(SELECT e.id FROM bar_local.stock_lot_events e JOIN bar_local.stock_movements m ON m.id=e.stock_movement_id
        WHERE m.business_id=$1 AND m.outlet_id=$2 AND m.operation_id=(SELECT operation_id FROM bar_local.sales WHERE id=$3)
          AND e.event_kind='allocate' LIMIT 1)`, [h.businessId, h.outletId, sale.result.sale_id])
    assert.equal(changed.rowCount, 1)
    const partial = await h.migrator.query('SELECT bar_local.posted_direct_product_profit_evidence($1,$2,$3) AS evidence',
      [h.businessId, h.outletId, journal.id])
    assert.equal(partial.rows[0].evidence, null, 'partial lot evidence must not be attributed')
  } finally { await h.migrator.query('ROLLBACK') }

  const createProduct = async (sku, price, track_stock) => {
    const result = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
      sku, name: sku, category: 'Stock', price, tax_rate: '0', track_stock
    }))
    assert.equal(result.ok, true, JSON.stringify(result.error))
    return result.result.product_id
  }
  const dish = await createProduct('PROFIT-RECIPE', '10.00', false)
  const ingredient = await createProduct('PROFIT-INGREDIENT', '1.00', true)
  const received = await h.call('cmd_stock_receive', h.envelope('stock.receive', { product_id: ingredient, quantity: '5', unit_cost: '1.00' }))
  assert.equal(received.ok, true, JSON.stringify(received.error))
  const recipe = await h.call('cmd_catalogue_recipe_set', h.envelope('catalogue.recipe.set', {
    product_id: dish, expected_version: 0, lines: [{ ingredient_product_id: ingredient, quantity: '2', unit_cost: '1.00' }]
  }))
  assert.equal(recipe.ok, true, JSON.stringify(recipe.error))
  const recipeSale = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: shift, items: [{ product_id: dish, quantity: '1' }], tenders: [{ method: 'cash', amount: '10.00', tendered: '10.00' }]
  }))
  assert.equal(recipeSale.ok, true, JSON.stringify(recipeSale.error))
  const recipeJournals = await h.query('accounting.journal_entries', { product_profit_evidence: true })
  const recipeJournal = recipeJournals.data.find(row => row.source_type === 'sale' && row.source_id === recipeSale.result.sale_id)
  assert.ok(recipeJournal, 'recipe sale should have a posted journal')
  assert.equal(recipeJournal.product_profit_evidence, undefined, 'recipe costs are not attributed as direct product costs')
})
