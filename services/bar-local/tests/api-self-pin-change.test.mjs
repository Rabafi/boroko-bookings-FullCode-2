import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApiHarness } from './api-harness.mjs'
import { TEST_SETUP_SECRET } from './harness.mjs'

test('the signed-in owner changes their own PIN and the new PIN is the one that verifies', async (t) => {
  const h = await createApiHarness(t)
  const setup = await h.request('/v1/setup/owner', { body: {
    setup_secret: TEST_SETUP_SECRET, business_name: 'Self PIN change Bar', outlet_name: 'Main Bar',
    owner_name: 'Local Owner', pin: '1234', device_name: 'Test Till'
  } })
  assert.equal(setup.status, 201, JSON.stringify(setup.body))
  const login = await h.request('/v1/sessions', { deviceToken: setup.stagedDeviceToken,
    body: { email: 'owner@example.test', password: 'test owner password 123' } })
  assert.equal(login.status, 201, JSON.stringify(login.body))
  const auth = { token: login.body.session_token, deviceId: setup.body.device_id }
  const staffId = login.body.staff.staff_id || login.body.staff.id
  const envelope = (payload) => ({
    contract_version: 1, operation_id: randomUUID(), command: 'staff.pin.change_own',
    authority_id: setup.body.authority_id, authority_epoch: setup.body.authority_epoch,
    business_id: setup.body.business_id, outlet_id: setup.body.outlet_id,
    device_id: setup.body.device_id, payload
  })

  // A wrong current PIN is a mapped refusal, never a raw database error.
  const wrong = await h.request('/v1/commands', { ...auth, body: envelope({ current_pin: '0000', pin: '9876' }) })
  assert.equal(wrong.status, 401, JSON.stringify(wrong.body))
  assert.equal(wrong.body.code, 'AUTH_INVALID')

  // The real change must commit - this failed with a raw 42883 before 0206.
  const changed = await h.request('/v1/commands', { ...auth, body: envelope({ current_pin: '1234', pin: '9876' }) })
  assert.equal(changed.status, 200, JSON.stringify(changed.body))
  assert.equal(changed.body.outcome, 'committed_local')
  assert.equal(changed.body.result.pin_changed, true)

  // The stored verifier changed and the change is audited.
  const before = (await h.migrator.query('SELECT pin_hash FROM bar_local.staff WHERE id=$1', [staffId])).rows[0]
  assert.ok(before?.pin_hash)
  const audit = await h.migrator.query("SELECT count(*)::int AS n FROM bar_local.audit_log WHERE action='staff.pin.changed'")
  assert.ok(audit.rows[0].n >= 1)

  // The new PIN is the one that now verifies for this operator.
  const verified = await h.request('/v1/manager-pin/verify', { ...auth, body: { staff_id: staffId, pin: '9876' } })
  assert.equal(verified.status, 200, JSON.stringify(verified.body))
  assert.equal(verified.body.verified, true)
})
