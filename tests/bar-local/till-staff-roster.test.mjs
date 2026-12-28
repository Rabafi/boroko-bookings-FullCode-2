import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createLocalHposTillApi } from '../../src/renderer/src/components/hospitality-pos/bar-local/nativeTillApi.js'

const staffId = '44444444-4444-4444-8444-444444444444'
const otherId = '55555555-5555-5555-8555-555555555555'
const lockedId = '66666666-6666-6666-8666-666666666666'
const user = { id: staffId, name: 'Owner' }
const baseBridge = {
  query: async () => { throw new Error('unexpected query') },
  command: async () => { throw new Error('unexpected command') },
  getOpenIntents: async () => [],
  retryOperation: async () => { throw new Error('unexpected retry') }
}

test('local till roster exposes selectable staff with PIN status for the operator dialog', async () => {
  const calls = []
  const bridge = {
    ...baseBridge,
    staffRoster: async () => {
      calls.push('roster')
      return [
        { id: staffId, display_name: 'Owner', role: 'owner', locked: false },
        { id: otherId, display_name: 'New bartender', role: 'cashier', locked: false },
        { id: lockedId, display_name: 'Locked out', role: 'cashier', locked: true }
      ]
    }
  }
  const staff = await createLocalHposTillApi(bridge, user).pos.getStaff()
  assert.deepEqual(calls, ['roster'])
  assert.deepEqual(staff, [
    { id: staffId, name: 'Owner', role: 'owner', status: 'active', has_pin: true },
    { id: otherId, name: 'New bartender', role: 'cashier', status: 'active', has_pin: true }
  ])
})

test('older service fallback roster also exposes selectable staff', async () => {
  const bridge = {
    ...baseBridge,
    staffRoster: async () => { throw new Error('route_not_found') },
    query: async (name) => {
      assert.equal(name, 'staff.list')
      return {
        complete: true,
        pagination: { has_more: false },
        unavailable: [],
        data: [{ staff_id: otherId, display_name: 'New bartender', role: 'cashier', status: 'active' }]
      }
    }
  }
  const staff = await createLocalHposTillApi(bridge, user).pos.getStaff()
  assert.deepEqual(staff, [{ id: otherId, name: 'New bartender', role: 'cashier', status: 'active', has_pin: true }])
})

test('Till unlock refresh is fenced to the current scope and request', () => {
  const terminal = readFileSync('src/renderer/src/components/hospitality-pos/HposTerminal.jsx', 'utf8')
  const start = terminal.indexOf('// Refresh whenever the dialog opens')
  const end = terminal.indexOf('const verifySharedOperator = async () => {', start)
  assert.ok(start > 0 && end > start)
  const refresh = terminal.slice(start, end)
  assert.match(refresh, /posApi\?\.getStaff\?\.\(\)/, 'refresh roster when the dialog opens')
  const localBranch = refresh.slice(refresh.indexOf('if (localAuthority)'), refresh.indexOf('} else {'))
  assert.match(localBranch, /setUnlockActiveStaffIds\(\[\]\)/, 'local Bar allows PIN-first activation before attendance')
  assert.doesNotMatch(localBranch, /workforce\.attendance\.current|getActiveShifts/, 'local unlock does not require attendance first')
  assert.match(refresh, /else \{[\s\S]*?getActiveShifts/, 'cloud attendance remains separately scoped')
  assert.match(terminal, /requireAttendance=\{!localAuthority\}/, 'local dialog does not require prior attendance')
  assert.match(refresh, /unlockRosterRequestRef\.current\.scope === scope/, 'scope fence is present')
  assert.match(refresh, /generation === generation/, 'newer requests invalidate older ones')
  assert.match(refresh, /active = false/, 'closing the dialog cancels its callbacks')
  assert.match(refresh, /\[showOperatorUnlock, unlockRosterScopeKey, localAuthority, posApi, selectedOutlet\?\.id\]/, 'scope changes refresh an open dialog')
  assert.doesNotMatch(refresh.slice(refresh.indexOf('if (localAuthority)'), refresh.indexOf('} else {')), /getActiveShifts/)
  assert.equal(terminal.match(/onClick=\{openOperatorUnlock\}/g)?.length, 1)
  assert.equal(terminal.match(/openOperatorUnlock\(\);/g)?.length, 2, 'shift start and payment blocker share the refresh')
})
