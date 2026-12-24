import test from 'node:test'
import assert from 'node:assert/strict'
import { commandCentralSearchRequestKey } from '../src/renderer/src/components/command-central/searchScope.js'
import { commandCentralOperatorScope } from '../src/renderer/src/components/command-central/operatorScope.js'

test('typing invalidates the previous query until the displayed input is debounced', () => {
  assert.equal(commandCentralSearchRequestKey('operator', 'new query', 'old query'), null)
  assert.equal(commandCentralSearchRequestKey('operator', '', 'old query'), null)
  assert.equal(commandCentralSearchRequestKey('operator', ' a ', 'a'), null)
  assert.equal(commandCentralSearchRequestKey('operator', '  new query  ', 'new query'),
    commandCentralSearchRequestKey('operator', 'new query', 'new query'))
  assert.deepEqual(JSON.parse(commandCentralSearchRequestKey('operator', 'new query', 'new query')), ['operator', 'new query'])
})

test('the same query cannot share results across operators, permissions or session generations', () => {
  const user = { id:'operator-a', lodge_id:'hq', role:'admin' }
  const runtime = { status:'authenticated', generation:1 }
  const key = (u, r) => commandCentralSearchRequestKey(commandCentralOperatorScope(u, r), 'cash', 'cash')
  const original = key(user, runtime)
  for (const next of [
    key({ ...user, id:'operator-b' }, runtime),
    key({ ...user, capability_overrides:{ search:false } }, runtime),
    key(user, { ...runtime, generation:2 }),
    key(user, { status:'signed_out', generation:2 })
  ]) assert.notEqual(next, original)
  assert.equal(key(user, { status:'signed_out' }), null)
  assert.equal(commandCentralSearchRequestKey(null, 'cash', 'cash'), null)
})
