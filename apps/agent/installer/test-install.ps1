# Exercise the Windows PowerShell entry point with an isolated profile.
param([Parameter(Mandatory)] [string] $Folder)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $Folder ('out-test-' + [guid]::NewGuid())))
$previous = $env:LOCALAPPDATA
try {
    $env:LOCALAPPDATA = $root
    $script = Join-Path $Folder 'install.ps1'
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -NoStart -NoShortcuts
    if ($LASTEXITCODE -or !(Test-Path -LiteralPath "$root\Regency\app\Regency.Agent.exe")) {
        throw 'Windows PowerShell install failed'
    }
    $settings = Get-Content "$root\Regency\agent.json" -Raw | ConvertFrom-Json
    if ($settings.server_base -ne 'https://regencyx.me') { throw 'Wrong endpoint' }
    $settings.server_base = 'https://existing.example.org'
    $settings | ConvertTo-Json | Set-Content -LiteralPath "$root\Regency\agent.json"
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -NoStart -NoShortcuts
    $settings = Get-Content "$root\Regency\agent.json" -Raw | ConvertFrom-Json
    if ($LASTEXITCODE -or $settings.server_base -ne 'https://existing.example.org') {
        throw 'Windows PowerShell upgrade failed'
    }
    Write-Host 'PASS: Windows PowerShell install and upgrade'
} finally {
    $env:LOCALAPPDATA = $previous
    if ((Split-Path $root -Parent) -eq (Resolve-Path -LiteralPath $Folder).Path -and
        (Test-Path -LiteralPath $root)) { Remove-Item -LiteralPath $root -Recurse -Force }
}
