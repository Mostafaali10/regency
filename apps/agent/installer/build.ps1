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
    [ValidatePattern('^\d+\.\d+\.\d+$')]
    [string] $Version = '0.1.1',
    [switch] $FrameworkDependent
)

$ErrorActionPreference = 'Stop'

$project = Join-Path $PSScriptRoot '..\src\Regency.Agent\Regency.Agent.csproj'
if (-not (Test-Path -LiteralPath $project)) {
    throw "No agent project at '$project'."
}

if ([IO.Path]::GetFullPath($Output) -ne [IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'out'))) {
    throw 'Publish into installer/out so the ZIP layout matches install.ps1.'
}
if (Test-Path -LiteralPath $Output) {
    if ((Get-Item -LiteralPath $Output).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'Refusing to clean a linked output directory.'
    }
    Remove-Item -LiteralPath $Output -Recurse -Force
}

$selfContained = (-not $FrameworkDependent).ToString().ToLowerInvariant()

dotnet publish $project `
    -c Release `
    -r win-x64 `
    --self-contained $selfContained `
    -p:Version=$Version `
    -p:DebugType=None `
    -p:DebugSymbols=false `
    -o $Output

if ($LASTEXITCODE -ne 0) {
    throw "dotnet publish failed with exit code $LASTEXITCODE."
}

$exe = Join-Path $Output 'Regency.Agent.exe'
if (-not (Test-Path -LiteralPath $exe)) {
    throw "The build finished but there is no Regency.Agent.exe in '$Output'."
}

$suffix = if ($FrameworkDependent) { '-framework-dependent' } else { '' }
$zip = Join-Path $PSScriptRoot "RegencyAgent-$Version-win-x64$suffix.zip"
$items = @($Output) + @('install.cmd', 'install.ps1', 'initialize-settings.ps1' |
    ForEach-Object { Join-Path $PSScriptRoot $_ })
Compress-Archive -LiteralPath $items -DestinationPath $zip -Force
$hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
Write-Host "SHA-256 $hash"
if (!$FrameworkDependent) {
    $manifest = Join-Path $PSScriptRoot '../../web/agent-release.json'
    [ordered]@{version = $Version; sha256 = $hash} | ConvertTo-Json | Set-Content -LiteralPath $manifest -Encoding ASCII
    & (Join-Path $PSScriptRoot 'test-package.ps1') -Zip $zip
}

$size = [math]::Round(((Get-ChildItem -LiteralPath $Output -Recurse -File | Measure-Object -Property Length -Sum).Sum / 1MB), 1)

Write-Host ""
Write-Host "Folder $Output ($size MB)"
Write-Host "Zip    $zip"
Write-Host ""
Write-Host "Extract the ZIP and run install.cmd."
