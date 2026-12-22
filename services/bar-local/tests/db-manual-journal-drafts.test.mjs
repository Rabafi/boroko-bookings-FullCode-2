import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHarness, sha256Text } from './harness.mjs'

// A2 (0261): accounting.manual_journal_drafts lists scoped draft summaries.
// Fixtures are migrator-seeded rows (the api-period-close-parity precedent):
// each draft needs its committed create operation for the FK, and the payload
// hash is the real sha256 of the JSON payload text.

async function seedDraft(h, {
  businessId = h.businessId, outletId = h.outletId, status = 'submitted',
  createdBy = h.managerStaffId, approvedBy = null, version = 1,
  entryDate = '2026-12-01', description = 'Bar supplies adjustment',
  reference = 'REC-100', evidence = 'receipt-evidence-1', createdAt = '2026-12-01T10:00:00Z',
  sourceId = null, sourceType = null
} = {}) {
  const id = randomUUID()
  const operationId = randomUUID()
  const payload = JSON.stringify({
    entry_date: entryDate, description, reference_number: reference, evidence_ref: evidence,
    ...(sourceId ? { source_id: sourceId } : {}), ...(sourceType ? { source_type: sourceType } : {}),
    lines: [
      { account_id: '1000', debit: '1.00', credit: '0.00', memo: null },
      { account_id: '4000', debit: '0.00', credit: '1.00', memo: null }
    ]
  })
  await h.migrator.query(
    `INSERT INTO bar_local.operations
       (operation_id, authority_id, authority_epoch, business_id, outlet_id, device_id,
        actor_staff_id, command, payload_hash, payload, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'accounting.manual.submit',$8,$9::jsonb,'committed')`,
    [operationId, h.authorityId, 1, businessId, outletId, h.deviceId, createdBy,
     sha256Text(payload), payload])
  await h.migrator.query(
    `INSERT INTO bar_local.manual_journal_drafts
       (id, business_id, outlet_id, payload, payload_hash, status, version,
        created_by, approved_by, approved_at, create_operation_id, created_at)
     VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [id, businessId, outletId, payload, sha256Text(payload), status, version,
     createdBy, approvedBy, approvedBy ? createdAt : null, operationId, createdAt])
  return id
}

test('manual journal drafts list is scoped, filtered and cursor-paged (0261)', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_growth_multi_outlet', 'bar_accounting_workforce'] })

  const submitted = await seedDraft(h, {
    status: 'submitted', entryDate: '2026-12-01', description: 'Bar supplies adjustment',
    reference: 'REC-100', evidence: 'receipt-evidence-1', createdAt: '2026-12-01T10:00:00Z'
  })
  const approved = await seedDraft(h, {
    status: 'approved', approvedBy: h.ownerStaffId, version: 2, entryDate: '2026-12-05',
    description: 'Bank charges correction', reference: 'REC-200', evidence: 'bank-statement-9',
    createdAt: '2026-12-05T10:00:00Z'
  })
  // Same created_at as `submitted`: the (created_at, id) tuple cursor must
  // neither skip nor repeat either row across pages.
  const tied = await seedDraft(h, {
    status: 'submitted', entryDate: '2026-11-15', description: 'November stock correction',
    reference: 'REC-050', evidence: 'stock-count-sheet', createdAt: '2026-12-01T10:00:00Z'
  })
  const posted = await seedDraft(h, {
    status: 'posted', approvedBy: h.ownerStaffId, version: 3, entryDate: '2026-12-03',
    description: 'Already posted adjustment', reference: 'REC-100', evidence: 'receipt-evidence-1',
    createdAt: '2026-12-03T10:00:00Z'
  })
  const otherOutletId = randomUUID()
  await h.migrator.query(
    `INSERT INTO bar_local.outlets (id,business_id,name,code) VALUES ($1,$2,'Other outlet','OTHER')`,
    [otherOutletId, h.businessId])
  const otherOutletDraft = await seedDraft(h, {
    outletId: otherOutletId, status: 'submitted', reference: 'REC-100',
    evidence: 'receipt-evidence-1', createdAt: '2026-12-06T10:00:00Z'
  })
  const foreignBusinessId = randomUUID()
  const foreignOutletId = randomUUID()
  await h.migrator.query('INSERT INTO bar_local.business (id,name) VALUES ($1,$2)', [foreignBusinessId, 'Foreign synthetic business'])
  await h.migrator.query(
    `INSERT INTO bar_local.outlets (id,business_id,name,code) VALUES ($1,$2,'Foreign outlet','FOREIGN')`,
    [foreignOutletId, foreignBusinessId])
  const foreignDraft = await seedDraft(h, {
    businessId: foreignBusinessId, outletId: foreignOutletId, status: 'submitted',
    reference: 'REC-100', evidence: 'receipt-evidence-1', createdAt: '2026-12-07T10:00:00Z'
  })

  // Default = pending (submitted + approved) in this outlet only, newest first.
  const pending = await h.query('accounting.manual_journal_drafts', {})
  assert.equal(pending.complete, true)
  assert.deepEqual(pending.unavailable, [])
  assert.equal(pending.scope.business_id, h.businessId)
  assert.equal(pending.scope.outlet_id, h.outletId)
  assert.equal(pending.scope.actor_staff_id, h.ownerStaffId)
  assert.ok(Number.isSafeInteger(pending.snapshot_watermark) && pending.snapshot_watermark >= 0)
  assert.deepEqual(pending.pagination, { next_cursor: null, has_more: false })
  assert.equal(pending.data[0].id, approved, 'newest pending draft first')
  assert.deepEqual(
    pending.data.map((row) => row.id).sort(),
    [approved, submitted, tied].sort(),
    'posted, other-outlet and foreign-business drafts are invisible by default')
  const submittedRow = pending.data.find((row) => row.id === submitted)
  assert.deepEqual(
    {
      status: submittedRow.status, version: submittedRow.version, entry_date: submittedRow.entry_date,
      description: submittedRow.description, reference_number: submittedRow.reference_number,
      evidence_ref: submittedRow.evidence_ref, created_by: submittedRow.created_by,
      approved_by: submittedRow.approved_by
    },
    {
      status: 'submitted', version: 1, entry_date: '2026-12-01',
      description: 'Bar supplies adjustment', reference_number: 'REC-100',
      evidence_ref: 'receipt-evidence-1', created_by: h.managerStaffId, approved_by: null
    })
  assert.ok(submittedRow.created_at)
  assert.equal(Object.hasOwn(submittedRow, 'lines'), false, 'list rows are summaries, never journal lines')

  // Explicit status filters, including posted rows only on request.
  assert.deepEqual(
    (await h.query('accounting.manual_journal_drafts', { status: 'approved' })).data.map((row) => row.id),
    [approved])
  assert.deepEqual(
    (await h.query('accounting.manual_journal_drafts', { status: 'posted' })).data.map((row) => row.id),
    [posted])
  await assert.rejects(
    h.query('accounting.manual_journal_drafts', { status: 'pending' }), /status filter/i)

  // Reference/evidence/description search (case-insensitive ILIKE, 0260 shape).
  assert.deepEqual(
    (await h.query('accounting.manual_journal_drafts', { search: 'rec-100' })).data.map((row) => row.id),
    [submitted], 'search matches reference_number, pending only, this outlet only')
  assert.deepEqual(
    (await h.query('accounting.manual_journal_drafts', { search: 'BANK-STATEMENT' })).data.map((row) => row.id),
    [approved], 'search matches evidence_ref')
  assert.deepEqual(
    (await h.query('accounting.manual_journal_drafts', { search: 'stock correction' })).data.map((row) => row.id),
    [tied], 'search matches description')
  assert.deepEqual(
    (await h.query('accounting.manual_journal_drafts', { search: 'no-such-reference' })).data, [])

  // Entry-date range over payload entry_date (from/to and the long aliases).
  assert.deepEqual(
    (await h.query('accounting.manual_journal_drafts', { from: '2026-12-01', to: '2026-12-31' })).data.map((row) => row.id).sort(),
    [approved, submitted].sort())
  assert.deepEqual(
    (await h.query('accounting.manual_journal_drafts', { entry_date_from: '2026-11-01', entry_date_to: '2026-11-30' })).data.map((row) => row.id),
    [tied])
  await assert.rejects(
    h.query('accounting.manual_journal_drafts', { from: '2026-12-31', to: '2026-12-01' }), /end date/i)

  // Tuple-cursor pagination: pages partition the pending set, no dupes/skips
  // (including across the shared created_at tie).
  const page1 = await h.query('accounting.manual_journal_drafts', { limit: 2 })
  assert.equal(page1.data.length, 2)
  assert.equal(page1.pagination.has_more, true)
  assert.equal(typeof page1.pagination.next_cursor, 'string')
  const page2 = await h.query('accounting.manual_journal_drafts', { limit: 2, cursor: page1.pagination.next_cursor })
  assert.equal(page2.data.length, 1)
  assert.equal(page2.pagination.has_more, false)
  assert.deepEqual(
    [...page1.data, ...page2.data].map((row) => row.id).sort(),
    [approved, submitted, tied].sort())
  assert.equal(
    new Set([...page1.data, ...page2.data].map((row) => row.id)).size, 3, 'no draft repeats across pages')
  // Walk the remaining page by page at limit 1 as a stricter partition proof.
  const walked = []
  let cursor = null
  for (let page = 0; page < 5; page += 1) {
    const result = await h.query('accounting.manual_journal_drafts', { limit: 1, ...(cursor ? { cursor } : {}) })
    walked.push(...result.data.map((row) => row.id))
    if (!result.pagination.has_more) break
    cursor = result.pagination.next_cursor
  }
  assert.deepEqual(walked.slice().sort(), [approved, submitted, tied].sort())
  assert.equal(new Set(walked).size, 3)
  await assert.rejects(
    h.query('accounting.manual_journal_drafts', { cursor: 'not-a-cursor' }), /cursor/i)

// A2: a draft linked to its POS source is findable from that source
  // alone, and the summary carries the linkage (no UUID copying needed).
  const sourceSaleId = randomUUID()
  const linked = await seedDraft(h, {
    status: 'submitted', entryDate: '2026-12-06', description: 'POS receipt repair adjustment',
    reference: 'REC-900', evidence: 'pos-receipt-copy', createdAt: '2026-12-06T10:00:00Z',
    sourceId: sourceSaleId, sourceType: 'pos.sale'
  })
  const bySource = await h.query('accounting.manual_journal_drafts', { search: sourceSaleId.slice(0, 13) })
  assert.deepEqual(bySource.data.map((row) => row.id), [linked], 'search matches linked source_id')
  assert.equal(bySource.data[0].source_id, sourceSaleId)
  assert.equal(bySource.data[0].source_type, 'pos.sale')
  assert.deepEqual(
    (await h.query('accounting.manual_journal_drafts', { search: 'pos.sale' })).data.map((row) => row.id),
    [linked], 'search matches linked source_type')

  // Session outlet scope is enforced for an explicit outlet filter too, and
  // the hidden drafts stay unreachable through it.
  await assert.rejects(
    h.query('accounting.manual_journal_drafts', { outlet_id: otherOutletId }), /outlet/i)
  assert.ok(otherOutletDraft && foreignDraft, 'fixtures seeded (invisibility asserted above)')

  // Capability denial: a pos.view-only operator cannot list accounting drafts.
  const cashierId = await h.insertStaff('Synthetic Cashier', 'cashier', ['pos.view'])
  const cashierToken = sha256Text('synthetic-drafts-denial')
  await h.runtime.query('SELECT bar_local.service_create_session($1,$2,$3,$4)', [cashierId, h.deviceId, h.outletId, cashierToken])
  await assert.rejects(
    h.query('accounting.manual_journal_drafts', {}, { tokenHash: cashierToken }), /accounting\.read/i)

  // The list helper itself is migrator-owned: the runtime role may only reach
  // it through the SECURITY DEFINER dispatcher.
  await assert.rejects(
    h.runtime.query(
      'SELECT bar_local.query_accounting_manual_journal_drafts($1,$2,$3,$4,$5)',
      [h.ownerTokenHash, h.deviceId, h.authorityId, 1, JSON.stringify({})]),
    (error) => error.code === '42501')
})

test('manual journal drafts list requires the accounting workforce entitlement (0261)', async (t) => {
  const h = await createHarness(t) // default: growth bundle only, no workforce
  await seedDraft(h, {})
  await assert.rejects(
    h.query('accounting.manual_journal_drafts', {}), /ENTITLEMENT_DENIED|entitlement/i)
})
