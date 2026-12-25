# Rules for any AI agent working in this repository

You are working on Regency. Read `docs/plan/Product_Plan_AR_v1.3.pdf` and `docs/decisions.md` before your first change. If a task contradicts a decision in that file, stop and say so instead of coding around it.

This repository is the hosted product only (D0c). The personal build is a separate project; if a task asks for it here, it does not belong in this tree.

## Non-negotiable invariants
1. A mutating or execute call never runs without a device-local approval bound to that request id and nonce. The one exception is D19: only a new, quota-compliant plain-text file in the explicit device-local data workspace may be created without a window. All other writes require local approval. No debug flag widens that, and everything that could replace or destroy what exists still stops.
2. Nothing is written to server storage except metadata. No screenshots, no file contents, no command output, no temporary objects.
3. Path roots are enforced in the agent. The server may narrow them, never widen them.
4. The device private key lives in DPAPI. It never touches a file, a log, or a request.
5. No stack traces or internal paths are returned to the server. Error code and a short message only.
6. Elevation is never derived from command text. There is no magic prefix.
7. Every tool call is journaled on the device before its side effect, with fsync, keyed by action_id.
8. A dropped channel fails closed. Never replay a result.

## How work is done here
- One feature at a time, with its acceptance test written first. A feature without a test is not done.
- Never claim a feature works without running it. If you cannot run it, say so.
- No invented APIs or packages. If a library is needed, verify it exists and note the version and licence.
- Update `docs/decisions.md` when a decision changes. Do not silently diverge.
- Anything installed for this project on this machine lives under `H:\Services` (PostgreSQL,
  rclone, cloudflared, the pnpm store). Nothing new goes at the root of `H:`.
- Keep `packages/protocol` authoritative: both server and agent import the message types from there. Never duplicate a message shape.

## Definition of done
- Acceptance test passes and is committed.
- `tests/isolation` still passes (it is the release gate).
- No secrets, keys or personal paths in the diff.
- Docs updated if behaviour changed.
