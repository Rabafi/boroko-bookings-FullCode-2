import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, sha256Json } from './harness.mjs'

test('explicit POS order post adopts the automatic sale journal without a second event (F01)', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_growth_multi_outlet', 'bar_accounting_workforce'] })
  await h.migrator.query(
    `INSERT INTO bar_local.accounting_accounts (code, name, type) VALUES
       ('1000','Cash','asset'), ('2100','Tax payable','liability'), ('4000','Sales revenue','revenue')`
  )
  const shiftId = await h.openShift('0.00')
  const product = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
    sku: 'ADOPT-1', name: 'Adopt item', price: '25.00', tax_rate: '0', track_stock: false
  }))
  assert.equal(product.ok, true, JSON.stringify(product.error))
  const productId = product.result.product_id

  const sale = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: shiftId,
    items: [{ product_id: productId, quantity: '1' }],
    tenders: [{ method: 'cash', amount: '25.00', tendered: '25.00' }]
  }))
  assert.equal(sale.ok, true, JSON.stringify(sale.error))
  const saleId = sale.result.receipt.sale_id

  const journalsForSale = async () => (await h.migrator.query(
    `SELECT je.id, je.source_type, je.source_id FROM bar_local.journal_entries je
      WHERE je.business_id = $1 AND je.source_id = $2`, [h.businessId, saleId]
  )).rows
  const lineTotals = async () => (await h.migrator.query(
    `SELECT jl.account_code, sum(jl.debit)::text AS debit, sum(jl.credit)::text AS credit
       FROM bar_local.journal_lines jl
       JOIN bar_local.journal_entries je ON je.id = jl.entry_id
      WHERE je.business_id = $1 AND je.source_id = $2
      GROUP BY jl.account_code ORDER BY jl.account_code`, [h.businessId, saleId]
  )).rows

  const before = await journalsForSale()
  assert.equal(before.length, 1, 'automatic posting created exactly one journal')
  const autoJournalId = before[0].id
  assert.deepEqual((await lineTotals()).map((r) => [r.account_code, r.debit, r.credit]), [
    ['1000', '25.00', '0.00'], ['4000', '0.00', '25.00']
  ])

  const explicitPost = async () => {
    const payload = { sale_id: saleId }
    const hash = sha256Json(payload)
    const envelope = h.envelope('accounting.pos_order.post', { ...payload, approval_id: await h.approve('accounting.approve', hash) })
    return h.call('cmd_accounting_pos_order_post', envelope, { approvalHash: hash })
  }

  // First explicit post: adopts the existing journal, creates nothing new.
  const first = await explicitPost()
  const afterFirst = await journalsForSale()
  assert.equal(afterFirst.length, 1, `explicit post must not create a second journal (got ${JSON.stringify(first)})`)
  assert.equal(afterFirst[0].id, autoJournalId)
  assert.deepEqual((await lineTotals()).map((r) => [r.account_code, r.debit, r.credit]), [
    ['1000', '25.00', '0.00'], ['4000', '0.00', '25.00']
  ], 'cash/revenue still move exactly P25 once')
  const sourceLinks = Number((await h.migrator.query(
    'SELECT count(*)::int AS n FROM bar_local.source_gl_postings WHERE source_type = $1 AND source_id = $2', ['sale', saleId]
  )).rows[0].n)
  assert.equal(sourceLinks, 1)
  // Adoption may add a pos_order_postings LINK to the same journal (0225
  // unified identity) — but never a second journal or different amounts.
  const posLinks = (await h.migrator.query(
    'SELECT journal_entry_id FROM bar_local.pos_order_postings WHERE sale_id = $1', [saleId]
  )).rows
  assert.ok(posLinks.length <= 1, 'at most one explicit-posting identity')
  assert.ok(posLinks.every((row) => row.journal_entry_id === autoJournalId), 'explicit link must reference the automatic journal')

  // Repeat with a fresh operation + approval: still exactly one journal.
  const second = await explicitPost()
  assert.equal((await journalsForSale()).length, 1, `repeated explicit post must stay singular (got ${JSON.stringify(second)})`)
  assert.equal((await journalsForSale())[0].id, autoJournalId)
})

test('F01 race: concurrent explicit posts of one sale still adopt exactly one journal', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_growth_multi_outlet', 'bar_accounting_workforce'] })
  await h.migrator.query(
    `INSERT INTO bar_local.accounting_accounts (code, name, type) VALUES
       ('1000','Cash','asset'), ('2100','Tax payable','liability'), ('4000','Sales revenue','revenue')`
  )
  const shiftId = await h.openShift('0.00')
  const product = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
    sku: 'ADOPT-RACE-1', name: 'Adopt race item', price: '25.00', tax_rate: '0', track_stock: false
  }))
  assert.equal(product.ok, true, JSON.stringify(product.error))
  const sale = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: shiftId,
    items: [{ product_id: product.result.product_id, quantity: '1' }],
    tenders: [{ method: 'cash', amount: '25.00', tendered: '25.00' }]
  }))
  assert.equal(sale.ok, true, JSON.stringify(sale.error))
  const saleId = sale.result.receipt.sale_id

  const attempt = async () => {
    const payload = { sale_id: saleId }
    const hash = sha256Json(payload)
    const envelope = h.envelope('accounting.pos_order.post', { ...payload, approval_id: await h.approve('accounting.approve', hash) })
    return { envelope, hash }
  }
  const [first, second] = [await attempt(), await attempt()]
  const clientA = await h.newRuntimeClient()
  const clientB = await h.newRuntimeClient()
  const results = await Promise.all([
    h.callWith(clientA, 'cmd_accounting_pos_order_post', first.envelope, { approvalHash: first.hash }),
    h.callWith(clientB, 'cmd_accounting_pos_order_post', second.envelope, { approvalHash: second.hash })
  ])
  assert.ok(results.every((result) => result.ok), `both racers adopt (got ${JSON.stringify(results)})`)
  const journals = (await h.migrator.query(
    `SELECT id FROM bar_local.journal_entries WHERE business_id = $1 AND source_id = $2`, [h.businessId, saleId]
  )).rows
  assert.equal(journals.length, 1, 'concurrent explicit posts must not create a second journal')
  const totals = (await h.migrator.query(
    `SELECT jl.account_code, sum(jl.debit)::text AS debit, sum(jl.credit)::text AS credit
       FROM bar_local.journal_lines jl
       JOIN bar_local.journal_entries je ON je.id = jl.entry_id
      WHERE je.business_id = $1 AND je.source_id = $2
      GROUP BY jl.account_code ORDER BY jl.account_code`, [h.businessId, saleId]
  )).rows
  assert.deepEqual(totals.map((r) => [r.account_code, r.debit, r.credit]), [
    ['1000', '25.00', '0.00'], ['4000', '0.00', '25.00']
  ], 'cash/revenue still move exactly P25 once under the race')
  const sourceLinks = Number((await h.migrator.query(
    'SELECT count(*)::int AS n FROM bar_local.source_gl_postings WHERE source_type = $1 AND source_id = $2', ['sale', saleId]
  )).rows[0].n)
  assert.equal(sourceLinks, 1)
})
