import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHarness, sha256Json } from './harness.mjs'

// F11/F18 (2026-12-13 audit): standalone reversal must not detach source
// journals from paid receipts, must consume an independent approval, and
// must resolve its date server-side when omitted.
const FEATURES = ['bar_growth_multi_outlet', 'bar_accounting_workforce']

async function seedAccounts(h) {
  await h.migrator.query(
    `INSERT INTO bar_local.accounting_accounts (code, name, type) VALUES
       ('1000','Cash','asset'), ('4000','Sales revenue','revenue')
     ON CONFLICT (code) DO NOTHING`
  )
}

async function insertJournal(h, sourceType, operationId) {
  const entry = await h.migrator.query(
    `INSERT INTO bar_local.journal_entries (business_id, entry_date, period, memo, source_type, source_id, operation_id)
     VALUES ($1, bar_local.current_business_date(), to_char(bar_local.current_business_date(), 'YYYY-MM'), 'fixture', $2, NULL, $3)
     RETURNING id`,
    [h.businessId, sourceType, operationId]
  )
  const id = entry.rows[0].id
  await h.migrator.query(
    `INSERT INTO bar_local.journal_lines (entry_id, account_code, debit, credit, description) VALUES
       ($1, '1000', 25, 0, 'fixture debit'), ($1, '4000', 0, 25, 'fixture credit')`,
    [id]
  )
  return id
}

async function reverse(h, entryId, { approvalId = null, withDate = false } = {}) {
  const base = { entry_id: entryId, reason: 'Correcting the fixture journal' }
  if (withDate) {
    const d = await h.migrator.query(`SELECT to_char(bar_local.current_business_date(), 'YYYY-MM-DD') AS d`)
    base.entry_date = d.rows[0].d
  }
  const approvalHash = sha256Json(base)
  const payload = approvalId ? { ...base, approval_id: approvalId } : base
  return h.callWith(h.runtime, 'cmd_accounting_journal_reverse', h.envelope('accounting.journal.reverse', payload), {
    hash: sha256Json(payload),
    approvalHash
  })
}

test('GL reversal: source journals locked, manual journals need independent approval', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: FEATURES })
  await seedAccounts(h)

  // The reversal's outlet resolves from the original journal's operation.
  const saleOp = randomUUID()
  await h.migrator.query(
    `INSERT INTO bar_local.operations (operation_id, authority_id, authority_epoch, business_id, outlet_id, device_id, actor_staff_id, command, payload_hash, payload, status)
     VALUES ($1, $2, 1, $3, $4, $5, $6, 'sale.commit', $7, '{}'::jsonb, 'committed')`,
    [saleOp, h.authorityId, h.businessId, h.outletId, h.deviceId, h.ownerStaffId, 'a'.repeat(64)]
  )
  const saleJournalId = await insertJournal(h, 'sale', saleOp)

  const manualOp = randomUUID()
  await h.migrator.query(
    `INSERT INTO bar_local.operations (operation_id, authority_id, authority_epoch, business_id, outlet_id, device_id, actor_staff_id, command, payload_hash, payload, status)
     VALUES ($1, $2, 1, $3, $4, $5, $6, 'accounting.manual.post', $7, '{}'::jsonb, 'committed')`,
    [manualOp, h.authorityId, h.businessId, h.outletId, h.deviceId, h.managerStaffId, 'b'.repeat(64)]
  )
  const manualJournalId = await insertJournal(h, 'manual.approved', manualOp)

  const journalCount = async () => (await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.journal_entries')).rows[0].n
  const before = await journalCount()

  // (a) Source-generated journal: refused even with a valid independent approval.
  const saleBase = { entry_id: saleJournalId, reason: 'Correcting the fixture journal' }
  const saleApproval = await h.approve('accounting.approve', sha256Json(saleBase), {
    targetType: 'accounting.journal.reverse', targetId: saleJournalId
  })
  const locked = await reverse(h, saleJournalId, { approvalId: saleApproval })
  assert.equal(locked.ok, false)
  assert.equal(locked.error.code, 'JOURNAL_SOURCE_LOCKED')
  assert.equal(await journalCount(), before)

  // (b) Manual journal without approval: refused, nothing posted.
  const noApproval = await reverse(h, manualJournalId)
  assert.equal(noApproval.ok, false)
  assert.equal(noApproval.error.code, 'APPROVAL_REQUIRED')
  assert.equal(await journalCount(), before)

  // (c) Self-approval by the owner-actor: maker-checker refuses.
  const manualBase = { entry_id: manualJournalId, reason: 'Correcting the fixture journal' }
  const selfApproval = await h.approve('accounting.approve', sha256Json(manualBase), {
    targetType: 'accounting.journal.reverse', targetId: manualJournalId, approverStaffId: h.ownerStaffId
  })
  const self = await reverse(h, manualJournalId, { approvalId: selfApproval })
  assert.equal(self.ok, false)
  assert.equal(self.error.code, 'MAKER_CHECKER_VIOLATION')
  assert.equal(await journalCount(), before)

  // (d) Independent manager approval: commits once, date resolved server-side
  // (no entry_date supplied — F18), exact replay returns the same receipt.
  const approval = await h.approve('accounting.approve', sha256Json(manualBase), {
    targetType: 'accounting.journal.reverse', targetId: manualJournalId
  })
  const payload = { ...manualBase, approval_id: approval }
  const env = h.envelope('accounting.journal.reverse', payload)
  const opts = { hash: sha256Json(payload), approvalHash: sha256Json(manualBase) }
  const committed = await h.callWith(h.runtime, 'cmd_accounting_journal_reverse', env, opts)
  assert.equal(committed.ok, true, JSON.stringify(committed.error))
  assert.equal(await journalCount(), before + 1)

  const reversal = await h.migrator.query(
    `SELECT to_char(entry_date, 'YYYY-MM-DD') AS d, source_type FROM bar_local.journal_entries WHERE source_type = 'journal.reversal'`
  )
  assert.equal(reversal.rows.length, 1)
  const today = await h.migrator.query(`SELECT to_char(bar_local.current_business_date(), 'YYYY-MM-DD') AS d`)
  assert.equal(reversal.rows[0].d, today.rows[0].d)

  const replay = await h.callWith(h.runtime, 'cmd_accounting_journal_reverse', env, opts)
  assert.equal(replay.ok, true, JSON.stringify(replay.error))
  assert.equal(replay.replayed, true)
  assert.equal(await journalCount(), before + 1)

  // Original journal immutable: its lines are unchanged.
  const lines = await h.migrator.query(
    `SELECT sum(debit)::int AS d, sum(credit)::int AS c FROM bar_local.journal_lines WHERE entry_id = $1`, [manualJournalId]
  )
  assert.deepEqual(lines.rows[0], { d: 25, c: 25 })
})

async function insertManualJournalOn(h, entryDate) {
  const operationId = randomUUID()
  await h.migrator.query(
    `INSERT INTO bar_local.operations (operation_id, authority_id, authority_epoch, business_id, outlet_id, device_id, actor_staff_id, command, payload_hash, payload, status)
     VALUES ($1, $2, 1, $3, $4, $5, $6, 'accounting.manual.post', $7, '{}'::jsonb, 'committed')`,
    [operationId, h.authorityId, h.businessId, h.outletId, h.deviceId, h.managerStaffId, 'c'.repeat(64)]
  )
  const period = entryDate.slice(0, 7)
  const entry = await h.migrator.query(
    `INSERT INTO bar_local.journal_entries (business_id, entry_date, period, memo, source_type, source_id, operation_id)
     VALUES ($1, $2::date, $3, 'fixture closed/open matrix', 'manual.approved', NULL, $4)
     RETURNING id`,
    [h.businessId, entryDate, period, operationId]
  )
  const id = entry.rows[0].id
  await h.migrator.query(
    `INSERT INTO bar_local.journal_lines (entry_id, account_code, debit, credit, description) VALUES
       ($1, '1000', 25, 0, 'fixture debit'), ($1, '4000', 0, 25, 'fixture credit')`,
    [id]
  )
  return id
}

async function reverseOn(h, entryId, entryDate) {
  const base = { entry_id: entryId, reason: 'Correcting the fixture journal', entry_date: entryDate }
  const approvalId = await h.approve('accounting.approve', sha256Json(base), {
    targetType: 'accounting.journal.reverse', targetId: entryId
  })
  const payload = { ...base, approval_id: approvalId }
  return h.callWith(h.runtime, 'cmd_accounting_journal_reverse', h.envelope('accounting.journal.reverse', payload), {
    hash: sha256Json(payload),
    approvalHash: sha256Json(base)
  })
}

test('F11 matrix: closed-original/open-reversal posts; reversal dated into a closed period is refused', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: FEATURES })
  await seedAccounts(h)
  const closedOriginalId = await insertManualJournalOn(h, '2026-01-15')
  const closedSecondId = await insertManualJournalOn(h, '2026-01-16')
  await h.migrator.query(
    `INSERT INTO bar_local.accounting_periods (period, status, closed_at) VALUES ('2026-01', 'closed', now())`
  )
  const journalCount = async () => (await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.journal_entries')).rows[0].n
  const before = await journalCount()

  // Closed original, reversal dated in the open following period: allowed
  // (the reversal lives in its own open period; the original is untouched).
  const committed = await reverseOn(h, closedOriginalId, '2026-02-10')
  assert.equal(committed.ok, true, JSON.stringify(committed.error))
  assert.equal(await journalCount(), before + 1)
  const reversal = await h.migrator.query(
    `SELECT to_char(entry_date, 'YYYY-MM-DD') AS d, period, source_type FROM bar_local.journal_entries WHERE source_type = 'journal.reversal'`
  )
  assert.equal(reversal.rows.length, 1)
  assert.deepEqual(reversal.rows[0], { d: '2026-02-10', period: '2026-02', source_type: 'journal.reversal' })
  const originalAfter = await h.migrator.query(
    `SELECT to_char(entry_date, 'YYYY-MM-DD') AS d, period FROM bar_local.journal_entries WHERE id = $1`, [closedOriginalId]
  )
  assert.deepEqual(originalAfter.rows[0], { d: '2026-01-15', period: '2026-01' })

  // Reversal dated inside the closed period: refused, nothing posted.
  const locked = await reverseOn(h, closedSecondId, '2026-01-20')
  assert.equal(locked.ok, false)
  assert.equal(locked.error.code, 'PERIOD_LOCKED')
  assert.equal(await journalCount(), before + 1)
  const reversals = await h.migrator.query(
    `SELECT count(*)::int AS n FROM bar_local.journal_reversals WHERE original_entry_id = $1`, [closedSecondId]
  )
  assert.equal(reversals.rows[0].n, 0)
})

test('F11 race: concurrent duplicate reversals of one journal commit exactly once', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: FEATURES })
  await seedAccounts(h)
  const today = (await h.migrator.query(`SELECT to_char(bar_local.current_business_date(), 'YYYY-MM-DD') AS d`)).rows[0].d
  const manualJournalId = await insertManualJournalOn(h, today)
  const journalCount = async () => (await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.journal_entries')).rows[0].n
  const before = await journalCount()

  const base = { entry_id: manualJournalId, reason: 'Correcting the fixture journal' }
  const approvalHash = sha256Json(base)
  const attempts = []
  for (let i = 0; i < 2; i += 1) {
    const approvalId = await h.approve('accounting.approve', approvalHash, {
      targetType: 'accounting.journal.reverse', targetId: manualJournalId
    })
    const payload = { ...base, approval_id: approvalId }
    attempts.push({
      env: h.envelope('accounting.journal.reverse', payload),
      opts: { hash: sha256Json(payload), approvalHash }
    })
  }
  const clientA = await h.newRuntimeClient()
  const clientB = await h.newRuntimeClient()
  const results = await Promise.all([
    h.callWith(clientA, 'cmd_accounting_journal_reverse', attempts[0].env, attempts[0].opts),
    h.callWith(clientB, 'cmd_accounting_journal_reverse', attempts[1].env, attempts[1].opts)
  ])
  const committed = results.filter((result) => result.ok)
  const refused = results.filter((result) => !result.ok)
  assert.equal(committed.length, 1, `exactly one reversal must commit (got ${JSON.stringify(results)})`)
  assert.equal(refused.length, 1)
  assert.equal(refused[0].error.code, 'JOURNAL_ALREADY_REVERSED')
  assert.equal(await journalCount(), before + 1)
  const reversals = await h.migrator.query(
    `SELECT count(*)::int AS n FROM bar_local.journal_reversals WHERE original_entry_id = $1`, [manualJournalId]
  )
  assert.equal(reversals.rows[0].n, 1)
})
