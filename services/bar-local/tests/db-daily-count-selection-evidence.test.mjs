import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHarness } from './harness.mjs'

test('daily selection preserves its source facts for authorized post-count review', async t => {
  const h = await createHarness(t, { managerCapabilities: ['inventory.manage'] })
  const saved = await h.call('cmd_catalogue_stock_item_save', h.envelope('catalogue.stock_item.save', {
    name: 'Selection evidence fixture', category: 'Drinks', unit: 'bottle',
    reorder_level: '1', opening_stock: '10', unit_cost: '4'
  }))
  assert.equal(saved.ok, true, JSON.stringify(saved.error))
  const productId = saved.result.product_id
  const second = await h.newRuntimeClient()
  // Hold the prepared plan open while another caller attempts preparation and
  // a separate connection takes the sequence row lock used by command commits.
  // Ranking must not retain a conflicting global counter lock.
  await h.runtime.query('BEGIN')
  try {
    assert.equal((await h.runtime.query('SELECT bar_local.service_prepare_daily_count_plan() AS prepared')).rows[0].prepared, true)
    assert.equal((await second.query('SELECT bar_local.service_prepare_daily_count_plan() AS prepared')).rows[0].prepared, false)
    await h.migrator.query('BEGIN')
    try {
      await h.migrator.query("SET LOCAL lock_timeout = '750ms'")
      const locked = await h.migrator.query('SELECT commit_sequence FROM bar_local.authority_counter WHERE singleton FOR UPDATE')
      assert.equal(locked.rowCount, 1)
    } finally {
      await h.migrator.query('ROLLBACK')
    }
    await h.runtime.query('COMMIT')
  } catch (error) {
    await h.runtime.query('ROLLBACK')
    throw error
  }
  const filters = { outlet_id: h.outletId }
  const shortlist = () => h.query('stock.daily_count_shortlist', filters)
  const initial = (await shortlist()).data.items.find(x => x.product_id === productId)
  assert.equal(initial.reason, null)
  assert.equal(initial.selection_evidence, undefined)
  await assert.rejects(h.query('stock.daily_count_shortlist', filters, { tokenHash: h.managerTokenHash }))
  await assert.rejects(h.query('stock.daily_count_shortlist', { outlet_id: randomUUID() }))
  await assert.rejects(h.runtime.query('SELECT selection_evidence FROM bar_local.daily_count_jobs'))
  const blind = (await h.query('stock.daily_count_sheet', filters, { tokenHash: h.managerTokenHash })).data.items[0]
  assert.equal(blind.product_id, productId)
  assert.equal(blind.selection_evidence, undefined)
  assert.equal(blind.reason, undefined)
  const env = h.envelope('stock.batch.record', { mode: 'count', lines: [{ product_id: productId,
    quantity: '8', expected_stock_version: blind.expected_stock_version, reason: 'Fixture count' }] })
  const observed = await h.call('cmd_stock_batch_record', env)
  assert.equal(observed.ok, true, JSON.stringify(observed.error))
  assert.equal((await h.call('cmd_stock_batch_record', env)).replayed, true)
  const reviewed = (await shortlist()).data.items.find(x => x.product_id === productId)
  const evidence = reviewed.selection_evidence
  assert.equal(reviewed.count_id, observed.result.lines[0].count_id)
  assert.equal(reviewed.reason, 'current-value')
  assert.equal(evidence.version, 1)
  assert.equal(evidence.currency, 'BWP')
  assert.equal(Number(evidence.balance_quantity), 10)
  assert.equal(Number(evidence.unit_cost), 4)
  assert.equal(Number(evidence.recorded_value), 40)
  assert.ok(evidence.cost_movement_id && evidence.cost_operation_id)
  assert.equal(evidence.source_revision, (await shortlist()).data.source_revision)
  const received = await h.call('cmd_stock_receive', h.envelope('stock.receive', { product_id: productId, quantity: '1' }))
  assert.equal(received.ok, true, JSON.stringify(received.error))
  const after = (await shortlist()).data.items.find(x => x.product_id === productId)
  assert.equal(after.status, 'conflict')
  assert.deepEqual(after.selection_evidence, evidence, 'later stock changes do not rewrite selection evidence')
  await h.migrator.query('UPDATE bar_local.daily_count_jobs SET selection_evidence=NULL WHERE business_id=$1 AND outlet_id=$2 AND product_id=$3',
    [h.businessId, h.outletId, productId])
  assert.equal((await shortlist()).data.items.find(x => x.product_id === productId).selection_evidence, null,
    'pre-migration jobs remain unknown')
})
