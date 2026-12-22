import test from 'node:test'
import assert from 'node:assert/strict'
import { formatSlowMoverRecordedDate, loadCatalogueSlowMovers } from '../../src/renderer/src/components/hospitality-pos/bar-local/catalogueSlowMoverReview.js'

const expected = { businessId: 'b', outletId: 'o', actorStaffId: 's' }
const now = Date.now(), day = 86400000
function envelope() {
  return { complete: true, unavailable: [], snapshot_watermark: 7, days: 30, as_of: new Date(now).toISOString(),
    scope: { business_id: 'b', outlet_id: 'o', actor_staff_id: 's', device_id: 'd', role: 'manager' }, pagination: { has_more: false },
    data: [{ product_id: 'p', name: 'Water', on_hand: '3', last_sold_at: new Date(now - 40 * day).toISOString() },
      { product_id: 'q', name: 'Juice', on_hand: '1', last_sold_at: null }] }
}
test('only known old recorded sales are shown and missing history remains unknown', async () => {
  const calls = []
  const result = await loadCatalogueSlowMovers(async (name, filters) => { calls.push([name, filters]); return envelope() }, expected)
  assert.deepEqual(calls, [['reports.slow_movers', { outlet_id: 'o', days: 30 }], ['bootstrap', {}]])
  assert.equal(result.rows.length, 1); assert.equal(result.rows[0].productId, 'p'); assert.equal(result.omittedUnknown, 1)
  assert.equal(result.displayTimeZone, 'UTC')
})

test('verified local dates use the configured zone without changing the recorded instant', async () => {
  const report = envelope()
  const bootstrap = { complete: true, unavailable: [], pagination: { has_more: false }, as_of: report.as_of,
    scope: { ...report.scope }, snapshot_watermark: 7,
    data: { business: { id: 'b', currency: 'BWP', timezone: 'Africa/Gaborone' },
      settings: { timezone: { value: 'Africa/Gaborone' } } } }
  const load = b => loadCatalogueSlowMovers(async name => name === 'bootstrap' ? b : report, expected)
  const local = await load(bootstrap)
  assert.equal(local.displayTimeZone, 'Africa/Gaborone')
  assert.equal(local.rows[0].lastSoldAt, report.data[0].last_sold_at)
  const nearMidnight = '2026-12-21T23:30:00Z'
  assert.notEqual(formatSlowMoverRecordedDate(nearMidnight, local.displayTimeZone, local.displayLanguage),
    formatSlowMoverRecordedDate(nearMidnight, 'UTC', 'en'))
  for (const b of [{ ...bootstrap, snapshot_watermark: 8 }, { ...bootstrap, scope: { ...bootstrap.scope, device_id: 'other' } },
    { ...bootstrap, data: { ...bootstrap.data, settings: { timezone: { value: 'Invalid/Zone' } } } }]) {
    assert.equal((await load(b)).displayTimeZone, 'UTC')
  }
  assert.equal(formatSlowMoverRecordedDate('invalid'), 'Date unavailable')
})
test('incomplete, stale, wrong-scope and invalid sales evidence fails closed', async () => {
  for (const mutate of [r => { r.complete = false }, r => { r.scope.outlet_id = 'other' },
    r => { r.as_of = new Date(now - day).toISOString() }, r => { r.pagination.has_more = true },
    r => { r.data[0].last_sold_at = new Date(now - day).toISOString() },
    r => { r.data[1].product_id = 'p' }, r => { r.data[0].on_hand = '0' }]) {
    const r = envelope(); mutate(r)
    await assert.rejects(loadCatalogueSlowMovers(async () => r, expected))
  }
  await assert.rejects(loadCatalogueSlowMovers(async () => { throw Error('denied') }, expected), /denied/)
})
