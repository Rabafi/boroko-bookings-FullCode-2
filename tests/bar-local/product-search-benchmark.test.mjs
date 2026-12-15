import test from 'node:test'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { buildProductSearchIndex, countUnfilteredMatches, filterIndexedProducts, lookupBarcode } from '../../src/renderer/src/components/hospitality-pos/bar-local/productSearchIndex.js'

const CATEGORIES = ['Drinks', 'Food', 'Coffee', 'Dessert']

function syntheticCatalogue(count) {
  const items = []
  for (let i = 0; i < count; i += 1) {
    items.push({
      id: `item-${i}`,
      name: `Product ${i} ${i % 7 === 0 ? 'Cola' : i % 5 === 0 ? 'Burger' : 'House Special'}`,
      barcode: String(100000 + i).padStart(8, '0'),
      category: CATEGORIES[i % CATEGORIES.length],
      template_kind: i % 11 === 0 ? 'bar_pack' : 'product',
      popularity: i % 13
    })
  }
  // Duplicate-barcode collision + leading-zero barcode fixtures.
  items.push({ id: 'dup-a', name: 'Duplicate A', barcode: '00123', category: 'Drinks', template_kind: 'product', popularity: 0 })
  items.push({ id: 'dup-b', name: 'Duplicate B', barcode: '00123', category: 'Food', template_kind: 'product', popularity: 0 })
  return items
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

function measureLabel(fn, runs = 15) {
  const samples = []
  for (let i = 0; i < runs; i += 1) {
    const start = performance.now()
    fn()
    samples.push(performance.now() - start)
  }
  return median(samples)
}

for (const count of [1000, 5000, 10000]) {
  test(`W05 benchmark ${count} items: build, barcode scan and search stay exact and fast`, (t) => {
    const catalogue = syntheticCatalogue(count)
    const buildMs = measureLabel(() => buildProductSearchIndex(catalogue), 7)
    const index = buildProductSearchIndex(catalogue)

    // Exact barcode semantics: leading zeroes preserved, duplicates explicit.
    const dupHits = lookupBarcode(index, '00123')
    assert.deepEqual(dupHits.map((item) => item.id), ['dup-a', 'dup-b'])
    assert.equal(lookupBarcode(index, '00100999').length, 1)
    assert.equal(lookupBarcode(index, '99999999').length, 0)

    // 20 rapid scans, warm median.
    const scanMs = measureLabel(() => {
      for (let scan = 0; scan < 20; scan += 1) lookupBarcode(index, String(100000 + scan * 37).padStart(8, '0'))
    }, 15)

    const favouriteIdSet = new Set(['item-1', 'item-2'])
    const searchMs = measureLabel(() => filterIndexedProducts(index, {
      query: 'cola', category: 'All', favouriteIdSet, favouritesCategory: 'Favourites', topSellersCategory: 'Top Sellers', topSellerPopularity: 10
    }), 15)
    const allMatches = filterIndexedProducts(index, {
      query: 'cola', category: 'All', favouriteIdSet, favouritesCategory: 'Favourites', topSellersCategory: 'Top Sellers', topSellerPopularity: 10
    })
    assert.equal(countUnfilteredMatches(index, 'cola'), allMatches.length)
    const drinksOnly = filterIndexedProducts(index, {
      query: 'cola', category: 'Drinks', favouriteIdSet, favouritesCategory: 'Favourites', topSellersCategory: 'Top Sellers', topSellerPopularity: 10
    })
    assert.ok(drinksOnly.every((item) => item.category === 'Drinks'))

    t.diagnostic(`n=${catalogue.length} buildMedianMs=${buildMs.toFixed(3)} scan20MedianMs=${scanMs.toFixed(3)} searchMedianMs=${searchMs.toFixed(3)} colaMatches=${allMatches.length}`)
    // Generous ceilings: this machine's measured medians are far below; the
    // point is catching order-of-magnitude regressions, not flaky timing.
    assert.ok(buildMs < 250, `index build ${buildMs}ms exceeds 250ms ceiling at n=${count}`)
    assert.ok(scanMs < 50, `20 scans ${scanMs}ms exceeds 50ms ceiling at n=${count}`)
    assert.ok(searchMs < 500, `search ${searchMs}ms exceeds 500ms ceiling at n=${count}`)
  })
}
