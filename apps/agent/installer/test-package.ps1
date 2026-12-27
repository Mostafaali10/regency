param([Parameter(Mandatory)] [string] $Zip)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$file = Get-Item -LiteralPath $Zip
$archive = [IO.Compression.ZipFile]::OpenRead($file.FullName)
try {
    $names = $archive.Entries | ForEach-Object { $_.FullName.Replace('\','/') }
    foreach ($name in 'install.cmd','install.ps1','initialize-settings.ps1','out/Regency.Agent.exe','out/Regency.Agent.dll','out/coreclr.dll') {
        if ($name -notin $names) { throw "Missing $name" }
    }
    if ($names -match '(^|/)(agent\.json|\.env|.*\.(pdb|key))$') { throw 'Unexpected private or debug files' }
} finally { $archive.Dispose() }
$release = Get-Content (Join-Path $PSScriptRoot '../../web/agent-release.json') -Raw | ConvertFrom-Json
if ($file.Name -ne "RegencyAgent-$($release.version)-win-x64.zip" -or
    $release.sha256 -ne (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash) {
    throw 'Download metadata does not match ZIP'
}
Write-Host 'PASS: self-contained ZIP, installer scripts and release metadata'
