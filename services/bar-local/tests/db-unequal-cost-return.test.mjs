import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHarness, sha256Json } from './harness.mjs'

async function seedChart(h) {
  await h.migrator.query(
    `INSERT INTO bar_local.accounting_accounts (code, name, type) VALUES
       ('1000','Cash','asset'), ('1200','Inventory','asset'),
       ('4000','Sales revenue','revenue'), ('5000','Cost of Goods Sold','expense')
     ON CONFLICT (code) DO NOTHING`
  )
}

async function makeProduct(h, sku, price) {
  const result = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
    sku, name: sku, price, tax_rate: '0', track_stock: true
  }))
  assert.equal(result.ok, true, JSON.stringify(result.error))
  return result.result.product_id
}

async function receive(h, productId, quantity, unitCost, ref) {
  const result = await h.call('cmd_stock_receive', h.envelope('stock.receive', {
    product_id: productId, quantity, unit_cost: unitCost, supplier_ref: ref
  }))
  assert.equal(result.ok, true, JSON.stringify(result.error))
}

async function journalLinesFor(h, sourceType, sourceId) {
  const entries = (await h.migrator.query(
    `SELECT id FROM bar_local.journal_entries WHERE source_type = $1 AND source_id = $2`, [sourceType, sourceId]
  )).rows
  assert.equal(entries.length, 1, `expected one ${sourceType} journal for ${sourceId}`)
  const lines = (await h.migrator.query(
    `SELECT account_code, sum(debit)::text AS debit, sum(credit)::text AS credit
       FROM bar_local.journal_lines WHERE entry_id = $1 GROUP BY account_code ORDER BY account_code`, [entries[0].id]
  )).rows
  return Object.fromEntries(lines.map((row) => [row.account_code, [row.debit, row.credit]]))
}

async function doReturn(h, saleId, lineId, disposition = 'restock') {
  const payload = { sale_id: saleId, lines: [{ sale_line_id: lineId, quantity: '1' }], reason: 'Unequal-cost return check', disposition }
  const hash = sha256Json(payload)
  const approval = await h.approve('pos.void', hash, { targetType: 'sale', targetId: saleId })
  const envelope = h.envelope('sale.return', { ...payload, approval_id: approval })
  const result = await h.call('cmd_sale_return', envelope, { hash, approvalHash: hash })
  return { result, envelope, hash }
}

test('unequal-cost restock return reverses original lot cost, not a gross ratio (F12)', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_growth_multi_outlet', 'bar_accounting_workforce'] })
  await seedChart(h)
  const productA = await makeProduct(h, 'UNEQUAL-A', '25.00')
  const productB = await makeProduct(h, 'UNEQUAL-B', '25.00')
  await receive(h, productA, '1.000000', '2.0000', 'UNEQUAL-A-RECEIPT')
  await receive(h, productB, '1.000000', '18.0000', 'UNEQUAL-B-RECEIPT')
  const shiftId = await h.openShift('0.00')

  const sale = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: shiftId,
    items: [
      { product_id: productA, quantity: '1' },
      { product_id: productB, quantity: '1' }
    ],
    tenders: [{ method: 'cash', amount: '50.00', tendered: '50.00' }]
  }))
  assert.equal(sale.ok, true, JSON.stringify(sale.error))
  const saleId = sale.result.receipt.sale_id
  assert.deepEqual(await journalLinesFor(h, 'sale', saleId), {
    '1000': ['50.00', '0.00'],
    '1200': ['0.00', '20.00'],
    '4000': ['0.00', '50.00'],
    '5000': ['20.00', '0.00']
  })

  const lineFor = async (productId) => (await h.migrator.query(
    `SELECT id FROM bar_local.sale_lines WHERE sale_id = $1 AND product_id = $2`, [saleId, productId]
  )).rows[0].id
  const stockQty = async (productId) => Number((await h.query('stock.list')).data.find((row) => row.product_id === productId)?.quantity)
  assert.equal(await stockQty(productA), 0)
  assert.equal(await stockQty(productB), 0)

  // Return A (cost P2): refund P25, revenue reversal P25, inventory debit
  // P2, COGS credit P2 — NOT the gross-ratio P10.
  const returnA = await doReturn(h, saleId, await lineFor(productA))
  assert.equal(returnA.result.ok, true, JSON.stringify(returnA.result.error))
  assert.equal(Number(returnA.result.result.total), -25)
  const returnAId = returnA.result.result.sale_id
  assert.deepEqual(await journalLinesFor(h, 'sale.return', returnAId), {
    '1000': ['0.00', '25.00'],
    '1200': ['2.00', '0.00'],
    '4000': ['25.00', '0.00'],
    '5000': ['0.00', '2.00']
  })
  assert.equal(await stockQty(productA), 1)
  assert.equal(await stockQty(productB), 0)

  // Exact replay: same envelope, zero additional effects.
  const replay = await h.call('cmd_sale_return', returnA.envelope, { hash: returnA.hash, approvalHash: returnA.hash })
  assert.equal(replay.ok, true, JSON.stringify(replay.error))
  assert.equal(replay.replayed, true)
  assert.equal(Number((await h.migrator.query(
    `SELECT count(*)::int AS n FROM bar_local.journal_entries WHERE source_type = 'sale.return' AND source_id = $1`, [returnAId]
  )).rows[0].n), 1)
  assert.equal(await stockQty(productA), 1)

  // Return B (cost P18) restock: ends at zero net sale and zero net COGS.
  const returnB = await doReturn(h, saleId, await lineFor(productB))
  assert.equal(returnB.result.ok, true, JSON.stringify(returnB.result.error))
  assert.deepEqual(await journalLinesFor(h, 'sale.return', returnB.result.result.sale_id), {
    '1000': ['0.00', '25.00'],
    '1200': ['18.00', '0.00'],
    '4000': ['25.00', '0.00'],
    '5000': ['0.00', '18.00']
  })
  assert.equal(await stockQty(productA), 1)
  assert.equal(await stockQty(productB), 1)
})

test('waste disposition return never manufactures inventory (F12)', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_growth_multi_outlet', 'bar_accounting_workforce'] })
  await seedChart(h)
  const productC = await makeProduct(h, 'UNEQUAL-C', '25.00')
  await receive(h, productC, '1.000000', '5.0000', 'UNEQUAL-C-RECEIPT')
  const shiftId = await h.openShift('0.00')
  const sale = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: shiftId,
    items: [{ product_id: productC, quantity: '1' }],
    tenders: [{ method: 'cash', amount: '25.00', tendered: '25.00' }]
  }))
  assert.equal(sale.ok, true, JSON.stringify(sale.error))
  const saleId = sale.result.receipt.sale_id
  const lineId = (await h.migrator.query(
    `SELECT id FROM bar_local.sale_lines WHERE sale_id = $1 AND product_id = $2`, [saleId, productC]
  )).rows[0].id

  const returned = await doReturn(h, saleId, lineId, 'waste')
  assert.equal(returned.result.ok, true, JSON.stringify(returned.result.error))
  assert.equal(Number(returned.result.result.total), -25)
  const lines = await journalLinesFor(h, 'sale.return', returned.result.result.sale_id)
  assert.equal(lines['1200']?.[0] ?? '0.00', '0.00', 'waste must not debit inventory')
  const stock = await h.query('stock.list')
  assert.equal(Number(stock.data.find((row) => row.product_id === productC)?.quantity), 0)
})

test('F12 pin: partial lot allocation yields no COGS amount (0244) — never estimated', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_growth_multi_outlet', 'bar_accounting_workforce'] })
  await seedChart(h)
  const productPartial = await makeProduct(h, 'PARTIAL-ALLOC', '20.00')
  const productFull = await makeProduct(h, 'FULL-ALLOC', '20.00')
  await receive(h, productPartial, '1.000000', '4.0000', 'PARTIAL-ALLOC-RECEIPT')
  await receive(h, productFull, '1.000000', '6.0000', 'FULL-ALLOC-RECEIPT')
  const shiftId = await h.openShift('0.00')

  // The normal sale path cannot oversell into a partial allocation: the
  // verified quote refuses before payment when available stock is short.
  const oversell = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: shiftId,
    items: [{ product_id: productPartial, quantity: '2' }],
    tenders: [{ method: 'cash', amount: '40.00', tendered: '40.00' }]
  }))
  assert.equal(oversell.ok, false, 'overselling lot-backed stock must refuse before posting')

  // The 0244 fallback branch itself, exercised with movement-level evidence
  // (the same shape legacy/pre-lot movements can leave behind): a depletion
  // movement with lot allocations covering only part of its delta and no
  // stamped unit_cost must produce NULL — the writer then omits the COGS
  // pair rather than estimating P4 (allocated only) or P8 (full delta).
  const fabricate = async (productId, delta, receiptNumber) => {
    const operationId = randomUUID()
    const saleId = (await h.migrator.query(
      `INSERT INTO bar_local.sales (business_id, outlet_id, shift_id, device_id, actor_staff_id,
         receipt_number, receipt_series, business_date, subtotal, tax, total, operation_id)
       VALUES ($1,$2,$3,$4,$5,$6,'TEST',bar_local.current_business_date(),40,0,40,$7) RETURNING id`,
      [h.businessId, h.outletId, shiftId, h.deviceId, h.ownerStaffId, receiptNumber, operationId]
    )).rows[0].id
    // The lot trigger is AFTER INSERT only and refuses under-allocated
    // depletions, so fabricate legacy partial evidence by inserting the
    // covered quantity first (trigger allocates it), then widening delta.
    const insertDelta = Number(delta) < -1 ? -1 : delta
    await h.migrator.query(
      `INSERT INTO bar_local.stock_movements (business_id, outlet_id, product_id, delta, reason, operation_id, business_date, reference)
       VALUES ($1,$2,$3,$4,'sale.depletion',$5,bar_local.current_business_date(),'f12-fixture')`,
      [h.businessId, h.outletId, productId, insertDelta, operationId]
    )
    if (Number(delta) !== Number(insertDelta)) {
      await h.migrator.query(
        'UPDATE bar_local.stock_movements SET delta = $2 WHERE operation_id = $1 AND reason = $3',
        [operationId, delta, 'sale.depletion']
      )
    }
    return { saleId, operationId }
  }
  const partial = await fabricate(productPartial, -2, 990001)
  const evidence = (await h.migrator.query(
    `SELECT m.delta::text AS delta, m.unit_cost::text AS unit_cost,
            COALESCE((SELECT sum(-e.delta_quantity) FROM bar_local.stock_lot_events e
                       WHERE e.stock_movement_id = m.id AND e.event_kind = 'allocate'), 0)::text AS allocated
       FROM bar_local.stock_movements m
      WHERE m.operation_id = $1 AND m.reason = 'sale.depletion'`,
    [partial.operationId]
  )).rows
  assert.equal(evidence.length, 1)
  assert.equal(evidence[0].delta, '-2.000000')
  assert.equal(evidence[0].allocated, '1.000000')
  assert.equal(evidence[0].unit_cost, null)
  const partialCost = (await h.migrator.query(
    `SELECT bar_local.sale_source_cogs_amount($1,$2)::text AS cost`, [partial.saleId, partial.operationId]
  )).rows[0].cost
  assert.equal(partialCost, null, 'partial allocation without a stamped cost must yield NULL (pair omitted, never estimated)')

  // Control: a fully allocated depletion returns the exact lot cost.
  const full = await fabricate(productFull, -1, 990002)
  const fullCost = (await h.migrator.query(
    `SELECT bar_local.sale_source_cogs_amount($1,$2)::text AS cost`, [full.saleId, full.operationId]
  )).rows[0].cost
  assert.equal(Number(fullCost), 6)

  // Explicit-path adoption cannot back-fill the omitted pair either: it
  // adopts the automatic journal verbatim (proven in db-pos-order-adoption),
  // so no COGS is manufactured after the fact for incomplete lot evidence.
})
