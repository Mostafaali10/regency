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

$shell = New-Object -ComObject WScript.Shell

$startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$shortcut = $shell.CreateShortcut((Join-Path $startMenu 'Regency Agent.lnk'))
$shortcut.TargetPath = $target
$shortcut.WorkingDirectory = $InstallDir
$shortcut.Description = 'Regency agent'
$shortcut.Save()
Write-Host "Start Menu shortcut created"

# The Startup folder, not a scheduled task: a per-user logon task needs elevation to register, and
# this does not. Removing the shortcut is also the obvious way to stop it starting.
$startup = [Environment]::GetFolderPath('Startup')
$auto = $shell.CreateShortcut((Join-Path $startup 'Regency Agent.lnk'))
$auto.TargetPath = $target
$auto.WorkingDirectory = $InstallDir
$auto.Description = 'Regency agent'
$auto.Save()
Write-Host "Starts when this user signs in"

if ($NoStart) {
    Write-Host "Not started (-NoStart)."
} else {
    Start-Process -FilePath $target -WorkingDirectory $InstallDir
    Write-Host "Started. Look for the shield in the notification area."
}
