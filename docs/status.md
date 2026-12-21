# Component status

What actually works today, and what only looks like it does. `AGENTS.md` forbids claiming a
feature works without running it; this table is where that rule is applied to the repository as
a whole. Update it in the same commit that changes a row.

Status values: **implemented** (runs and is covered by a test), **stub** (present, returns a
defined error or empty result on purpose), **not started**, **unverified** (written, never
executed).

| Component | Status | What it does today |
|---|---|---|
| `apps/server` boot | implemented | Fastify starts, graceful shutdown closes the channel and the pool |
| `GET /api/health`, `GET /health` | implemented | `200 {ok, version}`; 4 vitest cases in `apps/server/test/health.test.ts` |
| `GET /api/health/ready` | implemented | 200 when the pooled probe answers, 503 when it does not; probe injected, one pool per process |
| `GET /api/devices` | implemented | Account-scoped list with name, status, last seen and agent version. Every query is filtered by the session's account id; a device the caller does not own answers 404, never 403. 10 cases in `apps/server/test/pairing.test.ts` |
| P1 Google sign-in | implemented | Server-side authorization-code flow, signed state cookie, invite allowlist, opaque hashed sessions. An address the provider has not verified is refused before the invite check, and a second Google identity on an address already claimed answers 409 rather than 500. 10 Vitest cases in `apps/server/test/auth.test.ts` pass against PostgreSQL 16.13 |
| P1 session management | implemented | Thirty-day window renewed on every authenticated request (row and cookie both move forward), 24-hour idle timeout, no absolute cap (D14), sign-out, revoke-all, and a sign-in leaves the account's other sessions alive (D15). Secure/HttpOnly/SameSite/Lax cookies, `__Host-` prefix in production. 12 Vitest cases |
| Account email at rest | implemented | AES-256-GCM with a versioned envelope (`v1:iv:tag:data`), key from `EMAIL_ENCRYPTION_KEY`; a test reads the row back and proves the address is not stored in plain text. Lookups still go through `email_hash`, so encryption cannot break a query. Losing the key makes every stored address unreadable: it belongs with the backups |
| Invite allowlist CLI | implemented | `pnpm --filter @regency/server invite someone@example.com` inserts the SHA-256 of the normalised address and reports whether it was new. It cannot list who is invited, by design: only hashes are stored |
| P2 device pairing | implemented | The agent in-app Google sign-in, then a loopback redirect carrying a one-time pair code, then the device public key. No code is ever shown by the site for typing on the machine, and no invitation link exists: the device generates its key and its owner confirms on the device (plan 4.8). The device row, its device_accounts row and its pairing_requests row are written in one transaction that locks the account, so the two-device cap cannot be beaten by two confirmations arriving together. 13 cases in test/pairing.test.ts |
| P2 device approval and revoke | implemented | The first device goes active; a second waits `pending` until the dashboard approves it, and the account is capped at two. Revoke marks the row and drops the live socket immediately |
| Sign-in rate limit | implemented | 20 sign-in starts per IP per five minutes on the unauthenticated endpoint that makes Google do work. In memory, so it is per process: a shared store is a P6 decision |
| `TRUST_PROXY` | implemented | Config flag, default false. Behind the compose Caddy it must be true, otherwise every request carries the proxy's address and the rate limit treats the whole internet as one caller |
| Agent WebSocket channel auth | implemented | A socket has ten seconds to prove a key or it is closed; a heartbeat or any other message before authentication closes it; one live socket per device, with a replacement closing the older one (4409); a response is accepted only from the device the request went to; and a revoke that lands during authentication still ends the socket. Verified with real sockets. |
| Agent channel requests | stub | `request`/`response` plumbing exists but no tool is reachable: `POST /mcp` is still 501, so nothing can call one yet (P3) |
| Write-request origin check | implemented | Every POST, PUT, PATCH and DELETE must come from `PUBLIC_BASE_URL` or an origin listed in `ALLOWED_ORIGINS` (the development dashboard on :3000 needs the second; production has one host and none), per plan 2.2. A request with neither Origin nor Referer is allowed: only a browser sends those, and a non-browser client carries no ambient cookie to abuse. 6 cases in `apps/server/test/hardening.test.ts` |
| Error responses | implemented | One handler for everything unhandled: 5xx logs the error and answers `{code:'E_INTERNAL'}` with no message, 4xx keeps the code and message. Tested against a database that refuses every connection, so the body is proven not to carry SQL, parameters or driver text |
| Cookie parsing | implemented | A cookie value that cannot be decoded is skipped rather than thrown, so a corrupt or hostile cookie costs a 401 instead of a 500 |
| `POST /mcp` | stub | Returns 501 with a TODO; transport wiring is P3 |
| OAuth discovery | not started | `/.well-known` routes are proxied by Caddy but not served yet |
| Database schema and migrations | implemented | `0000_baseline.sql` generated by drizzle-kit from `src/db/schema.ts`, applied to the local database: 10 tables and their indexes verified with psql. CI applies it before the tests |
| Database connection | implemented | Verified twice on 2026-12-21: in CI against `postgres:16-alpine`, and locally against PostgreSQL 16.13 on `localhost:5432` |
| `apps/web` | implemented for P1 scope | The dashboard reads the session on the server and renders the signed-in account with a sign-out button; `/dashboard` redirects to `/signin` with no session; `/api/*` is rewritten to the server, so the browser is same-origin and the session cookie never crosses a CORS boundary. The device list, the connect page and the landing page are still stubs. Verified end to end against a running server: 307 without a cookie, 200 with one, sign-out answers 204 |
| Windows agent shell | implemented | Tray icon with a status line and a menu, a per-user settings file under `%LOCALAPPDATA%\Regency`, and a clean start with no administrator rights. Started on the development machine: the process stays up and writes its sealed key |
| Device key | implemented | Ed25519 generated on the machine, seed sealed with DPAPI (current user) into `device.key`. A sealed file that will not open (copied from another PC or user) is replaced and the machine pairs again. 4 xunit cases in `DeviceKeyTests` |
| Agent pairing flow | implemented | The window opens the browser for Google sign-in, receives the loopback redirect, shows the account email, and sends the public key only after the person clicks confirm. No code is typed and nothing is shown by the site for copying |
| Agent channel client | implemented | Dials out to `/agent-ws`, signs the challenge nonce, sends `hello` after `auth_ok`, heartbeats every 25s, and reconnects with backoff. Verified against the running server with a real device row: state reached Connected and the server recorded `last_seen` and the agent version |
| ActionJournal | implemented | Reserve/commit/fail/query with fsync. The reservation creates its file with CreateNew, so a second caller for the same action id is refused instead of overwriting the first. 6 xunit tests, including sixteen concurrent reservations |
| `FsTools` path check | stub | Root check exists; reparse points and the check-then-open race are not handled yet |
| `ExecTools` | stub | Returns `E_APPROVAL_REQUIRED`; no execution path exists |
| Docker Compose + Caddy | implemented | CI run #5 on 2026-12-21: the Caddyfile validated, compose validated, both images built, and the server image booted and answered `/api/health`. Still unexercised against a real domain and a real TLS handshake |
| `infra/scripts/backup.sh` | implemented | Writes a dump to `BACKUP_DIR`, uploads it with rclone when `BACKUP_REMOTE` is set, and reads it back to prove it arrived. Verified locally against an rclone `:local:` target and in CI. Refuses to pass with `REQUIRE_OFFBOX=1` when no remote is configured |
| infra/scripts/restore.sh | implemented | Refuses any target whose name does not end in _restore_test unless RESTORE_CONFIRM=yes, and revokes every restored session after the restore, so a token revoked after the dump was taken cannot come back alive |
| `infra/scripts/test-backup-restore.sh` | implemented | Passed end to end on a real PostgreSQL 16.13, and it now drives `backup.sh` and `restore.sh` themselves rather than a parallel copy of their commands |
| CI (`ci.yml`) | implemented | Running on GitHub since 2026-12-21. The node job reaches the database checks; the restore step is the one that failed and was fixed |
| `tests/isolation` | not started | The release gate. Commented out in CI until P1 lands |

## Known gaps that are decisions, not bugs

- PostgreSQL 16 is the version in the plan; see D12.
- Node 24 LTS in CI and images; a newer Node on a development machine is allowed but CI is the
  reference.
- `sessions.ip` is an `inet` column, stored as given. The plan's encryption rules say to encrypt
  the IP where it is stored, and the plan's own schema types it as `inet`; keeping it queryable
  wins for the beta. Encrypting it means a text column and a migration.
- Key rotation (plan: every 90 days with gradual re-encryption) is not built, and the stored
  envelope carries no key id, so rotation needs a code change as well as a key. It must land
  before the first rotation is due, not after.
- The invite list has no read side. Adding an address twice is harmless and reported, but there is
  no way to audit who is on it without the original addresses; a small `--list` that stores the
  address encrypted alongside the hash would fix that, and it is not built yet.
- The image still copies the whole workspace. `pnpm deploy --filter @regency/server --prod` in
  the runtime stage is the fix, and it needs a Docker run to verify before it lands.
- Pair codes live in memory for ten minutes (`lib/pairing-codes.ts`). A restart costs one
  sign-in, which is acceptable while one process serves the beta; the plan puts pending pairing
  state in Redis, so this moves there with the rest of P6.
- A second device is approved from the dashboard rather than by a passkey (D17). Passkeys are
  layer 3 and land in P6; until then the dashboard approval plus the two-device cap is what
  stands between a stolen session and an extra machine on the account.
- ActionJournal stores the action id and the state but not the tool name or an argument hash, so the E_ACTION_MISMATCH check (same id, different arguments) cannot be built from the record yet. Nothing reserves an action until the tool path exists in P4.
- A tool call is not yet written to tool_calls, approvals or audit_events: those write paths belong to the execution path in P4, and until then the tables are empty by design.
