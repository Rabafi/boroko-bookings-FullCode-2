// F27 (2026-12-18): supported-predecessor checksum admission in the migrator.
// Pure unit coverage for acceptedMigrationChecksums — no database needed.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { acceptedMigrationChecksums, validateMigrationHistory, ADMITTED_LINEAGE_GAPS } from '../scripts/lib/migrate.mjs'

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex')

const LF_TEXT = 'CREATE TABLE t (id int);\nINSERT INTO t VALUES (1);\n'
const CRLF_TEXT = LF_TEXT.replace(/\n/g, '\r\n')

test('accepts the exact recorded form of the current file', () => {
  assert.equal(acceptedMigrationChecksums('0004_example.sql', LF_TEXT).has(sha256(LF_TEXT)), true)
  assert.equal(acceptedMigrationChecksums('0004_example.sql', CRLF_TEXT).has(sha256(CRLF_TEXT)), true)
})

test('accepts LF-recorded and CRLF-recorded forms across staging machines', () => {
  assert.equal(acceptedMigrationChecksums('0004_example.sql', CRLF_TEXT).has(sha256(LF_TEXT)), true)
  assert.equal(acceptedMigrationChecksums('0004_example.sql', LF_TEXT).has(sha256(CRLF_TEXT)), true)
})

test('rejects tampered content and unknown hashes', () => {
  const tampered = LF_TEXT.replace('VALUES (1)', 'VALUES (2)')
  assert.equal(acceptedMigrationChecksums('0004_example.sql', LF_TEXT).has(sha256(tampered)), false)
  assert.equal(acceptedMigrationChecksums('0004_example.sql', LF_TEXT).has('0'.repeat(64)), false)
})

test('history validation admits exact prefixes and the verified lineage-A gaps', () => {
  const files = ['0001_schema.sql', '0002_core.sql', '0003_identity.sql', '0004_sales.sql', '0027_return_conservation.sql', '0062_remaining_tip_void.sql', '0071_support_report_history.sql', '0129_local_period_close_parity.sql', '0272_last.sql', '0273_next.sql']
  assert.deepEqual([...validateMigrationHistory(files, [])], [])
  assert.deepEqual([...validateMigrationHistory(files, ['0001_schema.sql', '0002_core.sql'])], [])
  const gaps = validateMigrationHistory(files, ['0001_schema.sql', '0003_identity.sql', '0004_sales.sql', '0272_last.sql'])
  assert.deepEqual([...gaps].sort(), ['0002_core.sql', '0027_return_conservation.sql', '0062_remaining_tip_void.sql', '0071_support_report_history.sql', '0129_local_period_close_parity.sql'])
  // NEXT-03: partial subsets of the lineage gaps are unproved histories.
  assert.throws(
    () => validateMigrationHistory(files, ['0001_schema.sql', '0003_identity.sql', '0004_sales.sql', '0027_return_conservation.sql', '0272_last.sql']),
    /Migration history gap/
  )
})

test('history validation refuses unknown gaps, disorder and foreign migrations', () => {
  const files = ['0001_schema.sql', '0009_unrelated.sql', '0010_next.sql']
  assert.throws(() => validateMigrationHistory(files, ['0001_schema.sql', '0010_next.sql']), /Migration history gap/)
  assert.throws(() => validateMigrationHistory(files, ['0010_next.sql', '0001_schema.sql']), /out of order/)
  assert.throws(() => validateMigrationHistory(files, ['9999_foreign.sql']), /Migration history mismatch/)
})

test('all 31 predecessor gap subsets fail except the complete proved lineage', () => {
  const gaps = [...ADMITTED_LINEAGE_GAPS].sort()
  const files = ['0001_schema.sql', ...gaps, '0275_lineage_a_reconciliation.sql']
  for (let mask = 1; mask < 1 << gaps.length; mask++) {
    const removed = new Set(gaps.filter((_, index) => mask & (1 << index)))
    const history = files.filter((file) => !removed.has(file))
    if (removed.size === gaps.length) assert.deepEqual([...validateMigrationHistory(files, history)].sort(), gaps)
    else assert.throws(() => validateMigrationHistory(files, history), /partial predecessor-lineage gap set/)
  }
})

test('admits verified predecessor blobs only for their own repaired files', () => {
  // 345d6291 lineage (LF + CRLF) for 0003, 0062, 0129.
  assert.equal(acceptedMigrationChecksums('0003_identity.sql', 'current bytes').has('a0763681a6d9f4536e7c6109387a8eecffea0bda8edd86eebd405509bb7a5a79'), true)
  assert.equal(acceptedMigrationChecksums('0003_identity.sql', 'current bytes').has('46e71b396d3ce3d365968cdde6c231ecd21349c073d25e28c4e0d93c7df6d777'), true)
  assert.equal(acceptedMigrationChecksums('0062_remaining_tip_void.sql', 'current bytes').has('aeca4ee9bc1abfda412583e82b5327c7525ebf51d91e2f41fd3d146d67c22435'), true)
  assert.equal(acceptedMigrationChecksums('0129_local_period_close_parity.sql', 'current bytes').has('265afcf92bc5504647b6754f22b049f4213ac1fc626f0906e4cfd106a3857710'), true)
  // 3385c41d lineage (LF + CRLF) for 0209, 0245, 0246.
  assert.equal(acceptedMigrationChecksums('0209_period_close_parity_and_allowlist_repair.sql', 'current bytes').has('1037951a6a1fcc63cf9721a3efb1aa39bd116b0901f3026ee54d2b8b3755dcc5'), true)
  assert.equal(acceptedMigrationChecksums('0245_tip_only_void.sql', 'current bytes').has('db6f9cf81560d754f8fe8b67dfe3f9b439e5ddd6f7b79a970d4e5a9cb329c325'), true)
  assert.equal(acceptedMigrationChecksums('0246_tip_only_void_before_guard.sql', 'current bytes').has('ea3e6dd8c9e71cc85cd00cb8e9ce60b9785f17dc2c0a05428ecba6719604e86e'), true)
  // A predecessor hash must never validate a different file.
  assert.equal(acceptedMigrationChecksums('0004_example.sql', 'current bytes').has('a0763681a6d9f4536e7c6109387a8eecffea0bda8edd86eebd405509bb7a5a79'), false)
  assert.equal(acceptedMigrationChecksums('0003_identity.sql', 'current bytes').has('1037951a6a1fcc63cf9721a3efb1aa39bd116b0901f3026ee54d2b8b3755dcc5'), false)
})
