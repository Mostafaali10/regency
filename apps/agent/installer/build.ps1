<#
.SYNOPSIS
    Builds a folder the agent can be installed from, and a zip to hand to someone.

.DESCRIPTION
    Self-contained by default: the target machine needs no .NET runtime, which is one fewer thing to
    explain when the agent will not start. -FrameworkDependent makes a much smaller folder for
    machines that already have the .NET 10 desktop runtime.

    Nothing here signs the executable. See README.md for what Windows will say because of that.
#>
[CmdletBinding()]
param(
    [string] $Output = (Join-Path $PSScriptRoot 'out'),
    [string] $Version = '0.1.0',
    [switch] $FrameworkDependent
)

$ErrorActionPreference = 'Stop'

$project = Join-Path $PSScriptRoot '..\src\Regency.Agent\Regency.Agent.csproj'
if (-not (Test-Path -LiteralPath $project)) {
    throw "No agent project at '$project'."
}

if (Test-Path -LiteralPath $Output) {
    Remove-Item -LiteralPath $Output -Recurse -Force
}

$selfContained = (-not $FrameworkDependent).ToString().ToLowerInvariant()

dotnet publish $project `
    -c Release `
    -r win-x64 `
    --self-contained $selfContained `
    -p:Version=$Version `
    -o $Output

if ($LASTEXITCODE -ne 0) {
    throw "dotnet publish failed with exit code $LASTEXITCODE."
}

$exe = Join-Path $Output 'Regency.Agent.exe'
if (-not (Test-Path -LiteralPath $exe)) {
    throw "The build finished but there is no Regency.Agent.exe in '$Output'."
}

$zip = Join-Path $PSScriptRoot "RegencyAgent-$Version-win-x64.zip"
if (Test-Path -LiteralPath $zip) {
    Remove-Item -LiteralPath $zip -Force
}
Compress-Archive -Path (Join-Path $Output '*') -DestinationPath $zip

$size = [math]::Round(((Get-ChildItem -LiteralPath $Output -Recurse -File | Measure-Object -Property Length -Sum).Sum / 1MB), 1)

Write-Host ""
Write-Host "Folder $Output ($size MB)"
Write-Host "Zip    $zip"
Write-Host ""
Write-Host "Install it with:  .\install.ps1"
