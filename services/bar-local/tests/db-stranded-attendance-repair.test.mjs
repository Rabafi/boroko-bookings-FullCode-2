import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, sha256Json, sha256Text } from './harness.mjs'

const caps = ['pos.view', 'pos.manage', 'pos.cashup', 'staff.manage']

async function clockIn(h, staffId, shiftId, approverTokenHash = undefined) {
  const env = h.envelope('workforce.clock.in', { staff_id: staffId, trading_shift_id: shiftId })
  const hash = sha256Json(env.payload)
  env.payload.approval_id = await h.approve('staff.manage', hash, { approverStaffId: staffId, tokenHash: approverTokenHash })
  const result = await h.call('cmd_workforce_clock_in', env, { approvalHash: hash })
  assert.equal(result.ok, true, JSON.stringify(result.error))
  return result.result.attendance_id
}

test('stranded attendance is diagnosable and repairable only with evidence and independent review (R08)', async (t) => {
  const h = await createHarness(t, { managerCapabilities: caps, entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'] })
  const shift = await h.openShift('100.00')
  const attendance = await clockIn(h, h.ownerStaffId, shift)
  const period = await h.call('cmd_drawer_period_open', h.envelope('drawer.period.open', { opening_float: '100.00' }))
  assert.equal(period.ok, true, JSON.stringify(period.error))

  // Legacy stranded state: the pre-0250 delegate closes the shift without
  // attendance linkage (called as migrator; runtime EXECUTE was revoked).
  const legacyPayload = { shift_id: shift, expected_shift_version: 1, counted_cash: '100.00', notes: 'legacy blind count' }
  const legacyHash = sha256Json(legacyPayload)
  const legacyApproval = await h.approve('pos.view', legacyHash, { approverStaffId: h.ownerStaffId })
  const legacyEnv = h.envelope('drawer.period.handover', { ...legacyPayload, approval_id: legacyApproval })
  const legacy = await h.migrator.query(
    'SELECT bar_local.cmd_drawer_period_handover_before_attendance_link($1,$2,$3::jsonb,$4,$5) AS result',
    [h.ownerTokenHash, h.deviceId, JSON.stringify(legacyEnv), legacyHash, legacyHash]
  )
  assert.equal(legacy.rows[0].result.ok, true, JSON.stringify(legacy.rows[0].result))
  assert.equal((await h.migrator.query('SELECT status FROM bar_local.shifts WHERE id=$1', [shift])).rows[0].status, 'closed')
  assert.equal((await h.migrator.query('SELECT status FROM bar_local.workforce_attendance WHERE id=$1', [attendance])).rows[0].status, 'open')

  // Diagnostic lists exactly this record with evidence and no conflicts.
  const stranded = await h.query('workforce.attendance.stranded', {}, { tokenHash: h.managerTokenHash })
  assert.equal(stranded.complete, true)
  assert.equal(stranded.data.length, 1)
  assert.equal(stranded.data[0].attendance_id, attendance)
  assert.equal(stranded.data[0].staff_id, h.ownerStaffId)
  assert.equal(stranded.data[0].shift_status, 'closed')
  assert.equal(stranded.data[0].has_other_open_shift, false)
  assert.equal(Number(stranded.data[0].open_tab_count), 0)
  assert.equal(stranded.data[0].payroll_period_locked, false)
  assert.ok(stranded.data[0].handover_operation_id)

  const attRow = (await h.migrator.query('SELECT clocked_in_at, work_date FROM bar_local.workforce_attendance WHERE id=$1', [attendance])).rows[0]
  const shiftRow = (await h.migrator.query('SELECT closed_at FROM bar_local.shifts WHERE id=$1', [shift])).rows[0]
  const confirmedAt = shiftRow.closed_at instanceof Date ? shiftRow.closed_at.toISOString() : String(shiftRow.closed_at)

  // Independent supervisor approver (neither actor nor attendance owner).
  const supervisor = await h.insertStaff('Supervisor', 'manager', caps)
  const supervisorToken = sha256Text('repair-supervisor')
  await h.runtime.query('SELECT bar_local.service_create_session($1,$2,$3,$4)', [supervisor, h.deviceId, h.outletId, supervisorToken])

  const repair = async (payload, approverStaffId, approverTokenHash) => {
    const hash = sha256Json(payload)
    const approval = await h.approve('staff.manage', hash, { approverStaffId, tokenHash: approverTokenHash })
    const env = h.envelope('workforce.attendance.repair_clock_out', { ...payload, approval_id: approval })
    const result = await h.call('cmd_workforce_attendance_repair_clock_out', env, { tokenHash: h.managerTokenHash, approvalHash: hash })
    return { env, hash, result }
  }
  const basePayload = {
    attendance_id: attendance, confirmed_clocked_out_at: confirmedAt,
    reason: 'Shared drawer handover closed the Till shift at this time; attendance was left open by the legacy flow.'
  }

  // Short reason refuses.
  const shortReason = await repair({ ...basePayload, reason: 'short' }, supervisor, supervisorToken)
  assert.equal(shortReason.result.ok, false)
  assert.equal(shortReason.result.error?.code, 'VALIDATION_FAILED')

  // Attendance owner cannot approve their own correction.
  const selfApproval = await repair(basePayload, h.ownerStaffId, h.ownerTokenHash)
  assert.equal(selfApproval.result.ok, false)
  assert.equal(selfApproval.result.error?.code, 'APPROVAL_INVALID')

  // Finalised payroll period covering the work date blocks repair.
  const workDateRaw = attRow.work_date
  const workDate = workDateRaw instanceof Date ? workDateRaw.toISOString().slice(0, 10) : String(workDateRaw).slice(0, 10)
  const account = await h.migrator.query(
    'SELECT code FROM bar_local.accounting_accounts ORDER BY code LIMIT 1'
  )
  const accountCode = account.rows[0]?.code
  let lockRunId = null
  if (accountCode) {
    const run = await h.migrator.query(
      `INSERT INTO bar_local.payroll_runs (business_id, outlet_id, period_start, period_end, pay_date, status, expense_account_code, payable_account_code, created_by)
       VALUES ($1,$2,$3,$3,$3,'finalised',$4,$4,$5) RETURNING id`,
      [h.businessId, h.outletId, workDate, accountCode, h.ownerStaffId]
    )
    lockRunId = run.rows[0].id
    const locked = await repair(basePayload, supervisor, supervisorToken)
    assert.equal(locked.result.ok, false)
    assert.equal(locked.result.error?.code, 'PAYROLL_PERIOD_LOCKED')
    await h.migrator.query('DELETE FROM bar_local.payroll_runs WHERE id=$1', [lockRunId])
  }

  // Happy path: evidence-backed, independently approved repair closes time.
  const fixed = await repair(basePayload, supervisor, supervisorToken)
  assert.equal(fixed.result.ok, true, JSON.stringify(fixed.result.error))
  assert.equal(fixed.result.result.correction, true)
  const attState = await h.migrator.query('SELECT status, clock_out_note, clock_out_operation_id FROM bar_local.workforce_attendance WHERE id=$1', [attendance])
  assert.equal(attState.rows[0].status, 'closed')
  assert.match(attState.rows[0].clock_out_note, /^Manager-reviewed correction:/)
  assert.equal(attState.rows[0].clock_out_operation_id, fixed.env.operation_id)
  const audit = await h.migrator.query("SELECT count(*)::int AS n FROM bar_local.audit_log WHERE action='workforce.attendance.repaired' AND operation_id=$1", [fixed.env.operation_id])
  assert.equal(audit.rows[0].n, 1)

  // Replay returns the original committed result exactly once.
  const replay = await h.call('cmd_workforce_attendance_repair_clock_out', fixed.env, { tokenHash: h.managerTokenHash, approvalHash: fixed.hash })
  assert.equal(replay.replayed, true)
  assert.deepEqual(replay.receipt, fixed.result.receipt)

  // Diagnostic is now empty for this staff member.
  const after = await h.query('workforce.attendance.stranded', {}, { tokenHash: h.managerTokenHash })
  assert.equal(after.data.filter((row) => row.attendance_id === attendance).length, 0)
})

test('repair without handover evidence is refused (R08)', async (t) => {
  const h = await createHarness(t, { managerCapabilities: caps, entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'] })
  const shift = await h.openShift('0.00')
  const attendance = await clockIn(h, h.ownerStaffId, shift)
  const supervisor = await h.insertStaff('Supervisor Two', 'manager', caps)
  const supervisorToken = sha256Text('repair-supervisor-two')
  await h.runtime.query('SELECT bar_local.service_create_session($1,$2,$3,$4)', [supervisor, h.deviceId, h.outletId, supervisorToken])
  const attRow = (await h.migrator.query('SELECT clocked_in_at FROM bar_local.workforce_attendance WHERE id=$1', [attendance])).rows[0]
  const confirmed = new Date(new Date(attRow.clocked_in_at).getTime() + 60000).toISOString()
  const payload = {
    attendance_id: attendance, confirmed_clocked_out_at: confirmed,
    reason: 'Attempted repair without any committed handover evidence at all.'
  }
  const hash = sha256Json(payload)
  const approval = await h.approve('staff.manage', hash, { approverStaffId: supervisor, tokenHash: supervisorToken })
  const env = h.envelope('workforce.attendance.repair_clock_out', { ...payload, approval_id: approval })
  const result = await h.call('cmd_workforce_attendance_repair_clock_out', env, { tokenHash: h.managerTokenHash, approvalHash: hash })
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'ATTENDANCE_REPAIR_NOT_EVIDENCED')
  assert.equal((await h.migrator.query('SELECT status FROM bar_local.workforce_attendance WHERE id=$1', [attendance])).rows[0].status, 'open')
})
