$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$crosswalk = @(Import-Csv (Join-Path $PSScriptRoot 'source-crosswalk.csv'))
$masterPath = ($crosswalk[0].MasterStep -split '#')[0]
$master = Get-Content -LiteralPath $masterPath -Raw
$chapter = $master.Substring($master.IndexOf('### NEXT-01'))
$chapter = $chapter.Substring(0, $chapter.IndexOf('<a id="dec20-ledger-1">'))
$sections = [regex]::Matches($chapter, '(?ms)^### (NEXT-(\d\d)) · ([^\r\n]+)(.*?)(?=^### NEXT-|\z)')
if ($sections.Count -ne 38) { throw 'Expected 38 master steps.' }

# The next proof is an acceptance task, independent of the source-card counts.
$nextProof = @(
  'Pin a candidate and verify the complete clean gate inventory.',
  'Run the connected and disconnected 25-hour process-level egress soak.',
  'Qualify clean Windows install and predecessor upgrade on an isolated machine.',
  'Observe fresh owner setup through Ready to Trade and resume after interruption.',
  'Verify field, read and uncertain-write recovery in an independent installed session.',
  'Verify retained drafts and original-operation recovery after process termination.',
  'Run shared-drawer and personal-bank operator handover on two installed tills.',
  'Complete first product, sale, tab and receipt on both isolated installed tills.',
  'Qualify actual terminal ambiguity and physical receipt printing.',
  'Reconcile refund, void and expiry effects across independent concurrent tills.',
  'Observe blind cash-up, handover and discrepancy review with distinct actors.',
  'Verify report and display routes with installed roles and physical displays.',
  'Verify staged owner registration and licence acknowledgement through Cloud Sync.',
  'Verify controlled Sync receipt and matching desktop and phone snapshots.',
  'Qualify installed crash, replacement and rollback on an independent machine.',
  'Run the independent complete day, signed installer and approved offline guides.',
  'Exercise all entitled add-ons, owner switches and revocation across two tills.',
  'Verify full staff, support and recovery navigation in installed roles.',
  'Reconcile journals, statements and close against independent source records.',
  'Verify independent payable approval, posting and lost-reply recovery.',
  'Verify bank import, matching and independent posting against a complete statement.',
  'Qualify tax, budget and recurring expense review through independent approval.',
  'Verify blind count evidence and approval under concurrent stock movement.',
  'Verify purchasing, partial delivery and returned lot reconciliation.',
  'Reconcile recipe and batch cost and loss reports against complete source records.',
  'Qualify payroll source changes, independent approval and correction recovery.',
  'Verify a separate physical copy and isolated restoration on a replacement machine.',
  'Exercise Command Central deep links and role changes on scoped records.',
  'Verify support case history, durable intent and independent receipt.',
  'Verify staged grant, renewal, pricing and billing receipts; protected local renewal drafts are not hosted invoices.',
  'Verify authorized communication, device, release and reset receipts in a safe staging environment.',
  'Observe scanner, bounded basket undo, repeat and mixed-tender recovery with physical peripherals.',
  'Verify catalogue cleanup, independent bulk approval and prospective reversal; future scheduling requires a durable activation contract.',
  'Verify cold, returned, stale and disconnected sales suggestions in an independent session with complete historical coverage.',
  'Verify complete trading-day and stockout evidence, supplier lead times and independent count-job and movement review.',
  'Verify product-level posted cost attribution, expense publication and identical authorized phone snapshots.',
  'Verify cross-installation incident coverage, recurrence and supported-version policy with authorized evidence.',
  'Complete independent usability, locale, hardware, performance and approved guide qualification.'
)
if ($nextProof.Count -ne 38) { throw 'Expected 38 acceptance tasks.' }
$result = foreach ($section in $sections) {
  $number = [int]$section.Groups[2].Value
  $step = $section.Groups[1].Value
  $linked = @([regex]::Matches($section.Groups[4].Value, '(?i)\]\(#next-([a-z]+\d+)\)') | ForEach-Object { $_.Groups[1].Value.ToUpperInvariant() })
  $assigned = @($crosswalk | Where-Object Next -eq $step | ForEach-Object SourceId)
  # New work reuses earlier cards without a separate required-card link.
  if ($step -eq 'NEXT-34') { $linked += @('W05','W03','W07','W02','W10') }
  if ($step -eq 'NEXT-37') { $linked += @('CC07','CC08','CC10','CC12','CC15') }
  $ids = @($assigned + $linked | Sort-Object -Unique)
  if ($ids.Count -eq 0) { throw "No source references for $step" }
  foreach ($id in $ids) { if ($id -notin $crosswalk.SourceId) { throw "Unknown source $id in $step" } }
  [pscustomobject]@{
    Step = $step
    Title = $section.Groups[3].Value.Trim()
    Gate = $(if ($number -le 16) { 'Client readiness' } elseif ($number -le 31) { 'Feature completion' } else { 'Everyday experience' })
    Status = 'Partial'
    SourceIds = $($ids -join ';')
    Evidence = $(switch ($step) {
      'NEXT-30' { 'source-crosswalk.csv; tests/bar-command-central-protected-renewal.test.mjs; cc30-renewal-draft-impact.md' }
      'NEXT-32' { 'source-crosswalk.csv; tests/bar-local/basket-edits.test.mjs; docs/engineering/bar-master-2026-12-22/gate-basket.log' }
      'NEXT-33' { 'source-crosswalk.csv; services/bar-local/tests/db-catalogue-price-reversal.test.mjs; docs/engineering/bar-master-2026-12-22/db-catalogue-price-reversal.log' }
      'NEXT-34' { 'source-crosswalk.csv; services/bar-local/db/migrations/0289_persistent_sales_suggestions.sql; docs/engineering/bar-master-2026-12-22/db-persistent-sales-suggestions.log' }
      'NEXT-35' { 'source-crosswalk.csv; services/bar-local/db/migrations/0292_daily_count_selection_evidence.sql; services/bar-local/tests/db-daily-count-selection-evidence.test.mjs; tests/bar-local/stock-movement-review.test.mjs; services/bar-local/tests/stock-movement-review-rendered.test.mjs; docs/engineering/bar-master-2026-12-22/db-daily-count-selection-evidence.log' }
      'NEXT-36' { 'source-crosswalk.csv; tests/bar-local/daily-expense-briefing.test.mjs; tests/bar-local/daily-profit-briefing.test.mjs; tests/bar-briefing-expense-rendered.test.mjs' }
      'NEXT-37' { 'source-crosswalk.csv; tests/bar-command-central-incidents.test.mjs; src/shared/commandCentralIncidents.js; src/renderer/src/components/command-central/SupportEvidencePanel.jsx' }
      default { 'source-crosswalk.csv' }
    })
    NextProof = $nextProof[$number - 1]
  }
}
$result | Export-Csv (Join-Path $PSScriptRoot 'next-step-gates.csv') -NoTypeInformation -Encoding utf8
