import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, sha256Json, sha256Text } from './harness.mjs'

test('Basic operators can clock themselves in and out while delegated workforce stays gated', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: [] })
  const addOperator = async (name) => {
    const staffId = await h.insertStaff(name, 'cashier', ['pos.view', 'pos.manage'])
    const tokenHash = sha256Text(`basic-attendance-${staffId}`)
    await h.runtime.query('SELECT bar_local.service_create_session($1,$2,$3,$4)', [staffId, h.deviceId, h.outletId, tokenHash])
    return { staffId, tokenHash }
  }
  const first = await addOperator('First Basic cashier')
  const second = await addOperator('Second Basic cashier')
  const clockIn = async (operator) => {
    const envelope = h.envelope('workforce.attendance.self.clock.in', {})
    const approvalHash = sha256Json(envelope.payload)
    envelope.payload.approval_id = await h.approve('pos.view', approvalHash, {
      approverStaffId: operator.staffId, tokenHash: operator.tokenHash
    })
    const result = await h.call('cmd_workforce_attendance_self_clock_in', envelope, { tokenHash: operator.tokenHash, approvalHash })
    assert.equal(result.ok, true, JSON.stringify(result.error))
    const replay = await h.call('cmd_workforce_attendance_self_clock_in', envelope, { tokenHash: operator.tokenHash, approvalHash })
    assert.equal(replay.replayed, true)
    assert.equal(replay.result.attendance_id, result.result.attendance_id)
    return result.result.attendance_id
  }
  const firstId = await clockIn(first)
  const secondId = await clockIn(second)
  const mine = await h.query('workforce.attendance.self', {}, { tokenHash: first.tokenHash })
  assert.deepEqual(mine.data.map(row => row.attendance_id), [firstId])
  await assert.rejects(h.query('workforce.attendance.self', { staff_id: second.staffId }, { tokenHash: first.tokenHash }))
  await assert.rejects(h.query('workforce.attendance.current', {}, { tokenHash: first.tokenHash }))

  const foreign = h.envelope('workforce.attendance.self.clock.out', { attendance_id: secondId })
  const foreignHash = sha256Json(foreign.payload)
  foreign.payload.approval_id = await h.approve('pos.view', foreignHash, {
    approverStaffId: first.staffId, tokenHash: first.tokenHash
  })
  const denied = await h.call('cmd_workforce_attendance_self_clock_out', foreign, { tokenHash: first.tokenHash, approvalHash: foreignHash })
  assert.equal(denied.ok, false)
  assert.equal(denied.error.code, 'ATTENDANCE_NOT_FOUND')

  const out = h.envelope('workforce.attendance.self.clock.out', { attendance_id: firstId })
  const outHash = sha256Json(out.payload)
  out.payload.approval_id = await h.approve('pos.view', outHash, { approverStaffId: first.staffId, tokenHash: first.tokenHash })
  const closed = await h.call('cmd_workforce_attendance_self_clock_out', out, { tokenHash: first.tokenHash, approvalHash: outHash })
  assert.equal(closed.ok, true, JSON.stringify(closed.error))
  assert.equal(closed.result.status, 'closed')
  assert.equal((await h.query('workforce.attendance.self', {}, { tokenHash: first.tokenHash })).data.length, 0)
  assert.equal((await h.query('workforce.attendance.self', {}, { tokenHash: second.tokenHash })).data[0].attendance_id, secondId)
  await assert.rejects(h.call('cmd_workforce_clock_in', h.envelope('workforce.clock.in', { staff_id: first.staffId })),
    error => error.detail === 'ENTITLEMENT_DENIED' || /ENTITLEMENT_DENIED/.test(String(error.message)))
  const audit = await h.migrator.query(`SELECT action FROM bar_local.audit_log WHERE action IN
    ('workforce.attendance.clocked_in','workforce.attendance.clocked_out') ORDER BY id`)
  assert.deepEqual(audit.rows.map(row => row.action), ['workforce.attendance.clocked_in', 'workforce.attendance.clocked_in', 'workforce.attendance.clocked_out'])
})
