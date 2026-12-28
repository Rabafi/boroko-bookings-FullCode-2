// Critical Bar paths must be present in the runner as well as on disk.
export const REQUIRED_BAR_DISCOVERY = [
  'bar-audit-test-gates.test.mjs',
  'bar-action-census-supplement.test.mjs',
  'bar-guide-v9-regression.test.mjs',
  'bar-guide-progress-scratch-cleanup.test.mjs',
  'bar-rendered-recovery.test.mjs',
  'bar-guides-contract.test.mjs',
  'bar-escrow-guidance.test.mjs',
  'bar-next38-card-accessibility.test.mjs',
  'bar-till-dialog-keyboard.test.mjs',
  'bar-shared-till-readiness-capture.test.mjs',
  'bar-dialog-composition-keyboard.test.mjs',
  'bar-cloud-licence-status-rendered.test.mjs',
  'bar-command-central-support-rendered.test.mjs',
  'bar-command-central-incidents.test.mjs'
]

export const REQUIRED_BAR_REGISTRATIONS = [
  'bar-local/briefing-publish-contract.test.mjs',
  'bar-local/published-briefing-intent.test.mjs',
  'bar-local/serving-principal-r04.test.mjs',
  'bar-local/shared-till-lock-rendered.test.mjs',
  'bar-local/device-diagnostics.test.mjs',
  'bar-local/settings-addon-receipt.test.mjs',
  'bar-local/staff-clock-in-self.test.mjs',
  'bar-local/till-staff-roster.test.mjs',
  'bar-local/catalogue-price-history.test.mjs',
  'bar-local/catalogue-price-tools-rendered.test.mjs',
  'bar-local/daily-count-remount-rendered.test.mjs',
  'bar-local/daily-profit-briefing.test.mjs',
  'bar-local/local-slow-mover-review.test.mjs',
  'bar-local/slow-mover-rendered.test.mjs',
  'bar-local/stock-planning.test.mjs',
  'bar-local/hpos-setup-readiness.test.mjs',
  'command-central-support-evidence-read.test.mjs',
  'command-central-search-scope.test.mjs',
  'bar-local/market-profile-validation.test.mjs',
  'bar-local/signed-out-diagnostic-allowlist.test.mjs',
  'bar-local/trading-calendar-rendered.test.mjs',
  'bar-local/manual-journal-drafts-contract.test.mjs',
  'bar-local/partial-return-allocation.test.mjs',
  'bar-local/replenishment-plan.test.mjs',
  'bar-local/cloud-sync-licence-crash-retry.test.mjs',
  'bar-local/entitlement-delivery-coordinator.test.mjs',
  'manager-pwa-bar-owner-request.test.mjs'
]

export function validateBarTestInventory({ discovered, registered, exists }) {
  const findings = [], seen = new Set()
  for (const file of [...discovered, ...registered]) {
    if (typeof file !== 'string' || !/^(?:bar-local\/)?[a-z0-9][a-z0-9-]*\.test\.mjs$/.test(file)) {
      findings.push(`unsafe suite path: ${String(file)}`)
      continue
    }
    if (seen.has(file)) findings.push(`duplicate suite: ${file}`)
    seen.add(file)
    if (!exists(file)) findings.push(`suite file missing: tests/${file}`)
  }
  for (const file of REQUIRED_BAR_DISCOVERY) {
    if (!discovered.includes(file)) findings.push(`critical suite not discovered: tests/${file}`)
  }
  for (const file of REQUIRED_BAR_REGISTRATIONS) {
    if (!registered.includes(file)) findings.push(`critical suite not registered: tests/${file}`)
  }
  return findings
}
