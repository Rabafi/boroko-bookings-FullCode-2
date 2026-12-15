import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8')

test('Bar POS summary surfaces are fail-closed when the server source is incomplete', async () => {
  const posSales = await read('manager-pwa/src/pages/PosSales.jsx')
  const barReports = await read('manager-pwa/src/pages/Reports.jsx')
  const barMoney = await read('manager-pwa/src/pages/Money.jsx')

  assert.match(posSales, /const snapshotReady = snapshot\?\.complete === true/)
  assert.match(posSales, /value=\{snapshotReady \? money\(snapshot\.net_sales\) : 'Unavailable'\}/)
  assert.match(posSales, /snapshotReady && \(snapshot\?\.by_payment \|\| \[\]\)\.map/)
  assert.match(barReports, /const complete = snapshot\?\.complete === true/)
  assert.match(barMoney, /const confirmed = snapshot\?\.complete === true/)
})

test('Bar route and IPC authorization agree on reports, devices, settings, and product scope', async () => {
  const app = await read('src/renderer/src/App.jsx')
  const main = await read('src/main/index.js')
  const profile = await read('src/shared/barModeProfile.js')
  const product = await read('src/shared/productIdentity.js')

  assert.match(app, /path="hpos\/reports" element=\{<RestaurantOnlyRoute><CapabilityRoute capability="pos\.reports">/)
  assert.match(app, /path="hpos\/team" element=\{<RestaurantOnlyRoute><CapabilityRoute capability="staff\.view">/)
  assert.match(app, /path="hpos\/system-health" element=\{<RestaurantOnlyRoute><CapabilityRoute capability="system\.health">/)
  assert.match(app, /path="hpos\/business-control" element=\{<RestaurantOnlyRoute><CapabilityRoute capability="advanced_reports\.view">/)
  assert.match(app, /path="settings"\s+element=\{<CapabilityRoute capability="settings\.view">/)
  assert.match(main, /pos:getOrders[\s\S]{0,180}requireCapability\('pos\.reports'\)/)
  assert.match(main, /pos:getVoidHistory[\s\S]{0,180}requireCapability\('pos\.reports'\)/)
  assert.match(main, /pos:getTabs[\s\S]{0,700}isPosOutletScopedRole\(user\?\.role\)/)
  assert.match(main, /pos:exportHistoryExcel[\s\S]{0,180}requireCapability\('reports\.export'\)/)
  assert.match(main, /pos:exportHistoryPdf[\s\S]{0,180}requireCapability\('reports\.export'\)/)
  assert.match(main, /settings:updateOperatingProfile[\s\S]{0,220}requireCapability\('settings\.manage_general'\)/)
  assert.match(main, /pos:saveHardwareSettings[\s\S]{0,140}requireCapability\('settings\.manage_general'\)/)
  assert.match(main, /pos:openCashDrawer[\s\S]{0,700}requireCapability\('pos\.cashup'\)/)
  assert.doesNotMatch(product, /allowedRoutePrefixes: freezeRoutes\(CORE_PREAUTH, CORE_SHARED, RESTAURANT_OPS\)/)
  assert.match(product, /CORE_SHARED_HOSPITALITY_POS = Object\.freeze\(CORE_SHARED\.filter\(\(route\) => route !== 'ai'\)\)/)
  assert.match(profile, /route: '\/hpos\/reports',[\s\S]{0,80}capability: 'pos\.reports'/)
  assert.match(profile, /route: '\/hpos\/team',[\s\S]{0,80}capability: 'staff\.view'/)
})

test('Bar export and receipt paths cannot silently invent lodging or receipt identity', async () => {
  const dataManagement = await read('src/renderer/src/components/DataManagement.jsx')
  const main = await read('src/main/index.js')
  const receipt = await read('src/renderer/src/components/shared/POSReceipt.jsx')
  const hardware = await read('src/main/hardware/posHardwareAdapter.js')
  const legacyHardware = await read('legacy-pos/src/main/hardware/posHardwareAdapter.js')
  const legacyMain = await read('legacy-pos/src/main/index.js')
  const invoices = await read('manager-pwa/src/pages/Invoices.jsx')

  assert.match(dataManagement, /isBarOnlyMode\(settings\)/)
  assert.match(main, /restaurantMode && !String\(normalized\.preset\)\.startsWith\('restaurant_'\)/)
  assert.doesNotMatch(receipt, /POS-\$\{Date\.now\(\)\}/)
  assert.match(main, /Printing is blocked until the server-issued receipt number is available/)
  assert.match(receipt, /no server-issued receipt number\. Printing is blocked/)
  assert.match(receipt, /Save is blocked until the sale is refreshed or resolved/)
  assert.match(receipt, /return null/)
  assert.doesNotMatch(receipt, /Number\(item\.quantity \|\| 0\) \* Number\(item\.unit_price \|\| 0\)/)
  assert.match(hardware, /function recordedItemAmount/)
  assert.match(legacyHardware, /function recordedItemAmount/)
  assert.doesNotMatch(hardware, /const total = normalizeMoney\(quantity \* unitPrice\)/)
  assert.doesNotMatch(legacyHardware, /const total = normalizeMoney\(quantity \* unitPrice\)/)
  assert.match(legacyMain, /Printing is blocked until the server-issued receipt number is available/)
  assert.match(invoices, /payment\.method \|\| 'tender unavailable'/)
  assert.doesNotMatch(hardware, /String\(order\.payment_method \|\| ''\)\.toLowerCase\(\) === 'cash'/)
  assert.doesNotMatch(legacyHardware, /String\(order\.payment_method \|\| ''\)\.toLowerCase\(\) === 'cash'/)
})

test('open-tab values and split previews never derive a financial total from line items', async () => {
  const openChecks = await read('src/renderer/src/components/hospitality-pos/HposOpenChecks.jsx')
  const pos = await read('src/renderer/src/components/POS.jsx')

  assert.match(openChecks, /tab\?\.total === null \|\| tab\?\.total === undefined/)
  assert.doesNotMatch(openChecks, /\(tab\.items \|\| \[\]\)\.reduce\(/)
  assert.match(openChecks, /Authoritative total unavailable; refresh before splitting/)
  assert.match(openChecks, /tabValue\(splitTab\) === null/)
  assert.match(openChecks, /financial_complete === true/)
  assert.match(pos, /const recordedLineAmount = \(item = \{\}\) =>/)
  assert.match(pos, /currentOpenTabTotal === null/)
  assert.doesNotMatch(pos, /item\.quantity \* item\.unit_price/)
  assert.doesNotMatch(pos, /currentOpenTab\.items.*reduce\(.*quantity.*unit_price/s)
})

test('Manager snapshot finality is server-certified and timezone-aware', async () => {
  const migration = await read('supabase/migrations/20260812010000_manager_bar_pos_snapshot_finality.sql')
  const api = await read('manager-pwa/src/lib/api.js')

  assert.match(migration, /settings s.*timezone/s)
  assert.match(migration, /'source_coverage_complete', v_unresolved = 0/)
  assert.match(migration, /'financial_truth', case when v_unresolved = 0 then 'server_confirmed' else 'server_incomplete' end/)
  assert.match(api, /const serverComplete = !offline\s+&& readField\(snapshot, 'complete'\) === true\s+&& \(readField\(snapshot, 'source_coverage_complete'\) === undefined \|\| readField\(snapshot, 'source_coverage_complete'\) === true\)\s+&& \(!datasetStatus \|\| datasetStatus === 'certified'\)/)
  assert.match(api, /financial_truth: serverComplete \? 'server_confirmed' : offline \? 'server_stale'/)
  assert.match(api, /complete: serverComplete/)
  assert.doesNotMatch(api, /complete:\s*true\s*,\s*financial_truth/)
})

test('Manager Bar report certification requires persisted, reconciled tenders and line amounts', async () => {
  const migration = await read('supabase/migrations/20260812020000_manager_bar_pos_report_detail_finality.sql')
  const truth = await read('src/shared/posFinancialTruth.js')

  assert.match(migration, /v_unresolved_tenders/)
  assert.match(migration, /v_unresolved_items/)
  assert.match(migration, /tender_breakdown_complete/)
  assert.match(migration, /item_detail_complete/)
  assert.match(migration, /'gross_subtotal', i\.gross_subtotal/)
  assert.doesNotMatch(migration, /jsonb_build_array\(/)
  assert.match(truth, /hasRecordedPosTenderEnvelope/)
  assert.match(truth, /if \(parsed\.length === 0\) return false/)
})

test('authoritative POS exports do not certify synthetic tender or line fallbacks', async () => {
  const migration = await read('supabase/migrations/20260812030000_pos_export_detail_finality.sql')
  const main = await read('src/main/index.js')
  const posRenderer = await read('src/renderer/src/components/POS.jsx')

  assert.match(migration, /v_tender_gap_count/)
  assert.match(migration, /v_item_gap_count/)
  assert.match(migration, /'dataset_status', v_dataset_status/)
  assert.match(migration, /case when jsonb_typeof\(coalesce\(i\.payment_breakdown/)
  assert.doesNotMatch(migration, /jsonb_build_array\(jsonb_build_object\('method',coalesce\(i\.payment_method/)
  assert.match(main, /server order line\(s\) have no recorded line amount/)
  assert.match(main, /server transaction\(s\) have no reconciled recorded tender envelope/)
  assert.match(posRenderer, /Number\.isFinite\(Number\(result\.total\)\)/)
  assert.match(posRenderer, /result\.offline === true \? \(result\.payment_breakdown \|\| normalizedPaymentBreakdown\) : \(result\.payment_breakdown \?\? null\)/)
})

test('receipts do not label an unrecorded tender as cash', async () => {
  const receipt = await read('src/renderer/src/components/shared/POSReceipt.jsx')
  assert.match(receipt, /Tender unavailable/)
  assert.doesNotMatch(receipt, /order\.payment_method \|\| 'Cash'/)
})

test('POS history views do not label missing tender evidence as cash', async () => {
  const legacyOrders = await read('legacy-pos/src/renderer/src/screens/Orders.jsx')
  const managerSales = await read('manager-pwa/src/pages/PosSales.jsx')
  assert.match(legacyOrders, /tender unavailable/)
  assert.match(managerSales, /tender unavailable/)
  assert.match(managerSales, /transaction\.financial_complete === true/)
  assert.match(managerSales, /transactionReady = financialReady && transaction\.financial_complete === true/)
})

test('generic restaurant finance and history views fail closed on uncertified POS reads', async () => {
  const pos = await read('src/renderer/src/components/POS.jsx')
  const overview = await read('src/renderer/src/components/restaurant/RestaurantFinanceOverview.jsx')
  const dailyClose = await read('src/renderer/src/components/restaurant/RestaurantDailyClose.jsx')
  const drawer = await read('src/renderer/src/components/restaurant/RestaurantCashDrawer.jsx')

  assert.match(pos, /hasRecordedPosTenderEnvelope/)
  assert.match(pos, /orderReadCompleteness\.tenderComplete/)
  assert.match(pos, /Tender unavailable/)
  assert.match(overview, /snapshotReady = data\.orders\?\._source === 'server'/)
  assert.match(overview, /tenderReady = snapshotReady && data\.orders\?\._tender_complete === true/)
  assert.match(dailyClose, /orderSnapshotReady = orders\?\._source === 'server'/)
  assert.match(drawer, /orderSnapshotReady = todayOrders\._source === 'server'/)
  assert.match(drawer, /POS expectations are unavailable until the server confirms/)
  assert.match(pos, /cashupSummary\?\.complete === false/)
})

test('Legacy cash-up and shared revenue reads label cache estimates and withhold invented tender', async () => {
  const cashupMain = await read('legacy-pos/src/main/index.js')
  const cashupUi = await read('legacy-pos/src/renderer/src/screens/CashUp.jsx')
  const pos = await read('src/main/domains/pos.js')
  const truth = await read('src/shared/posFinancialTruth.js')

  assert.match(cashupMain, /return breakdown\r?\n\s*\.map\(/)
  assert.match(cashupMain, /financial_truth: 'cache_estimate'/)
  assert.match(cashupUi, /const summaryReady = hasConfirmedSummary\(summary\)/)
  assert.match(cashupUi, /function hasConfirmedSummary\(summary\) \{\s*return summary\?\.complete === true && summary\.financial_truth === 'server_confirmed'/)
  assert.match(cashupUi, /Financial expectations are unavailable until the server confirms/)
  assert.match(pos, /return \[\]/)
  assert.match(pos, /financial_truth: 'cache_estimate'/)
  assert.match(truth, /Quantity × unit price is a pricing estimate/)
  assert.match(pos, /hasRecordedPosTenderEnvelope\(order\) \? getOrderPaymentRows\(order\) : \[\]/)
  assert.match(cashupMain, /hasRecordedPosTenderEnvelope\(order\)/)
  assert.doesNotMatch(cashupMain, /const paymentRows = getOrderPaymentRows\(order\);/)
})

test('Legacy open-tab and customer-display surfaces do not reconstruct posted money', async () => {
  const tables = await read('legacy-pos/src/renderer/src/screens/Tables.jsx')
  const display = await read('legacy-pos/src/renderer/src/components/CustomerDisplay.jsx')
  const tabsMigration = await read('supabase/migrations/20260807130000_bar_tab_financial_snapshot_and_concurrency.sql')
  const posDomain = await read('src/main/domains/pos.js')
  assert.match(tables, /Amount unavailable/)
  assert.doesNotMatch(tables, /Number\(tab\.total \|\| 0\)/)
  assert.match(display, /recordedLineAmount/)
  assert.match(display, /Estimated total/)
  assert.doesNotMatch(display, /Number\(item\.quantity \|\| 0\) \* Number\(item\.unit_price \|\| 0\)/)
  assert.match(tabsMigration, /financial_complete/)
  assert.doesNotMatch(tabsMigration, /coalesce\(nullif\(value->>'quantity'/)
  assert.match(tabsMigration, /v_missing_line_amount/)
  assert.match(tabsMigration, /left join lateral/)
  assert.match(posDomain, /markCachedPosTabsUncertified/)
  assert.match(posDomain, /markCachedPosTabsUncertified\(pendingLocal\)/)
  assert.match(posDomain, /financial_complete: false/)
})

test('generic desktop POS reports do not render an uncertified source as financial truth', async () => {
  const reports = await read('src/renderer/src/components/Reports.jsx')
  const pos = await read('src/main/domains/pos.js')
  const main = await read('src/main/index.js')
  assert.match(reports, /const posSalesReady = posSales\?\.source === 'server'/)
  assert.match(reports, /POS money is unavailable until the server certifies a complete source/)
  assert.match(reports, /!posSalesReady \?/)
  assert.match(reports, /activeTab === 'pos' && !posSalesReady/)
  assert.match(pos, /complete: true, financial_truth: 'server_confirmed'/)
  assert.match(pos, /get_pos_financial_report_export_v2/)
  assert.match(pos, /buildCertifiedPosRevenueSummary/)
  assert.match(main, /posRevenue\?\.complete !== true \|\| posRevenue\?\.financial_truth !== 'server_confirmed'/)
})

test('desktop financial read metadata survives the Electron IPC structured clone', async () => {
  const pos = await read('src/main/domains/pos.js')
  const expenses = await read('src/main/domains/expenses.js')
  const main = await read('src/main/index.js')

  assert.match(pos, /_source: \{ value: source, enumerable: true/)
  assert.match(pos, /_complete: \{ value: complete === true, enumerable: true/)
  assert.match(expenses, /_source: \{ value: source, enumerable: true/)
  assert.match(expenses, /_complete: \{ value: complete, enumerable: true/)
  assert.match(main, /const filtered = \(rows \|\| \[\]\)\.filter\(\(order\) => order\.cashier_id === currentUser\.id\)/)
  assert.match(main, /_tender_complete: \{ value: rows\?\._tender_complete === true/)
})

test('PIN-verified Till history marks cached totals as estimates until complete', async () => {
  const pos = await read('src/main/domains/pos.js')
  const mySales = await read('src/renderer/src/components/hospitality-pos/HposMySales.jsx')

  assert.match(pos, /complete: false/)
  assert.match(pos, /hasUnresolvedPosRows/)
  assert.match(mySales, /const financialReady = .*readCompleteness\.complete === true/)
  // Cached figures always show, but uncertified ones carry an explicit
  // estimate mark plus a footnote — never presented as confirmed truth.
  assert.match(mySales, /const est = \(text\) => \(financialReady \? text : `\$\{text\} \*`\)/)
  assert.match(mySales, /not yet confirmed by the server/)
  assert.match(mySales, /Confirmed figures replace these estimates on refresh/)
  // Corrections open on completed and still-syncing sales; approval itself
  // stays server-side at replay (queued PIN, never locally approved).
  assert.match(mySales, /isCompleted\(selected\) \|\| transactionState\(selected\) === 'pending'/)
  assert.match(mySales, /the correction queues and the server approves it on sync/)
})

test('Bar report and business-control detail do not expose incomplete monetary aggregates', async () => {
  const reports = await read('src/renderer/src/components/hospitality-pos/HposReports.jsx')
  const control = await read('src/renderer/src/components/hospitality-pos/HposBusinessControl.jsx')
  const pwa = await read('manager-pwa/src/pages/PosSales.jsx')
  const main = await read('src/main/index.js')
  const preload = await read('src/preload/index.js')

  assert.match(main, /ipcMain\.handle\('pos:getCertifiedReportHistory'/)
  assert.match(main, /loadAuthoritativePosHistoryExportDeduped\(\{ startDate: start, endDate: end, outletId \}\)/)
  assert.match(main, /authoritativePosHistoryInflight/)
  assert.match(main, /loadAuthoritativePosHistoryExportDeduped\(\{ startDate: date, endDate: date, outletId \}\)/)
  assert.match(main, /assertCompletePosHistoryExport\(authoritative\.orders, voidHistory, localOrders\)/)
  assert.match(main, /control_totals: authoritative\.controls/)
  assert.match(main, /complete: false/)
  assert.match(preload, /getCertifiedReportHistory: \(start, end\) => (?:invoke|ipcRenderer\.invoke)\('pos:getCertifiedReportHistory', start, end\)/)
  assert.match(reports, /getCertifiedReportHistory\?\.\(start, end\)/)
  assert.match(reports, /if \(!correctionMode && historyRecord\?\.complete === true && historyRecord\?\.source === 'server' && historyRecord\?\.control_totals\)\s*\{[\s\S]*?setServerControls\(.*historyRecord\.control_totals\)/)
  assert.match(reports, /\{ \.\.\.truth\.controls, \.\.\.serverControls, dataset_complete: true, dataset_status: 'certified' \}/)
  assert.match(reports, /correctionMode \|\| serverControls !== null/)
  assert.match(reports, /financialReady.*money\(order\.total/s)
  assert.match(reports, /const hasRecordedMoney = \(value\)/)
  assert.match(reports, /(?:financialReady && hasRecordedMoney\(lineAmount\)|itemDetailReady && \(selectedOrder\.pos_order_items)/)
  assert.match(reports, /tenderReady \? \(posTenderRows\(order\)/)
  assert.match(reports, /hasRecordedPosTenderEnvelope/)
  assert.match(reports, /Tender allocation is unavailable until the server confirms a complete recorded payment envelope/)
  assert.match(reports, /Tender allocation is unavailable until the server confirms a complete recorded payment envelope/)
  assert.match(control, /const posFinancialReady = data\.orders\?\._complete === true/)
  assert.match(control, /calculatePosFinancialTruth\(data\.orders/)
  assert.match(control, /Sales contribution and margin are unavailable until the server confirms a complete POS source/)
  assert.match(control, /const recordedItemAmount = \(item = \{\}\)/)
  assert.doesNotMatch(control, /lineAmount == null\s*\?\s*Number\(item\.quantity/)
  assert.match(control, /itemDetailComplete/)
  assert.match(pwa, /TransactionDetail transaction=\{selected\} financialReady=\{snapshotReady\}/)
  assert.match(pwa, /hasRecordedMoney\(item\.unit_price\)/)
  assert.match(pwa, /const rowReady = \(transaction\) => snapshotReady && transaction\?\.financial_complete === true/)
  assert.match(pwa, /rowReady\(transaction\) \? money\(transaction\.total\) : 'Unavailable'/)
})

test('Business Control never treats a missing owner-digest expense as zero', async () => {
  const control = await read('src/renderer/src/components/hospitality-pos/HposBusinessControl.jsx')
  assert.match(control, /digest\.expenses_complete === true/)
  assert.match(control, /recordedExpenses === null \? 'Unavailable'/)
  assert.match(control, /Operating movement \(certified sources only\)/)
  assert.doesNotMatch(control, /Number\(digest\.total_expenses \|\| 0\)/)
})

test('Bar tab and export RPCs fail closed at the database boundary', async () => {
  const migration = await read('supabase/migrations/20260814010000_bar_pos_authorization_hardening.sql')
  const customSessionGrant = await read('supabase/migrations/20260816170000_pos_financial_report_custom_session_grant.sql')
  const artifactSessionGrant = await read('supabase/migrations/20260816180000_pos_report_artifact_custom_session_grant.sql')
  assert.match(migration, /get_pos_financial_report_export_v2_unscoped/)
  assert.match(migration, /cashier', 'supervisor.*requires one assigned outlet/s)
  assert.match(migration, /app_require_pos_outlet_access\(p_lodge_id, p_outlet_id\)/)
  assert.match(migration, /get_restaurant_pos_tabs_financial_truth_unscoped/)
  assert.match(migration, /update_pos_tab_status_unscoped/)
  assert.match(migration, /before_snapshot[\s\S]*after_snapshot/)
  assert.match(migration, /revoke all on function public\.upsert_pos_tab\(jsonb\) from anon/)
  assert.match(customSessionGrant, /revoke all on function public\.get_pos_financial_report_export_v2\(uuid, date, date, uuid\)\s+from public, anon, authenticated;/)
  assert.match(customSessionGrant, /grant execute on function public\.get_pos_financial_report_export_v2\(uuid, date, date, uuid\)\s+to anon, authenticated, service_role;/)
  assert.match(artifactSessionGrant, /revoke all on function public\.record_report_artifact_result\(uuid, uuid, text, text, text, bigint, text\)\s+from public, anon, authenticated;/)
  assert.match(artifactSessionGrant, /grant execute on function public\.record_report_artifact_result\(uuid, uuid, text, text, text, bigint, text\)\s+to anon, authenticated, service_role;/)
})

test('Desktop anon-role client keeps EXECUTE on Bar POS tab and digest RPCs', async () => {
  const tabGrants = await read('supabase/migrations/20260818100000_bar_pos_tab_anon_session_grants.sql')
  const hardening = await read('supabase/migrations/20260814010000_bar_pos_authorization_hardening.sql')
  assert.match(tabGrants, /revoke all on function public\.get_restaurant_pos_tabs_financial_truth\(uuid, uuid, text\)\s+from public, anon, authenticated;/)
  assert.match(tabGrants, /grant execute on function public\.get_restaurant_pos_tabs_financial_truth\(uuid, uuid, text\)\s+to anon, authenticated, service_role;/)
  assert.match(tabGrants, /revoke all on function public\.upsert_pos_tab\(jsonb\) from public, anon;/)
  assert.match(tabGrants, /grant execute on function public\.upsert_pos_tab\(jsonb\) to anon, authenticated, service_role;/)
  assert.match(tabGrants, /revoke all on function public\.update_pos_tab_status\(uuid, text, text\) from public, anon;/)
  assert.match(tabGrants, /grant execute on function public\.update_pos_tab_status\(uuid, text, text\)\s+to anon, authenticated, service_role;/)
  assert.match(tabGrants, /revoke all on function public\.generate_owner_digest\(uuid\) from public, anon;/)
  assert.match(tabGrants, /grant execute on function public\.generate_owner_digest\(uuid\)\s+to anon, authenticated, service_role;/)
  assert.match(hardening, /revoke all on function public\.get_restaurant_pos_tabs_financial_truth_unscoped\(uuid, uuid, text\)\s+from public, anon, authenticated;/)
  assert.match(hardening, /revoke all on function public\.update_pos_tab_status_unscoped\(uuid, text, text\)\s+from public, anon, authenticated;/)
})

test('Bar System Health shows the same saved app issues the warning pill counts', async () => {
  const health = await read('src/renderer/src/components/hospitality-pos/HposSystemHealth.jsx')
  assert.match(health, /window\.api\?\.reports\?\.criticalErrors\?\.\(12\)/)
  assert.match(health, /window\.api\?\.app\?\.getRendererErrors\?\.\(6\)/)
  assert.match(health, /\['issues', 'App issues', AlertTriangle, criticalErrors\.length\]/)
  assert.match(health, /canAccessCapability\(access, 'system\.health'\)/)
  assert.match(health, /clearCriticalErrors\?\.\(\)/)
  assert.match(health, /the same list the top-right warning pill counts/)
  const pill = await read('src/renderer/src/App.jsx')
  assert.match(pill, /addEventListener\('saved-app-issues-cleared', onCleared\)/)
  assert.match(pill, /removeEventListener\('saved-app-issues-cleared', onCleared\)/)
  assert.match(health, /dispatchEvent\(new Event\('saved-app-issues-cleared'\)\)/)
  const panel = await read('src/renderer/src/components/SystemHealthPanel.jsx')
  assert.match(panel, /dispatchEvent\(new Event\('saved-app-issues-cleared'\)\)/)
})

test('Accounting exports and period close expose explicit capability gates', async () => {
  const main = await read('src/main/index.js')
  const ui = await read('src/renderer/src/components/restaurant-accounting/RestaurantAccountingUi.jsx')
  const balance = await read('src/renderer/src/components/restaurant-accounting/RestaurantBalanceSheet.jsx')
  assert.match(main, /exportStatements: \['accounting\.export'/)
  assert.match(main, /exportPayrollRegister: \['accounting\.payroll_export'/)
  assert.match(main, /preparePeriodClose: \['accounting\.close'/)
  assert.match(main, /approvePeriodClose: \['accounting\.close'/)
  assert.match(main, /reopenPeriodClose: \['accounting\.close'/)
  assert.match(ui, /const requiredCapability = exportOperation === 'exportPayrollRegister' \? 'accounting\.payroll_export' : 'accounting\.export'/)
  assert.match(balance, /canAccessCapability\(access,'accounting\.close'\)/)
  assert.match(balance, /Requires Accounting period-close permission/)
})

test('Bar exports and Legacy POS history withhold unrecorded transaction amounts', async () => {
  const main = await read('src/main/index.js')
  const legacyOrders = await read('legacy-pos/src/renderer/src/screens/Orders.jsx')

  assert.match(main, /getRecordedPosItemAmount/)
  assert.match(main, /server order line\(s\) have no recorded line amount/)
  assert.doesNotMatch(main, /item\.subtotal \|\| \(Number\(item\.quantity/)
  assert.match(legacyOrders, /function getDisplayOrderTotal/)
  assert.match(legacyOrders, /Server-confirmed total unavailable for this transaction state/)
  assert.match(legacyOrders, /return 'Needs review'/)
})

test('Manager PWA bar navigation excludes lodging night-audit and maintenance surfaces', async () => {
  const shell = await read('manager-pwa/src/lib/productShell.js')
  const app = await read('manager-pwa/src/App.jsx')
  const more = await read('manager-pwa/src/pages/More.jsx')
  const expenses = await read('manager-pwa/src/pages/Expenses.jsx')

  assert.match(shell, /if \(barOnly && path === '\/audit'\) return false/)
  assert.match(app, /ProductRouteGuard path="\/audit"/)
  assert.match(more, /can\('audit\.view'\) && !barOnly/)
  assert.match(expenses, /barOnly \? Promise\.resolve\(\[\]\) : listMaintenanceTickets/)
  assert.match(expenses, /expenseSourceComplete \? money\(expense\.amount\) : 'Unavailable'/)
})

test('Manager bar operations withhold incomplete snapshot money', async () => {
  const operations = await read('manager-pwa/src/pages/RestaurantOperations.jsx')
  assert.match(operations, /const snapshotReady = snapshot\?\.complete === true/)
  assert.match(operations, /snapshotReady \? money\(snapshot\.net_sales\) : 'Unavailable'/)
  assert.match(operations, /snapshotReady \? money\(cashTotal\) : 'Unavailable'/)
  assert.match(operations, /const openCount = snapshotReady \? Number\(snapshot\?\.open_count \|\| 0\) : null/)
  assert.match(operations, /openCount == null \? 'Unavailable' : openCount/)
  assert.match(operations, /snapshotReady \? money\(transaction\.total\) : 'Unavailable'/)
})

test('Bar stock counts queue offline from versioned baselines without inventing adjustments', async () => {
  const stock = await read('src/renderer/src/components/hospitality-pos/HposStock.jsx')
  assert.match(stock, /itemsRead.*complete: false/)
  assert.match(stock, /stockAction\.mode === 'count' && !stockCountsQueueable/)
  assert.match(stock, /Nothing is saved without a known item baseline/)
  assert.match(stock, /expected_updated_at/)
})

test('rejected menu availability changes do not mutate the local sold-out state', async () => {
  const menu = await read('src/renderer/src/components/hospitality-pos/HposMenu.jsx')
  const toggle = menu.match(/const toggleAvailability = async \(item\) => \{[\s\S]*?\n  \};/)?.[0] || ''
  assert.match(toggle, /await window\.api\.pos\.updateMenuItem\(item\.id/)
  assert.match(toggle, /if \(!result\?\.success\) \{[\s\S]*?throw new Error/)
  assert.ok(
    toggle.indexOf('if (!result?.success)') < toggle.lastIndexOf('setItems((current)'),
    'hosted availability may change only after authoritative success'
  )
  assert.match(toggle, /await sendLocalMenuCommand\(`availability:\$\{item\.id\}`, 'catalogue\.availability\.set'/)
  assert.ok(
    toggle.indexOf("await sendLocalMenuCommand(`availability:${item.id}`") < toggle.indexOf('setItems((current)'),
    'local availability may change only after the committed local command'
  )
})

test('stock-cost reports and exports require explicit spend finality and recorded line totals', async () => {
  const reports = await read('src/renderer/src/components/Reports.jsx')
  const main = await read('src/main/index.js')
  const inventory = await read('src/main/domains/inventory.js')
  const supplies = await read('src/main/domains/supplies.js')
  const migration = await read('supabase/migrations/20260812040000_spend_report_finality.sql')
  const sharedFinality = await read('supabase/migrations/20260812050000_shared_report_finality.sql')

  assert.match(reports, /const costsReady = invSpend\?\.source === 'server'/)
  assert.match(reports, /invSpend\?\.purchases \|\| \[\]\)\.every\(\(row\) => recordedAmount\(row, \['total_cost'\]\) !== null\)/)
  assert.match(reports, /reportMoney\(recordedAmount\(p, \['total_cost'\]\)\)/)
  assert.doesNotMatch(reports, /Number\(p\.total_cost \|\| 0\)\.toFixed\(2\)/)
  assert.match(main, /requireCompleteReportRead\(invSpend, 'Inventory spend source'\)/)
  assert.match(main, /requireCompleteReportRead\(supSpend, 'Supply spend source'\)/)
  assert.doesNotMatch(main, /p\.quantity_purchased \* Number\(p\.unit_cost/)
  assert.match(inventory, /_complete: data\.complete === true \|\| data\._complete === true/)
  assert.match(supplies, /_complete: data\.complete === true \|\| data\._complete === true/)
  assert.match(migration, /'financial_truth', case when v_unresolved = 0 then 'server_confirmed'/)
  assert.match(migration, /count\(\*\) filter \(where total_cost is null\)/)
  assert.match(migration, /'unresolved_count', v_unresolved/)
  assert.match(sharedFinality, /get_revenue_report_before_finality/)
  assert.match(sharedFinality, /get_profit_loss_summary_before_finality/)
  assert.match(sharedFinality, /get_room_profitability_summary_before_finality/)
  assert.match(sharedFinality, /'financial_truth', case when v_unresolved = 0 then 'server_confirmed'/)
})

test('expense report exports preserve unavailable amounts instead of coercing null to zero', async () => {
  const reports = await read('src/renderer/src/components/Reports.jsx')
  const main = await read('src/main/index.js')

  assert.match(reports, /const expensesReady = expenses\?\._complete === true/)
  assert.match(reports, /reportMoney\(amount\)/)
  assert.match(main, /recordedReportAmount\(e, \['amount'\]\)/)
  assert.match(main, /recordedReportAmount\(m, \['actual_cost', 'total_cost'\]\)/)
  assert.doesNotMatch(main, /expenses\.forEach\(\(e\) => \{ byCategory\[e\.category \|\| 'Other'\].*Number\(e\.amount \|\| 0\)/s)
})

test('shared booking, occupancy, and P&L reports do not present uncertified server aggregates as final', async () => {
  const reports = await read('src/renderer/src/components/Reports.jsx')
  const domain = await read('src/main/domains/reports.js')
  const rooms = await read('src/main/domains/rooms.js')

  assert.match(domain, /_complete: data\.complete === true \|\| data\._complete === true/)
  assert.match(domain, /withReportMetadata\(rows, bookingsSource === 'server'/)
  assert.match(domain, /bookingsComplete = bookings\.every/)
  assert.match(domain, /const serverComplete = .*every/)
  assert.match(rooms, /withReadMetadata\(data \|\| \[\], 'server', true\)/)
  assert.match(reports, /const revenueReady = revenue\?\.source === 'server' && revenue\?\._complete === true/)
  assert.match(reports, /const profitLossReady = pl\?\.source === 'server' && pl\?\._complete === true/)
  assert.match(reports, /Booking revenue is unavailable until the server certifies a complete source/)
  assert.match(reports, /Profit &amp; Loss is unavailable until the server certifies a complete source/)
  assert.match(reports, /activeTab === 'bookings' && !revenueReady/)
  assert.match(reports, /activeTab === 'pl' && !profitLossReady/)
})

test('cash-up history does not turn an unavailable read into an empty history', async () => {
  const main = await read('src/main/index.js')
  const pos = await read('src/renderer/src/components/POS.jsx')
  const drawer = await read('src/renderer/src/components/restaurant/RestaurantCashDrawer.jsx')

  assert.match(main, /ipcMain\.handle\('pos:getCashups',[\s\S]{0,700}unavailablePosRead\(e, 'Cash-up history'\)/)
  assert.doesNotMatch(pos, /getCashups\(12, \{ cashier_id: currentOperator\.id \|\| null \}\)\.catch\(\(\) => \[\]\)/)
  assert.match(pos, /history\?\._available === false/)
  assert.match(drawer, /historyUnavailable/)
})

test('owner digest uses the certified POS envelope and never invents financial zeros', async () => {
  const migration = await read('supabase/migrations/20260814010000_bar_pos_authorization_hardening.sql')
  const owner = await read('src/renderer/src/components/restaurant/RestaurantOwnerDigest.jsx')
  const dailyClose = await read('src/renderer/src/components/restaurant/RestaurantDailyClose.jsx')
  const control = await read('src/renderer/src/components/hospitality-pos/HposBusinessControl.jsx')

  assert.match(migration, /create or replace function public\.generate_owner_digest\(p_lodge_id uuid\)/)
  assert.match(migration, /get_pos_financial_report_export_v2\(p_lodge_id, v_today, v_today, null\)/)
  assert.match(migration, /'financial_complete', v_complete/)
  assert.match(migration, /'total_revenue', case when v_complete then v_controls->'net_recorded_sales' else null end/)
  assert.match(migration, /revoke all on function public\.generate_owner_digest\(uuid\) from public, anon/)
  assert.doesNotMatch(migration, /sum\(o\.total\)/)
  assert.match(owner, /financial_complete === true/)
  assert.doesNotMatch(owner, /Number\(s\.total_revenue \|\| 0\)/)
  assert.doesNotMatch(owner, /Number\(s\.total_expenses \|\| 0\)/)
  assert.match(dailyClose, /result\?\.digest \|\| result\?\.summary/)
  assert.match(dailyClose, /digest\.financial_complete === true/)
  assert.match(control, /result\?\.digest \|\| result\?\.summary/)
  assert.match(control, /digest\?\.financial_complete !== true/)
})

test('staff performance withholds sales and shift zeros when source reads are incomplete', async () => {
  const staff = await read('src/renderer/src/components/restaurant/RestaurantStaffPerformance.jsx')
  const main = await read('src/main/index.js')
  assert.match(staff, /ordersComplete/)
  assert.match(staff, /shiftsAvailable/)
  assert.match(staff, /server confirms complete sources/)
  assert.match(staff, /staff\.sales == null \? 'Unavailable'/)
  assert.match(main, /unavailablePosRead\(e, 'Shift history'\)/)
  assert.match(main, /unavailablePosRead\(e, 'Recipe variance'\)/)
  assert.match(main, /unavailablePosRead\(e, 'Preparation losses'\)/)
})

test('recipe variance and preparation-loss pages do not turn failed RPC reads into zero-cost reports', async () => {
  const variance = await read('src/renderer/src/components/restaurant/RestaurantRecipeVariance.jsx')
  const pos = await read('src/main/domains/pos.js')
  assert.match(variance, /sourceComplete/)
  assert.match(variance, /Variance evidence is unavailable until the server confirms complete report sources/)
  assert.match(variance, /sourceComplete && !localCostEvidenceIncomplete \? `P \$\{totalVarianceValue\.toFixed\(2\)\}` : 'Unavailable'/)
  assert.doesNotMatch(variance, /Number\(loss\.preparation_loss_cost\) \|\| 0\)\.toFixed/)
  assert.match(pos, /p_outlet_id: outletId \|\| null\r?\n    \}\)/)
  assert.doesNotMatch(pos, /p_include_reservation_waitlist: includeReservationWaitlist/)
})

test('finance overview does not convert unavailable settlement, deposit, tip or expense reads to zero', async () => {
  const overview = await read('src/renderer/src/components/restaurant/RestaurantFinanceOverview.jsx')
  const main = await read('src/main/index.js')
  assert.match(overview, /settlementsAvailable/)
  assert.match(overview, /depositsAvailable/)
  assert.match(overview, /tipsAvailable/)
  assert.match(overview, /expensesAvailable/)
  assert.match(overview, /settlementVariance == null/)
  assert.match(main, /unavailablePosRead\(e, 'Settlements'\)/)
  assert.match(main, /unavailablePosRead\(e, 'Reservation deposits'\)/)
  assert.match(main, /unavailablePosRead\(e, 'Tip balances'\)/)
})

test('certified POS export scales past bulk offline months without changing money', async () => {
  const migration = await read('supabase/migrations/20260915010000_pos_report_export_timeout_fix.sql')
  // Covering indexes for the two hot probes (per-order item checks and the
  // per-line depletion-cost lookup that used to sequential-scan per row).
  assert.match(migration, /create index if not exists pos_order_items_order_lodge_idx/)
  assert.match(migration, /on public\.pos_order_items \(order_id, lodge_id\)/)
  assert.match(migration, /create index if not exists inventory_movements_lodge_reference_item_idx/)
  assert.match(migration, /on public\.inventory_movements \(lodge_id, reference_id, item_id\)/)
  // The depletion cost is aggregated once for the period, not correlated per
  // order line; NULL-item movements stay excluded exactly like the old
  // per-line predicate (m.item_id = NULL never matched).
  assert.match(migration, /movement_costs as \(/)
  assert.match(migration, /m\.item_id is not null/)
  assert.match(migration, /m\.reference_id in \(select f\.id from filtered f\)/)
  assert.match(migration, /left join movement_costs mc on mc\.order_id = i\.order_id and mc\.item_id = i\.inventory_item_id/)
  assert.match(migration, /'cost', mc\.cost/)
  assert.doesNotMatch(migration, /m\.reference_id = c\.id and m\.item_id = i\.inventory_item_id/)
  // Read-path-only file: no privilege or data changes ride along.
  assert.doesNotMatch(migration, /^\s*(grant|revoke|drop)\s/im)
  assert.match(migration, /create or replace function public\.get_pos_financial_report_export_v2_unscoped\(/)
  // Certification contract and output keys are byte-identical to the prior body.
  assert.match(migration, /'dataset_status', v_dataset_status/)
  assert.match(migration, /'control_totals', v_controls/)
  assert.match(migration, /'pos-financial-report-v3'/)
  assert.match(migration, /POS reporting range cannot exceed 367 days/)
})

test('certified POS export aggregates lines in one pass instead of per order', async () => {
  const migration = await read('supabase/migrations/20260915020000_pos_report_export_item_agg_fix.sql')
  // One grouped pass over the period's lines; per-order correlated jsonb_agg
  // subqueries (thousands inside a single statement) are gone.
  assert.match(migration, /order_items_agg as \(/)
  assert.match(migration, /join filtered f on f\.id = i\.order_id/)
  assert.match(migration, /group by i\.order_id/)
  assert.match(migration, /left join order_items_agg a on a\.order_id = c\.id/)
  assert.match(migration, /coalesce\(a\.item_rows, '\[\]'::jsonb\) as item_rows/)
  assert.doesNotMatch(migration, /\) order by i\.id\) from public\.pos_order_items i where i\.order_id = c\.id/)
  // Read-path-only file: no privilege or data changes ride along.
  assert.doesNotMatch(migration, /^\s*(grant|revoke|drop)\s/im)
  assert.match(migration, /create or replace function public\.get_pos_financial_report_export_v2_unscoped\(/)
})

test('lodge-wide waste ledger read keeps outlet scope without demanding an item', async () => {
  const main = await read('src/main/index.js')
  assert.match(main, /ipcMain\.handle\('inventory:getMovementsWithReadStatus'/)
  // The Waste card queries the period ledger with no item_id; scope its rows
  // to the operator outlet instead of refusing the call.
  assert.match(main, /Lodge-wide movement ledger for the Waste card/)
  assert.match(main, /rows\.filter\(\(row\) => outletFilter\.map\(String\)\.includes\(String\(row\?\.outlet_id \|\| ''\)\)\)/)
  // The single-item scoped path (lodge + outlet assertions) is unchanged.
  assert.match(main, /assertResourceBelongsToCurrentLodge\('Inventory item', itemId, db\.getInventoryItemById\)/)
})
