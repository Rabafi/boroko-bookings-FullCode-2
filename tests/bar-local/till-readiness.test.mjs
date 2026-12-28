import test from 'node:test'
import assert from 'node:assert/strict'
import { readLocalTillReadiness } from '../../src/renderer/src/components/hospitality-pos/bar-local/tillReadiness.js'

const scope = { business_id: 'business', outlet_id: 'outlet', actor_staff_id: 'staff', device_id: 'device' }
const inputs = { businessId: 'business', outletId: 'outlet', staffId: 'staff', deviceId: 'device', attendanceRequired: false }
const shift = { id: 'shift', staff_id: 'staff', status: 'open' }
const snapshot = (data, overrides = {}) => ({ complete: true, pagination: { has_more: false }, unavailable: [], snapshot_watermark: 1, scope, data, ...overrides })

test('Basic unlock verifies only the scoped Till shift and does not request workforce data', async () => {
  const calls = []
  const bridge = { query: async (name, filters) => { calls.push([name, filters]); return snapshot({ shift }) } }
  assert.deepEqual(await readLocalTillReadiness(bridge, inputs), { ready: true, shift })
  assert.deepEqual(calls, [['cashup.mine', { outlet_id: 'outlet' }]])
  assert.deepEqual(await readLocalTillReadiness({ query: async () => snapshot({ shift: null }) }, inputs), { ready: false, reason: 'shift' })
})

test('workforce entitlement requires verified own attendance before trading', async () => {
  const run = (rows) => readLocalTillReadiness({ query: async (name) => name === 'cashup.mine' ? snapshot({ shift }) : snapshot(rows) }, { ...inputs, attendanceRequired: true })
  assert.deepEqual(await run([]), { ready: false, reason: 'attendance' })
  assert.deepEqual(await run([{ attendance_id: 'attendance', staff_id: 'staff', status: 'open' }]), { ready: true, shift })
  await assert.rejects(run([{ attendance_id: 'attendance', staff_id: 'another', status: 'open' }]), /attendance/)
})

test('incomplete, stale, unavailable or wrong-scope reads fail closed', async () => {
  for (const overrides of [{ complete: false }, { pagination: { has_more: true } }, { unavailable: ['offline'] },
    { snapshot_watermark: null }, { scope: { ...scope, actor_staff_id: 'another' } }, { scope: { ...scope, device_id: 'another' } }]) {
    await assert.rejects(readLocalTillReadiness({ query: async () => snapshot({ shift }, overrides) }, inputs), /verify/)
  }
  await assert.rejects(readLocalTillReadiness({ query: async () => snapshot({ shift: { ...shift, staff_id: 'another' } }) }, inputs), /incomplete/)
  await assert.rejects(readLocalTillReadiness(null, inputs), /scope/)
})
