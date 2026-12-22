import test from 'node:test'
import assert from 'node:assert/strict'
import { loadDailyCountShortlist, verifiedCountSelectionEvidence } from '../../src/renderer/src/components/hospitality-pos/bar-local/dailyCountShortlist.js'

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

test('selection evidence is displayed only after counting and never reconstructed for older jobs', async () => {
  const id = '11111111-1111-4111-8111-111111111111'
  const evidence = { version: 1, business_date: '2026-12-22', source_revision: '10', time_zone: 'Africa/Gaborone',
    captured_at: '2026-12-22T12:00:00Z', currency: 'BWP', balance_quantity: '10.000000', balance_version: 2,
    unit_cost: '4.0000', recorded_value: '40.0000000000', cost_movement_id: id, cost_operation_id: id,
    variance_days: 0, usage_operations: 0, last_count_date: null, variance_sources: [], usage_sources: [] }
  assert.deepEqual(verifiedCountSelectionEvidence(evidence, '2026-12-22', '10'), evidence)
  for (const change of [{ source_revision: '11' }, { balance_quantity: '-1' }, { cost_movement_id: null },
    { usage_sources: [{ movement_id: id, operation_id: 'bad', created_at: evidence.captured_at }] }]) {
    assert.equal(verifiedCountSelectionEvidence({ ...evidence, ...change }, '2026-12-22', '10'), null)
  }
  const response = envelope()
  response.data.items[0].selection_evidence = evidence
  const open = await loadDailyCountShortlist(async () => response, 'outlet', null, 'reviewer')
  assert.equal(open.items[0].evidence, undefined)
  Object.assign(response.data.items[0], { count_id: id, reason: 'current-value', status: 'pending' })
  const counted = await loadDailyCountShortlist(async () => response, 'outlet', null, 'reviewer')
  assert.deepEqual(counted.items[0].evidence, evidence)
  response.data.items[0].selection_evidence = null
  const older = await loadDailyCountShortlist(async () => response, 'outlet', null, 'reviewer')
  assert.equal(older.items[0].evidence, null)
})
