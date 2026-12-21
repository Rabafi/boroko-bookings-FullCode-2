import { readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { childProcessExitCode } from '../scripts/test-run-result.mjs'

const testsDir = dirname(fileURLToPath(import.meta.url))
export function collectBarTests(entries) {
  return entries.filter((file) => /^bar-.*\.test\.mjs$/.test(file)).sort()
}
// Unit suites under tests/bar-local/ that test:bar historically missed
// (independent audit 2026-12-14: orphaned tab-quote-validator + bar-recovery-*).
// Kept explicit so DB-backed suites under tests/bar-local/ stay with the
// isolated runner instead of being pulled into this fast unit suite.
export const BAR_LOCAL_SUITE_FILES = [
  'bar-local/tab-quote-validator.test.mjs',
  'bar-local/bar-recovery-audit.test.mjs',
  'bar-local/bar-recovery-protection.test.mjs',
  'bar-local/bar-recovery-rs05-rs06-rs07.test.mjs',
  'bar-local/bar-recovery-rs15-grant-version.test.mjs',
  'bar-local/system-health-issues.test.mjs',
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
  'bar-local/sqlite-runtime.test.mjs',
  'bar-local/chooser-storage-context.test.mjs',
  'bar-local/new-bar-registration.test.mjs',
  'bar-local/secure-lan-setup.test.mjs',
  'bar-local/entitlement-delivery-coordinator.test.mjs',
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
  log.log(`Running ${files.length} Bar regression files...`)
  const result = run(process.execPath, ['--test', ...files.map((file) => join(testsDir, file))], {
    cwd: join(testsDir, '..'),
    stdio: 'inherit',
    shell: false
  })
  if (result.error) log.error(result.error.message)
  return childProcessExitCode(result)
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = runBarSuite()
}
