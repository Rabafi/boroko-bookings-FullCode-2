import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness } from './harness.mjs'

test('A1 chart parent/description round-trip with cycle, type and version guards', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_growth_multi_outlet', 'bar_accounting_workforce'] })
  const upsert = (payload) => h.callWith(h.runtime, 'cmd_accounting_account_upsert', h.envelope('accounting.account.upsert', payload), { tokenHash: h.managerTokenHash })

  const parent = await upsert({ code: '1000', name: 'Cash', type: 'asset', active: true })
  assert.equal(parent.ok, true, JSON.stringify(parent.error))
  assert.equal(parent.result.parent_code, null)

  const child = await upsert({ code: '1010', name: 'Petty cash', type: 'asset', active: true, parent_code: '1000', description: 'Till float' })
  assert.equal(child.ok, true, JSON.stringify(child.error))
  assert.equal(child.result.parent_code, '1000')
  assert.equal(child.result.description, 'Till float')
  assert.equal(child.result.version, 1)

  // Omitted keys preserve stored parent/description on update.
  const renamed = await upsert({ code: '1010', name: 'Petty cash float', type: 'asset', active: true, expected_version: 1 })
  assert.equal(renamed.ok, true, JSON.stringify(renamed.error))
  assert.equal(renamed.result.parent_code, '1000')
  assert.equal(renamed.result.description, 'Till float')
  assert.equal(renamed.result.version, 2)

  // Cycle: parenting the parent under its child is refused.
  const cycle = await upsert({ code: '1000', name: 'Cash', type: 'asset', active: true, parent_code: '1010', expected_version: 1 })
  assert.equal(cycle.ok, false)
  assert.equal(cycle.error.code, 'VALIDATION_FAILED')

  // Type mismatch: liability child under an asset parent is refused.
  const wrongType = await upsert({ code: '2100', name: 'Tax payable', type: 'liability', active: true, parent_code: '1000' })
  assert.equal(wrongType.ok, false)
  assert.equal(wrongType.error.code, 'VALIDATION_FAILED')

  // Unknown parent and self-parent are refused.
  const unknownParent = await upsert({ code: '1020', name: 'Orphan', type: 'asset', active: true, parent_code: '9999' })
  assert.equal(unknownParent.ok, false)
  assert.equal(unknownParent.error.code, 'VALIDATION_FAILED')
  const selfParent = await upsert({ code: '1030', name: 'Self', type: 'asset', active: true, parent_code: '1030' })
  assert.equal(selfParent.ok, false)
  assert.equal(selfParent.error.code, 'VALIDATION_FAILED')

  // Stale expected version cannot overwrite the rename.
  const stale = await upsert({ code: '1010', name: 'Stale name', type: 'asset', active: true, expected_version: 1 })
  assert.equal(stale.ok, false)
  assert.equal(stale.error.code, 'ACCOUNT_VERSION_CONFLICT')

  // Explicit null clears parent/description.
  const cleared = await upsert({ code: '1010', name: 'Petty cash float', type: 'asset', active: true, parent_code: null, description: null, expected_version: 2 })
  assert.equal(cleared.ok, true, JSON.stringify(cleared.error))
  assert.equal(cleared.result.parent_code, null)
  assert.equal(cleared.result.description, null)

  // List read carries the round-tripped fields.
  const list = await h.query('accounting.accounts.list', { include_inactive: true }, { tokenHash: h.managerTokenHash })
  assert.equal(list.complete, true)
  const listedChild = list.data.find((row) => row.account_code === '1010')
  assert.ok(listedChild, 'child account listed')
  assert.equal(listedChild.parent_code, null)
  assert.ok('description' in listedChild)
})
