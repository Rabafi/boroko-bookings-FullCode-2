import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, sha256Text } from './harness.mjs'

// F25 residual (0262): direct-insert refusal shells outside the claim path
// (0247 tab.add price binding, 0254 shift.open zero-float, 0255 drawer
// close blockers) recreate the operations row after their sub-block
// rollback. Since 0262 those recreated rows carry the same licence
// evidence 0258 stamps on the claim path, captured via
// _licence_policy_evidence(command) at refusal time:
//   policy_version   = authority.entitlement_version at the refusal
//   posting_required = 0258 classification for the command (NULL for
//                      tab.add / shift.open, false for the wind-down
//                      drawer commands) -- identical to the claim-path
//                      row for the same command.
// Replays of the refused operation keep the originally captured evidence
// and are never restamped, exactly as for claim-path refusals.

const operationRow = async (h, operationId) => {
  const rows = (await h.migrator.query(
    `SELECT status, command, policy_version, posting_required, error
       FROM bar_local.operations WHERE operation_id = $1`,
    [operationId]
  )).rows
  assert.equal(rows.length, 1, `operation row exists for ${operationId}`)
  return rows[0]
}

const operationStatus = async (h, tokenHash, operationId) => {
  const rows = (await h.runtime.query(
    'SELECT bar_local.service_operation_status($1,$2,$3) AS status',
    [tokenHash, h.deviceId, operationId]
  )).rows
  return rows[0].status
}

test('tab.add PRICE_CHANGED direct refusal carries claim-path licence evidence; replay never restamps (0262)', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_growth_multi_outlet', 'bar_accounting_workforce'] })
  await h.openShift()

  const product = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
    sku: 'DIRECT-EVIDENCE-A', name: 'Direct Evidence A', category: 'Test', price: '10.00', tax_rate: '0', track_stock: false
  }))
  assert.equal(product.ok, true, JSON.stringify(product.error))
  const productId = product.result.product_id

  const opened = await h.call('cmd_tab_open', h.envelope('tab.open', { table_label: 'Evidence Table' }))
  assert.equal(opened.ok, true, JSON.stringify(opened.error))
  const tabId = opened.result.tab_id

  // Committed tab.add baseline: claim-path stamp for tab.add is
  // policy_version with posting_required NULL (tab.add is neither in the
  // 0258 posting list nor the wind-down allowlist).
  const round1Env = h.envelope('tab.add', {
    tab_id: tabId, expected_version: 1, items: [{ product_id: productId, quantity: '1' }]
  })
  const round1 = await h.call('cmd_tab_add', round1Env)
  assert.equal(round1.ok, true, JSON.stringify(round1.error))
  let row = await operationRow(h, round1Env.operation_id)
  assert.equal(row.status, 'committed')
  assert.equal(row.policy_version, '1')
  assert.equal(row.posting_required, null, 'committed tab.add classification is the baseline')

  // Price-bound add with a wrong previewed price: the 0247 shell rolls the
  // delegate back and recreates the operations row directly. That refused
  // row must carry the same evidence classification as the committed row.
  const refusedEnv = h.envelope('tab.add', {
    tab_id: tabId, expected_version: 2,
    items: [{ product_id: productId, quantity: '1' }],
    expected_unit_prices: ['9.99']
  })
  const refused = await h.call('cmd_tab_add', refusedEnv)
  assert.equal(refused.ok, false, JSON.stringify(refused))
  assert.equal(refused.error?.code, 'PRICE_CHANGED')
  row = await operationRow(h, refusedEnv.operation_id)
  assert.equal(row.status, 'refused')
  assert.equal(row.error?.code, 'PRICE_CHANGED')
  assert.equal(row.policy_version, '1', 'direct-insert shell stamps the v1 policy, not NULL')
  assert.equal(row.posting_required, null, 'same 0258 classification as committed tab.add')

  let status = await operationStatus(h, h.ownerTokenHash, refusedEnv.operation_id)
  assert.equal(status.status, 'refused')
  assert.equal(status.policy_version, 1)
  assert.equal(status.posting_required, null)

  // Nothing was added and the tab version did not move.
  const tab = await h.query('tab.get', { tab_id: tabId })
  assert.equal(tab.data.version, 2)
  assert.equal(tab.data.lines.length, 1)

  // Same-id replay: definitive refusal replayed, evidence untouched.
  const replay = await h.call('cmd_tab_add', refusedEnv)
  assert.equal(replay.ok, false)
  assert.equal(replay.error?.code, 'PRICE_CHANGED')
  assert.equal(replay.replayed, true)
  row = await operationRow(h, refusedEnv.operation_id)
  assert.equal(row.policy_version, '1')
  assert.equal(row.posting_required, null)

  // Policy moves to v2: the v1 refusal still replays with v1 evidence,
  // while a fresh PRICE_CHANGED refusal stamps v2.
  await h.runtime.query(
    'SELECT bar_local.service_install_signed_entitlement($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [h.ownerTokenHash, h.deviceId, h.businessId, 2, ['bar_growth_multi_outlet'], 'test-key',
     new Date().toISOString(), null, sha256Text('direct-refusal-evidence-v2')]
  )

  const replayAfter = await h.call('cmd_tab_add', refusedEnv)
  assert.equal(replayAfter.ok, false)
  assert.equal(replayAfter.replayed, true)
  row = await operationRow(h, refusedEnv.operation_id)
  assert.equal(row.policy_version, '1', 'replay after policy change keeps captured v1 evidence')
  assert.equal(row.posting_required, null)

  const freshEnv = h.envelope('tab.add', {
    tab_id: tabId, expected_version: 2,
    items: [{ product_id: productId, quantity: '1' }],
    expected_unit_prices: ['9.99']
  })
  const fresh = await h.call('cmd_tab_add', freshEnv)
  assert.equal(fresh.ok, false)
  assert.equal(fresh.error?.code, 'PRICE_CHANGED')
  row = await operationRow(h, freshEnv.operation_id)
  assert.equal(row.status, 'refused')
  assert.equal(row.policy_version, '2', 'fresh direct shell refusal stamps the current v2 policy')
  assert.equal(row.posting_required, null)
  const tabAfter = await h.query('tab.get', { tab_id: tabId })
  assert.equal(tabAfter.data.version, 2)
  assert.equal(tabAfter.data.lines.length, 1)
})

test('shift.open and drawer.period.submit direct refusals stamp their 0258 classifications (0262)', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_growth_multi_outlet', 'bar_accounting_workforce'] })
  await h.seedShiftCatalogue()
  await h.migrator.query("UPDATE bar_local.outlets SET cash_model = 'shared_drawer' WHERE id = $1", [h.outletId])

  // 0254 shell: nonzero float in a shared-drawer outlet. shift.open is
  // not posting-classified, so posting_required stays NULL -- exactly
  // like a claim-path shift.open (see db-licence-policy-evidence).
  const refusedShiftEnv = h.envelope('shift.open', { opening_float: '10.00' })
  const refusedShift = await h.call('cmd_shift_open', refusedShiftEnv)
  assert.equal(refusedShift.ok, false, JSON.stringify(refusedShift))
  assert.equal(refusedShift.error?.code, 'SHARED_DRAWER_ZERO_FLOAT')
  let row = await operationRow(h, refusedShiftEnv.operation_id)
  assert.equal(row.status, 'refused')
  assert.equal(row.policy_version, '1', 'direct shell stamps policy_version, not NULL')
  assert.equal(row.posting_required, null)

  const shiftReplay = await h.call('cmd_shift_open', refusedShiftEnv)
  assert.equal(shiftReplay.ok, false)
  assert.equal(shiftReplay.error?.code, 'SHARED_DRAWER_ZERO_FLOAT')
  assert.equal(shiftReplay.replayed, true)
  row = await operationRow(h, refusedShiftEnv.operation_id)
  assert.equal(row.policy_version, '1', 'replay keeps captured evidence')

  // 0255 shell: drawer submit blocked by a still-open Till shift.
  // drawer.period.submit is on the 0258 wind-down allowlist, so
  // posting_required must be false (not NULL, not true).
  const zeroShift = await h.call('cmd_shift_open', h.envelope('shift.open', { opening_float: '0.00' }))
  assert.equal(zeroShift.ok, true, JSON.stringify(zeroShift.error))
  const period = await h.call('cmd_drawer_period_open', h.envelope('drawer.period.open', { opening_float: '100.00' }))
  assert.equal(period.ok, true, JSON.stringify(period.error))

  const blockedEnv = h.envelope('drawer.period.submit', {
    period_id: period.result.period_id, counted_cash: '100.00', notes: null
  })
  const blocked = await h.call('cmd_drawer_period_submit', blockedEnv)
  assert.equal(blocked.ok, false, JSON.stringify(blocked))
  assert.equal(blocked.error?.code, 'DRAWER_CLOSE_OPEN_SHIFTS')
  row = await operationRow(h, blockedEnv.operation_id)
  assert.equal(row.status, 'refused')
  assert.equal(row.error?.code, 'DRAWER_CLOSE_OPEN_SHIFTS')
  assert.equal(row.policy_version, '1', 'wind-down direct shell stamps policy_version')
  assert.equal(row.posting_required, false, 'wind-down classification per 0258')

  const status = await operationStatus(h, h.ownerTokenHash, blockedEnv.operation_id)
  assert.equal(status.policy_version, 1)
  assert.equal(status.posting_required, false)

  // Replay returns the recorded refusal with evidence unchanged, and the
  // period remains open (no partial close).
  const blockedReplay = await h.call('cmd_drawer_period_submit', blockedEnv)
  assert.equal(blockedReplay.ok, false)
  assert.equal(blockedReplay.error?.code, 'DRAWER_CLOSE_OPEN_SHIFTS')
  assert.equal(blockedReplay.replayed, true)
  row = await operationRow(h, blockedEnv.operation_id)
  assert.equal(row.policy_version, '1')
  assert.equal(row.posting_required, false)
  assert.equal((await h.migrator.query('SELECT status FROM bar_local.drawer_periods WHERE id=$1', [period.result.period_id])).rows[0].status, 'open')
})
