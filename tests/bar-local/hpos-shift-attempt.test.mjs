import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareLocalShiftAttempt, readLocalShiftAttempt } from '../../src/renderer/src/components/hospitality-pos/bar-local/hposShiftAttempt.js'

const id = 'd69a7064-0c8c-4bbb-a2ce-290ddf62a627'
const store = () => {
  const values = new Map()
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }
}

test('shift start keeps its original amount and operation identity across retries', () => {
  const storage = store()
  const first = prepareLocalShiftAttempt(storage, 'scope', '25.50', () => id)
  assert.equal(first.operationId, id)
  assert.equal(readLocalShiftAttempt(storage, 'scope').openingFloat, '25.50')
  assert.throws(() => prepareLocalShiftAttempt(storage, 'scope', '40.00', () => assert.fail('must not allocate a new ID')), /opening float of 25\.50/)
  const retry = prepareLocalShiftAttempt(storage, 'scope', '25.50', () => assert.fail('must not allocate a new ID'))
  assert.equal(retry.operationId, id)
  assert.equal(retry.raw, first.raw)
})

test('damaged or unwritable shift-attempt storage prevents dispatch', () => {
  const storage = store()
  storage.setItem('scope', '{bad')
  assert.throws(() => prepareLocalShiftAttempt(storage, 'scope', '0', () => id), /cannot be read/)
  assert.equal(storage.getItem('scope'), '{bad')
  assert.throws(() => prepareLocalShiftAttempt({ getItem: () => null, setItem: () => { throw new Error('disk full') } }, 'scope', '0', () => id), /disk full/)
  assert.throws(() => prepareLocalShiftAttempt({ getItem: () => null, setItem: () => {} }, 'scope', '0', () => id), /could not be saved safely/)
})

test('legacy ID-only records are preserved and identified for journal-only recovery', () => {
  const storage = store()
  storage.setItem('scope', id)
  const saved = prepareLocalShiftAttempt(storage, 'scope', '10', () => assert.fail('must not replace legacy ID'))
  assert.equal(saved.legacy, true)
  assert.equal(saved.operationId, id)
  assert.equal(storage.getItem('scope'), id)
})
