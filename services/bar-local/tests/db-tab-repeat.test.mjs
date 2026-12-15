import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness } from './harness.mjs'

test('tab provenance reports committed additions and price binding refuses atomically (W10)', async (t) => {
  const h = await createHarness(t)
  await h.openShift()

  const productA = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
    sku: 'REPEAT-A', name: 'Repeat A', category: 'Test', price: '10.00', tax_rate: '0', track_stock: false
  }))
  assert.equal(productA.ok, true, JSON.stringify(productA.error))
  const productB = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
    sku: 'REPEAT-B', name: 'Repeat B', category: 'Test', price: '5.00', tax_rate: '0', track_stock: false
  }))
  assert.equal(productB.ok, true, JSON.stringify(productB.error))
  const aId = productA.result.product_id
  const bId = productB.result.product_id

  const opened = await h.call('cmd_tab_open', h.envelope('tab.open', { table_label: 'Repeat Table' }))
  assert.equal(opened.ok, true, JSON.stringify(opened.error))
  const tabId = opened.result.tab_id

  // Round 1: legacy payload without price binding (unchanged behaviour).
  const round1 = await h.call('cmd_tab_add', h.envelope('tab.add', {
    tab_id: tabId, expected_version: 1, items: [{ product_id: aId, quantity: '1' }]
  }))
  assert.equal(round1.ok, true, JSON.stringify(round1.error))

  // Round 2: price-bound payload, prices correct.
  const round2 = await h.call('cmd_tab_add', h.envelope('tab.add', {
    tab_id: tabId, expected_version: 2,
    items: [{ product_id: aId, quantity: '1' }, { product_id: bId, quantity: '2' }],
    expected_unit_prices: ['10.00', '5.00']
  }))
  assert.equal(round2.ok, true, JSON.stringify(round2.error))

  const provenance = await h.query('tab.provenance', { tab_id: tabId })
  assert.equal(provenance.complete, true)
  assert.equal(provenance.data.version, 3)
  assert.equal(provenance.data.lines.length, 3)
  const [l1, l2, l3] = provenance.data.lines
  assert.equal(l1.is_tab_add, true)
  assert.equal(l2.is_tab_add, true)
  assert.equal(l3.is_tab_add, true)
  assert.notEqual(l1.operation_id, l2.operation_id)
  assert.equal(l2.operation_id, l3.operation_id)
  assert.equal(Number(l2.operation_line_count), 2)
  assert.equal(l2.operation_tab_id, tabId)
  assert.ok(Number(l2.addition_commit_sequence) > Number(l1.addition_commit_sequence))

  // Wrong expected price: refused PRICE_CHANGED, nothing added, version intact.
  const wrongPriceEnv = h.envelope('tab.add', {
    tab_id: tabId, expected_version: 3,
    items: [{ product_id: aId, quantity: '1' }, { product_id: bId, quantity: '2' }],
    expected_unit_prices: ['10.00', '9.99']
  })
  const refused = await h.call('cmd_tab_add', wrongPriceEnv)
  assert.equal(refused.ok, false)
  assert.equal(refused.error?.code, 'PRICE_CHANGED', JSON.stringify(refused))
  const afterRefusal = await h.query('tab.get', { tab_id: tabId })
  assert.equal(afterRefusal.data.version, 3)
  assert.equal(afterRefusal.data.lines.length, 3)

  // Same-id retry replays the definitive refusal, never a delayed add.
  const replayRefused = await h.call('cmd_tab_add', wrongPriceEnv)
  assert.equal(replayRefused.ok, false)
  assert.equal(replayRefused.error?.code, 'PRICE_CHANGED')
  assert.equal(replayRefused.replayed, true)

  // Correct repeat of round 2 commits exactly once.
  const repeat = await h.call('cmd_tab_add', h.envelope('tab.add', {
    tab_id: tabId, expected_version: 3,
    items: [{ product_id: aId, quantity: '1' }, { product_id: bId, quantity: '2' }],
    expected_unit_prices: ['10.00', '5.00']
  }))
  assert.equal(repeat.ok, true, JSON.stringify(repeat.error))
  const afterRepeat = await h.query('tab.get', { tab_id: tabId })
  assert.equal(afterRepeat.data.version, 4)
  assert.equal(afterRepeat.data.lines.length, 5)

  // Catalogue price change: stale preview price refuses; absent binding is
  // the legacy path and still commits at the new price.
  await h.migrator.query('UPDATE bar_local.products SET price = 12.00 WHERE id = $1', [aId])
  const stale = await h.call('cmd_tab_add', h.envelope('tab.add', {
    tab_id: tabId, expected_version: 4,
    items: [{ product_id: aId, quantity: '1' }],
    expected_unit_prices: ['10.00']
  }))
  assert.equal(stale.ok, false)
  assert.equal(stale.error?.code, 'PRICE_CHANGED')
  const legacy = await h.call('cmd_tab_add', h.envelope('tab.add', {
    tab_id: tabId, expected_version: 4,
    items: [{ product_id: aId, quantity: '1' }]
  }))
  assert.equal(legacy.ok, true, JSON.stringify(legacy.error))
  const finalTab = await h.query('tab.get', { tab_id: tabId })
  assert.equal(finalTab.data.version, 5)
  assert.equal(finalTab.data.lines.length, 6)
  assert.equal(Number(finalTab.data.lines.at(-1).unit_price), 12)
})
