import test from 'node:test'
import assert from 'node:assert/strict'
import { client360Scope } from '../src/renderer/src/components/command-central/client360Scope.js'
import { commandCentralOperatorScope } from '../src/renderer/src/components/command-central/operatorScope.js'

test('client detail scope follows the selected lodge and authenticated operator session', () => {
  const user = { id: 'operator-a', lodge_id: 'hq', role: 'admin', isMasterAdmin: true }
  const runtime = { status: 'authenticated', generation: 1 }
  const scope = client360Scope('lodge-a', user, runtime)
  assert.ok(scope)
  assert.equal(client360Scope('lodge-a', { ...user }, { ...runtime }), scope)
  for (const next of [
    client360Scope('lodge-b', user, runtime),
    client360Scope('lodge-a', { ...user, id: 'operator-b' }, runtime),
    client360Scope('lodge-a', { ...user, lodge_id: 'other-hq' }, runtime),
    client360Scope('lodge-a', { ...user, role: 'manager' }, runtime),
    client360Scope('lodge-a', { ...user, isMasterAdmin: false }, runtime),
    client360Scope('lodge-a', { ...user, capability_overrides: { support: false } }, runtime),
    client360Scope('lodge-a', user, { ...runtime, generation: 2 }),
    client360Scope('lodge-a', user, { status: 'offline_trusted', generation: 1 })
  ]) assert.notEqual(next, scope)
  assert.equal(client360Scope('lodge-a', user, { status: 'signed_out' }), null)
  assert.equal(client360Scope('lodge-a', null, runtime), null)
  assert.equal(client360Scope(null, user, runtime), null)
})

test('operator scope is stable across override ordering and rejects revoked sessions', () => {
  const user = { id: 'operator', capability_overrides: { a: true, b: false } }
  assert.equal(commandCentralOperatorScope(user, null), commandCentralOperatorScope({ ...user, capability_overrides: { b: false, a: true } }, null))
  assert.equal(commandCentralOperatorScope(user, { status: 'locked' }), null)
})
