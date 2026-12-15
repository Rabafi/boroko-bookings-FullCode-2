import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const root = process.cwd()
const installer = readFileSync(path.join(root, 'services/bar-local/packaging/windows/install-server.ps1'), 'utf8')

test('explicit Bar service upgrades can preserve the existing PostgreSQL configuration', () => {
  assert.match(installer, /\[switch\]\$PreservePostgresConfiguration/)
  assert.match(installer, /if \(\$PreservePostgresConfiguration -and -not \$Upgrade\)[\s\S]*?-PreservePostgresConfiguration is available only/)

  const branchStart = installer.indexOf('if ($PreservePostgresConfiguration) {')
  const preservedMessage = installer.indexOf('Preserving the existing PostgreSQL configuration', branchStart)
  const elseBranch = installer.indexOf('\n    else {', preservedMessage)
  const configureCall = installer.indexOf("& (Join-Path $PSScriptRoot 'configure-postgres.ps1') @configureArguments", elseBranch)
  const branchEnd = installer.indexOf("$pgService = Get-Service -Name $PgServiceName", configureCall)
  assert.ok(branchStart >= 0 && preservedMessage > branchStart && elseBranch > preservedMessage && configureCall > elseBranch && branchEnd > configureCall, 'preserve/configure branches should both remain explicit')
  assert.doesNotMatch(installer.slice(branchStart, elseBranch), /configure-postgres\.ps1/)
})

test('an install update keeps configured backup retention and authority topology values', () => {
  assert.match(installer, /BAR_LOCAL_BACKUP_RETENTION_HOURLY\s*=\s*\[string\]\(Get-EnvValue -Values \$existingEnvironment/)
  assert.match(installer, /BAR_LOCAL_BACKUP_RETENTION_DAILY\s*=\s*\[string\]\(Get-EnvValue -Values \$existingEnvironment/)
  assert.match(installer, /BAR_LOCAL_BACKUP_RETENTION_WEEKLY\s*=\s*\[string\]\(Get-EnvValue -Values \$existingEnvironment/)
  assert.match(installer, /BAR_LOCAL_NETWORK_ROLE\s*=\s*\[string\]\(Get-EnvValue -Values \$existingEnvironment/)
  assert.match(installer, /BAR_LOCAL_REPLICATION_COORDINATOR\s*=\s*\[string\]\(Get-EnvValue -Values \$existingEnvironment/)
  assert.match(installer, /\[switch\]\$SkipBackupTask/)
})

test('the real Windows environment writer retains recovery settings and rejects newlines', { skip: process.platform !== 'win32' }, () => {
  const encodedPath = Buffer.from(path.join(root, 'services/bar-local/packaging/windows/install-server.ps1')).toString('base64')
  const script = `
$file = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedPath}'))
$tokens = $null; $errors = $null
$tree = [System.Management.Automation.Language.Parser]::ParseFile($file, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw 'Installer parse failed' }
$definition = $tree.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'New-ServiceEnvContent' }, $true)
. ([scriptblock]::Create($definition.Extent.Text))
$values = @{ BAR_LOCAL_ADMIN_DATABASE_URL='postgresql://fixture'; BAR_LOCAL_PHYSICAL_RECOVERY_ENABLED='0'; BAR_LOCAL_WAL_ARCHIVE_DIR='C:\\fixture\\wal'; BAR_LOCAL_BACKUP_TASK_STATE_FILE='C:\\fixture\\task.json'; BAR_LOCAL_BACKUP_RETENTION_HOURLY='13'; BAR_LOCAL_NETWORK_ROLE='single_host' }
$text = New-ServiceEnvContent -Values $values
$rejected = $false
try { $null = New-ServiceEnvContent -Values @{ BAR_LOCAL_DB_NAME=('bad' + [char]10 + 'value') } } catch { $rejected = $true }
if (-not $rejected) { throw 'Multiline value accepted' }
[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text))
`
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, result.stderr)
  const text = Buffer.from(result.stdout.trim(), 'base64').toString('utf8')
  for (const expected of ['BAR_LOCAL_ADMIN_DATABASE_URL=postgresql://fixture', 'BAR_LOCAL_PHYSICAL_RECOVERY_ENABLED=0', 'BAR_LOCAL_WAL_ARCHIVE_DIR=C:\\fixture\\wal', 'BAR_LOCAL_BACKUP_TASK_STATE_FILE=C:\\fixture\\task.json', 'BAR_LOCAL_BACKUP_RETENTION_HOURLY=13', 'BAR_LOCAL_NETWORK_ROLE=single_host']) {
    assert.ok(text.split(/\r?\n/).includes(expected), expected)
  }
})
