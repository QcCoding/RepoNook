[CmdletBinding()]
param(
    [datetime]$BuildTime = (Get-Date),
    [switch]$NoBundle,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$stamp = $BuildTime.ToString('yyMMddHH', [Globalization.CultureInfo]::InvariantCulture)
$releaseVersion = "1.0.0.$stamp"
$outputPath = Join-Path $PSScriptRoot "artifacts/$releaseVersion"
$source = 'src'
$desktop = Join-Path $PSScriptRoot "$source/RepoNook.Desktop/RepoNook.Desktop.csproj"
$rid = 'win-x64'
$name = "RepoNook_${releaseVersion}_x64"
$portable = Join-Path $outputPath $name
$installer = Join-Path $outputPath "$name-setup.exe"
$zip = Join-Path $outputPath "$name.zip"
if ($DryRun) {
    [pscustomobject]@{
        Version = $releaseVersion
        BuildTime = $BuildTime.ToString('o')
        Project = $desktop
        Target = $rid
        NativeAot = $true
        OutputDirectory = $outputPath
        Portable = $zip
        Bundle = if ($NoBundle) { 'none' } else { 'nsis' }
    }
    return
}
if ($env:OS -ne 'Windows_NT') { throw 'Use Windows with the .NET SDK and the MSVC desktop C++ workload.' }
if (!$NoBundle) {
    $command = Get-Command makensis.exe -ErrorAction SilentlyContinue
    $candidates = @(
        if ($command) { $command.Source }
        if ($env:REPONOOK_NSIS) { $env:REPONOOK_NSIS }
        "$env:ProgramFiles\NSIS\makensis.exe"
        "${env:ProgramFiles(x86)}\NSIS\makensis.exe"
        "$PSScriptRoot\.local\NSIS\makensis.exe"
    )
    $nsis = $candidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if (!$nsis) { throw 'Install NSIS 3 or use -NoBundle.' }
}
$stage = Join-Path $PSScriptRoot ('.local/publish-' + [guid]::NewGuid().ToString('N'))
$nativeVersion = "1.0.$($stamp.Substring(0,4)).$($stamp.Substring(4))"
try {
    & dotnet publish $desktop -c Release -r $rid -p:PublishAot=true -p:StripSymbols=true -p:IlcGenerateStackTraceData=true "-p:FileVersion=$nativeVersion" "-p:InformationalVersion=$releaseVersion" -o $stage
    if ($LASTEXITCODE -ne 0) { throw "Native AOT publish failed ($LASTEXITCODE)." }
    foreach ($file in @('RepoNook.exe','libSkiaSharp.dll','libHarfBuzzSharp.dll','pdfium.dll','conpty/x64/conpty.dll','conpty/x64/OpenConsole.exe','libavif/avifdec.exe','libavif/LICENSE.libavif')) {
        if (!(Test-Path -LiteralPath (Join-Path $stage $file) -PathType Leaf)) { throw "Missing $file in Native AOT publish." }
    }
    $null = New-Item -ItemType Directory -Path $outputPath -Force
    $distribution = Join-Path $stage $name
    $null = New-Item -ItemType Directory -Path "$distribution/conpty/x64" -Force
    Get-ChildItem -LiteralPath $stage -File | Where-Object Extension -ne '.pdb' |
        Copy-Item -Destination $distribution
    Copy-Item -Path "$stage/conpty/x64/*" -Destination "$distribution/conpty/x64"
    Copy-Item -LiteralPath "$stage/libavif" -Destination $distribution -Recurse
    $assets = Get-Content -Raw -Encoding UTF8 -LiteralPath "$PSScriptRoot/$source/RepoNook.Desktop/obj/project.assets.json" | ConvertFrom-Json
    $notices = Join-Path $distribution 'ThirdPartyNotices.txt'
    $seen = @{}
    foreach ($library in $assets.libraries.PSObject.Properties.Value) {
        if ($library.path -notmatch '^(skiasharp.nativeassets.win32|harfbuzzsharp.nativeassets.win32|communitytoolkit.mvvm|microsoft.netcore.app.runtime.win-x64)/') { continue }
        foreach ($entry in $library.files | Where-Object { $_ -match '^THIRD-?PARTY-?NOTICES.txt$' }) {
            foreach ($folder in $assets.packageFolders.PSObject.Properties.Name) {
                $path = Join-Path $folder "$($library.path)/$entry"
                if (!(Test-Path -LiteralPath $path)) { continue }
                $hash = (Get-FileHash -LiteralPath $path).Hash
                if (!$seen[$hash]) {
                    [IO.File]::AppendAllText($notices, [Environment]::NewLine + [IO.File]::ReadAllText($path), [Text.UTF8Encoding]::new($false))
                    $seen[$hash] = $true
                }
                break
            }
        }
    }
    $smoke = Start-Process -FilePath "$distribution/RepoNook.exe" -ArgumentList '--smoke-test' -PassThru -WindowStyle Hidden
    $null = $smoke.Handle
    if (!$smoke.WaitForExit(30000)) { $smoke.Kill(); throw 'Native AOT startup timed out.' }
    if ($smoke.ExitCode -ne 0) { throw "Native AOT startup failed ($($smoke.ExitCode))." }
    Compress-Archive -LiteralPath $distribution -DestinationPath $zip -Force
    $files = @("$name.zip")
    if (!$NoBundle) {
        & $nsis '/V2' "/DVERSION=$releaseVersion" "/DPAYLOAD=$distribution" "/DOUTPUT=$installer" "/DAPPICON=$PSScriptRoot\$source\RepoNook.Desktop\Assets\icon.ico" "$PSScriptRoot\$source\installer\RepoNook.nsi"
        if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $installer)) { throw 'NSIS installer creation failed.' }
        $files += "$name-setup.exe"
    }
    $null = New-Item -ItemType Directory -Path $portable -Force
    Copy-Item -Path "$distribution/*" -Destination $portable -Recurse -Force
    $files += "$name/RepoNook.exe"
    $manifest = [ordered]@{
        version = $releaseVersion
        buildTime = $BuildTime.ToString('o')
        target = $rid
        nativeAot = $true
        files = @($files | ForEach-Object {
            [ordered]@{ name = $_; sha256 = (Get-FileHash -LiteralPath (Join-Path $outputPath $_) -Algorithm SHA256).Hash }
        })
    } | ConvertTo-Json -Depth 5
    [IO.File]::WriteAllText((Join-Path $outputPath 'release.json'), $manifest, [Text.UTF8Encoding]::new($false))
    Write-Host "Native AOT release ready: $outputPath"
}
finally {
    if (Test-Path -LiteralPath $stage) {
        $actual = (Resolve-Path -LiteralPath $stage).Path
        $expected = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '.local')) + '\publish-'
        if ($actual.StartsWith($expected, [StringComparison]::OrdinalIgnoreCase) -and
            $actual.Substring($expected.Length) -match '^[a-f0-9]{32}$') {
            Remove-Item -LiteralPath $actual -Recurse -Force
        }
    }
}
