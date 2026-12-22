import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createBarLocalStockProApi } from '../../src/renderer/src/components/restaurant/barLocalStockProApi.js'
import { getCommand, getQuery } from '@tsa-bonno/bar-contracts'

const storage = () => {
  const values = new Map()
  return { get length() { return values.size }, key: (i) => [...values.keys()][i] ?? null,
    getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) }
}

test('blind sheet rejects leaked quantities and recording a lot count does not request approval or adjust stock', async () => {
  const scope = { businessId: randomUUID(), outletId: randomUUID(), staffId: randomUUID() }
  const product = randomUUID(), lot = randomUUID()
  const row = { product_id: product, lot_id: lot, inventory_item_name: 'Fixture', unit: 'bottle', lot_code: null, expires_on: null,
    expected_product_version: 1, expected_stock_version: 2, expected_lot_version: 3, expected_conversion_version: null,
    count_uses_bottles: false, countable: true }
  let leaked = true, sent
  const bridge = {
    query: async () => ({ complete: true, data: [{ ...row, ...(leaked ? { remaining_quantity: '5' } : {}) }],
      scope: { business_id: scope.businessId, outlet_id: scope.outletId, actor_staff_id: scope.staffId },
      snapshot_watermark: 1, unavailable: [], pagination: { has_more: false } }),
    getOpenIntents: async () => [],
    requestApprovalForCommand: async () => { throw new Error('Count observation must not request an approval') },
    command: async (request) => { sent = request; return { outcome: 'committed_local', result: { lines: [{ count_id: randomUUID() }] } } }
  }
  const api = createBarLocalStockProApi(bridge, scope)
  await assert.rejects(api.loadBlindCountLots(), /unexpected fields/)
  leaked = false
  assert.equal((await api.loadBlindCountLots()).rows[0].lot_id, lot)
  await api.countLiquor(storage(), { ...row, counted_quantity: '4', reason: 'Physical count' })
  assert.equal(sent.command, 'stock.batch.record')
  assert.equal(sent.payload.mode, 'lot_count')
  assert.equal(sent.payload.lines[0].expected_lot_version, 3)
  assert.equal(sent.payload.lines[0].quantity, '4')
  assert.equal(getCommand('stock.count.apply').approval, 'inventory.approve')
})

test('price review validators reject duplicate IDs, changed scope and missing approval evidence', () => {
  const id = randomUUID()
  const request = { ids: [id], method: 'percent', amount: '10', effective_date: null, tax_basis: 'exclusive', rounding: 'half_up' }
  const validatePreview = getQuery('catalogue.price_preview').validate
  assert.deepEqual(validatePreview(request).ids, [id])
  assert.throws(() => validatePreview({ ...request, ids: [id, id] }))
  assert.throws(() => validatePreview({ ...request, outlet_id: randomUUID() }))
  assert.throws(() => validatePreview({ ...request, amount: '-100' }))
  const batch = getCommand('catalogue.price.batch')
  assert.equal(batch.approval, 'pos.discount')
  assert.throws(() => batch.validate({ ...request, effective_date: '2026-12-22', tax_version: 1, reason: 'Review',
    rows: [{ product_id: id, expected_version: 1, old_price: '18.00', new_price: '19.80' }] }))
})
