# apps/server - API, agent channel, MCP endpoint

Fastify service. Three responsibilities: the REST API the dashboard uses, the long-lived WebSocket channel the Windows agent dials out to, and the MCP endpoint the AI clients connect to.

## Modules
- `src/http` - REST: auth, devices, pairing, usage, admin
- `src/ws` - agent channel: handshake, challenge, request/response, heartbeat
- `src/mcp` - MCP server, `tools/`, `oauth/` (discovery, authorize, token, register)
- `src/policy` - scopes, approval rules, path roots
- `src/db` - Drizzle schema and migrations

## REST surface (v1)
| Method | Path | Notes |
|---|---|---|
| GET | `/api/devices` | Scoped to the account |
| POST | `/api/devices/pair` | Starts pairing; returns nothing a third party could reuse |
| POST | `/api/devices/:id/revoke` | Revoke with a passkey and stop the selected agent |
| GET | `/api/pause` | Read the account pause state |
| POST | `/api/pause` | Pause with a session or resume with a single-use passkey proof |
| GET | `/api/usage` | Metadata only |
| GET | `/.well-known/oauth-protected-resource` | MCP discovery |
| GET | `/.well-known/oauth-authorization-server` | MCP discovery |
| POST | `/mcp` | The MCP endpoint itself |

## Beta activation and passkeys

Apply migration `0009_bound_step_ups` before deploying the server and dashboard
together. After a verified sign-in, add a passkey within five minutes. Pair
the agent, then approve its pending device in the dashboard. Tool calls on
existing devices also require the account to have an enrolled passkey.
Keep a second passkey available before replacing the first.

The dashboard posts the intended action and relevant resource ID, scopes or
key name to `/api/step-up/options`. It returns the original challenge with the
assertion to `/api/step-up/verify`, then sends the returned proof in the
`x-regency-step-up` header on the authorized request. Proofs last two minutes
and belong to one session. Additional enrolment presents the proof at both
registration steps and spends it only when the credential is stored.
The dashboard shows owner notifications from `/api/passkeys/notifications`.

## Connecting an MCP client

Register and request at least one of `read`, `write` or `execute` during OAuth
authorization. Identity scopes and `offline_access` alone grant no tools.
The consent page shows the permissions available on the selected device.
Write and execute each include read access under the existing tool policy.

The provider stores the selected device UUID in the consent reference and
signs it into the access token as `device_id`. Refresh preserves that reference.
Reconnect clients authorized before device binding was introduced. If the
selected device goes offline, reconnect it or authorize a different device.
The server never picks another machine automatically.

`MCP_TEST_TOKEN` is read-only and invalid in production configuration.

## Agent channel rules
- The agent dials out. No inbound port is ever opened on a user machine.
- Server sends a nonce challenge; the agent signs it with its Ed25519 key.
- Every request carries `id`, `nonce`, `tool`, `args`, `action_id`. It never carries an approval - the server has none to give.
- A dropped socket fails closed; results are never replayed.

## Where approval lives
Approval is produced **on the device**, by the person sitting at it. The server never creates, forwards, infers or stores one. Its part is narrower and must stay that way:

1. Before a request goes out, the server checks the scope (`read`, `write`, `execute`, `privileged`). No scope, no request.
2. After the device answers, the server refuses to relay a mutating result to the AI client unless the device reported an `approval_result` for that `action_id`.
3. The server records the approval as metadata only: who, which device, which tool, when. Never the payload.

A fully compromised server still cannot approve a write, a delete or a command. That is the whole point of D8, and any code here that looks like it approves something is a bug.

## Policy
- Scopes: `read`, `write`, `execute`, `privileged`. Nothing executes without the scope that permits it.
- Path roots are narrowed here and enforced in the agent. The server may narrow a root; it may never widen one.
- Rate limits per account and per device; every call logged as metadata.

Pause and revoke persist before waiting up to two seconds for connected
agents in parallel. The response reports `stop: acknowledged` or `stop: offline`
when no agent was connected. A missing acknowledgement from a connected agent
returns HTTP 504 with `E_STOP_UNCONFIRMED` and drops the socket. Access stays
blocked. Check that machine directly before assuming its work stopped.
