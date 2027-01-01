# Component status

### Phase 1 — the generated catalogue, `fs_move` and no per-call approval

PR #74 merged as `70652a0`, with `PROTOCOL_VERSION` at 2. The 96-tool catalogue in
`packages/mcp-tools` is compiled into the agent as `ToolCatalogue.g.cs`, and the agent advertises
the eight tools it implements in `hello.capabilities`; the other 88 are in the catalogue with
`Implemented = false`. `tools/list` offers a tool only when the definition is implemented, the
caller's scope reaches it and the device advertised it, and a call to a tool the machine does not
have is refused before it reaches the socket. An agent from before the catalogue advertises
nothing and keeps the seven original tools. `fs_move` is implemented end to end: the definition,
the dispatcher, same-volume moves inside one root, `create_parents`, no replacement of an existing
destination, journaled like every other mutation. Held by `ToolDispatcherTests.cs`,
`test/channel.test.ts` and `test/dispatch.test.ts`.

D29 removes per-call device approval from all 96 tools, and this branch is that change.
`requiresApproval` is gone from the catalogue; migration `0019_drop_approvals` drops the
`approvals` table and `tool_calls.decision`; the four `E_APPROVAL_*` codes are gone;
`approval_pending` and `approval_result` leave `MessageType`, and the channel parses and ignores
them for one release so an installed agent is not cut off; the agent's prompt, `ApprovalPolicy`,
`ApprovalSummary` and `ApprovalForm` are deleted; `PROTOCOL_VERSION` is 3.

What authorises a call now is the token's scope intersected with the client's consent row for the
device and the device grant, plus the account's stop switch. On the machine the checks that remain
are the file roots, the working-directory check, the journal's replay refusal and each tool's own
caps. A stolen client session that carries write or execute access can act with no local click,
and a compromised server can dispatch any tool the device grant allows; D29 records that trade.
The entries below that describe a prompt, an `approvals` row or an `E_APPROVAL_*` code are
history; where one still reads as today's behaviour it is marked removed.

### R23 — page the operator waitlist

The operator view fetches 25 records at a time. The server bounds pages at
100, counts everyone waiting and opens only the requested page of addresses.
Waiting rows come first, ordered by time and ID. The empty page initially
lacked nextOffset. The signup suite passed 25/25 including pagination and
non-operator rejection. Web 96/96, server 330 passed with 9 skipped and
isolation 8/8 on a fresh run after an audit test setup timeout.

## R05 — consistent admission

Owner-reported independent QA at `2c48009` found 2 web and 3 server failures
before the fixes and 13 web and 67 server passes afterward. PR #25 merged
as `8c2a85a`. [Main CI passed](https://github.com/Mostafaali10/regency/actions/runs/52930299530).

The first signed-in request creates a waiting account even if the dashboard
loads before the sign-in landing page. Only the landing request can spend a
personal invite. D23 still admits active members and honors the operator
allowlist, including addresses already waiting. Legacy Google sign-in
accepts a previously admitted member after provider verification.

An email match can link an unclaimed legacy account. It cannot reassign an
account bound to another identity. The dashboard read fixture now uses the
identity returned by sign-in so it exercises the same ownership check.
Suspended and deleted accounts cannot spend invites. Existing Google
sessions, invite issuers, OAuth device consent and MCP requests check
current admission. No historical admissions were reclassified because the
stored state alone cannot establish how someone was admitted.

Local PostgreSQL ran the R05 cases in `invites-signup.test.ts`,
`google-signin.test.ts` and `oauth-round-trip.test.ts`. All 13 failed
before the fix on `1b45098` and all 13 passed after it. The Google provider
was simulated. Better Auth sessions, OAuth consent, tokens and the MCP
route ran locally. The separate isolation suite passed 8/8.

Pairing also checks current admission. A code may outlive the account's
access, so identification checks before returning the email and confirmation
checks again under the account row lock before looking up or creating a
device. Both use the same active, admitted, undeleted account rule as device
grants. A refused confirmation still consumes the code.

On isolated PostgreSQL at `29268d9`, moving the account to `waiting` after
issuance produced 201 and a pending device for both dashboard and native
codes. Identification returned 200. After the fix all three requests
returned 403. No device, grant or pairing request was added. The three new
cases in `test/pairing.test.ts` and all 13 earlier R05 cases passed locally.

The invitation link uses `/join/[code]` followed by sign-in and
`POST /api/signup/landing`. There is no separate magic-link provider in
this revision. At `c598f1c` the waitlisted response echoed the signed-in
person's own email with and without an invite cookie. The browser kept it
to prefill a second form even though the account was already on the list.
The response now contains only `state`, `position` and `total`. Sign-in
discards the obsolete tab value. The modal links to the existing standing
and invitation pages. Public waitlist entry and pairing are unchanged.

Two server and two web checks failed before the change and passed after it.
Local R05 cases passed 18/18 and isolation passed 8/8. A local browser
using a simulated legacy response showed no email field in the invitation
panel at desktop or 360 px. Keyboard navigation opened the standing page.
The separate public form still accepted a synthetic address.

## R04c — unfinished calls

Independent QA reported 12/12 passing on `24a22c8` and 7 failures on the
prior main. [PR #24](https://github.com/Mostafaali10/regency/pull/24)
merged at `1b45098`. [Main CI](https://github.com/Mostafaali10/regency/actions/runs/52861771286)
passed all four required jobs including isolation 8/8.

The server checks unfinished calls every five minutes. Each tick locks the
oldest 500 eligible rows at most, skipping locked rows. Only calls still
running for strictly more than ten minutes become `unknown` with
`E_ACTION_UNKNOWN`. A materialized batch prevents a nested loop from
rescanning the locking limit. The sweep never dispatches work or changes a
receipt. A separate hourly timer prunes receipts older than 24 hours.
Shutdown cancels both timers. A failed tick logs a fixed warning.

On isolated local PostgreSQL, the old nested-loop plan updated 501 of 501
rows. With the fix both nested-loop and hash plans updated 500. The 12
R04c cases in `test/unfinished-call-schedule.test.ts` and `test/audit.test.ts`
passed five consecutive runs, covering fake time, shutdown, failure logs,
row locks, overlapping transactions and retries after a lost response.

### D10 process containment timing

The hosted failure was the eight-second parent wait at line 119. A temporary
nine-second startup delay reproduced it on Windows, then passed with the new
watchdog. The test asserts a successful parent exit within the command's
existing 20-second timeout plus five seconds for cleanup. A 60-ping child
outlasts both budgets and must exit within five seconds of revocation.
No startup delay remains. Windows Release build passed, targeted test 5/5,
agent 102/102, filesystem boundary 4/4. Web 86/86, server 317 passed with
9 skipped and isolation 8/8. No runtime change.

## R04b — database state checks

Independent QA passed at `0afcaef`. [PR #23](https://github.com/Mostafaali10/regency/pull/23)
merged at `aa0b8b9` with 47/47 state checks passing in CI.

Migration `0016_state_check_constraints` checks existing rows before adding
eight PostgreSQL constraints. An unrecognized state aborts the migration with
SQLSTATE `23514` and the affected field name. Investigate the source of the
value before retrying. The migration never rewrites existing data.

| Field | Accepted text | NULL allowed |
| --- | --- | --- |
| `accounts.status` | active, suspended | No |
| `accounts.admission` | admitted, waiting | No |
| `waitlist_entries.status` | waiting, admitted | No |
| `devices.status` | pending, active, revoked | No |
| `pairing_requests.status` | pending, confirmed | No |
| `tool_calls.decision` | requested, not_required, approved, denied | Yes |
| `tool_calls.outcome` | running, ok, failed, unknown | Yes |
| `approvals.decision` | approved, denied, expired, auto | Yes |

Migration `0019_drop_approvals` (D29) later drops two of these eight checks with their
columns: `tool_calls.decision` and `approvals.decision`.

On isolated PostgreSQL 16.16, `pnpm --filter @regency/server exec vitest run test/state-check-constraints.test.ts`
went from 11 failures and 36 passes on `7bba1fd` to 47/47. The tests cover
all 23 values, typos, nullability, transitions, upgrades from 0015, unchanged
rows and journal on failure, fresh installs and repeat runs. The local
server suite passed 243 tests with five Redis tests skipped. The separate
isolation run passed 8/8. Production data was not accessed.

### OAuth test database isolation

The two token suites now share one test-only value for the provider key.
The guard detected the duplicated settings before the change. The compatibility
suite also cleans up only receipts for its synthetic devices. Leaving them
behind broke auth.test.ts on the account foreign key when run next.
The OAuth checks passed 20/20 followed by auth 13/13 on the same database.
Local server 318 passed with 9 skipped, web 86/86 and isolation 8/8.

## R06 — atomic invite redemption

Owner-reported independent QA at `85c38a6` found 3 server failures before
the fix and 12 passes afterward. PR #26 merged as `46a2a65`.
[Main CI passed](https://github.com/Mostafaali10/regency/actions/runs/52931426984).

The landing handler locks the signed-in user inside a PostgreSQL transaction.
The user exists before the first account lookup, so two sessions for the same
person cannot make conflicting first-landing decisions. The existing inviter
lock still protects the last quota slot across different people. The outer
transaction covers the redemption, account admission and waitlist update.
The Drizzle database type accepts a transaction without exposing a pool handle.

On isolated PostgreSQL at `9f57439`, three of five R06 server cases failed.
Overlapping first requests disagreed and each of two injected write failures
left a spent invite. After the change, all five passed in three consecutive
runs. Both faults now leave the person waiting with zero spends and a retry
admits them once. The separate isolation gate passed 8/8.

The web test checks the real join response under a fixed clock. D23 expires
the browser cookie after 900 seconds. A request without that cookie spends
nothing. Reopening the reusable link can still spend a remaining place.
The raw invite code has no server-side timestamp. No live browser or
production data was used.

## R04 — build identification

PR #21 included `731060b`. After building `@regency/protocol` and
`@regency/mcp-tools`, the same `test/health.test.ts` ran against isolated
server sources. On `15f2df6` two cases failed and three passed. On
`731060b` all five passed, including the unstamped revision fallback and
the 503 readiness response. This closes the earlier test collection gap.

[Main CI at aa6cf42](https://github.com/Mostafaali10/regency/actions/runs/52932626326/job/163878917169)
reported R04 PASS on `/`, `/api/health` and `/api/health/ready`.
`X-Regency-Revision` and each image's revision label matched the checkout.
The checks ran against CI containers. Production was not probed.

### R19 — manage other dashboard sessions by ID

The session panel receives only IDs, creation times and a current flag.
The server looks up the selected ID in the provider's list for the signed-in
account before asking the provider to revoke it. Current sign-out stays
separate. Before implementation the list returned 404. HTTP and inventory
checks passed 4/4 including the other-account and current-session refusals.
Local server 318 passed with 9 skipped, web 86/86, isolation 8/8.

## R07 — sign-out confirmation

Owner-reported independent QA at `3405183` found 6 web and 1 server failures
before the fix and 6 web and 2 server passes afterward. PR #27 merged as
`aa6cf42`. [Main CI passed](https://github.com/Mostafaali10/regency/actions/runs/52932626326).

Better Auth can return success even if its session delete has no effect.
Before forwarding that response or clearing cookies, the server checks
the original cookie through Better Auth with caching and renewal disabled.
If the session still works or the check fails, the server returns 503
(`E_SIGN_OUT_UNCONFIRMED`) and keeps the cookie available for a retry.
Other sessions stay active under D15.

The dashboard waits for a direct 200 with `success: true`. Otherwise it
warns that the session may still be active and offers **Retry sign out**.
The ten-second request limit keeps the button usable after a network stall.
Fresh sign-in also waits for confirmation before starting the Google flow.

On isolated PostgreSQL, `test/session-d15.test.ts` went from one failure
(200 with a still-valid session) to 2/2 passes. After retry, the old cookie
received 401 on `/api/me`. The six cases in
`app/dashboard/sign-out-button.test.tsx` failed before the fix and passed
after it. Local isolation passed 8/8. In a local browser with a simulated
backend, a 503 followed by 200 exercised retry at desktop and 360 px widths
and confirmed that fresh sign-in waited. No live identity provider was used.

## R03 — health and rollback

Independent QA passed at `144fd44`. The base reported
`R03-02 FAIL db expected 1 got 0`. The branch passed 18/18 with exit 0.
[CI](https://github.com/Mostafaali10/regency/actions/runs/52723649679)
passed node, dotnet, infra and required, including recovery through Caddy
with the original images and data. Image publication was skipped.

Local Git Bash checks passed all 18 cases in `infra/scripts/test-deploy-health.sh`.
They cover both services, consecutive readiness, timeouts, captured image IDs,
failed starts, verified rollback and unrecoverable failures. The deployment
pin, migration order and R1 regression scripts passed. Node CI audit passed
6/6. No production deployment or live probe.

## R02 — release migrations

Independent QA confirmed R02-03 on the authorized snapshot at `e5819d5`
in 5.5 seconds with unchanged fixture hashes. The synchronized branch
passed R02-03 locally in 4310 ms. [PR #21](https://github.com/Mostafaali10/regency/pull/21)
merged at `9f57439` after all required checks passed on `cde5eb1`.
[Main CI](https://github.com/Mostafaali10/regency/actions/runs/52865857022)
passed after retrying the image jobs following a Docker Hub 502.

Release notes R00–R04 follow R04b so the R04c update in PR #24 can
change the opening section independently of PR #21.

After the rebase onto `aa0b8b9`, R02-03 reproduced SQLSTATE `23505`
on `19e2947`. Copying explicit journal IDs left the scratch sequence at 1.
The rehearsal now advances only that sequence to the highest imported ID
to preserve the original journal and avoid hard-coding the next ID.
With the authorized 0014 snapshot, R02-03 passed in 3510 ms and all six
release migration tests passed together. The first run applied 0015 and
0016, the second applied zero, and journal IDs were consecutive from 1
through 17. The final schema matched both references. SHA-256 digests of
all three snapshot files were unchanged.

### Earlier rehearsal through 0014

Independent QA reported PASS at `b5d1deb` on isolated local PostgreSQL
with the authorized snapshot. R02-03 passed in 5593 ms, 6/6 tests passed,
exit 0, fixture hashes unchanged and working tree clean.

Local PostgreSQL 16.16 rehearsal passed 6/6 with `REGENCY_SCHEMA_SNAPSHOT`
set and `pnpm --filter @regency/server exec vitest run test/release-migrations.test.ts --reporter=verbose`.
A applied 0000–0014 once. B applied 0014 to a synthetic 0013 database,
preserved existing records and verified invite backfill. An injected SQL
failure left the prior history and schema intact. C restored schema and the
original journal only. All 15 hashes and timestamps matched the release.
The 29 public table names matched the counts file. The normalized schema
matched A and a separate Drizzle Kit reference. Both runs on C applied zero.
This describes the supplied snapshot, not a live query or a production deployment.

`bash infra/scripts/test-deploy-migrations.sh` passed the local order and failure
checks. See the infra job on PR #21 for the runtime image and prior-server
check. Missing revocation history remains a separate R27 recovery risk.

### R24 — issue and revoke single-use operator invitations

Operator invitations expire after 24 hours. Personal codes and their D23
quotas are unchanged. Migration 0017 adds one table. Only a digest is stored,
and the audit holds IDs and actions. The guarded update and admission share
the landing transaction. The issue endpoint originally returned 404. The
HTTP test passed for concurrent use, cancellation, expiry, restricted access
and absence of the code from stored rows. Generated and applied 0017 to
isolated PostgreSQL. Local server 330 passed with 9 skipped, web 94/94,
isolation 8/8.

## R08 — step-up confirmation (independent QA pending: physical passkey and live email delivery unverified)

D24 remains unchanged. Enrollment is optional. With a key, cancelling or timing
out stops the action and displays a message. A failed key lookup or verification
cannot start sign-in. A lost action response has an unknown outcome and the
dashboard does not resend it. Recent sign-in remains available to accounts
without keys. The server checks enrollment at issue and use so a proof issued
just before enrollment cannot replace a passkey afterward.

Before the fix, 10 web cases and the server regression failed. Afterward,
`passkey-client.test.ts` passed 13/13 and the R08 case in `step-up.test.ts`
passed against local PostgreSQL. Frozen install, CI audit, lint, typecheck and
`pnpm test` passed (40 web, 262 server, 5 server skips), plus isolation 8/8.
These used simulated authenticators. Physical passkey testing remains pending.

### CI concurrency

Group pull requests by ref and main pushes by run ID so a queued main run
cannot replace another. Only pull requests can cancel a running job.
The policy check failed on the old workflow. CI audit 9/9 locally, server
317 passed with 9 skipped, web 86/86 and isolation 8/8. Two consecutive main
pushes remain a post-merge observation.

## R01 — release pin and first transition

Local Windows checks passed with Git Bash and stubbed Docker commands.
`bash infra/scripts/test-deploy-pin-sha.sh` covers R01-01 through 07 and
09–10, including invalid references, mismatched tags and labels, unavailable
images and rollback by running image ID. `bash infra/scripts/test-r1.sh`
passed the existing restore checks. `node --test tests/ci/audit.test.mjs`
passed 4/4. The infra job runs `bash infra/scripts/test-deploy-pin-sha.sh --docker`
for R01-08 through 12 with local CI images, real Compose and simulated health
failure. Check its result on the PR. No production deployment was performed.

### R20 — show live PC setup progress

Use the furthest single device in the existing panel response to report
pairing, approval and live connection. A revoked device contributes nothing.
Passkeys are optional. All five new cases failed before implementation.
Device checks 18/18, web 91/91, server 317 passed with 9 skipped, isolation 8/8.

## R09 — waitlist experience (independent QA pending)

The public form accepts any address, so its response must not identify a
waiting or admitted person. Valid requests receive the same `{ ok: true }`.
Only the authenticated status page shows a visitor their place. The form
uses local error messages and retries only on request. Reopening it starts
with an empty field. The invitation path stays available after success.

PR #29 overlapped the invitation-only view in #25. The replacement branch
starts from `aa6cf42` to preserve that view without rewriting history.
On this base two server tests exposed positions 1 and 0. Six web tests
needed the new handler. After the change, signup passed 24/24 against local
PostgreSQL and modal plus interface passed 20/20. Frozen install, CI audit,
lint, typecheck, `pnpm test` (43 web, 286 server, 5 Redis skips) and
isolation (8/8) passed. Browser checks with synthetic responses were on
the earlier branch. No live sign-in or email delivery was exercised.

## R00 — image publication gate

`node --test tests/ci/audit.test.mjs` passed locally (3/3). E04 exercises
the aggregate check with incomplete and failed jobs. R00 checks the workflow
wiring from `required` to the reusable image build on a push to `main`,
including checkout and tagging of the tested SHA. A pull request skips
publication. Actual publication of both GHCR images still needs verification
on a successful main push.

### R00 follow-up — atomic image publication

`images.yml` published `:sha` and `:latest` from each matrix leg, so a leg that
failed after the other had pushed left a commit with one image and no other:
`1faac56e` has a web image and no server image on GHCR. The matrix now pushes
only `staging-<sha>`; a single `publish` job inspects both staging images and
promotes them to `:sha` and `:latest`, and promotes nothing when one is missing
(`infra/scripts/promote-images.sh`, proven by `test-promote-images.sh`).

`tests/ci/audit.test.mjs` R00 used to assert the literal tag expression of the
old design. It now asserts the invariant: the build job may push only the
staging tag, the promotion is one job over both services, the promoted tag is
the tested SHA, and a missing image exits non-zero. Adding a `:latest` tag to
the build job fails the test. `node --test tests/ci/*.test.mjs`: 38 pass locally.

### R18 — connect the dashboard account menu

The layout now passes the provider picture and optional invite to a native
disclosure with account links and the existing sign-out control. Escape
closes it and returns focus. No account deletion. Three component checks
failed before the change. Menu and sign-out 9/9, web 89/89, server 317 passed
with 9 skipped, isolation 8/8. Focus was checked with simulated key events.

## R10 — pairing live refresh (independent QA pending)

After issuing a code, the dashboard reads the existing account-scoped
`GET /api/devices` every three seconds, allowing one read at a time.
Each response replaces the list. A new pending ID ends the watch without
approving anything. This is a list update, not proof of which code was
used. Existing pending rows do not end the watch. Leaving the page,
replacing the code or starting a device action cancels the current read.
The server lifetime bounds polling, with one final bounded read to catch
a confirmation just before expiry. No agent or protocol changes.

With a local simulated backend the old dashboard still showed an empty
list after 7.2 seconds and required a reload. The new build showed one
pending PC and one approval button on the first poll with no reload.
The initial test file could not load the missing module. A later expiry
case failed with the other seven passing. All eight now pass in
`app/dashboard/pairing-refresh.test.ts`. Frozen install, audit, lint,
typecheck, `pnpm test` (44 web, 285 server, 5 Redis skips) and isolation
(8/8) passed locally. No physical device or production session was used.

### R16 concurrency follow-up

Two identical reservations run through Promise.all against the pool. The test
matches the sole new reservation to the only tool_calls row and requires the
other result to be unknown or repeat. The legacy idempotency column is not
populated by current claims. No runtime change. Local mutation suite 9/9,
server 318 passed and 9 skipped, web 86/86, isolation 8/8.

## R04a — receipt ownership

The owner confirmed independent QA at `5772f43` with 12/12 passing and no
weakened tests or changes to previous journal entries. [PR #22](https://github.com/Mostafaali10/regency/pull/22)
merged at `7bba1fd`.

Migration `0015_receipt_account_fk` checks for unmatched account IDs before
adding the foreign key from `mutation_receipts.account_id` to `accounts.id`.
An unmatched receipt stops the migration with SQLSTATE `23503`. Leave the
rows intact until ownership can be verified. The constraint blocks account
deletion while receipts exist. Removing a device or a tool call leaves its
receipt in place. The existing 24-hour retention rule still applies.

On isolated local PostgreSQL 16.16, `pnpm --filter @regency/server exec vitest run test/receipt-account-fk.test.ts test/audit.test.ts -t R04a`
went from six failures and six passes to 12/12. The rehearsal covered an
empty database, a repeat run, an upgrade from 0014 and a rejected upgrade
with unchanged receipts and journal. All 16 SQL hashes and timestamps matched
the local journal. The server suite passed 196 tests with five Redis tests
skipped locally. The separate isolation run passed 8/8. No production data
was inspected or migrated.

### MCP device error handling

Both negative responses and channel exceptions use the protocol message for
the code. Unrecognized exceptions map to E_INTERNAL. Three HTTP tests found
the private marker before the change. All 15 MCP tests passed afterward.
Local server 320 passed with 9 skipped, web 86/86, isolation 8/8.

## R11 — pairing code lifecycle (independent QA pending)

Short codes have eight characters. The dash is for display. Identification
does not spend the code or write a device, grant or pairing record. The
agent must confirm before a new device appears as pending. The account
email shown to the agent comes from the admitted account after validation.
The dashboard code store retains the sealed address.

Issue reserves an unused code atomically, with at most five attempts on
collision. A delayed confirmation can only consume its original reservation.
Memory compares the entry reference. Redis uses SET NX with a ten-minute
expiry and compares the stored value before deleting it in one script.

On isolated `aa6cf42`, the R11 cases in `pairing.test.ts` and
`pairing-store.test.ts` had five failures and two passes. All seven passed
locally after the fix. They cover 599999 and 600000 ms, concurrent issue
and consumption, replacement and an HTTP race with one pending device,
one grant and one pairing row. Frozen install, CI audit, lint, typecheck,
`pnpm test` (36 web, 292 server, 9 Redis skips) and isolation 8/8 passed.
Redis contracts run in CI. Physical pairing was not exercised.

## Audit batch 0 (local verification only)

- **E01** passed a clean offline frozen install on Windows with pnpm 12.30.1.
  Only esbuild ran build scripts. Prisma Client and better-sqlite3 are explicitly
  denied. The E01 test in `tests/ci/audit.test.mjs` checks the workspace policy.
- **E04** has a local regression test in the same file for missing, skipped,
  failed and cancelled jobs and skipped steps. The new `required` job checks
  Node, .NET and infrastructure results. The hosted workflow, image builds
  and backup drill remain unverified on this branch. The separate route
  coverage work in batch 7 is still pending.

## Audit batch 1 (local verification only)

The owner authorized local checks for this batch. Hosted CI remains pending for
both batches. Existing OAuth clients must reconnect and choose a device. Earlier
access and refresh tokens have no device reference and cannot authorize tool calls.
The changes use the existing Better Auth consent and refresh tables.

| Finding | Behavior | Server acceptance tests |
|---|---|---|
| A01 | MCP requires a tool scope in the token, the client's current consent and the device grant. Identity scopes alone grant no tools. | `oauth-round-trip.test.ts` |
| A02 | Consent names one owned active device. Refresh preserves the choice and calls never switch machines. | `oauth-round-trip.test.ts` |
| A03 | A missing device grant denies access. A scope update must affect one row. | `device-read.test.ts`, `oauth-round-trip.test.ts`, `mcp.test.ts` |
| A04 | Dashboard and channel check active accounts and devices. Dispatch rechecks authorization before sending. | `device-read.test.ts`, `dispatch.test.ts` |
| A05 | Production configuration rejects a test token. Development calls require an active, unpaused account and a read grant. | `mcp.test.ts` |

## Audit batch 2 (local verification only)

The owner approved the D22 change. Migration `0009_bound_step_ups` adds the
session and intent binding and links a verified proof to its signing passkey.
Pre-migration challenges and confirmations cannot authorize changes.

| Finding | Behavior | Server acceptance tests |
|---|---|---|
| D01 | No tool access or protected actions without enrolment. A replacement must exist before removing the last key. | `step-up.test.ts` |
| D02 | A verified sign-in within five minutes starts enrolment. Later additions require an existing credential. Owners see persistent dashboard notices for additions and removals. | `step-up.test.ts`, `isolation.test.ts` |
| D03 | A single-use proof binds the session, action, resource and effective payload. The protected transaction spends it. | `step-up.test.ts` |
| D04 | All new devices wait for passkey approval of their exact public key. | `pairing.test.ts`, `step-up.test.ts` |

Local tests use a software authenticator and the server's WebAuthn verifier.
Physical authenticator and browser interaction remain unverified. Notifications
are in the dashboard only. Recovery without a replacement key is unavailable.

### R21 — distinguish running and unknown activity

Only an explicit ok renders as ran. Running, failed and unknown results have
distinct labels. Unrecognized values stay unknown. Three cases failed on
the original panel. All seven now pass, including empty and loading states.
The PostgreSQL account history test passed. Web 93/93, server 317 passed
with 9 skipped, isolation 8/8.

## Audit batch 3 (local verification only)

D05 and D10 serialize dispatch, response acceptance and stops per account in
the server process that owns the sockets. Pause covers the account. Revoke
targets one device. Resume requires a passkey confirmation for this pause.
A connected agent has two seconds to acknowledge cancellation. If it drops
or times out, the access block remains in force and the dashboard warns the
owner. An offline machine cannot confirm a stop. Multiple server processes
would require coordination across socket owners.

Windows commands start inside a non-breakaway job. The agent stops remaining
descendants even on ordinary parent exit. File writes and cross-volume
quarantine copies check cancellation before replacement or source removal.
A stop cannot undo a committed change or roll back a deletion already underway.

Local tests in `pairing.test.ts` and, at the time, `ChannelApprovalTests.cs`
covered pending calls, prompt cancellation, resume proof reuse, mismatched and
missing acknowledgements, staged append cancellation and process-tree exit. One
Windows run measured 21 ms from revoke to acknowledgement with both processes
gone. Timing depends on the machine. D29 deleted `ChannelApprovalTests.cs` with
the prompt it tested.

### R22 — download complete audit exports across pages

The dashboard follows both cursors and requests fresh confirmation per page.
Cancellation, repeated cursors or mismatched unique row counts stop the
download. Both browser logic checks failed before and passed after. The
PostgreSQL test covers 5,001 tied events with another account excluded.
Local web 88/88, server 317 passed with 9 skipped, isolation 8/8.

## Audit batch 4 (local verification only)

The owner approved D19 and the corresponding AGENTS.md revision for D06.
To opt in, create **Regency Data** directly in the device's Documents folder.
The agent does not provision this folder. Only new UTF-8 `.txt` files directly
inside it qualify for unattended creation. Use a simple name beginning with an
ASCII letter or digit, followed by letters, digits, spaces, underscores or
hyphens. The name including extension is limited to 128 characters. The agent
rejects device names and binary control characters on this path.

The beta quota is 256 files and 10 MiB total, counting existing files.
Subdirectories and reparse entries do not qualify. The agent serializes
unattended writes in process, recounts before the create-only move and never
replaces a file on this path. This is a path rule, not an approval
step. It does not limit other applications or writes elsewhere in the roots.
Under D29 every other permitted write runs with no prompt, and a create that
fails this rule answers `E_PATH_DENIED`.

D07 rejects alternate streams, multiple hard links and reparse components.
The agent verifies opened file handles before reading or copying. D08 holds
directory handles through operations, including ancestor handles during
enumeration and staging. Redirected or linked folders may therefore be denied.

**Disposable Windows VM acceptance pending.** Local Windows checks cover a
junction, a hard link and a concurrent rename. Repeat on a disposable guest
with the .NET 10 SDK before signing off on the filesystem boundary.

```powershell
dotnet test apps/agent/Regency.sln -c Release --filter "FullyQualifiedName~FilesystemBoundaryTests|FullyQualifiedName~D06|FullyQualifiedName~AutoApprovedWriteTests"
```

### R25 — report operator counts with explicit time windows

Count all account rows and live sockets for active devices now. Count
operator invitation issue events and failed tool calls in the trailing 24
hours. Unknown calls are separate. The existing allowlist count stays
distinct. The new fixture failed on the missing totals. Operator tests
passed 3/3, web 94/94, server 330 passed with 9 skipped, isolation 8/8.

## Components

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
| P1 session management | implemented | Both paths renew on authenticated use and expire after 24 idle hours without a fixed lifetime. Better Auth rolls expiry forward 24 hours. The legacy row and cookie renew for 30 days with a separate 24-hour idle check. See D14, D15 and [session tests](../apps/server/test/session-d15.test.ts). |
| Account email at rest | implemented | New accounts.email writes use AES-256-GCM with `v2:keyId:iv:tag:data`. The reader also accepts legacy `v1:iv:tag:data`. Lookups use email_hash. Better Auth keeps auth_user.email in plain text (D18). |
| Invite allowlist CLI | implemented | `pnpm --filter @regency/server invite someone@example.com` inserts the SHA-256 of the normalised address and reports whether it was new. It cannot list who is invited, by design: only hashes are stored |
| P2 device pairing | tested locally | The Windows agent asks for a dashboard code and shows the account before confirmation. The server also supports native sign-in with a verifier. Confirmation locks the account and creates the device, grant and pairing record in one transaction, enforcing the two-device cap. See R11. |
| P2 device approval and revoke | implemented | Each new device stays `pending` until the owner approves it with a passkey. The account is capped at two. Revoke persists the block, cancels calls and waits for a bounded acknowledgement |
| Sign-in rate limit | implemented | 20 sign-in starts per IP per five minutes on the unauthenticated endpoint that makes Google do work. In memory, so it is per process: a shared store is a P6 decision |
| `TRUST_PROXY` | implemented | Config flag, default false. Behind the compose Caddy it must be true, otherwise every request carries the proxy's address and the rate limit treats the whole internet as one caller |
| Agent WebSocket channel auth | implemented | A socket has ten seconds to prove a key or it is closed; a heartbeat or any other message before authentication closes it; one live socket per device, with a replacement closing the older one (4409); a response is accepted only from the device the request went to; and a revoke that lands during authentication still ends the socket. Verified with real sockets. |
| Agent channel requests | implemented | `request`/`response` plumbing, one token per call, `E_CANCELLED` on a cancel, and a `response` accepted only from the device the request went to. Proven end to end against the running server and this machine |
| Write-request origin check | implemented | Every POST, PUT, PATCH and DELETE must come from `PUBLIC_BASE_URL` or an origin listed in `ALLOWED_ORIGINS` (the development dashboard on :3000 needs the second; production has one host and none), per plan 2.2. A request with neither Origin nor Referer is allowed: only a browser sends those, and a non-browser client carries no ambient cookie to abuse. 6 cases in `apps/server/test/hardening.test.ts` |
| Error responses | implemented | One handler for everything unhandled: 5xx logs the error and answers `{code:'E_INTERNAL'}` with no message, 4xx keeps the code and message. Tested against a database that refuses every connection, so the body is proven not to carry SQL, parameters or driver text |
| Cookie parsing | implemented | A cookie value that cannot be decoded is skipped rather than thrown, so a corrupt or hostile cookie costs a 401 instead of a 500 |
| `POST /mcp` | implemented and verified with a real client | JSON-RPC 2.0 over POST: `initialize`, `tools/list`, `tools/call`. An OAuth access token is verified by `requireMcpAuth` (signature against the auth server's JWKS, issuer, expiry, audience naming this endpoint) before a line of JSON-RPC runs, then mapped to the person's own device and the scopes the token carries; a token that asked for no tool scope gets `devices.read` and no more. The development token still answers outside production. Verified end to end on 2026-12-24: Claude connected as a custom connector, listed tools, and a call ran on a real paired machine |
| Approval refusal states | removed (D29) | The four codes the plan named in 4.6(a) went with the prompt that raised them. `E_NO_INTERACTIVE_SESSION` stays in the protocol error table for compatibility and nothing emits it. A call is refused before dispatch for a scope the token does not carry (`E_SCOPE_DENIED`) or a device that is offline, paused or revoked (`E_DEVICE_OFFLINE`) |
| Device grant | implemented | `device_accounts.scope` is read on every MCP call and is the ceiling: a token cannot widen what the machine's owner allowed. `PUT /api/devices/:id/scopes` changes it from the dashboard, `devices.control` implies `devices.read`, `fs.admin` is a grant the privileged broker needs rather than a scope, and the change writes a `device.scopes_changed` audit row. 6 cases in `test/device-scopes.test.ts` and 1 in `test/pairing.test.ts` |
| Tool call trail | implemented | Every `tools/call` opens a `tool_calls` row before the request leaves the server and closes it with the outcome, the error code and the duration. `audit_events` gets one `tool.call` per call, and one `tool.refused` for a call the credential may not make. Arguments are stored as a shape and a digest, never as values: the path a call touched is not in the database. A failed audit write is logged and never fails the call. 6 cases in `test/audit.test.ts` |
| Approval trail | removed (D29) | There is no approval row to write. `0019_drop_approvals` dropped the table, and `approval_pending` and `approval_result` are parsed and ignored. What records a call is `tool_calls` and `audit_events`, above |
| Agent channel through the tunnel | implemented | `mcp.wolfx.store` routes `/api`, `/mcp`, `/agent-ws` and `/.well-known` to the server and everything else to the dashboard. Before this, `/agent-ws` fell through to the dashboard and no agent could connect at all: the OAuth connector completed and every tool call answered `E_DEVICE_OFFLINE`. Verified with a real paired device answering `get_system_info` |
| Invitation rule | tested locally | D23 admits members, operator invitations and valid personal invite redemptions. A session alone cannot access the dashboard or grant device consent. See R05 for HTTP tests and the limits of provider coverage. |
| Personal invite links | written, never executed | Every account has one code (`accounts.invite_code`, minted on first read, backfilled by migration 0014). `GET /api/me` answers with the code, how many people it has admitted and the cap, and the dashboard header shows "Invite friends (n of 5)" in the account menu with the link and a copy button. The link is `https://<dashboard host>/join/<code>`, built from the browser's own origin because the join page is on the site and the API is a different host. `test/invites-signup.test.ts` covers the code, the count and the copy source; nothing has been rendered in a browser |
| Invite redemption | written, never executed | A join link sets an httpOnly, SameSite=Lax cookie (`regency_invite`, 15 minutes) before the Google round trip, and `POST /api/signup/landing` reads it after. Redemption runs in one transaction that locks the inviter's row, so two people cannot both take the last place; `uq_invite_redemptions_invitee` means one person cannot spend two invites. Quota defaults to 5 (`accounts.invite_quota`). The landing clears the cookie either way. Covered by `test/invites-signup.test.ts`; the cookie is set by the web app's `/join/[code]` route handler, which no test drives |
| Waitlist | locally verified in R09 | The public form (`POST /api/waitlist`, ten an hour per caller) confirms receipt without returning a position or total. Repeats and a later sign-in keep the original place. `GET /api/signup/waitlist` returns the signed-in visitor's own standing. |
| Operator waitlist | written, never executed | `GET /api/operator/waitlist` lists the line in order and `POST /api/operator/waitlist/:id/admit` admits one person: it closes the row, adds the address to the allowlist (the admin override, so the admission survives a fresh sign-in) and admits the account if one exists. Both routes are gated by the same `OPERATOR_EMAILS` check as the overview, and answer 404 to everybody else. `test/invites-signup.test.ts` and `test/operator-e08.test.ts` cover it |
| Account menu | written, never executed | The dashboard header has the person's avatar (the Google picture better-auth keeps, initials only when there is none) opening a menu whose one item reads "Invite friends (n of 5)" and opens the link, the code and two copy buttons. Rendered by a client component fed from `GET /api/me`; the label is a pure function with its own test (`apps/web/app/invite-code.test.ts`) |
| better-auth mounted | implemented | `/api/auth/*` and `/.well-known/*` are bridged from Fastify to better-auth's web handler. The form-encoded body the OAuth token endpoint uses is passed through as raw text, and `set-cookie` keeps its array form so a second cookie is not lost. 3 cases in `test/better-auth.test.ts`, including one proving the handwritten `/api/auth/me` still answers |
| OAuth discovery and the full flow | implemented and verified end to end | The MCP plugin serves `/.well-known/oauth-protected-resource` with `resource` set to `MCP_BASE_URL/mcp`, and the authorization-server metadata the client reads next. A test drives the whole path against the real plugin: dynamic registration, authorize with PKCE, the consent call, the code, and the token exchange, and asserts the access token carries the MCP resource in `aud`. `/signin` starts the better-auth Google flow and `/consent` answers the consent endpoint with the signed query. What no test covers is Google itself: the suites sign in with email and password, which only exists under NODE_ENV=test. The same file proves the refresh grant: a refresh token exchanges for a new access token on the same registration and the new token is accepted at `/mcp`, which is what carries a connection past the access token's hour without the client being added again (P3's own acceptance line). How a person adds the connector, and what each failure means: `docs/connect-claude.md` |
| Database schema and migrations | implemented | `0000_baseline.sql` generated by drizzle-kit from `src/db/schema.ts`, applied to the local database: 10 tables and their indexes verified with psql. CI applies it before the tests |
| Database connection | implemented | Verified twice on 2026-12-21: in CI against `postgres:16-alpine`, and locally against PostgreSQL 16.13 on `localhost:5432` |
| `apps/web` | implemented for P1 scope | The dashboard reads the session on the server and redirects to `/signin` without a session. The same-origin API proxy forwards sign-out responses and cookies. The sign-out button waits for confirmation and offers a retry on failure (R07 above). |
| Windows agent shell | implemented | Tray icon with a status line and a menu, a per-user settings file under `%LOCALAPPDATA%\Regency`, and a clean start with no administrator rights. Started on the development machine: the process stays up and writes its sealed key |
| Device key | implemented | Ed25519 generated on the machine, seed sealed with DPAPI (current user) into `device.key`. A sealed file that will not open (copied from another PC or user) is replaced and the machine pairs again. 4 xunit cases in `DeviceKeyTests` |
| Agent pairing flow | implemented | The window opens the browser for Google sign-in, receives the loopback redirect, shows the account email, and sends the public key only after the person clicks confirm. No code is typed and nothing is shown by the site for copying |
| Agent channel client | implemented | Dials out to `/agent-ws`, signs the challenge nonce, sends `hello` after `auth_ok`, heartbeats every 25s, and reconnects with backoff. Verified against the running server with a real device row: state reached Connected and the server recorded `last_seen` and the agent version |
| Local approval window | removed (D29) | Nothing on the machine asks a person before a tool runs. The dispatcher checks the tool is implemented and in the catalogue, reserves the action in the journal when the tool changes the machine, and runs it. The path roots, the working-directory check and each tool's caps are the machine's own limits |
| `fs_write`, `fs_delete`, `run_command` | implemented | Reachable through the channel when the token's scope, the client's consent row and the device grant allow them, with no local prompt (D29). `fs_write` creates, overwrites or appends inside the roots; `fs_delete` quarantines; `run_command` executes as described in `ExecTools` |
| `fs_move` | implemented | Moves or renames a file or folder inside one root to a destination inside the same root, on one volume, with `create_parents` on request. It never replaces an existing destination, and it is journaled like every other mutation. Phase 1 built it end to end; the capability gate means only an agent that advertises it is offered it |
| `search_files`, `fs_list` depth | implemented | `search_files` matches a name or a regular expression inside text files under a root, returns the line and an excerpt, and is bounded by a result count, a 10-second budget and a 12-level depth. `fs_list` lists 1 to 3 levels breadth-first. Both are read-only and need no approval, which is why the caps are enforced on the device |
| `fs_read` ranges | implemented | One call carries at most 1 MiB. A file that fits comes back whole with its sha256 and its total size. A larger one is refused with `E_RANGE_TOO_LARGE` and the total size, so the caller knows to ask for windows; with `offset` it gets up to `max_bytes` from there. Every range carries the whole file's digest and total, not the chunk's, so ranges that reassemble can be proved to be the same file. Two xunit cases: a file over the cap is refused whole and then read back in two ranges that equal the original bytes, and an offset past the end is refused |
| Dashboard file read | implemented | `POST /api/devices/:id/read` takes the dashboard session, refuses a device the account does not own with 404 and a missing session with 401, checks the machine's grant with the same mapping the MCP path uses, and sends `fs_read` down the same channel and the same tool. The device page has a path box that shows the text, the byte count and how long the round trip took. 3 vitest cases in `test/device-read.test.ts`; the live timing on a real machine has not been measured from the page yet |
| `get_system_info` | implemented | The fields the catalogue promises: host, OS, architecture, runtime version, agent version, processor count, uptime, free and total disk |
| Device waiting for approval | implemented | A pending machine is closed with 4402 instead of 4401, so the agent keeps asking every 30 seconds and shows "waiting for approval in the dashboard" instead of deciding it was unlinked and stopping. The tray starts the channel after a pending pairing; the test approves the device and then connects it |
| Agent tool tests | implemented | The Windows suite covers the D19 text-only workspace and quota, the journal's replay refusal, cancellation, command trees, journal concurrency, path guards and channel disconnects. |
| ActionJournal | implemented | Reserve/commit/fail/query with fsync. The reservation creates its file with CreateNew, so a second caller for the same action id is refused instead of overwriting the first. 7 xunit tests, including sixteen concurrent reservations. An action still reserved when the process stopped is marked Unknown on the next start, not Failed: nobody can say whether it ran, and the id is never replayed |
| `FsTools` path check | implemented | Every path is resolved and checked against the roots before it is opened or created, and a path that leaves them through a link is refused. The check does not stop at the path: reads, writes and the content search re-check the final path of the handle they actually opened (`GetFinalPathNameByHandle`), `fs_list` proves each directory it walks through a handle before reading its names, and a file symlink inside a root is never read through. A write is written beside the target and moved into place, so a cancel cannot leave a truncated file, and a delete moves the file into a quarantine folder instead of destroying it. A call cancelled before it runs changes nothing: the dispatcher checks the token before any changing tool starts |
| `ExecTools` | implemented | Runs the program with an argument list and no shell, so nothing in an argument can become a second command; both streams are capped at 64 KB, the process tree is killed on timeout, and a working directory outside the roots is refused before anything starts |
| Beta machine supervision | implemented on the development machine | Three scheduled tasks keep the beta reachable without anyone opening a terminal: `RegencyPG` starts PostgreSQL at boot (it pointed at a file that no longer existed until it was repointed), `RegencyStack` runs a supervisor every five minutes that starts whatever is not listening - the tunnel, the API, the dashboard - and appends to the logs instead of truncating them, and `RegencyBackup` dumps the database nightly, reads the dump back with `pg_restore -l` before keeping it, and prunes past fourteen days. Proven: the tunnel was killed, the endpoint answered 502, the task was run, and the endpoint came back 200 with one tunnel process. The reboot path itself is not exercised yet |
| Docker Compose + Caddy | implemented | CI run #5 on 2026-12-21: the Caddyfile validated, compose validated, both images built, and the server image booted and answered `/api/health`. Still unexercised against a real domain and a real TLS handshake |
| `infra/scripts/backup.sh` | implemented | Writes a dump to `BACKUP_DIR`, uploads it with rclone when `BACKUP_REMOTE` is set, and reads it back to prove it arrived. Verified locally against an rclone `:local:` target and in CI. Refuses to pass with `REQUIRE_OFFBOX=1` when no remote is configured |
| infra/scripts/restore.sh | implemented | Non-scratch targets require explicit confirmation and a managed service stop. Restart follows successful restore, revocation reconciliation and a database readiness query. |
| `infra/scripts/test-r1.sh` | implemented | Stubs docker, pg_restore, psql, rclone and curl, then asserts the production scripts fail closed: a failed restore leaves the server stopped, the backup preflight refuses a target it cannot verify, and the metrics check covers every series the alert rules use. Runs as its own step in the CI `infra` job |
| `infra/scripts/check-backup-remote.sh` | implemented | Proves the off-box target before a nightly run trusts it: writes a probe, reads it back byte for byte, deletes it, and checks the `pg_dump` major against the server. CI runs it against rclone's local backend and asserts it exits 64 when no remote is set. The provider-specific part is the rclone config, which `docs/backup.md` covers along with the restore drill |
| `infra/scripts/test-backup-restore.sh` | implemented | Passed end to end on a real PostgreSQL 16.13, and it now drives `backup.sh` and `restore.sh` themselves rather than a parallel copy of their commands |
| CI (`ci.yml`) | implemented | Running on GitHub since 2026-12-21. The node job reaches the database checks; the restore step is the one that failed and was fixed |
| Channel rules | implemented | 2 vitest cases on the agent channel itself: a call to a device with no socket is refused with `E_DEVICE_OFFLINE`, and the fifth open call on one device is refused with `E_DEVICE_BUSY` instead of queueing, because five open calls on one machine is the cap |
| `tests/isolation` | implemented | The release gate, run as a named step in the CI `node` job against the same PostgreSQL, so a run where it fails cannot be called green |

## Known gaps that are decisions, not bugs

- PostgreSQL 16 is the version in the plan; see D12.
- Node 24 LTS in CI and images; a newer Node on a development machine is allowed but CI is the
  reference.
- `sessions.ip` and `audit_events.ip` are text columns holding the same `v2:<key id>:...`
  envelope as an account email (`lib/ip.ts`), so an address is sealed wherever it is written:
  sign-in, the agent channel's revoke, the MCP audit trail, and the device, passkey and safety
  events. Nothing looks a session or an audit row up by address, so no query was lost. Migration
  `0013_sealed_ips.sql` converts both columns, and `pnpm --filter @regency/server seal-ips`
  re-seals rows written before it, in batches, until it reports 0 remaining
  (`test/ip-sealing-e09.test.ts`). `openIp` passes legacy bare addresses through and returns null
  for absent values or envelopes it cannot decrypt.
- Key rotation is built: the envelope carries the id of the key that sealed it (`v2:<id>:...`),
  `EMAIL_ENCRYPTION_KEY_ID` and `EMAIL_ENCRYPTION_KEYS` form a ring so a new key can be current while
  old rows still open, and `pnpm rotate-email-key` re-seals them in batches with a read-back check
  (`test/keyring-e06b.test.ts`, `test/rotate-email-key.test.ts`). What remains is the schedule: the
  ninety-day cadence is an operational reminder, not code.
- The invite list has a read side: `invited_emails.email_encrypted` keeps the address sealed beside
  the hash, and `pnpm invite --list` prints each address, when it was invited and whether it has
  signed up (`test/invites-e07.test.ts`). Rows invited before the column existed show as
  "invited before addresses were stored" rather than being guessed at.
- The server image carries the deploy layout, not the repository: the runtime stage is what `pnpm deploy --filter @regency/server --prod --legacy` produces (46.7 MB measured: dist, production node_modules, no apps, no tests). `pnpm deploy --filter @regency/server --prod` in
  CI asserts that shape and prints the size, because the development machine has no Docker.
- The web build stage uses the repository. The runtime stage copies `apps/web/.next/standalone`,
  `apps/web/.next/static` and `apps/web/public` from that stage and runs `node apps/web/server.js`.
- Pair codes live in a store chosen by the deployment (`lib/pairing-store.ts`): memory when there is
  one process, Redis when `REDIS_URL` is set, and both are held to the same contract test. A restart
  still costs one sign-in in the memory case. CI runs a redis:7-alpine service and the Redis half of the contract test against it, because
  a store that only ever ran in memory is not evidence about Redis.
- ActionJournal records the action id, the state and a tool plus argument fingerprint, but the fingerprint is only stored, not compared: a second call with the same id is refused as a replay, and telling a retry of the same call from a different call reusing the id needs the fingerprint checked rather than recorded.
- (closed) better-auth used to log `could not seed resources at startup` in the test run. Two
  causes: the plugin's seeding query meeting a pool another test file had closed, and the
  generated schema pointing the client-resource foreign key at the resource row id instead of its
  identifier, which made every registration fail. Both are fixed, and `LOG_LEVEL=silent` now
  reaches better-auth's own logger, so the suite prints nothing it does not mean.
- `tool_calls.decision` and the `approvals` row it summarised are gone (D29, migration
  `0019_drop_approvals`). A call's record is its `tool_calls` row and its `audit_events` rows:
  outcome, error code, duration, and the shape and digest of its arguments.
- A client that registers without naming scopes now registers with `devices.read devices.control` as
  well, because a connector that asked for the defaults got a token with no tool scope and was
  refused at every call (A01, `oauth-default-scopes.test.ts`). What a token may actually do is
  still the intersection of what it asked for, what the person consented to on a named device, and
  that device's grant, and nothing on the machine asks a person before a call runs (D29).
  Per-connector grants (this client may write, that one may not) were the follow-up; E06 built the
  per-client question of what the consent screen may promise before they exist. Per-client scopes
  are now settable: the Connections panel narrows a connection's consent row
  (`PUT /api/clients/:clientId/scopes`), the row every call is filtered through, and rewrites its
  live access tokens to match.
- The device grant has a switch on the dashboard: each machine lists read, change files and run
  programs, and changing one is a passkey step-up (`PUT /api/devices/:id/scopes`). Read stays shown
  as on and fixed while either of the others is on, because the server implies it.
- `InteractiveSession` was measured on a locked machine on 2026-12-24 by running the agent's own
  code from a probe project: with LogonUI in the session it answered false, and the channel
  refused with `E_NO_INTERACTIVE_SESSION`. The same measurement is why the check was what it was:
  `OpenInputDesktop` kept returning the session's `Default` desktop while the machine was locked,
  so the input desktop alone would have opened a prompt nobody could see. The lock-screen process
  is the signal that actually changes. D29 removed the prompt, so nothing calls the check now:
  `InteractiveSession.cs` stays in the tree with no caller.
- Nothing renders the trail yet. The dashboard timeline the plan asks for is not built, so these
  rows are readable only from the database.
- Optional fields on the wire are `nullish`, not `optional`. The agent writes an absent field as
  null, and a schema that accepted only `undefined` closed the socket on the first real answer
  with "message did not match the protocol". Worth remembering for every field added to the
  protocol.
- D16 is settled by D18: better-auth owns sign-in and the OAuth 2.1 endpoints, `user.email` holds
  the address in clear, and the encrypted copy in `accounts` with `email_hash` stays the audited
  record and the lookup key. What that gives up is the property that no address is stored in
  clear; see `docs/adr/0001-better-auth-for-oauth.md`. What the move must not lose is D13's
  invite allowlist, D14's renewing session window and D15's leave-other-sessions-alone, and the
  suite covers all three.
- Google sign-in is verified against a real Google account in a real browser: the flow completes,
  the callback sets a session, and the dashboard shows the account and its paired device. It took
  two fixes that no test could have found, because the suites sign in with a test account and
  never cross origins: better-auth trusted only its own baseURL, so the dashboard origin answered
  "Invalid origin", and the sign-in asked for a relative callbackURL, which resolved against the
  API and landed the person on a 404 after a successful sign-in.

## P6 — hardening (in progress, 2026-12-25)

- **Rate limit on `/mcp`.** 120 JSON-RPC requests a minute per bearer token, falling back to the
  address for a caller with none, answering 429 `E_RATE_LIMITED` with `retry-after`. Keyed by
  credential because every caller arrives through one tunnel. `b947cd9`.
- **Stop switch.** `accounts.paused_at` / `paused_reason` (migration 0006). While set, `/mcp`
  answers 423 `E_PAUSED` before it even chooses a device, and the dashboard's own read route
  refuses the same way, so stopping is one decision rather than a hunt through tokens. Stored, not
  in memory: a restart must not quietly start an account again. `GET /api/pause` reads it. `POST /api/pause` records changes and audits them atomically.
  See Batch 3 above for local stop and resume verification.
- **Activity on the dashboard.** `GET /api/audit` merges tool calls and account events, metadata
  only, and the panel under the device list shows the switch and the last 25 entries. The
  duplicate event per tool call is dropped where the list is built. `6a6dda3`, `39985a8`.
- **Passkeys and step-up.** The dashboard enrols and removes passkeys and prompts
  for protected actions. See the Batch 2 verification notes above and decision D22.



## The audit findings, and where each one closed (2026-12-25)

Every row names the commit and the test that holds it. A row with no test is not closed.

| Finding | Commit | Test |
| --- | --- | --- |
| E01, E04 (CI) | b44130e | `tests/ci/audit.test.mjs` |
| A01-A05 | 204276d | `test/oauth-round-trip.test.ts` |
| A01 (registration default) | 4d63431 | `test/oauth-default-scopes.test.ts` |
| D01-D04 | 5f88d3c | `test/step-up.test.ts` |
| D05, D10 | 4c55105 | `test/channel.test.ts` |
| D06-D08 | 3f1dfc8 | `Regency.Agent.Tests/FilesystemBoundaryTests.cs` |
| D09 | acc6009 | `test/audit.test.ts` (D09), `test/channel.test.ts` (inbound nonce) |
| B02 | f3d9280 | `test/revoke-all-b02.test.ts` |
| C04 | c03b8ed | `test/restore-c04.test.ts` |
| C02 | 47e5907 | `test/logs-c02.test.ts` |
| E02 | 57eb2f8 | `test/audit-precondition-e02.test.ts` |
| E03 | a18dab0 | `test/audit-export-e03.test.ts` |
| E04 (two accounts, route gate) | 9f104fb | `test/two-accounts-e04.test.ts`, `test/route-inventory-e04.test.ts` |
| E06 | 42d2506 | `test/clients-e06.test.ts` |

Still deferred, with the reason each one is deferred:

- **The Windows VM drill for D06-D08.** The acceptance tests for reparse points, junctions and
  concurrent renames need a disposable Windows machine. There is none on the development machine:
  Windows Sandbox is not enabled (no hypervisor) and VMware has no guest registered. The local
  checks pass; the VM verification is recorded as pending, not as passed.
- **Code signing.** The installer and the agent are unsigned. That is a certificate the owner has
  to buy, and until it exists every other machine shows an unknown publisher.
- **The privileged broker and the install half of auto-update.** Both are P7.

### R26 — verify idle metrics and alert recovery

The original scrape omitted idle connection and refusal series. Before
traffic or refusals, the server now exposes zeros for both. The smoke check
accepts actual unlabeled samples. Removing each rule series failed the
fixture independently. The metrics suite went from one failure to 5/5.
Promtool 3.17.0 confirmed the connection alert was inactive at 14 minutes,
firing at 15 and cleared at 16. Run promtool test rules infra/alerts/regency.test.yml.
Web 94/94, server 330 passed with 9 skipped and isolation 8/8.

## Monitoring and alerts (2026-12-26)

- `GET /metrics` serves the Prometheus text format: requests by route and status, a latency
  summary, rate-limit refusals, and the agent connections open (`lib/metrics.ts`,
  `test/metrics-e11.test.ts`). It answers the machine it runs on until `METRICS_TOKEN` is set,
  and then it wants the bearer; the scrape never counts itself.
- `infra/alerts/regency.rules.yml` holds six rules, each with the action its annotation asks for,
  and `infra/scripts/check-metrics.sh` fails a deploy whose scrape is missing a series a rule uses.
- What is left is deployment, not code: running Prometheus and the blackbox exporter that probes
  `/api/health/ready`. `docs/monitoring.md` has the scrape config for both.

## The mutation response contract (2026-12-26)

A mutating call answers with the tool's own result, so a command's output and a write's path reach
the model that asked. A retry of the same action id is answered from the stored receipt instead,
which holds `action_id`, `outcome` and an error code and no output at all: the server cannot both
store nothing and replay it. When the receipt could not be committed, the call reports
`E_ACTION_UNKNOWN` rather than success, because a retry that cannot find a receipt would otherwise
have nothing to deduplicate on. A refusal the device stated, such as a path outside its roots or
a repeated action id, comes back with its own code and message. `test/audit.test.ts` (D09) holds
the first, the third and the fourth.

### R26a — bound Docker logs for all four Compose services

Docker Compose 5.8.1 resolved `json-file` with `max-size: "10m"` and
`max-file: "3"` for caddy, web, server and postgres using the example
environment. Budget roughly 120 MiB for four containers including active
files (4 × 3 × 10 MiB), plus headroom for records crossing the limit.
Extra replicas, images, volumes and backups need separate space.
Existing containers take the settings on recreation. Daemon defaults
and database audit retention are unchanged.

The R26a test failed on 3402e2b and passed after the edit. Local checks
passed for CI tests (38), web (105), server (348 with 9 skipped),
isolation (8) and the Windows agent (102). No local Docker engine was
available. The infra job runs `bash infra/scripts/test-log-rotation.sh`
with a network-isolated container at 2k and three files. It requires
two archives, eviction of the oldest record and readable recent records.

### R27 backup and restore with the revocation ledger

The dump deliberately excludes `revocations`, so a database rebuilt from a dump has no ledger and
every device and grant the snapshot remembers returns un-revoked. `backup.sh` now records the
ledger rows in a sidecar beside the dump and uploads it, and `restore.sh` refuses to finish
(`exit 69`) when a snapshot that carried revocations lands where the ledger cannot show them.
`infra/scripts/test-revocation-restore.sh` proves the refusal and the accepted path in the infra
job. The drill needs `psql` and a PostgreSQL server, so it runs in CI rather than on the Windows
development box, where neither is installed.

### R28 the privacy page against the schema

`apps/web/app/privacy/page.tsx` already describes itself as written from the schema. It now has a
test that reads the schema back and holds it to that: `tool_calls` carries `args_shape` and
`args_hash` and no column that could hold an argument value, `accounts` keeps `email` beside
`email_hash`, `sessions` keeps `token_hash` and no token, and no table in the schema has a column
named for content, a body, output or a payload. Four assertions, four passes against a migrated
database in CI.

Not covered here, and said so rather than implied: the request-log claim lives in the logger rather
than the schema, and the 24-hour receipt retention is proven by the unfinished-call sweep tests
rather than by this file.

