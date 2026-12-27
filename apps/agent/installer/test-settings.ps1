$ErrorActionPreference = 'Stop'
$initialize = Join-Path $PSScriptRoot 'initialize-settings.ps1'
$path = Join-Path $PSScriptRoot ("out-test-" + [guid]::NewGuid() + ".json")
try {
    & $initialize -Path $path
    $settings = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
    if ($settings.server_base -ne 'https://regencyx.me') { throw 'Wrong default address' }

    $settings.server_base = 'https://custom.example.org'
    $settings.device_id = 'keep-my-device'
    $settings | ConvertTo-Json | Set-Content -LiteralPath $path
    $original = (Get-FileHash -LiteralPath $path).Hash
    & $initialize -Path $path
    & $initialize -Path $path -ServerBase 'https://another.example.org'
    if ((Get-FileHash -LiteralPath $path).Hash -ne $original) { throw 'Upgrade rewrote settings' }

    '{"device_id":"keep"}' | Set-Content -LiteralPath $path
    & $initialize -Path $path -ServerBase 'https://custom.example.org'
    $settings = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
    if ($settings.server_base -ne 'https://custom.example.org' -or $settings.device_id -ne 'keep') {
        throw 'Missing address was not initialized correctly'
    }

    '{invalid' | Set-Content -LiteralPath $path
    $failed = $false
    try { & $initialize -Path $path } catch { $failed = $true }
    if (!$failed -or (Get-Content -LiteralPath $path) -ne '{invalid') { throw 'Damaged settings overwritten' }
    Write-Host 'PASS: fresh install, upgrade, missing address and damaged settings'
} finally {
    if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path }
}
