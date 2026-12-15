[CmdletBinding()]
param([string]$PostgresBin, [switch]$KeepCluster)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if ([string]::IsNullOrWhiteSpace($PostgresBin)) { $PostgresBin = Join-Path $repoRoot 'services\bar-local\.local\pg17runtime\pgsql\bin' }
$postgresBinPath = (Resolve-Path -LiteralPath $PostgresBin).Path
$initdbExe = Join-Path $postgresBinPath 'initdb.exe'
$postgresExe = Join-Path $postgresBinPath 'postgres.exe'
$psqlExe = Join-Path $postgresBinPath 'psql.exe'
foreach ($e in @($initdbExe,$postgresExe,$psqlExe)) { if (-not (Test-Path -LiteralPath $e -PathType Leaf)) { throw "Missing PostgreSQL executable: $e" } }

$tempRoot = Join-Path $repoRoot '.tmp'
if (-not (Test-Path -LiteralPath $tempRoot)) { New-Item -ItemType Directory -Path $tempRoot | Out-Null }
$tempRoot = (Resolve-Path -LiteralPath $tempRoot).Path
$runName = 'release-automation-disposable-' + [guid]::NewGuid().ToString('N')
$clusterRoot = Join-Path $tempRoot $runName
$dataDir = Join-Path $clusterRoot 'data'
$server = $null; $clusterCreated = $false

$fixture = Join-Path $PSScriptRoot 'release-automation\disposable-schema.sql'
$assertions = Join-Path $PSScriptRoot 'release-automation\release-automation-assertions.sql'
$baseMigration = Join-Path $repoRoot 'supabase\migrations\20260721153000_product_scoped_release_control.sql'
$migration = Join-Path $repoRoot 'supabase\migrations\20261204100000_command_central_release_automation.sql'

function Invoke-PsqlFile([string]$FilePath, [int]$Port) {
  Write-Output "Applying $(Split-Path -Leaf $FilePath)"
  & $psqlExe -X -h 127.0.0.1 -p $Port -U ri_test -d postgres -v ON_ERROR_STOP=1 -f $FilePath
  if ($LASTEXITCODE -ne 0) { throw "psql failed applying $(Split-Path -Leaf $FilePath) (exit $LASTEXITCODE)." }
}

try {
  if (Test-Path -LiteralPath $clusterRoot) { throw "Refusing to reuse $clusterRoot" }
  New-Item -ItemType Directory -Path $clusterRoot | Out-Null; $clusterCreated = $true
  & $initdbExe -D "$dataDir" -U ri_test --auth-local=trust --auth-host=trust --no-locale -E UTF8 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'initdb failed' }
  $listener = [System.Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0); $listener.Start(); $port = $listener.LocalEndpoint.Port; $listener.Stop()
  $server = Start-Process -FilePath $postgresExe -ArgumentList "-D `"$dataDir`" -h 127.0.0.1 -p $port -c `"listen_addresses=127.0.0.1`"" -WorkingDirectory $postgresBinPath -WindowStyle Hidden -PassThru
  $ready = $false
  for ($i=0; $i -lt 60; $i++) { if ($server.HasExited) { throw 'postgres exited' }; & $psqlExe -X -h 127.0.0.1 -p $port -U ri_test -d postgres -Atc 'select 1' 2>$null | Out-Null; if ($LASTEXITCODE -eq 0) { $ready=$true; break }; Start-Sleep -Milliseconds 500 }
  if (-not $ready) { throw 'not ready' }

  & $psqlExe -X -h 127.0.0.1 -p $port -U ri_test -d postgres -v ON_ERROR_STOP=1 -c "create extension if not exists pgcrypto;" | Out-Null
  Invoke-PsqlFile $fixture $port
  Invoke-PsqlFile $baseMigration $port
  Invoke-PsqlFile $migration $port
  Invoke-PsqlFile $assertions $port

  # Concurrency: two simultaneous reconcile calls for the same product/version -> exactly one row.
  $relJson = (@{ github_owner='Rabafi'; github_repo='boroko-hotel-releases'; github_release_id=1; node_id='n'; tag='v3.0.0'; version='3.0.0'; name='3.0.0'; release_status='published'; prerelease=$false; published_at='2026-12-01T00:00:00Z'; release_notes='x'; assets=@() } | ConvertTo-Json -Compress)
  $verJson = (@{ state='verified'; verified=$true; reasons=@(); checks=@(); artifact_fingerprint='CONCUR'; pinned=@{artifacts=@();manifest_path='a.exe'}; tag='v3.0.0'; repo='Rabafi/boroko-hotel-releases' } | ConvertTo-Json -Compress)
  $sql = "select public.app_release_discovery_reconcile('hotel', '$relJson'::jsonb, '$verJson'::jsonb, 'job','concurrent','concurrent-op');"
  $sqlFile = Join-Path $clusterRoot 'concurrent-reconcile.sql'
  Set-Content -LiteralPath $sqlFile -Value ("select set_config('app.service_role','service_role',false);`n" + $sql) -NoNewline
  $quotedFile = '"' + $sqlFile + '"'
  $p1 = Start-Process -FilePath $psqlExe -ArgumentList @('-X','-h','127.0.0.1','-p',"$port",'-U','ri_test','-d','postgres','-f',$quotedFile) -NoNewWindow -PassThru
  $p2 = Start-Process -FilePath $psqlExe -ArgumentList @('-X','-h','127.0.0.1','-p',"$port",'-U','ri_test','-d','postgres','-f',$quotedFile) -NoNewWindow -PassThru
  $p1.WaitForExit(30000) | Out-Null; $p2.WaitForExit(30000) | Out-Null
  $count = & $psqlExe -X -h 127.0.0.1 -p $port -U ri_test -d postgres -Atc "select count(*) from public.app_releases where product_id='hotel' and version='3.0.0'"
  if ($LASTEXITCODE -ne 0) { throw 'count failed' }
  if ([int]$count.Trim() -ne 1) { throw "concurrency: expected exactly 1 row, got $count" }
  # and app.service_role gate
  $noSvc = & $psqlExe -X -h 127.0.0.1 -p $port -U ri_test -d postgres -v ON_ERROR_STOP=0 -Atc "select set_config('app.service_role','',false); select public.app_release_apply_action('hotel','3.0.0','approve_staged',10,null,'x','u','user','{}');" 2>&1
  if (($noSvc | Out-String) -notmatch 'service role required') { throw "expected service-role enforcement, got: $noSvc" }
  Write-Output 'PASS: release automation disposable SQL + concurrency fixtures passed.'
} finally {
  if ($server -and -not $server.HasExited) { Stop-Process -Id $server.Id -Force; Wait-Process -Id $server.Id -Timeout 10 -ErrorAction SilentlyContinue }
  if ($clusterCreated -and (Test-Path -LiteralPath $clusterRoot) -and -not $KeepCluster) { Remove-Item -LiteralPath $clusterRoot -Recurse -Force }
}
