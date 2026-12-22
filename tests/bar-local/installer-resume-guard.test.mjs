import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { spawnSync } from 'node:child_process'

const installer = resolve('services/bar-local/packaging/windows/install-server.ps1')
const source = readFileSync(installer, 'utf8').replaceAll('\r\n', '\n')

test('all initialized upgrades require queue attestation and restored checkpoint before copying', () => {
  const guard = source.indexOf('if ($Upgrade) {\n    # ResumeExisting')
  const copy = source.indexOf('Copy-ServiceTree -Source $ServiceRoot')
  const recheck = source.indexOf('$NodePath $upgradePreflight recheck')
  assert.ok(guard >= 0 && copy > guard && recheck > guard && recheck < copy)
  const block = source.slice(guard, source.indexOf('if ($PreservePostgresConfiguration', guard))
  assert.match(block, /if \(-not \$ConfirmDeviceQueuesReconciled\)/)
  assert.match(block, /service\.env/)
  assert.match(block, /\$NodePath \$upgradePreflight prepare/)
  assert.doesNotMatch(block, /-not \$ResumeExisting|PSBoundParameters/)
})

test('saved retries cannot bypass confirmation or checkpoint verification', { skip: process.platform !== 'win32' }, () => {
  const ps = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const quoted = "'" + installer.replaceAll("'", "''") + "'"
  const script = `
$ErrorActionPreference='Stop'
$ast=[System.Management.Automation.Language.Parser]::ParseFile(${quoted},[ref]$null,[ref]$null)
$resume=$ast.Find({param($n) $n -is [System.Management.Automation.Language.IfStatementAst] -and $n.Clauses[0].Item1.Extent.Text -eq '$ResumeExisting'},$true)
$guard=$ast.Find({param($n) $n -is [System.Management.Automation.Language.IfStatementAst] -and $n.Clauses[0].Item1.Extent.Text -eq '$Upgrade' -and $n.Extent.Text.Contains('prepare-server-upgrade.mjs')},$true)
if (!$resume -or !$guard) { throw 'Installer guard not found' }
function Write-Step { param($Text) }
function Test-Path { return $true }
function Invoke-WithEnvironment { param($Environment,$ScriptBlock) $script:called++; return '{"checkpoint":"fixture"}' }
$InstallDir='C:\\fixture'; $ServiceRoot='C:\\fixture'; $DbName='fixture'; $DbPort=5432; $PgDataDir='C:\\fixture'
$results=@()
foreach ($scenario in @('fresh','unconfirmed','missing-env','confirmed')) {
  $ResumeExisting=$true; $Upgrade=$false; $InitDb=$false; $pgInitialized=($scenario -ne 'fresh')
  $ConfirmDeviceQueuesReconciled=($scenario -ne 'unconfirmed')
  $existingEnvironment=@{}
  if ($scenario -eq 'confirmed') { $existingEnvironment['BAR_LOCAL_ADMIN_DATABASE_URL']='fixture' }
  $called=0; $upgradeProof=$null; $failure=''
  try { Invoke-Expression $resume.Extent.Text; Invoke-Expression $guard.Extent.Text }
  catch { $failure=$_.Exception.Message }
  $results+=@{ scenario=$scenario; called=$called; failure=$failure; proof=($null -ne $upgradeProof) }
}
$results | ConvertTo-Json -Compress
`
  const result = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { encoding: 'utf8', windowsHide: true, timeout: 20000 })
  assert.equal(result.status, 0, result.stderr)
  const [fresh, unconfirmed, missing, confirmed] = JSON.parse(result.stdout.trim())
  assert.deepEqual(fresh, { scenario: 'fresh', called: 0, failure: '', proof: false })
  assert.match(unconfirmed.failure, /ConfirmDeviceQueuesReconciled/)
  assert.equal(unconfirmed.called, 0)
  assert.match(missing.failure, /service\.env/)
  assert.equal(missing.called, 0)
  assert.deepEqual(confirmed, { scenario: 'confirmed', called: 1, failure: '', proof: true })
})
