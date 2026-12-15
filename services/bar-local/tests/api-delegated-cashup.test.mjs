import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApiHarness } from './api-harness.mjs'
import { hashPin } from '../dist/pin.js'
import { TEST_SETUP_SECRET, sha256Text } from './harness.mjs'

test('delegated personal Till close validates the selected staff PIN over HTTP and keeps replay blind', async (t) => {
  const h = await createApiHarness(t)
  const setup = await h.request('/v1/setup/owner', { body: {
    setup_secret: TEST_SETUP_SECRET, business_name: 'Delegated handover fixture', outlet_name: 'Main',
    owner_name: 'Owner', pin: '1234', device_name: 'Local test till',
  } })
  assert.equal(setup.status, 201, JSON.stringify(setup.body))
  const deviceToken = setup.stagedDeviceToken
  const deviceId = setup.body.device_id
  const ownerLogin = await h.request('/v1/sessions', { deviceToken, body: { email: 'owner@example.test', password: 'test owner password 123' } })
  assert.equal(ownerLogin.status, 201, JSON.stringify(ownerLogin.body))
  const ownerToken = ownerLogin.body.session_token
  const scope = { authority_id: setup.body.authority_id, authority_epoch: setup.body.authority_epoch,
    business_id: setup.body.business_id, outlet_id: setup.body.outlet_id, device_id: deviceId }
  const envelope = (command, payload, operationId = randomUUID()) => ({ contract_version: 1, operation_id: operationId, command, ...scope, payload })
  const ownerAuth = { token: ownerToken, deviceId }
  const product = await h.request('/v1/commands', { ...ownerAuth, body: envelope('catalogue.upsert', {
    sku: 'HANDOVER-ITEM', name: 'Handover test item', price: '1.00', tax_rate: '0', track_stock: false,
  }) })
  assert.equal(product.body.outcome, 'committed_local', JSON.stringify(product.body))

  const verifier = hashPin('2468', 100000)
  const target = (await h.migrator.query(`INSERT INTO bar_local.staff(business_id,display_name,role,capabilities,pin_hash,pin_salt,pin_iterations)
    VALUES($1,'Cashier One','manager',ARRAY['pos.view','pos.manage','pos.cashup'],$2,$3,$4) RETURNING id`,
  [setup.body.business_id, verifier.pin_hash, verifier.pin_salt, verifier.pin_iterations])).rows[0].id
  const targetLogin = await h.request('/v1/sessions', { deviceToken, body: { staff_id: target, pin: '2468' } })
  assert.equal(targetLogin.status, 201, JSON.stringify(targetLogin.body))
  const opened = await h.request('/v1/commands', {
    token: targetLogin.body.session_token, deviceId,
    body: envelope('shift.open', { opening_float: '10.00' }),
  })
  assert.equal(opened.body.outcome, 'committed_local', JSON.stringify(opened.body))
  const shiftId = opened.body.result.shift_id
  await h.migrator.query("SELECT bar_local.service_install_signed_entitlement($1,$2,(SELECT business_id FROM bar_local.authority WHERE singleton),(SELECT entitlement_version+1 FROM bar_local.authority WHERE singleton),ARRAY['bar_accounting_workforce'],'test-key',now(),NULL,$3)", [sha256Text(ownerToken), deviceId, sha256Text('fixture-entitlement-delegated-cashup')])
  // Attendance is self-service under the staff member's own PIN approval
  // (0124/0143): an owner clock-in for another person without it refuses.
  const clockInOperation = envelope('workforce.attendance.self.clock.in', { trading_shift_id: shiftId })
  const clockProof = await h.request('/v1/approvals', {
    token: targetLogin.body.session_token, deviceId,
    body: { operation: clockInOperation, capability: 'pos.view', pin: '2468', approver_staff_id: target },
  })
  assert.equal(clockProof.status, 201, JSON.stringify(clockProof.body))
  const attendance = await h.request('/v1/commands', {
    token: targetLogin.body.session_token, deviceId,
    body: { ...clockInOperation, payload: { ...clockInOperation.payload, approval_id: clockProof.body.approval_id } },
  })
  assert.equal(attendance.body.outcome, 'committed_local', JSON.stringify(attendance.body))
  const attendanceId = attendance.body.result.attendance_id
  const operationId = randomUUID()
  const operation = envelope('cashup.delegated_handover', {
    shift_id: shiftId, expected_shift_version: 1, counted_cash: '42.10', notes: null, attendance_id: attendanceId,
  }, operationId)

  const before = (await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.approvals')).rows[0].n
  const wrongPin = await h.request('/v1/approvals', { ...ownerAuth, body: {
    operation, capability: 'pos.cashup', pin: '9999', approver_staff_id: target,
  } })
  assert.equal(wrongPin.status, 401, JSON.stringify(wrongPin.body))
  assert.equal((await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.approvals')).rows[0].n, before)

  const proof = await h.request('/v1/approvals', { ...ownerAuth, body: {
    operation, capability: 'pos.cashup', pin: '2468', approver_staff_id: target,
  } })
  assert.equal(proof.status, 201, JSON.stringify(proof.body))
  assert.equal((await h.migrator.query('SELECT approved_by FROM bar_local.approvals WHERE id=$1', [proof.body.approval_id])).rows[0].approved_by, target)
  const submitted = await h.request('/v1/commands', { ...ownerAuth, body: {
    ...operation, payload: { ...operation.payload, approval_id: proof.body.approval_id },
  } })
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body))
  assert.equal(submitted.body.outcome, 'committed_local', JSON.stringify(submitted.body))
  assert.equal(submitted.body.result.status, 'submitted')
  assert.equal(submitted.body.result.attendance_id, attendanceId)
  assert.equal(submitted.body.result.attendance_status, 'closed')
  assert.equal((await h.migrator.query('SELECT status FROM bar_local.workforce_attendance WHERE id=$1',[attendanceId])).rows[0].status,'closed')
  assert.equal(Number(submitted.body.result.counted_cash), 42.1)
  assert.equal('expected_cash' in submitted.body.result, false)
  assert.equal('variance' in submitted.body.result, false)

  const records = await h.migrator.query(`SELECT s.status AS shift_status,c.status AS cashup_status,c.submitted_by,c.counted_cash,c.expected_cash,c.variance
    FROM bar_local.shifts s JOIN bar_local.cashups c ON c.shift_id=s.id WHERE s.id=$1`, [shiftId])
  assert.deepEqual(records.rows[0], {
    shift_status: 'closed', cashup_status: 'submitted', submitted_by: target,
    counted_cash: '42.10', expected_cash: '10.00', variance: '32.10',
  })
  assert.equal(ownerLogin.body.staff.staff_id, setup.body.owner_staff_id, 'the staff PIN approval must not replace the signed-in manager session')

  const replay = await h.request('/v1/commands', { ...ownerAuth, body: {
    ...operation, payload: { ...operation.payload, approval_id: proof.body.approval_id },
  } })
  assert.equal(replay.status, 200, JSON.stringify(replay.body))
  assert.equal(replay.body.outcome, 'committed_local')
  assert.equal(replay.body.replayed, true)
  assert.equal((await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.cashups WHERE shift_id=$1', [shiftId])).rows[0].n, 1)
})
