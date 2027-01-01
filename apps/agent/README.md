# apps/agent - the Windows agent

.NET 10 LTS. Installs per-user, starts at login, shows a tray icon, dials out to the server, executes tools, and journals every change before it makes it.

## Projects
| Project | Job | Runs as |
|---|---|---|
| `Regency.Agent` | Host, tray, config, WebSocket client | The signed-in user |
| `Regency.Agent.Core` | Tools: files, exec, processes, system info | The signed-in user |
| `Regency.Agent.Journal` | Guarded-action journal: hash, fsync, fail-closed | The signed-in user |
| `Regency.Agent.Native` | Windows desktop tools. CDP is planned for Phase 3. | The signed-in user |
| `Regency.PrivilegedService` | Named pipe placeholder. No privileged operations are implemented. | Planned opt-in LocalSystem service |

## No prompt, and the journal that replaces it
Nothing on this machine asks a person before a tool runs (D29). The token's scope, the client's
consent and the device grant are checked on the server before a request is sent here. What this
side enforces is its own file roots, the working-directory check and each tool's caps.

The journal reserves the action before any side effect, keyed by `action_id`, with fsync. A second
request carrying an id the journal already holds is refused with `E_ACTION_REPLAYED`, so a lost
reply can be retried without the action running twice. An entry still reserved when the process
stopped is marked Unknown on the next start, not Failed: nobody can say whether it ran, and the id
is never replayed.

## Desktop access

Read access includes screen capture, window inspection, UI Automation and clipboard text.
Control adds keyboard, pointer, clipboard changes, launch and batch actions. The agent checks for
an unlocked session before input. A preview is valid for one mapped action within 30 seconds.
Screenshots travel as MCP image blocks. The server does not persist them.

## Install
- Per-user, under the user profile. Never Program Files, never a machine-wide service.
- Velopack for packaging and updates; the updater refuses any package not signed by our key once a certificate exists.
- Clean uninstall removes the service, the registration and the journal.

## Never
- Never elevate because the command text says so.
- Never store the private key outside DPAPI.
- Never send a stack trace to the server.
