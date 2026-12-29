; Regency agent installer.
;
; Built by .github/workflows/agent-release.yml from the output of build.ps1. The payload is the
; self-contained publish folder, so the machine needs no .NET runtime. install.ps1 does the real
; work: it copies the files into place, writes agent.json and registers the logon task. Doing the
; same thing twice in two places is how the two drift, so the script stays the only owner of it.

#define AppName "Regency Agent"
#define AppPublisher "Regency"
#define AppURL "https://regencyx.me"

#ifndef AppVersion
  #define AppVersion "0.1.1"
#endif

[Setup]
AppId={{6F1C2E4A-9B3D-4C7E-8A21-5D9F0B7C3E18}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppPublisher}
AppPublisherURL={#AppURL}
AppSupportURL={#AppURL}
DefaultDirName={localappdata}\Regency\app
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=dist
OutputBaseFilename=RegencyAgent-{#AppVersion}-setup
SetupIconFile=regency.ico
UninstallDisplayIcon={app}\Regency.Agent.exe
UninstallDisplayName={#AppName}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
Source: "out\*"; DestDir: "{tmp}\payload"; Flags: recursesubdirs createallsubdirs deleteafterinstall
Source: "install.ps1"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "initialize-settings.ps1"; DestDir: "{tmp}"; Flags: deleteafterinstall

[Run]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{tmp}\install.ps1"" -Source ""{tmp}\payload"" -NoStart"; Flags: runhidden waituntilterminated; StatusMsg: "Installing the Regency agent..."
Filename: "{app}\Regency.Agent.exe"; Description: "Start Regency Agent"; Flags: nowait

[UninstallRun]
Filename: "schtasks.exe"; Parameters: "/Delete /TN RegencyAgent /F"; Flags: runhidden; RunOnceId: "RemoveLogonTask"
Filename: "powershell.exe"; Parameters: "-NoProfile -Command ""Get-Process -Name 'Regency.Agent' -ErrorAction SilentlyContinue | Stop-Process -Force"""; Flags: runhidden; RunOnceId: "StopAgent"

[UninstallDelete]
Type: filesandordirs; Name: "{app}"
Type: files; Name: "{localappdata}\Regency\agent.json"

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  // The agent has no window: it is a tray icon and a background channel. Inno's own
  // "close the running application" step asks a window to close, finds none, and carries on with
  // the old files still locked, so an upgrade installs nothing and looks like it did nothing.
  // Stop it here instead. A tray-only app cannot be asked politely.
  Exec(
    'powershell.exe',
    '-NoProfile -Command "Get-Process -Name ''Regency.Agent'' -ErrorAction SilentlyContinue | Stop-Process -Force"',
    '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Sleep(1500);
  Result := '';
end;