// G1/S5/A2 Bar-routing contracts (2026-12-14).
// G1: outer LocalBarAddonGate resolver outcome vs inner workspace tab
// decision must agree — denial denies inside too, trial/active allowance
// is never re-denied on base-feature absence. Hosted (no addonState)
// behaviour is unchanged. S5: Recipes & margin mounts the local recipes
// adapter on a local Bar. A2: no pending-draft list read exists yet; the
// typed-draft review contract is documented in the GL surface.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { getTabCapabilities, getTabDecision, resolveWorkspaceTab } from '../../src/shared/workspaceTabAccess.js'
import { BAR_POS_ADDON_CATALOG, resolveBarAddonState } from '../../src/shared/commercialEntitlements.js'
import { APP_FEATURES } from '../../src/shared/accessControl.js'
import { createBarLocalRecipesApi } from '../../src/renderer/src/components/restaurant/barLocalRecipesApi.js'

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const read = (relativePath) => readFileSync(resolve(root, relativePath), 'utf8')

const STOCK = 'bar_stock_purchasing_pro'
const ACCOUNTING = 'bar_accounting_workforce'
const allFalseFeatures = Object.fromEntries(APP_FEATURES.map((feature) => [feature, false]))
const allTrueFeatures = Object.fromEntries(APP_FEATURES.map((feature) => [feature, true]))
const accessWith = (...capabilities) => ({ capabilities: Object.fromEntries(capabilities.map((capability) => [capability, true])) })

const recipesTab = { key: 'recipes', feature: 'inventory', capability: 'inventory.view' }
const salesTab = { key: 'sales', feature: 'reports' }

function resolverInput(overrides = {}) {
  return {
    addonKey: STOCK,
    licenseState: 'trial',
    scopeVerified: true,
    isOwner: true,
    ownedKeys: new Set([STOCK, ACCOUNTING]),
    enabledKeys: new Set([STOCK, ACCOUNTING]),
    preferenceEnabled: () => true,
    ...overrides
  }
}

test('G1 agreement matrix: inner decision follows the outer resolver outcome', () => {
  const cases = [
    {
      name: 'trial operational, base features absent',
      resolver: {},
      workspace: 'menu', tab: recipesTab,
      access: accessWith('inventory.view'), features: allFalseFeatures,
      outer: true, inner: true
    },
    {
      name: 'paid Accounting operational, base features absent',
      resolver: { addonKey: ACCOUNTING, licenseState: 'active' },
      workspace: 'finance', tab: salesTab,
      access: accessWith('reports.view'), features: allFalseFeatures,
      outer: true, inner: true
    },
    {
      name: 'not owned denies inside too, even when base features allow',
      resolver: { ownedKeys: new Set(), enabledKeys: new Set() },
      workspace: 'menu', tab: recipesTab,
      access: accessWith('inventory.view'), features: allTrueFeatures,
      outer: false, inner: false, reason: 'addon'
    },
    {
      name: 'switched off on this till denies inside too',
      resolver: { preferenceEnabled: () => false },
      workspace: 'menu', tab: recipesTab,
      access: accessWith('inventory.view'), features: allTrueFeatures,
      outer: false, inner: false, reason: 'addon'
    },
    {
      name: 'prerequisite missing (Accounting without Stock) denies inside too',
      resolver: { addonKey: ACCOUNTING, licenseState: 'active', ownedKeys: new Set([ACCOUNTING]), enabledKeys: new Set([ACCOUNTING]) },
      workspace: 'finance', tab: salesTab,
      access: accessWith('reports.view'), features: allTrueFeatures,
      outer: false, inner: false, reason: 'addon'
    },
    {
      name: 'prerequisite hidden denies inside too',
      resolver: { addonKey: ACCOUNTING, licenseState: 'active', enabledKeys: new Set([ACCOUNTING]) },
      workspace: 'finance', tab: salesTab,
      access: accessWith('reports.view'), features: allTrueFeatures,
      outer: false, inner: false, reason: 'addon'
    },
    {
      name: 'expired licence denies inside too',
      resolver: { licenseState: 'expired' },
      workspace: 'menu', tab: recipesTab,
      access: accessWith('inventory.view'), features: allTrueFeatures,
      outer: false, inner: false, reason: 'addon'
    },
    {
      name: 'unverified scope denies inside too',
      resolver: { scopeVerified: false },
      workspace: 'menu', tab: recipesTab,
      access: accessWith('inventory.view'), features: allTrueFeatures,
      outer: false, inner: false, reason: 'addon'
    },
    {
      name: 'operational add-on still enforces capability',
      resolver: {},
      workspace: 'menu', tab: recipesTab,
      access: accessWith('pos.view'), features: allFalseFeatures,
      outer: true, inner: false, reason: 'capability'
    },
    {
      name: 'operational add-on with no capability context fails closed',
      resolver: {},
      workspace: 'menu', tab: recipesTab,
      access: null, features: allFalseFeatures,
      outer: true, inner: false, reason: 'no-capability-context'
    }
  ]
  for (const scenario of cases) {
    const outcome = resolveBarAddonState(resolverInput(scenario.resolver))
    assert.equal(outcome.canOpen, scenario.outer, `${scenario.name}: outer`)
    const decision = getTabDecision(scenario.workspace, scenario.tab, {
      access: scenario.access, features: scenario.features, addonState: outcome
    })
    assert.equal(decision.allowed, scenario.inner, `${scenario.name}: inner`)
    if (scenario.reason) assert.equal(decision.reason, scenario.reason, `${scenario.name}: reason`)
  }
})

test('G1 hosted behaviour unchanged when no addonState is supplied', () => {
  const denied = getTabDecision('menu', recipesTab, { access: accessWith('inventory.view'), features: allFalseFeatures })
  assert.deepEqual(denied, { allowed: false, reason: 'commercial' })
  const allowed = getTabDecision('menu', recipesTab, { access: accessWith('inventory.view'), features: allTrueFeatures })
  assert.equal(allowed.allowed, true)
  const noCapability = getTabDecision('menu', recipesTab, { access: accessWith('pos.view'), features: allTrueFeatures })
  assert.deepEqual(noCapability, { allowed: false, reason: 'capability' })
})

test('G1 workspace tab resolution shares the gate outcome for requested tabs', () => {
  const tabs = [
    { key: 'menu', feature: 'pos', capability: 'pos.menu_manage' },
    recipesTab
  ]
  const access = accessWith('pos.menu_manage', 'inventory.view')
  const operational = resolveBarAddonState(resolverInput())
  const allowed = resolveWorkspaceTab('menu', tabs, 'recipes', 'menu', { access, features: allFalseFeatures, addonState: operational })
  assert.equal(allowed.tab?.key, 'recipes')
  assert.deepEqual(allowed.visible.map((tab) => tab.key), ['menu', 'recipes'])

  const deniedOutcome = resolveBarAddonState(resolverInput({ ownedKeys: new Set(), enabledKeys: new Set() }))
  const denied = resolveWorkspaceTab('menu', tabs, 'recipes', 'menu', { access, features: allTrueFeatures, addonState: deniedOutcome })
  assert.equal(denied.tab, null)
  assert.equal(denied.denied.tab.key, 'recipes')
  assert.equal(denied.denied.reason, 'addon')
})

test('G1 source wiring: gate resolves once and hands the outcome to the workspace', () => {
  const shell = read('src/renderer/src/components/hospitality-pos/LocalBarHposShell.jsx')
  assert.match(shell, /function LocalBarAddonGate[\s\S]*access\.entitlement\.enterprise_addons\.includes\(addonKey\)/)
  assert.match(shell, /const gatedChild = \(state\) => isValidElement\(children\) \? cloneElement\(children, \{ addonState: state \}\) : children/)
  assert.match(shell, /if \(verified && enabled && addonState\.canOpen\) return gatedChild\(addonState\)/)
  // The shell feature map overrides add-on-owned APP_FEATURES with the
  // same resolver outcome instead of raw grant-feature presence alone.
  assert.match(shell, /for \(const addon of BAR_POS_ADDON_CATALOG\) \{[\s\S]*featureMap\[feature\] = addonState\.canOpen === true/)

  const workspace = read('src/renderer/src/components/restaurant/RestaurantWorkspace.jsx')
  assert.match(workspace, /enabledTabs = null, addonState = null/)
  assert.match(workspace, /const tabAccessContext = \{ access, features: features \|\| \{\}, addonState \}/)
  assert.match(workspace, /<FeatureGate feature=\{viewTab\?\.feature\} context=\{context\} addonState=\{addonState\}>/)
  assert.match(workspace, /getVisibleWorkspaceTabs\(workspace, nextDefinition\.tabs, tabAccessContext\)/)
  assert.match(workspace, /resolveWorkspaceTab\(workspace, candidates, requestedTab, defaultTab, tabAccessContext\)/)

  const tabAccess = read('src/shared/workspaceTabAccess.js')
  assert.match(tabAccess, /addonGate\.canOpen !== true\) return \{ allowed: false, reason: 'addon' \}/)
})

test('S5 source wiring: Recipes mounts the local recipes adapter on a local Bar', () => {
  assert.equal(typeof createBarLocalRecipesApi, 'function')
  const recipes = read('src/renderer/src/components/restaurant/RestaurantRecipes.jsx')
  assert.match(recipes, /createBarLocalRecipesApi\(window\.api\?\.barLocal, localScope\)/)
  assert.match(recipes, /if \(localAuthority\) \{[\s\S]*await api\.load\(\)/)
  assert.match(recipes, /if \(localAuthority\) \{[\s\S]*api\.save\(window\.localStorage, localPayload\)/)
  assert.match(recipes, /product_id: form\.menu_item_id/)
  assert.match(recipes, /expected_version: existingRecipe \? Number\(existingRecipe\.version\) \|\| 0 : 0/)
  assert.match(recipes, /async function deleteRecipe\(id\) \{[\s\S]*if \(localAuthority\)/)
  assert.match(recipes, /api\.retry\(window\.localStorage, pending\.productId\)/)
  // Hosted paths remain for non-local mounts.
  assert.match(recipes, /window\.api\.pos\.getRecipes\(\)/)
  assert.match(recipes, /window\.api\.pos\.saveRecipe\(payload\)/)
  assert.match(recipes, /window\.api\.pos\.deleteRecipe\(id\)/)
  const adapter = read('src/renderer/src/components/restaurant/barLocalRecipesApi.js')
  assert.match(adapter, /command: 'catalogue\.recipe\.set'/)
  for (const addon of BAR_POS_ADDON_CATALOG) assert.ok(addon.addonKey)
})

test('G1 follow-up: local team tips mirrors finance-close tips exactly; hosted unchanged', () => {
  const shell = read('src/renderer/src/components/hospitality-pos/LocalBarHposShell.jsx')
  const routeLine = (routePath) => shell.split(/\r?\n/).find((line) => line.includes(`path="${routePath}"`)) || ''
  const teamLine = routeLine('restaurant/team-workspace')
  const performanceLine = routeLine('restaurant/staff-performance')
  const financeLine = routeLine('restaurant/finance-close')
  // Team tips is enabled under the SAME outer gate and add-on as the
  // finance-close tips tab (bar_accounting_workforce). Only the shell's
  // per-route enabledTabs list changed; no capability was widened here.
  assert.match(teamLine, /<LocalBarAddonGate addonKey="bar_accounting_workforce"><RestaurantWorkspace workspace="team" defaultTab="roster" enabledTabs=\{\['roster', 'performance', 'tips'\]\}/)
  assert.match(performanceLine, /<LocalBarAddonGate addonKey="bar_accounting_workforce"><RestaurantWorkspace workspace="team" defaultTab="performance" enabledTabs=\{\['roster', 'performance', 'tips'\]\}/)
  assert.match(financeLine, /<LocalBarAddonGate addonKey="bar_accounting_workforce"><RestaurantWorkspace workspace="finance" defaultTab="cashups" enabledTabs=\{\['cashups', 'sales', 'expenses', 'tips'\]\}/)
  // Same tab capability on both workspaces, derived in the shell from
  // staff.manage (the local capability the tips service enforces for
  // workforce.tip.* / staff.list; sales.list needs pos.reports and
  // payout cash-up needs pos.cashup — re-enforced in the component and
  // server-side, identical for team and finance mounts).
  assert.deepEqual(getTabCapabilities('team', { key: 'tips' }), ['staff.view'])
  assert.deepEqual(getTabCapabilities('finance', { key: 'tips' }), ['staff.view'])
  assert.match(shell, /capabilities\['staff\.view'\] = capabilityNames\.includes\('staff\.view'\)\s*\n\s*\|\| capabilityNames\.includes\('staff\.manage'\)/)
  const operational = resolveBarAddonState(resolverInput({ addonKey: ACCOUNTING, licenseState: 'active' }))
  assert.equal(operational.canOpen, true)
  const tipsTab = { key: 'tips', feature: 'staff' }
  for (const workspace of ['team', 'finance']) {
    const allowed = getTabDecision(workspace, tipsTab, {
      access: accessWith('staff.view'), features: allFalseFeatures, addonState: operational
    })
    assert.deepEqual(allowed, { allowed: true, reason: null }, `${workspace}:tips allowed under finance conditions`)
    const denied = getTabDecision(workspace, tipsTab, {
      access: accessWith('pos.view'), features: allFalseFeatures, addonState: operational
    })
    assert.deepEqual(denied, { allowed: false, reason: 'capability' }, `${workspace}:tips denied without staff.view`)
  }
  // Hosted mounts unchanged: enabledTabs defaults to null (all tabs) and
  // the tips wrapper keeps its hosted page when not on local authority.
  const workspace = read('src/renderer/src/components/restaurant/RestaurantWorkspace.jsx')
  assert.match(workspace, /enabledTabs = null, addonState = null/)
  assert.match(workspace, /if \(!localAuthority\) return <RestaurantGrowthControls tabKey="tips" \/>/)
  assert.match(workspace, /canManageStaff=\{canAccessCapability\(access, 'staff\.manage'\)\}/)
  assert.match(workspace, /canReadSales=\{canAccessCapability\(access, 'pos\.reports'\)\}/)
  assert.match(workspace, /canCashup=\{canAccessCapability\(access, 'pos\.cashup'\)\}/)
})

test('A2 contract: scoped pending-draft list exists alongside typed draft review', () => {
  const registry = read('packages/bar-contracts/src/registry.ts')
  assert.match(registry, /'accounting\.manual_journal':[\s\S]*?\['draft_id','operation_id'\]/)
  assert.match(registry, /'accounting\.manual_journal_drafts':/)
  const manualApi = read('src/renderer/src/components/restaurant-accounting/barLocalManualJournalApi.js')
  assert.match(manualApi, /reviewDraft\(id\)\{if\(!UUID\.test\(id\)\)throw Error\('Enter the journal draft UUID\.'\)/)
  const ledgerApi = read('src/renderer/src/components/restaurant-accounting/barLocalGeneralLedgerApi.js')
  assert.match(ledgerApi, /manual_journal_drafts/, 'GL adapter lists scoped pending drafts (0261+)')
  assert.match(ledgerApi, /bridge\.query\('accounting\.journal_entries'/)
  const generalLedger = read('src/renderer/src/components/restaurant-accounting/RestaurantGeneralLedger.jsx')
  assert.match(generalLedger, /placeholder="Manual journal draft UUID"/, 'typed-UUID review remains the fallback')
  assert.match(generalLedger, /Pending manual journals/)
})
