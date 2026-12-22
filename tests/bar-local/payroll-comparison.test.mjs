import test from 'node:test'
import assert from 'node:assert/strict'
import { comparePayrollRuns, priorEquivalentPayrollRun } from '../../src/renderer/src/components/restaurant-accounting/payrollComparison.js'

const a = '11111111-1111-4111-8111-111111111111'
const b = '22222222-2222-4222-8222-222222222222'
const hash = 'a'.repeat(64)
const line = (id, gross, tax, net) => ({ staff_id: id, staff_name: id === a ? 'Employee A' : 'Employee B',
  gross, tax, social_security: '0.00', pension: '0.00', health_fixed: '0.00', deductions: tax, net })
const run = (id, start, end, lines, gross, deductions, net) => ({ id, period_start: start, period_end: end,
  status: 'finalised', calculation_version: 'local-payroll-v1', snapshot_hash: hash, currency: 'BWP', roster_complete: true,
  roster: lines.map(row => ({ staff_id: row.staff_id, disposition: 'included' })), lines,
  gross_total: gross, deductions_total: deductions, net_total: net })
const previous = run('previous', '2024-02-01', '2024-02-29', [line(a, '100.00', '10.00', '90.00')], '100.00', '10.00', '90.00')
const current = run('current', '2024-03-01', '2024-03-31', [line(a, '90.00', '9.00', '81.00'), line(b, '20.00', '2.00', '18.00')], '110.00', '11.00', '99.00')

test('compare equivalent frozen monthly payrolls by component and employee', () => {
  assert.equal(priorEquivalentPayrollRun(current, [previous])?.id, 'previous')
  const result = comparePayrollRuns(current, previous)
  assert.equal(result.totals.gross, '10.00')
  assert.equal(result.totals.net, '9.00')
  assert.equal(result.employees[0].delta.gross, '-10.00')
  assert.equal(result.employees[1].presence, 'current only')
})

test('comparison refuses ambiguous, incomplete, incompatible or inconsistent snapshots', () => {
  assert.equal(priorEquivalentPayrollRun(current, [previous, { ...previous, id: 'duplicate' }]), null)
  assert.equal(priorEquivalentPayrollRun(current, [{ ...previous, status: 'prepared' }]), null)
  assert.equal(priorEquivalentPayrollRun(current, [{ ...previous, period_end: '2024-02-30' }]), null)
  assert.throws(() => comparePayrollRuns(current, { ...previous, currency: 'USD' }), /comparable/)
  assert.throws(() => comparePayrollRuns(current, { ...previous, roster_complete: false }), /complete/)
  assert.throws(() => comparePayrollRuns(current, { ...previous, lines: [{ ...previous.lines[0], tax: null }] }), /missing/)
  assert.throws(() => comparePayrollRuns(current, { ...previous, net_total: '89.99' }), /reconcile/)
  assert.throws(() => comparePayrollRuns(current, { ...previous, roster: [...previous.roster, { staff_id: b, disposition: 'included' }] }), /reconcile/)
})
