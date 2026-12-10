param(
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$TauriArgs = @()
)

$ErrorActionPreference = 'Stop'

function Test-NodeVersion([string]$Executable) {
    $versionText = & $Executable --version
    $version = $null
    if ($LASTEXITCODE -ne 0 -or ![version]::TryParse(($versionText -replace '^v', ''), [ref]$version)) {
        return $false
    }
    return ($version.Major -eq 22 -and $version -ge [version]'22.22.2') -or
        ($version.Major -eq 24 -and $version -ge [version]'24.15.0') -or
        $version.Major -ge 26
}

$projectPath = Join-Path $PSScriptRoot 'src'
$systemNode = Get-Command node.exe -ErrorAction SilentlyContinue
$nodeCandidates = @(
    if ($systemNode) { $systemNode.Source }
    Get-ChildItem -Path (Join-Path $PSScriptRoot '.local/node-v*-win-*/node.exe') -File -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty FullName
)
$nodePath = $nodeCandidates | Where-Object { Test-NodeVersion $_ } | Select-Object -First 1
if (!$nodePath) {
    throw 'Install Node.js 22.22.2+, 24.15.0+, or 26+ (see src/package.json engines).'
}
$npmPath = Join-Path (Split-Path -Parent $nodePath) 'npm.cmd'
if (!(Test-Path -LiteralPath $npmPath)) { throw "npm.cmd not found next to $nodePath" }
foreach ($command in @('cargo', 'git')) {
    if (!(Get-Command $command -ErrorAction SilentlyContinue)) {
        throw "$command is required. Install it and reopen PowerShell."
    }
}

$originalPath = $env:PATH
Push-Location -LiteralPath $projectPath
try {
    $env:PATH = (Split-Path -Parent $nodePath) + [IO.Path]::PathSeparator + $originalPath
    Write-Host "Using Node: $nodePath"
    if (!(Test-Path -LiteralPath 'node_modules/.bin/tauri.cmd') -or
        !(Test-Path -LiteralPath 'node_modules/.bin/vite.cmd')) {
        Write-Host 'Installing frontend dependencies...'
        & $npmPath ci
        if ($LASTEXITCODE -ne 0) { throw "npm ci failed (exit code $LASTEXITCODE)." }
    }
    Write-Host 'Starting RepoNook in debug mode. Press Ctrl+C to stop.'
    & $npmPath run tauri -- dev @TauriArgs
    $exitCode = $LASTEXITCODE
}
finally {
    $env:PATH = $originalPath
    Pop-Location
}
exit $exitCode
