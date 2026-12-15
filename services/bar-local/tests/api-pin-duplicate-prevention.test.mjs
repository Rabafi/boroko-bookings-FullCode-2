import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApiHarness } from './api-harness.mjs'
import { TEST_SETUP_SECRET } from './harness.mjs'

test('a PIN already used by another operator on the Bar cannot be set again', async (t) => {
  const h = await createApiHarness(t)
  const setup = await h.request('/v1/setup/owner', { body: {
    setup_secret: TEST_SETUP_SECRET, business_name: 'PIN Duplicate Bar', outlet_name: 'Main Bar',
    owner_name: 'Local Owner', pin: '1234', device_name: 'Test Till'
  } })
  assert.equal(setup.status, 201, JSON.stringify(setup.body))
  const login = await h.request('/v1/sessions', { deviceToken: setup.stagedDeviceToken,
    body: { email: 'owner@example.test', password: 'test owner password 123' } })
  assert.equal(login.status, 201, JSON.stringify(login.body))
  const auth = { token: login.body.session_token, deviceId: setup.body.device_id }
  const ownerStaffId = login.body.staff.staff_id || login.body.staff.id
  const envelope = (command, payload) => ({
    contract_version: 1, operation_id: randomUUID(), command,
    authority_id: setup.body.authority_id, authority_epoch: setup.body.authority_epoch,
    business_id: setup.body.business_id, outlet_id: setup.body.outlet_id,
    device_id: setup.body.device_id, payload
  })

  const createA = await h.request('/v1/commands', { ...auth, body: envelope('staff.create', { display_name: 'Cashier A', role: 'cashier', pin: '1111' }) })
  assert.equal(createA.status, 200, JSON.stringify(createA.body))
  assert.equal(createA.body.outcome, 'committed_local')

  // Second operator with the same PIN: refused, and nothing was created.
  const createB = await h.request('/v1/commands', { ...auth, body: envelope('staff.create', { display_name: 'Cashier B', role: 'cashier', pin: '1111' }) })
  assert.equal(createB.status, 400, JSON.stringify(createB.body))
  assert.equal(createB.body.code, 'VALIDATION_FAILED')
  assert.match(createB.body.message || '', /already used by another operator/)
  const bRows = await h.migrator.query("SELECT count(*)::int AS n FROM bar_local.staff WHERE display_name = 'Cashier B'")
  assert.equal(bRows.rows[0].n, 0)

  // Self PIN change onto another operator's PIN is refused the same way.
  const selfChange = await h.request('/v1/commands', { ...auth, body: envelope('staff.pin.change_own', { current_pin: '1234', pin: '1111' }) })
  assert.equal(selfChange.status, 400, JSON.stringify(selfChange.body))
  assert.match(selfChange.body.message || '', /already used by another operator/)
  const ownerPin = await h.request('/v1/manager-pin/verify', { ...auth, body: { staff_id: ownerStaffId, pin: '1234' } })
  assert.equal(ownerPin.body.verified, true)

  // Concurrent creates with the same new PIN: exactly one commits.
  const [race1, race2] = await Promise.all([
    h.request('/v1/commands', { ...auth, body: envelope('staff.create', { display_name: 'Racer One', role: 'cashier', pin: '2222' }) }),
    h.request('/v1/commands', { ...auth, body: envelope('staff.create', { display_name: 'Racer Two', role: 'cashier', pin: '2222' }) }),
  ])
  const statuses = [race1.status, race2.status].sort()
  assert.deepEqual(statuses, [200, 400], JSON.stringify([race1.body, race2.body]))
  const racers = await h.migrator.query("SELECT count(*)::int AS n FROM bar_local.staff WHERE display_name IN ('Racer One', 'Racer Two')")
  assert.equal(racers.rows[0].n, 1)

  // Exact replay of the committed create still succeeds (journal replay must
  // not be mistaken for a duplicate).
  const replayBody = envelope('staff.create', { display_name: 'Cashier A2', role: 'cashier', pin: '3333' })
  const first = await h.request('/v1/commands', { ...auth, body: replayBody })
  assert.equal(first.status, 200, JSON.stringify(first.body))
  const replay = await h.request('/v1/commands', { ...auth, body: replayBody })
  assert.equal(replay.status, 200, JSON.stringify(replay.body))
  assert.equal(replay.body.outcome, 'committed_local')
  const a2Rows = await h.migrator.query("SELECT count(*)::int AS n FROM bar_local.staff WHERE display_name = 'Cashier A2'")
  assert.equal(a2Rows.rows[0].n, 1)
})
