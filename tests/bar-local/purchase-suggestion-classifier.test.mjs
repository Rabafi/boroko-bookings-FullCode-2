import test from 'node:test'
import assert from 'node:assert/strict'
import {
  classifySuggestionRow, classifySuggestions, lineEstimateCents, stockMicros
} from '../../src/renderer/src/components/restaurant/purchaseSuggestionClassifier.js'

const PID = '11111111-1111-4111-8111-111111111111'
const SID = '22222222-2222-4222-8222-222222222222'
const row = (overrides = {}) => ({
  product_id: PID, name: 'Castle', unit: 'bottle', track_stock: true, active: true,
  product_version: 3, quantity: '4', reorder_level: '10', unit_cost: '9.50', ...overrides
})
const pref = (overrides = {}) => ({
  supplier_id: SID, supplier_name: 'BevCo', supplier_active: true, supplier_version: 2,
  product_version: 3, supplier_item_version: 5, last_unit_cost: '9.50', ...overrides
})

test('below threshold: positive exact gap, selectable, exact micros (W04)', () => {
  const result = classifySuggestionRow(row(), pref())
  assert.equal(result.kind, 'orderable')
  assert.equal(result.selectable, true)
  assert.equal(result.suggestion.suggested_quantity, '6')
  assert.equal(result.suggestion.cost_known, true)
})

test('at threshold: watch entry, zero quantity never selectable (W04 acceptance)', () => {
  const result = classifySuggestionRow(row({ quantity: '10' }), pref())
  assert.equal(result.kind, 'watch')
  assert.equal(result.suggestion.suggested_quantity, '0')
  assert.equal(result.selectable, false)
})

test('above threshold and disabled threshold are distinct exclusions', () => {
  assert.equal(classifySuggestionRow(row({ quantity: '11' }), pref()).kind, 'above-threshold')
  const disabled = classifySuggestionRow(row({ reorder_level: '0' }), pref())
  assert.equal(disabled.kind, 'threshold-disabled')
  assert.equal(disabled.malformed, false)
})

test('fractional quantities stay exact (no float, no toFixed(1) loss)', () => {
  const result = classifySuggestionRow(row({ quantity: '4.25', reorder_level: '10.5' }), pref())
  assert.equal(result.suggestion.suggested_quantity, '6.25')
})

test('missing supplier, inactive supplier, version conflict and missing cost classify as problems', () => {
  assert.deepEqual(classifySuggestionRow(row(), null).problems, ['missing-supplier'])
  assert.deepEqual(classifySuggestionRow(row(), pref({ supplier_active: false })).problems, ['inactive-supplier'])
  assert.deepEqual(classifySuggestionRow(row(), pref({ product_version: 2 })).problems, ['version-conflict'])
  const noCost = classifySuggestionRow(row({ unit_cost: null }), pref({ last_unit_cost: null }))
  assert.deepEqual(noCost.problems, ['missing-cost'])
  assert.equal(noCost.suggestion.last_unit_cost, null)
  assert.equal(noCost.selectable, false)
})

test('verified zero cost is known cost, distinct from missing', () => {
  const result = classifySuggestionRow(row(), pref({ last_unit_cost: '0' }))
  assert.equal(result.suggestion.cost_known, true)
  assert.equal(result.suggestion.last_unit_cost, '0')
  assert.deepEqual(result.problems, [])
})

test('malformed identity/quantity is flagged, never silently suggested', () => {
  assert.equal(classifySuggestionRow(row({ product_id: 'nope' }), pref()).malformed, true)
  assert.equal(classifySuggestionRow(row({ quantity: '1e3' }), pref()).malformed, true)
  const { suggestions, malformedCount } = classifySuggestions([row(), row({ product_id: 'bad' })], () => pref())
  assert.equal(suggestions.length, 1)
  assert.equal(malformedCount, 1)
})

test('line estimates are integer cents with server-style per-line rounding', () => {
  assert.equal(lineEstimateCents(stockMicros('6.25'), '9.50'), 5938) // 59.375 -> 59.38
  assert.equal(lineEstimateCents(stockMicros('1'), '0.005'), 1) // half a cent rounds half-up to 1
  assert.equal(lineEstimateCents(stockMicros('3'), '3.3333'), 1000) // 9.9999 -> 10.00
  assert.equal(lineEstimateCents(stockMicros('3'), null), null)
})
