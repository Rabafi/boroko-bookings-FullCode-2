import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, sha256Text } from './harness.mjs'

const HASH = sha256Text('synthetic-bank-import-evidence-v1')
const evidenceLines = () => [
  { external_ref: 'SYN-1', statement_date: '2026-12-01', amount: '-10.00', description: 'Purchase', debit: '10.00', credit: '0.00', balance_after: '990.00' },
  { external_ref: 'SYN-2', statement_date: '2026-12-02', amount: '25.50', description: 'Deposit', debit: '0.00', credit: '25.50', balance_after: '1015.50' }
]
const evidencePayload = (overrides = {}) => ({
  statement_hash: HASH,
  file_name: 'synthetic-statement.csv',
  opening_balance: '1000.00',
  closing_balance: '1015.50',
  lines: evidenceLines(),
  ...overrides
})

test('evidence import certifies digest, balance chain and amounts inside the locked transaction', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_growth_multi_outlet', 'bar_accounting_workforce'] })
  const account = await h.call('cmd_accounting_account_upsert', h.envelope('accounting.account.upsert', { code: '1100', name: 'Synthetic bank asset', type: 'asset' }))
  assert.equal(account.ok, true, JSON.stringify(account.error))
  const created = await h.call('cmd_bank_account_upsert', h.envelope('accounting.bank_account.upsert', {
    name: 'Synthetic operating account', institution: 'Test bank', account_number: 'TEST-ONLY', account_code: '1100', active: true
  }))
  assert.equal(created.ok,true, JSON.stringify(created.error))
  const bankRows = (await h.query('accounting.records', { kind: 'bank_accounts' })).data
  const bank = bankRows[0].id
  const importPayload = () => ({ bank_account_id: bank, ...evidencePayload() })

  const imported = await h.call('cmd_bank_statement_import', h.envelope('accounting.bank_statement.import', importPayload()))
  assert.equal(imported.ok, true, JSON.stringify(imported.error))
  assert.equal(imported.result.imported, 2)
  assert.equal(imported.result.skipped, 0)
  assert.equal(imported.result.line_count, 2)
  assert.equal(imported.result.conflicted, 0)
  assert.equal(imported.result.imported_amount, '15.50')
  assert.equal(imported.result.skipped_amount, '0.00')
  assert.equal(imported.result.debit_total, '10.00')
  assert.equal(imported.result.credit_total, '25.50')
  assert.equal(imported.result.signed_total, '15.50')
  assert.equal(imported.result.statement_hash, HASH)
  assert.equal(imported.result.opening_balance, '1000.00')
  assert.equal(imported.result.closing_balance, '1015.50')

  const imports = await h.query('accounting.records', { kind: 'bank_statement_imports' })
  assert.equal(imports.data.length, 1)
  assert.equal(imports.data[0].file_name, 'synthetic-statement.csv')
  assert.equal(imports.data[0].statement_hash, HASH)
  assert.equal(imports.data[0].opening_balance, '1000.00')
  assert.equal(imports.data[0].closing_balance, '1015.50')
  assert.equal(imports.data[0].period_start, '2026-12-01')
  assert.equal(imports.data[0].period_end, '2026-12-02')
  const lines = await h.query('accounting.records', { kind: 'bank_statement_lines' })
  // Generic finance-records lists are id-ordered (UUID), not statement-ordered;
  // assert amounts in statement sequence after sorting by date/reference.
  const orderedAmounts = [...lines.data]
    .sort((a, b) => String(a.statement_date).localeCompare(String(b.statement_date)) || String(a.external_ref).localeCompare(String(b.external_ref)))
    .map((line) => line.amount)
  assert.deepEqual(orderedAmounts, ['-10.00', '25.50'])

  // Verified exact repeat under a new operation: skipped with amounts, no duplicates.
  const repeat = await h.call('cmd_bank_statement_import', h.envelope('accounting.bank_statement.import', importPayload()))
  assert.equal(repeat.ok, true, JSON.stringify(repeat.error))
  assert.equal(repeat.result.imported, 0)
  assert.equal(repeat.result.skipped, 2)
  assert.equal(repeat.result.skipped_amount, '15.50')
  assert.equal((await h.query('accounting.records', { kind: 'bank_statement_lines' })).data.length, 2)

  // Same date+reference with different evidence conflicts atomically.
  const conflict = await h.call('cmd_bank_statement_import', h.envelope('accounting.bank_statement.import', {
    bank_account_id: bank,
    ...evidencePayload({
      statement_hash: sha256Text('synthetic-conflict'),
      closing_balance: '989.00',
      lines: [{ external_ref: 'SYN-1', statement_date: '2026-12-01', amount: '-11.00', description: 'Purchase', debit: '11.00', credit: '0.00', balance_after: '989.00' }]
    })
  }))
  assert.equal(conflict.ok, false)
  assert.equal(conflict.error.code, 'BANK_STATEMENT_CONFLICT')
  assert.equal((await h.query('accounting.records', { kind: 'bank_statement_lines' })).data.length, 2)

  // Broken balance chain refuses and inserts nothing.
  const broken = evidencePayload()
  broken.lines = broken.lines.map((line) => ({ ...line, external_ref: `${line.external_ref}B` }))
  broken.lines[1].balance_after = '1016.50'
  broken.closing_balance = '1016.50'
  const chainRefusal = await h.call('cmd_bank_statement_import', h.envelope('accounting.bank_statement.import', { bank_account_id: bank, ...broken }))
  assert.equal(chainRefusal.ok, false)
  assert.equal(chainRefusal.error.code, 'BANK_IMPORT_EVIDENCE_INVALID')

  // Chain-valid but wrong opening evidence refuses.
  const wrongOpening = evidencePayload({ opening_balance: '999.00' })
  wrongOpening.lines = wrongOpening.lines.map((line) => ({ ...line, external_ref: `${line.external_ref}O` }))
  const openingRefusal = await h.call('cmd_bank_statement_import', h.envelope('accounting.bank_statement.import', { bank_account_id: bank, ...wrongOpening }))
  assert.equal(openingRefusal.ok, false)
  assert.equal(openingRefusal.error.code, 'BANK_IMPORT_EVIDENCE_INVALID')

  // Reference-free, both-sides and amount-mismatch evidence refuse server-side.
  const noRef = evidencePayload()
  noRef.lines = [{ ...noRef.lines[0], external_ref: '  ' }]
  noRef.closing_balance = '990.00'
  const noRefusal = await h.call('cmd_bank_statement_import', h.envelope('accounting.bank_statement.import', { bank_account_id: bank, ...noRef }))
  assert.equal(noRefusal.ok, false)
  assert.equal(noRefusal.error.code, 'VALIDATION_FAILED')

  const bothSides = evidencePayload()
  bothSides.lines = [{ ...bothSides.lines[0], external_ref: 'SYN-BOTH', credit: '1.00' }]
  bothSides.closing_balance = '990.00'
  const bothRefusal = await h.call('cmd_bank_statement_import', h.envelope('accounting.bank_statement.import', { bank_account_id: bank, ...bothSides }))
  assert.equal(bothRefusal.ok, false)
  assert.equal(bothRefusal.error.code, 'BANK_IMPORT_EVIDENCE_INVALID')

  const wrongAmount = evidencePayload()
  wrongAmount.lines = [{ ...wrongAmount.lines[0], external_ref: 'SYN-AMT', amount: '-9.00' }]
  wrongAmount.closing_balance = '990.00'
  const amountRefusal = await h.call('cmd_bank_statement_import', h.envelope('accounting.bank_statement.import', { bank_account_id: bank, ...wrongAmount }))
  assert.equal(amountRefusal.ok, false)
  assert.equal(amountRefusal.error.code, 'BANK_IMPORT_EVIDENCE_INVALID')

  // Duplicate date+reference inside one payload refuses.
  const duplicate = evidencePayload({ closing_balance: '995.00' })
  duplicate.lines = [
    { external_ref: 'SYN-DUP', statement_date: '2026-12-01', amount: '-10.00', description: 'Purchase', debit: '10.00', credit: '0.00', balance_after: '990.00' },
    { external_ref: 'SYN-DUP', statement_date: '2026-12-01', amount: '5.00', description: 'Fee reversal', debit: '0.00', credit: '5.00', balance_after: '995.00' }
  ]
  const dupRefusal = await h.call('cmd_bank_statement_import', h.envelope('accounting.bank_statement.import', { bank_account_id: bank, ...duplicate }))
  assert.equal(dupRefusal.ok, false)
  assert.equal(dupRefusal.error.code, 'VALIDATION_FAILED')

  // The finite supported row limit refuses server-side.
  const manyLines = Array.from({ length: 1001 }, (_, index) => {
    const balanceCents = 100000 - (index + 1) * 100
    return {
      external_ref: `SYN-MANY-${index + 1}`, statement_date: '2026-12-01', amount: '-1.00', description: `Synthetic ${index + 1}`,
      debit: '1.00', credit: '0.00', balance_after: `${Math.floor(balanceCents / 100)}.${String(balanceCents % 100).padStart(2, '0')}`
    }
  })
  const manyRefusal = await h.call('cmd_bank_statement_import', h.envelope('accounting.bank_statement.import', {
    bank_account_id: bank, ...evidencePayload({ closing_balance: '989.00', lines: manyLines })
  }))
  assert.equal(manyRefusal.ok, false)
  assert.equal(manyRefusal.error.code, 'VALIDATION_FAILED')
  assert.equal((await h.query('accounting.records', { kind: 'bank_statement_lines' })).data.length, 2)

  // Descending evidence chains in reverse without reordering.
  const descending = await h.call('cmd_bank_statement_import', h.envelope('accounting.bank_statement.import', {
    bank_account_id: bank,
    statement_hash: sha256Text('synthetic-descending'),
    file_name: 'synthetic-descending.csv',
    opening_balance: '1000.00',
    closing_balance: '1015.50',
    lines: [
      { external_ref: 'SYN-D2', statement_date: '2026-12-02', amount: '25.50', description: 'Deposit', debit: '0.00', credit: '25.50', balance_after: '1015.50' },
      { external_ref: 'SYN-D1', statement_date: '2026-12-01', amount: '-10.00', description: 'Purchase', debit: '10.00', credit: '0.00', balance_after: '990.00' }
    ]
  }))
  assert.equal(descending.ok, true, JSON.stringify(descending.error))
  assert.equal(descending.result.imported, 2)

  // Legacy line payloads (no evidence) still import and now report amounts.
  const legacy = await h.call('cmd_bank_statement_import', h.envelope('accounting.bank_statement.import', {
    bank_account_id: bank,
    lines: [{ external_ref: 'LEGACY-1', statement_date: '2026-12-03', amount: '-3.25', description: 'Legacy synthetic' }]
  }))
  assert.equal(legacy.ok, true, JSON.stringify(legacy.error))
  assert.equal(legacy.result.imported, 1)
  assert.equal(legacy.result.debit_total, '3.25')
  assert.equal(legacy.result.credit_total, '0.00')
  assert.equal(legacy.result.signed_total, '-3.25')
  assert.equal(legacy.result.imported_amount, '-3.25')
})
