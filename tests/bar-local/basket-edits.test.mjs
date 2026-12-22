import test from 'node:test'
import assert from 'node:assert/strict'
import { appendBasketInverse, applyBasketInverse, BASKET_HISTORY_LIMIT, createBasketInverse, parseQuickQuantity, undoBasketAddition } from '../../src/renderer/src/components/hospitality-pos/bar-local/basketEdits.js'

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

test('inverse history restores additions, quantities and removed lines with their options and position', () => {
  const a = { id: 'a', menu_item_id: 'p', quantity: 1, unit_price: 12, modifiers: [{ id: 'm', price_delta: 2 }] }
  const b = { id: 'b', menu_item_id: 'q', quantity: 1, unit_price: 4, modifiers: [] }
  const states = [[], [a], [{ ...a, quantity: 3 }], [{ ...a, quantity: 3 }, b], [b]]
  let history = []
  for (let i = 1; i < states.length; i++) history = appendBasketInverse(history, createBasketInverse(states[i-1], states[i], 'edit'))
  let current = states.at(-1)
  for (let i = history.length - 1; i >= 0; i--) {
    current = applyBasketInverse(current, history[i])
    assert.deepEqual(current, states[i])
  }
  assert.equal(applyBasketInverse([{ ...b, quantity: 7 }], history[2]), null)
  assert.equal(applyBasketInverse(states[4], history[3], () => false), null)
  assert.equal(appendBasketInverse(Array(BASKET_HISTORY_LIMIT).fill(history[0]), history[1]).length, BASKET_HISTORY_LIMIT)
  assert.equal(createBasketInverse(states[1], states[1], 'none'), null)
})
