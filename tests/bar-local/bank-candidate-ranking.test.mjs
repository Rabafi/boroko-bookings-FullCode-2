import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeBankReference, rankBankCandidates } from '../../src/renderer/src/components/restaurant-accounting/barLocalBankReconciliationApi.js'

test('reference normalization trims/cases but retains leading zeros (W12a)', () => {
  assert.equal(normalizeBankReference(' 0042 ref '), '0042 REF')
  assert.equal(normalizeBankReference('a  b'), 'A B')
  assert.equal(normalizeBankReference(''), '')
  assert.equal(normalizeBankReference(null), '')
})

test('exact reference match ranks first with reason; ties stay explicit (W12a)', () => {
  const line = { external_ref: 'pay-0042', statement_date: '2026-12-10' }
  const ranked = rankBankCandidates([
    { id: 'c2', reference: 'PAY-0042', entry_date: '2026-12-09' },
    { id: 'c1', reference: 'PAY-0042', entry_date: '2026-12-10' },
    { id: 'c3', reference: null, entry_date: '2026-12-10' },
    { id: 'c4', reference: 'OTHER', entry_date: '2026-12-01' }
  ], line)
  assert.deepEqual(ranked.map((c) => c.id), ['c1', 'c2', 'c3', 'c4'])
  assert.match(ranked[0].reason, /Same reference/)
  assert.match(ranked[1].reason, /one day earlier/)
  assert.equal(ranked[2].reason, 'Same date')
})

test('two missing references never match (W12a)', () => {
  const ranked = rankBankCandidates([
    { id: 'x2', reference: null, entry_date: '2026-12-05' },
    { id: 'x1', reference: '', entry_date: '2026-12-09' }
  ], { external_ref: null, statement_date: '2026-12-10' })
  assert.equal(ranked[0].reason, 'Paid one day earlier')
  assert.deepEqual(ranked.map((c) => c.id), ['x1', 'x2'])
})
