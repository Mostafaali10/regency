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
| `GET /api/devices` | stub | Returns `[]` with a TODO; no account scoping yet |
| Agent WebSocket channel | stub | Handshake, nonce challenge and request plumbing exist; auth rejects every connection until P2 |
| `POST /mcp` | stub | Returns 501 with a TODO; transport wiring is P3 |
| OAuth discovery | not started | `/.well-known` routes are proxied by Caddy but not served yet |
| Database schema | implemented (DDL only) | Tables and indexes in `src/db/schema.ts`; **no migrations yet** |
| Database connection | implemented | Verified twice on 2026-12-21: in CI against `postgres:16-alpine`, and locally against PostgreSQL 16.13 on `localhost:5432` |
| `apps/web` | stub | Landing, sign-in, dashboard and connect pages render with TODOs; `next build` passes |
| Windows agent (`.NET 10`) | stub | Hosts and builds; no WebSocket client, no pairing, no tray |
| `ActionJournal` | implemented | Reserve/commit/fail/query with fsync; 5 xunit tests pass |
| `FsTools` path check | stub | Root check exists; reparse points and the check-then-open race are not handled yet |
| `ExecTools` | stub | Returns `E_APPROVAL_REQUIRED`; no execution path exists |
| Docker Compose + Caddy | unverified | Written, never started: no Docker on the development machine |
| `infra/scripts/backup.sh` | unverified | Local dump only; off-box upload is a TODO |
| `infra/scripts/restore.sh` | implemented | Refuses any target whose name does not end in `_restore_test` unless `RESTORE_CONFIRM=yes`; the guard was exercised in three cases |
| `infra/scripts/test-backup-restore.sh` | implemented | Passed end to end on a real PostgreSQL 16.13: dump, scratch database, restore, marker read back |
| CI (`ci.yml`) | implemented | Running on GitHub since 2026-12-21. The node job reaches the database checks; the restore step is the one that failed and was fixed |
| `tests/isolation` | not started | The release gate. Commented out in CI until P1 lands |

## Known gaps that are decisions, not bugs

- PostgreSQL 16 is the version in the plan; see D12.
- Node 24 LTS in CI and images; a newer Node on a development machine is allowed but CI is the
  reference.
- The image still copies the whole workspace. `pnpm deploy --filter @regency/server --prod` in
  the runtime stage is the fix, and it needs a Docker run to verify before it lands.
