# packages/protocol - one source of truth

Every message between the server and the agent is defined here once. The server imports it; the agent's message models are generated from or checked against it.

## Envelope
```
{ "v": 3, "id": "<uuid>", "type": "<message-type>", "ts": "<iso8601>", "nonce": "<base64>", "payload": { } }
```

Version rule: the current version is 3. A receiver accepts any `v` from 1 to 3 and refuses
anything else. The server answers at the version the peer authenticated with, so a v1 agent keeps
a v1 conversation. Before `auth` there is no peer version to use: the `challenge` goes out as v1,
which every agent knows, and anything else before `auth` goes out at the current version.

## Message types (v3)
| Type | Direction | Payload |
|---|---|---|
| `challenge` | server -> agent | `{ nonce }` |
| `auth` | agent -> server | `{ device_id, signature }` |
| `auth_ok` | server -> agent | `{ session_id }` |
| `hello` | agent -> server | `{ host, os, arch, agent_version, capabilities }` |
| `heartbeat` | both | `{ seq }` |
| `request` | server -> agent | `{ tool, args, action_id }` |
| `response` | agent -> server | `{ ok, result?, error?, elapsed_ms }` |
| `cancel` | server -> agent | `{ request_id, reason? }` |
| `pause` | server -> agent | `{}` |
| `revoke` | server -> agent | `{}` |
| `stop_ack` | agent -> server | `{}` |

`hello.capabilities` is the tool names this agent implements, read from its compiled catalogue.
It is what `tools/list` filters on: a tool the machine does not implement is never offered, and a
call to one is refused before it reaches the socket. An empty list means an agent from before the
catalogue existed, and the server then answers with the seven original tools (`V1_TOOLS`) rather
than offering nothing.

The server sends a cancel for each pending request, followed by pause or revoke.
The agent cancels all remaining work on that connection and waits for workers
to finish before echoing the control envelope ID in stop_ack. Pause leaves the
connection available for later dispatch. Revoke ends the connection. A wrong
ID or a different socket cannot acknowledge the stop.

## There is no approval on the device
Nothing on the machine asks a person before a tool runs (D29). `request` carries no approval
field, `response` carries no approval id, and the server does not wait for one.

What authorises a call is the access token's scopes intersected with the client's consent row for
this device and with the device grant, plus the account's stop switch. On the machine the checks
that remain are the file roots, the working-directory check, the action journal's replay refusal
and the tool's own caps.

`approval_pending` and `approval_result` are gone from `MessageType`. An agent installed before
D29 still sends them, so the channel parses both and ignores them for one release instead of
closing the socket of a machine somebody is using. The next release deletes the two names along
with the agent version floor.

## Rules
- Adding a field is a minor version bump; changing meaning is a major one.
- The agent must reject an envelope whose `v` it does not know.
- Never add a message type here without an acceptance test on both sides.
- Any schema change here lands in the same commit as the server and agent change; the protocol is not a suggestion.
