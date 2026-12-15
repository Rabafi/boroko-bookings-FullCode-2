import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApiHarness } from './api-harness.mjs'
import { TEST_SETUP_SECRET } from './harness.mjs'

test('an owner may approve their own staff-access change', async (t) => {
  const h = await createApiHarness(t)
  const setup = await h.request('/v1/setup/owner', { body: {
    setup_secret: TEST_SETUP_SECRET, business_name: 'Owner approval Bar', outlet_name: 'Main Bar',
    owner_name: 'Local Owner', pin: '1234', device_name: 'Test Till'
  } })
  assert.equal(setup.status, 201, JSON.stringify(setup.body))
  const login = await h.request('/v1/sessions', { deviceToken: setup.stagedDeviceToken,
    body: { email: 'owner@example.test', password: 'test owner password 123' } })
  assert.equal(login.status, 201, JSON.stringify(login.body))
  const auth = { token: login.body.session_token, deviceId: setup.body.device_id }
  const envelope = (command, payload) => ({
    contract_version: 1, operation_id: randomUUID(), command,
    authority_id: setup.body.authority_id, authority_epoch: setup.body.authority_epoch,
    business_id: setup.body.business_id, outlet_id: setup.body.outlet_id,
    device_id: setup.body.device_id, payload
  })

  const created = await h.request('/v1/commands', { ...auth, body: envelope('staff.create', {
    display_name: 'Approval Target', role: 'cashier', pin: '6789'
  }) })
  assert.equal(created.body.ok, true, JSON.stringify(created.body))
  const targetId = created.body.result.staff_id

  // The owner is both the maker and the approver here.
  const statusEnvelope = envelope('staff.status', { staff_id: targetId, status: 'suspended', reason: 'Owner test suspend' })
  const approval = await h.request('/v1/approvals', { ...auth, body: {
    operation: statusEnvelope, capability: 'staff.manage', pin: '1234'
  } })
  assert.equal(approval.status, 201, JSON.stringify(approval.body))
  assert.equal(typeof approval.body.approval_id, 'string')
  statusEnvelope.payload.approval_id = approval.body.approval_id

  const suspended = await h.request('/v1/commands', { ...auth, body: statusEnvelope })
  assert.equal(suspended.status, 200, JSON.stringify(suspended.body))
  assert.equal(suspended.body.ok, true, JSON.stringify(suspended.body.error))
  assert.equal(suspended.body.result.status, 'suspended')
})
