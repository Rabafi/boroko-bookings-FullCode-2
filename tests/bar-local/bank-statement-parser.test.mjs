import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildBankStatementIntent, computeBankStatementDigest, formatCentsSigned, freezeBankStatementIntent,
  parseBankAmountToCents, validateBankStatementRows, validateFrozenBankStatementIntent
} from '../../src/renderer/src/components/restaurant-accounting/bankStatementParser.js'

const mapping = { date: 0, description: 1, debit: 2, credit: 3, balance: 4, reference: 5 }

test('point profile: exact cents, triplet grouping, ambiguous grouping refused (B1)', () => {
  assert.equal(parseBankAmountToCents('12.34'), 1234n)
  assert.equal(parseBankAmountToCents('1,234.56'), 123456n)
  assert.equal(parseBankAmountToCents('2000.00'), 200000n)
  assert.throws(() => parseBankAmountToCents('12,34'), /ambiguous|comma-decimal/)
  assert.throws(() => parseBankAmountToCents('1e3'), /exponent or hex/)
  assert.throws(() => parseBankAmountToCents('0x10'), /exponent or hex/)
  assert.throws(() => parseBankAmountToCents('12.345'), /point-decimal/)
  assert.throws(() => parseBankAmountToCents('1 234.56'), /internal spaces/)
  assert.throws(() => parseBankAmountToCents('-5.00'), /must not be negative/)
  assert.equal(parseBankAmountToCents('-5.00', { allowNegative: true }), -500n)
  assert.equal(parseBankAmountToCents(''), null)
})

test('comma profile: decimal comma only when explicitly selected (B1)', () => {
  assert.equal(parseBankAmountToCents('12,34', { profile: 'comma' }), 1234n)
  assert.equal(parseBankAmountToCents('1 234,56', { profile: 'comma' }), 123456n)
  assert.equal(parseBankAmountToCents('1.234,56', { profile: 'comma' }), 123456n)
  assert.throws(() => parseBankAmountToCents('1,234.56', { profile: 'comma' }), /comma-decimal/)
  assert.throws(() => parseBankAmountToCents('12.34', { profile: 'comma' }), /comma-decimal/)
})

test('signed serialization is exact string arithmetic', () => {
  assert.equal(formatCentsSigned(1234n), '12.34')
  assert.equal(formatCentsSigned(-500n), '-5.00')
  assert.equal(formatCentsSigned(5n), '0.05')
  assert.equal(formatCentsSigned(0n), '0.00')
})

test('the reported defect row fails cleanly instead of becoming 1234 (B1)', () => {
  const result = validateBankStatementRows([
    ['2026-12-01', 'Example', '0', '12,34', '2000.00', 'REF-1']
  ], mapping)
  assert.ok(result.errors.some((e) => e.column === 'credit' && e.row === 2))
})

test('balance chain validates ascending statements and reports the breaking row', () => {
  const ok = validateBankStatementRows([
    ['2026-12-01', 'Opening purchase', '10.00', '', '990.00', 'R1'],
    ['2026-12-02', 'Deposit', '', '25.50', '1015.50', 'R2']
  ], mapping)
  assert.deepEqual(ok.errors, [])
  assert.equal(ok.direction, 'ascending')
  assert.equal(ok.rows[1].signedCents, 2550n)

  const broken = validateBankStatementRows([
    ['2026-12-01', 'Purchase', '10.00', '', '990.00', 'R1'],
    ['2026-12-02', 'Deposit', '', '25.50', '1016.50', 'R2']
  ], mapping)
  assert.ok(broken.errors.some((e) => e.column === 'balance' && e.row === 3))
})

test('descending statements chain in reverse without reordering', () => {
  const result = validateBankStatementRows([
    ['2026-12-02', 'Deposit', '', '25.50', '1015.50', 'R2'],
    ['2026-12-01', 'Purchase', '10.00', '', '990.00', 'R1']
  ], mapping)
  assert.equal(result.direction, 'descending')
  assert.deepEqual(result.errors, [])
})

test('blank balance is missing evidence; both sides positive is an error', () => {
  const result = validateBankStatementRows([
    ['2026-12-01', 'X', '1.00', '2.00', '', 'R1'],
    ['2026-02-30', 'Bad date', '1.00', '', '10.00', 'R2']
  ], mapping)
  assert.ok(result.errors.some((e) => e.column === 'balance'))
  assert.ok(result.errors.some((e) => e.message.includes('Exactly one')))
  assert.ok(result.errors.some((e) => e.column === 'date'))
})

test('both debit and credit blank is a one-side error, not a silent zero row', () => {
  const result = validateBankStatementRows([
    ['2026-12-01', 'X', '', '', '10.00', 'R1']
  ], mapping)
  assert.ok(result.errors.some((e) => e.column === 'debit/credit' && /One side/.test(e.message)))
})

const intentScope = {
  businessId: '11111111-1111-4111-8111-111111111111',
  outletId: '22222222-2222-4222-8222-222222222222',
  bankAccountId: '44444444-4444-4444-8444-444444444444'
}
const intentInput = (overrides = {}) => ({
  ...intentScope,
  fileName: 'statement.csv',
  headers: ['Date', 'Description', 'Debit', 'Credit', 'Balance', 'Reference'],
  records: [
    ['2026-12-01', 'Purchase', '10.00', '', '990.00', 'R1'],
    ['2026-12-02', 'Deposit', '', '25.50', '1015.50', 'R2']
  ],
  mapping,
  profile: 'point',
  ...overrides
})

test('frozen intent carries effective mapping, exact totals and opening/closing evidence', async () => {
  const intent = await freezeBankStatementIntent(intentInput())
  assert.equal(intent.version, 2)
  assert.equal(intent.opening_balance, '1000.00')
  assert.equal(intent.closing_balance, '1015.50')
  assert.deepEqual(intent.totals, { count: 2, debit: '10.00', credit: '25.50', signed: '15.50' })
  assert.equal(intent.lines[0].amount, '-10.00')
  assert.equal(intent.lines[0].debit, '10.00')
  assert.equal(intent.lines[0].balance_after, '990.00')
  assert.equal(intent.lines[0].raw.reference, 'R1')
  assert.match(intent.digest, /^[0-9a-f]{64}$/)
  assert.ok(Object.isFrozen(intent) && Object.isFrozen(intent.lines) && Object.isFrozen(intent.lines[0]))
  const validated = validateFrozenBankStatementIntent(intent, intentScope)
  assert.equal(validated.totals.count, 2)
  assert.equal(validated.openingBalance, '1000.00')
})

test('digest ignores filename but changes with mapping or profile (scope identity)', async () => {
  const first = await freezeBankStatementIntent(intentInput({ fileName: 'a.csv' }))
  const renamed = await freezeBankStatementIntent(intentInput({ fileName: 'renamed-copy.csv' }))
  assert.equal(renamed.digest, first.digest)

  const sevenColumn = intentInput({
    headers: ['Date', 'Description', 'Debit', 'Credit', 'Balance', 'Reference', 'Alt reference'],
    records: [
      ['2026-12-01', 'Purchase', '10.00', '', '990.00', 'R1', 'ALT-1'],
      ['2026-12-02', 'Deposit', '', '25.50', '1015.50', 'R2', 'ALT-2']
    ]
  })
  const remapped = await freezeBankStatementIntent({ ...sevenColumn, mapping: { ...mapping, reference: 6 } })
  assert.notEqual(remapped.digest, first.digest)
  assert.equal(await computeBankStatementDigest(remapped), remapped.digest)
})

test('reference-free rows are refused when freezing a local import intent', () => {
  assert.throws(
    () => buildBankStatementIntent(intentInput({ mapping: { date: 0, description: 1, debit: 2, credit: 3, balance: 4 } })),
    /Reference-free.*reference/i
  )
  assert.throws(
    () => buildBankStatementIntent(intentInput({
      records: [
        ['2026-12-01', 'Purchase', '10.00', '', '990.00', 'R1'],
        ['2026-12-02', 'Deposit', '', '25.50', '1015.50', '  ']
      ]
    })),
    /row 3.*reference/i
  )
})

test('duplicate date+reference inside the file is refused when freezing', () => {
  assert.throws(
    () => buildBankStatementIntent(intentInput({
      records: [
        ['2026-12-01', 'Purchase', '10.00', '', '990.00', 'R1'],
        ['2026-12-01', 'Fee', '', '5.00', '995.00', 'R1']
      ]
    })),
    /Duplicate.*row 3|row 3.*Duplicate/i
  )
})

test('descending statements derive opening from the oldest row without reordering', async () => {
  const intent = await freezeBankStatementIntent(intentInput({
    records: [
      ['2026-12-02', 'Deposit', '', '25.50', '1015.50', 'R2'],
      ['2026-12-01', 'Purchase', '10.00', '', '990.00', 'R1']
    ]
  }))
  assert.equal(intent.direction, 'descending')
  assert.equal(intent.opening_balance, '1000.00')
  assert.equal(intent.closing_balance, '1015.50')
})

test('the finite supported row limit is enforced when freezing', () => {
  const records = Array.from({ length: 1001 }, (_, index) => [
    '2026-12-01', `Row ${index + 1}`, '1.00', '', formatCentsSigned(100000n - BigInt(index + 1) * 100n), `R${index + 1}`
  ])
  assert.throws(() => buildBankStatementIntent(intentInput({ records })), /1001.*1000|limit is 1000/i)
})

test('tampered frozen intent lines and totals fail validation', async () => {
  const intent = await freezeBankStatementIntent(intentInput())
  const brokenChain = structuredClone(intent)
  brokenChain.lines[1].balance_after = '9999.99'
  assert.throws(() => validateFrozenBankStatementIntent(brokenChain, intentScope), /balance/i)
  const brokenTotal = structuredClone(intent)
  brokenTotal.totals.credit = '26.50'
  assert.throws(() => validateFrozenBankStatementIntent(brokenTotal, intentScope), /total/i)
  const brokenScope = structuredClone(intent)
  assert.throws(
    () => validateFrozenBankStatementIntent(brokenScope, { ...intentScope, outletId: '99999999-9999-4999-8999-999999999999' }),
    /another|scope|outlet/i
  )
})

test('comma profile flows through row validation end to end', () => {
  const result = validateBankStatementRows([
    ['2026-12-01', 'Example', '', '12,34', '12,34', 'REF-1']
  ], mapping, { profile: 'comma' })
  assert.deepEqual(result.errors, [])
  assert.equal(result.rows[0].signedCents, 1234n)
  assert.equal(formatCentsSigned(result.rows[0].signedCents), '12.34')
})
