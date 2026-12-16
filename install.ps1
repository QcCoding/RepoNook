param(
    # Used by run.ps1 and release.ps1 to reuse an existing toolchain and dependencies.
    [switch]$IfNeeded
)

$ErrorActionPreference = 'Stop'
$projectPath = Join-Path $PSScriptRoot 'src'
$localRoot = Join-Path $PSScriptRoot '.local'
$nodeVersion = '22.24.0'
# https://nodejs.org/dist/v22.24.0/SHASUMS256.txt
$checksums = @{
    x64   = '4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366'
    arm64 = '05f458a6f16a9f035b1ee8e007416892b081fc3e3ce89f8f60feba99a8efae61'
    x86   = '84d57b85e8e4feb8331359194863713979278f5d27e1c50a2cd9a83aacfb532d'
}
$arch = [Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()
if (!$checksums.ContainsKey($arch)) { throw "Unsupported Windows architecture: $arch" }
$distribution = "node-v$nodeVersion-win-$arch"

function Test-NodeInstallation([string]$Directory) {
    $executable = Join-Path $Directory 'node.exe'
    if (!(Test-Path -LiteralPath $executable -PathType Leaf) -or
        !(Test-Path -LiteralPath (Join-Path $Directory 'npm.cmd') -PathType Leaf)) { return $false }
    try {
        $versionText = & $executable --version
        $version = $null
        if ($LASTEXITCODE -ne 0 -or ![version]::TryParse(($versionText -replace '^v', ''), [ref]$version)) {
            return $false
        }
        # Keep in sync with engines.node in src/package.json.
        return ($version.Major -eq 22 -and $version -ge [version]'22.22.2') -or
            ($version.Major -eq 24 -and $version -ge [version]'24.15.0') -or
            $version.Major -ge 26
    }
    catch { return $false }
}

function Install-LocalNode([string]$Destination) {
    $ProgressPreference = 'SilentlyContinue'
    $staging = New-Item -ItemType Directory -Path (Join-Path $localRoot "node-install-$([guid]::NewGuid())")
    try {
        $archive = Join-Path $staging.FullName "$distribution.zip"
        Write-Host "Downloading $distribution..."
        Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/v$nodeVersion/$distribution.zip" -OutFile $archive
        if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $checksums[$arch]) {
            throw "SHA-256 verification failed for $distribution.zip."
        }
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [IO.Compression.ZipFile]::ExtractToDirectory($archive, $staging.FullName)
        [IO.Directory]::Move((Join-Path $staging.FullName $distribution), $Destination)
    }
    finally {
        if ($staging.Parent.FullName -eq $localRoot) {
            Remove-Item -LiteralPath $staging.FullName -Recurse -Force
        }
    }
}

function Get-NodeDirectory {
    $pinned = Join-Path $localRoot $distribution
    if ($IfNeeded -and !(Test-Path -LiteralPath $pinned)) {
        $candidates = @(
            Get-ChildItem -LiteralPath $localRoot -Directory -Filter 'node-v*-win-*' -ErrorAction SilentlyContinue |
                Select-Object -ExpandProperty FullName
            Get-Command node.exe -All -ErrorAction SilentlyContinue | ForEach-Object { Split-Path -Parent $_.Source }
        )
        foreach ($candidate in $candidates) {
            if (Test-NodeInstallation $candidate) { return $candidate }
        }
    }
    if (!(Test-Path -LiteralPath $pinned)) { Install-LocalNode $pinned }
    if (!(Test-NodeInstallation $pinned)) {
        throw "Invalid Node.js or npm installation at $pinned. Move it aside and rerun .\install.ps1."
    }
    return $pinned
}

$nodeDir = Get-NodeDirectory
Write-Host "Using Node: $nodeDir\node.exe"
if (!$IfNeeded -or !(Test-Path -LiteralPath (Join-Path $projectPath 'node_modules/.bin/tauri.cmd')) -or
    !(Test-Path -LiteralPath (Join-Path $projectPath 'node_modules/.bin/vite.cmd'))) {
    $originalPath = $env:PATH
    Push-Location -LiteralPath $projectPath
    try {
        $env:PATH = $nodeDir + [IO.Path]::PathSeparator + $originalPath
        Write-Host 'Installing frontend dependencies...'
        & (Join-Path $nodeDir 'npm.cmd') ci --include=dev --prefer-offline --no-audit --no-fund | Out-Host
        if ($LASTEXITCODE -ne 0) { throw "npm ci failed (exit code $LASTEXITCODE)." }
    }
    finally {
        $env:PATH = $originalPath
        Pop-Location
    }
}
if ($IfNeeded) { return $nodeDir }
