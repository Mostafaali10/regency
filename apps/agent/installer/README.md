# Agent installer

New installations connect to https://regencyx.me. An upgrade keeps the existing
`server_base` in `%LOCALAPPDATA%\Regency\agent.json`, even if you pass `-ServerBase`.
That parameter only sets an absent or empty address. If the settings cannot be read,
installation stops before closing the existing agent. Run `./test-settings.ps1` to verify.

```powershell
.\build.ps1                 # publish + zip, into .\out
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
| Starts at sign-in | `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Regency Agent.lnk` |

Nothing needs an administrator. The agent runs as the signed-in user and never elevates.

Upgrading is running `install.ps1` again: it stops the running agent, replaces the files, and
leaves `%LOCALAPPDATA%\Regency` alone, so the machine stays paired.

## Not done: code signing

The executable is unsigned, so the first run shows a SmartScreen warning ("Windows protected your
PC") and needs *More info* → *Run anyway*. That is a real cost: it is the kind of prompt people are
trained to refuse.

Signing needs an OV or EV code-signing certificate. An OV certificate is a few hundred dollars a
year and still needs reputation before SmartScreen stops warning; EV is more expensive and clears
the warning immediately. A self-signed certificate does not help at all: it warns on every machine
that does not already trust the certificate, which is every machine but the one that made it.

So the honest options are: buy a certificate, or ship this to people who will read a line of
instructions. Until one of those is chosen, this folder documents the warning rather than hiding
it.
