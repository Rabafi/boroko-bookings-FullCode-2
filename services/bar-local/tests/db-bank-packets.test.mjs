import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, sha256Text, sha256Json } from './harness.mjs'

const HASH = sha256Text('synthetic-bank-packet-import-v1')

async function addApproval(h, envelope, approverStaffId) {
  const hash = sha256Json(envelope.payload)
  envelope.payload.approval_id = await h.approve('accounting.approve', hash, { approverStaffId })
  return hash
}

test('bank packets: create binds import+ledger difference; complete is maker-checker, zero-only, replay-safe', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_growth_multi_outlet', 'bar_accounting_workforce'] })
  const account = await h.call('cmd_accounting_account_upsert', h.envelope('accounting.account.upsert', { code: '1100', name: 'Synthetic bank asset', type: 'asset' }))
  assert.equal(account.ok, true, JSON.stringify(account.error))
  const created = await h.call('cmd_bank_account_upsert', h.envelope('accounting.bank_account.upsert', {
    name: 'Synthetic operating account', institution: 'Test bank', account_number: 'TEST-ONLY', account_code: '1100', active: true
  }))
  assert.equal(created.ok, true, JSON.stringify(created.error))
  const bank = (await h.query('accounting.records', { kind: 'bank_accounts' })).data[0].id

  const imported = await h.call('cmd_bank_statement_import', h.envelope('accounting.bank_statement.import', {
    bank_account_id: bank,
    statement_hash: HASH,
    file_name: 'synthetic-packet-statement.csv',
    opening_balance: '1000.00',
    closing_balance: '1015.50',
    lines: [
      { external_ref: 'PKT-1', statement_date: '2026-12-01', amount: '-10.00', description: 'Purchase', debit: '10.00', credit: '0.00', balance_after: '990.00' },
      { external_ref: 'PKT-2', statement_date: '2026-12-02', amount: '25.50', description: 'Deposit', debit: '0.00', credit: '25.50', balance_after: '1015.50' }
    ]
  }))
  assert.equal(imported.ok, true, JSON.stringify(imported.error))
  const statementImport = (await h.query('accounting.records', { kind: 'bank_statement_imports' })).data[0]
  assert.ok(statementImport?.id)

  // Non-zero packet: ledger balance is 0 (no journals yet), so completing the
  // statement balance leaves the full closing amount as the difference.
  const nonzero = await h.call('cmd_accounting_bank_reconciliation_create', h.envelope('accounting.bank.reconciliation.create', {
    bank_account_id: bank, statement_import_id: statementImport.id,
    statement_balance: '1015.50', reconciliation_date: '2026-12-05'
  }))
  assert.equal(nonzero.ok, true, JSON.stringify(nonzero.error))
  assert.equal(nonzero.result.status, 'draft')
  assert.equal(Number(nonzero.result.difference), 1015.5)
  assert.equal(Number(nonzero.result.ledger_balance), 0)

  const nonzeroPacket = nonzero.result.id
  const nonzeroApproveEnv = h.envelope('accounting.bank.reconciliation.complete', { packet_id: nonzeroPacket, expected_version: 1 })
  const nonzeroHash = await addApproval(h, nonzeroApproveEnv, h.managerStaffId)
  const nonzeroComplete = await h.call('cmd_accounting_bank_reconciliation_complete', nonzeroApproveEnv, { tokenHash: h.managerTokenHash, approvalHash: nonzeroHash })
  assert.equal(nonzeroComplete.ok, false)
  assert.equal(nonzeroComplete.error.code, 'BANK_PACKET_DIFFERENCE')

  // Zero-difference packet completes only under a different approver.
  const zero = await h.call('cmd_accounting_bank_reconciliation_create', h.envelope('accounting.bank.reconciliation.create', {
    bank_account_id: bank, statement_import_id: statementImport.id,
    statement_balance: '0.00', reconciliation_date: '2026-12-05'
  }))
  assert.equal(zero.ok, true, JSON.stringify(zero.error))
  assert.equal(Number(zero.result.difference), 0)
  const packetId = zero.result.id

  const makerEnv = h.envelope('accounting.bank.reconciliation.complete', { packet_id: packetId, expected_version: 1 })
  const makerHash = await addApproval(h, makerEnv, h.ownerStaffId)
  const makerComplete = await h.call('cmd_accounting_bank_reconciliation_complete', makerEnv, { approvalHash: makerHash })
  assert.equal(makerComplete.ok, false)
  assert.equal(makerComplete.error.code, 'MAKER_CHECKER_VIOLATION')

  const completeEnv = h.envelope('accounting.bank.reconciliation.complete', { packet_id: packetId, expected_version: 1 })
  const completeHash = await addApproval(h, completeEnv, h.managerStaffId)
  const completed = await h.call('cmd_accounting_bank_reconciliation_complete', completeEnv, { tokenHash: h.managerTokenHash, approvalHash: completeHash })
  assert.equal(completed.ok, true, JSON.stringify(completed.error))
  assert.equal(completed.result.status, 'completed')
  assert.equal(completed.result.version, 2)
  assert.equal(completed.result.approved_by, h.managerStaffId)

  // Exact replay of the committed completion resolves without re-consuming approval.
  const replay = await h.call('cmd_accounting_bank_reconciliation_complete', completeEnv, { tokenHash: h.managerTokenHash, approvalHash: completeHash })
  assert.equal(replay.ok, true, JSON.stringify(replay.error))
  assert.equal(replay.result.status, 'completed')

  // A fresh completion attempt on the completed packet refuses on state.
  const againEnv = h.envelope('accounting.bank.reconciliation.complete', { packet_id: packetId, expected_version: 2 })
  const againHash = await addApproval(h, againEnv, h.managerStaffId)
  const again = await h.call('cmd_accounting_bank_reconciliation_complete', againEnv, { tokenHash: h.managerTokenHash, approvalHash: againHash })
  assert.equal(again.ok, false)
  assert.equal(again.error.code, 'BANK_PACKET_STATE_CONFLICT')

  // Stale expected version refuses before approval is consumed.
  const stale = await h.call('cmd_accounting_bank_reconciliation_create', h.envelope('accounting.bank.reconciliation.create', {
    bank_account_id: bank, statement_import_id: statementImport.id,
    statement_balance: '0.00', reconciliation_date: '2026-12-05'
  }))
  assert.equal(stale.ok, true, JSON.stringify(stale.error))
  const staleEnv = h.envelope('accounting.bank.reconciliation.complete', { packet_id: stale.result.id, expected_version: 99 })
  const staleHash = await addApproval(h, staleEnv, h.managerStaffId)
  const staleComplete = await h.call('cmd_accounting_bank_reconciliation_complete', staleEnv, { tokenHash: h.managerTokenHash, approvalHash: staleHash })
  assert.equal(staleComplete.ok, false)
  assert.equal(staleComplete.error.code, 'BANK_PACKET_VERSION_CONFLICT')

  const packets = await h.query('accounting.records', { kind: 'bank_reconciliation_packets' })
  assert.equal(packets.data.length, 3)
  assert.equal(packets.data.filter((row) => row.status === 'completed').length, 1)
})
