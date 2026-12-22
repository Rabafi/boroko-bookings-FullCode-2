import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, sha256Json, sha256Text } from './harness.mjs'

// F25 residual (0258): every claimed operation stamps the licence policy
// evidence captured at claim time on its operations row, in the same
// transaction as its effects:
//   policy_version   = authority.entitlement_version at claim
//   posting_required = for financial commands, whether a GL source posting
//                      was required under that policy (0213 predicate on
//                      the same authority snapshot); false for the exact
//                      licence wind-down allowlist; NULL for commands that
//                      are not classified as posting events.
// Replays never restamp. A refusal recorded via record_refusal keeps the
// captured evidence on its refused row (no fabricated committed evidence).
// The HTTP licence gate itself (commands.ts) is covered by
// api-licence-winddown; this file proves the SQL evidence at DB level.

async function seedAccounts(h) {
  await h.migrator.query(
    `INSERT INTO bar_local.accounting_accounts (code, name, type)
     VALUES ('1000','Cash','asset'), ('1100','Bank','asset'), ('5000','Utilities expense','expense')`
  )
}

function expensePayload() {
  return {
    expense_date: '2026-12-01', category: 'Utilities', description: 'Electricity',
    amount: '10.00', expense_account_code: '5000', payment_account_code: '1100', reference: 'evidence-test'
  }
}

const operationRow = async (h, operationId) => {
  const rows = (await h.migrator.query(
    `SELECT status, command, policy_version, posting_required, error
       FROM bar_local.operations WHERE operation_id = $1`,
    [operationId]
  )).rows
  assert.equal(rows.length, 1, `operation row exists for ${operationId}`)
  return rows[0]
}

const operationStatus = async (h, tokenHash, operationId) => {
  const rows = (await h.runtime.query(
    'SELECT bar_local.service_operation_status($1,$2,$3) AS status',
    [tokenHash, h.deviceId, operationId]
  )).rows
  return rows[0].status
}

test('claim stamps licence policy evidence; replay keeps it; wind-down and refusal semantics hold (0258)', async (t) => {
  // Accounting workforce held on a perpetual v1 grant: a GL source posting
  // is required for financial events under this policy.
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_growth_multi_outlet', 'bar_accounting_workforce'] })
  await seedAccounts(h)

  const shiftId = await h.openShift('100.00')
  const shiftOpenRows = (await h.migrator.query(
    `SELECT policy_version, posting_required FROM bar_local.operations WHERE command = 'shift.open'`
  )).rows
  assert.equal(shiftOpenRows.length, 1)
  assert.equal(shiftOpenRows[0].policy_version, '1', 'policy_version captured for every claimed operation')
  assert.equal(shiftOpenRows[0].posting_required, null, 'shift.open is not a posting-classified command')

  // Normal financial operation: evidence persisted with the event.
  const expenseEnv = h.envelope('expense.create', expensePayload())
  const created = await h.callWith(h.runtime, 'cmd_expense_create', expenseEnv, { tokenHash: h.managerTokenHash })
  assert.equal(created.ok, true, JSON.stringify(created.error))
  let row = await operationRow(h, expenseEnv.operation_id)
  assert.equal(row.status, 'committed')
  assert.equal(row.policy_version, '1')
  assert.equal(row.posting_required, true, 'posting required under the live accounting policy')

  let status = await operationStatus(h, h.managerTokenHash, expenseEnv.operation_id)
  assert.equal(status.status, 'committed')
  assert.equal(status.policy_version, 1)
  assert.equal(status.posting_required, true)

  // Expense void is in the same stamped financial scope.
  const voidEnv = h.envelope('expense.void', {
    expense_id: created.result.expense_id, expected_version: 1, reason: 'Wrong amount entered'
  })
  const voidHash = sha256Json(voidEnv.payload)
  voidEnv.payload.approval_id = await h.approve('accounting.approve', voidHash, {
    approverStaffId: h.ownerStaffId, targetType: 'expense'
  })
  const voided = await h.callWith(h.runtime, 'cmd_expense_void', voidEnv, { tokenHash: h.managerTokenHash, approvalHash: voidHash })
  assert.equal(voided.ok, true, JSON.stringify(voided.error))
  row = await operationRow(h, voidEnv.operation_id)
  assert.equal(row.status, 'committed')
  assert.equal(row.policy_version, '1')
  assert.equal(row.posting_required, true)

  // Replay under the same policy: identical evidence, no restamp.
  const replay = await h.callWith(h.runtime, 'cmd_expense_create', expenseEnv, { tokenHash: h.managerTokenHash })
  assert.equal(replay.replayed, true)
  row = await operationRow(h, expenseEnv.operation_id)
  assert.equal(row.policy_version, '1')
  assert.equal(row.posting_required, true)

  // Refusal recorded inside the claim chain itself (0241/0242: the quote
  // calculation revalidates the shift and raises SHIFT_CLOSED before any
  // sale effect): the refused row still carries the captured evidence.
  const product = await h.migrator.query(
    `INSERT INTO bar_local.products (business_id, sku, name, price, tax_rate, active, track_stock)
     VALUES ($1, $2, 'Evidence Sale Item', '10.00', 0, true, false) RETURNING id`,
    [h.businessId, 'LICENCE-EVIDENCE-SALE']
  )
  const closedShift = await h.migrator.query(
    `INSERT INTO bar_local.shifts (business_id, outlet_id, staff_id, status, business_date, opening_float, operation_id)
     VALUES ($1, $2, $3, 'closed', bar_local.current_business_date(), '0.00', $4) RETURNING id`,
    [h.businessId, h.outletId, h.ownerStaffId, expenseEnv.operation_id]
  )
  const refusedSaleEnv = h.envelope('sale.commit', {
    shift_id: closedShift.rows[0].id,
    items: [{ product_id: product.rows[0].id, quantity: '1' }],
    quote_hash: '0'.repeat(64),
    tenders: [{ method: 'cash', amount: '10.00', tendered: '10.00' }]
  })
  const refusedSale = await h.call('cmd_sale_commit', refusedSaleEnv)
  assert.equal(refusedSale.ok, false, JSON.stringify(refusedSale))
  assert.equal(refusedSale.error?.code, 'SHIFT_CLOSED', JSON.stringify(refusedSale))
  row = await operationRow(h, refusedSaleEnv.operation_id)
  assert.equal(row.status, 'refused')
  assert.equal(row.policy_version, '1')
  assert.equal(row.posting_required, true)
  assert.equal((await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.sales')).rows[0].n, 0)

  // Policy moves: signed grant v2 without the accounting workforce bundle.
  await h.runtime.query(
    'SELECT bar_local.service_install_signed_entitlement($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [h.ownerTokenHash, h.deviceId, h.businessId, 2, ['bar_growth_multi_outlet'], 'test-key',
     new Date().toISOString(), null, sha256Text('licence-policy-evidence-v2')]
  )
  const version = await h.migrator.query('SELECT entitlement_version FROM bar_local.authority WHERE singleton')
  assert.equal(version.rows[0].entitlement_version, '2')

  // Replay of the v1 operation after the policy change returns the
  // originally persisted evidence unchanged (never re-judged, never restamped).
  const replayAfter = await h.callWith(h.runtime, 'cmd_expense_create', expenseEnv, { tokenHash: h.managerTokenHash })
  assert.equal(replayAfter.ok, true, JSON.stringify(replayAfter.error))
  assert.equal(replayAfter.replayed, true)
  row = await operationRow(h, expenseEnv.operation_id)
  assert.equal(row.policy_version, '1', 'replay keeps the captured v1 evidence')
  assert.equal(row.posting_required, true)
  status = await operationStatus(h, h.managerTokenHash, expenseEnv.operation_id)
  assert.equal(status.policy_version, 1)
  assert.equal(status.posting_required, true)

  // Refused new work under v2: the 0256 feature-gate rollback recreated
  // refusal shell carries the v2 evidence (posting not required under a
  // policy without the accounting bundle) and no expense is committed.
  const deniedEnv = h.envelope('expense.create', expensePayload())
  const denied = await h.callWith(h.runtime, 'cmd_expense_create', deniedEnv, { tokenHash: h.managerTokenHash })
  assert.equal(denied.ok, false, JSON.stringify(denied))
  assert.equal(denied.error?.code, 'ENTITLEMENT_DENIED')
  row = await operationRow(h, deniedEnv.operation_id)
  assert.equal(row.status, 'refused')
  assert.equal(row.error?.code, 'ENTITLEMENT_DENIED')
  assert.equal(row.policy_version, '2')
  assert.equal(row.posting_required, false)
  assert.equal((await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.expenses')).rows[0].n, 1)

  // Wind-down allowlisted operation (shift.close): admitted outside the
  // live-licence gate, stakes policy_version at the current revision and
  // posting_required=false.
  const closeEnv = h.envelope('shift.close', { shift_id: shiftId, counted_cash: '100.00' })
  const closed = await h.call('cmd_shift_close', closeEnv)
  assert.equal(closed.ok, true, JSON.stringify(closed.error))
  row = await operationRow(h, closeEnv.operation_id)
  assert.equal(row.status, 'committed')
  assert.equal(row.policy_version, '2')
  assert.equal(row.posting_required, false, 'wind-down operations are never posting-required')
  status = await operationStatus(h, h.ownerTokenHash, closeEnv.operation_id)
  assert.equal(status.policy_version, 2)
  assert.equal(status.posting_required, false)
})
