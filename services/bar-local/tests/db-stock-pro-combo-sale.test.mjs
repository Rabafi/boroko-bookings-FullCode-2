import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness } from './harness.mjs'

async function callOk(h, command, payload) {
  const result = await h.call(`cmd_${command.replaceAll('.', '_')}`, h.envelope(command, payload))
  assert.equal(result.ok, true, `${command}: ${JSON.stringify(result.error)}`)
  return result.result
}

async function createProduct(h, sku, name, price) {
  return callOk(h, 'catalogue.upsert', {
    sku, name, category: 'Food', price, tax_rate: '0.10', track_stock: true
  })
}

async function receive(h, productId, quantity) {
  return callOk(h, 'stock.receive', { product_id: productId, quantity, unit_cost: '1.00' })
}

function comboLine(combo, slots, quantity = '1') {
  return {
    combo_id: combo.combo_id,
    combo_version: combo.version,
    quantity,
    selections: slots.map((slot) => ({ slot_id: slot.id, menu_item_id: slot.menu_item_id, modifiers: [] }))
  }
}

test('Stock Pro combo sale prices and depletes components once; exact replay and refusal are atomic', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_growth_multi_outlet', 'inventory_advanced'] })
  const shiftId = await h.openShift()
  const first = await createProduct(h, 'COMBO-CHILD-1', 'Combo item one', '10.00')
  const second = await createProduct(h, 'COMBO-CHILD-2', 'Combo item two', '5.00')
  await receive(h, first.product_id, '5')
  await receive(h, second.product_id, '5')

  const combo = await callOk(h, 'catalogue.combo.save', {
    name: 'Lunch set', base_price: '12.00', active: true, days_of_week: [0, 1, 2, 3, 4, 5, 6],
    slots: [
      { slot_name: 'Main', min_selections: 1, max_selections: 1, required: true, sort_order: 0,
        items: [{ menu_item_id: first.product_id, price_delta: '0.00' }] },
      { slot_name: 'Side', min_selections: 1, max_selections: 1, required: true, sort_order: 1,
        items: [{ menu_item_id: second.product_id, price_delta: '1.00' }] }
    ]
  })
  const catalogue = await h.query('menu.combos', {})
  const savedCombo = catalogue.data.find((row) => row.id === combo.combo_id)
  assert.ok(savedCombo, 'saved combo is present in the local sale catalogue')
  const selections = savedCombo.slots.map((slot) => ({
    id: slot.id, menu_item_id: slot.items[0].menu_item_id
  }))

  const saleEnvelope = h.envelope('sale.commit', {
    shift_id: shiftId,
    items: [comboLine(combo, selections)],
    tenders: [{ method: 'cash', amount: '14.30', tendered: '14.30' }]
  })
  const sale = await h.call('cmd_sale_commit', saleEnvelope)
  assert.equal(sale.ok, true, JSON.stringify(sale.error))
  assert.equal(Number(sale.result.receipt.subtotal), 13)
  assert.equal(Number(sale.result.receipt.tax), 1.3)
  assert.equal(Number(sale.result.receipt.total), 14.3)
  assert.equal(sale.result.receipt.lines.length, 2)
  assert.deepEqual(sale.result.receipt.lines.map((line) => Number(line.line_subtotal)), [8.13, 4.87])
  assert.ok(sale.result.receipt.lines.every((line) => String(line.notes).includes('Lunch set')))

  const replay = await h.call('cmd_sale_commit', saleEnvelope)
  assert.equal(replay.ok, true)
  assert.equal(replay.replayed, true)
  assert.equal(replay.result.sale_id, sale.result.sale_id)

  const balances = async () => {
    const result = await h.migrator.query(
      `SELECT product_id, quantity::text FROM bar_local.stock_balances
        WHERE business_id=$1 AND outlet_id=$2 AND product_id=ANY($3::uuid[]) ORDER BY product_id`,
      [h.businessId, h.outletId, [first.product_id, second.product_id]]
    )
    return Object.fromEntries(result.rows.map((row) => [row.product_id, Number(row.quantity)]))
  }
  const afterSale = await balances()
  assert.equal(afterSale[first.product_id], 4)
  assert.equal(afterSale[second.product_id], 4)

  // Stale-fixture alignment (0259, same pattern as db-menu-advanced
  // refused()): the harness cannot obtain a real quote for an over-stock
  // basket, so the format gate refuses SALE_QUOTE_REQUIRED before stock is
  // judged. A format-valid quote_hash lets the claim wrapper reach
  // calculate_sale_quote and record the specific INSUFFICIENT_STOCK refusal.
  const stockLimitedEnvelope = h.envelope('sale.commit', {
    shift_id: shiftId,
    items: [comboLine(combo, selections, '10')],
    tenders: [{ method: 'cash', amount: '143.00', tendered: '143.00' }]
  })
  stockLimitedEnvelope.payload.quote_hash = '0'.repeat(64)
  const stockLimitedSale = await h.call('cmd_sale_commit', stockLimitedEnvelope)
  assert.equal(stockLimitedSale.ok, false)
  assert.equal(stockLimitedSale.error.code, 'INSUFFICIENT_STOCK')
  assert.deepEqual(await balances(), afterSale, 'a refused combo cannot partially deplete a component')
  const sales = await h.migrator.query(
    'SELECT count(*)::int AS count FROM bar_local.sales WHERE business_id=$1', [h.businessId]
  )
  assert.equal(sales.rows[0].count, 1)

  const recipeMenu = await createProduct(h, 'COMBO-RECIPE-MENU', 'Recipe menu item', '8.00')
  const recipeIngredient = await createProduct(h, 'COMBO-RECIPE-INGREDIENT', 'Recipe ingredient', '2.00')
  const recipeEnvelope = h.envelope('catalogue.recipe.set', {
    product_id: recipeMenu.product_id,
    expected_version: 0,
    lines: [{ ingredient_product_id: recipeIngredient.product_id, quantity: '1', unit_cost: '2.00' }]
  })
  const recipe = await h.call('cmd_catalogue_recipe_set', recipeEnvelope)
  assert.equal(recipe.ok, true, JSON.stringify(recipe.error))
  await h.migrator.query("UPDATE bar_local.authority SET entitlement_features = array_remove(entitlement_features, 'inventory_advanced') WHERE singleton")
  const recipeReplay = await h.call('cmd_catalogue_recipe_set', recipeEnvelope)
  assert.equal(recipeReplay.ok, true, JSON.stringify(recipeReplay.error))
  assert.equal(recipeReplay.replayed, true, 'an exact committed recipe retry remains recoverable after an entitlement change')
  assert.equal(recipeReplay.result.recipe_id, recipe.result.recipe_id)
  assert.equal(recipeReplay.result.version, recipe.result.version)
  const recipeCounts = await h.migrator.query(
    `SELECT count(DISTINCT pr.id)::int AS recipes, count(rl.ingredient_product_id)::int AS lines
       FROM bar_local.product_recipes pr LEFT JOIN bar_local.product_recipe_lines rl ON rl.recipe_id = pr.id
      WHERE pr.business_id = $1 AND pr.product_id = $2`,
    [h.businessId, recipeMenu.product_id]
  )
  assert.equal(recipeCounts.rows[0].recipes, 1)
  assert.equal(recipeCounts.rows[0].lines, 1)
})

test('Stock Pro combo configuration and reads fail closed without the local feature grant', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_growth_multi_outlet'] })
  const shiftId = await h.openShift()
  const product = await createProduct(h, 'NO-STOCK-PRO-1', 'Ordinary item', '10.00')
  const result = await h.call('cmd_catalogue_combo_save', h.envelope('catalogue.combo.save', {
    name: 'Locked set', base_price: '10.00', active: true,
    slots: [{ slot_name: 'Main', min_selections: 1, max_selections: 1, required: true, sort_order: 0,
      items: [{ menu_item_id: product.product_id, price_delta: '0.00' }] }]
  }))
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'ENTITLEMENT_DENIED')
  const ingredient = await createProduct(h, 'NO-STOCK-PRO-INGREDIENT', 'Ordinary ingredient', '1.00')
  const recipeEnvelope = h.envelope('catalogue.recipe.set', {
    product_id: product.product_id,
    expected_version: 0,
    lines: [{ ingredient_product_id: ingredient.product_id, quantity: '1', unit_cost: '1.00' }]
  })
  const recipe = await h.call('cmd_catalogue_recipe_set', recipeEnvelope)
  assert.equal(recipe.ok, false)
  assert.equal(recipe.error.code, 'ENTITLEMENT_DENIED')
  const retry = await h.call('cmd_catalogue_recipe_set', recipeEnvelope)
  assert.equal(retry.ok, false)
  assert.equal(retry.replayed, true)
  assert.equal(retry.error.code, 'ENTITLEMENT_DENIED')
  await assert.rejects(() => h.query('menu.combos', {}), /inventory_advanced/i)
  assert.ok(shiftId)
})
