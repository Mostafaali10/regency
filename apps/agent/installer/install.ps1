<#
.SYNOPSIS
    Installs the Regency agent for the person running this script.

.DESCRIPTION
    Copies a built agent into %LOCALAPPDATA%\Regency\app, adds a Start Menu shortcut, and puts a
    shortcut in the Startup folder so it comes back after a reboot.

    Nothing here needs an administrator. The agent runs as the signed-in user and never elevates:
    the privileged broker is a separate, opt-in component and is not part of this path.

    It does not touch %LOCALAPPDATA%\Regency itself. That folder holds the device key and the
    settings, and an upgrade must not cost a re-pair.
#>
[CmdletBinding()]
param(
    [string] $Source = (Join-Path $PSScriptRoot 'out'),
    [string] $InstallDir = (Join-Path $env:LOCALAPPDATA 'Regency\app'),
    [string] $ServerBase = 'https://mcp.wolfx.store',
    [switch] $NoStart
)

$ErrorActionPreference = 'Stop'

$exeName = 'Regency.Agent.exe'
$sourceExe = Join-Path $Source $exeName

if (-not (Test-Path -LiteralPath $sourceExe)) {
    throw "No $exeName in '$Source'. Run build.ps1 first, or pass -Source with the folder that holds it."
}

# A running agent holds its own files open, so the copy fails halfway through without this.
Get-Process -Name 'Regency.Agent' -ErrorAction SilentlyContinue | ForEach-Object {
    Write-Host "Stopping the running agent (pid $($_.Id))..."
    $_.CloseMainWindow() | Out-Null
    if (-not $_.WaitForExit(5000)) {
        $_.Kill()
        $_.WaitForExit(5000) | Out-Null
    }
}

New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
Copy-Item -Path (Join-Path $Source '*') -Destination $InstallDir -Recurse -Force

$target = Join-Path $InstallDir $exeName
Write-Host "Installed to $InstallDir"

# The agent reads its server address from agent.json, and the built-in default is localhost:3001,
# which is only right on the machine that runs the server. Someone installing this on their own PC
# needs the address of the server they are linking to, so it is written here, before the first run.
# An existing file keeps everything it already had, the device id above all: reinstalling must not
# cost a re-pair.
$dataDir = Join-Path $env:LOCALAPPDATA 'Regency'
$settingsPath = Join-Path $dataDir 'agent.json'
New-Item -ItemType Directory -Path $dataDir -Force | Out-Null

$settings = $null
if (Test-Path -LiteralPath $settingsPath) {
    try {
        $settings = Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json
    } catch {
        Write-Warning "agent.json could not be read; it will be rewritten."
        $settings = $null
    }
}
if ($null -eq $settings) {
    $settings = [pscustomobject]@{}
}

foreach ($pair in @(
    @{ Name = 'server_base'; Value = $ServerBase },
    @{ Name = 'device_id'; Value = $null },
    @{ Name = 'account_email'; Value = $null },
    @{ Name = 'device_name'; Value = $env:COMPUTERNAME },
    @{ Name = 'heartbeat_seconds'; Value = 25 }
)) {
    if (-not $settings.PSObject.Properties[$pair.Name]) {
        $settings | Add-Member -NotePropertyName $pair.Name -NotePropertyValue $pair.Value
    }
}

$settings.server_base = $ServerBase
$settings | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $settingsPath -Encoding utf8
Write-Host "Server address: $ServerBase"

$shell = New-Object -ComObject WScript.Shell

$startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$shortcut = $shell.CreateShortcut((Join-Path $startMenu 'Regency Agent.lnk'))
$shortcut.TargetPath = $target
$shortcut.WorkingDirectory = $InstallDir
$shortcut.Description = 'Regency agent'
$shortcut.Save()
Write-Host "Start Menu shortcut created"

# A per-user scheduled task, not a Startup-folder shortcut.
#
# The shortcut was tried first and it did not survive a reboot test: the whole Startup folder failed
# to run at sign-in on this machine, while the stack's own task, which has a logon trigger, came
# back on its own within a minute of the desktop appearing. Registering a task for the current user
# needs no elevation, so this stays a per-user install.
$startup = [Environment]::GetFolderPath('Startup')
$oldShortcut = Join-Path $startup 'Regency Agent.lnk'
if (Test-Path -LiteralPath $oldShortcut) {
    Remove-Item -LiteralPath $oldShortcut -Force
    Write-Host "Removed the old Startup-folder shortcut"
}

try {
    $action = New-ScheduledTaskAction -Execute $target -WorkingDirectory $InstallDir
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero)
    Register-ScheduledTask -TaskName 'RegencyAgent' -Action $action -Trigger $trigger -Settings $settings -Description 'Regency agent: the tray app that holds the channel to the server.' -Force | Out-Null
    Write-Host "Scheduled task RegencyAgent registered: starts when this user signs in"
} catch {
    # If the task cannot be registered, the shortcut is still better than nothing.
    Write-Warning "Could not register the logon task ($($_.Exception.Message)); falling back to the Startup folder."
    $auto = $shell.CreateShortcut($oldShortcut)
    $auto.TargetPath = $target
    $auto.WorkingDirectory = $InstallDir
    $auto.Description = 'Regency agent'
    $auto.Save()
    Write-Host "Starts when this user signs in (Startup folder)"
}

if ($NoStart) {
    Write-Host "Not started (-NoStart)."
} else {
    Start-Process -FilePath $target -WorkingDirectory $InstallDir
    Write-Host "Started. Look for the shield in the notification area."
}
