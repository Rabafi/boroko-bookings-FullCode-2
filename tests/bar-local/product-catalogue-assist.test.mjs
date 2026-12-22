import test from 'node:test'
import assert from 'node:assert/strict'
import { catalogueAssistance, catalogueCleanup, recipeConsumption } from '../../src/renderer/src/components/hospitality-pos/bar-local/productCatalogueAssist.js'

const items = [
  { id: 'a', name: 'Water 330 ml', barcode: '00123', category: 'Drinks' },
  { id: 'b', name: 'Water 6 pack', barcode: '00999', category: 'Drinks' },
  { id: 'c', name: 'Archived water', barcode: 'OLD', archived_at: '2026-01-01' }
]
test('barcode matches include archived products and exclude the edited identity', () => {
  assert.equal(catalogueAssistance({ items, code: ' old ' }).barcodeMatches[0].id, 'c')
  assert.equal(catalogueAssistance({ items, code: '00123', editingId: 'a' }).barcodeMatches.length, 0)
  assert.equal(catalogueAssistance({ items, code: '123' }).barcodeMatches.length, 0)
})
test('similar names are soft, bounded suggestions and never mutate the source', () => {
  const before = structuredClone(items)
  const result = catalogueAssistance({ items, name: 'WATER 330 ml' })
  assert.equal(result.similar[0].id, 'a')
  assert.equal(result.barcodeMatches.length, 0)
  assert.ok(result.similar.every((row) => !row.archived_at))
  assert.deepEqual(items, before)
})

test('normalized name and category rank active single-product templates without merging', () => {
  const rows = [
    { id: 'a', name: 'Water 330 ml', category: 'Other' },
    { id: 'b', name: 'Water—330 ml', category: 'Drinks' },
    { id: 'c', name: 'Water 330 ml', category: 'Drinks', archived_at: 'old' },
    { id: 'd', name: 'Water 330 ml', category: 'Drinks', template_kind: 'bar_pack' }
  ]
  assert.deepEqual(catalogueAssistance({ items: rows, name: 'WATER 330 ML', category: 'Drinks' }).similar.map(row => row.id), ['b', 'a'])
})

test('cleanup requires a complete snapshot and only flags review candidates', () => {
  const input = {
    items: [
      { id: 'a', name: 'Water', unit: 'bottle', inventory_item_id: 's', is_available: true },
      { id: 'b', name: 'WATER!', is_available: false },
      { id: 'c', name: 'Old', archived_at: 'old' }
    ],
    stock: [{ id: 's', name: 'Water stock', unit: 'case', current_stock: 0, is_active: true },
      { id: 'old', name: 'Old stock', unit: 'bottle', current_stock: 3, is_active: false }],
    products: [{ product_id: 'r', name: 'Recipe', recipe_version: 2, recipe_lines: [{ quantity: '1' }] }]
  }
  const before = structuredClone(input)
  assert.equal(catalogueCleanup({ ...input, verified: false }), null)
  const issues = catalogueCleanup({ ...input, verified: true })
  assert.deepEqual(new Set(issues.map(issue => issue.kind)), new Set(['unit', 'unsellable', 'name', 'archived_stock', 'recipe']))
  assert.deepEqual(input, before)
})

test('recipe preview requires a version and complete active ingredient units', () => {
  const product = { recipe_version: 3, recipe_lines: [{ ingredient_product_id: 's', quantity: '0.25' }] }
  const stock = [{ id: 's', name: 'Ingredient', unit: 'kg', is_active: true }]
  assert.deepEqual(recipeConsumption(product, stock), { version: 3, lines: [{ id: 's', name: 'Ingredient', quantity: 0.25, unit: 'kg' }] })
  assert.equal(recipeConsumption({ ...product, recipe_version: 0 }, stock), null)
  assert.equal(recipeConsumption(product, []), null)
  assert.equal(recipeConsumption(product, [{ ...stock[0], is_active: false }]), null)
  assert.equal(recipeConsumption({ ...product, recipe_lines: [{ ingredient_product_id: 's', quantity: 0 }] }, stock), null)
})
