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
    [ValidatePattern('^\d+\.\d+\.\d+$')]
    [string] $Version = '0.1.1',
    [switch] $FrameworkDependent
)

$ErrorActionPreference = 'Stop'
$Output = Join-Path $PSScriptRoot 'out'

$project = Join-Path $PSScriptRoot '..\src\Regency.Agent\Regency.Agent.csproj'
if (-not (Test-Path -LiteralPath $project)) {
    throw "No agent project at '$project'."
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

& (Join-Path $PSScriptRoot 'test-install.ps1') -Folder $PSScriptRoot
$suffix = if ($FrameworkDependent) { '-framework-dependent' } else { '' }
$zip = Join-Path $PSScriptRoot "RegencyAgent-$Version-win-x64$suffix.zip"
$items = @($Output) + @('install.cmd', 'install.ps1', 'initialize-settings.ps1' |
    ForEach-Object { Join-Path $PSScriptRoot $_ })
Compress-Archive -LiteralPath $items -DestinationPath $zip -Force
$hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
Write-Host "SHA-256 $hash"
if (!$FrameworkDependent) {
        # This zip is not the file the download page links: the page links the installer Inno Setup
    # builds afterwards, so its digest cannot be written here. Writing it here published a
    # checksum for a different file. The zip keeps its own record, and the release workflow
    # verifies the installer against apps/web/agent-release.json before anything is attached.
    $zipRecord = Join-Path $PSScriptRoot '../../web/agent-zip.json'
    [ordered]@{version = $Version; zip_sha256 = $hash} | ConvertTo-Json | Set-Content -LiteralPath $zipRecord -Encoding ASCII
    & (Join-Path $PSScriptRoot 'test-package.ps1') -Zip $zip
}

$size = [math]::Round(((Get-ChildItem -LiteralPath $Output -Recurse -File | Measure-Object -Property Length -Sum).Sum / 1MB), 1)

Write-Host ""
Write-Host "Folder $Output ($size MB)"
Write-Host "Zip    $zip"
Write-Host ""
Write-Host "Extract the ZIP and run install.cmd."
