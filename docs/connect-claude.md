# Connecting Claude to Regency

This is the P3 deliverable: the steps a person follows to reach their own machine from the AI
client they already use, what the client does on its own, and what to check when a call fails.
Use `https://regencyx.me` for the hosted beta. An upgrade keeps the agent's configured
server. Check its address before pairing if you previously used another host.

## What has to be true first

1. The server is up at `MCP_BASE_URL` and `GET /api/health` answers `{"ok":true}`.
2. The tunnel routes `/mcp`, `/api`, `/.well-known` **and `/agent-ws`** to the server. Without
   `/agent-ws` the agent never connects and every call answers `E_DEVICE_OFFLINE` even though the
   connector looks healthy.
3. The agent is installed on the machine, signed in with Google, and paired. The tray icon says
   connected, and the dashboard lists the device as active.

## Adding the connector

1. In Claude, open the settings that manage connectors and choose **Add custom connector**.
2. Give it the MCP endpoint, exactly:

   ```
   https://regencyx.me/mcp
   ```

3. Claude registers itself (dynamic client registration), then opens the sign-in page. Sign in
   with the same Google account that owns the device.
4. The consent page asks for this resource. Accept it.
5. The connector now lists the tools. Ask it something that needs the machine, for example
   `read the file C:\Users\<you>\Desktop\notes.txt`.

No client id, secret or code is typed anywhere. A client that registers still gets nothing until
the person signs in and consents, and the token it receives is bound to this endpoint.

## What the client does on its own

- **Tokens.** The access token is short-lived (about an hour) and the refresh token lasts thirty
  days. The client refreshes silently on the same registration, so an idle connector keeps working
  without the person adding it again. Proven by
  `apps/server/test/oauth-round-trip.test.ts` — *refreshes the access token without registering
  again*.
- **Tool list.** Claude caches `tools/list` when it connects (`listChanged: false`). A tool added
  or renamed on the server does not appear until the connector is reconnected. This wastes a round
  trip every time; the symptom is a tool the person knows exists answering as unknown.
- **Device grant.** The machine's own grant (`devices.read`, `devices.control`, plus `fs.admin`
  for the privileged broker) is the ceiling on every call. A token can never widen it.
  `PUT /api/devices/:id/scopes` changes it.
- **Who may act.** A call runs when the token's scope, the consent you gave on the consent page for
  this device and the machine's grant all allow it, and the account is not paused. Nothing on the
  machine asks a person first (D29): a write, a delete or a command goes through and is recorded,
  and the device or the account can be stopped from the dashboard.

## When it does not work

| What the person sees | What it means | What to do |
|---|---|---|
| `E_DEVICE_OFFLINE` | No live socket for the device | Check the agent is running and `/agent-ws` is routed; the tray shows the real state |
| `E_DEVICE_BUSY` | Five calls already open on that machine | Wait for one to finish, then ask again |
| `E_NO_DEVICE` | The account has no paired machine | Pair one; the token is fine |
| 401 with `www-authenticate` | The token was refused | Reconnect the connector and consent again |
| A tool is missing from the list | The client cached the old list | Reconnect the connector |
| `E_PATH_DENIED` | The path is outside the agent's roots | The path roots are enforced on the machine, never widened by the server |

## What this does not cover yet

- Per-connector grants: a token that names no tool scope gets the machine's grant, so every
  connector can do whatever the machine allows. The machine's grant and the consent row are the
  control until P6.
- The dashboard has an API for the device grant but no switches on the page yet.
- Nothing renders the call trail; `tool_calls` and `audit_events` are readable from the database
  only.
