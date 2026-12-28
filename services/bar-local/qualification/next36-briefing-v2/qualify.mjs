import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHarness, sha256Json, sha256Text } from '../../tests/harness.mjs'
import { projectPublishedBriefing } from '../../dist/ownerBriefingProjection.js'
import { parsePublishedBriefing } from '../../../../manager-pwa/src/lib/publishedBriefing.js'

// Only import via a guarded disposable DB test entry. The normal migration
// chain installs 0298. This test never installs or modifies schema functions.
test('v2 publishes scoped posted accounting evidence and preserves v1 and replay', async t => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'] })
  const migration = await readFile(new URL('../../db/migrations/0298_published_briefing_accounting.sql', import.meta.url), 'utf8')
  const applied = await h.migrator.query('SELECT checksum FROM bar_local.schema_migrations WHERE version=$1',
    ['0298_published_briefing_accounting.sql'])
  assert.equal(applied.rowCount, 1)
  assert.equal(applied.rows[0].checksum, sha256Text(migration))
  await h.migrator.query("UPDATE bar_local.settings SET version=2 WHERE key IN ('currency','timezone')")
  await h.migrator.query('UPDATE bar_local.cloud_sync_config SET enabled=true,business_id=$1 WHERE singleton', [h.businessId])
  await h.migrator.query("INSERT INTO bar_local.accounting_accounts(code,name,type) VALUES ('1000','Cash','asset'),('1200','Inventory','asset'),('4000','Sales','revenue'),('5000','COGS','expense'),('5100','Utilities','expense')")
  const day = (await h.migrator.query('SELECT (bar_local.current_business_date()-1)::text AS day')).rows[0].day
  const product = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
    sku: 'V2-ITEM', name: 'Synthetic item', category: 'Stock', price: '10.00', tax_rate: '0', track_stock: true
  }))
  assert.equal(product.ok, true, JSON.stringify(product.error))
  const productId = product.result.product_id
  const stock = await h.call('cmd_stock_receive', h.envelope('stock.receive', {
    product_id: productId, quantity: '2', unit_cost: '3.0000', lot_code: 'V2-LOT'
  }))
  assert.equal(stock.ok, true, JSON.stringify(stock.error))
  const shift = await h.openShift('0.00')
  const sale = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: shift, items: [{ product_id: productId, quantity: '2' }],
    tenders: [{ method: 'cash', amount: '20.00', tendered: '20.00' }]
  }))
  assert.equal(sale.ok, true, JSON.stringify(sale.error))
  const saleId = sale.result.receipt?.sale_id ?? sale.result.sale_id
  // Backdate only this isolated fixture's source and journal together.
  await h.migrator.query('UPDATE bar_local.sales SET business_date=$1 WHERE id=$2', [day, saleId])
  await h.migrator.query("UPDATE bar_local.journal_entries SET entry_date=$1,period=to_char($1::date,'YYYY-MM') WHERE source_id=$2", [day, saleId])
  await h.migrator.query('UPDATE bar_local.source_gl_postings SET business_date=$1 WHERE source_id=$2', [day, saleId])
  const expense = await h.call('cmd_expense_create', h.envelope('expense.create', {
    expense_date: day, category: 'Utilities', description: 'Synthetic utilities', amount: '7.00',
    expense_account_code: '5100', payment_account_code: '1000'
  }))
  assert.equal(expense.ok, true, JSON.stringify(expense.error))
  const voidEnv = h.envelope('expense.void', { expense_id: expense.result.expense_id, expected_version: 1, reason: 'Synthetic reversal' })
  const voidHash = sha256Json(voidEnv.payload)
  voidEnv.payload.approval_id = await h.approve('accounting.approve', voidHash, { approverStaffId: h.ownerStaffId, targetType: 'expense' })
  const voided = await h.callWith(h.runtime, 'cmd_expense_void', voidEnv, { tokenHash: h.managerTokenHash, approvalHash: voidHash })
  assert.equal(voided.ok, true, JSON.stringify(voided.error))
  const base = { business_date: day, comparison_dates: [], consent: true }
  const noConsent = await h.call('cmd_briefing_publish', h.envelope('briefing.publish', { ...base, calculation_version: 2 }))
  assert.equal(noConsent.ok, false)
  await assert.rejects(h.call('cmd_briefing_publish', h.envelope('briefing.publish', { ...base, calculation_version: 2, accounting_consent: true }), { tokenHash: h.managerTokenHash }))
  const v1 = await h.call('cmd_briefing_publish', h.envelope('briefing.publish', { ...base, calculation_version: 1 }))
  assert.equal(v1.ok, true, JSON.stringify(v1.error))
  const env = h.envelope('briefing.publish', { ...base, calculation_version: 2, accounting_consent: true })
  const published = await h.call('cmd_briefing_publish', env)
  assert.equal(published.ok, true, JSON.stringify(published.error))
  assert.equal((await h.call('cmd_briefing_publish', env)).replayed, true)
  const snapshot = (await h.query('briefing.snapshot', { business_date: day })).data
  assert.equal(snapshot.version, 2)
  assert.equal(snapshot.revision, 2)
  assert.deepEqual(snapshot.expense, { expense_total_cents: 700, posted_document_count: 1 })
  assert.equal(snapshot.coverage.profit, true)
  assert.equal(snapshot.profit.revenue_cents, 2000)
  assert.equal(snapshot.profit.cost_of_goods_sold_cents, 600)
  assert.equal(snapshot.profit.gross_profit_cents, 1400)
  // Exercise the actual local receiver projection and phone parser against
  // the database-produced snapshot before considering this contract usable.
  const projected = projectPublishedBriefing(snapshot, {
    authorityId: h.authorityId, businessId: h.businessId, outletId: h.outletId, epoch: 1, date: day
  })
  assert.ok(projected)
  const phone = parsePublishedBriefing({ ok: true,
    bar: { key_id: 'synthetic-bar', business_id: h.businessId, outlet_id: h.outletId },
    period: { from: day, to: day }, snapshot: projected, received_at: snapshot.published_at })
  assert.deepEqual(phone?.snapshot, projected)
  const outbox = await h.migrator.query("SELECT payload->'snapshot' AS snapshot FROM bar_local.outbox WHERE operation_id=$1 AND event_type='briefing.published'", [env.operation_id])
  assert.equal(outbox.rowCount, 1)
  assert.deepEqual(outbox.rows[0].snapshot, snapshot)
  // A document mismatch must make expense coverage unavailable, without
  // altering the earlier publication or suppressing independent profit.
  await h.migrator.query('UPDATE bar_local.expenses SET amount=8 WHERE id=$1', [expense.result.expense_id])
  const changed = await h.call('cmd_briefing_publish', h.envelope('briefing.publish', { ...base, calculation_version: 2, accounting_consent: true }))
  assert.equal(changed.ok, true, JSON.stringify(changed.error))
  const next = (await h.query('briefing.snapshot', { business_date: day })).data
  assert.equal(next.coverage.expense, false)
  assert.deepEqual(next.expense, { expense_total_cents: null, posted_document_count: null })
  assert.equal(next.coverage.profit, true)
  assert.deepEqual(outbox.rows[0].snapshot, snapshot)
  // A broken cost posting must suppress profit independently as well.
  await h.migrator.query(`UPDATE bar_local.journal_lines SET debit=debit+1
    WHERE description='Cost of goods sold' AND entry_id IN
      (SELECT id FROM bar_local.journal_entries WHERE source_id=$1 AND source_type='sale')`, [saleId])
  const broken = await h.call('cmd_briefing_publish', h.envelope('briefing.publish', { ...base, calculation_version: 2, accounting_consent: true }))
  assert.equal(broken.ok, true, JSON.stringify(broken.error))
  const unavailable = (await h.query('briefing.snapshot', { business_date: day })).data
  assert.equal(unavailable.coverage.profit, false)
  assert.equal(unavailable.coverage.product_profit, false)
  assert.deepEqual(unavailable.profit, { revenue_cents: null, cost_of_goods_sold_cents: null, gross_profit_cents: null, products: [] })
  assert.ok(projectPublishedBriefing(unavailable, {
    authorityId: h.authorityId, businessId: h.businessId, outletId: h.outletId, epoch: 1, date: day
  }))
})
