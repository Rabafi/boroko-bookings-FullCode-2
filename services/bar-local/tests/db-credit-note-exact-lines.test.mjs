import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, sha256Json } from './harness.mjs'

test('credit-note lines enforce exact numeric rounding and preserve replay and draft on refusal', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'] })
  await h.migrator.query(`INSERT INTO bar_local.accounting_accounts(code,name,type) VALUES
    ('2000','Payables','liability'),('4000','Revenue','revenue'),('5000','Expenses','expense')`)
  const supplier = (await h.migrator.query(`INSERT INTO bar_local.suppliers
    (business_id,name,created_by,updated_by,created_operation_id,updated_operation_id)
    VALUES($1,'Credit fixture',$2,$2,gen_random_uuid(),gen_random_uuid()) RETURNING id`, [h.businessId, h.ownerStaffId])).rows[0].id
  const date = (await h.migrator.query('SELECT bar_local.current_business_date()::text AS date')).rows[0].date
  const invoice = await h.callWith(h.runtime, 'cmd_ap_invoice_upsert', h.envelope('accounting.ap.invoice.upsert', {
    supplier_id: supplier, invoice_number: 'CREDIT-FIXTURE', invoice_date: date, payable_account_code: '2000',
    lines: [{ description: 'Expense', expense_account_code: '5000', quantity: '2', unit_price: '10.00', tax_rate: '0' }],
    subtotal: '20.00', tax_total: '0.00', total: '20.00'
  }), { tokenHash: h.managerTokenHash })
  assert.equal(invoice.ok, true, JSON.stringify(invoice.error))
  const approve = h.envelope('accounting.ap.invoice.approve', { invoice_id: invoice.result.id })
  const hash = sha256Json(approve.payload)
  approve.payload.approval_id = await h.approve('accounting.approve', hash, { approverStaffId: h.ownerStaffId })
  const approved = await h.callWith(h.runtime, 'cmd_ap_invoice_approve', approve, { tokenHash: h.managerTokenHash, approvalHash: hash })
  assert.equal(approved.ok, true, JSON.stringify(approved.error))
  const line = { description: 'Partial credit', expense_account_code: '5000', quantity: '1.005', unit_price: '1.00',
    tax_rate: '0.5000', line_subtotal: '1.01', line_tax: '0.51' }
  const payload = { invoice_id: invoice.result.id, note_number: 'CREDIT-1', note_date: date,
    reason: 'Partial supplier credit', source_document_ref: 'FIXTURE-1', source_document_hash: 'a'.repeat(64),
    subtotal: '1.01', tax_total: '0.51', total: '1.52', lines: [line] }
  const call = (env) => h.callWith(h.runtime, 'cmd_accounting_ap_credit_note_upsert', env, { tokenHash: h.managerTokenHash })
  const env = h.envelope('accounting.ap.credit_note.upsert', payload)
  const result = await call(env)
  assert.equal(result.ok, true, JSON.stringify(result.error))
  assert.equal(Number(result.result.total), 1.52)
  assert.equal((await call(env)).replayed, true)
  for (const changes of [{ line_subtotal: '1.00' }, { line_tax: '0.50' }, { expense_account_code: '4000' }]) {
    const invalid = await call(h.envelope('accounting.ap.credit_note.upsert', { ...payload, note_number: 'BAD-' + Object.keys(changes)[0], lines: [{ ...line, ...changes }] }))
    assert.equal(invalid.outcome, 'refused', JSON.stringify(invalid))
    assert.ok(['AP_AMOUNT_MISMATCH', 'ACCOUNT_NOT_FOUND'].includes(invalid.error.code))
  }
  const edit = await call(h.envelope('accounting.ap.credit_note.upsert', {
    ...payload, note_id: result.result.id, expected_version: result.result.version, lines: [{ ...line, line_tax: '0.50' }]
  }))
  assert.equal(edit.outcome, 'refused')
  const stored = await h.migrator.query(`SELECT n.version,l.line_subtotal,l.line_tax FROM bar_local.ap_credit_notes n
    JOIN bar_local.ap_credit_note_lines l ON l.ap_credit_note_id=n.id WHERE n.id=$1`, [result.result.id])
  assert.deepEqual(stored.rows[0], { version: 1, line_subtotal: '1.01', line_tax: '0.51' })
  // Simulate an inconsistent pre-migration draft without changing history.
  await h.migrator.query('ALTER TABLE bar_local.ap_credit_note_lines DISABLE TRIGGER ap_credit_note_line_exact_amounts')
  try {
    await h.migrator.query('UPDATE bar_local.ap_credit_note_lines SET line_tax=0.50,line_total=1.51 WHERE ap_credit_note_id=$1', [result.result.id])
  } finally {
    await h.migrator.query('ALTER TABLE bar_local.ap_credit_note_lines ENABLE TRIGGER ap_credit_note_line_exact_amounts')
  }
  const submit = () => h.callWith(h.runtime, 'cmd_accounting_ap_credit_note_submit',
    h.envelope('accounting.ap.credit_note.submit', { note_id: result.result.id, expected_version: 1 }), { tokenHash: h.managerTokenHash })
  const blocked = await submit()
  assert.equal(blocked.outcome, 'refused')
  assert.equal(blocked.error.code, 'AP_AMOUNT_MISMATCH')
  await h.migrator.query('UPDATE bar_local.ap_credit_note_lines SET line_tax=0.51,line_total=1.52 WHERE ap_credit_note_id=$1', [result.result.id])
  const submitted = await submit()
  assert.equal(submitted.ok, true, JSON.stringify(submitted.error))
  const approval = h.envelope('accounting.ap.credit_note.approve', {
    note_id: result.result.id, expected_version: submitted.result.version
  })
  const approvalHash = sha256Json(approval.payload)
  approval.payload.approval_id = await h.approve('accounting.approve', approvalHash, { approverStaffId: h.ownerStaffId })
  const approveCredit = () => h.callWith(h.runtime, 'cmd_accounting_ap_credit_note_approve', approval, {
    tokenHash: h.managerTokenHash, approvalHash
  })
  const posted = await approveCredit()
  assert.equal(posted.ok, true, JSON.stringify(posted.error))
  assert.equal((await approveCredit()).replayed, true)
  const journal = (await h.migrator.query(`SELECT sum(debit)::text AS debit,sum(credit)::text AS credit
    FROM bar_local.journal_lines WHERE entry_id=$1`, [posted.result.journal_entry_id])).rows[0]
  assert.deepEqual(journal, { debit: '1.52', credit: '1.52' })
})
