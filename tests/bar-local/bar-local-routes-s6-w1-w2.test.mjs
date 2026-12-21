import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (relative) => readFileSync(join(root, relative), 'utf8')

const prep = read('src/renderer/src/components/restaurant/RestaurantPrepBatches.jsx')
const variance = read('src/renderer/src/components/restaurant/RestaurantRecipeVariance.jsx')
const roster = read('src/renderer/src/components/restaurant/BarWorkforceSchedule.jsx')
const workspace = read('src/renderer/src/components/restaurant/RestaurantWorkspace.jsx')

test('S6 prep batches: local Bar uses Stock Pro adapter, hosted keeps generic POS calls', () => {
  assert.match(prep, /createBarLocalStockProApi\(window\.api\?\.barLocal/)
  assert.match(prep, /authority_mode === 'bar_local'/)
  assert.match(prep, /requireLocalApi\(\)\.loadPrep\(\)/)
  assert.match(prep, /requireLocalApi\(\)\.savePrepItem\(window\.localStorage/)
  assert.match(prep, /requireLocalApi\(\)\.createPrepBatch\(window\.localStorage/)
  assert.match(prep, /requireLocalApi\(\)\.postPrepBatch\(window\.localStorage/)
  // Local service contract keys (catalogue.prep_item.save / stock.prep_batch.create):
  // produced_product_id + product_id ingredient lines, string quantities, and no
  // hosted-only produced_inventory_item_id/idempotency_key in the local payloads.
  const localSave = prep.slice(prep.indexOf('savePrepItem(window.localStorage'), prep.indexOf('window.api.pos.saveRestaurantPrepItem'))
  assert.match(localSave, /produced_product_id: itemForm\.producedInventoryItemId/)
  assert.match(localSave, /product_id: i\.inventoryItemId/)
  assert.match(localSave, /quantity: String\(i\.quantity \?\? ''\)\.trim\(\)/)
  assert.doesNotMatch(localSave, /produced_inventory_item_id|idempotency_key/)
  const localCreate = prep.slice(prep.indexOf('createPrepBatch(window.localStorage'), prep.indexOf('window.api.pos.createRestaurantPrepBatch'))
  assert.match(localCreate, /prep_item_id: batchForm\.prepItemId/)
  assert.match(localCreate, /planned_yield_quantity: String\(batchForm\.plannedYieldQuantity\)\.trim\(\)/)
  assert.doesNotMatch(localCreate, /produced_inventory_item_id|idempotency_key/)
  const localPost = prep.slice(prep.indexOf('postPrepBatch(window.localStorage'), prep.indexOf('window.api.pos.postRestaurantPrepBatch'))
  assert.match(localPost, /batch_id: batchId/)
  assert.match(localPost, /expected_version: Number\(/)
  // Hosted branch unchanged.
  assert.match(prep, /window\.api\.pos\.getRestaurantPrepItems\(\)/)
  assert.match(prep, /window\.api\.pos\.getRestaurantPrepBatches\(\)/)
  assert.match(prep, /window\.api\.pos\.saveRestaurantPrepItem\(/)
  assert.match(prep, /window\.api\.pos\.createRestaurantPrepBatch\(/)
  assert.match(prep, /window\.api\.pos\.postRestaurantPrepBatch\(batchId\)/)
  // Fail closed locally: local scope errors throw instead of falling back to hosted APIs.
  assert.match(prep, /No hosted prep request was made/)
})

test('S6 recipe variance: local Bar uses Stock Pro loadVariance, hosted keeps POS report calls', () => {
  assert.match(variance, /createBarLocalStockProApi\(window\.api\?\.barLocal/)
  assert.match(variance, /authority_mode === 'bar_local'/)
  assert.match(variance, /localApi\.loadVariance\(startDate, endDate\)/)
  assert.match(variance, /loaded\.unsnapshottedSaleLines === 0 && loaded\.unvaluedPreparationLossLines === 0/)
  assert.match(variance, /setSourceComplete\(evidenceComplete\)/)
  // Local branch must not touch the hosted POS bridge.
  const localBranchStart = variance.indexOf('if (localAuthority) {')
  const localBranchEnd = variance.indexOf("const pos = window.api?.pos", localBranchStart)
  assert.ok(localBranchStart >= 0 && localBranchEnd > localBranchStart)
  const localBranch = variance.slice(localBranchStart, localBranchEnd)
  assert.doesNotMatch(localBranch, /window\.api\?\.pos|getRecipeVarianceReport|getRecipePreparationLosses/)
  // Hosted branch unchanged, including the fail-closed source-completeness copy.
  assert.match(variance, /pos\.getRecipeVarianceReport\(startDate, endDate\)\.then\(unpackTransport\)/)
  assert.match(variance, /pos\.getRecipePreparationLosses\(startDate, endDate\)\.then\(unpackTransport\)/)
  assert.match(variance, /pos\.getRecipePreparationLossIngredientSummary\(startDate, endDate\)\.then\(unpackTransport\)/)
  assert.match(variance, /Variance evidence is unavailable until the server confirms complete report sources/)
  assert.match(variance, /No hosted variance request was made/)
})

test('W1 workforce roster: local Bar uses workforce schedule adapter, hosted keeps staffScheduling', () => {
  assert.match(roster, /createBarLocalWorkforceScheduleApi\(window\.api\?\.barLocal/)
  assert.match(roster, /authority_mode === 'bar_local'/)
  assert.match(roster, /requireLocalApi\(\)\.load\(window\.localStorage, weekStart, weekEnd\)/)
  assert.match(roster, /localApi\.schedule\(window\.localStorage/)
  assert.match(roster, /localApi\.cancel\(window\.localStorage/)
  assert.match(roster, /localApi\.retry\(window\.localStorage\)/)
  assert.match(roster, /requireLocalApi\(\)/)
  // Local schedule payload uses the workforce.shift.schedule contract shape.
  const localSchedule = roster.slice(roster.indexOf('localApi.schedule(window.localStorage'), roster.indexOf('window.api.staffScheduling.upsertSchedule'))
  assert.match(localSchedule, /staff_id: form\.staffId/)
  assert.match(localSchedule, /work_date: form\.date/)
  assert.match(localSchedule, /starts_at: form\.start/)
  assert.match(localSchedule, /ends_at: form\.end/)
  assert.match(localSchedule, /role_label: form\.role\.trim\(\)/)
  // Cancel requires a reason locally (workforce.shift.cancel contract).
  assert.match(roster, /localApi\.cancel\(window\.localStorage, row, reason\)/)
  assert.match(roster, /A reason is required to remove a roster entry in this Bar/)
  // Hosted branch unchanged.
  assert.match(roster, /window\.api\.staffScheduling\.getScheduleRange\(weekStart, weekEnd\)/)
  assert.match(roster, /window\.api\.users\.getAll\(\)/)
  assert.match(roster, /window\.api\.staffScheduling\.upsertSchedule\(/)
  assert.match(roster, /window\.api\.staffScheduling\.deleteEntry\(row\.id\)/)
  assert.match(roster, /Shift end time must be later than its start time/)
  assert.match(roster, /No hosted roster request was made/)
})

test('W2 tips tabs: workspace mounts RestaurantLocalTips locally and keeps hosted tips page otherwise', () => {
  assert.match(workspace, /import RestaurantLocalTips from '\.\/RestaurantLocalTips'/)
  assert.match(workspace, /function RestaurantTipsTab\(/)
  assert.match(workspace, /authority_mode === 'bar_local'/)
  assert.match(workspace, /<RestaurantLocalTips/)
  assert.match(workspace, /<RestaurantGrowthControls tabKey="tips" \/>/)
  // Both Tips & Payouts tabs (team + finance) route through the branching wrapper;
  // the policies tab keeps the hosted growth controls unchanged.
  const tipsTabs = workspace.match(/key: 'tips', label: 'Tips & Payouts'[^}]*Component: (\w+)/g) || []
  assert.equal(tipsTabs.length, 2)
  assert.ok(tipsTabs.every((tab) => tab.includes('Component: RestaurantTipsTab')))
  assert.match(workspace, /key: 'policies', label: 'Guest Policies', feature: 'pos', Component: RestaurantGrowthControls/)
  // Capability props mirror the local tips service contracts.
  assert.match(workspace, /canManageStaff=\{canAccessCapability\(access, 'staff\.manage'\)\}/)
  assert.match(workspace, /canReadSales=\{canAccessCapability\(access, 'pos\.reports'\)\}/)
  assert.match(workspace, /canCashup=\{canAccessCapability\(access, 'pos\.cashup'\)\}/)
})
