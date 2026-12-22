import test from 'node:test'
import assert from 'node:assert/strict'
import { parseQuickQuantity, undoBasketAddition } from '../../src/renderer/src/components/hospitality-pos/bar-local/basketEdits.js'

test('quick quantities reject partial, fractional, signed and overflowing values', () => {
  for (const raw of ['', '0', '-1', '1.5', '1e2', '100', '99999999999999999999', 'NaN']) {
    assert.equal(parseQuickQuantity(raw), null, raw)
  }
  assert.equal(parseQuickQuantity(' 6 '), 6)
  assert.equal(parseQuickQuantity('99'), 99)
})

test('undo reverses one whole addition and preserves subsequent edits', () => {
  const addition = { lineId: 1, menuItemId: 'a', quantity: 6, previousQuantity: 2 }
  const lines = [{ id: 1, menu_item_id: 'a', quantity: 8, modifiers: ['x'] }]
  assert.deepEqual(undoBasketAddition(lines, addition), [{ ...lines[0], quantity: 2 }])
  const edited = [{ ...lines[0], quantity: 9 }]
  assert.equal(undoBasketAddition(edited, addition), edited)
  assert.deepEqual(undoBasketAddition(lines, { ...addition, quantity: 8, previousQuantity: 0 }), [])
  assert.equal(lines[0].quantity, 8)
})
