# The 500: I deleted two functions while patching the file

## Cause

The patch that replaced `waitlistStanding` ran from `export async function waitlistStanding(` to
`export type WaitlistRow = {`, and **`joinWaitlist` and `landSignup` sat between those two markers.**
The replacement took them with it. `apps/server/src/http/routes/signup.ts` still imports both
(lines 11-12) and calls them (lines 59 and 70), so every request that lands threw
`TypeError: landSignup is not a function` in about eight milliseconds, before any database round
trip, and the route answered `E_INTERNAL` through the generic handler — which logs `code` and `name`
and never a stack, exactly the one line you saw.

The proof, in two commands:

```
# the file I sent you before the patch has both functions
unzip -p regency-invites.zip apps/server/src/lib/admission.ts | grep -n 'export async function joinWaitlist\|export async function landSignup'
189:export async function joinWaitlist(
231:export async function landSignup(

# the file that patch produced has neither
grep -c 'joinWaitlist\|landSignup' apps/server/src/lib/admission.ts
0
```

Why it booted at all: vitest loads modules through Vite's SSR transform, which turns a named import
into a property access, so a missing export is `undefined` at call time instead of a link error. A
real ESM run (`node dist/index.js` after `tsc`) would have refused to start with "does not provide
an export named 'landSignup'". That the symptom was a 500 on one route rather than a process that
would not boot was itself the tell that this was an import, not SQL.

## All four suspects are clear, with the evidence

- **`.for('update')`**: exists. `for(strength, config = {})` is a method on
  `PgSelectQueryBuilderBase` at `pg-core/query-builders/select.js:722` in drizzle-orm 0.45.4 (read
  from the published tarball, since the sandbox has no `node_modules`).
- **`.set()` with a `sql` value** (the `coalesce` update in `joinWaitlist`): supported.
  `mapUpdateSet` in `drizzle-orm/utils.js` returns `[key, value]` unchanged when the value is an
  `SQL` or `Column` instance, and only wraps plain values in a `Param`.
- **`accounts.inviteQuota`**: exists, in `src/db/schema.ts` and in migration 0014
  (`ALTER TABLE "accounts" ADD COLUMN "invite_quota" integer DEFAULT 5 NOT NULL`). It is also read
  by `personalInvite` on `GET /api/me`, which the passing personal-code test exercises by asserting
  `limit` is 5. No migration is missing.
- **The new `waitlistStanding` SQL**: exercised by the public-form test through `POST /api/waitlist`,
  which passed.

## What changed in this zip

1. `apps/server/src/lib/admission.ts` — `joinWaitlist` and `landSignup` restored **verbatim** from
   the file you already have, in their original place between `waitlistStanding` and
   `WaitlistRow`. The new position SQL from the previous zip is kept, and nothing else in the file
   differs.
2. `apps/server/test/invites-signup.test.ts` — the `invite.code` fix from the previous zip, plus
   the isolation change below.
3. `CORRECTIONS.md` — this note.

## Isolation: every case now starts from an empty line

`beforeAll` became `beforeEach`. Cleaning once at the top of the file was not enough for the same
reason it was needed at all: the quota test's second person and the self-code test's stranger leave
waiting rows behind, so the stranger test's `position 1 of 1` could only hold if it ran first. With
`beforeEach` every case starts from an empty `waitlist_entries` and `invite_redemptions`. Both tables
belong to this feature alone — nothing else in the repository writes to them — so this cannot touch
another suite. `afterAll` still removes only the rows this run created, by hash.

## Checked this time, mechanically

- `node --experimental-strip-types --check` on both changed files: parses.
- A static import check over `apps/server/src` and `apps/server/test`: every relative named import
  resolves to a file that exports that name. It now reports zero value-level misses; the one line it
  still prints is a pre-existing `export type { GoogleOAuth }` re-export it does not parse.
- `signup.ts` imports exactly `joinWaitlist`, `landSignup`, `looksLikeEmail`, `waitlistStanding`,
  and all four exist.

Still unrun by me: no test, no typecheck, no database. The position SQL and the restore are
reviewed, not executed.
