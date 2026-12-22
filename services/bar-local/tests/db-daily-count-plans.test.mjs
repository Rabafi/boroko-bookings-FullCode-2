import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness } from './harness.mjs'

test('daily count jobs are stable, scoped, blind-safe and linked to audited observations', async (t) => {
  const h = await createHarness(t, { managerCapabilities: ['inventory.view'] })
  const ids = []
  for (let i = 0; i < 12; i++) {
    const created = await h.call('cmd_catalogue_stock_item_save', h.envelope('catalogue.stock_item.save', {
      name: `Daily fixture ${i}`, category: 'Drinks', unit: 'bottle', reorder_level: '1', opening_stock: '10', unit_cost: String(i + 1)
    }))
    assert.equal(created.ok, true, JSON.stringify(created.error))
    ids.push(created.result.product_id)
  }
  const query = () => h.query('stock.daily_count_shortlist', { outlet_id: h.outletId })
  assert.equal((await query()).data.available, false)
  await assert.rejects(h.query('stock.daily_count_shortlist', { outlet_id: h.outletId }, { tokenHash: h.managerTokenHash }))
  assert.equal((await h.runtime.query('SELECT bar_local.service_prepare_daily_count_plan() AS prepared')).rows[0].prepared, true)
  assert.equal((await h.runtime.query('SELECT bar_local.service_prepare_daily_count_plan() AS prepared')).rows[0].prepared, false)
  const first = await query()
  assert.equal(first.data.available, true)
  assert.equal(first.data.items.length, 5)
  assert.ok(first.data.items.every(row => row.reason === null), 'review reasons remain hidden before counting')
  const reasons = (await h.migrator.query('SELECT reason FROM bar_local.daily_count_jobs')).rows
  assert.equal(reasons.filter(row => row.reason === 'current-value').length, 4)
  assert.equal(reasons.filter(row => row.reason === 'rotation').length, 1)
  assert.equal(new Set(first.data.items.map(row => row.product_id)).size, 5)
  await assert.rejects(h.query('stock.blind_count_sheet'), 'Stock Pro remains independently gated')
  const dailySheet = await h.query('stock.daily_count_sheet')
  assert.equal(dailySheet.data.items.length, 5)
  assert.ok(dailySheet.data.items.every(row => Object.keys(row).every(key => !/quantity|cost|price|value|balance|reason|status/i.test(key))))
  await assert.rejects(h.query('stock.daily_count_sheet', {}, { tokenHash: h.managerTokenHash }))
  const selected = first.data.items[0]
  const balance = (await h.query('stock.list')).data.find(row => row.product_id === selected.product_id)
  const env = h.envelope('stock.batch.record', { mode: 'count', lines: [{ product_id: selected.product_id,
    quantity: '8', expected_stock_version: balance.version, reason: 'Daily fixture count' }] })
  const observed = await h.call('cmd_stock_batch_record', env)
  assert.equal(observed.ok, true, JSON.stringify(observed.error))
  assert.equal((await query()).data.items[0].status, 'pending')
  assert.equal((await query()).data.items[0].reason, 'current-value')
  assert.equal((await h.query('stock.daily_count_sheet')).data.items.length, 4)
  assert.equal((await query()).data.items[0].count_id, observed.result.lines[0].count_id)
  assert.equal((await h.call('cmd_stock_batch_record', env)).replayed, true)
  assert.equal((await h.query('stock.list')).data.find(row => row.product_id === selected.product_id).quantity, balance.quantity)
  await h.call('cmd_stock_receive', h.envelope('stock.receive', { product_id: selected.product_id, quantity: '1' }))
  assert.equal((await query()).data.items[0].status, 'conflict')
  assert.equal((await h.query('stock.daily_count_sheet')).data.items.length, 5, 'conflicting observation can be recounted')
  const setting = h.envelope('settings.update', { key: 'daily_count_limit', value: 3, expected_version: first.data.setting_version })
  const updated = await h.call('cmd_settings_update', setting)
  assert.equal(updated.ok, true, JSON.stringify(updated.error))
  const unchanged = await query()
  assert.equal(unchanged.data.configured_limit, 3)
  assert.equal(unchanged.data.item_limit, 10)
  assert.deepEqual(unchanged.data.items.map(row => row.product_id), first.data.items.map(row => row.product_id))
  assert.equal((await h.runtime.query('SELECT bar_local.service_prepare_daily_count_plan() AS prepared')).rows[0].prepared, false)
  const invalid = await h.call('cmd_settings_update', h.envelope('settings.update', { key: 'daily_count_limit', value: 11 }))
  assert.equal(invalid.ok, false)
})
