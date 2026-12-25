# packages/protocol - one source of truth

Every message between the server and the agent is defined here once. The server imports it; the agent's message models are generated from or checked against it.

## Envelope
```
{ "v": 1, "id": "<uuid>", "type": "<message-type>", "ts": "<iso8601>", "nonce": "<base64>", "payload": { } }
```

## Message types (v1)
| Type | Direction | Payload |
|---|---|---|
| `challenge` | server -> agent | `{ nonce }` |
| `auth` | agent -> server | `{ device_id, signature }` |
| `auth_ok` | server -> agent | `{ session_id }` |
| `hello` | agent -> server | `{ host, os, arch, agent_version, capabilities }` |
| `heartbeat` | both | `{ seq }` |
| `request` | server -> agent | `{ tool, args, action_id }` |
| `response` | agent -> server | `{ ok, result?, error?, elapsed_ms, approval_id? }` |
| `approval_pending` | agent -> server | `{ request_id, action_id, expires_at }` |
| `approval_result` | agent -> server | `{ request_id, action_id, decision, approval_id? }` |
| `cancel` | server -> agent | `{ request_id, reason? }` |
| `pause` | server -> agent | `{}` |
| `revoke` | server -> agent | `{}` |
| `stop_ack` | agent -> server | `{}` |

The server sends a cancel for each pending request, followed by pause or revoke.
The agent cancels all remaining work on that connection and waits for workers
to finish before echoing the control envelope ID in stop_ack. Pause leaves the
connection available for later dispatch. Revoke ends the connection. A wrong
ID or a different socket cannot acknowledge the stop.

## Approval is not a field in the request
There is no `approval` field on `request`, and there must never be one. The server cannot produce an approval, so a field for it would only ever be a way to smuggle a bypass through the wire format.

The flow is:

1. Server sends `request` with `action_id`.
2. Agent decides whether the tool needs approval (from the tool catalogue, not from the message).
3. If it does, the agent shows the prompt locally, sends `approval_pending`, then `approval_result` with the decision and an `approval_id` when granted.
4. The action runs only if the local decision was a grant. A mutating `response` carries the `approval_id` it ran under, so the server can refuse to relay a result that has no approval behind it.

Read-only tools skip step 3 and answer directly.

## Rules
- Adding a field is a minor version bump; changing meaning is a major one.
- The agent must reject an envelope whose `v` it does not know.
- Never add a message type here without an acceptance test on both sides.
- Any schema change here lands in the same commit as the server and agent change; the protocol is not a suggestion.
