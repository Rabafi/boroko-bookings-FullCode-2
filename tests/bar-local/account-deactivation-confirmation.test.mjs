import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { confirmLocalAccountDeactivation } from '../../src/renderer/src/components/restaurant-accounting/accountDeactivationConfirmation.js'

const account = { id: 'account-a', code: '1200', is_active: true, version: 4 }
const input = { enteredCode: '1200', account, currentAccount: { ...account }, scopeKey: 'bar:owner:device',
  currentScopeKey: 'bar:owner:device', verified: true, canManage: true }

test('local deactivation requires the exact account code and current verified authority', () => {
  assert.equal(confirmLocalAccountDeactivation(input), true)
  assert.equal(confirmLocalAccountDeactivation({ ...input, enteredCode: ' 1200 ' }), true)
  for (const change of [{ enteredCode: null }, { enteredCode: '1201' }, { verified: false },
    { canManage: false }, { currentScopeKey: 'another:owner:device' }, { currentAccount: null },
    { currentAccount: { ...account, version: 5 } }, { currentAccount: { ...account, is_active: false } },
    { currentAccount: { ...account, id: 'another' } }, { account: { ...account, version: undefined } }]) {
    assert.equal(confirmLocalAccountDeactivation({ ...input, ...change }), false)
  }
})

test('the chart uses the controlled confirmation before the local save', () => {
  const chart = readFileSync(new URL('../../src/renderer/src/components/restaurant-accounting/RestaurantChartOfAccounts.jsx', import.meta.url), 'utf8')
  const action = chart.slice(chart.indexOf('const deactivate = async'), chart.indexOf('return <AccountingPage'))
  assert.match(action, /await promptText\(/)
  assert.match(action, /confirmLocalAccountDeactivation\(/)
  assert.ok(action.indexOf('confirmLocalAccountDeactivation(') < action.indexOf('await localApi.save('))
  assert.match(chart, /\{promptDialog\}/)
})
