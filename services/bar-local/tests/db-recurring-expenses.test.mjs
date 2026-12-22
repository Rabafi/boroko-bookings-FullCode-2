import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness } from './harness.mjs'

test('recurring expenses prepare once, preserve discards and post only an explicitly reviewed draft', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'] })
  await h.migrator.query(`INSERT INTO bar_local.accounting_accounts(code,name,type) VALUES
    ('5000','Expense','expense'),('1000','Cash','asset'),('4000','Revenue','revenue')`)
  const today = (await h.migrator.query('SELECT bar_local.current_business_date()::text AS d')).rows[0].d
  const call = (payload, client = h.runtime, env = h.envelope('accounting.expense.recurring', payload)) =>
    h.callWith(client, 'cmd_accounting_expense_recurring', env, { tokenHash: h.managerTokenHash })
  const definition = { action: 'save', expected_version: 0, effective_on: '2024-01-31', first_due: '2024-01-31',
    end_on: '2024-03-31', cadence: 'monthly', amount_policy: 'fixed', amount: '12.50', currency: 'BWP',
    category: 'Utilities', description: 'Monthly service', source_reference: 'Fixture agreement',
    expense_account_code: '5000', payment_account_code: '1000', receipt_required: true, active: true }
  const saved = await call(definition)
  assert.equal(saved.ok, true, JSON.stringify(saved.error))
  const template = saved.result.template_id
  const second = await h.newRuntimeClient()
  const generated = await Promise.all([call({ action: 'generate', template_id: template, expected_version: 1 }),
    call({ action: 'generate', template_id: template, expected_version: 1 }, second)])
  assert.ok(generated.every(r => r.ok), JSON.stringify(generated))
  assert.equal(generated.reduce((n, r) => n + r.result.created_drafts, 0), 3)
  const query = (kind, tokenHash = h.managerTokenHash) => h.query('accounting.expense.recurring', { kind, template_id: template }, { tokenHash })
  const drafts = (await query('occurrences')).data.sort((a, b) => a.due_date.localeCompare(b.due_date))
  assert.deepEqual(drafts.map(r => r.due_date), ['2024-01-31', '2024-02-29', '2024-03-31'])
  assert.deepEqual((await query('occurrences', h.ownerTokenHash)).data, [])
  const discard = await call({ action: 'discard', occurrence_id: drafts[0].id, expected_version: 1, reason: 'Duplicate fixture agreement' })
  assert.equal(discard.ok, true, JSON.stringify(discard.error))
  assert.equal((await call({ action: 'generate', template_id: template, expected_version: 1 })).result.created_drafts, 0)
  const base = { action: 'post', occurrence_id: drafts[1].id, expected_version: 1, currency: 'BWP', expense_date: today,
    category: 'Utilities', description: 'Monthly service', amount: '12.50', expense_account_code: '5000', payment_account_code: '1000' }
  const missing = await call(base)
  assert.equal(missing.outcome, 'refused')
  assert.equal((await call({ ...base, amount: '12.500', reference: 'RECEIPT-INVALID' })).outcome, 'refused')
  assert.equal((await call({ ...base, expected_version: null, reference: 'RECEIPT-INVALID' })).outcome, 'refused')
  const env = h.envelope('accounting.expense.recurring', { ...base, reference: 'RECEIPT-001' })
  const posted = await call(null, h.runtime, env)
  assert.equal(posted.ok, true, JSON.stringify(posted.error))
  assert.equal((await call(null, h.runtime, env)).replayed, true)
  const duplicate = await call({ ...base, reference: 'RECEIPT-001' })
  assert.equal(duplicate.outcome, 'refused')
  const sameRef = await call({ ...base, occurrence_id: drafts[2].id, reference: 'receipt-001' })
  assert.equal(sameRef.outcome, 'refused')
  assert.equal(sameRef.error.code, 'DUPLICATE_EXPENSE_REFERENCE')
  const expenses = await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.expenses')
  assert.equal(expenses.rows[0].n, 1)
  const revised = await call({ ...definition, template_id: template, expected_version: 1, effective_on: today, end_on: null })
  assert.equal(revised.ok, true, JSON.stringify(revised.error))
  assert.equal(revised.result.version, 2)
  assert.equal((await call({ action: 'generate', template_id: template, expected_version: 2 })).ok, true)
  const afterRevision = (await query('occurrences')).data
  assert.ok(afterRevision.filter(row => row.template_version === 2).every(row => row.due_date >= today))
  assert.equal(afterRevision.find(row => row.id === drafts[0].id).status, 'discarded')
  const suspended = await call({ ...definition, template_id: template, expected_version: 2, effective_on: today, end_on: null, active: false })
  assert.equal(suspended.ok, true, JSON.stringify(suspended.error))
  assert.equal((await call({ action: 'generate', template_id: template, expected_version: 3 })).outcome, 'refused')
  const classification = await h.query('accounting.expense.recurring', { kind: 'classification', category: 'Utilities' }, { tokenHash: h.managerTokenHash })
  assert.deepEqual(classification.data, [{ id: '5000', account_code: '5000', name: 'Expense' }])
  await h.migrator.query("UPDATE bar_local.accounting_accounts SET active=false WHERE code='5000'")
  assert.deepEqual((await h.query('accounting.expense.recurring', { kind: 'classification', category: 'Utilities' }, { tokenHash: h.managerTokenHash })).data, [])
})
