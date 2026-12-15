import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  METRIC_DICTIONARY,
  buildScopedComparison,
  computeRecurringLines,
  currencyMinorScale,
  groupAmountsByCurrency,
  parseMoneyAmount,
  presentMoneyAmount,
  summarizeLicenseRecurring,
  validateMetricPresentation
} from '../src/renderer/src/utils/adminMetrics.js'
import {
  clearCommercialIntent,
  createSubmitGuard,
  getOrCreateCommercialIntent
} from '../src/renderer/src/utils/commercialBillingIntent.js'
import {
  buildCanonicalActivityFilters,
  decodeBulkOutcome,
  escapeSpreadsheetCell,
  filterAndPageActivityLogs,
  prepareExportRows,
  previewActivityExport
} from '../src/renderer/src/utils/adminAuditScope.js'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

// ── CC14-A: recurring run-rate, separate currencies, no paid-invoice leakage ──

test('CC14-A annual 1200 + monthly 50 BWP gives MRR 150 / ARR 1800 on separate lines', () => {
  const recurring = computeRecurringLines([
    { amount: '1200.00', currency: 'BWP', basis: 'annual' },
    { amount: '50.00', currency: 'BWP', basis: 'monthly' },
    { amount: '25.00', currency: 'USD', basis: 'monthly' }
  ])
  assert.equal(recurring.mixed, true)
  assert.equal(recurring.lines.length, 2)
  const bwp = recurring.lines.find((line) => line.currency === 'BWP')
  assert.equal(bwp.mrrText, 'BWP 150.00')
  assert.equal(bwp.arrText, 'BWP 1,800.00')
  assert.equal(bwp.mrrRemainderDisclosed, false)
  const usd = recurring.lines.find((line) => line.currency === 'USD')
  assert.equal(usd.mrrText, 'USD 25.00')
  assert.equal(usd.arrText, 'USD 300.00')
  // No combined cross-currency total exists on the result.
  assert.equal('total' in recurring, false)
})

test('CC14 paid receipts/booking rows cannot enter MRR (subscriptions only)', () => {
  // computeRecurringLines consumes subscription records only; a paid booking
  // shaped row without a declared currency/basis is excluded, never summed.
  const recurring = computeRecurringLines([
    { amount: '50.00', currency: 'BWP', basis: 'monthly' },
    { amount: '999.00', currency: '', basis: 'paid' },
    { amount: 'not-money', currency: 'BWP' }
  ])
  assert.equal(recurring.excludedCount, 2)
  assert.equal(recurring.lines[0].mrrText, 'BWP 50.00')
})

test('CC14 dictionary declares source/population/currency/zone/cutoff for every measure', () => {
  for (const [id, metric] of Object.entries(METRIC_DICTIONARY)) {
    for (const field of ['source', 'population', 'currency', 'businessZone', 'cutoff', 'basis', 'exclusions']) {
      assert.ok(String(metric[field] || '').trim(), `${id} missing ${field}`)
    }
  }
  // Missing metadata -> unavailable, never fabricated.
  assert.equal(validateMetricPresentation('commercial_mrr', {}).available, false)
  assert.equal(validateMetricPresentation('commercial_mrr', { cutoff: '2026-12-14' }).available, false)
  assert.equal(validateMetricPresentation('nope', { cutoff: 'x', completeness: 'complete' }).available, false)
  const ok = validateMetricPresentation('commercial_mrr', { cutoff: 'as of read 2026-12-14', completeness: 'complete' })
  assert.equal(ok.available, true)
})

test('CC14 currency scales and exact parsing: 0/2/3 decimals, excess precision rejected', () => {
  assert.equal(currencyMinorScale('JPY'), 0)
  assert.equal(currencyMinorScale('BWP'), 2)
  assert.equal(currencyMinorScale('KWD'), 3)
  assert.equal(currencyMinorScale(''), null)
  assert.equal(currencyMinorScale('BW'), null)
  assert.equal(currencyMinorScale(null), null)

  assert.equal(parseMoneyAmount('1000', 'JPY').minor, 1000n)
  assert.equal(parseMoneyAmount('1000.5', 'JPY').ok, false)
  assert.equal(parseMoneyAmount('1.234', 'KWD').minor, 1234n)
  assert.equal(parseMoneyAmount('1.2345', 'KWD').ok, false)
  assert.equal(parseMoneyAmount('12.30', 'BWP').minor, 1230n)
  assert.equal(parseMoneyAmount('12.345', 'BWP').ok, false) // excess precision, never rounded
  assert.equal(parseMoneyAmount('1,200.00', 'BWP').ok, false)
  assert.equal(parseMoneyAmount('-5', 'BWP').ok, false)
  assert.equal(parseMoneyAmount('0', 'BWP').ok, false)
  assert.equal(parseMoneyAmount('1e3', 'BWP').ok, false)
  assert.equal(parseMoneyAmount('80.00', 'ZZ').ok, false)
})

test('CC14 no BWP/$ default for unknown money; mixed sums suppress the aggregate', () => {
  assert.equal(presentMoneyAmount({ amount: 1200, currency: '' }), null)
  assert.equal(presentMoneyAmount({ amount: 1200, currency: null }), null)
  assert.equal(presentMoneyAmount({ amount: 1200, currency: 'BWP' }), 'BWP 1,200.00')

  const grouped = groupAmountsByCurrency(
    [
      { amount: '100.00', currency: 'BWP' },
      { amount: '10.00', currency: 'USD' },
      { amount: '5.00', currency: '' }
    ],
    { amountOf: (r) => r.amount, currencyOf: (r) => r.currency }
  )
  assert.equal(grouped.mixed, true)
  assert.equal(grouped.excludedCount, 1)
  assert.deepEqual(grouped.lines.map((l) => [l.currency, l.text]), [['BWP', 'BWP 100.00'], ['USD', 'USD 10.00']])
})

test('CC14 license population excludes free/inactive/expired; unknown currency excluded not defaulted', () => {
  const recurring = summarizeLicenseRecurring([
    { monthly_fee: '50.00', currency: 'BWP', is_active: true, payment_status: 'active' },
    { monthly_fee: '999.00', currency: 'BWP', is_active: true, payment_status: 'free' },
    { monthly_fee: '999.00', currency: 'BWP', is_active: false, payment_status: 'active' },
    { monthly_fee: '999.00', currency: 'BWP', is_active: true, payment_status: 'active', expires_at: '2000-01-01T00:00:00Z' },
    { monthly_fee: '77.00', currency: '', is_active: true, payment_status: 'active' }
  ])
  assert.equal(recurring.lines.length, 1)
  assert.equal(recurring.lines[0].mrrText, 'BWP 50.00')
  assert.equal(recurring.excludedCount, 1)
})

// ── CC15: durable billing intent ─────────────────────────────────────────────

function memoryStorage() {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: (k) => { map.delete(k) }
  }
}
let seq = 0
const factory = () => `op-${++seq}`

test('CC15 same intent reuses the operation ID; changed payload conflicts; clear rotates', () => {
  const storage = memoryStorage()
  const payload = { invoice_id: 'inv-1', amount: '80.00', currency: 'BWP', method: 'card', reason: 'Payment received test' }
  const first = getOrCreateCommercialIntent({ kind: 'commercial_payment', targetKey: 'inv-1', payload, storage, operationIdFactory: factory })
  assert.equal(first.ok, true)
  const retry = getOrCreateCommercialIntent({ kind: 'commercial_payment', targetKey: 'inv-1', payload, storage, operationIdFactory: factory })
  assert.equal(retry.ok, true)
  assert.equal(retry.operationId, first.operationId)
  assert.equal(retry.reused, true)

  const changed = getOrCreateCommercialIntent({
    kind: 'commercial_payment', targetKey: 'inv-1', storage, operationIdFactory: factory,
    payload: { ...payload, amount: '81.00' }
  })
  assert.equal(changed.ok, false)
  assert.equal(changed.conflict, true)

  assert.equal(clearCommercialIntent({ kind: 'commercial_payment', targetKey: 'inv-1', storage }), true)
  const fresh = getOrCreateCommercialIntent({ kind: 'commercial_payment', targetKey: 'inv-1', payload, storage, operationIdFactory: factory })
  assert.equal(fresh.ok, true)
  assert.notEqual(fresh.operationId, first.operationId)
})

test('CC15 durable-write failure blocks sending; submit guard is synchronous', () => {
  const broken = {
    getItem: () => null,
    setItem: () => { throw new Error('quota') },
    removeItem: () => {}
  }
  const result = getOrCreateCommercialIntent({
    kind: 'commercial_invoice', targetKey: 'lodge-1', storage: broken, operationIdFactory: factory,
    payload: { lodge_id: 'lodge-1', reason: 'July billing run' }
  })
  assert.equal(result.ok, false)

  const guard = createSubmitGuard()
  assert.equal(guard.tryStart(), true)
  assert.equal(guard.tryStart(), false) // double-click in same tick refused
  guard.finish()
  assert.equal(guard.tryStart(), true)
})

// ── CC23: search before paging, export scope, formula escaping, bulk decode ──

test('CC23 search runs before paging (match at row 100 lands on page 1)', () => {
  const logs = Array.from({ length: 100 }, (_, i) => ({
    id: `log-${String(i).padStart(3, '0')}`,
    created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, 0) + i * 1000).toISOString(),
    action: i === 99 ? 'company_archived' : 'booking_created',
    actor_email: 'a@example.test'
  }))
  const found = filterAndPageActivityLogs(logs, { search: 'archived', page: 1, pageSize: 25 })
  assert.equal(found.total, 1)
  assert.equal(found.rows[0].id, 'log-099')
  // Stable order: newest first, id tie-break.
  const firstPage = filterAndPageActivityLogs(logs, { page: 1, pageSize: 3 })
  assert.deepEqual(firstPage.rows.map((r) => r.id), ['log-099', 'log-098', 'log-097'])
})

test('CC23 canonical filters: summary unsupported for lodge/search/product-filtered views', () => {
  const all = buildCanonicalActivityFilters({})
  assert.equal(all.summarySupported, true)
  assert.equal(buildCanonicalActivityFilters({ lodgeId: 'lodge-1' }).summarySupported, false)
  assert.equal(buildCanonicalActivityFilters({ search: ' booking ' }).summarySupported, false)
  assert.equal(buildCanonicalActivityFilters({ start: '2026-12-01' }).summarySupported, true)
  assert.equal(buildCanonicalActivityFilters({ search: 'x' }).search, 'x')
})

test('CC23 formula-leading cells escaped as text; numbers untouched', () => {
  assert.equal(escapeSpreadsheetCell('=2+2'), "'=2+2")
  assert.equal(escapeSpreadsheetCell('+cmd'), "'+cmd")
  assert.equal(escapeSpreadsheetCell('@SUM(A1)'), "'@SUM(A1)")
  assert.equal(escapeSpreadsheetCell('  =HYPERLINK("x")'), "'  =HYPERLINK(\"x\")")
  assert.equal(escapeSpreadsheetCell('-5'), "'-5")
  assert.equal(escapeSpreadsheetCell('normal text'), 'normal text')
  assert.equal(escapeSpreadsheetCell(42), 42)
  assert.equal(escapeSpreadsheetCell(null), null)
  const rows = prepareExportRows([{ action: '=evil', actor_email: 'a@b.test' }], ['action', 'actor_email'])
  assert.equal(rows[0].action, "'=evil")
  assert.equal(rows[0].actor_email, 'a@b.test')
})

test('CC23 export preview distinguishes Current selection vs All matching with counts', () => {
  const filters = buildCanonicalActivityFilters({ lodgeId: 'lodge-1', search: 'archived' })
  const current = previewActivityExport({ mode: 'current', currentCount: 120, matchingCount: 340, filters })
  assert.equal(current.count, 120)
  assert.match(current.description, /selected company only/)
  const all = previewActivityExport({ mode: 'all', currentCount: 120, matchingCount: 340, filters })
  assert.equal(all.count, 340)
  assert.match(all.label, /All matching/)
})

test('CC23 bulk envelopes decoded before reload: refusals stay failures', () => {
  assert.deepEqual(decodeBulkOutcome({ ok: false, error: 'nope' }).ok, false)
  assert.equal(decodeBulkOutcome({ success: false }).ok, false)
  assert.equal(decodeBulkOutcome({ error: 'boom' }).ok, false)
  assert.equal(decodeBulkOutcome(null).message.includes('no usable receipt'), true)
  const done = decodeBulkOutcome({ ok: true, updated: 3 })
  assert.equal(done.ok, true)
  assert.equal(done.affected, 3)
  assert.equal(decodeBulkOutcome({ ok: true }).affected, null)
})

// ── Source guards: the confined defects stay fixed ───────────────────────────

test('CC14/CC15/CC23 source guards: no fake MRR, no $-prefix money, no per-submit UUIDs', () => {
  const cockpit = read('src/renderer/src/components/ExecutiveCockpit.jsx')
  assert.equal(cockpit.includes('const arr = mrr * 12'), false, 'invoice-derived ARR annualisation must stay removed')
  assert.equal(cockpit.includes('`$${fmtMoney(mrr)}`'), false, 'dollar-prefix MRR must stay removed')

  const accounting = read('src/renderer/src/components/AccountingDashboard.jsx')
  assert.equal(accounting.includes("currency = 'BWP'"), false, 'AccountingDashboard must not default money to BWP')

  const today = read('src/renderer/src/components/AdminToday.jsx')
  assert.equal(today.includes('`$${Number'), false, 'AdminToday must not render $ money')

  const client360 = read('src/renderer/src/components/Client360.jsx')
  assert.equal(client360.includes("|| 'BWP'"), false, 'Client360 must not default currency to BWP')

  const adminCentral = read('src/renderer/src/components/AdminCentral.jsx')
  assert.equal(adminCentral.includes('operation_id: crypto.randomUUID()'), false, 'billing handlers must reuse durable intent IDs')
  assert.equal(adminCentral.includes('getOrCreateCommercialIntent'), true)
  assert.equal(adminCentral.includes('parseMoneyAmount'), true)
  assert.equal(adminCentral.includes('summarizeLicenseRecurring'), true)
})

test('CC14 grouped aggregates RPC groups by currency+product in exact minor units, sections separate (source only)', () => {
  const sql = read('supabase/migrations/20261215124000_command_central_grouped_financial_aggregates.sql')
  assert.match(sql, /create or replace function public\.cc_get_grouped_financial_aggregates\(/)
  assert.match(sql, /group by currency, product_id, bucket/)
  assert.match(sql, /'recurring', coalesce\(v_recurring/)
  assert.match(sql, /'billed', coalesce\(v_billed/)
  assert.match(sql, /'received', coalesce\(v_received/)
  assert.match(sql, /'outstanding', coalesce\(v_outstanding/)
  assert.match(sql, /excluded_counts/)
  assert.match(sql, /licenses_excess_precision/)
  assert.match(sql, /billed_excess_precision/)
  // No implicit exchange rate / cross-currency total is ever produced.
  assert.doesNotMatch(sql, /total_minor|combined|converted/)
  assert.match(sql, /grant execute on function public\.cc_get_grouped_financial_aggregates\(integer, timestamptz\) to authenticated, service_role/)
  assert.match(sql, /not deployed/i)
  const domain = read('src/main/domains/accounting.js')
  assert.match(domain, /rpc\('cc_get_grouped_financial_aggregates'|adminRpc\('cc_get_grouped_financial_aggregates'/)
  assert.match(domain, /ok: false, error: err\.message, recurring: \[\]/, 'undeployed RPC fails closed, never fabricated zeros as complete')
  const ipc = read('src/main/index.js')
  const start = ipc.indexOf("ipcMain.handle('admin:getGroupedFinancialAggregates'")
  assert.notEqual(start, -1)
  assert.match(ipc.slice(start, start + 400), /requireCapability\('command_central\.billing\.manage'\)/)
})

test('W14c scoped comparison explains P400 median vs P280 actual and suppresses invalid comparisons', () => {
  const compared = buildScopedComparison({
    current: '280.00', currency: 'BWP',
    baselineValues: ['380.00', '400.00', '420.00', '400.00']
  })
  assert.equal(compared.status, 'compared')
  assert.equal(compared.median, 'BWP 400.00')
  assert.equal(compared.delta, 'BWP -120.00')
  assert.equal(compared.deltaPct, -30)
  assert.equal(compared.direction, 'decrease')
  assert.equal(compared.significant, true)

  const small = buildScopedComparison({ current: '390.00', currency: 'BWP', baselineValues: ['380.00', '400.00', '420.00', '400.00'] })
  assert.equal(small.significant, false, 'below the default 15% threshold stays insignificant')

  assert.equal(buildScopedComparison({ current: '280', currency: 'BWP', baselineValues: ['400', '400', '400'] }).status, 'insufficient')
  assert.equal(buildScopedComparison({ current: '280', currency: 'BWP', baselineValues: ['0', '0', '0', '0'] }).status, 'nonpositive_baseline')
  assert.equal(buildScopedComparison({ current: '280', currency: '', baselineValues: ['400', '400', '400', '400'] }).status, 'incompatible_currency')
  assert.equal(buildScopedComparison({ current: '280', currency: 'BWP', baselineCurrencies: ['BWP', 'USD'], baselineValues: ['400', '400', '400', '400'] }).status, 'incompatible_currency')
  assert.equal(buildScopedComparison({ current: 'not-money', currency: 'BWP', baselineValues: ['400', '400', '400', '400'] }).status, 'insufficient')
})

test('CC14 AccountingDashboard renders grouped per-currency lines and explicit unavailable state', () => {
  const dashboard = read('src/renderer/src/components/AccountingDashboard.jsx')
  assert.match(dashboard, /callAdminApi\('getGroupedFinancialAggregates', \[revenueDays\]/)
  assert.match(dashboard, /Grouped finance by currency &amp; product/)
  assert.match(dashboard, /no combined cross-currency total/)
  assert.match(dashboard, /Grouped finance is unavailable/)
  assert.match(dashboard, /fmtMinor\(row\.mrr_minor, row\.currency\)/)
  assert.match(dashboard, /Excluded rows \(missing currency \/ excess precision/)
  assert.doesNotMatch(dashboard, /groupedFinance\.(recurring|billed).*reduce|reduce\(.*mrr_minor/, 'grouped lines are never summed in the renderer')
})
