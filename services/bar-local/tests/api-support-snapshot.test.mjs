import test from 'node:test'
import assert from 'node:assert/strict'
import { createApiHarness } from './api-harness.mjs'
import { TEST_SETUP_SECRET } from './harness.mjs'

test('CC08 producer: authenticated generation allocates revisions, stores canonical payload, latest read verifies hash', async (t) => {
  const h = await createApiHarness(t)
  const setup = await h.request('/v1/setup/owner', { body: {
    setup_secret: TEST_SETUP_SECRET, business_name: 'Snapshot Bar', outlet_name: 'Main Bar',
    owner_name: 'Local Owner', pin: '1234', device_name: 'Test Till'
  } })
  assert.equal(setup.status, 201, JSON.stringify(setup.body))
  const login = await h.request('/v1/sessions', { deviceToken: setup.stagedDeviceToken,
    body: { email: 'owner@example.test', password: 'test owner password 123' } })
  assert.equal(login.status, 201, JSON.stringify(login.body))
  const auth = { token: login.body.session_token, deviceId: setup.body.device_id }

  const denied = await h.request('/v1/admin/support-snapshot', { method: 'POST', body: {} })
  assert.ok([401, 403].includes(denied.status), `unauthenticated generation refused (${denied.status})`)

  const first = await h.request('/v1/admin/support-snapshot', { ...auth, method: 'POST', body: {}, headers: { connection: 'close' } })
  assert.equal(first.status, 201, JSON.stringify(first.body))
  assert.equal(first.body.ok, true)
  assert.equal(first.body.snapshot.revision, 1)
  assert.match(first.body.snapshot.payload_hash, /^[0-9a-f]{64}$/)
  const payload = first.body.snapshot.payload
  assert.equal(payload.kind, 'bar-support-snapshot')
  assert.equal(payload.version, 1)
  assert.equal(payload.authority_id, setup.body.authority_id)
  assert.equal(payload.business_id, setup.body.business_id)
  assert.equal(payload.complete, true)
  assert.equal(payload.product_id, 'hospitality-pos')
  assert.ok(['assigned', 'unassigned'].includes(payload.licence.assignment_state))
  assert.equal(typeof payload.licence.installation_ack, 'boolean')
  assert.equal(payload.categories.licence.last_verified_sequence, payload.licence.signed_grant_version)

  const second = await h.request('/v1/admin/support-snapshot', { ...auth, method: 'POST', body: {}, headers: { connection: 'close' } })
  assert.equal(second.status, 201, JSON.stringify(second.body))
  assert.equal(second.body.snapshot.revision, 2, 'revision allocated monotonically under lock')

  const latest = await h.request('/v1/admin/support-snapshot', { ...auth, method: 'GET', headers: { connection: 'close' } })
  assert.equal(latest.status, 200, JSON.stringify(latest.body))
  assert.equal(latest.body.snapshot.revision, 2)
  assert.equal(latest.body.snapshot.payload_hash, second.body.snapshot.payload_hash)
  assert.equal(latest.body.snapshot.snapshot.revision, 2)

  // Let harness handles settle before teardown (Windows UV_HANDLE_CLOSING guard).
  await new Promise((resolve) => setTimeout(resolve, 500))
})
