import test from 'node:test'
import assert from 'node:assert/strict'
import { localBarServingSessionView } from '../../src/renderer/src/components/hospitality-pos/bar-local/servingSessionView.js'

test('shared till UI never inherits base owner rights while locked or serving a cashier', () => {
  const scope = { business_id: 'business', outlet_id: 'outlet', device_id: 'device', authority_epoch: 2 }
  const owner = { staff_id: 'owner', role: 'owner', capabilities: ['settings.manage'] }
  const cashier = { staff_id: 'cashier', role: 'cashier', capabilities: ['pos.view'] }
  const base = { ...scope, staff: owner }
  const active = { ...scope, kind: 'operator', staff: cashier }
  assert.deepEqual(localBarServingSessionView(base, active).staff, cashier)
  for (const serving of [null, { ...active, outlet_id: 'other' }, { ...active, staff: { ...cashier, capabilities: null } }]) {
    assert.deepEqual(localBarServingSessionView(base, serving).staff.capabilities, [])
    assert.equal(localBarServingSessionView(base, serving).staff.staff_id, '')
  }
  assert.equal(localBarServingSessionView(null, active), null)
})
