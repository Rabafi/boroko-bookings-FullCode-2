import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, sha256Json } from './harness.mjs'

async function fixture(t) {
  const h = await createHarness(t, { managerCapabilities: ['pos.view', 'pos.manage', 'pos.cashup', 'staff.manage'], entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'] })
  const shift = await h.openShift('25.00')
  const clockEnvelope = h.envelope('workforce.clock.in', { staff_id: h.ownerStaffId, trading_shift_id: shift })
  const clockHash = sha256Json(clockEnvelope.payload)
  clockEnvelope.payload.approval_id = await h.approve('staff.manage', clockHash, { approverStaffId: h.ownerStaffId })
  const clocked = await h.call('cmd_workforce_clock_in', clockEnvelope, { approvalHash: clockHash })
  assert.equal(clocked.ok, true, JSON.stringify(clocked.error))
  return { h, shift, attendance: clocked.result.attendance_id }
}

async function approved(h, payload) {
  const hash = sha256Json(payload)
  const approval = await h.approve('pos.cashup', hash, { approverStaffId: h.ownerStaffId })
  return { envelope: h.envelope('cashup.delegated_handover', { ...payload, approval_id: approval }), options: { tokenHash: h.managerTokenHash, approvalHash: hash } }
}

test('one approved handover atomically submits blind cash-up, closes Till and attendance, and replays once', async (t) => {
  const { h, shift, attendance } = await fixture(t)
  const list = await h.query('cashup.delegated_candidates', {}, { tokenHash: h.managerTokenHash })
  assert.equal(list.data[0].attendance_id, attendance)
  const { envelope, options } = await approved(h, { shift_id: shift, expected_shift_version: 1, counted_cash: '24.00', notes: null, attendance_id: attendance })
  const result = await h.call('cmd_cashup_delegated_handover', envelope, options)
  assert.equal(result.ok, true, JSON.stringify(result.error))
  assert.equal(result.result.attendance_id, attendance)
  assert.equal(result.result.attendance_status, 'closed')
  assert.doesNotMatch(JSON.stringify(result.result), /expected_cash|variance/)
  const replay = await h.call('cmd_cashup_delegated_handover', envelope, options)
  assert.equal(replay.replayed, true)
  assert.deepEqual(replay.receipt, result.receipt)
  assert.equal((await h.migrator.query('SELECT status FROM bar_local.shifts WHERE id=$1', [shift])).rows[0].status, 'closed')
  const state = await h.migrator.query('SELECT status,clock_out_operation_id FROM bar_local.workforce_attendance WHERE id=$1', [attendance])
  assert.equal(state.rows[0].status, 'closed')
  assert.equal(state.rows[0].clock_out_operation_id, envelope.operation_id)
  assert.equal((await h.migrator.query('SELECT count(*) FROM bar_local.cashups WHERE shift_id=$1', [shift])).rows[0].count, '1')
  assert.equal((await h.migrator.query("SELECT count(*) FROM bar_local.audit_log WHERE operation_id=$1 AND action='workforce.attendance.clocked_out'", [envelope.operation_id])).rows[0].count, '1')
})

test('another staff attendance is refused without closing either attendance or the counted shift', async (t) => {
  const { h, shift, attendance } = await fixture(t)
  const otherEnvelope = h.envelope('workforce.clock.in', { staff_id: h.managerStaffId })
  const otherHash = sha256Json(otherEnvelope.payload)
  otherEnvelope.payload.approval_id = await h.approve('staff.manage', otherHash, { approverStaffId: h.managerStaffId })
  const other = await h.call('cmd_workforce_clock_in', otherEnvelope, { approvalHash: otherHash })
  assert.equal(other.ok, true, JSON.stringify(other.error))
  const { envelope, options } = await approved(h, { shift_id: shift, expected_shift_version: 1, counted_cash: '25.00', notes: null, attendance_id: other.result.attendance_id })
  const result = await h.call('cmd_cashup_delegated_handover', envelope, options)
  assert.equal(result.error.code, 'ATTENDANCE_STATE_CONFLICT')
  assert.equal((await h.migrator.query('SELECT status FROM bar_local.workforce_attendance WHERE id=$1', [attendance])).rows[0].status, 'open')
  assert.equal((await h.migrator.query('SELECT status FROM bar_local.shifts WHERE id=$1', [shift])).rows[0].status, 'open')
  assert.equal((await h.migrator.query('SELECT count(*) FROM bar_local.cashups WHERE shift_id=$1', [shift])).rows[0].count, '0')
})

test('concurrent approved counts close the exact attendance once with one financial result', async (t) => {
  const { h, shift, attendance } = await fixture(t)
  const first = await approved(h, { shift_id: shift, expected_shift_version: 1, counted_cash: '25.00', notes: null, attendance_id: attendance })
  const second = await approved(h, { shift_id: shift, expected_shift_version: 1, counted_cash: '24.00', notes: null, attendance_id: attendance })
  const a = await h.newRuntimeClient(), b = await h.newRuntimeClient()
  const results = await Promise.all([
    h.callWith(a, 'cmd_cashup_delegated_handover', first.envelope, first.options),
    h.callWith(b, 'cmd_cashup_delegated_handover', second.envelope, second.options)
  ])
  assert.equal(results.filter((result) => result.ok === true).length, 1)
  assert.equal(results.filter((result) => result.ok === false).length, 1)
  assert.equal((await h.migrator.query('SELECT count(*) FROM bar_local.cashups WHERE shift_id=$1', [shift])).rows[0].count, '1')
  assert.equal((await h.migrator.query("SELECT count(*) FROM bar_local.audit_log WHERE action='workforce.attendance.clocked_out'", [])).rows[0].count, '1')
})
