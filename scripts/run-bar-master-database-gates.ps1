# Exact 20 December master-plan PostgreSQL selections. Each starts a new disposable cluster.
param(
  [Parameter(Mandatory=$true)][ValidateSet('A','B','Physical')][string]$Selection,
  [ValidateSet('3','4')][string]$MinimumFreeGiB = '4'
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$selections = @{
  A = @(
    'api-entitlement-grant.test.mjs',
    'db-entitlement-upgrade.test.mjs',
    'db-licence-policy-evidence.test.mjs',
    'db-source-to-gl.test.mjs',
    'db-gl-duplicate-resolution.test.mjs',
    'db-gl-reversal.test.mjs',
    'db-approval-null-binding.test.mjs',
    'db-claim-refusal-fallthrough.test.mjs',
    'db-direct-refusal-evidence.test.mjs',
    'db-terminal-reservation.test.mjs',
    'api-terminal-intent.test.mjs',
    'api-sale-terminal-enforcement.test.mjs',
    'db-attendance-cashup-handover.test.mjs',
    'db-paired-handovers.test.mjs',
    'db-drawer-close-blockers.test.mjs',
    'db-shared-zero-float.test.mjs',
    'db-stranded-attendance-repair.test.mjs',
    'db-serving-principal-attribution.test.mjs',
    'db-reports-pagination.test.mjs',
    'db-reports-export-support.test.mjs',
    'db-bank-statement-import-evidence.test.mjs',
    'db-manual-journal-drafts.test.mjs',
    'db-accounting.test.mjs',
    'db-stock-pro-combo-sale.test.mjs',
    'db-native-stock-workflows.test.mjs',
    'db-unequal-cost-return.test.mjs',
    'db-void-tip-conservation.test.mjs',
    'db-expenses-feature-gate.test.mjs',
    'db-workforce.test.mjs',
    'db-basic-self-attendance.test.mjs',
    'db-concurrency.test.mjs',
    'api-cloud-sync.test.mjs',
    'reporting-scenarios.test.mjs',
    'api-recovery-key-check.test.mjs',
    'api-recovery-reads.test.mjs',
    'db-recovery-after-state-change.test.mjs',
    'db-migration-concurrency.test.mjs',
    'api-first-use.test.mjs',
    'api-real-clients.test.mjs',
    'api-period-close-parity.test.mjs',
    'db-remaining-tip-void.test.mjs',
    'db-runtime-privileges.test.mjs',
    'api-support-snapshot.test.mjs',
    'db-accounting-extended.test.mjs',
    'db-atomic-bar-product-save.test.mjs',
    'db-bank-packets.test.mjs',
    'db-chart-parent.test.mjs',
    'db-correction-drawer-guards.test.mjs',
    'db-inventory-credit.test.mjs',
    'db-manual-journal-workflow.test.mjs',
    'db-purchasing.test.mjs',
    'db-return-allocation-hardening.test.mjs',
    'db-daily-count-plans.test.mjs',
    'db-daily-count-selection-evidence.test.mjs',
    'db-stock-replenishment.test.mjs',
    'db-catalogue-price-reversal.test.mjs',
    'db-sales-suggestions.test.mjs',
    'db-published-daily-briefing.test.mjs'
    'db-published-briefing-accounting.test.mjs',
    'db-qualification-next36-journal-guard.test.mjs',
    'db-posted-product-profit.test.mjs',
    'db-return-product-profit.test.mjs',
    'db-trading-calendar.test.mjs',
    'trading-calendar-contract.test.mjs',
    'stock-observation-projection.test.mjs',
    'stock-observation-collector.test.mjs',
    'capability-handshake-pins.test.mjs',
    'api-capability-handshake.test.mjs'
  )
  B = @(
    'cloud-sync.test.mjs',
    'owner-receiver.test.mjs',
    'owner-briefing-delivery.test.mjs',
    'db-tab-split-merge.test.mjs',
    'db-tab-repeat.test.mjs',
    'db-tabs-cashup.test.mjs',
    'db-drawer-movements.test.mjs',
    'db-drawer-attendance-link.test.mjs',
    'db-post-close-corrections.test.mjs',
    'api-licence-winddown.test.mjs',
    'api-owner-staff-approval.test.mjs',
    'api-shift-readiness.test.mjs',
    'db-shift-readiness.test.mjs',
    'api-approval-identity.test.mjs',
    'db-licence-lock-order.test.mjs',
    'db-trading-upgrade.test.mjs'
  )
  Physical = @(
    'db-physical-recovery.test.mjs'
  )
}
$arguments = @('services/bar-local/scripts/run-isolated-db.mjs', '--minimum-free-gib', $MinimumFreeGiB)
foreach ($file in $selections[$Selection]) { $arguments += @('--test-file', $file) }
Push-Location $root
try { & node @arguments; $result = $LASTEXITCODE } finally { Pop-Location }
exit $result
