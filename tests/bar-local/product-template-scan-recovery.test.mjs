// W09 dedicated coverage (independent audit 2026-12-14: the tracker cited
// repeat-round.test.mjs — W10's test — for this item). Exercises the pure
// barcode index the Till scan path actually uses, plus tight source
// contracts for the inline template-mode seeding (HposProductWizard /
// HposMenu) and scan-recovery classification/panel (HposTerminal). The
// wizard/menu/terminal logic is component-local React state, not exported
// pure helpers, so this file pins the exact branch order, allowlist and
// capability gates rather than re-deriving copies of them.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildProductSearchIndex, lookupBarcode } from '../../src/renderer/src/components/hospitality-pos/bar-local/productSearchIndex.js'

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8')

function sliceBetween(source, startMarker, endMarker, label) {
  const start = source.indexOf(startMarker)
  assert.ok(start > -1, `${label}: start marker missing: ${startMarker}`)
  const end = source.indexOf(endMarker, start + startMarker.length)
  assert.ok(end > start, `${label}: end marker missing: ${endMarker}`)
  return source.slice(start, end)
}

function assertOrder(source, markers, label) {
  let previous = -1
  for (const marker of markers) {
    const at = source.indexOf(marker)
    assert.ok(at > previous, `${label}: marker missing or out of order: ${marker}`)
    previous = at
  }
}

test('W09 scan input: barcode index preserves collisions and exact leading-zero codes', () => {
  const items = [
    { id: 'a', name: 'Castle Lager 330ml', barcode: '00123', outlet_id: 'outlet-a' },
    { id: 'b', name: 'Castle Lager 440ml', barcode: '00123', outlet_id: 'outlet-a' },
    { id: 'c', name: 'Castle Lager (other bar)', barcode: '00123', outlet_id: 'outlet-b' },
    { id: 'd', name: 'Tonic', barcode: '777', outlet_id: 'outlet-a' }
  ]
  const index = buildProductSearchIndex(items)
  // Duplicate-barcode recovery starts from every exact match, in order.
  assert.deepEqual(lookupBarcode(index, '00123').map((item) => item.id), ['a', 'b', 'c'])
  // Unknown-barcode (prefilled-create) and empty inputs resolve to no match.
  assert.deepEqual(lookupBarcode(index, '99999'), [])
  assert.deepEqual(lookupBarcode(index, ''), [])
  // Lookup is exact: substrings and zero-stripped spellings never match.
  assert.deepEqual(lookupBarcode(index, '0012'), [])
  assert.deepEqual(lookupBarcode(index, '123'), [])
})

test('W09 wizard template mode seeds an allowlist only — no identity, stock, cost or opening state carries over', () => {
  const wizard = read('src/renderer/src/components/hospitality-pos/HposProductWizard.jsx')
  const seed = sliceBetween(
    wizard,
    'if (templateProduct && !initialProduct) {',
    'if (!initialProduct) return { ...base, operationKey: newOperationKey() };',
    'wizard template seed'
  )
  // Built from the empty form with a fresh operation key, never by spreading
  // the source product.
  assert.match(seed, /\.\.\.base,/)
  assert.match(seed, /operationKey: newOperationKey\(\)/)
  assert.doesNotMatch(seed, /\.\.\.templateProduct/)
  // Allowlisted, reviewed defaults carry over.
  assert.match(seed, /category: templateProduct\.category \|\| "Beer"/)
  assert.match(seed, /price: templateProduct\.price != null \? String\(templateProduct\.price\) : ""/)
  assert.match(seed, /unit: templateUnit \|\| "bottle"/)
  assert.match(seed, /depletionQty: "1"/)
  assert.doesNotMatch(seed, /templateProduct\.depletion_qty/)
  assert.match(seed, /pack6: templatePacks\?\.pack6 === true/)
  assert.match(seed, /pack12: templatePacks\?\.pack12 === true/)
  assert.match(seed, /pack24: templatePacks\?\.pack24 === true/)
  // Identity and stock state start deliberately empty.
  for (const empty of [
    'name: ""', 'stockChoice: ""', 'linkStockId: ""', 'stockName: ""', 'outletId: ""',
    'openingStock: ""', 'reorderLevel: ""', 'unitCost: ""', 'sellingPrice: ""',
    'pack6Barcode: ""', 'pack12Barcode: ""', 'pack24Barcode: ""'
  ]) {
    assert.ok(seed.includes(empty), `template seed must reset: ${empty}`)
  }
  assert.match(seed, /barcode: initialBarcode \|\| ""/)
  assert.doesNotMatch(seed, /stockChoice: "create"/)
  // Nothing else is read from the template product inside the seed block.
  for (const forbidden of [
    'templateProduct.id', 'templateProduct.name', 'templateProduct.barcode',
    'templateProduct.inventory_item_id', 'templateProduct.cost', 'templateProduct.sku'
  ]) {
    assert.ok(!seed.includes(forbidden), `template seed must not read: ${forbidden}`)
  }
  // Validation forces a deliberate stock decision in template mode.
  const validate = sliceBetween(wizard, 'const validate = () => {', 'const buildPayload = () => ({', 'wizard validate')
  assert.match(validate, /templateProduct && !editing && !\["create", "link", "none"\]\.includes\(form\.stockChoice\)/)
  assert.match(validate, /Nothing from the template product's stock is copied\./)
  // The banner declares exactly what was (and was not) carried over.
  const banner = sliceBetween(wizard, '{templateProduct && !editing && (', '{hasRecipe && (', 'wizard template banner')
  assert.match(banner, /Suggested category/)
  assert.match(banner, /unit \{templateUnit/)
  assert.match(banner, /stock method \{templateProduct\.stock_method/)
  assert.match(banner, /pack layout and price/)
  assert.match(banner, /The name, barcodes, stock links, costs and opening counts start empty/)
})

test('W09 menu template entry opens a create-only wizard and is manager-gated', () => {
  const menu = read('src/renderer/src/components/hospitality-pos/HposMenu.jsx')
  const openTemplate = sliceBetween(
    menu,
    'const openTemplateFor = (product) => {',
    '// Till scan recovery deep links',
    'openTemplateFor'
  )
  assert.match(openTemplate, /templateProduct: source/)
  assert.match(openTemplate, /product\.archived_at \|\| !canManageMenu/)
  assert.match(openTemplate, /templateUnit: stock\?\.unit \|\| ""/)
  assert.match(openTemplate, /templatePacks,/)
  // Create-only: the edit hydration (initialProduct) is never set here.
  assert.doesNotMatch(openTemplate, /initialProduct:/)
  // Pack layout is derived from the source product's bar_pack rows only.
  assert.match(openTemplate, /row\.template_parent_product_id === source\.id && row\.template_kind === "bar_pack"/)
  assert.match(openTemplate, /templatePacks\.pack6 = true/)
  // A bar_pack card templates from its parent single, like edit does.
  assert.match(openTemplate, /product\?\.template_kind === 'bar_pack' && product\.template_parent_product_id/)
  // The Template button delegates to openTemplateFor and is disabled without
  // edit capability (canEdit itself derives from canManageMenu at the call site).
  const button = sliceBetween(menu, '{onUseTemplate && !isArchived && (', '{barOnly && stockMethod === "direct"', 'template button')
  assert.match(button, /onClick=\{\(\) => onUseTemplate\(item\)\}/)
  assert.match(button, /disabled=\{!canEdit\}/)
  assert.match(menu, /onUseTemplate=\{openTemplateFor\}/)
  assert.match(menu, /canEdit=\{canManageMenu &&/)
  // Scan-recovery deep links land here: barcode review filters the list and
  // a stock-setup need opens that product's wizard.
  const deepLinks = sliceBetween(menu, '// Till scan recovery deep links', '// Interrupted product saves', 'menu deep links')
  assert.match(deepLinks, /setSearch\(String\(location\.state\.reviewBarcode\)\)/)
  assert.match(deepLinks, /openWizardFor\(found\)/)
})

test('W09 terminal scan classification branches in order and never adds on failure', () => {
  const terminal = read('src/renderer/src/components/hospitality-pos/HposTerminal.jsx')
  const resolve = sliceBetween(
    terminal,
    'const resolveBarcodeScan = useCallback(',
    'const handleCompletedScan = useCallback(',
    'resolveBarcodeScan'
  )
  // Outlet eligibility is filtered before the wrong-outlet branch is taken.
  assert.ok(
    resolve.indexOf('item.outlet_id === selectedOutlet.id') < resolve.indexOf('code: "wrong_outlet"'),
    'wrong_outlet must be classified after outlet eligibility filtering'
  )
  assertOrder(resolve, [
    'code: "empty_scan"',
    'code: "select_outlet_first"',
    'code: "barcode_not_found"',
    'code: "wrong_outlet"',
    'code: "duplicate_barcode"',
    'code: "product_unavailable"',
    'code: "stock_status_unavailable"',
    'code: "stock_setup_required"',
    'code: "product_finished"',
    'code: "product_syncing"',
    'success: true'
  ], 'scan classification')
  assert.match(resolve, /availableEligible\.length > 1/)
  // Every failure branch returns success:false; only the final return carries
  // the item, and nothing in the resolver touches the basket.
  assert.ok((resolve.match(/success: false/g) || []).length >= 10)
  assert.doesNotMatch(resolve, /addToCart/)
  // Unknown barcodes route to the prefilled-create panel state, other
  // failures to scanRecovery, and only a resolved scan reaches the basket.
  const handled = sliceBetween(
    terminal,
    'const handleCompletedScan = useCallback(',
    '// A wedge scanner is a keyboard',
    'handleCompletedScan'
  )
  const notFoundBranch = sliceBetween(
    handled,
    'if (resolved.code === "barcode_not_found") {',
    '} else {',
    'barcode_not_found branch'
  )
  assert.match(notFoundBranch, /setLastNotFoundBarcode\(/)
  assert.doesNotMatch(notFoundBranch, /setScanRecovery/)
  assertOrder(handled, [
    'setScanRecovery({',
    'setScanRecovery(null)',
    'addToCart(resolved.item, quantity)'
  ], 'scan handling')
})

test('W09 terminal recovery panel maps each code to its gated action and preserves the draft', () => {
  const terminal = read('src/renderer/src/components/hospitality-pos/HposTerminal.jsx')
  // Product creation from the Till needs both catalog capabilities.
  const gate = sliceBetween(terminal, 'const canCreateProduct =', 'const [completedReceipt', 'canCreateProduct')
  assert.match(gate, /canAccessCapability\(access, "pos\.menu_manage"\)/)
  assert.match(gate, /canAccessCapability\(access, "inventory\.manage"\)/)
  // Unknown barcode: capability-gated, prefilled create in Menu.
  const unknownPanel = sliceBetween(terminal, '{lastNotFoundBarcode && (', '{scanRecovery && (', 'unknown barcode panel')
  assert.ok(unknownPanel.indexOf('canCreateProduct &&') < unknownPanel.indexOf('state: { createBarcode: code }'))
  assert.match(unknownPanel, /navigate\("\/hpos\/menu"/)
  // Code-specific recovery panel.
  const panel = sliceBetween(terminal, '{scanRecovery && (', '<select', 'scan recovery panel')
  assertOrder(panel, [
    'chooseTerminalOutlet(target.id)',
    'reviewBarcode: scanRecovery.barcode',
    'editProductId: scanRecovery.itemId',
    'receiveStockId: scanRecovery.inventoryItemId',
    'retryCoreLoad()'
  ], 'scan recovery actions')
  // Setup/receive/review actions are capability-gated in the panel itself.
  assert.ok(panel.indexOf('canCreateProduct && scanRecovery.code === "duplicate_barcode"') < panel.indexOf('reviewBarcode: scanRecovery.barcode'))
  assert.ok(panel.indexOf('canCreateProduct && scanRecovery.code === "stock_setup_required" && scanRecovery.itemId') < panel.indexOf('editProductId: scanRecovery.itemId'))
  assert.ok(panel.indexOf('canCreateProduct && scanRecovery.code === "product_finished"') < panel.indexOf('receiveStockId: scanRecovery.inventoryItemId'))
  // Wrong-outlet switching is the one ungated action (sells the same draft
  // at the right outlet; it neither creates nor receives stock).
  const wrongOutletButton = sliceBetween(panel, '{scanRecovery.code === "wrong_outlet" && (() => {', 'chooseTerminalOutlet(target.id)', 'wrong outlet action')
  assert.doesNotMatch(wrongOutletButton, /canCreateProduct/)
  // Draft-preserving guidance is shown, and the panel only navigates/retries:
  // it performs no stock mutation itself.
  assert.match(panel, /Your current sale stays saved while you do this\./)
  assert.match(panel, /Your current sale stays on this till/)
  assert.doesNotMatch(panel, /barLocal\.command|stock\.receive|catalogue\./)
})
