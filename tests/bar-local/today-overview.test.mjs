import test from 'node:test'
import assert from 'node:assert/strict'
import { loadCurrentDaySalesBriefing } from '../../src/shared/dailySalesBriefing.js'
import { loadTodayTradingStatus } from '../../src/renderer/src/components/hospitality-pos/bar-local/todayTradingStatus.js'
import { getBarPackageGuideKeys } from '../../src/renderer/src/components/hospitality-pos/bar-local/barPackageGuide.js'

const scope = { business_id: 'b', outlet_id: 'o', actor_staff_id: 's', device_id: 'd', role: 'owner' }
const expected = { businessId: 'b', outletId: 'o', actorStaffId: 's' }
const envelope = data => ({ complete: true, pagination: { has_more: false }, unavailable: [], scope,
  snapshot_watermark: 4, as_of: '2026-12-26T10:00:00Z', data })
const sales = { dataset_complete: true, from: '2026-12-26', to: '2026-12-26', gross_sales: '0.00',
  returns: '0.00', net_recorded_sales: '0.00', tax: '0.00', tips: '0.00', completed_sale_count: 0 }
async function query(name, filters) {
  if (name === 'bootstrap') return envelope({ business: { id: 'b', currency: 'BWP', timezone: 'Africa/Gaborone' },
    settings: { timezone: { value: 'Africa/Gaborone', version: 2 }, currency: { value: 'BWP', version: 2 } } })
  assert.equal(name, 'reports.sales_controls')
  if (filters?.from) { assert.deepEqual(filters, { from: sales.from, to: sales.to }); return envelope(sales) }
  return envelope({ dataset_complete: true, to: sales.to })
}
test('Today uses the current authoritative outlet day and distinguishes confirmed zero from unavailable', async () => {
  const model = await loadCurrentDaySalesBriefing(query, expected)
  assert.equal(model.businessDate, sales.to)
  assert.equal(model.amounts.net_recorded_sales, 0)
  assert.equal(model.count, 0)
  await assert.rejects(loadCurrentDaySalesBriefing(query, { ...expected, outletId: 'other' }))
  await assert.rejects(loadCurrentDaySalesBriefing(async (name, filters) => {
    const result = await query(name, filters)
    return filters?.from ? { ...result, snapshot_watermark: 5 } : result
  }, expected))
  await assert.rejects(loadCurrentDaySalesBriefing(async (name, filters) => {
    const result = await query(name, filters)
    return filters?.from ? { ...result, data: { ...sales, net_recorded_sales: '99.00' } } : result
  }, expected))
})
test('trading sections fail independently and expose no cash amounts', async () => {
  const calls = []
  const bridge = { query: async name => {
    calls.push(name)
    if (name === 'cashup.mine') return envelope({ shift: { status: 'open', staff_id: 's', opening_float: '10.00' } })
    if (name === 'drawer.period') return { ...envelope({ period: { status: 'open' } }), scope: { ...scope, outlet_id: 'other' } }
    if (name === 'workforce.attendance.current') return envelope([{ staff_id: 's', display_name: 'Owner', status: 'open' }])
    throw Error('No access')
  } }
  const status = await loadTodayTradingStatus(bridge, { ...expected, actorId: 's', deviceId: 'd' },
    { canViewPos: true, sharedDrawer: true, canViewStaff: false, canViewAttendance: true })
  assert.deepEqual(status.shift, { state: 'ok', value: 'open' })
  assert.deepEqual(status.drawer, { state: 'failed' })
  assert.deepEqual(status.staff, { state: 'denied' })
  assert.deepEqual(status.attendance, { state: 'ok', value: ['Owner'] })
  assert.equal(JSON.stringify(status).includes('10.00'), false)
  assert.equal(calls.includes('cashup.delegated_candidates'), false)
})
test('offers only genuinely unowned options to verified paid owners', () => {
  const owner = { isOwner: true, canManage: true }
  const paid = { status: 'licensed', local_entitlement_status: 'verified', owned_addons: [] }
  assert.deepEqual(getBarPackageGuideKeys(paid, owner), ['bar_stock_purchasing_pro', 'bar_accounting_workforce'])
  assert.deepEqual(getBarPackageGuideKeys({ ...paid, owned_addons: ['bar_stock_purchasing_pro'] }, owner), ['bar_accounting_workforce'])
  assert.deepEqual(getBarPackageGuideKeys({ ...paid, owned_addons: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'], enterprise_addons: [] }, owner), [])
  for (const rights of [{ ...paid, status: 'trial', owned_addons: ['bar_stock_purchasing_pro'] },
    { ...paid, status: 'expired' }, { ...paid, local_entitlement_status: 'loading' }, { ...paid, owned_addons: undefined }]) {
    assert.deepEqual(getBarPackageGuideKeys(rights, owner), [])
  }
  assert.deepEqual(getBarPackageGuideKeys(paid, { isOwner: false, canManage: true }), [])
})
