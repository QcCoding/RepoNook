param(
    [Parameter(Position = 0, ValueFromRemainingArguments = $true)]
    [string[]]$AppArguments = @()
)

$ErrorActionPreference = 'Stop'
$project = Join-Path $PSScriptRoot 'src/RepoNook.Desktop/RepoNook.Desktop.csproj'
& dotnet run --project $project -- @AppArguments
exit $LASTEXITCODE
