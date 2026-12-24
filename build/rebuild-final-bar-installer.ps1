$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $root
$evidence = Join-Path $root 'docs/engineering/bar-master-2026-12-22'
$installer = Join-Path $root 'dist/hospitality-pos/Tsa-Bonno-Restaurant-Bar-POS-1.5.8-x64.exe'
$history = Join-Path $root 'build/installer-history'
$previous = Join-Path $history 'Tsa-Bonno-Restaurant-Bar-POS-1.5.8-x64-0ffe8c55.exe'
if (!(Test-Path -LiteralPath $installer)) { throw 'Previous candidate is missing.' }
if ((Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash -ne '0FFE8C551C9A6743503B62061EC9A4A0B9ABC8AF630509485349F8AB7D40A8D2') { throw 'Previous candidate hash differs; preserving it.' }
if (Test-Path -LiteralPath $previous) { throw 'Previous candidate archive exists; preserving it.' }
function Save-SourceSnapshot([string]$name) {
  $raw = & node scripts/bar-master-candidate-fingerprint.mjs
  if ($LASTEXITCODE -ne 0) { throw 'Source fingerprint failed.' }
  $raw | Set-Content -Encoding utf8 -LiteralPath (Join-Path $evidence "installer-rebuild-source-$name.json")
  return ($raw | ConvertFrom-Json)
}
$before = Save-SourceSnapshot 'before'
"Source before build $($before.fingerprint)"
& npm.cmd run build:hospitality-pos 2>&1 | Tee-Object -FilePath (Join-Path $evidence 'installer-rebuild-app.log')
if ($LASTEXITCODE -ne 0) { throw 'Application build failed.' }
$built = Save-SourceSnapshot 'built'
if ($built.fingerprint -ne $before.fingerprint) {
  $old = @{}; $new = @{}
  foreach ($entry in $before.entries) { $old[$entry[0]] = $entry | ConvertTo-Json -Compress }
  foreach ($entry in $built.entries) { $new[$entry[0]] = $entry | ConvertTo-Json -Compress }
  $changed = @(($old.Keys + $new.Keys | Sort-Object -Unique) | Where-Object { $old[$_] -ne $new[$_] })
  $unexpected = @($changed | Where-Object { $_ -ne 'PROJECT_STATE.md' -and $_ -notmatch '^docs/engineering/' -and $_ -notmatch '^tests/' -and $_ -notmatch '^services/bar-local/tests/' })
  if ($unexpected.Count) { throw "Product source changed during build: $($unexpected -join ', ')" }
  "Only non-product evidence or tests changed during build: $($changed -join ', ')"
}
& node scripts/stage-bar-local-server.mjs --verify-only
if ($LASTEXITCODE -ne 0) { throw 'Stage verification failed.' }
New-Item -ItemType Directory -Force -Path $history | Out-Null
Move-Item -LiteralPath $installer -Destination $previous
$env:ELECTRON_BUILDER_CACHE = Join-Path $root 'build/electron-builder-cache'
$env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
$guard = (Resolve-Path -LiteralPath 'build/deny-builder-network.cjs').Path
$electron = (Resolve-Path -LiteralPath 'node_modules/electron/dist').Path
try {
  & node --require $guard node_modules/electron-builder/out/cli/cli.js --config apps/hospitality-pos/electron-builder.json --win nsis --x64 --publish never --config.win.signExecutable=false "--config.electronDist=$electron" 2>&1 |
    Tee-Object -FilePath (Join-Path $evidence 'installer-rebuild-nsis.log')
  if ($LASTEXITCODE -ne 0) { throw 'NSIS packaging failed.' }
  if (!(Test-Path -LiteralPath $installer)) { throw 'Expected installer missing.' }
  $hash = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash
  $signature = (Get-AuthenticodeSignature -LiteralPath $installer).Status
  @("Installer $installer", "SHA-256 $hash", "Authenticode $signature", "Source built $($before.fingerprint)", "Source before NSIS $($built.fingerprint)", "Previous candidate $previous", 'Unsigned local diagnostic. Approved guide PDFs remain absent. Update trust is unconfigured. No publication or deployment was performed.') |
    Set-Content -LiteralPath (Join-Path $evidence 'installer-rebuild-result.txt')
} finally {
  $after = Save-SourceSnapshot 'after'
  "Source after NSIS $($after.fingerprint)" | Add-Content -LiteralPath (Join-Path $evidence 'installer-rebuild-result.txt')
  if ($after.fingerprint -ne $built.fingerprint) { Write-Warning 'Source changed during NSIS; compare snapshots before qualification.' }
}
