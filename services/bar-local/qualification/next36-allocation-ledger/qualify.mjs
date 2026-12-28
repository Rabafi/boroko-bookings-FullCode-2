import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHarness, sha256Json } from '../../tests/harness.mjs'

test('competing returns cannot over-allocate the candidate ledger', async t => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'] })
  await h.migrator.query(await readFile(new URL('./candidate.sql', import.meta.url), 'utf8'))
  await h.migrator.query("INSERT INTO bar_local.accounting_accounts(code,name,type) VALUES ('1000','Cash','asset'),('1200','Inventory','asset'),('4000','Sales','revenue'),('5000','COGS','expense')")
  const product = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
    sku: 'RACE-LEDGER', name: 'Race ledger', category: 'Stock', price: '1.00', tax_rate: '0', track_stock: true
  }))
  assert.equal(product.ok, true, JSON.stringify(product.error))
  const productId = product.result.product_id
  for (const [quantity, unit_cost, lot_code] of [['1', '0.3333', 'RACE-A'], ['2', '0.6667', 'RACE-B']]) {
    const received = await h.call('cmd_stock_receive', h.envelope('stock.receive', { product_id: productId, quantity, unit_cost, lot_code }))
    assert.equal(received.ok, true, JSON.stringify(received.error))
  }
  const shift = await h.openShift('0.00')
  const sold = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: shift, items: [{ product_id: productId, quantity: '3' }],
    tenders: [{ method: 'cash', amount: '3.00', tendered: '3.00' }]
  }))
  assert.equal(sold.ok, true, JSON.stringify(sold.error))
  const saleId = sold.result.receipt?.sale_id ?? sold.result.sale_id
  const line = (await h.migrator.query('SELECT id FROM bar_local.sale_lines WHERE sale_id=$1', [saleId])).rows[0]
  async function prepare(quantity) {
    const payload = { sale_id: saleId, lines: [{ sale_line_id: line.id, quantity }], reason: 'Concurrent qualification', disposition: 'restock' }
    const hash = sha256Json(payload)
    const approval_id = await h.approve('pos.void', hash, { targetType: 'sale', targetId: saleId })
    return { env: h.envelope('sale.return', { ...payload, approval_id }), hash }
  }
  const send = (client, p) => h.callWith(client, 'cmd_sale_return', p.env, { hash: p.hash, approvalHash: p.hash })
  const [a, b] = await Promise.all([h.newRuntimeClient(), h.newRuntimeClient()])
  const requests = await Promise.all([prepare('2'), prepare('2')])
  const results = await Promise.all([send(a, requests[0]), send(b, requests[1])])
  assert.equal(results.filter(r => r.ok).length, 1)
  const winnerIndex = results.findIndex(r => r.ok)
  const replay = await send(h.runtime, requests[winnerIndex])
  assert.equal(replay.ok, true, JSON.stringify(replay.error))
  assert.equal(replay.replayed, true)
  const before = (await h.migrator.query(`SELECT sum(quantity)::text AS qty FROM bar_local.next36_return_allocations
    WHERE source_event_id IN (SELECT source_event_id FROM bar_local.next36_source_allocations WHERE original_sale_id=$1)`, [saleId])).rows[0]
  assert.equal(Number(before.qty), 2, 'the loser and replay must not consume more lot quantity')
  const last = await send(h.runtime, await prepare('1'))
  assert.equal(last.ok, true, JSON.stringify(last.error))
  const ledger = (await h.migrator.query(`SELECT sum(a.quantity)::text AS qty,sum(a.cents)::text AS cents
    FROM bar_local.next36_return_allocations a JOIN bar_local.next36_source_allocations s ON s.source_event_id=a.source_event_id
    WHERE s.original_sale_id=$1`, [saleId])).rows[0]
  assert.equal(Number(ledger.qty), 3)
  assert.equal(Number(ledger.cents), 167)
  const posted = (await h.migrator.query(`SELECT sum(l.credit-l.debit)*100 AS cents
    FROM bar_local.journal_entries j JOIN bar_local.journal_lines l ON l.entry_id=j.id
    WHERE j.source_id IN (SELECT return_sale_id FROM bar_local.next36_return_allocations)
      AND l.description='Cost of goods sold'`)).rows[0]
  assert.equal(Number(posted.cents), 167)
})

// Candidate only. Run solely with the project's guarded disposable database
// harness after the 0296 baseline. Never apply to a customer database.
test('multi-product, multi-lot returns preserve posted cents and operation replay', async t => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'] })
  await h.migrator.query(await readFile(new URL('./candidate.sql', import.meta.url), 'utf8'))
  await h.migrator.query("INSERT INTO bar_local.accounting_accounts(code,name,type) VALUES ('1000','Cash','asset'),('1200','Inventory','asset'),('4000','Sales','revenue'),('5000','COGS','expense')")
  const products = []
  for (const [sku, lots] of [
    ['LEDGER-A', [['1', '0.3333'], ['2', '0.6667']]],
    ['LEDGER-B', [['2', '1.1111']]]
  ]) {
    const p = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
      sku, name: sku, category: 'Stock', price: '1.00', tax_rate: '0', track_stock: true
    }))
    assert.equal(p.ok, true, JSON.stringify(p.error))
    products.push(p.result.product_id)
    for (const [i, [quantity, unit_cost]] of lots.entries()) {
      const received = await h.call('cmd_stock_receive', h.envelope('stock.receive', {
        product_id: p.result.product_id, quantity, unit_cost, lot_code: `${sku}-${i}`
      }))
      assert.equal(received.ok, true, JSON.stringify(received.error))
    }
  }
  const shift = await h.openShift('0.00')
  const sold = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: shift,
    items: products.map((product_id, i) => ({ product_id, quantity: i === 0 ? '3' : '2' })),
    tenders: [{ method: 'cash', amount: '5.00', tendered: '5.00' }]
  }))
  assert.equal(sold.ok, true, JSON.stringify(sold.error))
  const saleId = sold.result.sale_id
  const rows = (await h.migrator.query('SELECT id,product_id FROM bar_local.sale_lines WHERE sale_id=$1', [saleId])).rows
  const lines = products.map(id => rows.find(r => r.product_id === id).id)
  async function cost(id) {
    const r = await h.migrator.query(`SELECT coalesce(sum(l.debit-l.credit),0)::text AS cost
      FROM bar_local.journal_entries j JOIN bar_local.journal_lines l ON l.entry_id=j.id
      WHERE j.source_id=$1 AND l.description='Cost of goods sold'`, [id])
    return Math.round(Number(r.rows[0].cost) * 100)
  }
  const originalCost = await cost(saleId)
  assert.equal(originalCost, 389)
  const returnIds = []
  for (const quantities of [['2', '1'], ['1', '1']]) {
    const payload = { sale_id: saleId, lines: lines.map((sale_line_id, i) => ({ sale_line_id, quantity: quantities[i] })), reason: 'Qualification', disposition: 'restock' }
    const hash = sha256Json(payload)
    const approval_id = await h.approve('pos.void', hash, { targetType: 'sale', targetId: saleId })
    const env = h.envelope('sale.return', { ...payload, approval_id })
    const send = () => h.callWith(h.runtime, 'cmd_sale_return', env, { hash, approvalHash: hash })
    const returned = await send()
    assert.equal(returned.ok, true, JSON.stringify(returned.error))
    returnIds.push(returned.result.receipt?.sale_id ?? returned.result.sale_id)
    const replay = await send()
    assert.equal(replay.ok, true, JSON.stringify(replay.error))
    assert.equal(replay.replayed, true)
  }
  assert.equal(await cost(saleId), originalCost, 'original posting remains unchanged')
  assert.equal((await Promise.all(returnIds.map(cost))).reduce((a, b) => a + b, 0), -originalCost)
  const ledger = (await h.migrator.query(`SELECT count(*)::integer AS n, sum(cents)::text AS cents
    FROM bar_local.next36_return_allocations WHERE return_sale_id=ANY($1::uuid[])`, [returnIds])).rows[0]
  assert.ok(ledger.n >= 3, 'source lot events remain distinguishable')
  assert.equal(BigInt(ledger.cents), BigInt(originalCost))
  const privilege = (await h.runtime.query("SELECT has_table_privilege(current_user,'bar_local.next36_return_allocations','INSERT') AS allowed")).rows[0]
  assert.equal(privilege.allowed, false)
  await assert.rejects(h.migrator.query('UPDATE bar_local.next36_return_allocations SET cents=cents'))
})

test('lot rounding cannot move a posted cent between products', async t => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'] })
  await h.migrator.query(await readFile(new URL('./candidate.sql', import.meta.url), 'utf8'))
  await h.migrator.query("INSERT INTO bar_local.accounting_accounts(code,name,type) VALUES ('1000','Cash','asset'),('1200','Inventory','asset'),('4000','Sales','revenue'),('5000','COGS','expense')")
  const products = []
  for (const [sku, lots] of [
    ['ROUND-A', [['1', '0.0060'], ['1', '0.0060']]],
    ['ROUND-B', [['1', '0.0090']]],
    ['ROUND-C', [['1', '0.0050']]]
  ]) {
    const product = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
      sku, name: sku, category: 'Stock', price: '1.00', tax_rate: '0', track_stock: true
    }))
    assert.equal(product.ok, true, JSON.stringify(product.error))
    products.push(product.result.product_id)
    for (const [i, [quantity, unit_cost]] of lots.entries()) {
      const receipt = await h.call('cmd_stock_receive', h.envelope('stock.receive', {
        product_id: product.result.product_id, quantity, unit_cost, lot_code: `${sku}-${i}`
      }))
      assert.equal(receipt.ok, true, JSON.stringify(receipt.error))
    }
  }
  const shift = await h.openShift('0.00')
  const sold = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: shift, items: products.map((product_id, i) => ({ product_id, quantity: i === 0 ? '2' : '1' })),
    tenders: [{ method: 'cash', amount: '4.00', tendered: '4.00' }]
  }))
  assert.equal(sold.ok, true, JSON.stringify(sold.error))
  const saleId = sold.result.receipt?.sale_id ?? sold.result.sale_id
  const lines = (await h.migrator.query('SELECT id,product_id FROM bar_local.sale_lines WHERE sale_id=$1', [saleId])).rows
  const payload = { sale_id: saleId, lines: products.map((id, i) => ({
    sale_line_id: lines.find(line => line.product_id === id).id, quantity: i === 0 ? '2' : '1'
  })), reason: 'Product rounding', disposition: 'restock' }
  const hash = sha256Json(payload)
  const approval_id = await h.approve('pos.void', hash, { targetType: 'sale', targetId: saleId })
  const env = h.envelope('sale.return', { ...payload, approval_id })
  const returned = await h.callWith(h.runtime, 'cmd_sale_return', env, { hash, approvalHash: hash })
  assert.equal(returned.ok, true, JSON.stringify(returned.error))
  const replay = await h.callWith(h.runtime, 'cmd_sale_return', env, { hash, approvalHash: hash })
  assert.equal(replay.ok, true, JSON.stringify(replay.error))
  assert.equal(replay.replayed, true)
  const shares = (await h.migrator.query(`SELECT l.product_id,sum(a.cents)::text AS cents
    FROM bar_local.next36_source_allocations a JOIN bar_local.sale_lines l ON l.id=a.original_line_id
    WHERE a.original_sale_id=$1 GROUP BY l.product_id`, [saleId])).rows
  // Raw product costs are 1.2, 0.9 and 0.5 cents. The posted 3 cents
  // belong to the products as 1, 1 and 1, despite A having two lots.
  assert.deepEqual(products.map(id => Number(shares.find(row => row.product_id === id)?.cents)), [1, 1, 1])
  const restored = (await h.migrator.query(`SELECT sum(cents)::text AS cents FROM bar_local.next36_return_allocations
    WHERE return_sale_id=$1`, [returned.result.receipt?.sale_id ?? returned.result.sale_id])).rows[0]
  assert.equal(Number(restored.cents), 3)
})
