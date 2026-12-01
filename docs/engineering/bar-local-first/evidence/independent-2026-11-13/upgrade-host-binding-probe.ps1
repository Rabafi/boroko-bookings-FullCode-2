# Read-only reviewer probe. Extracts only one function; never runs maintenance,
# reads secrets, elevates, connects to PostgreSQL or invokes a real program.
$ErrorActionPreference = 'Stop'
$repository = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\..\..'))
$sourcePath = Join-Path $repository '.tmp\bar-local-maintenance\upgrade-saved-install.ps1'
$probeTokens = $null
$probeErrors = $null
$tree = [System.Management.Automation.Language.Parser]::ParseFile($sourcePath, [ref]$probeTokens, [ref]$probeErrors)
if ($probeErrors.Count) { throw 'Maintenance source does not parse.' }
$definition = $tree.Find({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Invoke-Psql'}, $true)
if ($null -eq $definition) { throw 'Expected Invoke-Psql definition is absent.' }
Invoke-Expression $definition.Extent.Text
function ReviewOnlyProgram { throw 'PROGRAM_MUST_NOT_RUN' }
try {
    Invoke-Psql 'ReviewOnlyProgram' '127.0.0.1' 55432 'review' 'postgres' 'SELECT 1'
    throw 'Expected binding rejection was not reproduced.'
}
catch {
    if ($_.FullyQualifiedErrorId -ne 'VariableNotWritable') { throw }
    [pscustomobject]@{
        reproduced_bug = $true
        error_type = $_.FullyQualifiedErrorId
        message = $_.Exception.Message
        real_program_or_database_called = $false
    } | ConvertTo-Json -Compress
}
