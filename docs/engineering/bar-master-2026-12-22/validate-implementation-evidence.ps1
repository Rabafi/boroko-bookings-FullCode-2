$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$cards = @(Import-Csv (Join-Path $PSScriptRoot 'source-crosswalk.csv'))
$steps = @(Import-Csv (Join-Path $PSScriptRoot 'next-step-gates.csv'))
if ($cards.Count -ne 157 -or @($cards.SourceId | Select-Object -Unique).Count -ne 157) { throw 'Source inventory mismatch.' }
if ($steps.Count -ne 38 -or @($steps.Step | Select-Object -Unique).Count -ne 38) { throw 'Step inventory mismatch.' }
foreach ($card in $cards) {
  if ($card.CurrentStatus -notin @('Partial','Blocked','Verified','Deferred')) { throw "Unexpected status for $($card.SourceId)." }
  foreach ($evidence in ($card.Evidence -split ';' | ForEach-Object { $_.Trim() } | Where-Object { $_ })) {
    if (-not (Test-Path -LiteralPath (Join-Path $root $evidence) -PathType Leaf)) { throw "Missing evidence for $($card.SourceId) at $evidence." }
  }
  if (-not $card.Remaining -and $card.CurrentStatus -ne 'Verified') { throw "Missing remaining proof for $($card.SourceId)." }
}
foreach ($step in $steps) {
  foreach ($id in ($step.SourceIds -split ';')) {
    if ($id -notin $cards.SourceId) { throw "Unknown source $id in $($step.Step)." }
  }
  if (-not $step.NextProof) { throw "Missing acceptance task for $($step.Step)." }
}
Write-Output "Validated $($steps.Count) steps and $($cards.Count) unique source cards."
$cards | Group-Object CurrentStatus | Select-Object Name,Count | Format-Table -AutoSize
