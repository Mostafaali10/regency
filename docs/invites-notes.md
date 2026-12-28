# Invite links and a waitlist — branch `feat/invites`

Nothing was pushed, merged or committed to `main`. The work is on a local branch `feat/invites`
in the clone, and the zip carries every changed and added file at its repository path.

## Read first, honestly: nothing here was executed

- `pnpm install --frozen-lockfile` never completed. The sandbox has Node 22 and pnpm, and it
  downloaded all ~430 packages, but the link phase did not finish inside the tool's time limits,
  so `node_modules` was still empty when I stopped. There is also a PostgreSQL client (14) and
  server binaries in the sandbox, but I never started a server because there was nothing installed
  to run against it.
- So: **no test was run, `tsc --noEmit` was not run, `drizzle-kit` was not run, and migration 0014
  was never applied.** Everything below is written, reviewed by reading, and unverified by
  execution. Treat it as a review candidate, not as a passing change.
- `AGENTS.md` says a component is only implemented when it runs and is covered by a test. Every row
  I added to `docs/status.md` therefore says "written, never executed", not "implemented".

## The migration

`apps/server/src/db/migrations/0014_invites_and_waitlist.sql`, plus the entry in
`meta/_journal.json`. It is hand-written in the shape drizzle-kit produces, which is what the
repository already does for `0011_revocations`, `0012_invite_addresses` and `0013_sealed_ips`:
there are no snapshot files past `0010`, so there was nothing to regenerate. It was not produced by
`drizzle-kit generate` because that could not be run here; the honest next step is to run
`pnpm --filter @regency/server db:generate` on a machine with dependencies installed and confirm it
reports no drift.

Schema changes:

| Change | Why |
|---|---|
| `accounts.invite_code` (text, unique) | The tail of the personal join link. Backfilled for every existing account in the same migration, so a person who has never opened the dashboard still has a link to share. New codes are minted on first read from an alphabet without `0 1 i l o`; the backfill uses hex, which is fine because a code is an opaque string that is looked up, not parsed. |
| `accounts.invite_quota` (integer, default 5) | The cap. A cap, never a counter. |
| `accounts.admission` (text, default `'admitted'`) | `'admitted'` or `'waiting'`. The default is `'admitted'` on purpose: rows written by an operator action, a migration or a test are admitted, and only the public sign-up path marks a row waiting. That keeps every existing route and test working unchanged and leaves one place able to hold somebody back. |
| `accounts.invited_by_account_id`, `accounts.admitted_at` | Who invited whom, and when they got in. |
| `invite_redemptions` | One row per admitted person. `uq_invite_redemptions_invitee` makes "each invite works once" true per person; the count of rows per inviter is what the quota is measured against. |
| `waitlist_entries` | The line. `uq_waitlist_entries_email` on the hash means the landing form and a later sign-in meet on the same row, so asking early keeps the place. `account_id` is deliberately not a foreign key: the row outlives the account it is later matched to. |

## Route and behaviour changes

| Route | Change |
|---|---|
| `GET /api/me` | Now also answers `image` (the picture better-auth kept from Google, null when there is none) and `invite: {code, used, limit}`. One call, because the header needs all of it on every dashboard page. |
| `POST /api/waitlist` | New, public: the landing page's form. Ten addresses an hour per caller. Stores the sealed address and its hash, nothing else. |
| `POST /api/signup/landing` | New, session required: the post-Google decision. Allowlist → admitted; a valid unspent code → admitted and the invite spent; otherwise waitlisted with a position. Always clears the invite cookie. |
| `GET /api/signup/waitlist` | New, session required, admission not required: where the person stands. |
| `GET /api/operator/waitlist` | New, operator only (404 for everyone else, same gate as the overview). |
| `POST /api/operator/waitlist/:id/admit` | New, operator only. Closes the row, writes the address to the allowlist and admits the account if it exists. |
| `lib/auth.ts` | The `databaseHooks.user.create.before` hook that refused an uninvited address is **removed**. It had to go: with it in place a person without an invite cannot get a user row, so the waitlist page is unreachable. The rule moved one step later. |
| `lib/session-account.ts` | `accountForRequest` now also requires `admission = 'admitted'`; a new `signedInAccount` is the ungated version used by the landing route and the waitlist page. `accountForUser` takes an optional admission for the insert only, so an existing row is never demoted. |
| `lib/invites.ts` | Code minting (`personalInvite`, `invitesUsed`) next to the allowlist. The allowlist itself is untouched and still the admin override, CLI included. |
| `lib/admission.ts` (new) | The decision, the redemption transaction, the waitlist and the operator admit. |
| `apps/web/app/join/[code]/route.ts` | Sets the invite cookie and redirects to `/signin`. |
| `apps/web/app/join/page.tsx` | "I have an invitation", typed. |
| `apps/web/app/welcome/page.tsx` | Every sign-in lands here first; it calls the landing route and then routes to the dashboard or the line. |
| `apps/web/app/waitlist/page.tsx` | Position in the line. |
| `apps/web/app/waitlist-modal.tsx` | The landing page's "Join the waitlist" modal and its hero button. |
| `apps/web/app/dashboard/account-menu.tsx` | Avatar button (Google picture, initials only when there is none) and one menu item, "Invite friends (n of 5)", opening the link and code with copy buttons. |
| `apps/web/app/dashboard/layout.tsx` | A 403 from `/api/me` (signed in, not admitted) redirects to `/welcome`; the header gains the account menu. |
| `apps/web/app/signin/page.tsx` | `callbackURL` is now `/welcome`, not `/dashboard`. |
| `apps/web/app/page.tsx` | Hero: "Join the waitlist" and "I have an invitation"; nav keeps Sign in and gains Join the waitlist. |
| `apps/web/app/operator/page.tsx` | The waitlist table, in order, with an Admit button. |

## Where the invite code lives between the join link and the callback, and why

**In an httpOnly, `SameSite=Lax` cookie (`regency_invite`, 15 minutes), set by `/join/<code>` before
the browser leaves for Google, read by `POST /api/signup/landing` after it comes back.**

- `SameSite=Lax` is sent on a top-level cross-site GET navigation, which is exactly the redirect
  Google answers with, and on nothing else: another site cannot cause it to be sent.
- The code never appears in a URL, so it is not in the OAuth state row, the browser history, a
  `Referer` header on the way out, or any log that keeps query strings.
- Fifteen minutes means a code left in an abandoned tab cannot be redeemed next week, and the
  landing clears it whatever the outcome.

The alternative was carrying the code in `callbackURL` (`/join/<code>`), which the flow supports
without any of this code. It was rejected because the code would then sit in the URL the person
lands on, the redemption would happen on a page load that is easy to double-fire or replay, and the
code would outlive the sign-in it was meant for. The cost of the cookie is that the code is bound
to the browser that opened the link: opening a link on a phone and finishing on a laptop needs the
link again. For a single-use invite that is the right trade.

One decision worth the owner's eye: **the personal link is reusable up to the cap (5), not
single-use.** "Each invite works once" is implemented as "each use admits exactly one person, once,
and the same person cannot spend a second invite by landing again", because requirement 1 asks for
one personal link with a count of how many of its invites have been used. If the owner meant five
separate one-use links, that is a different shape: five rows per account instead of one code, and
the dashboard would have to show which link went to whom. It is recorded as D23 in
`docs/decisions.md` so the choice is visible rather than implied.

## Tests added

- `apps/server/test/invites-signup.test.ts` (new, 7 cases): the personal code and its count; an
  invite admitting a person, being spent once, recording the inviter and clearing the cookie; the
  quota refusing the next person into the line; an inviter not admitting themselves through their
  own code; a stranger waiting, keeping their place across two landings and being refused
  `/api/me`, `/api/devices` and `/api/passkeys`; the public form storing an address before any
  sign-in and keeping its place through a later sign-in; the operator listing the line and
  admitting by hand, with the allowlist row written and a non-operator getting 404.
- `apps/server/test/route-inventory-e04.test.ts`: the five new routes added to the map, which is
  what that gate requires.
- `apps/web/app/invite-code.test.ts` (new): the menu label exactly as specified, the code shape,
  the link built on the given origin, and the initials fallback.
- `apps/server/test/operator-e08.test.ts` is unchanged: it still covers the overview gate, and the
  new operator routes are covered in the new file.

Not covered by any test, and named as such in `docs/status.md`: the `/join/[code]` route handler
that sets the cookie, the modal, the account menu and the avatar, the landing page, and anything
that needs a browser. The Google round trip itself remains unexercised, as it already was.

## What to run first on a machine with dependencies

1. `pnpm install --frozen-lockfile`
2. `pnpm --filter @regency/server db:generate` — confirm 0014 matches `schema.ts` and reports no
   drift, and that `_journal.json` parses.
3. `pnpm --filter @regency/server db:migrate` against a scratch database, then
   `pnpm --filter @regency/server test` (the suite creates and migrates `regency_test` itself).
4. `pnpm --filter @regency/server typecheck` and `pnpm --filter @regency/web typecheck`.
5. `pnpm --filter @regency/web test`, then open the site: a join link, a sign-in, the modal, the
   header menu.
