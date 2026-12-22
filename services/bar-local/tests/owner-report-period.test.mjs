import test from 'node:test'
import assert from 'node:assert/strict'

// Node 24 can run the source directly during focused checks. Earlier supported
// versions use the normal service build output in the full suite.
const { isOwnerReportDate, ownerReportPeriodError } = await import(
  Number(process.versions.node.split('.')[0]) >= 24 ? '../src/ownerReportPeriod.ts' : '../dist/ownerReportPeriod.js'
)

test('owner report dates reject impossible calendar days before database queries', () => {
  for (const value of [null, '', '2026-02-29', '2026-02-30', '2026-04-31', '0000-01-01', '2026-13-01', '2026-1-01']) {
    assert.equal(isOwnerReportDate(value), false, String(value))
    assert.equal(ownerReportPeriodError(value, '2026-12-31'), 'invalid')
  }
  assert.equal(isOwnerReportDate('2024-02-29'), true)
  assert.equal(ownerReportPeriodError('2026-03-01', '2026-02-28'), 'invalid')
})

test('owner report periods enforce the inclusive 93-day limit', () => {
  assert.equal(ownerReportPeriodError('2026-01-01', '2026-01-01'), null)
  assert.equal(ownerReportPeriodError('2026-01-01', '2026-04-03'), null)
  assert.equal(ownerReportPeriodError('2026-01-01', '2026-04-04'), 'too_long')
  assert.equal(ownerReportPeriodError('2024-02-01', '2024-05-03'), null)
  assert.equal(ownerReportPeriodError('2024-02-01', '2024-05-04'), 'too_long')
})
