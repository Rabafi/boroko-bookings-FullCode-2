$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $root
$evidence = Join-Path $root 'docs/engineering/bar-master-2026-12-22'
$installer = Join-Path $root 'dist/hospitality-pos/Tsa-Bonno-Restaurant-Bar-POS-1.5.8-x64.exe'
if (Test-Path -LiteralPath $installer) { throw 'An installer already exists at the diagnostic destination. Preserve it before rebuilding.' }
function Get-WorkspaceFingerprint {
  $raw = & node scripts/bar-master-candidate-fingerprint.mjs
  if ($LASTEXITCODE -ne 0) { throw 'Unable to fingerprint source.' }
  $script:LastFingerprintSnapshot = $raw -join "`n"
  return ($raw | ConvertFrom-Json).fingerprint
}
$before = Get-WorkspaceFingerprint
$script:LastFingerprintSnapshot | Set-Content -LiteralPath (Join-Path $evidence 'installer-source-before.json')
"Initial source fingerprint $before" | Set-Content -LiteralPath (Join-Path $evidence 'installer-final-fingerprint.txt')
try {
  & npm.cmd run build:hospitality-pos 2>&1 | Tee-Object -FilePath (Join-Path $evidence 'installer-final-build.log')
  if ($LASTEXITCODE -ne 0) { throw 'Hospitality POS build failed.' }
  $preNsis = Get-WorkspaceFingerprint
  $script:LastFingerprintSnapshot | Set-Content -LiteralPath (Join-Path $evidence 'installer-source-pre-nsis.json')
  "Immediately before NSIS $preNsis" | Add-Content -LiteralPath (Join-Path $evidence 'installer-final-fingerprint.txt')
  if ($preNsis -ne $before) { throw 'Source changed during the application build. Final installer was not started.' }
  $env:ELECTRON_BUILDER_CACHE = Join-Path $root 'build/electron-builder-cache'
  $env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
  $guard = (Resolve-Path -LiteralPath 'build/deny-builder-network.cjs').Path
  $electron = (Resolve-Path -LiteralPath 'node_modules/electron/dist').Path
  & node --require $guard node_modules/electron-builder/out/cli/cli.js --config apps/hospitality-pos/electron-builder.json --win nsis --x64 --publish never --config.win.signExecutable=false "--config.electronDist=$electron" 2>&1 |
    Tee-Object -FilePath (Join-Path $evidence 'installer-final-nsis.log')
  if ($LASTEXITCODE -ne 0) { throw 'NSIS packaging failed.' }
  if (-not (Test-Path -LiteralPath $installer)) { throw 'Expected versioned installer was not produced.' }
  $hash = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash
  $signature = (Get-AuthenticodeSignature -LiteralPath $installer).Status
  "Installer $installer`nSHA-256 $hash`nAuthenticode $signature`nDiagnostic only. Approved guide qualification remains required." |
    Set-Content -LiteralPath (Join-Path $evidence 'installer-final-result.txt')
} finally {
  $after = Get-WorkspaceFingerprint
  "After attempt $after" | Add-Content -LiteralPath (Join-Path $evidence 'installer-final-fingerprint.txt')
  if ($after -ne $before) { Write-Warning 'Source changed during packaging. The installer is not current.' }
}
