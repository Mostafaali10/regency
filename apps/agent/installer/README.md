# Agent installer

New installations connect to https://regencyx.me. An upgrade keeps the existing
`server_base` in `%LOCALAPPDATA%\Regency\agent.json`, even if you pass `-ServerBase`.
That parameter only sets an absent or empty address. If the settings cannot be read,
installation stops before closing the existing agent. Run `./test-settings.ps1` to verify.

```powershell
.\build.ps1                 # publish to out, create ZIP beside this script
.\install.ps1               # copy into %LOCALAPPDATA%\Regency\app, shortcut, start
```

`build.ps1 -FrameworkDependent` makes a much smaller folder for machines that already have the
.NET 10 desktop runtime. The default is self-contained, so the target machine needs nothing
installed first.

## What an install does

| Step | Where |
| --- | --- |
| Program files | `%LOCALAPPDATA%\Regency\app` |
| Settings, device key, journal | `%LOCALAPPDATA%\Regency` (untouched by an upgrade) |
| Start Menu shortcut | `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Regency Agent.lnk` |
| Starts at sign-in | Per-user RegencyAgent scheduled task, with a Startup shortcut as fallback |

Nothing needs an administrator. The agent runs as the signed-in user and never elevates.

Upgrading is running `install.ps1` again: it stops the running agent, replaces the files, and
leaves `%LOCALAPPDATA%\Regency` alone, so the machine stays paired.

## Beta distribution

Run `./build.ps1 -Version 0.1.1` with a fresh version for each release. The self-contained
build writes `apps/web/agent-release.json` and checks the ZIP layout and SHA-256.
Attach the exact ZIP to the GitHub prerelease tagged `agent-v<version>`. Download it
again and compare its hash before publishing the website. Do not rebuild a published version.

This closed beta is unsigned. If the browser asks, choose **Keep** only for the expected
download. Check SHA-256 against the download page, extract all files, then open
`install.cmd`. If SmartScreen says **Windows protected your PC**, select **More info**
and **Run anyway** only if the file matches and you trust the source.
`-NoShortcuts` skips both the Start Menu and logon registration for isolated installation tests.
