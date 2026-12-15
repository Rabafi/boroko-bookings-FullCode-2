[CmdletBinding()]
param([string]$PostgresBin)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if ([string]::IsNullOrWhiteSpace($PostgresBin)) { $PostgresBin = Join-Path $repoRoot 'services\bar-local\.local\pg17runtime\pgsql\bin' }
$bin = (Resolve-Path -LiteralPath $PostgresBin).Path
$initdb = Join-Path $bin 'initdb.exe'; $postgres = Join-Path $bin 'postgres.exe'; $psql = Join-Path $bin 'psql.exe'
$tempRoot = Join-Path $repoRoot '.tmp'; if (-not (Test-Path -LiteralPath $tempRoot)) { New-Item -ItemType Directory -Path $tempRoot | Out-Null }
$clusterRoot = Join-Path $tempRoot ('ri-real-schema-' + [guid]::NewGuid().ToString('N')); $dataDir = Join-Path $clusterRoot 'data'
$server = $null; $created = $false
function Invoke-PsqlFile([string]$FilePath,[int]$Port) { & $psql -X -h 127.0.0.1 -p $Port -U ri_test -d postgres -v ON_ERROR_STOP=1 -f $FilePath; if ($LASTEXITCODE -ne 0) { throw "psql failed: $FilePath" } }
try {
  New-Item -ItemType Directory -Path $clusterRoot | Out-Null; $created = $true
  $p = Start-Process -FilePath $initdb -ArgumentList "-D `"$dataDir`" -U ri_test --auth-local=trust --auth-host=trust --no-locale -E UTF8" -WorkingDirectory $bin -NoNewWindow -Wait -PassThru
  if ($p.ExitCode -ne 0) { throw 'initdb failed' }
  $listener = [System.Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0); $listener.Start(); $port=$listener.LocalEndpoint.Port; $listener.Stop()
  $server = Start-Process -FilePath $postgres -ArgumentList "-D `"$dataDir`" -h 127.0.0.1 -p $port" -WorkingDirectory $bin -WindowStyle Hidden -PassThru
  $ready=$false
  for ($i=0;$i -lt 60;$i++) { if ($server.HasExited) { throw 'postgres exited' }; & $psql -X -h 127.0.0.1 -p $port -U ri_test -d postgres -Atc 'select 1' 2>$null | Out-Null; if ($LASTEXITCODE -eq 0) { $ready=$true; break }; Start-Sleep -Milliseconds 500 }
  if (-not $ready) { throw 'postgres not ready' }
  foreach ($role in @('anon','authenticated','service_role')) { & $psql -X -h 127.0.0.1 -p $port -U ri_test -d postgres -v ON_ERROR_STOP=1 -c "do `$`$ begin create role $role; exception when duplicate_object then null; end `$`$;"; if ($LASTEXITCODE -ne 0) { throw "role failed $role" } }
  & $psql -X -h 127.0.0.1 -p $port -U ri_test -d postgres -v ON_ERROR_STOP=1 -c 'create schema if not exists extensions; create extension if not exists pgcrypto with schema extensions; create extension if not exists btree_gist with schema extensions;'; if ($LASTEXITCODE -ne 0) { throw 'pgcrypto failed' }
  Invoke-PsqlFile (Join-Path $repoRoot 'supabase\migrations\20260526101632_baseline_20260526_remote_schema.sql') $port
  $migrations=@(
    '20260618130000_financial_mutation_idempotency_and_booking_audit.sql',
    '20260625120000_booking_refund_to_customer_credit.sql',
    '20261203120000_ri_phase_minus1_app_capability.sql',
    '20261203120500_ri_phase_minus1_c19_reset_test_data.sql',
    '20261203120900_ri_phase_minus1_c18_approve_booking_refund.sql',
    '20260705100000_night_audit_close.sql',
    '20261203120800_ri_phase2_c24_manual_key_register.sql',
    '20261203121000_ri_phases0_7.sql',
    '20260620100000_customer_credit_and_booking_reschedule.sql',
    '20261204101000_ri_phase3a_adjacent_balance_reductions.sql',
    '20261204103100_ri_c24_append_only_key_register.sql',
    '20261204104000_ri_phase4_reconciliation_events.sql'
  ) | ForEach-Object { Join-Path $repoRoot ('supabase\migrations\'+$_) }
  # Synthetic syntax-only baseline for this reduced disposable fixture; full ordered history supplies the real body.
  & $psql -X -h 127.0.0.1 -p $port -U ri_test -d postgres -v ON_ERROR_STOP=1 -c "create or replace function public.void_duplicate_event_payment(uuid,uuid,uuid,uuid,numeric,text,text) returns jsonb language sql as `$`$ select '{}'::jsonb `$`$;"
  foreach ($m in $migrations) { Invoke-PsqlFile $m $port }
  Invoke-PsqlFile (Join-Path $PSScriptRoot 'revenue-integrity\c18-real-schema-assertions.sql') $port
  Invoke-PsqlFile (Join-Path $PSScriptRoot 'revenue-integrity\c19-real-schema-assertions.sql') $port
  Invoke-PsqlFile (Join-Path $PSScriptRoot 'revenue-integrity\ri-phases-real-schema-assertions.sql') $port
  Invoke-PsqlFile (Join-Path $PSScriptRoot 'revenue-integrity\c24-real-schema-assertions.sql') $port
  Invoke-PsqlFile (Join-Path $PSScriptRoot 'revenue-integrity\ri-phase4-real-schema-assertions.sql') $port
} finally {
  if ($server -and -not $server.HasExited) { Stop-Process -Id $server.Id -Force; Wait-Process -Id $server.Id -Timeout 10 -ErrorAction SilentlyContinue }
  if ($created -and (Test-Path -LiteralPath $clusterRoot)) { Remove-Item -LiteralPath $clusterRoot -Recurse -Force }
}
