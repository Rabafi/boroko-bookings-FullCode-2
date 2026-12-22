import test from 'node:test'
import assert from 'node:assert/strict'
import { isCurrentLocalApScope, runConfirmedLocalApOperation } from '../../src/renderer/src/components/restaurant-accounting/apConfirmedOperation.js'

test('local AP confirmation requires the same loaded, verified operator scope and permission', () => {
  const current = { scopeKey: 'bar:operator-a', loadedScope: 'bar:operator-a', verified: true, canManage: true }
  assert.equal(isCurrentLocalApScope(current, 'bar:operator-a', 'canManage'), true)
  for (const changed of [
    { scopeKey: 'bar:operator-b' }, { loadedScope: '' }, { verified: false }, { canManage: false }
  ]) assert.equal(isCurrentLocalApScope({ ...current, ...changed }, 'bar:operator-a', 'canManage'), false)
  assert.equal(isCurrentLocalApScope(current, 'bar:operator-a', 'canPay'), false)
})

function retryHarness() {
  const pending = new Map()
  return { pending, async run(scope, action) {
    const key = pending.get(scope) || 'stable-operation'
    pending.set(scope, key)
    const result = await action(key)
    pending.delete(scope)
    return result
  } }
}

test('definitive AP refusal clears the retry key and never reports success', async () => {
  const h = retryHarness()
  await assert.rejects(runConfirmedLocalApOperation(h.run, 'payment', async () => ({
    outcome: 'refused', error: { message: 'Period locked' }
  })), /Period locked/)
  assert.equal(h.pending.size, 0)
  const committed = await runConfirmedLocalApOperation(h.run, 'payment', async () => ({ outcome: 'committed_local' }))
  assert.equal(committed.outcome, 'committed_local')
})

test('unknown AP outcomes retain the original retry identity', async () => {
  const h = retryHarness()
  await assert.rejects(runConfirmedLocalApOperation(h.run, 'payment', async () => ({ outcome: 'unknown' })), /unresolved/)
  assert.equal(h.pending.get('payment'), 'stable-operation')
  await assert.rejects(runConfirmedLocalApOperation(h.run, 'payment', async () => { throw new Error('timeout') }), /timeout/)
  assert.equal(h.pending.get('payment'), 'stable-operation')
  await runConfirmedLocalApOperation(h.run, 'payment', async key => {
    assert.equal(key, 'stable-operation')
    return { outcome: 'committed_local' }
  })
  assert.equal(h.pending.size, 0)
})
