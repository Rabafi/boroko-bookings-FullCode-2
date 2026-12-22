// NEXT-10 item 4: read-only live ledger reconciliation (0276).
// Clean data reconciles complete; seeded defects are detected exactly;
// bounded scans never present as complete; capability scope is enforced.
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHarness, sha256Json } from './harness.mjs'

async function seedOperation(h, { command = 'sale.return', outletId = h.outletId, payload = {} } = {}) {
  const operationId = randomUUID()
  await h.migrator.query(
    `WITH next_sequence AS (
       UPDATE bar_local.authority_counter SET commit_sequence = commit_sequence + 1
       WHERE singleton RETURNING commit_sequence
     )
     INSERT INTO bar_local.operations
       (operation_id, authority_id, authority_epoch, business_id, outlet_id, device_id, actor_staff_id, command, payload_hash, payload, status, commit_sequence)
     SELECT $1,$2,1,$3,$4,$5,$6,$7,$8,$9::jsonb,'committed',commit_sequence FROM next_sequence`,
    [operationId, h.authorityId, h.businessId, outletId, h.deviceId, h.ownerStaffId, command, sha256Json(payload), JSON.stringify(payload)])
  return operationId
}

async function seedJournal(h, { operationId, lines }) {
  const entry = await h.migrator.query(
    `INSERT INTO bar_local.journal_entries (business_id, entry_date, period, memo, source_type, operation_id)
     VALUES ($1,'2026-11-10','2026-11','recon fixture','test',$2) RETURNING id`,
    [h.businessId, operationId])
  for (const line of lines) {
    await h.migrator.query(
      `INSERT INTO bar_local.journal_lines (entry_id, account_code, debit, credit, description) VALUES ($1,$2,$3,$4,$5)`,
      [entry.rows[0].id, line.code, line.debit, line.credit, 'fixture'])
  }
  return entry.rows[0].id
}

test('ledger reconciliation: clean data is complete, seeded defects are exact, bounds stay honest', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_growth_multi_outlet', 'bar_accounting_workforce'] })
  await h.migrator.query(`INSERT INTO bar_local.accounting_accounts(code,name,type) VALUES
    ('1000','Cash','asset'),('2000','Payable','liability'),('4000','Revenue','revenue')`)

  const byCode = (result) => Object.fromEntries(result.data.checks.map((c) => [c.code, c]))

  // Clean baseline: one balanced committed return with its posting.
  const cleanOp = await seedOperation(h)
  await seedJournal(h, { operationId: cleanOp, lines: [
    { code: '4000', debit: '10.00', credit: '0.00' }, { code: '1000', debit: '0.00', credit: '10.00' }
  ]})
  const counter = Number((await h.migrator.query('SELECT commit_sequence FROM bar_local.authority_counter WHERE singleton')).rows[0].commit_sequence)

  const clean = await h.query('reports.ledger_reconciliation', {})
  assert.equal(clean.complete, true, JSON.stringify(clean.data))
  assert.equal(clean.data.complete, true)
  const cleanChecks = byCode(clean)
  for (const code of ['unbalanced_journals', 'duplicate_postings', 'missing_postings', 'orphan_entries', 'stock_balance_drift', 'sale_tender_mismatch']) {
    assert.equal(cleanChecks[code].count, 0, `${code} clean`)
  }
  assert.equal(clean.scope.business_id, h.businessId)
  assert.equal(clean.data.through_sequence, counter)

  // Bounded scan below the counter is never presented complete.
  const bounded = await h.query('reports.ledger_reconciliation', { through_sequence: 0 })
  assert.equal(bounded.data.complete, false)
  assert.equal(bounded.data.through_sequence, 0)

  // Seed each defect class.
  const unbalancedOp = await seedOperation(h)
  await seedJournal(h, { operationId: unbalancedOp, lines: [
    { code: '4000', debit: '5.00', credit: '0.00' }, { code: '1000', debit: '0.00', credit: '4.00' }
  ]})

  const dupOp = await seedOperation(h)
  await seedJournal(h, { operationId: dupOp, lines: [
    { code: '4000', debit: '1.00', credit: '0.00' }, { code: '1000', debit: '0.00', credit: '1.00' }
  ]})
  await seedJournal(h, { operationId: dupOp, lines: [
    { code: '4000', debit: '1.00', credit: '0.00' }, { code: '1000', debit: '0.00', credit: '1.00' }
  ]})

  const missingOp = await seedOperation(h) // committed financial op, no journal

  // Orphan: entry whose operation is in another business.
  const foreignOp = await seedOperation(h, { outletId: h.outletId })
  await seedJournal(h, { operationId: foreignOp, lines: [
    { code: '4000', debit: '2.00', credit: '0.00' }, { code: '1000', debit: '0.00', credit: '2.00' }
  ]})
  // Seed the inconsistency after a valid posting, since the normal posting
  // fence correctly refuses an operation without a verified outlet.
  await h.migrator.query(`UPDATE bar_local.operations SET business_id = $2 WHERE operation_id = $1`,
    [foreignOp, randomUUID()])

  const dirty = await h.query('reports.ledger_reconciliation', {})
  assert.equal(dirty.data.complete, false)
  const dirtyChecks = byCode(dirty)
  assert.equal(dirtyChecks.unbalanced_journals.count, 1)
  assert.equal(dirtyChecks.unbalanced_journals.rows.length, 1)
  assert.equal(dirtyChecks.duplicate_postings.count, 1)
  assert.equal(dirtyChecks.duplicate_postings.rows[0].operation_id, dupOp)
  assert.equal(dirtyChecks.missing_postings.count, 1)
  assert.equal(dirtyChecks.missing_postings.rows[0].operation_id, missingOp)
  assert.equal(dirtyChecks.orphan_entries.count, 1)
  assert.deepEqual(dirtyChecks.orphan_entries.rows[0], { unattributed: true })

  // Detail cap truncates rows but keeps the exact count and incompleteness.
  const capped = await h.query('reports.ledger_reconciliation', { limit: 1 })
  const cappedChecks = byCode(capped)
  assert.equal(cappedChecks.unbalanced_journals.count, 1)
  assert.equal(capped.data.complete, false)

  // Capability denial: a pos.view-only operator cannot run reconciliation.
  const cashierId = await h.insertStaff('Synthetic Cashier', 'cashier', ['pos.view'])
  const { sha256Text } = await import('./harness.mjs')
  const cashierToken = sha256Text('synthetic-recon-denial')
  await h.runtime.query('SELECT bar_local.service_create_session($1,$2,$3,$4)', [cashierId, h.deviceId, h.outletId, cashierToken])
  await assert.rejects(
    h.query('reports.ledger_reconciliation', {}, { tokenHash: cashierToken }),
    /pos\.reports/i)
})
