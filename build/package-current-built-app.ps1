$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $root
$evidence = Join-Path $root 'docs/engineering/bar-master-2026-12-22'
$installer = Join-Path $root 'dist/hospitality-pos/Tsa-Bonno-Restaurant-Bar-POS-1.5.8-x64.exe'
if (Test-Path -LiteralPath $installer) { throw 'An installer already exists. Preserve it before rebuilding.' }
$before = Get-Content -Raw -LiteralPath (Join-Path $evidence 'installer-source-before.json') | ConvertFrom-Json
$pre = Get-Content -Raw -LiteralPath (Join-Path $evidence 'installer-source-pre-nsis.json') | ConvertFrom-Json
$old = @{}; $new = @{}
foreach ($entry in $before.entries) { $old[$entry[0]] = $entry | ConvertTo-Json -Compress }
foreach ($entry in $pre.entries) { $new[$entry[0]] = $entry | ConvertTo-Json -Compress }
$changed = @(($old.Keys + $new.Keys | Sort-Object -Unique) | Where-Object { $old[$_] -ne $new[$_] })
if ($changed.Count -ne 1 -or $changed[0] -ne 'scripts/test-bar-local-ui.mjs') {
  throw "Unexpected source changes during application build: $($changed -join ', ')"
}
& node scripts/stage-bar-local-server.mjs --verify-only
if ($LASTEXITCODE -ne 0) { throw 'Local service stage verification failed.' }
$currentRaw = & node scripts/bar-master-candidate-fingerprint.mjs
if ($LASTEXITCODE -ne 0) { throw 'Unable to fingerprint source.' }
$currentSnapshot = $currentRaw | ConvertFrom-Json
$current = $currentSnapshot.fingerprint
$currentEntries = @{}
foreach ($entry in $currentSnapshot.entries) { $currentEntries[$entry[0]] = $entry | ConvertTo-Json -Compress }
$allChanged = @(($old.Keys + $currentEntries.Keys | Sort-Object -Unique) | Where-Object { $old[$_] -ne $currentEntries[$_] })
$allowed = @('scripts/test-bar-local-ui.mjs','services/bar-local/tests/daily-briefing-rendered.test.mjs')
if (@($allChanged | Where-Object { $_ -notin $allowed }).Count -or $allChanged.Count -ne 2) {
  throw "Unexpected changes since the application build: $($allChanged -join ', ')"
}
$currentRaw | Set-Content -LiteralPath (Join-Path $evidence 'installer-source-packaging.json')
@("Built source $($before.fingerprint)", "Pre-NSIS source $current", "Changed only test inputs: $($allChanged -join ', ')", 'These test files are outside the configured packaged files and local service stage.', 'The local service stage and migration hashes were independently verified.') |
  Set-Content -LiteralPath (Join-Path $evidence 'installer-packaging-fingerprint.txt')
$env:ELECTRON_BUILDER_CACHE = Join-Path $root 'build/electron-builder-cache'
$env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
$guard = (Resolve-Path -LiteralPath 'build/deny-builder-network.cjs').Path
$electron = (Resolve-Path -LiteralPath 'node_modules/electron/dist').Path
try {
  & node --require $guard node_modules/electron-builder/out/cli/cli.js --config apps/hospitality-pos/electron-builder.json --win nsis --x64 --publish never --config.win.signExecutable=false "--config.electronDist=$electron" 2>&1 |
    Tee-Object -FilePath (Join-Path $evidence 'installer-final-nsis.log')
  if ($LASTEXITCODE -ne 0) { throw 'NSIS packaging failed.' }
  if (-not (Test-Path -LiteralPath $installer)) { throw 'Expected versioned installer was not produced.' }
  $hash = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash
  $signature = (Get-AuthenticodeSignature -LiteralPath $installer).Status
  @("Installer $installer", "SHA-256 $hash", "Authenticode $signature", 'Unsigned local diagnostic. Approved guide gate remains failing because output/pdf is absent. Update trust is unconfigured. No publication or deployment was performed.') |
    Set-Content -LiteralPath (Join-Path $evidence 'installer-final-result.txt')
} finally {
  $afterRaw = & node scripts/bar-master-candidate-fingerprint.mjs
  $after = ($afterRaw | ConvertFrom-Json).fingerprint
  "After NSIS $after" | Add-Content -LiteralPath (Join-Path $evidence 'installer-packaging-fingerprint.txt')
  if ($after -ne $current) { Write-Warning 'Source changed during packaging. The installer is not current.' }
}
