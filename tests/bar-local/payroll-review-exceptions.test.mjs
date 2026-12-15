import test from 'node:test'
import assert from 'node:assert/strict'
import { derivePayrollReviewExceptions } from '../../src/renderer/src/components/restaurant-accounting/barLocalPayrollApi.js'

const period = { periodStart: '2026-12-01', periodEnd: '2026-12-31' }
const roster = (id, staff_id, version, disposition, status) => ({ id, staff_id, version, disposition, status })

test('missing roster decision and pending roster approval are exceptions (W12c)', () => {
  const result = derivePayrollReviewExceptions({
    ...period,
    employees: [{ id: 'a', name: 'Ana Missing' }, { id: 'b', name: 'Ben Pending' }],
    rosterRows: [roster('r-b', 'b', 1, 'included', 'pending')],
    terms: [], timeInputs: []
  })
  assert.equal(result.total, 2)
  assert.deepEqual(result.exceptions.map((e) => [e.staff_id, e.kind, e.action.type]), [
    ['a', 'missing_roster_decision', 'roster'],
    ['b', 'pending_roster_approval', 'roster_approve']
  ])
  assert.equal(result.exceptions[1].action.record_id, 'r-b')
  assert.deepEqual(result.counts, { missing_roster_decision: 1, pending_roster_approval: 1 })
})

test('latest roster version wins; a superseded latest version counts as missing (W12c)', () => {
  const result = derivePayrollReviewExceptions({
    ...period,
    employees: [{ id: 'a', name: 'Ana' }, { id: 'b', name: 'Ben' }],
    rosterRows: [
      roster('r-a1', 'a', 1, 'excluded', 'pending'),
      roster('r-a2', 'a', 2, 'included', 'approved'),
      roster('r-b1', 'b', 1, 'included', 'approved'),
      roster('r-b2', 'b', 2, 'included', 'superseded')
    ],
    terms: [{ id: 't-a', staff_id: 'a', status: 'approved', effective_from: '2026-12-01', effective_to: '' }],
    timeInputs: [{ id: 'h-a', staff_id: 'a', status: 'approved', period_start: '2026-12-01', period_end: '2026-12-31' }]
  })
  assert.deepEqual(result.exceptions.map((e) => [e.staff_id, e.kind]), [['b', 'missing_roster_decision']])
})

test('approved-included employees need exactly one covering approved terms and exact-period approved hours (W12c)', () => {
  const result = derivePayrollReviewExceptions({
    ...period,
    employees: [
      { id: 'covered', name: 'Covered' }, { id: 'expired', name: 'Expired' },
      { id: 'late', name: 'Late Start' }, { id: 'excluded', name: 'Excluded' },
      { id: 'pendingonly', name: 'Pending Only' }, { id: 'duplicated', name: 'Duplicated' }
    ],
    rosterRows: [
      roster('r1', 'covered', 1, 'included', 'approved'),
      roster('r2', 'expired', 1, 'included', 'approved'),
      roster('r3', 'late', 1, 'included', 'approved'),
      roster('r4', 'excluded', 1, 'excluded', 'approved'),
      roster('r5', 'pendingonly', 1, 'included', 'approved'),
      roster('r6', 'duplicated', 1, 'included', 'approved')
    ],
    terms: [
      { id: 't-covered', staff_id: 'covered', status: 'approved', effective_from: '2026-11-15', effective_to: '2026-12-31' },
      { id: 't-expired', staff_id: 'expired', status: 'approved', effective_from: '2026-12-01', effective_to: '2026-12-15' },
      { id: 't-late', staff_id: 'late', status: 'approved', effective_from: '2026-12-16', effective_to: '' },
      { id: 't-pending', staff_id: 'pendingonly', status: 'pending', effective_from: '2026-12-01', effective_to: '' },
      { id: 't-dup1', staff_id: 'duplicated', status: 'approved', effective_from: '2026-12-01', effective_to: '' },
      { id: 't-dup2', staff_id: 'duplicated', status: 'approved', effective_from: '2026-11-01', effective_to: '2027-01-31' }
    ],
    timeInputs: [
      { id: 'h-covered', staff_id: 'covered', status: 'approved', period_start: '2026-12-01', period_end: '2026-12-31' },
      { id: 'h-expired', staff_id: 'expired', status: 'approved', period_start: '2026-12-01', period_end: '2026-12-31' },
      { id: 'h-late', staff_id: 'late', status: 'approved', period_start: '2026-12-01', period_end: '2026-12-31' },
      { id: 'h-pending', staff_id: 'pendingonly', status: 'pending', period_start: '2026-12-01', period_end: '2026-12-31' },
      { id: 'h-dup1', staff_id: 'duplicated', status: 'approved', period_start: '2026-12-01', period_end: '2026-12-31' },
      { id: 'h-dup2', staff_id: 'duplicated', status: 'approved', period_start: '2026-12-01', period_end: '2026-12-31' },
      { id: 'h-other-period', staff_id: 'covered', status: 'approved', period_start: '2026-11-01', period_end: '2026-11-30' }
    ]
  })
  assert.deepEqual(result.exceptions.map((e) => [e.staff_id, e.kind, e.action.type]), [
    ['expired', 'missing_approved_terms', 'terms'],
    ['late', 'missing_approved_terms', 'terms'],
    ['pendingonly', 'missing_approved_terms', 'terms_approve'],
    ['pendingonly', 'missing_approved_time', 'time_approve'],
    ['duplicated', 'multiple_approved_terms', 'terms'],
    ['duplicated', 'multiple_approved_time', 'time']
  ])
  assert.equal(result.exceptions.find((e) => e.staff_id === 'pendingonly' && e.kind === 'missing_approved_terms').action.record_id, 't-pending')
  assert.equal(result.exceptions.find((e) => e.staff_id === 'pendingonly' && e.kind === 'missing_approved_time').action.record_id, 'h-pending')
  assert.equal(result.total, 6)
})

test('rows for people outside the verified employee list contribute nothing (W12c)', () => {
  const result = derivePayrollReviewExceptions({
    ...period,
    employees: [{ id: 'a', name: 'Ana' }],
    rosterRows: [roster('r-a', 'a', 1, 'excluded', 'approved'), roster('r-x', 'someone-else', 1, 'included', 'pending')],
    terms: [{ id: 't-x', staff_id: 'someone-else', status: 'pending', effective_from: '2026-12-01', effective_to: '' }],
    timeInputs: []
  })
  assert.equal(result.total, 0)
  assert.deepEqual(result.counts, {})
})

test('unverified snapshot shapes or periods prove nothing (W12c)', () => {
  assert.equal(derivePayrollReviewExceptions(null), null)
  assert.equal(derivePayrollReviewExceptions({ ...period, employees: [], rosterRows: [], terms: null, timeInputs: [] }), null)
  assert.equal(derivePayrollReviewExceptions({ employees: [], rosterRows: [], terms: [], timeInputs: [], periodStart: '2026-12-31', periodEnd: '2026-12-01' }), null)
  assert.equal(derivePayrollReviewExceptions({ employees: [], rosterRows: [], terms: [], timeInputs: [], periodStart: 'not-a-date', periodEnd: '2026-12-01' }), null)
})

test('exceptions never carry salary, bank or performance detail (W12c)', () => {
  const result = derivePayrollReviewExceptions({
    ...period,
    employees: [{ id: 'a', name: 'Ana' }],
    rosterRows: [roster('r-a', 'a', 1, 'included', 'approved')],
    terms: [{
      id: 't-a', staff_id: 'a', status: 'pending', effective_from: '2026-12-01', effective_to: '',
      hourly_rate: '999.99', monthly_salary: '888888', bank_account_number: 'SECRET-ACCOUNT-1', performance_note: 'do-not-surface'
    }],
    timeInputs: [{ id: 'h-a', staff_id: 'a', status: 'pending', period_start: '2026-12-01', period_end: '2026-12-31', regular_hours: '999' }]
  })
  assert.equal(result.total, 2)
  const serialized = JSON.stringify(result)
  for (const secret of ['999.99', '888888', 'SECRET-ACCOUNT-1', 'do-not-surface']) {
    assert.equal(serialized.includes(secret), false, `exceptions leaked ${secret}`)
  }
})
