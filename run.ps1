param(
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$TauriArgs = @()
)

$ErrorActionPreference = 'Stop'

$projectPath = Join-Path $PSScriptRoot 'src'
foreach ($command in @('cargo', 'git')) {
    if (!(Get-Command $command -ErrorAction SilentlyContinue)) {
        throw "$command is required. Install it and reopen PowerShell."
    }
}

$nodeDir = & (Join-Path $PSScriptRoot 'install.ps1') -IfNeeded
$npmPath = Join-Path $nodeDir 'npm.cmd'
$originalPath = $env:PATH
Push-Location -LiteralPath $projectPath
try {
    $env:PATH = $nodeDir + [IO.Path]::PathSeparator + $originalPath
    Write-Host 'Starting RepoNook in debug mode. Press Ctrl+C to stop.'
    & $npmPath run tauri -- dev @TauriArgs
    $exitCode = $LASTEXITCODE
}
finally {
    $env:PATH = $originalPath
    Pop-Location
}
exit $exitCode
