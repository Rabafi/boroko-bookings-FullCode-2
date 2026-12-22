import test from 'node:test'
import assert from 'node:assert/strict'
import { buildRepeatPreview } from '../src/renderer/src/components/hospitality-pos/bar-local/repeatRound.js'

const menuItems = [{ id: 'p', name: 'Product', price: '10.00', is_available: true }]
const line = id => ({ tab_line_id: id, product_id: 'p', quantity: 1, unit_price: '10.00', status: 'open' })
const provenance = (id, op, seq, count = 1, tab = 'tab') => ({ tab_line_id: id, operation_id: op,
  is_tab_add: true, addition_commit_sequence: seq, operation_line_count: count, operation_tab_id: tab, modifier_snapshot: [] })
const preview = (lines, rows) => buildRepeatPreview({ tab: { tab_id: 'tab', version: 4, lines },
  provenance: { lines: rows }, menuItems })

test('conflicting provenance within a round requires explicit selection', () => {
  for (const second of [provenance('b', 'op', 11, 2), provenance('b', 'op', 10, 3),
    provenance('b', 'op', 10, 2, 'other-tab')]) {
    const result = preview([line('a'), line('b')], [provenance('a', 'op', 10, 2), second])
    assert.equal(result.mode, 'manual')
    assert.equal(result.reason, 'ambiguous-round')
  }
})

test('an unknown commit sequence cannot be assumed older than a known round', () => {
  for (const seq of [null, '', 'not-a-number', -1, 0]) {
    const result = preview([line('a'), line('b')], [provenance('a', 'first', 10), provenance('b', 'unknown', seq)])
    assert.equal(result.mode, 'manual')
    assert.equal(result.reason, 'ambiguous-round')
  }
})

test('duplicate line or provenance identities cannot be selected for repeat', () => {
  const duplicateProvenance = preview([line('a')], [provenance('a', 'first', 10), provenance('a', 'other', 11)])
  assert.equal(duplicateProvenance.mode, 'manual')
  assert.equal(duplicateProvenance.items[0].selectable, false)
  assert.ok(duplicateProvenance.items[0].issues.includes('ambiguous-line'))
  const duplicateLine = preview([line('a'), line('a')], [provenance('a', 'first', 10, 2)])
  assert.equal(duplicateLine.mode, 'manual')
  assert.ok(duplicateLine.items.every(item => !item.selectable))
})

test('consistent numeric database sequences still offer the latest complete round', () => {
  const result = preview([line('a'), line('b')], [provenance('a', 'first', '10'), provenance('b', 'second', '11')])
  assert.equal(result.mode, 'last-round')
  assert.deepEqual(result.items.map(item => item.tabLineId), ['b'])
})
