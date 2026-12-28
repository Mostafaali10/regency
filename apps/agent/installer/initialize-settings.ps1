# Address selection is a first-install decision. Never reset a paired device on upgrade.
param(
    [Parameter(Mandatory)] [string] $Path,
    [string] $ServerBase = 'https://regencyx.me'
)
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath $Path) {
    $settings = Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($settings -isnot [pscustomobject]) { throw 'Invalid agent.json. Repair it before upgrading.' }
    if (![string]::IsNullOrWhiteSpace($settings.server_base)) {
        Write-Host 'Keeping the configured server address.'
        return
    }
    $settings | Add-Member -NotePropertyName server_base -NotePropertyValue $ServerBase -Force
} else {
    $settings = [ordered]@{
        server_base = $ServerBase
        device_id = $null
        account_email = $null
        device_name = $env:COMPUTERNAME
        heartbeat_seconds = 25
    }
}
$settings | ConvertTo-Json -Depth 32 | Set-Content -LiteralPath $Path -Encoding UTF8
Write-Host "Server address: $ServerBase"
