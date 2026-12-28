import test from 'node:test'
import assert from 'node:assert/strict'
import { readDevicePendingState } from '../../src/renderer/src/components/hospitality-pos/bar-local/hposDevicePendingState.js'

const intent = { operationId: '6b03e0c1-9654-4dd5-a32c-84a2cb712df1', expectedVersion: 2, settings: { scanner: 'manual' } }
test('pending device recovery requires a confirmed scoped intent', async () => {
  const read = value => readDevicePendingState({ pending: async () => value }, () => true)
  assert.deepEqual(await read(null), { state: 'clear' })
  assert.deepEqual(await read(intent), { state: 'pending', intent })
  for (const value of [undefined, true, {}, { ...intent, operationId: '' }, { ...intent, expectedVersion: -1 }]) {
    assert.equal((await read(value)).state, 'unavailable')
  }
  assert.equal((await readDevicePendingState({ pending: async () => { throw Error('offline') } }, () => true)).state, 'unavailable')
})
test('late results and failures cannot reopen recovery after scope changes', async () => {
  let current = true, complete
  const pending = readDevicePendingState({ pending: () => new Promise(resolve => { complete = resolve }) }, () => current)
  current = false; complete(intent)
  assert.deepEqual(await pending, { state: 'stale' })
  assert.deepEqual(await readDevicePendingState({ pending: async () => { throw Error('offline') } }, () => false), { state: 'stale' })
})
