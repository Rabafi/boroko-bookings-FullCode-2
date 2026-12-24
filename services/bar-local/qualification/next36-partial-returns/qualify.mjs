import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHarness, sha256Json } from '../../tests/harness.mjs'

// Run through the guarded isolated runner only. The harness verifies the
// disposable cluster identity before applying the candidate.
test('cumulative lot cost and concurrent partial returns reconcile', async t => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'] })
  await h.migrator.query(await readFile(new URL('./candidate.sql', import.meta.url), 'utf8'))
  for (const file of ['post-close-trigger.sql', 'product-allocation.sql', 'product-evidence.sql']) {
    await h.migrator.query(await readFile(new URL('./' + file, import.meta.url), 'utf8'))
  }
  await h.migrator.query("INSERT INTO bar_local.accounting_accounts(code,name,type) VALUES ('1000','Cash','asset'),('1200','Inventory','asset'),('4000','Sales','revenue'),('5000','COGS','expense')")
  const shift = await h.openShift('0.00')
  async function sale(sku, lots, qty) {
    const p = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
      sku, name: sku, category: 'Stock', price: '1.00', tax_rate: '0', track_stock: true }))
    assert.equal(p.ok, true, JSON.stringify(p.error))
    const product = p.result.product_id
    for (const [quantity, cost, code] of lots) {
      const r = await h.call('cmd_stock_receive', h.envelope('stock.receive', {
        product_id: product, quantity, unit_cost: cost, lot_code: code }))
      assert.equal(r.ok, true, JSON.stringify(r.error))
    }
    const committed = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
      shift_id: shift, items: [{ product_id: product, quantity: qty }],
      tenders: [{ method: 'cash', amount: `${qty}.00`, tendered: `${qty}.00` }] }))
    assert.equal(committed.ok, true, JSON.stringify(committed.error))
    const saleId = committed.result.receipt?.sale_id ?? committed.result.sale_id
    const line = (await h.migrator.query('SELECT id FROM bar_local.sale_lines WHERE sale_id=$1 AND product_id=$2', [saleId, product])).rows[0]
    return { saleId, lineId: line.id }
  }
  async function prepare(s, quantity) {
    const payload = { sale_id: s.saleId, lines: [{ sale_line_id: s.lineId, quantity }], reason: 'Qualification', disposition: 'restock' }
    const hash = sha256Json(payload)
    const approval = await h.approve('pos.void', hash, { targetType: 'sale', targetId: s.saleId })
    return { env: h.envelope('sale.return', { ...payload, approval_id: approval }), approvalHash: hash, hash }
  }
  const send = (client, p) => h.callWith(client, 'cmd_sale_return', p.env, { hash: p.hash, approvalHash: p.approvalHash })
  async function cost(saleId) {
    const r = await h.migrator.query(`SELECT coalesce(sum(l.debit-l.credit),0)::text AS cost
      FROM bar_local.journal_entries j JOIN bar_local.journal_lines l ON l.entry_id=j.id
      WHERE j.source_id=$1 AND l.description='Cost of goods sold'`, [saleId])
    return Math.round(Number(r.rows[0].cost) * 100)
  }
  // 3 × 0.3333 = 1.00 posted. Three 0.33 reversals would lose a cent.
  const fractional = await sale('ROUND-LOT', [['3', '0.3333', 'ROUND-LOT-1']], '3')
  assert.equal(await cost(fractional.saleId), 100)
  const reversals = []
  for (let i = 0; i < 3; i++) {
    const p = await prepare(fractional, '1')
    const r = await send(h.runtime, p)
    assert.equal(r.ok, true, JSON.stringify(r.error))
    reversals.push(await cost(r.result.receipt?.sale_id ?? r.result.sale_id))
    const replay = await send(h.runtime, p)
    assert.equal(replay.ok, true, JSON.stringify(replay.error))
    assert.equal(replay.replayed, true)
  }
  assert.deepEqual(reversals, [-33, -34, -33])
  assert.equal(reversals.reduce((a, b) => a + b, 0), -100)

  // Simulate a balanced but corrupt historical posting in this disposable
  // fixture. Neither underposting nor overposting may be shifted to a later
  // customer's return. Restore the fixture before proving the normal path.
  const corrupt = await sale('CORRUPT-PRIOR', [['3', '0.3333', 'CORRUPT-1']], '3')
  const first = await send(h.runtime, await prepare(corrupt, '1'))
  assert.equal(first.ok, true, JSON.stringify(first.error))
  const firstId = first.result.receipt?.sale_id ?? first.result.sale_id
  async function setPriorCost(amount) {
    const update = await h.migrator.query(`UPDATE bar_local.journal_lines l
      SET debit=CASE WHEN l.description='Inventory relieved' THEN $2::numeric ELSE 0 END,
          credit=CASE WHEN l.description='Cost of goods sold' THEN $2::numeric ELSE 0 END
      FROM bar_local.journal_entries j WHERE j.id=l.entry_id AND j.source_id=$1
        AND l.description IN ('Cost of goods sold','Inventory relieved')`, [firstId, amount])
    assert.equal(update.rowCount, 2)
  }
  for (const amount of ['0.08', '0.58']) {
    await setPriorCost(amount)
    const refused = await send(h.runtime, await prepare(corrupt, '1'))
    assert.equal(refused.ok, false, 'historical drift beyond one cent requires reconciliation')
    assert.equal(refused.error?.code, 'RETURN_COST_RECONCILIATION_REQUIRED')
    const quantity = (await h.migrator.query('SELECT returned_quantity::text AS qty FROM bar_local.sale_lines WHERE id=$1', [corrupt.lineId])).rows[0]
    assert.equal(Number(quantity.qty), 1, 'rejected correction must not consume quantity')
  }
  await setPriorCost('0.33')
  const repaired = await send(h.runtime, await prepare(corrupt, '1'))
  assert.equal(repaired.ok, true, JSON.stringify(repaired.error))
  assert.equal(await cost(repaired.result.receipt?.sale_id ?? repaired.result.sale_id), -34)

  const mixed = await sale('MIXED-LOT', [['1', '0.1100', 'MIXED-1'], ['2', '0.2200', 'MIXED-2']], '3')
  const a = await h.newRuntimeClient(), b = await h.newRuntimeClient()
  const [one, two] = await Promise.all([prepare(mixed, '2'), prepare(mixed, '2')])
  const results = await Promise.all([send(a, one), send(b, two)])
  assert.equal(results.filter(r => r.ok).length, 1, 'only one competing return may consume two of three units')
  const allocated = (await h.migrator.query('SELECT sum(quantity)::text AS qty FROM bar_local.sale_return_line_allocations WHERE original_sale_id=$1', [mixed.saleId])).rows[0]
  assert.equal(Number(allocated.qty), 2)
  const winner = results.find(r => r.ok)
  assert.equal(await cost(winner.result.receipt?.sale_id ?? winner.result.sale_id), -33)
  const final = await send(h.runtime, await prepare(mixed, '1'))
  assert.equal(final.ok, true, JSON.stringify(final.error))
  assert.equal(await cost(final.result.receipt?.sale_id ?? final.result.sale_id), -22)

  // A genuine zero-cost lot has no COGS pair in the original journal.
  const zero = await sale('ZERO-LOT', [['1', '0.0000', 'ZERO-1']], '1')
  const zeroReturn = await send(h.runtime, await prepare(zero, '1'))
  assert.equal(zeroReturn.ok, true, JSON.stringify(zeroReturn.error))
  assert.equal(await cost(zeroReturn.result.receipt?.sale_id ?? zeroReturn.result.sale_id), 0)

  // A missing current account mapping must not silently omit a nonzero pair.
  const mapped = await sale('MAPPING-LOT', [['1', '2.0000', 'MAPPING-1']], '1')
  await h.migrator.query("UPDATE bar_local.accounting_accounts SET active=false WHERE code='5000'")
  const refused = await send(h.runtime, await prepare(mapped, '1'))
  assert.equal(refused.ok, false, 'a nonzero reversal requires a live COGS account')
  assert.equal(refused.error?.code, 'RETURN_COST_RECONCILIATION_REQUIRED')
  const remaining = (await h.migrator.query('SELECT returned_quantity::text AS qty FROM bar_local.sale_lines WHERE id=$1', [mapped.lineId])).rows[0]
  assert.equal(Number(remaining.qty), 0, 'the refused return must not consume the original line')
  await h.migrator.query("UPDATE bar_local.accounting_accounts SET active=true WHERE code='5000'")
  const recovered = await send(h.runtime, await prepare(mapped, '1'))
  assert.equal(recovered.ok, true, JSON.stringify(recovered.error))
  assert.equal(await cost(recovered.result.receipt?.sale_id ?? recovered.result.sale_id), -200)
})

test('posted product cents reconcile through ordinary and post-close corrections', async t => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'],
    managerCapabilities: ['accounting.read', 'pos.void'] })
  for (const file of ['candidate.sql', 'post-close-trigger.sql', 'product-allocation.sql', 'product-evidence.sql']) {
    await h.migrator.query(await readFile(new URL('./' + file, import.meta.url), 'utf8'))
  }
  await h.migrator.query("INSERT INTO bar_local.accounting_accounts(code,name,type) VALUES ('1000','Cash','asset'),('1200','Inventory','asset'),('4000','Sales','revenue'),('5000','COGS','expense')")
  const products = []
  for (const sku of ['CENT-A', 'CENT-B']) {
    const p = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
      sku, name: sku, category: 'Stock', price: '1.00', tax_rate: '0', track_stock: true }))
    assert.equal(p.ok, true, JSON.stringify(p.error))
    products.push(p.result.product_id)
    const received = await h.call('cmd_stock_receive', h.envelope('stock.receive', {
      product_id: p.result.product_id, quantity: '3', unit_cost: '0.3300', lot_code: sku }))
    assert.equal(received.ok, true, JSON.stringify(received.error))
  }
  const shift = await h.openShift('0.00')
  const sale = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: shift, items: products.map(product_id => ({ product_id, quantity: '3' })),
    tenders: [{ method: 'cash', amount: '6.00', tendered: '6.00' }] }))
  assert.equal(sale.ok, true, JSON.stringify(sale.error))
  const saleId = sale.result.sale_id
  const lines = (await h.migrator.query(
    'SELECT id,product_id FROM bar_local.sale_lines WHERE sale_id=$1 ORDER BY product_id', [saleId])).rows
  const requested = lines.map(l => ({ sale_line_id: l.id, quantity: '1' }))
  const ordinary = { sale_id: saleId, lines: requested, reason: 'Before close', disposition: 'restock' }
  const ordinaryHash = sha256Json(ordinary)
  const returned = await h.call('cmd_sale_return', h.envelope('sale.return', {
    ...ordinary, approval_id: await h.approve('pos.void', ordinaryHash, { targetType: 'sale', targetId: saleId })
  }), { approvalHash: ordinaryHash })
  assert.equal(returned.ok, true, JSON.stringify(returned.error))
  const close = await h.call('cmd_shift_close', h.envelope('shift.close', { shift_id: shift, counted_cash: '4.00' }))
  assert.equal(close.ok, true, JSON.stringify(close.error))
  // The later correction refunds cash from the current drawer. Fund it so
  // this fixture reaches the cost-attribution path without bypassing the
  // independent drawer-sufficiency guard.
  await h.openShift('100.00')
  async function correct(kind, lines) {
    const payload = { sale_id: saleId, kind, ...(kind === 'return' ? { lines, disposition: 'restock' } : {}), reason: 'After close' }
    const hash = sha256Json(payload)
    const env = h.envelope('sale.correct_after_close', { ...payload, approval_id: await h.approve('pos.void', hash) })
    const result = await h.call('cmd_sale_correct_after_close', env, { approvalHash: hash })
    assert.equal(result.ok, true, JSON.stringify(result.error))
    const replay = await h.call('cmd_sale_correct_after_close', env, { approvalHash: hash })
    assert.equal(replay.ok, true, JSON.stringify(replay.error))
    assert.equal(replay.replayed, true)
    return result.result.sale_id
  }
  const after = await correct('return', requested)
  const voided = await correct('void')
  const journals = await h.query('accounting.journal_entries', { product_profit_evidence: true })
  for (const [id, cents] of [[saleId, 198], [returned.result.sale_id, -66], [after, -66], [voided, -66]]) {
    const journal = journals.data.find(j => j.source_id === id)
    assert.ok(journal, 'journal exists for ' + id)
    const evidence = journal.product_profit_evidence
    assert.ok(evidence, 'proven product evidence exists for ' + id)
    assert.equal(evidence.rows.length, 2)
    const costs = evidence.rows.map(row => Math.round(Number(row.cost) * 100))
    assert.equal(costs.reduce((a, b) => a + b, 0), cents, 'product costs reconcile to the posted journal')
    if (cents === -66) assert.deepEqual(costs, [-33, -33])
  }
  const linked = (await h.migrator.query(`SELECT count(*)::integer AS n FROM bar_local.stock_lot_events e
    JOIN bar_local.stock_movements m ON m.id=e.stock_movement_id JOIN bar_local.sales s ON s.operation_id=m.operation_id
    WHERE s.id=ANY($1::uuid[]) AND m.reason='sale.return.restock'
      AND e.event_kind IN ('return_restore','return_quarantine') AND e.linked_lot_id IS NOT NULL`, [[after, voided]])).rows[0]
  assert.equal(linked.n, 4, 'post-close returns and voids retain original lot links')
})

test('a rounded return cannot attribute more cost to a product than its original posted share', async t => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'] })
  for (const file of ['candidate.sql', 'post-close-trigger.sql', 'product-allocation.sql', 'product-evidence.sql']) {
    await h.migrator.query(await readFile(new URL('./' + file, import.meta.url), 'utf8'))
  }
  await h.migrator.query("INSERT INTO bar_local.accounting_accounts(code,name,type) VALUES ('1000','Cash','asset'),('1200','Inventory','asset'),('4000','Sales','revenue'),('5000','COGS','expense')")
  const products = []
  for (const sku of ['SUBCENT-A', 'SUBCENT-B']) {
    const product = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
      sku, name: sku, category: 'Stock', price: '1.00', tax_rate: '0', track_stock: true }))
    assert.equal(product.ok, true, JSON.stringify(product.error))
    products.push(product.result.product_id)
    const receipt = await h.call('cmd_stock_receive', h.envelope('stock.receive', {
      product_id: product.result.product_id, quantity: '1', unit_cost: '0.0140', lot_code: sku }))
    assert.equal(receipt.ok, true, JSON.stringify(receipt.error))
  }
  const shift = await h.openShift('0.00')
  const sold = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: shift, items: products.map(product_id => ({ product_id, quantity: '1' })),
    tenders: [{ method: 'cash', amount: '2.00', tendered: '2.00' }] }))
  assert.equal(sold.ok, true, JSON.stringify(sold.error))
  const saleId = sold.result.sale_id
  const lines = (await h.migrator.query('SELECT id,product_id FROM bar_local.sale_lines WHERE sale_id=$1 ORDER BY product_id', [saleId])).rows
  async function journal(id) {
    const result = await h.migrator.query('SELECT id FROM bar_local.journal_entries WHERE source_id=$1', [id])
    assert.equal(result.rowCount, 1)
    return result.rows[0].id
  }
  const original = await h.migrator.query('SELECT bar_local.posted_direct_product_profit_evidence($1,$2,$3) AS evidence',
    [h.businessId, h.outletId, await journal(saleId)])
  assert.deepEqual(original.rows[0].evidence.rows.map(r => Math.round(Number(r.cost) * 100)), [2, 1])
  const returnIds = []
  for (const line of lines) {
    const payload = { sale_id: saleId, lines: [{ sale_line_id: line.id, quantity: '1' }], reason: 'Sub-cent cap', disposition: 'restock' }
    const hash = sha256Json(payload)
    const approval = await h.approve('pos.void', hash, { targetType: 'sale', targetId: saleId })
    const returned = await h.call('cmd_sale_return', h.envelope('sale.return', { ...payload, approval_id: approval }), { approvalHash: hash })
    assert.equal(returned.ok, true, JSON.stringify(returned.error))
    returnIds.push(returned.result.sale_id)
  }
  // Global cumulative posting can assign two cents to the second return,
  // whose original product held only one cent. Suppress both breakdowns.
  for (const id of returnIds) {
    const result = await h.migrator.query('SELECT bar_local.posted_direct_return_product_profit_evidence($1,$2,$3) AS evidence',
      [h.businessId, h.outletId, await journal(id)])
    assert.equal(result.rows[0].evidence, null)
  }
})
