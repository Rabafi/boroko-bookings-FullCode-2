import test from 'node:test'
import assert from 'node:assert/strict'
import { projectLocalBarServingStatus, resolveLocalBarStaffId } from '../../src/main/bar-local/sessionStaffIdentity.js'
import { isPracticeRestrictedTokenStartFailure } from '../../src/main/bar-local/training.ts'

const id = '6b03e0c1-9654-4dd5-a32c-84a2cb712df1'
const other = '23a743f8-113f-467e-996b-42db36769e45'
test('authenticated staff identity accepts canonical and compatible legacy UUIDs only', () => {
  assert.equal(resolveLocalBarStaffId({ staff_id: id }), id)
  assert.equal(resolveLocalBarStaffId({ id }), id)
  assert.equal(resolveLocalBarStaffId({ staff_id: id, id: id.toUpperCase() }), id)
  for (const staff of [null, {}, [], { staff_id: id, id: other }, { staff_id: '', id }, { id: 'owner' }, { staff_id: 1 }]) {
    assert.equal(resolveLocalBarStaffId(staff), null)
  }
})
test('Practice identifies the precise Windows pg_ctl token failure for recovery guidance', () => {
  const failure = new Error('Practice preparation failed in pg_ctl.exe (exit 1). pg_ctl: could not create restricted token: error code 87')
  assert.equal(isPracticeRestrictedTokenStartFailure(failure, 'win32'), true)
  assert.equal(isPracticeRestrictedTokenStartFailure(failure, 'linux'), false)
  assert.equal(isPracticeRestrictedTokenStartFailure(new Error('initdb: could not create restricted token: error code 87'), 'win32'), false)
  assert.equal(isPracticeRestrictedTokenStartFailure(new Error('Practice preparation failed in pg_ctl.exe (exit 1). port in use'), 'win32'), false)
})

test('privileged status uses the active operator and refuses transition or scope mismatches', () => {
  const scope = { business_id: id, outlet_id: other, device_id: id, authority_epoch: 2 }
  const owner = { staff_id: id, role: 'owner', capabilities: ['settings.manage'] }
  const cashier = { staff_id: other, role: 'cashier', capabilities: ['pos.view'] }
  const status = { session_active: true, session: { ...scope, staff: owner } }
  const serving = { ...scope, kind: 'operator', staff: cashier }
  assert.deepEqual(projectLocalBarServingStatus(status, serving).session.staff, cashier)
  for (const bad of [null, { ...serving, outlet_id: id }, { ...serving, authority_epoch: 1 },
    { ...serving, kind: 'base' }, { ...serving, staff: { ...cashier, id } }]) {
    assert.equal(projectLocalBarServingStatus(status, bad).session_active, false)
  }
})
