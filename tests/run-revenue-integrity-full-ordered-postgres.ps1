[CmdletBinding()]
param(
  [string]$PostgresBin,
  [string]$HypopgRoot,
  [switch]$KeepCluster
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if ([string]::IsNullOrWhiteSpace($PostgresBin)) { $PostgresBin = Join-Path $repoRoot 'services\bar-local\.local\pg17runtime\pgsql\bin' }
if ([string]::IsNullOrWhiteSpace($HypopgRoot)) { $HypopgRoot = Join-Path ([IO.Path]::GetTempPath()) 'opencode\hypopg-pg17' }
$postgresBinPath = (Resolve-Path -LiteralPath $PostgresBin).Path
$hypopgRootPath = (Resolve-Path -LiteralPath $HypopgRoot).Path
$initdbExe = Join-Path $postgresBinPath 'initdb.exe'
$postgresExe = Join-Path $postgresBinPath 'postgres.exe'
$psqlExe = Join-Path $postgresBinPath 'psql.exe'
$hypopgDll = Join-Path $hypopgRootPath 'lib\hypopg.dll'
$hypopgControl = Join-Path $hypopgRootPath 'share\extension\hypopg.control'
foreach ($required in @($initdbExe,$postgresExe,$psqlExe,$hypopgDll,$hypopgControl)) { if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw "Required disposable replay input is missing: $required" } }

$pgVersion = & $postgresExe --version
if ($pgVersion -notmatch 'PostgreSQL\) 17\.6\b') { throw "Full ordered replay requires bundled PostgreSQL 17.6; got: $pgVersion" }
$tempRoot = Join-Path $repoRoot '.tmp'
if (-not (Test-Path -LiteralPath $tempRoot)) { New-Item -ItemType Directory -Path $tempRoot | Out-Null }
$tempRoot = (Resolve-Path -LiteralPath $tempRoot).Path
$clusterRoot = Join-Path $tempRoot ('ri-full-ordered-' + [guid]::NewGuid().ToString('N'))
$dataDir = Join-Path $clusterRoot 'data'
$server = $null; $clusterCreated = $false; $hypopgCopied = @()

function Invoke-Psql([string[]]$Arguments,[int]$Port) {
  & $psqlExe -X -h 127.0.0.1 -p $Port -U ri_test -d postgres -v ON_ERROR_STOP=1 @Arguments
  if ($LASTEXITCODE -ne 0) { throw "psql failed (exit $LASTEXITCODE)." }
}
function Invoke-PsqlFile([string]$FilePath,[int]$Port) {
  Write-Output "Applying $(Split-Path -Leaf $FilePath)"
  & $psqlExe -X -h 127.0.0.1 -p $Port -U ri_test -d postgres -v ON_ERROR_STOP=1 -f $FilePath
  if ($LASTEXITCODE -ne 0) { throw "psql failed applying $FilePath (exit $LASTEXITCODE)." }
}

try {
  if (Test-Path -LiteralPath $clusterRoot) { throw "Refusing to reuse disposable cluster: $clusterRoot" }
  New-Item -ItemType Directory -Path $clusterRoot | Out-Null; $clusterCreated = $true
  $initdb = Start-Process -FilePath $initdbExe -ArgumentList "-D `"$dataDir`" -U ri_test --auth-local=trust --auth-host=trust --no-locale -E UTF8" -WorkingDirectory $postgresBinPath -NoNewWindow -Wait -PassThru -RedirectStandardOutput (Join-Path $clusterRoot 'initdb.stdout.log') -RedirectStandardError (Join-Path $clusterRoot 'initdb.stderr.log')
  if ($initdb.ExitCode -ne 0) { throw 'initdb failed' }

  $listener = [System.Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0); $listener.Start(); $port=$listener.LocalEndpoint.Port; $listener.Stop()
  $pgLib = (Resolve-Path -LiteralPath (Join-Path $postgresBinPath '..' 'lib')).Path
  $pgShareExtension = (Resolve-Path -LiteralPath (Join-Path $postgresBinPath '..' 'share\extension')).Path
  $hypopgDllDestination = Join-Path $pgLib 'hypopg.dll'
  if (Test-Path -LiteralPath $hypopgDllDestination) { throw "Refusing to overwrite existing PostgreSQL extension file: $hypopgDllDestination" }
  Copy-Item -LiteralPath $hypopgDll -Destination $hypopgDllDestination
  $hypopgCopied += $hypopgDllDestination
  foreach($source in Get-ChildItem -LiteralPath (Join-Path $hypopgRootPath 'share\extension') -Filter 'hypopg*' -File) {
    $destination = Join-Path $pgShareExtension $source.Name
    if (Test-Path -LiteralPath $destination) { throw "Refusing to overwrite existing PostgreSQL extension file: $destination" }
    Copy-Item -LiteralPath $source.FullName -Destination $destination
    $hypopgCopied += $destination
  }
  $dynamicLibraryPath = "$hypopgRootPath\lib;$pgLib;`$libdir"
  Add-Content -LiteralPath (Join-Path $dataDir 'postgresql.auto.conf') -Value "dynamic_library_path = '$($dynamicLibraryPath.Replace("'","''"))'"
  $serverArguments = @('-D',"`"$dataDir`"",'-h','127.0.0.1','-p',$port.ToString(),'-c','listen_addresses=127.0.0.1')
  $server = Start-Process -FilePath $postgresExe -ArgumentList $serverArguments -WorkingDirectory $postgresBinPath -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $clusterRoot 'postgres.stdout.log') -RedirectStandardError (Join-Path $clusterRoot 'postgres.stderr.log')
  $ready=$false
  for($i=0;$i-lt60;$i++){if($server.HasExited){throw 'PostgreSQL exited before ready'};$actual=&$psqlExe -X -h 127.0.0.1 -p $port -U ri_test -d postgres -Atc "select current_setting('data_directory')" 2>$null;if($LASTEXITCODE-eq0){$ready=$true;break};Start-Sleep -Milliseconds 500}
  if(-not $ready){throw 'PostgreSQL did not become ready'}

  $roles = @('postgres','anon','authenticated','service_role','authenticator','supabase_admin','supabase_auth_admin','supabase_storage_admin','supabase_functions_admin','supabase_read_only_user','supabase_replication_admin','supabase_realtime_admin','pgbouncer','dashboard_user','pgsodium_keyid','pgsodium_keyholder','pgsodium_keymaker')
  foreach($role in $roles){Invoke-Psql @('-c',"do `$`$ begin create role $role nologin; exception when duplicate_object then null; end `$`$;") $port}
  $prelude = @'
create schema if not exists extensions;
create schema if not exists supabase;
create schema if not exists supabase_migrations;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists btree_gist with schema extensions;
create extension if not exists hypopg with schema extensions;
'@
  $preludePath = Join-Path $clusterRoot 'disposable-prelude.sql'; $prelude | Set-Content -LiteralPath $preludePath -Encoding utf8
  Invoke-PsqlFile $preludePath $port

  $migrations = @(Get-ChildItem -LiteralPath (Join-Path $repoRoot 'supabase\migrations') -Filter '*.sql' -File | Sort-Object Name)
  if ($migrations.Count -lt 1) { throw 'No migrations found' }
  Write-Output "Applying $($migrations.Count) ordered local migrations to fresh non-reset disposable PostgreSQL 17.6."
  foreach($migration in $migrations){Invoke-PsqlFile $migration.FullName $port}
  Invoke-Psql @('-Atc',"select 'FULL ORDERED REPLAY PASS: $($migrations.Count) migrations applied; hypopg='||(select extname from pg_extension where extname='hypopg');") $port
  Write-Output 'PASS: full ordered local migration replay on fresh non-reset PostgreSQL 17.6 + hypopg.'
  Invoke-PsqlFile (Join-Path $repoRoot 'tests\revenue-integrity\full-prepayment-real-schema-assertions.sql') $port
} catch {
  $stdout=Join-Path $clusterRoot 'postgres.stdout.log';$stderr=Join-Path $clusterRoot 'postgres.stderr.log'
  if(Test-Path -LiteralPath $stdout){Get-Content -LiteralPath $stdout|Write-Output};if(Test-Path -LiteralPath $stderr){Get-Content -LiteralPath $stderr|Write-Output};throw
} finally {
  if($server -and -not $server.HasExited){Stop-Process -Id $server.Id -Force;Wait-Process -Id $server.Id -Timeout 10 -ErrorAction SilentlyContinue}
  foreach($copied in $hypopgCopied){if(Test-Path -LiteralPath $copied){Remove-Item -LiteralPath $copied -Force}}
  if($clusterCreated -and (Test-Path -LiteralPath $clusterRoot)){
    if($KeepCluster){Write-Output "Kept stopped disposable cluster at $clusterRoot"}
    else{Remove-Item -LiteralPath $clusterRoot -Recurse -Force}
  }
}

