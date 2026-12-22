import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, sha256Json, sha256Text } from './harness.mjs'

const caps = ['pos.view', 'pos.manage', 'pos.cashup', 'staff.manage']

async function openPeriod(h) {
  const opened = await h.call('cmd_drawer_period_open', h.envelope('drawer.period.open', { opening_float: '100.00' }))
  assert.equal(opened.ok, true, JSON.stringify(opened.error))
  return opened.result.period_id
}

async function clockIn(h, staffId, shiftId) {
  const env = h.envelope('workforce.clock.in', { staff_id: staffId, trading_shift_id: shiftId })
  const hash = sha256Json(env.payload)
  env.payload.approval_id = await h.approve('staff.manage', hash, { approverStaffId: staffId })
  const result = await h.call('cmd_workforce_clock_in', env, { approvalHash: hash })
  assert.equal(result.ok, true, JSON.stringify(result.error))
  return result.result.attendance_id
}

async function handover(h, payload, { approverStaffId, approverTokenHash } = {}) {
  const hash = sha256Json(payload)
  // consume_drawer_approval binds the approval to the outgoing operator:
  // they must enter their own PIN for this exact handover.
  const approval = await h.approve('pos.view', hash, { approverStaffId, tokenHash: approverTokenHash })
  const env = h.envelope('drawer.period.handover', { ...payload, approval_id: approval })
  const result = await h.call('cmd_drawer_period_handover', env, { tokenHash: h.managerTokenHash, approvalHash: hash })
  return { env, hash, result }
}

test('shared handover without attendance link is refused atomically; linked handover closes both (R08)', async (t) => {
  const h = await createHarness(t, { managerCapabilities: caps, entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'] })
  const shift = await h.openShift('100.00')
  const attendance = await clockIn(h, h.ownerStaffId, shift)
  await openPeriod(h)

  // The stranded-exit reproduction: ordinary submit without attendance_id.
  const stranded = await handover(h, { shift_id: shift, expected_shift_version: 1, counted_cash: '100.00', notes: 'blind count' }, { approverStaffId: h.ownerStaffId })
  assert.equal(stranded.result.ok, false, JSON.stringify(stranded.result))
  assert.equal(stranded.result.error?.code, 'ATTENDANCE_LINK_REQUIRED')
  // Nothing partial: shift and attendance remain open, no count recorded.
  assert.equal((await h.migrator.query('SELECT status FROM bar_local.shifts WHERE id=$1', [shift])).rows[0].status, 'open')
  assert.equal((await h.migrator.query('SELECT status FROM bar_local.workforce_attendance WHERE id=$1', [attendance])).rows[0].status, 'open')
  assert.equal((await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.drawer_counts')).rows[0].n, 0)

  // Same-id replay returns the recorded refusal.
  const replay = await h.call('cmd_drawer_period_handover', stranded.env, { tokenHash: h.managerTokenHash, approvalHash: stranded.hash })
  assert.equal(replay.ok, false)
  assert.equal(replay.error?.code, 'ATTENDANCE_LINK_REQUIRED')
  assert.equal(replay.replayed, true)

  // Paired handover closes shift and attendance together, period stays open.
  const paired = await handover(h, {
    shift_id: shift, expected_shift_version: 1, counted_cash: '100.00', notes: 'blind count', attendance_id: attendance
  }, { approverStaffId: h.ownerStaffId })
  assert.equal(paired.result.ok, true, JSON.stringify(paired.result.error))
  assert.equal(paired.result.result.attendance_id, attendance)
  assert.equal(paired.result.result.attendance_status, 'closed')
  assert.equal((await h.migrator.query('SELECT status FROM bar_local.shifts WHERE id=$1', [shift])).rows[0].status, 'closed')
  const attState = await h.migrator.query('SELECT status, clock_out_operation_id FROM bar_local.workforce_attendance WHERE id=$1', [attendance])
  assert.equal(attState.rows[0].status, 'closed')
  assert.equal(attState.rows[0].clock_out_operation_id, paired.env.operation_id)
  assert.equal((await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.drawer_counts')).rows[0].n, 1)
  assert.equal((await h.migrator.query("SELECT status FROM bar_local.drawer_periods WHERE status='open'")).rows.length, 1)

  // Exactly-once replay of the successful paired close: same committed
  // result, no second count, attendance stays bound to the original op.
  const pairedReplay = await h.call('cmd_drawer_period_handover', paired.env, { tokenHash: h.managerTokenHash, approvalHash: paired.hash })
  assert.equal(pairedReplay.ok, true, JSON.stringify(pairedReplay.error))
  assert.equal(pairedReplay.replayed, true)
  assert.equal(pairedReplay.result.attendance_id, attendance)
  assert.equal(pairedReplay.result.attendance_status, 'closed')
  assert.equal((await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.drawer_counts')).rows[0].n, 1)
  assert.equal((await h.migrator.query('SELECT clock_out_operation_id FROM bar_local.workforce_attendance WHERE id=$1', [attendance])).rows[0].clock_out_operation_id, paired.env.operation_id)
  assert.equal((await h.migrator.query("SELECT status FROM bar_local.drawer_periods WHERE status='open'")).rows.length, 1)

  // Same operation ID with a changed payload is refused, never re-judged
  // as a fresh handover.
  await assert.rejects(
    h.call('cmd_drawer_period_handover', { ...paired.env, payload: { ...paired.env.payload, counted_cash: '99.00' } }, { tokenHash: h.managerTokenHash, approvalHash: paired.hash }),
    /different|idempotency|payload/i
  )
  assert.equal((await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.drawer_counts')).rows[0].n, 1)
})

test('verified no-attendance handover remains valid; foreign attendance still refused (R08)', async (t) => {
  const h = await createHarness(t, { managerCapabilities: caps, entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'] })
  await openPeriod(h)

  // Cashier with a trading shift but no attendance record.
  await h.seedShiftCatalogue()
  const cashier = await h.insertStaff('NoClock Cashier', 'cashier', caps)
  const token = sha256Text('noclock-cashier')
  await h.runtime.query('SELECT bar_local.service_create_session($1,$2,$3,$4)', [cashier, h.deviceId, h.outletId, token])
  const opened = await h.call('cmd_shift_open', h.envelope('shift.open', { opening_float: '0.00' }), { tokenHash: token })
  assert.equal(opened.ok, true, JSON.stringify(opened.error))
  const cashierShift = opened.result.shift_id

  const noAttendance = await handover(h, { shift_id: cashierShift, expected_shift_version: 1, counted_cash: '0.00', notes: null }, { approverStaffId: cashier, approverTokenHash: token })
  assert.equal(noAttendance.result.ok, true, JSON.stringify(noAttendance.result.error))
  assert.equal(noAttendance.result.result.attendance_id, undefined)
  assert.equal((await h.migrator.query('SELECT status FROM bar_local.shifts WHERE id=$1', [cashierShift])).rows[0].status, 'closed')

  // Another operator's attendance cannot be linked to this shift: the
  // delegate's own ATTENDANCE_STATE_CONFLICT path stays untouched.
  const ownerShift = await h.openShift('0.00')
  const foreignAttendance = await clockIn(h, h.ownerStaffId, ownerShift)
  const cashierShift2 = (await h.call('cmd_shift_open', h.envelope('shift.open', { opening_float: '0.00' }), { tokenHash: token })).result.shift_id
  const wrongLink = await handover(h, {
    shift_id: cashierShift2, expected_shift_version: 1, counted_cash: '0.00', notes: null, attendance_id: foreignAttendance
  }, { approverStaffId: cashier, approverTokenHash: token })
  assert.equal(wrongLink.result.ok, false)
  assert.equal(wrongLink.result.error?.code, 'ATTENDANCE_STATE_CONFLICT')
  assert.equal((await h.migrator.query('SELECT status FROM bar_local.workforce_attendance WHERE id=$1', [foreignAttendance])).rows[0].status, 'open')
  assert.equal((await h.migrator.query('SELECT status FROM bar_local.shifts WHERE id=$1', [cashierShift2])).rows[0].status, 'open')
})
