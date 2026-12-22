import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, sha256Json } from './harness.mjs'

async function seedAccounts(h) {
  await h.migrator.query(
    `INSERT INTO bar_local.accounting_accounts (code, name, type)
     VALUES ('1000','Cash','asset'), ('1100','Bank','asset'), ('5000','Utilities expense','expense')`
  )
}

function expensePayload() {
  return {
    expense_date: '2026-12-01', category: 'Utilities', description: 'Electricity',
    amount: '10.00', expense_account_code: '5000', payment_account_code: '1100', reference: 'gate-test'
  }
}

test('expenses require the accounting workforce entitlement at SQL level (0256)', async (t) => {
  const h = await createHarness(t) // default features: growth only, NO workforce bundle
  await seedAccounts(h)
  const denied = await h.call('cmd_expense_create', h.envelope('expense.create', expensePayload()))
  assert.equal(denied.ok, false, JSON.stringify(denied))
  assert.equal(denied.error?.code, 'ENTITLEMENT_DENIED')
  assert.equal((await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.expenses')).rows[0].n, 0)
  await assert.rejects(h.query('expenses.list', {}), /ENTITLEMENT_DENIED|entitlement/i)
  await assert.rejects(h.query('expense.get', { expense_id: '11111111-1111-4111-8111-111111111111' }), /ENTITLEMENT_DENIED|entitlement/i)
})

test('expenses work when the bundle is held; replay is never re-judged (0256)', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_growth_multi_outlet', 'bar_accounting_workforce'] })
  await seedAccounts(h)
  const env = h.envelope('expense.create', expensePayload())
  const created = await h.callWith(h.runtime, 'cmd_expense_create', env, { tokenHash: h.managerTokenHash })
  assert.equal(created.ok, true, JSON.stringify(created.error))
  const replay = await h.callWith(h.runtime, 'cmd_expense_create', env, { tokenHash: h.managerTokenHash })
  assert.equal(replay.replayed, true)
  assert.equal((await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.expenses')).rows[0].n, 1)

  const voidEnvelope = h.envelope('expense.void', {
    expense_id: created.result.expense_id, expected_version: 1, reason: 'Wrong amount entered'
  })
  const voidHash = sha256Json(voidEnvelope.payload)
  voidEnvelope.payload.approval_id = await h.approve('accounting.approve', voidHash, {
    approverStaffId: h.ownerStaffId, targetType: 'expense'
  })
  const voided = await h.callWith(h.runtime, 'cmd_expense_void', voidEnvelope, { tokenHash: h.managerTokenHash, approvalHash: voidHash })
  assert.equal(voided.ok, true, JSON.stringify(voided.error))
  assert.equal(voided.result.status, 'voided')
})
