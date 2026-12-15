import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApiHarness } from './api-harness.mjs'
import { TEST_SETUP_SECRET } from './harness.mjs'

test('staff sign in by name, roster for cashiers, and self cash-up without pos.cashup', async (t) => {
  const h = await createApiHarness(t)
  const setup = await h.request('/v1/setup/owner', { body: {
    setup_secret: TEST_SETUP_SECRET, business_name: 'Self Service Bar', outlet_name: 'Main Bar',
    owner_name: 'Local Owner', pin: '1234', device_name: 'Test Till'
  } })
  assert.equal(setup.status, 201, JSON.stringify(setup.body))
  const login = await h.request('/v1/sessions', { deviceToken: setup.stagedDeviceToken,
    body: { email: 'owner@example.test', password: 'test owner password 123' } })
  assert.equal(login.status, 201, JSON.stringify(login.body))
  const ownerAuth = { token: login.body.session_token, deviceId: setup.body.device_id }
  const scope = {
    authority_id: setup.body.authority_id, authority_epoch: setup.body.authority_epoch,
    business_id: setup.body.business_id, outlet_id: setup.body.outlet_id, device_id: setup.body.device_id
  }
  const envelope = (command, payload) => ({
    contract_version: 1, operation_id: randomUUID(), command, ...scope, payload
  })

  const created = await h.request('/v1/commands', { ...ownerAuth, body: envelope('staff.create', { display_name: 'Bravo Cashier', role: 'cashier', pin: '1111' }) })
  assert.equal(created.status, 200, JSON.stringify(created.body))
  const cashierId = created.body.result.staff_id
  assert.ok(cashierId)

  // Front-door staff sign-in by exact name + PIN (no manager present).
  const staffLogin = await h.request('/v1/sessions', { deviceToken: setup.stagedDeviceToken,
    body: { display_name: 'Bravo Cashier', pin: '1111' } })
  assert.equal(staffLogin.status, 201, JSON.stringify(staffLogin.body))
  assert.equal(staffLogin.body.staff.staff_id || staffLogin.body.staff.id, cashierId)
  const cashierAuth = { token: staffLogin.body.session_token, deviceId: setup.body.device_id }

  const wrongName = await h.request('/v1/sessions', { deviceToken: setup.stagedDeviceToken,
    body: { display_name: 'Nobody Here', pin: '1111' } })
  assert.equal(wrongName.status, 401)

  // Roster works for a cashier session (pos.view), not just staff.manage.
  const roster = await h.request('/v1/roster', { method: 'GET', ...cashierAuth })
  assert.equal(roster.status, 200, JSON.stringify(roster.body))
  assert.ok(Array.isArray(roster.body.staff))
  assert.ok(roster.body.staff.some((row) => row.id === cashierId && row.display_name === 'Bravo Cashier'))
  assert.ok(roster.body.staff.every((row) => !('pin_hash' in row) && !('capabilities' in row)))

  // Cashier opens their own shift and hands over their own count (self-service
  // cashup without the broad pos.cashup capability). Shift opening requires
  // an active catalogue item, seeded by the owner first.
  const product = await h.request('/v1/commands', { ...ownerAuth, body: envelope('catalogue.upsert', { sku: 'SELF-ITEM', name: 'Self item', price: '10.00', tax_rate: '0', track_stock: false }) })
  assert.equal(product.body.outcome, 'committed_local', JSON.stringify(product.body))
  const opened = await h.request('/v1/commands', { ...cashierAuth, body: envelope('shift.open', { opening_float: '50.00' }) })
  assert.equal(opened.status, 200, JSON.stringify(opened.body))
  assert.equal(opened.body.outcome, 'committed_local')
  const shiftId = opened.body.result.shift_id
  const mine = await h.request('/v1/queries/cashup.mine', { ...cashierAuth, body: {
    contract_version: 1, authority_id: scope.authority_id, authority_epoch: scope.authority_epoch,
    filters: { outlet_id: scope.outlet_id }
  } })
  assert.equal(mine.status, 200, JSON.stringify(mine.body))
  assert.equal(mine.body.data.shift.id, shiftId)

  const handed = await h.request('/v1/commands', { ...cashierAuth, body: envelope('cashup.handover', {
    shift_id: shiftId, expected_shift_version: mine.body.data.shift.version, counted_cash: '50.00', notes: 'Self handover'
  }) })
  assert.equal(handed.status, 200, JSON.stringify(handed.body))
  assert.equal(handed.body.outcome, 'committed_local', JSON.stringify(handed.body))
})
