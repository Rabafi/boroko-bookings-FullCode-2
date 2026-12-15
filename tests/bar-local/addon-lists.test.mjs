import test from 'node:test'
import assert from 'node:assert/strict'
import { BAR_POS_ADDON_CATALOG, deriveLocalAddonLists, resolveBarAddonState } from '../../src/shared/commercialEntitlements.js'

const STOCK = 'bar_stock_purchasing_pro'
const ACCOUNTING = 'bar_accounting_workforce'
const GROWTH = 'bar_growth_multi_outlet'
const allOn = () => true
const allOff = () => false

test('trial: every add-on is owned even when every preference is off (F13)', () => {
  const { ownedAddons, enterpriseAddons } = deriveLocalAddonLists(BAR_POS_ADDON_CATALOG, {
    trialActive: true, enabledKeys: new Set(), preferenceEnabled: allOff
  })
  assert.deepEqual(ownedAddons, [STOCK, ACCOUNTING, GROWTH])
  assert.deepEqual(enterpriseAddons, [])
})

test('paid Accounting alone stays owned but never enabled without Stock (F14)', () => {
  const { ownedAddons, enterpriseAddons } = deriveLocalAddonLists(BAR_POS_ADDON_CATALOG, {
    trialActive: false, enabledKeys: new Set([ACCOUNTING]), preferenceEnabled: allOn
  })
  assert.deepEqual(ownedAddons, [ACCOUNTING])
  assert.deepEqual(enterpriseAddons, [])
})

test('paid Accounting with Stock: both enabled when preferences are on', () => {
  const { ownedAddons, enterpriseAddons } = deriveLocalAddonLists(BAR_POS_ADDON_CATALOG, {
    trialActive: false, enabledKeys: new Set([STOCK, ACCOUNTING]), preferenceEnabled: allOn
  })
  assert.deepEqual(ownedAddons, [STOCK, ACCOUNTING])
  assert.deepEqual(enterpriseAddons, [STOCK, ACCOUNTING])
})

test('trimming Stock on this till also hides Accounting (dependency closure)', () => {
  const { ownedAddons, enterpriseAddons } = deriveLocalAddonLists(BAR_POS_ADDON_CATALOG, {
    trialActive: false,
    enabledKeys: new Set([STOCK, ACCOUNTING]),
    preferenceEnabled: (key) => key !== STOCK
  })
  assert.deepEqual(ownedAddons, [STOCK, ACCOUNTING])
  assert.deepEqual(enterpriseAddons, [])
})

test('expanded feature keys from a grant still resolve ownership', () => {
  const accounting = BAR_POS_ADDON_CATALOG.find((addon) => addon.addonKey === ACCOUNTING)
  const { ownedAddons } = deriveLocalAddonLists(BAR_POS_ADDON_CATALOG, {
    trialActive: false,
    enabledKeys: new Set([...accounting.includedFeatures, ...BAR_POS_ADDON_CATALOG.find((addon) => addon.addonKey === STOCK).includedFeatures]),
    preferenceEnabled: allOn
  })
  assert.deepEqual(ownedAddons, [STOCK, ACCOUNTING])
})

test('unknown dependency keys fail closed instead of enabling', () => {
  const catalog = [
    { addonKey: 'bar_stock_purchasing_pro', includedFeatures: [] },
    { addonKey: 'bar_accounting_workforce', includedFeatures: [], requiredAddonKeys: ['bar_missing_dependency'] }
  ]
  const { ownedAddons, enterpriseAddons } = deriveLocalAddonLists(catalog, {
    trialActive: false,
    enabledKeys: new Set(['bar_stock_purchasing_pro', 'bar_accounting_workforce']),
    preferenceEnabled: allOn
  })
  assert.deepEqual(ownedAddons, ['bar_stock_purchasing_pro', 'bar_accounting_workforce'])
  assert.deepEqual(enterpriseAddons, ['bar_stock_purchasing_pro'])
})

test('resolver decision table: unverified, expired, not-owned, hidden, prerequisite, operational (W01)', () => {
  const base = {
    addonKey: ACCOUNTING, trialActive: false, licenseState: 'active', scopeVerified: true,
    isOwner: true, ownedKeys: new Set([STOCK, ACCOUNTING]), enabledKeys: new Set([STOCK, ACCOUNTING]),
    preferenceEnabled: allOn
  }
  assert.equal(resolveBarAddonState({ ...base, scopeVerified: false }).reason, 'unverified')
  assert.equal(resolveBarAddonState({ ...base, licenseState: 'unknown' }).reason, 'unverified')
  assert.equal(resolveBarAddonState({ ...base, licenseState: 'expired' }).reason, 'expired')
  assert.equal(resolveBarAddonState({ ...base, ownedKeys: new Set([STOCK]) }).reason, 'not-owned')
  const hidden = resolveBarAddonState({ ...base, preferenceEnabled: () => false })
  assert.equal(hidden.reason, 'hidden-here')
  assert.equal(hidden.canToggle, true)
  assert.equal(hidden.action, 'show-on-till')
  const missing = resolveBarAddonState({ ...base, ownedKeys: new Set([ACCOUNTING]), enabledKeys: new Set([ACCOUNTING]) })
  assert.equal(missing.reason, 'prerequisite-missing')
  assert.equal(missing.blockedBy, STOCK)
  const prereqHidden = resolveBarAddonState({ ...base, enabledKeys: new Set([ACCOUNTING]) })
  assert.equal(prereqHidden.reason, 'prerequisite-hidden')
  assert.equal(prereqHidden.blockedBy, STOCK)
  const operational = resolveBarAddonState(base)
  assert.equal(operational.reason, 'operational')
  assert.equal(operational.canOpen, true)
  // Non-owners never receive ownership detail for closed bundles.
  const cashierHidden = resolveBarAddonState({ ...base, isOwner: false, preferenceEnabled: () => false })
  assert.equal(cashierHidden.reason, 'hidden-here')
  assert.equal(cashierHidden.canToggle, false)
  const cashierMissing = resolveBarAddonState({ ...base, isOwner: false, ownedKeys: new Set([ACCOUNTING]), enabledKeys: new Set() })
  assert.equal(cashierMissing.reason, 'hidden-here')
  assert.deepEqual(cashierMissing.visibleChoices, [])
})

test('catalog dependency metadata matches the hosted definition (F14)', () => {
  const accounting = BAR_POS_ADDON_CATALOG.find((addon) => addon.addonKey === ACCOUNTING)
  assert.deepEqual([...(accounting.requiredAddonKeys || [])], [STOCK])
})
