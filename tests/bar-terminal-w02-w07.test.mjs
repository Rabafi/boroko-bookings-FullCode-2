import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadBarListPage } from '../src/shared/barLocalPagination.js'
import { cashOptions } from '../src/renderer/src/components/hospitality-pos/bar-local/tenderMath.js'
import { createLocalHposTillApi } from '../src/renderer/src/components/hospitality-pos/bar-local/nativeTillApi.js'

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const terminal = fs.readFileSync(
  path.join(repoRoot, 'src/renderer/src/components/hospitality-pos/HposTerminal.jsx'),
  'utf8'
)

const BIZ = '11111111-1111-4111-8111-111111111111'
const OUTLET = '22222222-2222-4222-8222-222222222222'

// --- Pure logic: bounded page contract the adapter relies on (W07) ---

test('loadBarListPage publishes one validated page with honest continuation', async () => {
  const page = await loadBarListPage(async () => ({
    complete: true,
    data: [{ id: 'c1' }, { id: 'c2' }],
    scope: { business_id: BIZ, outlet_id: OUTLET },
    snapshot_watermark: 7,
    pagination: { has_more: true, next_cursor: 'cur-2' }
  }), 'customers.list', { limit: 25 })
  assert.deepEqual(page.rows.map((r) => r.id), ['c1', 'c2'])
  assert.equal(page.hasMore, true)
  assert.equal(page.nextCursor, 'cur-2')
  assert.equal(page.watermark, 7)
})

test('loadBarListPage refuses incomplete pages and dangling continuations', async () => {
  await assert.rejects(loadBarListPage(async () => ({
    complete: false, data: [], scope: { business_id: BIZ, outlet_id: OUTLET }, snapshot_watermark: 1
  }), 'customers.list', {}), /incomplete or cannot be verified/)
  await assert.rejects(loadBarListPage(async () => ({
    complete: true,
    data: [{ id: 'c1' }],
    scope: { business_id: BIZ, outlet_id: OUTLET },
    snapshot_watermark: 1,
    pagination: { has_more: true, next_cursor: null }
  }), 'customers.list', {}), /could not finish loading/)
})

// --- Pure logic: bounded searchCustomers adapter clamps (W07) ---

function syntheticBridge(captured) {
  return {
    command: async () => { throw new Error('no command expected in search test') },
    getOpenIntents: async () => [],
    retryOperation: async () => { throw new Error('no retry expected in search test') },
    query: async (name, filters) => {
      captured.push({ name, filters })
      return {
        complete: true,
        data: [{ id: 'c1', name: 'Synthetic Ada' }],
        scope: { business_id: BIZ, outlet_id: OUTLET, actor_staff_id: 'op-1', device_id: 'dev-1' },
        snapshot_watermark: 3,
        pagination: { has_more: false, next_cursor: null }
      }
    }
  }
}

test('searchCustomers defaults to limit 25 and trims the term', async () => {
  const captured = []
  const api = createLocalHposTillApi(syntheticBridge(captured), { id: 'op-1' })
  const page = await api.pos.searchCustomers({ search: '  ada  ' })
  assert.equal(captured[0].name, 'customers.list')
  assert.deepEqual(captured[0].filters, { search: 'ada', limit: 25 })
  assert.equal(page.rows[0].id, 'c1')
  assert.equal(page.hasMore, false)
})

test('searchCustomers clamps limit to 100 and passes the cursor through', async () => {
  const captured = []
  const api = createLocalHposTillApi(syntheticBridge(captured), { id: 'op-1' })
  await api.pos.searchCustomers({ search: '', limit: 500, cursor: 'cur-9' })
  assert.deepEqual(captured[0].filters, { limit: 100, cursor: 'cur-9' })
  await api.pos.searchCustomers({ limit: 'many' })
  assert.equal(captured[1].filters.limit, 25)
})

// --- Pure logic: quick-cash options unchanged (W02 done part) ---

test('cashOptions offers Exact plus larger presets only, change exact', () => {
  assert.deepEqual(cashOptions(7350, [2000, 5000, 10000, 20000]), [
    { exact: true, received: 7350, change: 0 },
    { exact: false, received: 10000, change: 2650 },
    { exact: false, received: 20000, change: 12650 }
  ])
  assert.deepEqual(cashOptions(26000, [2000, 5000, 10000, 20000]), [
    { exact: true, received: 26000, change: 0 }
  ])
  assert.deepEqual(cashOptions(0, [2000]), [])
})

// --- Source contract: terminal wires the bounded search (W07) ---

test('W07: Sell picker calls searchCustomers with bounded params, debounced', () => {
  assert.match(terminal, /posApi\?\.searchCustomers\?\.\(\{ search: term, limit: 25 \}\)/)
  assert.match(terminal, /posApi\?\.searchCustomers\?\.\(\{ search: customerSearch\.trim\(\), cursor, limit: 25 \}\)/)
  assert.match(terminal, /window\.setTimeout\([\s\S]{0,400}searchCustomers/)
  assert.match(terminal, /useBoundedCustomerSearch = localAuthority && typeof posApi\?\.searchCustomers === "function"/)
})

test('W07: complete-list read is off the local Sell critical path, hosted kept', () => {
  assert.match(terminal, /tillEntitlements\.canAccounts && !useBoundedCustomerSearch \? \(async \(\) => \{/)
  assert.match(terminal, /if \(!customersFailed && !useBoundedCustomerSearch\) setCustomers\(Array\.isArray\(customerRows\) \? customerRows : \[\]\);/)
  assert.match(terminal, /if \(customersFailing && !useBoundedCustomerSearch\) \{/)
  assert.match(terminal, /const rows = await posApi\?\.getCustomers\?\.\(\) \?\? \[\];/)
})

test('W07: late responses ignored by generation + outlet scope', () => {
  assert.match(terminal, /customerSearchSeqRef\.current !== seq/)
  assert.match(terminal, /const scopeAtStart = `\$\{lodgeId\}\|\$\{selectedOutletRef\.current\?\.\id \|\| ""\}`;/)
  assert.match(terminal, /selectedOutletRef\.current\?\.\id \|\| ""\}` !== scopeAtStart/)
  assert.match(terminal, /customerSearchSeqRef\.current \+= 1;/)
})

test('W07: failure keeps prior selection/draft and shows an error, never silent empty', () => {
  assert.equal(terminal.includes('setCustomers([])'), false)
  assert.match(terminal, /setCustomerSearchError\(error\?\.message \|\| "Customer search is unavailable\. Your current selection is kept — try again\."\)/)
  assert.match(terminal, /Customer search unavailable — \{customerSearchError\} Your current selection is kept\./)
  assert.match(terminal, /role="alert"/)
})

test('W07: selection is by immutable id apart from the search page', () => {
  assert.match(terminal, /selectedCustomerRecord && selectedCustomerRecord\.id === selectedCustomerId/)
  assert.match(terminal, /const handleSelectCustomer = \(customerId\) => \{/)
  assert.match(terminal, /the saved customer was kept by customer ID — confirm it in the customer search before charging an account/)
  assert.match(terminal, /!customers\.some\(\(customer\) => customer\.id === selectedCustomer\.id\)/)
})

// --- Source contract: verified totals only for local charging (W02) ---

test('W02: quick-cash IIFE no longer falls back to the estimated total', () => {
  assert.equal(terminal.includes('verifiedLocalSaleQuote?.data?.total_cents'), false)
  assert.match(terminal, /const dueCents = cashDueCents;/)
  assert.match(terminal, /cashOptions\(dueCents, QUICK_CASH_AMOUNTS\.map/)
  assert.match(terminal, /const localVerifiedTotalCents = Number\.isSafeInteger\(verifiedLocalSaleQuote\?\.totalCents\)/)
})

test('W02: local counter sale has no estimated fallback; hosted conversion kept', () => {
  assert.match(terminal, /const cashDueCents = !localAuthority\s*\n\s*\? moneyToCents\(String\(total\)\)/)
  assert.match(terminal, /localQuoteRequired\s*\n\s*\? null\s*\n\s*: moneyToCents\(String\(total\)\);/)
})

test('W02: payment blocked with verified-total-unavailable state, Pay disabled', () => {
  assert.match(terminal, /localVerifiedTotalUnavailable = Boolean\(localAuthority && localQuoteRequired && localVerifiedTotalCents === null\)/)
  assert.match(terminal, /\(localVerifiedTotalUnavailable && !recoveredAttempt\)/)
  assert.ok(terminal.split('Verified total unavailable — re-check before charging').length > 3)
  assert.match(terminal, /Verified total unavailable — re-check before charging\. The card was NOT charged\./)
  assert.match(terminal, /disabled=\{terminalSending \|\| \(\(localVerifiedTotalUnavailable \|\| localTabQuoteUnavailable\) && !paymentRecovering\)\}/)
})

// --- W02 residual: resumed-tab settlement-quote preview (batch 15 step 2) ---

const TAB_ID = '33333333-3333-4333-8333-333333333333'
const TAB_LINE_A = '22222222-2222-4222-8222-222222222222'
const TAB_HASH = 'a'.repeat(64)
const nativeTillApi = fs.readFileSync(
  path.join(repoRoot, 'src/renderer/src/components/hospitality-pos/bar-local/nativeTillApi.js'),
  'utf8'
)

function tabQuoteFixture(overrides = {}) {
  return {
    quote_hash: TAB_HASH,
    tax_mode: 'inclusive',
    tab_id: TAB_ID,
    tab_version: 3,
    subtotal_cents: 2500,
    gross_subtotal_cents: 2500,
    gross_discount_cents: 0,
    discount_cents: 0,
    tax_cents: 0,
    tip_cents: 0,
    total_cents: 2500,
    lines: [{
      tab_line_id: TAB_LINE_A, tax_included: true, gross_subtotal: '25.00',
      line_subtotal: '25.00', line_tax: '0.00'
    }],
    ...overrides
  }
}

function tabPreviewBridge(captured, { quote = tabQuoteFixture(), quoteScope = null, tabVersion = 3 } = {}) {
  const scope = { business_id: BIZ, outlet_id: OUTLET, actor_staff_id: 'op-1', device_id: 'dev-1', role: 'cashier' }
  const envelope = (data, scopeOverride = null) => ({
    complete: true, data, scope: scopeOverride || scope, snapshot_watermark: 5,
    pagination: { has_more: false, next_cursor: null }, unavailable: []
  })
  return {
    getCatalogueSnapshot: async () => ({ complete: true, scope }),
    getOpenIntents: async () => [],
    retryOperation: async () => { throw new Error('no retry expected in tab preview test') },
    command: async () => { captured.push({ name: 'command' }); throw new Error('tab preview must not issue a command') },
    query: async (name, filters) => {
      captured.push({ name, filters })
      if (name === 'tab.get') {
        return envelope({
          tab_id: TAB_ID, status: 'open', version: tabVersion,
          lines: [{ id: TAB_LINE_A, tab_line_id: TAB_LINE_A, status: 'open' }]
        })
      }
      if (name === 'tabs.settlement_quote') return envelope(quote, quoteScope)
      throw new Error(`unexpected query ${name}`)
    }
  }
}

test('W02 residual: quoteTabSettlement returns the verified preview total read-only', async () => {
  const captured = []
  const api = createLocalHposTillApi(tabPreviewBridge(captured), { id: 'op-1' })
  const result = await api.pos.quoteTabSettlement({ tabId: TAB_ID, expectedVersion: 3, tipAmount: '0.00' })
  assert.equal(result.data.totalCents, 2500)
  assert.equal(result.data.quoteHash, TAB_HASH)
  assert.deepEqual(captured.map((call) => call.name), ['tab.get', 'tabs.settlement_quote'])
  assert.deepEqual(captured[0].filters, { tab_id: TAB_ID })
  assert.deepEqual(captured[1].filters, { tab_id: TAB_ID, expected_version: 3, tip_amount: '0.00' })
  assert.deepEqual(cashOptions(result.data.totalCents, [2000, 5000]), [
    { exact: true, received: 2500, change: 0 },
    { exact: false, received: 5000, change: 2500 }
  ])
})

test('W02 residual: stale tab version refuses before the quote query', async () => {
  const captured = []
  const api = createLocalHposTillApi(tabPreviewBridge(captured), { id: 'op-1' })
  await assert.rejects(
    api.pos.quoteTabSettlement({ tabId: TAB_ID, expectedVersion: 2, tipAmount: '0' }),
    /changed on another till/
  )
  assert.deepEqual(captured.map((call) => call.name), ['tab.get'])
})

test('W02 residual: scope-mismatched or tip-mismatched quotes refuse, no command issued', async () => {
  const scope = { business_id: BIZ, outlet_id: '99999999-9999-4999-8999-999999999999', actor_staff_id: 'op-1', device_id: 'dev-1', role: 'cashier' }
  const capturedScope = []
  const apiScope = createLocalHposTillApi(tabPreviewBridge(capturedScope, { quoteScope: scope }), { id: 'op-1' })
  await assert.rejects(
    apiScope.pos.quoteTabSettlement({ tabId: TAB_ID, expectedVersion: 3, tipAmount: '0' }),
    /could not verify this tab settlement quote/
  )
  const capturedTip = []
  const apiTip = createLocalHposTillApi(tabPreviewBridge(capturedTip), { id: 'op-1' })
  await assert.rejects(
    apiTip.pos.quoteTabSettlement({ tabId: TAB_ID, expectedVersion: 3, tipAmount: '1.00' }),
    /could not verify this tab settlement quote/
  )
  assert.equal(capturedTip.find((call) => call.name === 'tabs.settlement_quote').filters.tip_amount, '1.00')
  assert.equal([...capturedScope, ...capturedTip].some((call) => call.name === 'command'), false)
})

test('W02 residual: missing tab identity/version refuses without any query', async () => {
  const captured = []
  const api = createLocalHposTillApi(tabPreviewBridge(captured), { id: 'op-1' })
  await assert.rejects(
    api.pos.quoteTabSettlement({ tabId: '', expectedVersion: 3, tipAmount: '0' }),
    /saved tab identity or version is unavailable/
  )
  await assert.rejects(
    api.pos.quoteTabSettlement({ tabId: TAB_ID, expectedVersion: 0, tipAmount: '0' }),
    /saved tab identity or version is unavailable/
  )
  assert.deepEqual(captured, [])
})

test('W02 residual source: terminal fetches the preview late-guarded and fingerprint-scoped', () => {
  assert.match(terminal, /posApi\.quoteTabSettlement\(\{\s*\n\s*tabId: resumedTabIdForQuote,\s*\n\s*expectedVersion: resumedTabVersionForQuote,\s*\n\s*tipAmount: String\(tipAmount \|\| "0"\),\s*\n\s*\}\)/)
  assert.match(terminal, /let active = true;[\s\S]{0,1600}quoteTabSettlement/)
  assert.match(terminal, /const verifiedLocalTabQuote = localAuthority[\s\S]*?localTabQuoteState\?\.\bfingerprint === localTabQuoteFingerprint/)
  assert.match(terminal, /tabId: resumedTabIdForQuote,\s*\n\s*expectedVersion: resumedTabVersionForQuote,\s*\n\s*tipAmount: String\(tipAmount \|\| "0"\),/)
  assert.match(nativeTillApi, /const quoteTabSettlement = async/)
  assert.match(nativeTillApi, /bridge\.query\('tabs\.settlement_quote', \{/)
  assert.match(nativeTillApi, /quoteTabSettlement,/)
  const quoteFn = nativeTillApi.slice(
    nativeTillApi.indexOf('const quoteTabSettlement'),
    nativeTillApi.indexOf('const compWorkflowKey')
  )
  assert.doesNotMatch(quoteFn, /bridge\.command\('tab\.settle'|command: 'tab\.settle'/)
  assert.doesNotMatch(quoteFn, /\.command\(/)
})

test('W02 residual source: shortcuts/change/totals use the verified tab quote only, blocked when unavailable', () => {
  assert.match(terminal, /const resumedTabQuoteRequired = localAuthority && cart\.length > 0\s*\n\s*&& Boolean\(resumedTabIdForQuote\)\s*\n\s*&& \(serviceMode === "tab" \|\| serviceMode === "table"\);/)
  assert.match(terminal, /const localTabQuoteUnavailable = Boolean\(resumedTabQuoteRequired && localTabQuoteVerifiedTotalCents === null\);/)
  assert.match(terminal, /resumedTabQuoteRequired\s*\n\s*\? localTabQuoteVerifiedTotalCents/)
  assert.match(terminal, /verifiedLocalTabQuote\s*\n\s*\? verifiedLocalTabQuote\.totalCents \/ 100/)
  assert.match(terminal, /verifiedLocalTabQuote\s*\n\s*\? verifiedLocalTabQuote\.taxCents \/ 100/)
  assert.match(terminal, /\(localTabQuoteUnavailable && !recoveredAttempt\)/)
  assert.match(terminal, /if \(resumedTabQuoteRequired && !verifiedLocalTabQuote\) \{\s*\n\s*setSubmitError\(`Verified total unavailable — re-check before charging\./)
  assert.match(terminal, /!localVerifiedTotalUnavailable && !localTabQuoteUnavailable && String\(cashReceived\)/)
  assert.match(terminal, /localAuthority && \(localVerifiedTotalUnavailable \|\| localTabQuoteUnavailable\) && !terminalUnresolved/)
  assert.equal(terminal.includes('its existing total conversion is kept'), false)
})
