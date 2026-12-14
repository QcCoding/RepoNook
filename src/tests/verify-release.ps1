[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$ReleaseDirectory)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath "$PSScriptRoot\..\..").Path
$dir = Get-Item -LiteralPath $ReleaseDirectory
$manifest = (Get-Content -LiteralPath "$($dir.FullName)/release.json" -Raw | ConvertFrom-Json)
if (!$manifest.nativeAot -or $manifest.target -ne "win-x64") { throw "Expected a Windows x64 Native AOT release." }
foreach ($entry in $manifest.files) {
    if ((Get-FileHash -LiteralPath "$($dir.FullName)/$($entry.name)" -Algorithm SHA256).Hash -ne $entry.sha256) { throw "SHA-256 $($entry.name)" }
}
$prefix = "$root\.local\native-check-" + [Guid]::NewGuid().ToString('N')
$install = "$prefix\installed"
$portable = "$prefix\unzipped"
$null = New-Item -Path $prefix -ItemType Directory
$base = "RepoNook_$($manifest.version)_x64"
if ($manifest.version -notmatch '^1\.0\.0\.\d{8}$') { throw 'Unexpected release version' }
$zip = Get-Item -LiteralPath "$($dir.FullName)\$base.zip"
$setup = Get-Item -LiteralPath "$($dir.FullName)\$base-setup.exe"
foreach ($name in @($zip.Name,$setup.Name,"$base/RepoNook.exe")) {
    if ($manifest.files.name -notcontains $name) { throw "Missing manifest entry $name" }
}
"Output $prefix"
function Invoke-TestProgram([string]$exe,[string[]]$arguments) {
    $p = Start-Process -FilePath $exe -WindowStyle Hidden -PassThru -ArgumentList $arguments -RedirectStandardError "$prefix\error.log"
    $null=$p.Handle
    if (!$p.WaitForExit(30000)) { $p.Kill(); throw "$exe timeout" }
    if ($p.ExitCode -ne 0) { Get-Content -LiteralPath "$prefix\error.log"; throw "$exe exit $($p.ExitCode)" }
    "OK $exe"
}
Expand-Archive -LiteralPath $zip.FullName -DestinationPath $portable
Invoke-TestProgram "$portable\$($zip.BaseName)\RepoNook.exe" @('--smoke-test',('"{0}"' -f $root),('"{0}\from-zip.png"' -f $prefix))
Invoke-TestProgram $setup.FullName @('/S','/VERIFY',"/D=$install")
Invoke-TestProgram "$install\RepoNook.exe" @('--smoke-test',('"{0}"' -f $root),('"{0}\installed.png"' -f $prefix))
foreach ($exe in @("$portable\$base\RepoNook.exe", "$install\RepoNook.exe")) {
    Invoke-TestProgram $exe @('--smoke-test',('"{0}"' -f $root),('"{0}\avif.png"' -f $prefix),'src/tests/fixtures/logo.avif')
}
foreach ($file in Get-ChildItem -LiteralPath "$portable\$base" -Recurse -File) {
    $relative = $file.FullName.Substring("$portable\$base".Length)
    if (!(Test-Path -LiteralPath "$install$relative" -PathType Leaf)) { throw "Missing payload $relative" }
}
Get-ChildItem -LiteralPath $install -Recurse -File | ForEach-Object { if ($_.Name -ne 'Uninstall.exe') {
    $compare = "$portable\$($zip.BaseName)"+ $_.FullName.Substring($install.Length)
    if ((Get-FileHash $_.FullName).Hash -ne (Get-FileHash $compare).Hash) { throw "$compare mismatch" }
} }
if (!$install.StartsWith("$root\.local\native-check-")) { throw "Unexpected installation path" }
Invoke-TestProgram "$install\Uninstall.exe" @('/S',"_?=$install")
if (Test-Path -LiteralPath "$install\RepoNook.exe") { throw 'Uninstall failed' }
if (Test-Path -LiteralPath "$install\libavif") { throw 'AVIF files not removed' }
'SHA256 and payloads OK'
