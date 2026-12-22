import test from 'node:test'
import assert from 'node:assert/strict'
import { loadDailyCountShortlist } from '../../src/renderer/src/components/hospitality-pos/bar-local/dailyCountShortlist.js'

const envelope = () => ({ complete: true, unavailable: [], pagination: { has_more: false }, snapshot_watermark: 12,
  scope: { business_id: 'business', outlet_id: 'outlet', actor_staff_id: 'reviewer', device_id: 'device', role: 'manager' },
  data: { date: '2026-12-22', available: true, source_revision: '10', item_limit: 10, configured_limit: 3, setting_version: 2,
    items: [{ product_id: 'item', name: 'Fixture', unit: 'bottle', reason: null, status: 'open' }] } })

test('daily reviewer reads only the scoped authority plan and does not construct a local selection', async () => {
  const calls = []
  const result = await loadDailyCountShortlist(async (name, filters) => { calls.push([name, filters]); return envelope() }, 'outlet', null, 'reviewer')
  assert.deepEqual(calls, [['stock.daily_count_shortlist', { outlet_id: 'outlet' }]])
  assert.equal(result.configuredLimit, 3)
  assert.deepEqual(result.items, [{ id: 'item', name: 'Fixture', unit: 'bottle', reason: null, status: 'open' }])
})

test('daily reviewer rejects foreign, incomplete and malformed plans', async () => {
  for (const change of [r => { r.scope.actor_staff_id = 'other' }, r => { r.scope.outlet_id = 'other' },
    r => { r.complete = false }, r => { r.data.available = false }, r => { r.data.items.push(r.data.items[0]) },
    r => { r.data.items[0].reason = 'unverified' }, r => { r.data.item_limit = 0 }]) {
    const result = envelope(); change(result)
    await assert.rejects(loadDailyCountShortlist(async () => result, 'outlet', null, 'reviewer'))
  }
})
