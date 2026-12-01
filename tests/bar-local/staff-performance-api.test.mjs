import test from 'node:test'
import assert from 'node:assert/strict'
import { createLocalStaffPerformanceApi } from '../../src/renderer/src/components/restaurant/barLocalStaffPerformanceApi.js'
const scope = { businessId: 'business', outletId: 'outlet', staffId: 'manager' }
const row = { staff_id: 'cashier', display_name: 'Cashier', net_processed: '7.50', order_count: 1, void_count: 0, discount_count: 0, shift_count: 1, closed_seconds: '3600', open_count: 0 }
function envelope(rows, overrides = {}) { return { data: rows, complete: true, snapshot_watermark: 4, scope: { business_id: 'business', outlet_id: 'outlet', actor_staff_id: 'manager', device_id: 'device' }, pagination: { has_more: false, next_cursor: null }, ...overrides } }
test('staff performance accepts scoped complete signed ledger and closed attendance', async () => {
  const calls = []
  const api = createLocalStaffPerformanceApi({ query: async (...args) => { calls.push(args); return envelope([row]) } }, scope)
  const rows = await api.load('2026-11-01', '2026-11-14')
  assert.equal(rows[0].salesCents, 750)
  assert.equal(rows[0].hours, 1)
  assert.equal(calls[0][0], 'workforce.performance')
  assert.equal(calls[0][1].outlet_id, 'outlet')
})
test('staff performance refuses incomplete, foreign, duplicate or unsafe records', async () => {
  for (const result of [envelope([row], { complete: false }), envelope([row], { scope: { business_id: 'foreign', outlet_id: 'outlet', actor_staff_id: 'manager' } }), envelope([row, row]), envelope([{ ...row, net_processed: '9999999999999.00' }])]) {
    const api = createLocalStaffPerformanceApi({ query: async () => result }, scope)
    await assert.rejects(api.load('2026-11-01', '2026-11-14'))
  }
})
