import { readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { childProcessExitCode } from '../scripts/test-run-result.mjs'

const testsDir = dirname(fileURLToPath(import.meta.url))
export function collectBarTests(entries) {
  return entries.filter((file) => /^bar-.*\.test\.mjs$/.test(file)).sort()
}

// Bound both Windows command length and simultaneous browser/test processes.
// Shards run sequentially and every file remains in the required gate.
export const BAR_TEST_SHARD_SIZE = 16
const requestedWorkers = process.env.BAR_TEST_WORKERS || '4'
if (!/^[1-4]$/.test(requestedWorkers)) throw new Error('BAR_TEST_WORKERS must be an integer from 1 to 4.')
export const BAR_TEST_WORKERS = Number(requestedWorkers)
export function createBarTestShards(files) {
  const shards = []
  for (let offset = 0; offset < files.length; offset += BAR_TEST_SHARD_SIZE) {
    shards.push(files.slice(offset, offset + BAR_TEST_SHARD_SIZE))
  }
  return shards
}
// Unit suites under tests/bar-local/ that test:bar historically missed
// (independent audit 2026-12-14: orphaned tab-quote-validator + bar-recovery-*).
// Kept explicit so DB-backed suites under tests/bar-local/ stay with the
// isolated runner instead of being pulled into this fast unit suite.
export const BAR_LOCAL_SUITE_FILES = [
  'command-central-work-list-identity.test.mjs',
  'bar-local/bar-app-archive-inventory.test.mjs',
  'command-central-scoped-support.test.mjs',
  'command-central-support-evidence-read.test.mjs',
  'command-central-search-scope.test.mjs',
  'command-central-company-lifecycle-intent.test.mjs',
  'bar-local/basket-edits.test.mjs',
  'bar-local/business-date.test.mjs',
  'bar-local/hpos-setup-readiness.test.mjs',
  'bar-local/market-profiles.test.mjs',
  'bar-local/market-profile-validation.test.mjs',
  'bar-local/daily-briefing.test.mjs',
  'bar-local/daily-profit-briefing.test.mjs',
  'bar-local/daily-expense-briefing.test.mjs',
  'bar-local/daily-briefing-store.test.mjs',
  'bar-local/briefing-parity.test.mjs',
  'bar-local/briefing-publish-contract.test.mjs',
  'bar-local/next36-journal-guard-contract.test.mjs',
  'bar-local/published-briefing-intent.test.mjs',
  'bar-local/today-accounting-checks.test.mjs',
  'bar-local/bar-recovery-owner-guidance.test.mjs',
  'bar-local/owner-addon-preferences.test.mjs',
  'bar-local/installer-resume-guard.test.mjs',
  'bar-local/diagnostic-output.test.mjs',
  'bar-local/guide-archive-proof.test.mjs',
  'bar-local/desktop-update-completion.test.mjs',
  'bar-local/account-deactivation-confirmation.test.mjs',
  'bar-local/ap-confirmed-operation.test.mjs',
  'bar-local/ap-invoice-comparison.test.mjs',
  'bar-local/command-central-network-boundary.test.mjs',
  'bar-local/connectivity-network-boundary.test.mjs',
  'bar-local/terminal-local-network.test.mjs',
  'bar-local/renderer-network-guard.test.mjs',
  'bar-local/manage-pin-rendered.test.mjs',
  'bar-local/catalogue-price-history.test.mjs',
  'bar-local/device-pending-state.test.mjs',
  'bar-local/device-diagnostics.test.mjs',
  'bar-local/shared-till-lock-rendered.test.mjs',
  'bar-local/device-settings-rendered.test.mjs',
  'bar-local/receipt-email-identity.test.mjs',
  'bar-local/session-staff-identity.test.mjs',
  'bar-local/serving-session-view.test.mjs',
  'bar-local/settings-addon-receipt.test.mjs',
  'bar-local/recovery-navigation.test.mjs',
  'bar-local/reviewed-replenishment-draft.test.mjs',
  'bar-local/replenishment-preview-rendered.test.mjs',
  'bar-local/staff-clock-in-self.test.mjs',
  'bar-local/paid-basic-shift-readback-rendered.test.mjs',
  'bar-local/till-staff-roster.test.mjs',
  'bar-local/till-readiness.test.mjs',
  'bar-local/today-overview.test.mjs',
  'bar-local/today-overview-rendered.test.mjs',
  'bar-local/catalogue-price-tools-rendered.test.mjs',
  'bar-local/sell-compact-controls-rendered.test.mjs',
  'bar-local/renderer-network-electron.test.mjs',
  'bar-local/dec21-next12-reports-certified.test.mjs',
  'bar-local/sales-suggestions.test.mjs',
  'bar-local/stock-planning.test.mjs',
  'bar-local/daily-count-shortlist.test.mjs',
  'bar-local/supplier-lead-time-evidence.test.mjs',
  'bar-local/preferred-supplier-review.test.mjs',
  'bar-local/stock-expiry-exposure.test.mjs',
  'bar-local/stock-movement-review.test.mjs',
  'bar-local/local-slow-mover-review.test.mjs',
  'bar-local/slow-mover-rendered.test.mjs',
  'bar-local/daily-count-remount-rendered.test.mjs',
  'bar-local/daily-count-rendered.test.mjs',
  'bar-local/stock-planning-review.test.mjs',
  'bar-local/trading-calendar-rendered.test.mjs',
  'bar-local/stock-planning-source.test.mjs',
  'bar-local/product-margin.test.mjs',
  'bar-local/product-catalogue-assist.test.mjs',
  'bar-local/catalogue-purchase-review.test.mjs',
  'bar-local/catalogue-slow-mover-review.test.mjs',
  'bar-local/public-recovery-boundary.test.mjs',
  'bar-local/ledger-reconciliation.test.mjs',
  'bar-local/intent-persistence-audit.test.mjs',
  'bar-local/notice-center-retry-classification.test.mjs',
  'bar-local/notice-center-typed-store.test.mjs',
  'bar-local/work-action.test.mjs',
  'bar-local/repeat-round.test.mjs',
  'bar-local/product-search-index.test.mjs',
  'bar-local/tab-quote-validator.test.mjs',
  'bar-local/bar-recovery-audit.test.mjs',
  'bar-local/bar-recovery-protection.test.mjs',
  'bar-local/bar-recovery-rs05-rs06-rs07.test.mjs',
  'bar-local/bar-recovery-rs15-grant-version.test.mjs',
  'bar-local/system-health-issues.test.mjs',
  'bar-local/signed-out-diagnostic-allowlist.test.mjs',
  'bar-local/recovery-drill-target.test.mjs',
  'bar-local/bank-statement-parser.test.mjs',
  'bar-local/bar-local-bank-reconciliation-api.test.mjs',
  'bar-local/bar-recovery-key-check.test.mjs',
  'bar-local/bar-recovery-incident.test.mjs',
  'bar-local/notice-center.test.mjs',
  'bar-local/terminal-dispatch-journal.test.mjs',
  'bar-local/product-template-scan-recovery.test.mjs',
  'bar-local/today-tasks.test.mjs',
  'bar-local/manual-journal-drafts-contract.test.mjs',
  'bar-local/electron-runtime.test.mjs',
  'bar-local/desktop-release-transport.test.mjs',
  'bar-local/build-compatibility.test.mjs',
  'bar-local/desktop-update-trust-bundle.test.mjs',
  'bar-local/sqlite-runtime.test.mjs',
  'bar-local/chooser-storage-context.test.mjs',
  'bar-local/new-bar-registration.test.mjs',
  'bar-local/secure-lan-setup.test.mjs',
  'bar-local/entitlement-delivery-coordinator.test.mjs',
  'bar-local/training-relaunch.test.mjs',
  'bar-local/training-resume.test.mjs',
  'bar-local/partial-return-allocation.test.mjs',
  'bar-local/replenishment-plan.test.mjs',
  'bar-local/cloud-sync-licence-crash-retry.test.mjs',
  'manager-pwa-bar-owner-request.test.mjs',
  'bar-local/cloud-sync-licence-worker.test.mjs',
  'bar-local/cloud-sync-licence-enrollment.test.mjs',
  'bar-local/serving-principal-r04.test.mjs',
  'bar-local/mixed-client-parity-r04-r08.test.mjs',
  'bar-local/reports-sales-certified.test.mjs',
  'bar-local/phase1-route-regressions.test.mjs',
  'restaurant-accounting-prompt-dialog.test.mjs'
]
export function runBarSuite({ files = [...collectBarTests(readdirSync(testsDir)), ...BAR_LOCAL_SUITE_FILES], run = spawnSync, log = console } = {}) {
  if (files.length === 0) {
    log.error('No Bar regression tests found.')
    return 1
  }
  // NEXT-01 gate: duplicate script keys or missing registered suites fail
  // the run before any test executes.
  const inventory = run(process.execPath, [join(testsDir, '..', 'scripts/check-test-inventory.mjs')], { cwd: join(testsDir, '..'), stdio: 'inherit', shell: false })
  if (childProcessExitCode(inventory) !== 0) {
    log.error('Test inventory check failed.')
    return 1
  }
  const shards = createBarTestShards(files)
  const failures = []
  log.log(`Running ${files.length} Bar regression files in ${shards.length} sequential shards with at most ${BAR_TEST_WORKERS} workers.`)
  for (const [index, shard] of shards.entries()) {
    log.log(`Bar regression shard ${index + 1}/${shards.length} (${shard.length} files).`)
    const result = run(process.execPath, ['--test', `--test-concurrency=${BAR_TEST_WORKERS}`, ...shard.map(file => join(testsDir, file))], {
      cwd: join(testsDir, '..'), stdio: 'inherit', shell: false
    })
    if (result.error) log.error(result.error.message)
    const code = childProcessExitCode(result)
    if (code !== 0) failures.push({ shard: index + 1, code })
  }
  if (failures.length) {
    log.error(`Bar regression gate failed: ${failures.map(({ shard, code }) => `shard ${shard} (exit ${code})`).join(', ')}`)
    return failures[0].code
  }
  log.log(`Bar regression gate passed (${files.length} files, ${shards.length} shards).`)
  return 0
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = runBarSuite()
}
