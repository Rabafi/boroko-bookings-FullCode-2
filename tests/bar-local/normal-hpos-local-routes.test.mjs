import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (path) => readFileSync(join(root, path), 'utf8')
const shell = read('src/renderer/src/components/hospitality-pos/LocalBarHposShell.jsx')
const layout = read('src/renderer/src/components/hospitality-pos/HposLayout.jsx')
const nav = read('src/renderer/src/components/hospitality-pos/HposNav.jsx')
const manageHub = read('src/renderer/src/components/hospitality-pos/HposManageHub.jsx')
const app = read('src/renderer/src/App.jsx')
const hposMenu = read('src/renderer/src/components/hospitality-pos/HposMenu.jsx')
const hposWizard = read('src/renderer/src/components/hospitality-pos/HposProductWizard.jsx')
const hposAdapter = read('src/main/bar-local/nativeHposMenu.js')
const stockAdapter = read('src/renderer/src/components/hospitality-pos/bar-local/nativeStockApi.js')
const hposStock = read('src/renderer/src/components/hospitality-pos/HposStock.jsx')
const hposReports = read('src/renderer/src/components/hospitality-pos/HposReports.jsx')
const hposExpenses = read('src/renderer/src/components/hospitality-pos/HposExpenses.jsx')
const hposCustomers = read('src/renderer/src/components/hospitality-pos/HposCustomers.jsx')
const hposSharedShiftClose = read('src/renderer/src/components/hospitality-pos/HposSharedShiftClose.jsx')
const hposDrawerMovements = read('src/renderer/src/components/hospitality-pos/HposDrawerMovements.jsx')
const hposDrawerClose = read('src/renderer/src/components/hospitality-pos/HposDrawerClose.jsx')
const hposMyShift = read('src/renderer/src/components/hospitality-pos/HposMyShift.jsx')
const myShiftAdapter = read('src/renderer/src/components/hospitality-pos/bar-local/hposMyShiftApi.js')
const hposTeam = read('src/renderer/src/components/hospitality-pos/HposTeam.jsx')
const teamAdapter = read('src/renderer/src/components/hospitality-pos/bar-local/hposTeamLocalApi.js')
const main = read('src/main/index.js')
const runtime = read('src/main/bar-local/electronRuntime.js')
const preload = read('src/preload/index.js')
const hposMySales = read('src/renderer/src/components/hospitality-pos/HposMySales.jsx')
const mySalesAdapter = read('src/renderer/src/components/hospitality-pos/bar-local/hposMySalesApi.js')
const hposControl = read('src/renderer/src/components/hospitality-pos/HposControl.jsx')
const controlAdapter = read('src/renderer/src/components/hospitality-pos/bar-local/hposControlApi.js')

test('local Bar routes use scoped pages and explicit add-on gates', () => {
  const route = (path) => shell.split(/\r?\n/).find(line => line.includes('<Route path="' + path + '"')) || ''
  assert.match(app, /<LocalBarHposShell status=\{workspaceState\.status\}/)
  for (const [path, page] of [['hpos/pos','HposTerminal'], ['hpos/menu','HposMenu'], ['hpos/stock','HposStock'], ['hpos/my-shift','HposMyShift'], ['hpos/manage','HposManageHub'], ['hpos/control','HposControl'], ['hpos/system-health','HposSystemHealth']]) {
    assert.ok(route(path).includes('<' + page), path)
  }
  for (const path of ['restaurant/recipes','restaurant/purchasing']) assert.match(route(path), /LocalBarAddonGate addonKey="bar_stock_purchasing_pro"/)
  for (const path of ['restaurant/finance-close','restaurant/payroll']) assert.match(route(path), /LocalBarAddonGate addonKey="bar_accounting_workforce"/)
  assert.match(route('restaurant/outlet-control'), /LocalBarAddonGate addonKey="bar_growth_multi_outlet"/)
  assert.match(shell, /function LocalBarAddonGate/)
  assert.match(shell, /enterprise_addons/)
  assert.match(route('*'), /LocalBarRouteUnavailable/)
  assert.doesNotMatch(app, /BarLocalWorkspace/)
  for (const channel of ['update:check','update:download','update:install','update:getState']) assert.ok(main.includes("ipcMain.handle('" + channel + "'"))
})

test('local Outlet Control restores the existing page with its strict local database branch', () => {
  const outletPage = read('src/renderer/src/components/MultiOutletPos.jsx')
  assert.match(shell, /<Route path="restaurant\/outlet-control" element=\{<LocalBarAddonGate addonKey="bar_growth_multi_outlet"><MultiOutletPos \/><\/LocalBarAddonGate>\}/)
  assert.match(outletPage, /settings\?\.authority_mode === 'bar_local'[\s\S]*?<LocalBarMultiOutletControl \/>/)
  assert.match(outletPage, /createBarLocalMultiOutletApi\(window\.api\?\.barLocal/)
  assert.match(read('src/renderer/src/components/restaurant/barLocalMultiOutletApi.js'), /No cloud data was used/)
  assert.equal(existsSync(join(root, 'src/renderer/src/components/restaurant/LocalBarMultiOutletControl.jsx')), false)
})

test('Menu and Product Wizard retain local catalogue and recovery boundaries', () => {
  assert.match(hposMenu, /window\.api\.barLocal\.readHposMenu\('menu'\)/)
  assert.match(hposMenu, /setRecipeMenuItemIds\(new Set\(recipes/)
  assert.match(hposMenu, /sendLocalMenuCommand\(\x60archive:/)
  assert.match(hposMenu, /catalogue\.availability\.set/)
  assert.match(hposMenu, /retryOperation\(localModifierPending\.operationId\)/)
  assert.match(hposWizard, /readHposMenu\(['"]menu['"]\)/)
  assert.match(hposWizard, /window\.api\.barLocal\.saveHposBarProduct/)
  assert.match(hposWizard, /window\.api\.barLocal\.retryHposBarProduct/)
  assert.match(hposAdapter, /catalogue\.bar_product\.save/)
  assert.match(hposAdapter, /runtime\.retryOperation\(operationId\)/)
  assert.doesNotMatch(hposAdapter, /window\.api\.(?:pos|inventory)\./)
})

test('Stock routes local writes through the command bridge and retains recovery', () => {
  assert.match(hposStock, /createLocalHposStockApi\(window\.api\??\.barLocal/)
  for (const command of ['stock.batch.record','catalogue.stock_item.save','stock.waste']) assert.ok(stockAdapter.includes("command('" + command + "'"))
  assert.match(hposStock, /getOpenIntents\??\.\(\)/)
  assert.match(hposStock, /retryOperation\(pendingStockAction\.operationId\)/)
  assert.doesNotMatch(stockAdapter, /window\.api\.(?:pos|inventory|sync)\b/)
})

test('the original Till is connected to the authenticated local command bridge and stable shift recovery', () => {
  const till = read('src/renderer/src/components/hospitality-pos/bar-local/nativeTillApi.js')
  assert.match(shell, /<Route path="hpos\/pos" element=\{<HposTerminal \/>\}/)
  assert.match(read('src/renderer/src/components/hospitality-pos/HposTerminal.jsx'), /createLocalHposTillApi\(window\.api\.barLocal/)
  assert.match(till, /command: 'sale\.commit'/)
  assert.match(till, /bridge\.retryOperation\(pending\.operation_id\)/)
  assert.match(till, /command: 'shift\.open'/)
  assert.doesNotMatch(till, /window\.api\.(?:pos|inventory|sync)\b/)
})

test('Reports and expenses use certified local reads and stable mutations', () => {
  assert.match(hposReports, /loadCertifiedLocalSalesReport\(/)
  assert.match(hposReports, /Voiding is unavailable in this local report[\s\S]*?No change was made/)
  assert.match(hposExpenses, /loadCompleteBarList\(/)
  assert.match(hposExpenses, /'expenses\.list'/)
  assert.match(hposExpenses, /submitLocalExpense\(/)
  assert.match(hposExpenses, /window\.api\.barLocal\.command\(intent\)/)
  const api = read('src/renderer/src/components/hospitality-pos/bar-local/hposExpenseApi.js')
  assert.match(api, /persistIntent\(storage, PENDING_KEY, intent\)/)
  assert.match(api, /saved\.operation_id/)
})

test('Customers use scoped reads and atomic local mutations', () => {
  assert.match(hposCustomers, /window\.api\.barLocal\.query\(name, filters\), 'customers\.list'/)
  assert.match(hposCustomers, /Outstanding credit/)
  assert.match(hposCustomers, /window\.api\.barLocal\.command\(intent\)/)
  assert.match(hposCustomers, /saved submission|saved operation ID|original customer details and operation ID/i)
  assert.match(read('src/renderer/src/components/hospitality-pos/bar-local/hposCustomerApi.js'), /pending\.operation_id/)
})

test('authority chooser clears active identity without deleting saved cloud sessions', () => {
  assert.match(app, /setUser\(null\)/)
  assert.match(app, /workspace_choice_required/)
  const chooser = app.slice(app.indexOf("status.active_workspace === 'chooser'"), app.indexOf("status.active_workspace === 'chooser'") + 500)
  assert.doesNotMatch(chooser, /localStorage\.removeItem/)
})

test('Manage PIN and local recovery remain capability gated', () => {
  assert.match(layout, /verifyManagerPin/)
  assert.match(layout, /localAuthority/)
  assert.match(layout, /isManageUnlocked/)
  assert.match(layout, /HPOS_LOCAL_RECOVERY_ROUTE/)
  assert.match(layout, /canAccessCapability\(access, 'backup\.manage'\)/)
  assert.match(nav, /canManageBackups/)
  assert.match(nav, /localAuthority \? HPOS_LOCAL_RECOVERY_ROUTE/)
  assert.match(read('services/bar-local/src/app.ts'), /manager-pin\/verify/)
  assert.match(read('src/main/bar-local/client.js'), /verifyManagerPin\(request\)/)
})

test('Manage keeps local entitlement and capability checks', () => {
  assert.match(layout, /<span>Manage<\/span>/)
  assert.match(manageHub, /canAccessCapability/)
  assert.match(manageHub, /localAuthority/)
  assert.match(manageHub, /enterprise_addons/)
  assert.match(shell, /function LocalBarAddonGate/)
})

test('replacement local Bar workspace page source is removed from the restored original app', () => {
  assert.equal(existsSync(join(root, 'src/renderer/src/components/hospitality-pos/BarLocalWorkspace.jsx')), false)
  assert.doesNotMatch(shell, /BarLocalWorkspace/)
  assert.doesNotMatch(app, /BarLocalWorkspace/)
})

test('My Shift uses scoped reads and atomic start and shared drawer commands', () => {
  assert.match(shell, /<Route path="hpos\/my-shift" element=\{<HposMyShift localAuthority \/>/)
  assert.match(hposMyShift, /createLocalHposMyShiftApi\(window\.api\.barLocal/)
  assert.match(hposMyShift, /localShiftApi\.readMine\(\)/)
  assert.match(hposMyShift, /localShiftApi\.openShift\(/)
  assert.match(myShiftAdapter, /bridge\.command\(\{ command: 'shift\.open'/)
  assert.match(myShiftAdapter, /bridge\.query\('cashup\.mine'/)
  assert.match(hposMyShift, /getServingPrincipal/)
  assert.match(hposSharedShiftClose, /createLocalHposDrawerApi/)
  assert.match(hposSharedShiftClose, /handoverShift/)
  assert.match(hposDrawerMovements, /openDrawer\(/)
  assert.match(hposDrawerMovements, /recordMovement\(/)
  assert.match(hposDrawerClose, /submitCount\(/)
  assert.match(hposDrawerClose, /reviewCount\(/)
})

test('Team uses local attendance reads and commands', () => {
  assert.match(hposTeam, /localAttendance\.api\.clockIn\(/)
  assert.match(hposTeam, /localAttendance\.api\.clockOut\(/)
  assert.match(teamAdapter, /bridge\.query\('staff\.list'/)
  assert.match(teamAdapter, /bridge\.query\('workforce\.attendance\.current'/)
})

test('My Sales reads scoped receipts and uses local corrections', () => {
  assert.match(hposMySales, /createLocalHposMySalesApi/)
  assert.match(mySalesAdapter, /'sales\.mine'/)
  assert.match(mySalesAdapter, /actor_staff_id/)
  assert.match(hposMySales, /localAuthority/)
})

test('local Bar gates add-ons and uses local workflows for supported workspaces', () => {
  const route = (path) => shell.split(/\r?\n/).find(line => line.includes('<Route path="' + path + '"')) || ''
  for (const path of ['restaurant/team-workspace','restaurant/finance-close']) assert.match(route(path), /LocalBarAddonGate addonKey="bar_accounting_workforce"/)
  for (const path of ['restaurant/menu-production','restaurant/recipes','restaurant/purchasing','restaurant/inventory']) assert.match(route(path), /LocalBarAddonGate addonKey="bar_stock_purchasing_pro"/)
  assert.match(route('hpos/kitchen'), /LocalBarRouteUnavailable/)
  assert.match(route('hpos/service'), /LocalBarRouteUnavailable/)
  assert.match(read('src/renderer/src/components/restaurant/barLocalRecipesApi.js'), /catalogue\.recipe\.set/)
  assert.match(read('src/renderer/src/components/restaurant/barLocalPurchasingApi.js'), /requestApprovalForCommand/)
})

test('Staff and accounting pages retain local permission and command boundaries', () => {
  const staff = read('src/renderer/src/components/Staff.jsx')
  const staffApi = read('src/renderer/src/components/hospitality-pos/bar-local/hposStaffLocalApi.js')
  assert.match(staff, /localAuthority/)
  assert.match(staffApi, /command: 'staff\.create'/)
  const accountingApi = read('src/renderer/src/components/restaurant-accounting/barLocalAccountingApi.js')
  assert.match(accountingApi, /accounting\.account\.upsert/)
  assert.match(accountingApi, /accounting\.journal\.post/)
  const ledgerApi = read('src/renderer/src/components/restaurant-accounting/barLocalGeneralLedgerApi.js')
  assert.match(ledgerApi, /accounting\.journal_entries/)
  assert.match(ledgerApi, /accounting\.trial_balance/)
  for (const page of ['RestaurantPayroll','RestaurantBalanceSheet','RestaurantBudgets','RestaurantTaxReturns','RestaurantBankReconciliation']) {
    assert.match(read('src/renderer/src/components/restaurant-accounting/' + page + '.jsx'), /localAuthority|LocalBar/)
  }
})

test('Control uses local checklist and incident commands with honest unavailable alerts', () => {
  assert.match(hposControl, /localControlApi\.listChecklists\(\)/)
  assert.match(hposControl, /localControlApi\.setChecklistItem\(/)
  assert.match(hposControl, /localControlApi\.startChecklist\(/)
  assert.match(hposControl, /localApi\.resolveIncident\(/)
  for (const command of ['control.checklist.start','control.checklist.item.set','control.incident.log','control.incident.resolve']) assert.ok(controlAdapter.includes("'" + command + "'"))
  assert.match(controlAdapter, /retryOperation\(operation\.operation_id\)/)
  assert.match(hposControl, /Exception alerts are not generated on this Bar/)
})

test('Control recovery uses only fixed Bar-local IPC methods', () => {
  for (const name of ['getControlRecovery','setControlRecovery','clearControlRecovery']) {
    assert.match(preload, new RegExp(name + ':.*invoke\\(\\x27barLocal:' + name + '\\x27'))
    assert.ok(runtime.includes("ipcMain.handle('barLocal:" + name + "'"))
  }
})

test('F37: payroll_view navigation derives from accounting.manage without widening screen/API access', () => {
  const payrollPage = read('src/renderer/src/components/restaurant-accounting/RestaurantPayroll.jsx')
  const registry = read('packages/bar-contracts/src/registry.ts')
  // Navigation catalogues Payroll under the hosted payroll_view name.
  assert.match(layout, /route: '\/restaurant\/payroll', label: 'Payroll'[^}]*capability: 'accounting\.payroll_view'/)
  // The shell derives that name from the server-issued capability list only:
  // a payroll_view-only actor sees the entry, and so does a manage-only
  // actor (the local authority only ever issues accounting.manage).
  assert.match(shell, /capabilities\['accounting\.payroll_view'\] = capabilityNames\.includes\('accounting\.payroll_view'\)\s*\|\|\s*capabilityNames\.includes\('accounting\.manage'\)/)
  // No widening in the other direction: the shell never derives
  // accounting.manage itself, so payroll_view alone grants no screen/API access.
  assert.doesNotMatch(shell, /capabilities\['accounting\.manage'\] =/)
  // The local payroll screen still requires accounting.manage and loads
  // nothing without it (denial happens before any payroll query).
  assert.match(payrollPage, /const canManage=canAccessCapability\(access,'accounting\.manage'\)/)
  assert.match(payrollPage, /if\(!canManage\)\{setLoadState\('denied'\);setError\('Local payroll requires the authenticated accounting\.manage capability\. No payroll records were loaded\.'\);return null\}/)
  // Registry payroll reads and writes still require ACCOUNTING_MANAGE — the
  // hosted payroll_view name appears in no local payroll capability.
  for (const name of [
    'accounting.payroll.workspace', 'accounting.payroll.detail', 'accounting.payroll.roster',
    'accounting.payroll.roster.snapshot', 'accounting.payroll_run.create', 'accounting.payroll_run.finalise',
    'accounting.payroll.run.calculate'
  ]) {
    const line = registry.split(/\r?\n/).find((value) => value.includes(`'${name}':`)) || ''
    assert.match(line, /capability: CAPABILITIES\.ACCOUNTING_MANAGE/, `${name} must require accounting.manage`)
    assert.doesNotMatch(line, /payroll_view/, `${name} must not accept payroll_view`)
  }
  // The route stays behind the add-on gate and renders the guarded screen.
  assert.match(shell, /<Route path="restaurant\/payroll" element=\{<LocalBarAddonGate addonKey="bar_accounting_workforce"><RestaurantPayroll \/>/)
})

test('Additional local workspace and accounting authority contracts remain connected', () => {
  assert.match(shell, /<Route path="hpos\/business-control" element=\{<Navigate to="\/hpos\/control" replace \/>\}/)
  assert.match(shell, /<Route path="restaurant\/team-workspace" element=\{<LocalBarAddonGate addonKey="bar_accounting_workforce"><RestaurantWorkspace workspace="team" defaultTab="roster" enabledTabs=\{\['roster', 'performance', 'tips'\]\} \/><\/LocalBarAddonGate>\}/)
  const rosterPage = read('src/renderer/src/components/restaurant/BarWorkforceSchedule.jsx')
  assert.match(rosterPage, /createBarLocalWorkforceScheduleApi\(window\.api\?\.barLocal/)
  assert.match(rosterPage, /localApi\.schedule\(window\.localStorage/)
  assert.match(rosterPage, /localApi\.cancel\(window\.localStorage/)
  assert.match(read('src/renderer/src/components/restaurant/barLocalWorkforceScheduleApi.js'), /workforce\.shift\.schedule/)
  assert.match(shell, /<Route path="restaurant\/menu-production" element=\{<LocalBarAddonGate addonKey="bar_stock_purchasing_pro"><RestaurantWorkspace workspace="menu" defaultTab="menu" enabledTabs=\{\['menu', 'recipes'\]\} \/><\/LocalBarAddonGate>\}/)
  assert.match(shell, /<Route path="restaurant\/recipes" element=\{<LocalBarAddonGate addonKey="bar_stock_purchasing_pro"><RestaurantWorkspace workspace="menu" defaultTab="recipes" enabledTabs=\{\['recipes'\]\} \/><\/LocalBarAddonGate>\}/)
  assert.match(shell, /<Route path="restaurant\/finance-close" element=\{<LocalBarAddonGate addonKey="bar_accounting_workforce"><RestaurantWorkspace workspace="finance" defaultTab="cashups" enabledTabs=\{\['cashups', 'sales', 'expenses', 'tips'\]\} \/><\/LocalBarAddonGate>\}/)
  assert.match(read('src/renderer/src/components/hospitality-pos/HposReports.jsx'), /loadCertifiedLocalSalesReport\([\s\S]*?barLocal\.query[\s\S]*?'sales\.list'|loadCertifiedLocalSalesReport/)
  assert.match(read('src/renderer/src/components/hospitality-pos/HposExpenses.jsx'), /submitLocalExpense/)
  const recipes = read('src/renderer/src/components/restaurant/RestaurantRecipes.jsx')
  assert.match(recipes, /createBarLocalRecipesApi\(window\.api\?\.barLocal/)
  assert.match(recipes, /if \(localAuthority\) \{[\s\S]*api\.save\(window\.localStorage, localPayload\)/)
  assert.match(read('src/renderer/src/components/restaurant/barLocalRecipesApi.js'), /command: 'catalogue\.recipe\.set'/)
  assert.match(shell, /<Route path="restaurant\/purchasing" element=\{<LocalBarAddonGate addonKey="bar_stock_purchasing_pro"><RestaurantPurchasing \/><\/LocalBarAddonGate>\}/)
  const purchasingPage = read('src/renderer/src/components/restaurant/RestaurantPurchasing.jsx')
  assert.match(purchasingPage, /createBarLocalPurchasingApi\(window\.api\?\.barLocal/)
  assert.match(purchasingPage, /api\.createPurchaseOrder\(window\.localStorage/)
  assert.match(read('src/renderer/src/components/restaurant/barLocalPurchasingApi.js'), /requestApprovalForCommand\(\{ command, payload, pin: options\.pin, operation_id \}\)/)
  assert.match(shell, /<Route path="restaurant\/inventory" element=\{<LocalBarAddonGate addonKey="bar_stock_purchasing_pro"><RestaurantWorkspace workspace="stock" defaultTab="stock" enabledTabs=\{\['stock', 'purchasing', 'suggestions', 'lots'\]\} \/><\/LocalBarAddonGate>\}/)
  assert.match(shell, /<Route path="restaurant\/purchasing" element=\{<LocalBarAddonGate addonKey="bar_stock_purchasing_pro"><RestaurantPurchasing \/><\/LocalBarAddonGate>\}/)
  assert.match(shell, /<Route path="restaurant\/lots-expiry" element=\{<Navigate to="\/restaurant\/inventory\?tab=lots" replace \/>\}/)
  assert.match(read('src/renderer/src/components/restaurant/RestaurantInventoryLots.jsx'), /getLotExpirySnapshot\(horizon\)/)
  assert.match(read('src/renderer/src/components/restaurant/RestaurantInventoryLots.jsx'), /writeOffLot\(window\.localStorage/)
  assert.match(shell, /<Route path="restaurant\/purchase-suggestions" element=\{<LocalBarAddonGate addonKey="bar_stock_purchasing_pro"><RestaurantPurchaseSuggestions \/><\/LocalBarAddonGate>\}/)
  const suggestions = read('src/renderer/src/components/restaurant/RestaurantPurchaseSuggestions.jsx')
  assert.match(suggestions, /getPurchaseSuggestionsSnapshot\(\)/)
  assert.match(purchasingPage, /getPurchasingSnapshot\(\)/)
})

test('Accounting workflows retain local command and permission boundaries', () => {
  const staff = read('src/renderer/src/components/Staff.jsx')
  const staffApi = read('src/renderer/src/components/hospitality-pos/bar-local/hposStaffLocalApi.js')
  const accounting = read('src/renderer/src/components/restaurant-accounting/RestaurantChartOfAccounts.jsx')
  const accountingApi = read('src/renderer/src/components/restaurant-accounting/barLocalAccountingApi.js')
  const generalLedger = read('src/renderer/src/components/restaurant-accounting/RestaurantGeneralLedger.jsx')
  const ledgerApi = read('src/renderer/src/components/restaurant-accounting/barLocalGeneralLedgerApi.js')
  assert.match(shell, /<Route path="staff" element=\{<Staff \/>\}/)
  assert.match(staffApi, /command: 'staff\.create'/)
  assert.match(staff, /canManageThisStaff && !localAuthority/)
  assert.match(accounting, /localApi\.list\(true\)/)
  assert.match(accounting, /localApi\.postOpening/)
  assert.match(accountingApi, /accounting\.account\.upsert/)
  assert.match(accountingApi, /accounting\.journal\.post/)
  assert.match(ledgerApi, /bridge\.query\('accounting\.journal_entries'/)
  const apApi = read('src/renderer/src/components/restaurant-accounting/barLocalAccountsPayableApi.js')
  const apPage = read('src/renderer/src/components/restaurant-accounting/RestaurantAccountsPayable.jsx')
  assert.match(apApi, /business_id !== scope\.business_id/)
  assert.match(apApi, /watermark !== suppliers\.watermark/)
  assert.match(apPage, /createBarLocalAccountsPayableApi/)
  assert.match(ledgerApi, /bridge\.query\('accounting\.trial_balance'/)
  const payrollRouteStart = shell.indexOf('<Route path="restaurant/payroll"')
  const payrollRouteEnd = shell.indexOf('</Route>', payrollRouteStart)
  assert.match(shell.slice(payrollRouteStart, payrollRouteEnd), /<RestaurantPayroll \/>/)
  const payrollPage = read('src/renderer/src/components/restaurant-accounting/RestaurantPayroll.jsx')
  const payrollApi = read('src/renderer/src/components/restaurant-accounting/barLocalPayrollApi.js')
  assert.match(payrollPage, /user\?\.localAuthority===true\|\|settings\?\.authority_mode==='bar_local'/)
  assert.match(payrollPage, /createBarLocalPayrollApi/)
  assert.match(payrollApi, /accounting\.payroll_run\.finalise/)
  assert.match(payrollApi, /retryOperation/)
  const balanceRouteStart = shell.indexOf('<Route path="restaurant/balance-sheet"')
  const balanceRouteEnd = shell.indexOf('</Route>', balanceRouteStart)
  assert.match(shell.slice(balanceRouteStart, balanceRouteEnd), /<RestaurantBalanceSheet \/>/)
  const balancePage = read('src/renderer/src/components/restaurant-accounting/RestaurantBalanceSheet.jsx')
  const balanceApi = read('src/renderer/src/components/restaurant-accounting/barLocalBalanceSheetApi.js')
  assert.match(balanceApi, /accounting\.journal_entries/)
  const budgetRouteStart = shell.indexOf('<Route path="restaurant/budgets"')
  const budgetRouteEnd = shell.indexOf('</Route>', budgetRouteStart)
  assert.match(shell.slice(budgetRouteStart, budgetRouteEnd), /<RestaurantBudgets \/>/)
  const budgetPage = read('src/renderer/src/components/restaurant-accounting/RestaurantBudgets.jsx')
  const budgetApi = read('src/renderer/src/components/restaurant-accounting/barLocalBudgetsApi.js')
  assert.match(budgetPage, /user\?\.localAuthority===true\?<LocalBarBudgets/)
  assert.match(budgetApi, /accounting\.budget\.upsert/)
  assert.match(budgetApi, /snapshot_watermark/)
  const taxRouteStart = shell.indexOf('<Route path="restaurant/tax-returns"')
  const taxRouteEnd = shell.indexOf('</Route>', taxRouteStart)
  assert.match(shell.slice(taxRouteStart, taxRouteEnd), /<RestaurantTaxReturns \/>/)
  const taxPage = read('src/renderer/src/components/restaurant-accounting/RestaurantTaxReturns.jsx')
  const taxApi = read('src/renderer/src/components/restaurant-accounting/barLocalTaxReturnsApi.js')
  assert.match(taxPage, /user\?\.localAuthority===true\?<LocalBarTaxReturns/)
  assert.match(taxPage, /or submit a return/)
  assert.match(taxApi, /accounting\.tax_return\.prepare/)
  const bankRouteStart = shell.indexOf('<Route path="restaurant/bank-reconciliation"')
  const bankRouteEnd = shell.indexOf('</Route>', bankRouteStart)
  assert.match(shell.slice(bankRouteStart, bankRouteEnd), /<RestaurantBankReconciliation \/>/)
  const bankPage = read('src/renderer/src/components/restaurant-accounting/RestaurantBankReconciliation.jsx')
  const bankApi = read('src/renderer/src/components/restaurant-accounting/barLocalBankReconciliationApi.js')
  assert.match(bankPage, /user\?\.localAuthority===true\?<LocalBarBankReconciliation/)
  assert.match(bankPage, /localAuthorityReady=\{!!localApi\}/)
  assert.match(bankApi, /list\('accounting\.journal_entries'/)
  assert.match(bankApi, /accounting\.bank\.reconcile/)
  assert.match(bankPage, /No hosted Accounting request is made/)
})
