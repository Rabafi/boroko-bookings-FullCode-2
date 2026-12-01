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
  if (-not (Test-Path -LiteralPath $executable -PathType Leaf)) {
    throw "Required PostgreSQL executable is missing: $executable"
  }
}

$tempRoot = Join-Path $repoRoot '.tmp'
if (-not (Test-Path -LiteralPath $tempRoot)) {
  New-Item -ItemType Directory -Path $tempRoot | Out-Null
}
$tempRootItem = Get-Item -LiteralPath $tempRoot -Force
if ($tempRootItem.Attributes -band [IO.FileAttributes]::ReparsePoint) {
  throw 'Refusing to create the disposable cluster under a linked .tmp directory.'
}
$tempRoot = (Resolve-Path -LiteralPath $tempRoot).Path
$workspacePrefix = [IO.Path]::GetFullPath($repoRoot).TrimEnd('\') + '\'
if (-not $tempRoot.StartsWith($workspacePrefix, [StringComparison]::OrdinalIgnoreCase)) {
  throw 'Resolved .tmp directory is outside the repository workspace.'
}

$runName = 'commercial-catalog-disposable-' + [guid]::NewGuid().ToString('N')
$clusterRoot = Join-Path $tempRoot $runName
$dataDir = Join-Path $clusterRoot 'data'
$stdoutLog = Join-Path $clusterRoot 'postgres.stdout.log'
$stderrLog = Join-Path $clusterRoot 'postgres.stderr.log'
$initdbStdoutLog = Join-Path $clusterRoot 'initdb.stdout.log'
$initdbStderrLog = Join-Path $clusterRoot 'initdb.stderr.log'
$server = $null
$clusterCreated = $false
$fixtureRoot = Join-Path $PSScriptRoot 'fixtures\commercial-catalog-disposable'
$catalogMigration = Join-Path $repoRoot 'supabase\migrations\20261117100000_restaurant_pos_price_catalog_version.sql'
$activationMigration = Join-Path $repoRoot 'supabase\migrations\20261021090000_bar_addon_dependencies_and_prices.sql'

function Invoke-DisposablePsqlFile([string]$FilePath, [int]$Port) {
  Write-Output "Applying $(Split-Path -Leaf $FilePath)"
  & $psqlExe -X -h 127.0.0.1 -p $Port -U catalog_test -d postgres -v ON_ERROR_STOP=1 -f $FilePath
  if ($LASTEXITCODE -ne 0) {
    throw "psql failed while applying $(Split-Path -Leaf $FilePath) (exit $LASTEXITCODE)."
  }
}

try {
  if (Test-Path -LiteralPath $clusterRoot) {
    throw "Refusing to reuse existing disposable cluster path: $clusterRoot"
  }
  New-Item -ItemType Directory -Path $clusterRoot | Out-Null
  $clusterCreated = $true
  $resolvedCluster = (Resolve-Path -LiteralPath $clusterRoot).Path
  if (-not $resolvedCluster.StartsWith(($tempRoot.TrimEnd('\') + '\'), [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Disposable cluster path resolved outside the verified workspace .tmp directory.'
  }

  $initdbArguments = "-D `"$dataDir`" -U catalog_test --auth-local=trust --auth-host=trust --no-locale -E UTF8"
  $initdbProcess = Start-Process -FilePath $initdbExe -ArgumentList $initdbArguments -WorkingDirectory $postgresBinPath `
    -NoNewWindow -Wait -PassThru -RedirectStandardOutput $initdbStdoutLog -RedirectStandardError $initdbStderrLog
  if ($initdbProcess.ExitCode -ne 0) {
    if (Test-Path -LiteralPath $initdbStdoutLog) { Get-Content -LiteralPath $initdbStdoutLog | Write-Output }
    if (Test-Path -LiteralPath $initdbStderrLog) { Get-Content -LiteralPath $initdbStderrLog | Write-Output }
    $initdbExitCode = $initdbProcess.ExitCode
    throw "initdb failed (exit $initdbExitCode)."
  }

  $listener = [System.Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
  $listener.Start()
  $port = $listener.LocalEndpoint.Port
  $listener.Stop()

  $arguments = "-D `"$dataDir`" -h 127.0.0.1 -p $port -c `"listen_addresses=127.0.0.1`""
  $server = Start-Process -FilePath $postgresExe -ArgumentList $arguments -WorkingDirectory $postgresBinPath `
    -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdoutLog -RedirectStandardError $stderrLog

  $expectedDataDir = ([IO.Path]::GetFullPath($dataDir) -replace '\\', '/').TrimEnd('/')
  $ready = $false
  for ($attempt = 0; $attempt -lt 60; $attempt++) {
    if ($server.HasExited) { throw 'Disposable PostgreSQL exited before becoming ready.' }
    $actualDataDir = & $psqlExe -X -h 127.0.0.1 -p $port -U catalog_test -d postgres -Atc "select current_setting('data_directory')" 2>$null
    if ($LASTEXITCODE -eq 0) {
      $actualDataDir = ([IO.Path]::GetFullPath($actualDataDir.Trim()) -replace '\\', '/').TrimEnd('/')
      if ($actualDataDir -ine $expectedDataDir) {
        throw 'Refusing to use a database whose PostgreSQL data_directory is not this disposable cluster.'
      }
      $ready = $true
      break
    }
    Start-Sleep -Milliseconds 500
  }
  if (-not $ready) { throw 'Disposable PostgreSQL did not become ready on its loopback-only port.' }

  Invoke-DisposablePsqlFile (Join-Path $fixtureRoot 'seed.sql') $port
  Invoke-DisposablePsqlFile $catalogMigration $port
  Invoke-DisposablePsqlFile (Join-Path $fixtureRoot 'migration-assertions.sql') $port
  Invoke-DisposablePsqlFile (Join-Path $fixtureRoot 'activation-fixtures.sql') $port

  $activationSql = Get-Content -LiteralPath $activationMigration -Raw
  $functionMarker = 'create or replace function public.activate_subscription_request('
  $functionStart = $activationSql.IndexOf($functionMarker, [StringComparison]::OrdinalIgnoreCase)
  if ($functionStart -lt 0) { throw 'Could not locate activate_subscription_request in its source migration.' }
  $functionEndMarker = '$$;'
  $functionEnd = $activationSql.IndexOf($functionEndMarker, $functionStart, [StringComparison]::Ordinal)
  if ($functionEnd -lt 0) { throw 'Could not find the activation function terminator in its source migration.' }
  $functionSql = $activationSql.Substring($functionStart, $functionEnd + $functionEndMarker.Length - $functionStart)
  $functionFile = Join-Path $clusterRoot 'activation-function.sql'
  [IO.File]::WriteAllText($functionFile, $functionSql, [Text.UTF8Encoding]::new($false))
  Invoke-DisposablePsqlFile $functionFile $port
  Invoke-DisposablePsqlFile (Join-Path $fixtureRoot 'activation-assertions.sql') $port

  Write-Output 'PASS: disposable catalogue migration and old/new quote activation checks completed.'
} catch {
  if (Test-Path -LiteralPath $stdoutLog) { Get-Content -LiteralPath $stdoutLog | Write-Output }
  if (Test-Path -LiteralPath $stderrLog) { Get-Content -LiteralPath $stderrLog | Write-Output }
  throw
} finally {
  if ($server -and -not $server.HasExited) {
    if ($server.ProcessName -ne 'postgres') {
      throw "Refusing to stop unexpected process $($server.ProcessName) with PID $($server.Id)."
    }
    Stop-Process -Id $server.Id -Force
    Wait-Process -Id $server.Id -Timeout 10 -ErrorAction SilentlyContinue
  }
  if ($clusterCreated -and (Test-Path -LiteralPath $clusterRoot)) {
    $resolvedCluster = (Resolve-Path -LiteralPath $clusterRoot).Path
    $verifiedPrefix = $tempRoot.TrimEnd('\') + '\'
    if (-not $resolvedCluster.StartsWith($verifiedPrefix, [StringComparison]::OrdinalIgnoreCase) -or
        -not (Split-Path -Leaf $resolvedCluster).StartsWith('commercial-catalog-disposable-', [StringComparison]::OrdinalIgnoreCase)) {
      throw 'Refusing cleanup because disposable cluster path failed the containment check.'
    }
    if ($KeepCluster) {
      Write-Output "Kept stopped synthetic cluster at $resolvedCluster"
    } else {
      Remove-Item -LiteralPath $resolvedCluster -Recurse -Force
      Write-Output 'Removed the disposable PostgreSQL cluster.'
    }
  }
}
