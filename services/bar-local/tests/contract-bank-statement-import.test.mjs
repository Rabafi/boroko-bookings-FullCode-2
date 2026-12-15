import test from 'node:test'
import assert from 'node:assert/strict'
import { COMMANDS } from '@tsa-bonno/bar-contracts'

const validate = COMMANDS['accounting.bank_statement.import'].validate
const ACCOUNT = '44444444-4444-4444-8444-444444444444'
const legacyLine = { external_ref: 'R1', statement_date: '2026-12-01', amount: '-10.00', description: 'Purchase' }
const evidenceLine = { ...legacyLine, debit: '10.00', credit: '0.00', balance_after: '990.00' }
const evidencePayload = () => ({
  bank_account_id: ACCOUNT,
  statement_hash: 'a'.repeat(64),
  file_name: 'statement.csv',
  opening_balance: '1000.00',
  closing_balance: '990.00',
  lines: [{ ...evidenceLine }]
})

test('legacy line payloads keep their exact validated shape (queued replay compat)', () => {
  assert.deepEqual(validate({ bank_account_id: ACCOUNT, lines: [{ ...legacyLine }] }), {
    bank_account_id: ACCOUNT,
    lines: [legacyLine]
  })
})

test('evidence payload validates and normalizes the statement hash', () => {
  const validated = validate({ ...evidencePayload(), statement_hash: 'A'.repeat(64) })
  assert.equal(validated.statement_hash, 'a'.repeat(64))
  assert.equal(validated.opening_balance, '1000.00')
  assert.deepEqual(validated.lines, [evidenceLine])
})

test('evidence shape is all-or-nothing and amount must equal credit minus debit', () => {
  const missingHeader = evidencePayload()
  delete missingHeader.closing_balance
  assert.throws(() => validate(missingHeader), /closing_balance/)
  const missingLine = evidencePayload()
  delete missingLine.lines[0].balance_after
  assert.throws(() => validate(missingLine), /balance_after/)
  const wrongAmount = evidencePayload()
  wrongAmount.lines[0].amount = '-9.00'
  assert.throws(() => validate(wrongAmount), /credit minus debit/)
  const bothSides = evidencePayload()
  bothSides.lines[0].credit = '5.00'
  assert.throws(() => validate(bothSides), /exactly one positive side/)
  const negativeDebit = evidencePayload()
  negativeDebit.lines[0].debit = '-10.00'
  assert.throws(() => validate(negativeDebit), /debit.*negative|negative/)
})

test('reference-free and duplicate lines are refused by the registry', () => {
  const noRef = evidencePayload()
  noRef.lines[0].external_ref = '   '
  assert.throws(() => validate(noRef), /external_ref/)
  const duplicate = evidencePayload()
  duplicate.lines.push({ ...duplicate.lines[0] })
  assert.throws(() => validate(duplicate), /duplicates/)
  const tooMany = evidencePayload()
  tooMany.lines = Array.from({ length: 1001 }, (_, index) => ({ ...evidenceLine, external_ref: `R${index}` }))
  assert.throws(() => validate(tooMany), /lines/)
})
