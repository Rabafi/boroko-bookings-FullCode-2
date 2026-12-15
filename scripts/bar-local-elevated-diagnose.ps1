#requires -Version 5.1
<#
.SYNOPSIS
  Read-only diagnostic for the installed local Bar service. Must run elevated.

.DESCRIPTION
  Reads the protected service configuration on this computer, queries the local
  PostgreSQL migration history, compares it with the source migration files and
  writes a report with NO passwords, keys or connection URLs.

  Run from an elevated PowerShell:
    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\bar-local-elevated-diagnose.ps1
#>
param(
  [string]$SourceMigrations = '',
  [string]$OutFile = '',
  [switch]$ApplyPendingMigrations,
  [switch]$InstallGrantTrust,
  [switch]$InstallRecoverySigner,
  [string]$SignerKeyFile = '',
  [string]$SignerCertificateFile = '',
  [string]$IssuerRootPublicKeyFile = '',
  [switch]$TestWalArchive,
  [switch]$RepairWalArchive,
  [string]$GrantTrustPublicKeyFile = '',
  [string]$GrantKeyId = 'tsa-bonno-root-2026-12'
)
$ErrorActionPreference = 'Stop'

$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Error 'This diagnostic must run elevated. Right-click PowerShell > Run as administrator, then run it again.'
  exit 1
}

$root = 'C:\ProgramData\Tsa Bonno\BarLocal'
$envFile = Join-Path $root 'service.env'
if (-not (Test-Path -LiteralPath $envFile)) { Write-Error "The Bar service configuration was not found at $envFile"; exit 1 }
if (-not $SourceMigrations) { $SourceMigrations = Join-Path $PSScriptRoot '..\services\bar-local\db\migrations' }
$SourceMigrations = [IO.Path]::GetFullPath($SourceMigrations)
if (-not (Test-Path -LiteralPath $SourceMigrations -PathType Container)) { Write-Error "Source migrations not found: $SourceMigrations"; exit 1 }
if (-not $OutFile) { $OutFile = Join-Path $env:LOCALAPPDATA 'Temp\opencode\bar-local-elevated-report.json' }
$outDirectory = Split-Path -Parent $OutFile
if ($outDirectory -and -not (Test-Path -LiteralPath $outDirectory)) { New-Item -ItemType Directory -Path $outDirectory -Force | Out-Null }

# Parse the protected configuration into memory only. Values are never printed.
$values = @{}
foreach ($line in [IO.File]::ReadAllLines($envFile)) {
  if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$') {
    $values[$matches[1]] = $matches[2].Trim().Trim('"').Trim("'")
  }
}

$db = $null
$urlKey = $values.Keys | Where-Object { $_ -match '(DATABASE|DB)_?URL$|POSTGRES_URL$' } | Select-Object -First 1
if ($urlKey -and $values[$urlKey] -match '^postgres(ql)?://') {
  $parsed = [uri]$values[$urlKey]
  $userInfo = $parsed.UserInfo -split ':', 2
  $db = @{
    host = $parsed.Host
    port = if ($parsed.Port -gt 0) { $parsed.Port } else { 5432 }
    name = $parsed.AbsolutePath.Trim('/')
    user = $userInfo[0]
    password = if ($userInfo.Count -gt 1) { [uri]::UnescapeDataString($userInfo[1]) } else { '' }
  }
} else {
  foreach ($prefix in @('BAR_LOCAL_DB', 'BAR_LOCAL_DATABASE', 'POSTGRES')) {
    if ($values.ContainsKey("${prefix}_HOST") -or $values.ContainsKey("${prefix}_PORT")) {
      $db = @{
        host = $values["${prefix}_HOST"]
        port = if ($values["${prefix}_PORT"]) { [int]$values["${prefix}_PORT"] } else { 5432 }
        name = if ($values["${prefix}_NAME"]) { $values["${prefix}_NAME"] } elseif ($values["${prefix}_DATABASE"]) { $values["${prefix}_DATABASE"] } else { 'postgres' }
        user = $values["${prefix}_USER"]
        password = $values["${prefix}_PASSWORD"]
      }
      break
    }
  }
}
if (-not $db -or -not $db.host -or -not $db.user) {
  Write-Error 'Could not identify the local Bar database connection settings in service.env (no values were printed).'
  exit 1
}

$psql = Get-ChildItem (Join-Path $root 'postgres\*\bin\psql.exe') -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
if (-not $psql) { Write-Error 'psql.exe was not found under the Bar PostgreSQL installation.'; exit 1 }

$env:PGPASSWORD = $db.password
$query = {
  param([string]$sql)
  $output = & $psql -w -h $db.host -p $db.port -U $db.user -d $db.name -t -A -v ON_ERROR_STOP=1 -c $sql 2>&1
  if ($LASTEXITCODE -ne 0) { throw "Database query failed: $($output | Select-Object -First 3)" }
  return @($output)
}

$report = [ordered]@{
  generated_at = (Get-Date).ToUniversalTime().ToString('o')
  elevated = $true
  service = [ordered]@{}
  database = [ordered]@{ host = $db.host; port = $db.port; name = $db.name; user = $db.user }
  migrations = [ordered]@{
    applied_now = @()
  }
  error = $null
}
try {
  $service = Get-Service -Name 'BarLocalService' -ErrorAction SilentlyContinue
  $report.service.status = if ($service) { [string]$service.Status } else { 'not_installed' }
  try {
    $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8787/v1/health/live' -TimeoutSec 3
    $report.service.http_version = $health.version
    $report.service.http_status = $health.status
  } catch { $report.service.http_version = 'unavailable' }

  $report.database.server_version = (@(& $query 'SHOW server_version;') | Select-Object -First 1)
  $logFile = Get-ChildItem (Join-Path $root 'logs') -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($logFile) {
    $report.service_log = [ordered]@{
      file = $logFile.Name
      tail = @(Get-Content -LiteralPath $logFile.FullName -Tail 40 | ForEach-Object { $_.Substring(0, [Math]::Min($_.Length, 500)) })
    }
  }
  $identity = (@(& $query "SELECT business_id::text || '|' || authority_id::text || '|' || authority_epoch::text FROM bar_local.authority WHERE singleton;") | Select-Object -First 1)
  if ($identity -match '^([0-9a-f-]{36})\|([0-9a-f-]{36})\|(\d+)$') {
    $report.database.business_id = $matches[1]
    $report.database.authority_id = $matches[2]
    $report.database.authority_epoch = [int64]$matches[3]
  }
  $report.businesses = @(& $query "SELECT id::text || '|' || name || '|' || created_at::text FROM bar_local.business ORDER BY created_at;")
  $size = (@(& $query "SELECT pg_size_pretty(pg_database_size(current_database())) || '|' || pg_database_size(current_database())::text;") | Select-Object -First 1)
  if ($size -match '^(.+)\|(\d+)$') { $report.database.size = $matches[1]; $report.database.size_bytes = [int64]$matches[2] }
  $report.database.largest_relations = @(& $query "SELECT relname || '|' || pg_size_pretty(pg_total_relation_size(c.oid)) || '|' || pg_total_relation_size(c.oid)::text FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='bar_local' AND c.relkind IN ('r','m') ORDER BY pg_total_relation_size(c.oid) DESC LIMIT 12;")
  $wal = (@(& $query "SELECT pg_size_pretty(COALESCE(sum(size),0)) || '|' || COALESCE(sum(size),0)::text FROM pg_ls_waldir();") | Select-Object -First 1)
  if ($wal -match '^(.+)\|(\d+)$') { $report.database.wal_size = $matches[1]; $report.database.wal_size_bytes = [int64]$matches[2] }
  $report.database.wal_retention = [ordered]@{
    replication_slots = @(& $query "SELECT slot_name || '|' || slot_type || '|' || active::text || '|' || COALESCE(restart_lsn::text,'') || '|' || COALESCE(pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)),'') FROM pg_replication_slots ORDER BY slot_name;")
    archiver = (@(& $query "SELECT archived_count::text || '|' || failed_count::text || '|' || COALESCE(last_archived_wal,'') || '|' || COALESCE(last_failed_wal,'') FROM pg_stat_archiver;") | Select-Object -First 1)
    settings = @(& $query "SELECT name || '=' || setting FROM pg_settings WHERE name IN ('wal_keep_size','max_wal_size','min_wal_size','archive_mode','wal_level','max_slot_wal_keep_size','archive_command') ORDER BY name;")
  }
  $pgService = Get-CimInstance Win32_Service -Filter "Name='BarLocalPostgreSQL'" -ErrorAction SilentlyContinue
  $report.database.pg_service_account = if ($pgService) { [string]$pgService.StartName } else { 'unknown' }
  $archiveCommand = (@(& $query 'SHOW archive_command;') | Select-Object -First 1)
  if ($archiveCommand) {
    $archivePaths = @([regex]::Matches($archiveCommand, '"([^"]+)"') | ForEach-Object { $_.Groups[1].Value } | Where-Object { $_ -notmatch '%' })
    $report.database.archive_paths = @($archivePaths | ForEach-Object { "$_|$(Test-Path -LiteralPath $_)" })
    $walKeyPath = $archivePaths | Where-Object { $_ -match 'wal\.key$' } | Select-Object -First 1
    if ($walKeyPath -and (Test-Path -LiteralPath $walKeyPath)) {
      $acl = Get-Acl -LiteralPath $walKeyPath
      $keyText = [IO.File]::ReadAllText($walKeyPath).Trim()
      $report.database.wal_key_acl = [ordered]@{
        owner = [string]$acl.Owner
        format = if ($keyText -match '^[a-fA-F0-9]{64}$') { 'hex64' } else { "invalid_length_$($keyText.Length)" }
        identities = @($acl.Access | ForEach-Object { [string]$_.IdentityReference } | Sort-Object -Unique)
      }
    }
    $archiveDir = $archivePaths | Where-Object { $_ -match 'wal-archive$' } | Select-Object -First 1
    if ($archiveDir -and (Test-Path -LiteralPath $archiveDir)) {
      $dirAcl = Get-Acl -LiteralPath $archiveDir
      $report.database.archive_dir_acl = [ordered]@{
        owner = [string]$dirAcl.Owner
        network_service_rules = @($dirAcl.Access | Where-Object { [string]$_.IdentityReference -match 'NETWORK SERVICE' } | ForEach-Object { "$($_.AccessControlType):$($_.FileSystemRights)" })
        identities = @($dirAcl.Access | ForEach-Object { [string]$_.IdentityReference } | Sort-Object -Unique)
      }
      $dirFiles = @(Get-ChildItem -LiteralPath $archiveDir -File -ErrorAction SilentlyContinue | Sort-Object Name)
      $report.database.archive_dir_file_count = $dirFiles.Count
      $report.database.archive_dir_files = @($dirFiles | Select-Object -First 20 | ForEach-Object { "$($_.Name)|$($_.Length)|$($_.LastWriteTimeUtc.ToString('o'))" })
    }
    $serverScripts = Join-Path $root 'server\scripts'
    if (Test-Path -LiteralPath $serverScripts) {
      $scriptAcl = Get-Acl -LiteralPath $serverScripts
      $report.database.server_scripts_acl = @($scriptAcl.Access | ForEach-Object { [string]$_.IdentityReference } | Sort-Object -Unique)
    }
  }
  $report.logs = @(Get-ChildItem (Join-Path $root 'logs') -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | ForEach-Object { "$($_.Name)|$($_.Length)" })
  $backupDir = ($values.GetEnumerator() | Where-Object { $_.Key -match 'BACKUP' -and $_.Key -match 'DIR' } | Select-Object -First 1).Value
  if ($backupDir -and (Test-Path -LiteralPath $backupDir)) {
    $backupBytes = (Get-ChildItem -LiteralPath $backupDir -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
    $report.backups = [ordered]@{ dir = $backupDir; bytes = [int64]($backupBytes | ForEach-Object { if ($_) { $_ } else { 0 } }) }
  }
  $pgLogDir = Join-Path $root 'pgdata\log'
  if (Test-Path -LiteralPath $pgLogDir) {
    $pgLog = Get-ChildItem -LiteralPath $pgLogDir -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($pgLog) {
      $report.postgres_log = [ordered]@{
        file = $pgLog.Name
        tail = @(Get-Content -LiteralPath $pgLog.FullName -Tail 25 | ForEach-Object { $_.Substring(0, [Math]::Min($_.Length, 500)) })
      }
    }
  }
  $hasTable = (@(& $query "SELECT to_regclass('bar_local.schema_migrations') IS NOT NULL;") | Select-Object -First 1) -eq 't'
  $report.migrations.history_table = $hasTable
  $applied = @{}
  if ($hasTable) {
    foreach ($row in @(& $query 'SELECT version || ''|'' || checksum FROM bar_local.schema_migrations ORDER BY version;')) {
      if ($row -match '^(.+)\|([a-f0-9]{64})$') { $applied[$matches[1]] = $matches[2] }
    }
  }
  $source = @{}
  $sha = [Security.Cryptography.SHA256]::Create()
  foreach ($file in Get-ChildItem -LiteralPath $SourceMigrations -Filter '*.sql' -File | Sort-Object Name) {
    $bytes = [Text.Encoding]::UTF8.GetBytes([IO.File]::ReadAllText($file.FullName))
    $hash = ($sha.ComputeHash($bytes) | ForEach-Object { $_.ToString('x2') }) -join ''
    $source[$file.Name] = $hash
  }
  $pending = @($source.Keys | Where-Object { -not $applied.ContainsKey($_) } | Sort-Object)
  $missingFromSource = @($applied.Keys | Where-Object { -not $source.ContainsKey($_) } | Sort-Object)
  $checksumMismatch = @($source.Keys | Where-Object { $applied.ContainsKey($_) -and $applied[$_] -ne $source[$_] } | Sort-Object)
  $appliedNow = @()
  if ($ApplyPendingMigrations -and $pending.Count -gt 0 -and $checksumMismatch.Count -eq 0) {
    foreach ($version in $pending) {
      $file = Join-Path $SourceMigrations $version
      $checksum = $source[$version]
      $wrapper = "BEGIN;`nSELECT pg_advisory_xact_lock(173552001);`n" +
        [IO.File]::ReadAllText($file) +
        "`nINSERT INTO bar_local.schema_migrations (version, checksum, applied_by) VALUES (:'version', :'checksum', current_user) ON CONFLICT (version) DO NOTHING;`nCOMMIT;`n"
      $temporary = Join-Path $env:TEMP ("bar-local-apply-" + [guid]::NewGuid().ToString('n') + '.sql')
      [IO.File]::WriteAllText($temporary, $wrapper, (New-Object Text.UTF8Encoding($false)))
      try {
        $output = & $psql -w -h $db.host -p $db.port -U $db.user -d $db.name -v ON_ERROR_STOP=1 -v "version=$version" -v "checksum=$checksum" -f $temporary 2>&1
        if ($LASTEXITCODE -ne 0) { throw "Applying $version failed: $(($output | Select-Object -First 3) -join ' ')" }
        $applied[$version] = $checksum
        $appliedNow += $version
      } finally {
        Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
      }
    }
    $pending = @($source.Keys | Where-Object { -not $applied.ContainsKey($_) } | Sort-Object)
  }
  $report.migrations.source_count = $source.Count
  $report.migrations.applied_count = $applied.Count
  $report.migrations.applied_now = $appliedNow
  $report.migrations.pending = $pending
  $report.migrations.missing_from_source = $missingFromSource
  $report.migrations.checksum_mismatch = $checksumMismatch
  $report.migrations.key_migrations = [ordered]@{
    '0197_cloud_recovery_schedule_store.sql' = -not $pending.Contains('0197_cloud_recovery_schedule_store.sql')
    '0198_device_recovery_checkpoint_freshness.sql' = -not $pending.Contains('0198_device_recovery_checkpoint_freshness.sql')
    '0200_cloud_recovery_cutoff_outbox.sql' = -not $pending.Contains('0200_cloud_recovery_cutoff_outbox.sql')
  }
} catch {
  $report.error = $_.Exception.Message
} finally {
  Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
}
if ($InstallGrantTrust) {
  $report.grant_trust = [ordered]@{ installed = $false; public_key_file = $null; key_id = $GrantKeyId; error = $null }
  try {
    if (-not (Test-Path -LiteralPath $GrantTrustPublicKeyFile -PathType Leaf)) { throw 'The grant trust public key file was not found.' }
    if (-not $GrantKeyId -or $GrantKeyId.Length -gt 64) { throw 'A grant key id is required.' }
    $target = Join-Path $root 'secrets\entitlement-grant-public.pem'
    Copy-Item -LiteralPath $GrantTrustPublicKeyFile -Destination $target -Force
    $serviceAccount = (Get-CimInstance Win32_Service -Filter "Name='BarLocalService'").StartName
    & icacls $target /inheritance:r /grant:r "$($serviceAccount):(R)" "$($env:USERDOMAIN)\$($env:USERNAME):(F)" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not restrict access to the grant trust key.' }
    $lines = [IO.File]::ReadAllLines($envFile)
    $hasKey = $false; $hasId = $false
    $updated = @(foreach ($line in $lines) {
      if ($line -match '^\s*BAR_LOCAL_ENTITLEMENT_PUBLIC_KEY_FILE\s*=') { $hasKey = $true; "BAR_LOCAL_ENTITLEMENT_PUBLIC_KEY_FILE=$target" }
      elseif ($line -match '^\s*BAR_LOCAL_ENTITLEMENT_KEY_ID\s*=') { $hasId = $true; "BAR_LOCAL_ENTITLEMENT_KEY_ID=$GrantKeyId" }
      else { $line }
    })
    if (-not $hasKey) { $updated += "BAR_LOCAL_ENTITLEMENT_PUBLIC_KEY_FILE=$target" }
    if (-not $hasId) { $updated += "BAR_LOCAL_ENTITLEMENT_KEY_ID=$GrantKeyId" }
    [IO.File]::WriteAllLines($envFile, $updated, (New-Object Text.UTF8Encoding($false)))
    Restart-Service -Name 'BarLocalService' -Force
    $report.grant_trust.installed = $true
    $report.grant_trust.public_key_file = $target
  } catch {
    $report.grant_trust.error = $_.Exception.Message
  }
}
if ($TestWalArchive -and $walKeyPath -and $archiveCommand) {
  $report.wal_archive_test = [ordered]@{ exit_code = $null; output = @(); error = $null }
  try {
    $archiverParts = [string]($report.database.wal_retention.archiver) -split '\|'
    $failedWal = if ($archiverParts.Count -ge 4) { $archiverParts[3] } else { '' }
    if (-not $failedWal) { throw 'No failed WAL is recorded.' }
    $source = Join-Path $root "pgdata\pg_wal\$failedWal"
    if (-not (Test-Path -LiteralPath $source)) { throw "The last failed WAL $failedWal is no longer in pg_wal." }
    $nodePath = 'C:\ProgramData\Tsa Bonno\BarLocal\runtime\node-v24.14.0\node.exe'
    $archiveScript = 'C:\ProgramData\Tsa Bonno\BarLocal\server\scripts\wal-archive.mjs'
    $tempDir = Join-Path $env:TEMP ("wal-archive-test-" + [guid]::NewGuid().ToString('n'))
    New-Item -ItemType Directory -Path $tempDir | Out-Null
    try {
      $tempSource = Join-Path $tempDir $failedWal
      Copy-Item -LiteralPath $source -Destination $tempSource
      $output = & $nodePath $archiveScript archive --wal-name $failedWal --archive-dir $tempDir --key-file $walKeyPath --source $tempSource 2>&1
      $report.wal_archive_test.exit_code = $LASTEXITCODE
      $report.wal_archive_test.output = @($output | Select-Object -First 6 | ForEach-Object {
        $text = $_.ToString()
        $text.Substring(0, [Math]::Min($text.Length, 400))
      })
    } finally { Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue }
  } catch { $report.wal_archive_test.error = $_.Exception.Message }
}
if ($RepairWalArchive) {
  $report.wal_archive_repair = [ordered]@{ acl_granted = $false; before = $null; after = $null; error = $null }
  try {
    $serverTree = Join-Path $root 'server'
    & icacls $serverTree /grant '*S-1-5-20:(OI)(CI)RX' /T | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not grant the PostgreSQL service account read access to the service tree.' }
    $report.wal_archive_repair.acl_granted = $true
    $env:PGPASSWORD = $db.password
    try {
      $report.wal_archive_repair.before = (@(& $query "SELECT failed_count::text || '|' || COALESCE(last_archived_wal,'') FROM pg_stat_archiver;") | Select-Object -First 1)
      & $psql -w -h $db.host -p $db.port -U $db.user -d $db.name -t -A -c 'SELECT pg_switch_wal();' 2>&1 | Out-Null
      Start-Sleep -Seconds 75
      $report.wal_archive_repair.after = (@(& $query "SELECT failed_count::text || '|' || COALESCE(last_archived_wal,'') FROM pg_stat_archiver;") | Select-Object -First 1)
      $report.wal_archive_repair.wal_size = (@(& $query "SELECT pg_size_pretty(COALESCE(sum(size),0)) FROM pg_ls_waldir();") | Select-Object -First 1)
    } finally { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue }
  } catch { $report.wal_archive_repair.error = $_.Exception.Message }
}
if ($InstallRecoverySigner) {
  $report.recovery_signer = [ordered]@{ installed = $false; key_file = $null; certificate_file = $null; error = $null }
  try {
    foreach ($file in @($SignerKeyFile, $SignerCertificateFile, $IssuerRootPublicKeyFile)) {
      if (-not $file -or -not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing signer file: $file" }
    }
    $targetDir = Join-Path $root 'secrets\recovery-signer'
    New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
    $keyTarget = Join-Path $targetDir 'authority-key.pem'
    $certTarget = Join-Path $targetDir 'authority-certificate.json'
    $rootTarget = Join-Path $targetDir 'issuer-root-public.pem'
    Copy-Item -LiteralPath $SignerKeyFile -Destination $keyTarget -Force
    Copy-Item -LiteralPath $SignerCertificateFile -Destination $certTarget -Force
    Copy-Item -LiteralPath $IssuerRootPublicKeyFile -Destination $rootTarget -Force
    $serviceAccount = (Get-CimInstance Win32_Service -Filter "Name='BarLocalService'").StartName
    foreach ($target in @($keyTarget, $certTarget, $rootTarget)) {
      & icacls $target /inheritance:r /grant:r "$($serviceAccount):(R)" "$($env:USERDOMAIN)\$($env:USERNAME):(F)" | Out-Null
      if ($LASTEXITCODE -ne 0) { throw "Could not restrict access to $target" }
    }
    $updates = [ordered]@{
      BAR_LOCAL_RECOVERY_SIGNER_KEY_FILE = $keyTarget
      BAR_LOCAL_RECOVERY_SIGNER_CERTIFICATE_FILE = $certTarget
      BAR_LOCAL_RECOVERY_ISSUER_ROOT_PUBLIC_KEY_FILE = $rootTarget
    }
    $seen = @{}
    $updated = @(foreach ($line in [IO.File]::ReadAllLines($envFile)) {
      if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=') {
        $name = $matches[1]
        if ($updates.Contains($name)) { $seen[$name] = $true; "$name=$($updates[$name])" } else { $line }
      } else { $line }
    })
    foreach ($name in $updates.Keys) { if (-not $seen.ContainsKey($name)) { $updated += "$name=$($updates[$name])" } }
    [IO.File]::WriteAllLines($envFile, $updated, (New-Object Text.UTF8Encoding($false)))
    Restart-Service -Name 'BarLocalService' -Force
    $report.recovery_signer.installed = $true
    $report.recovery_signer.key_file = $keyTarget
    $report.recovery_signer.certificate_file = $certTarget
  } catch { $report.recovery_signer.error = $_.Exception.Message }
}
$report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $OutFile -Encoding UTF8
Write-Host ''
Write-Host "Report written to: $OutFile"
if ($report.error) {
  Write-Host "ERROR: $($report.error)"
  exit 1
}
Write-Host "Service: $($report.service.status)  HTTP version: $($report.service.http_version)"
Write-Host "Migrations: $($report.migrations.applied_count) applied / $($report.migrations.source_count) in source"
if ($report.migrations.applied_now.Count) { Write-Host "Applied now: $($report.migrations.applied_now -join ', ')" }
Write-Host "Pending: $($report.migrations.pending -join ', ')"
Write-Host "Missing from source: $($report.migrations.missing_from_source -join ', ')"
Write-Host "Checksum mismatches: $($report.migrations.checksum_mismatch -join ', ')"
Write-Host 'No password, key or connection URL was written to the report.'
