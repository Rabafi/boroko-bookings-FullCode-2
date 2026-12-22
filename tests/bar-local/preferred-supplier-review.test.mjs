import test from 'node:test'
import assert from 'node:assert/strict'
import { preferredSupplierReviewPayload } from '../../src/renderer/src/components/restaurant/preferredSupplierReview.js'
import { createBarLocalPurchasingApi } from '../../src/renderer/src/components/restaurant/barLocalPurchasingApi.js'

const productId = '55555555-5555-4555-8555-555555555555'
const supplierId = '66666666-6666-4666-8666-666666666666'
const input = { draft: { scopeKey: 'scope', watermark: 9, productId, productVersion: 2, preferenceVersion: null, supplierId, supplierVersion: 3 },
  row: { inventory_item_id: productId, product_version: 2 }, supplier: { id: supplierId, version: 3, is_active: true },
  scopeKey: 'scope', watermark: 9, cost: '4.2500', canManage: true }

test('preferred supplier review binds explicit cost, identity and current versions', () => {
  assert.deepEqual(preferredSupplierReviewPayload(input), { product_id: productId, supplier_id: supplierId,
    expected_product_version: 2, expected_supplier_version: 3, expected_version: null, unit_cost: '4.2500' })
  for (const change of [{ canManage: false }, { scopeKey: 'other' }, { watermark: 10 },
    { row: { ...input.row, product_version: 3 } }, { supplier: { ...input.supplier, version: 4 } },
    { supplier: { ...input.supplier, is_active: false } }, { cost: '' }, { cost: '-1' }, { cost: '4.12345' }]) {
    assert.throws(() => preferredSupplierReviewPayload({ ...input, ...change }))
  }
})

test('uncertain supplier assignment retries the original saved operation without changing the payload', async () => {
  const storage = new Map()
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) }
  const calls = []
  let open = false
  const bridge = { getOpenIntents: async () => open ? [{ operation_id: calls[0].operation_id }] : [],
    command: async value => { calls.push(value); open = true; throw new Error('lost reply') },
    retryOperation: async id => { assert.equal(id, calls[0].operation_id); return { outcome: 'committed_local' } } }
  const api = createBarLocalPurchasingApi(bridge, { businessId: 'business', outletId: 'outlet', staffId: 'staff' })
  await assert.rejects(api.setPreferredSupplier(localStorage, preferredSupplierReviewPayload(input)), /uncertain/)
  assert.equal(calls[0].command, 'supplier_item.set')
  assert.equal(api.pending(localStorage).operation_id, calls[0].operation_id)
  assert.equal((await api.retry(localStorage)).outcome, 'committed_local')
  assert.equal(api.pending(localStorage), null)
  assert.equal(calls.length, 1)
})
