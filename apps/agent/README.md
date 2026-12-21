# apps/agent - the Windows agent

.NET 10 LTS. Installs per-user, starts at login, shows a tray icon, dials out to the server, executes tools, and asks the local user before anything that changes the machine.

## Projects
| Project | Job | Runs as |
|---|---|---|
| `Regency.Agent` | Host, tray, config, WebSocket client, approval UI | The signed-in user |
| `Regency.Agent.Core` | Tools: files, exec, processes, system info | The signed-in user |
| `Regency.Agent.Journal` | Guarded-action journal: hash, fsync, fail-closed | The signed-in user |
| `Regency.Agent.Native` | UI automation and CDP (post-beta) | The signed-in user |
| `Regency.PrivilegedService` | Privileged broker over a named pipe | LocalSystem, opt-in |

## The approval flow (never bypass)
1. A mutating request arrives with an id and nonce.
2. The agent shows a local prompt: tool name, target path or the exact command line, and one plain sentence.
3. The user approves. The approval is bound to that id and nonce, valid 60 seconds.
4. No interactive session or a locked workstation means no approval - the call fails with `E_NO_INTERACTIVE_SESSION`.
5. The journal reserves the action before any side effect. After a crash, an in-progress entry fails closed.

## Install
- Per-user, under the user profile. Never Program Files, never a machine-wide service.
- Velopack for packaging and updates; the updater refuses any package not signed by our key once a certificate exists.
- Clean uninstall removes the service, the registration and the journal.

## Never
- Never elevate because the command text says so.
- Never store the private key outside DPAPI.
- Never send a stack trace to the server.
