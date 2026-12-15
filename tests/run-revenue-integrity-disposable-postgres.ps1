[CmdletBinding()]
param(
  [string]$PostgresBin,
  [switch]$KeepCluster
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if ([string]::IsNullOrWhiteSpace($PostgresBin)) {
  $PostgresBin = Join-Path $repoRoot 'services\bar-local\.local\pg17runtime\pgsql\bin'
}
$postgresBinPath = (Resolve-Path -LiteralPath $PostgresBin).Path
$initdbExe = Join-Path $postgresBinPath 'initdb.exe'
$postgresExe = Join-Path $postgresBinPath 'postgres.exe'
$psqlExe = Join-Path $postgresBinPath 'psql.exe'
foreach ($executable in @($initdbExe, $postgresExe, $psqlExe)) {
  if (-not (Test-Path -LiteralPath $executable -PathType Leaf)) { throw "Required PostgreSQL executable is missing: $executable" }
}

$tempRoot = Join-Path $repoRoot '.tmp'
if (-not (Test-Path -LiteralPath $tempRoot)) { New-Item -ItemType Directory -Path $tempRoot | Out-Null }
$tempRootItem = Get-Item -LiteralPath $tempRoot -Force
if ($tempRootItem.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Refusing to create the disposable cluster under a linked .tmp directory.' }
$tempRoot = (Resolve-Path -LiteralPath $tempRoot).Path
$workspacePrefix = [IO.Path]::GetFullPath($repoRoot).TrimEnd('\') + '\'
if (-not $tempRoot.StartsWith($workspacePrefix, [StringComparison]::OrdinalIgnoreCase)) { throw 'Resolved .tmp directory is outside the repository workspace.' }

$runName = 'revenue-integrity-disposable-' + [guid]::NewGuid().ToString('N')
$clusterRoot = Join-Path $tempRoot $runName
$dataDir = Join-Path $clusterRoot 'data'
$stdoutLog = Join-Path $clusterRoot 'postgres.stdout.log'
$stderrLog = Join-Path $clusterRoot 'postgres.stderr.log'
$server = $null
$clusterCreated = $false

$fixture = Join-Path $PSScriptRoot 'revenue-integrity\disposable-schema.sql'
$assertions = Join-Path $PSScriptRoot 'revenue-integrity\phase-minus1-assertions.sql'
$migrations = @(
  '20261203120000_ri_phase_minus1_app_capability.sql',
  '20261203120100_ri_phase_minus1_housekeeping.sql',
  '20261203120200_ri_phase_minus1_charge_void.sql',
  '20261203120300_ri_phase_minus1_pos_void_internal.sql',
  '20261203120400_ri_phase_minus1_c18_record_booking_refund_internal.sql',
  '20261203120500_ri_phase_minus1_c19_reset_test_data.sql',
  '20261203120600_ri_phase_minus1_c18_update_booking_payment.sql',
  '20261203120800_ri_phase2_c24_manual_key_register.sql',
  '20261203120900_ri_phase_minus1_c18_approve_booking_refund.sql',
  '20261204103100_ri_c24_append_only_key_register.sql'
) | ForEach-Object { Join-Path $repoRoot ('supabase\migrations\' + $_) }

function Invoke-PsqlFile([string]$FilePath, [int]$Port) {
  Write-Output "Applying $(Split-Path -Leaf $FilePath)"
  & $psqlExe -X -h 127.0.0.1 -p $Port -U ri_test -d postgres -v ON_ERROR_STOP=1 -f $FilePath
  if ($LASTEXITCODE -ne 0) { throw "psql failed applying $(Split-Path -Leaf $FilePath) (exit $LASTEXITCODE)." }
}

try {
  if (Test-Path -LiteralPath $clusterRoot) { throw "Refusing to reuse existing disposable cluster path: $clusterRoot" }
  New-Item -ItemType Directory -Path $clusterRoot | Out-Null
  $clusterCreated = $true
  $resolvedCluster = (Resolve-Path -LiteralPath $clusterRoot).Path
  if (-not $resolvedCluster.StartsWith(($tempRoot.TrimEnd('\') + '\'), [StringComparison]::OrdinalIgnoreCase)) { throw 'Disposable cluster path resolved outside verified workspace .tmp directory.' }

  $initdbArguments = "-D `"$dataDir`" -U ri_test --auth-local=trust --auth-host=trust --no-locale -E UTF8"
  $initdbProcess = Start-Process -FilePath $initdbExe -ArgumentList $initdbArguments -WorkingDirectory $postgresBinPath -NoNewWindow -Wait -PassThru `
    -RedirectStandardOutput (Join-Path $clusterRoot 'initdb.stdout.log') -RedirectStandardError (Join-Path $clusterRoot 'initdb.stderr.log')
  if ($initdbProcess.ExitCode -ne 0) { throw "initdb failed (exit $($initdbProcess.ExitCode))." }

  $listener = [System.Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
  $listener.Start(); $port = $listener.LocalEndpoint.Port; $listener.Stop()

  $arguments = "-D `"$dataDir`" -h 127.0.0.1 -p $port -c `"listen_addresses=127.0.0.1`""
  $server = Start-Process -FilePath $postgresExe -ArgumentList $arguments -WorkingDirectory $postgresBinPath -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdoutLog -RedirectStandardError $stderrLog

  $expectedDataDir = ([IO.Path]::GetFullPath($dataDir) -replace '\\', '/').TrimEnd('/')
  $ready = $false
  for ($attempt = 0; $attempt -lt 60; $attempt++) {
    if ($server.HasExited) { throw 'Disposable PostgreSQL exited before becoming ready.' }
    $actualDataDir = & $psqlExe -X -h 127.0.0.1 -p $port -U ri_test -d postgres -Atc "select current_setting('data_directory')" 2>$null
    if ($LASTEXITCODE -eq 0) {
      $actualDataDir = ([IO.Path]::GetFullPath($actualDataDir.Trim()) -replace '\\', '/').TrimEnd('/')
      if ($actualDataDir -ine $expectedDataDir) { throw 'Refusing to use a database whose PostgreSQL data_directory is not this disposable cluster.' }
      $ready = $true; break
    }
    Start-Sleep -Milliseconds 500
  }
  if (-not $ready) { throw 'Disposable PostgreSQL did not become ready on its loopback-only port.' }

  & $psqlExe -X -h 127.0.0.1 -p $port -U ri_test -d postgres -v ON_ERROR_STOP=1 -c "create extension if not exists pgcrypto;"
  if ($LASTEXITCODE -ne 0) { throw 'failed to create pgcrypto' }

  Invoke-PsqlFile $fixture $port
  foreach ($m in $migrations) { Invoke-PsqlFile $m $port }
  Invoke-PsqlFile $assertions $port

  # C-24 concurrent exact retry: two independent sessions, same lodge + original key + payload.
  $concurrentSqlPath = Join-Path $clusterRoot 'c24-concurrent.sql'
  @'
select set_config('app.role','manager',false);
select set_config('app.user_id','44444444-4444-4444-4444-444444444444',false);
select set_config('app.lodge_id','11111111-1111-1111-1111-111111111111',false);
select set_config('app.session_type','desktop',false);
select set_config('app.service_role','',false);
select public.record_lodge_key_event(
  '11111111-1111-1111-1111-111111111111',
  jsonb_build_object('event_type','report','operation_key','c24-concurrent','reason','concurrent retry test')
);
'@ | Set-Content -LiteralPath $concurrentSqlPath -Encoding utf8
  $commonArguments = @('-X','-h','127.0.0.1','-p',$port.ToString(),'-U','ri_test','-d','postgres','-v','ON_ERROR_STOP=1','-Atq','-f',"`"$concurrentSqlPath`"")
  $concurrent1 = Start-Process -FilePath $psqlExe -ArgumentList $commonArguments -NoNewWindow -PassThru `
    -RedirectStandardOutput (Join-Path $clusterRoot 'c24-concurrent-1.stdout') -RedirectStandardError (Join-Path $clusterRoot 'c24-concurrent-1.stderr')
  $concurrent2 = Start-Process -FilePath $psqlExe -ArgumentList $commonArguments -NoNewWindow -PassThru `
    -RedirectStandardOutput (Join-Path $clusterRoot 'c24-concurrent-2.stdout') -RedirectStandardError (Join-Path $clusterRoot 'c24-concurrent-2.stderr')
  $concurrent1.WaitForExit(); $concurrent2.WaitForExit()
  if ($concurrent1.ExitCode -ne 0 -or $concurrent2.ExitCode -ne 0) {
    Get-Content (Join-Path $clusterRoot 'c24-concurrent-1.stderr'),(Join-Path $clusterRoot 'c24-concurrent-2.stderr') -ErrorAction SilentlyContinue | Write-Output
    throw 'C-24 concurrent retry failed.'
  }
  $concurrentCount = & $psqlExe -X -h 127.0.0.1 -p $port -U ri_test -d postgres -Atc "select count(*) from public.lodge_key_register_events where lodge_id='11111111-1111-1111-1111-111111111111' and operation_key='c24-concurrent';"
  if ($LASTEXITCODE -ne 0 -or [int]$concurrentCount.Trim() -ne 1) { throw "C-24 concurrent retry produced $concurrentCount durable events instead of one." }
  $concurrentOutputs = @(
    Get-Content (Join-Path $clusterRoot 'c24-concurrent-1.stdout') -Raw
    Get-Content (Join-Path $clusterRoot 'c24-concurrent-2.stdout') -Raw
  )
  $replayed = @($concurrentOutputs | Where-Object { $_ -match '"already_recorded"\s*:\s*true' }).Count
  $created = @($concurrentOutputs | Where-Object { $_ -match '"already_recorded"\s*:\s*false' }).Count
  if ($created -ne 1 -or $replayed -ne 1) { throw "C-24 concurrency expected one create + one replay; got created=$created replayed=$replayed." }
  Write-Output 'PASS: C-24 concurrent identical retry -> one event, one create + one replay.'

  Write-Output 'PASS: revenue-integrity Phase -1 disposable SQL fixtures passed.'
} catch {
  if (Test-Path -LiteralPath $stdoutLog) { Get-Content -LiteralPath $stdoutLog | Write-Output }
  if (Test-Path -LiteralPath $stderrLog) { Get-Content -LiteralPath $stderrLog | Write-Output }
  throw
} finally {
  if ($server -and -not $server.HasExited) {
    if ($server.ProcessName -ne 'postgres') { throw "Refusing to stop unexpected process $($server.ProcessName) with PID $($server.Id)." }
    Stop-Process -Id $server.Id -Force; Wait-Process -Id $server.Id -Timeout 10 -ErrorAction SilentlyContinue
  }
  if ($clusterCreated -and (Test-Path -LiteralPath $clusterRoot)) {
    $resolvedCluster = (Resolve-Path -LiteralPath $clusterRoot).Path
    $verifiedPrefix = $tempRoot.TrimEnd('\') + '\'
    if (-not $resolvedCluster.StartsWith($verifiedPrefix, [StringComparison]::OrdinalIgnoreCase) -or -not (Split-Path -Leaf $resolvedCluster).StartsWith('revenue-integrity-disposable-', [StringComparison]::OrdinalIgnoreCase)) { throw 'Refusing cleanup: disposable cluster path failed containment check.' }
    if ($KeepCluster) { Write-Output "Kept stopped synthetic cluster at $resolvedCluster" } else { Remove-Item -LiteralPath $resolvedCluster -Recurse -Force; Write-Output 'Removed the disposable PostgreSQL cluster.' }
  }
}
