import test from 'node:test'
import assert from 'node:assert/strict'
import { buildProductSearchIndex, countUnfilteredMatches, filterIndexedProducts, lookupBarcode } from '../../src/renderer/src/components/hospitality-pos/bar-local/productSearchIndex.js'
import { loadBarListPage } from '../../src/shared/barLocalPagination.js'

const items = [
  { id: 'a', name: 'Castle Lager', barcode: '00123', category: 'Beer', template_kind: 'bottle', popularity: 5 },
  { id: 'b', name: 'Castle Lite', barcode: '00123', category: 'Beer', template_kind: 'bottle', popularity: 9 },
  { id: 'c', name: 'Tonic Water', barcode: '777', category: 'Softs', template_kind: 'bottle', popularity: 1 },
  { id: 'd', name: 'Lime Cordial', barcode: '778', category: 'Softs', template_kind: 'bottle', popularity: 2 }
]
const options = {
  query: '', category: 'All', favouriteIdSet: new Set(), favouritesCategory: '★ Favourites',
  topSellersCategory: '★ Top sellers', topSellerPopularity: 3
}

test('barcode index keeps collisions and leading zeroes (W05)', () => {
  const index = buildProductSearchIndex(items)
  assert.deepEqual(lookupBarcode(index, '00123').map((item) => item.id), ['a', 'b'])
  assert.deepEqual(lookupBarcode(index, '777').map((item) => item.id), ['c'])
  assert.deepEqual(lookupBarcode(index, '999'), [])
  assert.deepEqual(lookupBarcode(index, ''), [])
})

test('filter preserves literal matching and original order', () => {
  const index = buildProductSearchIndex(items)
  assert.deepEqual(filterIndexedProducts(index, options).map((i) => i.id), ['a', 'b', 'c', 'd'])
  assert.deepEqual(filterIndexedProducts(index, { ...options, query: 'castle' }).map((i) => i.id), ['a', 'b'])
  assert.deepEqual(filterIndexedProducts(index, { ...options, query: 'CASTLE' }).map((i) => i.id), ['a', 'b'])
  assert.deepEqual(filterIndexedProducts(index, { ...options, query: '00123' }).map((i) => i.id), ['a', 'b'])
  assert.deepEqual(filterIndexedProducts(index, { ...options, category: 'Softs' }).map((i) => i.id), ['c', 'd'])
  assert.deepEqual(filterIndexedProducts(index, { ...options, category: 'Softs', query: 'castle' }), [])
})

test('top sellers sort by popularity with stable original order', () => {
  const index = buildProductSearchIndex(items)
  assert.deepEqual(
    filterIndexedProducts(index, { ...options, category: '★ Top sellers' }).map((i) => i.id),
    ['b', 'a']
  )
})

test('loadBarListPage validates one scoped page and its continuation (W07)', async () => {
  const scope = { business_id: 'b1', outlet_id: 'o1', device_id: 'd1', actor_staff_id: 's1', role: 'owner' }
  const page = await loadBarListPage(async () => ({
    complete: true, data: [{ id: 'c1' }], scope, snapshot_watermark: 7,
    pagination: { has_more: true, next_cursor: 'cursor-2' }
  }), 'customers.list', { limit: 25 })
  assert.deepEqual(page.rows, [{ id: 'c1' }])
  assert.equal(page.nextCursor, 'cursor-2')
  assert.equal(page.hasMore, true)
  assert.equal(page.watermark, 7)
  await assert.rejects(loadBarListPage(async () => ({
    complete: true, data: [], scope, snapshot_watermark: 7, pagination: { has_more: true, next_cursor: null }
  }), 'customers.list', {}), /could not finish loading/)
  await assert.rejects(loadBarListPage(async () => ({
    complete: false, data: [], scope, snapshot_watermark: 7, pagination: { has_more: false, next_cursor: null }
  }), 'customers.list', {}), /incomplete or cannot be verified/)
  await assert.rejects(loadBarListPage(async () => ({
    complete: true, data: [42], scope, snapshot_watermark: 7, pagination: { has_more: false, next_cursor: null }
  }), 'customers.list', {}), /invalid record/)
})

test('unfiltered match count powers category-mismatch recovery (W03)', () => {
  const index = buildProductSearchIndex(items)
  assert.equal(countUnfilteredMatches(index, 'tonic'), 1)
  assert.equal(countUnfilteredMatches(index, 'castle'), 2)
  assert.equal(countUnfilteredMatches(index, ''), 0)
  assert.equal(countUnfilteredMatches(index, 'no-such-product'), 0)
})
