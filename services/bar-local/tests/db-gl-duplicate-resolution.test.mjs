import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHarness, sha256Json } from './harness.mjs'
import { postManualFixture } from './manualJournalFixture.mjs'

test('duplicate sale GL journals block close until a verified offset resolution (F01)', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_growth_multi_outlet', 'bar_accounting_workforce'] })
  await h.migrator.query(
    `INSERT INTO bar_local.accounting_accounts (code, name, type) VALUES
       ('1000','Cash','asset'), ('2100','Tax payable','liability'), ('4000','Sales revenue','revenue')`
  )
  const date = (await h.migrator.query(`SELECT to_char(bar_local.current_business_date(), 'YYYY-MM-DD') AS d`)).rows[0].d
  const period = date.slice(0, 7)
  const shiftId = await h.openShift('0.00')
  const product = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
    sku: 'DUP-RES-1', name: 'Duplicate item', price: '25.00', tax_rate: '0', track_stock: false
  }))
  assert.equal(product.ok, true, JSON.stringify(product.error))
  const sale = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: shiftId,
    items: [{ product_id: product.result.product_id, quantity: '1' }],
    tenders: [{ method: 'cash', amount: '25.00', tendered: '25.00' }]
  }))
  assert.equal(sale.ok, true, JSON.stringify(sale.error))
  const saleId = sale.result.receipt.sale_id
  const autoJournalId = (await h.migrator.query(
    `SELECT id FROM bar_local.journal_entries WHERE source_type = 'sale' AND source_id = $1`, [saleId]
  )).rows[0].id

  // Simulate a pre-0225 duplicate: a second balanced pos.sale journal for
  // the same sale (the original F01 anomaly).
  const fakeDuplicate = async () => {
    const operationId = randomUUID()
    await h.migrator.query(
      `INSERT INTO bar_local.operations (operation_id, authority_id, authority_epoch, business_id, outlet_id, device_id, actor_staff_id, command, payload_hash, payload, status)
       VALUES ($1, $2, 1, $3, $4, $5, $6, 'accounting.journal.post', $7, '{}'::jsonb, 'committed')`,
      [operationId, h.authorityId, h.businessId, h.outletId, h.deviceId, h.ownerStaffId, sha256Json({ fixture: 'duplicate-sale-gl' })]
    )
    const inserted = await h.migrator.query(
      `INSERT INTO bar_local.journal_entries (business_id, entry_date, period, memo, source_type, source_id, operation_id)
       VALUES ($1, $2::date, $3, 'Legacy duplicate posting', 'pos.sale', $4, $5) RETURNING id`,
      [h.businessId, date, period, saleId, operationId]
    )
    const dupId = inserted.rows[0].id
    await h.migrator.query(
      `INSERT INTO bar_local.journal_lines (entry_id, account_code, debit, credit) VALUES
         ($1, '1000', 25.00, 0), ($1, '4000', 0, 25.00)`, [dupId]
    )
    return dupId
  }
  const dupId = await fakeDuplicate()

  const prepare = async () => {
    const prepared = await h.call('cmd_period_close_parity', h.envelope('accounting.period_close.prepare', { period }))
    assert.equal(prepared.ok, true, JSON.stringify(prepared.error))
    return prepared.result
  }
  let assessment = await prepare()
  assert.equal(assessment.ready, false, JSON.stringify(assessment))
  assert.ok(assessment.checklist.blockers.includes('duplicate_sale_gl_postings'), JSON.stringify(assessment.checklist.blockers))
  assert.equal(assessment.checklist.checks.find((check) => check.key === 'no_duplicate_sale_gl_postings').ok, false)

  // Compensating approved manual journal that exactly offsets one duplicate.
  const compensating = await postManualFixture(h, h.envelope('accounting.journal.post', {
    entry_date: date,
    memo: 'Offset duplicate sale GL posting',
    source_type: 'manual.test',
    lines: [
      { account_code: '4000', debit: '25.00', credit: '0.00', description: 'Reverse duplicate revenue' },
      { account_code: '1000', debit: '0.00', credit: '25.00', description: 'Reverse duplicate cash' }
    ]
  }))
  assert.equal(compensating.ok, true, JSON.stringify(compensating.error))
  const compId = (await h.migrator.query(
    `SELECT id, source_type FROM bar_local.journal_entries WHERE source_type = 'manual.approved' ORDER BY created_at DESC LIMIT 1`
  )).rows[0].id

  const resolve = async (compensatingId) => {
    const payload = { sale_id: saleId, compensating_journal_entry_id: compensatingId }
    const hash = sha256Json(payload)
    const envelope = h.envelope('accounting.gl_duplicate.resolve', { ...payload, approval_id: await h.approve('accounting.approve', hash) })
    return h.call('cmd_accounting_gl_duplicate_resolve', envelope, { approvalHash: hash })
  }

  // Wrong compensating entry (the automatic journal itself) refuses and
  // records the refusal; the blocker remains.
  const wrong = await resolve(autoJournalId)
  assert.equal(wrong.ok, false, JSON.stringify(wrong))
  assert.equal((await prepare()).ready, false)

  // Correct resolution clears the blocker.
  const resolved = await resolve(compId)
  assert.equal(resolved.ok, true, JSON.stringify(resolved.error))
  assert.deepEqual([...resolved.result.journal_entry_ids].sort(), [autoJournalId, dupId].sort())
  assert.equal(resolved.result.compensating_journal_entry_id, compId)
  assessment = await prepare()
  assert.equal(assessment.ready, true, JSON.stringify(assessment.checklist))
  assert.equal(assessment.checklist.checks.find((check) => check.key === 'no_duplicate_sale_gl_postings').ok, true)

  // Repeating the same resolution is a stable no-op (same resolution id).
  const again = await resolve(compId)
  assert.equal(again.ok, true, JSON.stringify(again.error))
  assert.equal(again.result.id, resolved.result.id)
  assert.equal(Number((await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.gl_duplicate_resolutions')).rows[0].n), 1)

  // A new anomaly (third journal for the sale) invalidates the resolution.
  await fakeDuplicate()
  assessment = await prepare()
  assert.equal(assessment.ready, false, JSON.stringify(assessment.checklist.blockers))
  assert.ok(assessment.checklist.blockers.includes('duplicate_sale_gl_postings'))
})
