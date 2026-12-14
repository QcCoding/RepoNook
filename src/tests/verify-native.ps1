[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)]
    [string]$Executable
)
$ErrorActionPreference = 'Stop'
$exe = (Resolve-Path -LiteralPath $Executable).Path
$root = (Resolve-Path -LiteralPath "$PSScriptRoot\..\..").Path
$results = Join-Path $root ('.local\verification-' + [guid]::NewGuid().ToString('N'))
$repo = Join-Path $results 'demo repo'
$null = New-Item -ItemType Directory -Path $repo
$utf8 = [Text.UTF8Encoding]::new($false)
function Invoke-FixtureGit([string[]]$Arguments) {
    $output = & git -C $repo @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Fixture failed: git $Arguments" }
    return $output
}
function Invoke-NativeCheck([string]$Page) {
    $picture = Join-Path $results "$Page.png"
    $params = @('--smoke-test',('"{0}"' -f $repo),('"{0}"' -f $picture))
    if ($Page -ne 'main') { $params += $Page }
    if ($Page -eq 'navigation') { $params += ('"{0}"' -f $other) }
    $process = Start-Process -FilePath $exe -ArgumentList $params -PassThru -WindowStyle Hidden -RedirectStandardError "$results\$Page.log"
    $null = $process.Handle
    if (!$process.WaitForExit(30000)) { $process.Kill(); throw "Timeout on $Page" }
    if ($process.ExitCode -ne 0 -or !(Test-Path -LiteralPath $picture)) {
        Get-Content -LiteralPath "$results\$Page.log"
        throw "Failed on $Page (exit $($process.ExitCode))"
    }
    Write-Host "OK $Page"
}
Write-Host "Check output: $results"
Invoke-FixtureGit @('init','-q','-b','main')
Invoke-FixtureGit @('config','user.name','RepoNook Test')
Invoke-FixtureGit @('config','user.email','test@example.invalid')
Invoke-FixtureGit @('config','core.autocrlf','false')
Invoke-FixtureGit @('config','core.hooksPath',(Join-Path $results 'no-hooks'))
Invoke-FixtureGit @('config','commit.gpgSign','false')
$lf = [char]10
[IO.File]::WriteAllText("$repo\README.md",("# RepoNook"+$lf+$lf+"**Native preview**"+$lf+$lf+"- overview"+$lf+"- history"+$lf),$utf8)
[IO.File]::WriteAllText("$repo\Program.cs",('Console.WriteLine("Hello");'+$lf),$utf8)
Copy-Item -LiteralPath "$PSScriptRoot\..\RepoNook.Desktop\Assets\128x128.png" -Destination "$repo\logo.png"
Copy-Item -LiteralPath "$PSScriptRoot\..\RepoNook.Desktop\Assets\icon.ico" -Destination "$repo\logo.ico"
# Static 32-pixel variants of the application icon and two-frame grayscale samples.
foreach ($sample in @('logo.avif','logo.webp','logo.gif','motion.gif','motion.webp')) {
    Copy-Item -LiteralPath "$PSScriptRoot\fixtures\$sample" -Destination "$repo\$sample"
}
[IO.File]::AppendAllText("$repo\README.md",($lf+'![RepoNook](logo.avif)'+$lf+$lf+'|a|b|'+$lf+'|---|---|'+$lf+'|A|B|'+$lf),$utf8)
# Generate a one-page PDF, recording the byte offsets of the ASCII objects.
$stream = 'BT /F1 28 Tf 50 330 Td (RepoNook PDF) Tj ET'
$objects = @(
    '<< /Type /Catalog /Pages 2 0 R >>'
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>'
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 340 440] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>'
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
    ("<< /Length $($stream.Length) >>"+$lf+'stream'+$lf+$stream+$lf+'endstream')
)
$pdf = '%PDF-1.4' + $lf
$xref = 'xref' + $lf + '0 6' + $lf + '0000000000 65535 f ' + $lf
for ($i = 0; $i -lt 5; $i++) {
    $xref += $pdf.Length.ToString('D10') + ' 00000 n ' + $lf
    $pdf += "$($i+1) 0 obj"+$lf+$objects[$i]+$lf+'endobj'+$lf
}
$pdf += $xref+'trailer'+$lf+'<< /Size 6 /Root 1 0 R >>'+$lf+'startxref'+$lf+$pdf.Length+$lf+'%%EOF'+$lf
[IO.File]::WriteAllText("$repo\sample.pdf",$pdf,[Text.Encoding]::ASCII)
$null = New-Item -Path "$repo\tools" -ItemType Directory
[IO.File]::WriteAllText("$repo\tools\package.json",'{"scripts":{"verify":"echo hello"}}',$utf8)
Invoke-FixtureGit @('add','--all')
Invoke-FixtureGit @('commit','-qm','Initial commit')
foreach ($name in @('second','third')) {
    [IO.File]::AppendAllText("$repo\README.md","$name$lf",$utf8)
    Invoke-FixtureGit @('commit','-qam',$name)
}
$hashes = @(Invoke-FixtureGit @('rev-list','--max-count=2','HEAD'))
$previous = $env:GIT_SEQUENCE_EDITOR,$env:REPONOOK_SEQUENCE_APP,$env:REPONOOK_PLAN
try {
    $env:GIT_SEQUENCE_EDITOR = '"$REPONOOK_SEQUENCE_APP" --reponook-sequence'
    $env:REPONOOK_SEQUENCE_APP = $exe
    $env:REPONOOK_PLAN = "pick $($hashes[1])"+$lf+"fixup $($hashes[0])"
    Invoke-FixtureGit @('-c','rebase.abbreviateCommands=false','-c','core.commentChar=#','rebase','-i','--no-autosquash','HEAD~2')
    if ((Invoke-FixtureGit @('rev-list','--count','HEAD')) -ne '2') { throw 'Unexpected commit count' }
    Write-Host 'OK interactive rebase'
}
finally {
    $env:GIT_SEQUENCE_EDITOR,$env:REPONOOK_SEQUENCE_APP,$env:REPONOOK_PLAN = $previous
}
[IO.File]::WriteAllText("$repo\Program.cs",('Console.WriteLine("Hello, RepoNook!");'+$lf),$utf8)
$other = Join-Path $results 'second repo'
& git -c core.hooksPath="$results\no-hooks" clone -q --no-local --no-hardlinks -- $repo $other
if ($LASTEXITCODE -ne 0) { throw 'Second repository setup failed' }
& git -C $other branch -m second
if ($LASTEXITCODE -ne 0) { throw 'Second repository branch setup failed' }
foreach ($number in 1..90) { [IO.File]::WriteAllText("$other\file-$number.txt","$number",$utf8) }
Invoke-NativeCheck 'navigation'
$before = Invoke-FixtureGit @('status','--porcelain')
foreach ($page in @('main','light','directory','commit','line-history','diff','Program.cs','markdown','sample.pdf','logo.png','logo.avif','logo.ico','logo.webp','logo.gif','motion.gif','motion.webp','terminal')) {
    Invoke-NativeCheck $page
}
if ($before -ne (Invoke-FixtureGit @('status','--porcelain'))) { throw 'Preview changed fixture' }
Invoke-FixtureGit @('stash','push','-q','-m','selected')
Invoke-NativeCheck 'stash'
Invoke-FixtureGit @('switch','-q','-c','side')
[IO.File]::WriteAllText("$repo\Program.cs","incoming$lf",$utf8)
Invoke-FixtureGit @('commit','-qam','incoming')
Invoke-FixtureGit @('switch','-q','main')
[IO.File]::WriteAllText("$repo\Program.cs","ours$lf",$utf8)
Invoke-FixtureGit @('commit','-qam','ours')
$null = & git -C $repo merge --no-edit side
if ($LASTEXITCODE -ne 1) { throw "Expected conflict" }
$conflict = (Get-FileHash -LiteralPath "$repo\Program.cs").Hash
Invoke-NativeCheck 'conflict'
if ((Get-FileHash -LiteralPath "$repo\Program.cs").Hash -ne $conflict) { throw 'Preview changed conflict' }
Invoke-FixtureGit @('merge','--abort')
Write-Host "Native checks passed: $results"
