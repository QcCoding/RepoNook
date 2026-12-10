[CmdletBinding()]
param(
    [datetime]$BuildTime = (Get-Date),
    [switch]$NoBundle,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$stamp = $BuildTime.ToString('yyMMddHH', [Globalization.CultureInfo]::InvariantCulture)
$releaseVersion = "1.0.0.$stamp"
# Tauri requires SemVer. Non-numeric metadata also avoids overflowing Windows'
# 16-bit native version fields; release filenames retain the requested version.
$tauriVersion = "1.0.0+build.$stamp"
$projectPath = Join-Path $PSScriptRoot 'src'
$outputPath = Join-Path $PSScriptRoot "artifacts/$releaseVersion"

if ($DryRun) {
    [pscustomobject]@{
        Version = $releaseVersion
        TauriVersion = $tauriVersion
        BuildTime = $BuildTime.ToString('o')
        OutputDirectory = $outputPath
        Bundle = if ($NoBundle) { 'none' } else { 'nsis' }
    }
    return
}

if ($env:OS -ne 'Windows_NT') { throw 'This release script builds Windows executables and NSIS installers.' }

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

$systemNode = Get-Command node.exe -ErrorAction SilentlyContinue
$nodeCandidates = @(
    if ($systemNode) { $systemNode.Source }
    Get-ChildItem -Path (Join-Path $PSScriptRoot '.local/node-v*-win-*/node.exe') -File -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty FullName
)
$nodePath = $nodeCandidates | Where-Object { Test-NodeVersion $_ } | Select-Object -First 1
if (!$nodePath) { throw 'Install Node.js 22.22.2+, 24.15.0+, or 26+ (see src/package.json engines).' }
$npmPath = Join-Path (Split-Path -Parent $nodePath) 'npm.cmd'
if (!(Test-Path -LiteralPath $npmPath)) { throw "npm.cmd not found next to $nodePath" }
foreach ($command in @('cargo', 'rustc', 'git')) {
    if (!(Get-Command $command -ErrorAction SilentlyContinue)) { throw "$command is required. Install it and reopen PowerShell." }
}

$originalPath = $env:PATH
$configPath = Join-Path ([IO.Path]::GetTempPath()) ("reponook-release-{0}.json" -f [guid]::NewGuid())
Push-Location -LiteralPath $projectPath
try {
    $env:PATH = (Split-Path -Parent $nodePath) + [IO.Path]::PathSeparator + $originalPath
    $rustInfo = & rustc -vV
    if ($LASTEXITCODE -ne 0) { throw "rustc failed (exit code $LASTEXITCODE)." }
    $target = ($rustInfo | Where-Object { $_ -match '^host: ' }) -replace '^host: ', ''
    if (!$target -or $target -notmatch '-windows-') { throw "Unsupported release target: $target" }
    $architecture = ($target -split '-')[0]
    $metadataText = & cargo metadata --manifest-path src-tauri/Cargo.toml --no-deps --format-version 1
    if ($LASTEXITCODE -ne 0) { throw "cargo metadata failed (exit code $LASTEXITCODE)." }
    $metadata = $metadataText | ConvertFrom-Json
    $package = $metadata.packages | Where-Object { $_.name -eq 'reponook-desktop' }
    $binary = $package.targets | Where-Object { $_.kind -contains 'bin' } | Select-Object -First 1
    if (!$binary) { throw 'Cannot find the desktop binary in Cargo metadata.' }
    $buildPath = Join-Path $metadata.target_directory "$target/release"

    if (!(Test-Path -LiteralPath 'node_modules/.bin/tauri.cmd') -or
        !(Test-Path -LiteralPath 'node_modules/.bin/vite.cmd')) {
        Write-Host 'Installing frontend dependencies...'
        & $npmPath ci
        if ($LASTEXITCODE -ne 0) { throw "npm ci failed (exit code $LASTEXITCODE)." }
    }

    $config = @{ version = $tauriVersion } | ConvertTo-Json -Compress
    [IO.File]::WriteAllText($configPath, $config, [Text.UTF8Encoding]::new($false))
    $buildArgs = @('run', 'tauri', '--', 'build', '--ci', '--target', $target, '--config', $configPath)
    if ($NoBundle) { $buildArgs += '--no-bundle' } else { $buildArgs += @('--bundles', 'nsis') }
    Write-Host "Building RepoNook $releaseVersion ($target) using $nodePath"
    & $npmPath @buildArgs
    if ($LASTEXITCODE -ne 0) { throw "Release build failed (exit code $LASTEXITCODE)." }

    $executable = Join-Path $buildPath "$($binary.name).exe"
    if (!(Test-Path -LiteralPath $executable -PathType Leaf)) { throw "Built executable not found: $executable" }
    $installer = $null
    if (!$NoBundle) {
        $installers = @(Get-ChildItem -LiteralPath (Join-Path $buildPath 'bundle/nsis') -File |
            Where-Object { $_.Name -like "*_${tauriVersion}_*-setup.exe" })
        if ($installers.Count -ne 1) { throw "Expected one NSIS installer for $tauriVersion, found $($installers.Count)." }
        $installer = $installers[0]
    }

    New-Item -ItemType Directory -Path $outputPath -Force | Out-Null
    $files = @("RepoNook_${releaseVersion}_${architecture}.exe")
    Copy-Item -LiteralPath $executable -Destination (Join-Path $outputPath $files[0]) -Force
    if ($installer) {
        $files += "RepoNook_${releaseVersion}_${architecture}-setup.exe"
        Copy-Item -LiteralPath $installer.FullName -Destination (Join-Path $outputPath $files[1]) -Force
    }
    $manifest = [ordered]@{
        version = $releaseVersion
        tauriVersion = $tauriVersion
        buildTime = $BuildTime.ToString('o')
        target = $target
        files = @($files | ForEach-Object {
            [ordered]@{ name = $_; sha256 = (Get-FileHash -LiteralPath (Join-Path $outputPath $_) -Algorithm SHA256).Hash }
        })
    } | ConvertTo-Json -Depth 5
    [IO.File]::WriteAllText((Join-Path $outputPath 'release.json'), $manifest, [Text.UTF8Encoding]::new($false))
    Write-Host "Release ready: $outputPath"
}
finally {
    $env:PATH = $originalPath
    Pop-Location
    if (Test-Path -LiteralPath $configPath) { Remove-Item -LiteralPath $configPath -Force }
}
