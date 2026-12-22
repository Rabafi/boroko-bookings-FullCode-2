import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness } from './harness.mjs'

test('owner add-on choices are scoped, versioned, auditable and survive grant changes', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'] })
  const prefs = async () => (await h.query('owner.addon_preferences')).data.preferences
  const set = (key, enabled, version) => h.envelope('owner.addon.set', {
    addon_key: key, enabled, expected_version: version
  })
  const stock = 'bar_stock_purchasing_pro'
  const accounting = 'bar_accounting_workforce'
  const initial = await prefs()
  assert.equal(initial.find((p) => p.addon_key === stock).version, 0)
  assert.equal(initial.find((p) => p.addon_key === stock).enabled, true)
  const off = set(stock, false, 0)
  await assert.rejects(h.call('cmd_owner_addon_set', off, { tokenHash: h.managerTokenHash }))
  const committed = await h.call('cmd_owner_addon_set', off)
  assert.equal(committed.outcome, 'committed_local')
  assert.equal(committed.result.version, 1)
  assert.equal((await h.call('cmd_owner_addon_set', off)).replayed, true)
  const stale = await h.call('cmd_owner_addon_set', set(stock, true, 0))
  assert.equal(stale.outcome, 'refused')
  assert.equal(stale.error.code, 'VERSION_CONFLICT')
  await assert.rejects(h.query('stock.replenishment'))
  await assert.rejects(h.query('accounting.trial_balance'))
  await h.runtime.query("SELECT bar_local.assert_operation_addon('sale.commit')")
  await assert.rejects(h.runtime.query("SELECT bar_local.assert_operation_addon('purchase_order.create')"))
  await assert.rejects(h.runtime.query("SELECT bar_local.assert_operation_addon('accounting.journal.post')"))
  const audit = await h.migrator.query("SELECT count(*)::int AS n FROM bar_local.audit_log WHERE action = 'owner.addon.updated'")
  assert.equal(audit.rows[0].n, 1)
  await h.runtime.query('SELECT bar_local.service_install_signed_entitlement($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [h.ownerTokenHash, h.deviceId, h.businessId, 2, [stock, accounting], 'test-key', new Date().toISOString(), null, 'a'.repeat(64)])
  assert.equal((await prefs()).find((p) => p.addon_key === stock).enabled, false)
  const on = await h.call('cmd_owner_addon_set', set(stock, true, 1))
  assert.equal(on.outcome, 'committed_local')
  await h.runtime.query("SELECT bar_local.assert_operation_addon('accounting.journal.post')")
  const deferred = await h.call('cmd_owner_addon_set', set('bar_growth_multi_outlet', false, 0))
  assert.equal(deferred.outcome, 'refused')
  assert.equal((await prefs()).find((p) => p.addon_key === accounting).enabled, true)
})
