# Decision log

Scope: this log covers the Regency **product** only. The personal build is a separate project and is deliberately not recorded here (D0c).

| # | Decision | Alternative rejected | Why | Date |
|---|---|---|---|---|
| D0a | Invite-only closed beta, 5-10 known people. Multi-tenant code, no public signup. | Public signup from day one | Support and legal exposure before the device path is proven | 2026-12-21 |
| D0b | No code-signing certificate for the closed beta; ship unsigned with a documented SmartScreen path. Buy the certificate before opening to strangers. | Buy a certificate now | Testers are people he knows; $129 buys nothing yet | 2026-12-21 |
| D0c | Regency is the hosted product only. The personal build (Telegram bot, local models, stdio transport, SQLite) is a separate project: not in this repository, not in these decisions, not in the plan. | Keep both in one repository | `AGENTS.md` is binding on every agent that works here. Two products in one tree produce contradictory instructions and an agent will confidently build the wrong one | 2026-12-21 |
| D1 | MCP transport is hosted HTTPS with OAuth for every user. No stdio transport in the product. | Ship stdio | The product's job is an endpoint the AI client reaches without a local install beyond the agent | 2026-12-21 |
| D2 | Regency ships no model and no provider integration. The user's own AI client is the intelligence. | Bundle a model provider | "No model of ours" is a product guarantee, not a missing feature | 2026-12-21 |
| D3 | Interface: the web dashboard for accounts, devices, pairing and usage; the user's own AI client for everything else. No chat UI and no messaging-bot interface. | Build our own chat UI or a bot | Meet users in the client they already use | 2026-12-21 |
| D4 | Agent runs as the normal user, never admin by default. Admin control is opt-in and explicit. | Install as a service | Least privilege; a service cannot show a local approval prompt | 2026-12-21 |
| D5 | Approval required for every write, delete, execute, privileged action. Read-only runs on scope alone. | Confirm only "dangerous" calls | The distinction is unreliable; the user is the boundary. **Partially superseded by D19** for a write to a path that does not exist yet | 2026-12-21 |
| D6 | File roots enforced on the device with a signed config, deny by default | Server-side check only | A compromised server must still not read the disk | 2026-12-21 |
| D7 | PostgreSQL only: one database, one schema, for the product. | SQLite anywhere | The product is multi-tenant and hosted; a second engine buys nothing and doubles the migration surface | 2026-12-21 |
| D8 | Device-local approval is the anti-session-theft control; device keys only prove device identity | Signed agent replies | Signing replies proves the device, not the user's intent | 2026-12-21 |
| D9 | Idempotency: client-supplied action_id with a device-side journal (hash + fsync before side effects) | Deriving the key from an argument hash | An argument hash blocks legitimate repeats of the same command | 2026-12-21 |
| D26 | Owner revoked D10 on 2027-01-01. UI automation, screen capture and browser control are in scope and ship as product tools. | Keeping D10 | The owner's instruction is to ship the full YourHand tool set in Regency, so the earlier boundary is withdrawn. The risks D10 named (breakage with OS and app updates, support load) are accepted and handled per tool in the plan, not by withholding the tools | 2027-01-01 |
| D27 | Owner's decision, 2027-01-01: the 96-tool catalogue matches YourHand's definition set — names, descriptions, inputSchema, annotations, execution.taskSupport and securitySchemes — and only the implementation is Regency's. The one value that is ours is the icon URL, which points at regencyx.me. | Renaming, merging or re-wording the definitions to fit Regency's own conventions | The owner asked for the catalogue to match YourHand exactly, so a client that knows one product can call the other. PR #74 landed a paraphrase instead; this row and the commit that restores the definitions are the correction | 2027-01-01 |
| D28 | Owner's decision, 2027-01-01: §7 of docs/adr/0002-p7-privileged-actions-and-updates.md is closed and the proposal is accepted as it stands. Regency may ship its own opt-in LocalSystem service that the agent reaches over the regency-privileged named pipe, so that windows_admin can start services, elevated processes and protected files without a UAC prompt per call. | Implementing remote elevation without that ADR, or widening it in the plan | The owner asked for the capability; the ADR already sets its limits — typed operations only, a local per-device allowlist the server cannot widen, a journal on both sides — and those limits are why it is safe to add | 2027-01-01 |
| D29 | Owner's decision, 2027-01-01: there is no device-side approval for any tool. The device never prompts; every tool runs on the token's scope cut down to the client consent and the device grant. Supersedes D5, D8, D19, the local approval part of D24, D25's delete rule and ADR 0002's per-request confirmation. | Keeping a prompt for destructive tools | The owner's instruction: no approval anywhere, on any of the 96 tools. What remains as controls: scopes and grants, the dashboard stop switch, the device journal with replay refusal, per-call receipts and the audit trail. The property given up: a stolen session with write or execute can act on the machine with no local click, and a compromised server can dispatch any tool the device grant allows | 2027-01-01 |
| D30 | Owner's decision, 2027-01-01: scopes are YourHand's two, `devices.read` and `devices.control`, taken from the annotations in tools.json. `fs.admin` is a device-grant value required by the privileged path, never a token scope. | Regency's read/write/execute/privileged split | The owner's rule is to do what YourHand does wherever a choice is open. YourHand has no write-only grant, so neither does Regency; a client with `devices.control` can write files, run programs and reach the broker's allowlist, and per-client consent is what narrows one connector. Supersedes the four-scope model in apps/server/src/policy/scopes.ts and every grant string built on it | 2027-01-01 |
| D31 | Owner's decision, 2027-01-01: task checkpoints and device locks live on the server, keyed to the signed-in account, as YourHand's do. The device keeps nothing. | Storing them on the PC in the journal directory | YourHand's checkpoint_list, checkpoint_get and device_lock_status read the account's records, and the owner's rule is to match it. This is a deliberate exception to AGENTS.md invariant 2 (nothing stored but metadata): the rows hold the checkpoint text the tool is asked to persist. `task_checkpoints` and `device_locks` are the only tables that hold task content | 2027-01-01 |
| D32 | Owner's decision, 2027-01-01: Regency ships one product and one release. There is no interim release between phase 2 and phase 3. | Cutting a release after the filesystem, process and input work | YourHand ships one product; the owner does not want an interim cut. The risk accepted: a defect in any of the three phases is found by the same beta users in the same week, with tests/isolation as the only gate before them | 2027-01-01 |
| D33 | Owner's decision, 2027-01-01: the privileged path is authorised by the administrator-protected device allowlist plus the `fs.admin` grant, with no per-request prompt, no approval id and no 25-second window. ADR 0002's body is rewritten to match. | The ADR's per-request local decision and elevated per-action confirmation | The owner's rule again: YourHand's Admin Control authorises from the enrolled device policy, and D29 removed per-call approval everywhere. The ADR's other controls stand unchanged — typed verbs, the local allowlist the server cannot widen, a journal on both sides, no UAC automation | 2027-01-01 |
| D34 | Owner's decision, 2027-01-01: `windows_admin` ships, and it works the way YourHand's does. A local authenticated SYSTEM broker performs one of six named actions - `service_query`, `service_control`, `process_start`, `file_read_text`, `file_write_text`, `native_interactive` - each explicitly authorized on the device before it runs, each journalled. There is no free-form command and no caller-supplied verb. | Leaving the tool unimplemented (D28, ADR 0002 P7-01), and my own earlier proposal to drive it through a UAC prompt | YourHand's own definition in tools.json says it runs through a local authenticated SYSTEM broker and that it never automates UAC or Winlogon secure-desktop approval, so a prompt is not the gate it uses and the broker is. The owner's rule is to do what YourHand does wherever a choice is open. This supersedes P7-01's remote-operations prohibition for these six actions only; every other privileged path stays closed. | 2027-01-01 |
| D11 | PostgreSQL is the only durable data store. Redis, if enabled, is ephemeral-only for presence/rate limits and is never authoritative for accounts, devices or sessions. | Use Redis or another engine as persistent product storage | The plan references Redis as infrastructure, while D7 is PostgreSQL-only for authoritative state. This resolution preserves D7 without treating a cache or coordination broker as a second product database | 2026-12-21 |
| D12 | Runtime versions are pinned to the plan: PostgreSQL 16 and Node 24 LTS in CI and in the images. A newer Node on a development machine is allowed, CI is the reference. | Track the newest release of each | The plan is the approved document and a version drift between plan, CI and image is how a bug that only appears in production gets built | 2026-12-21 |
| D13 | P1 invitation access uses an `invited_emails` allowlist keyed by the SHA-256 hash of the normalized email address. The beta is invite-only and the allowlist is seeded by migration or controlled database operations. | Public signup or account creation from Google alone | It is the smallest secure implementation for 5-10 known beta users; the allowlist can be replaced or extended later without changing OAuth or session code | 2026-12-21 |
| D14 | The session window is thirty days, renewed on every authenticated request, with a 24-hour idle timeout and no absolute cap. The row and the browser cookie both move forward. | A fixed thirty-day expiry from sign-in | Plan 2.2 says a renewable thirty-day session; a fixed cap logs out a daily user on day thirty for no security gain. What ends a session is the idle timeout, sign-out, a device change (P2) and revoke-all, which is what the plan actually relies on | 2026-12-21 |
| D15 | A new sign-in leaves the account's other sessions alive. revoke-all is the only "sign out everywhere". | Revoke the other sessions on every sign-in | The plan revokes on sign-out or device change only, and the product is meant to be open on the dashboard and a second device at once. A silent single-session rule is a decision nobody made, and it would have logged the dashboard out whenever the user signed in elsewhere | 2026-12-21 |
| D16 | The Google flow stays handwritten through P2. better-auth, with its MCP plugin, replaces it at the start of P3, before a single line of the OAuth 2.1 server is written. | Handwrite the OAuth server, or migrate the whole auth layer now | The plan names a library for auth and lists handwritten auth as the rejected alternative. What that rule protects is the OAuth server, discovery, registration, PKCE and token rotation, which is P3's work; P1's criteria are behavioral and already met, and P2 (pairing, device tokens, the WS channel) does not touch the session layer. The trigger is written here so the switch cannot be skipped by starting P3 in a hurry | 2026-12-21 |

| D17 | A second device on an existing account is approved from the dashboard, and an account holds at most two devices. | Require a passkey before adding the second device, as plan 4.8 step 6 says | Plan 4.8 wants layer-3 escalation (passkey) for an additional device, and layer 3 lands in P6. Blocking a second device until then breaks the laptop-plus-desktop case the product exists for, and building WebAuthn inside P2 delays the agent, which is the product. The interim keeps the attack it defends against closed enough for a closed beta of known people: the extra machine is inert until the owner approves it in a signed-in dashboard, and it is visible there by name and time. D18 replaces this the moment passkeys exist. What this does NOT cover, and did not name until an external audit pointed it out: revocation itself still needs only an ordinary session, so a stolen session can cut the owner off from their own device. Layer 3 covers revocation too (plan 4.6/4.7), so P6 must protect revoke as well as add-device, and until then the beta stays small and known | 2026-12-21 |

| D18 | better-auth owns sign-in and the OAuth 2.1 endpoints. Its `user.email` holds the address in clear; the encrypted copy stays in `accounts` as the audited record, and `email_hash` stays the lookup key. | Keep the handwritten sign-in and write the OAuth server here, keeping every address encrypted | D16 already put OAuth in a library, and the migration surfaced the one thing that blocked it: better-auth matches users by the email column's value, which an encrypted column cannot do. Between "one column in clear" and "a security-critical OAuth server written here", the owner chose the library. Recorded in `docs/adr/0001-better-auth-for-oauth.md`. What must not be lost in the move: D13's invite allowlist, D14's renewing session window, D15's leave-other-sessions-alone | 2026-12-21 |
| D19 | Owner-approved D06 beta revision. Only new plain-text files directly in the device's existing Documents/Regency Data workspace may be created unattended, within its quota. All other writes, deletes and commands require device-local approval. | Previous exception for any missing target (2026-12-24) | A new executable or configuration file can change behaviour even without replacing anything. The local policy checks the workspace and quota again before a create-only commit. | 2026-12-25 |
| D20 | Chunked transfer (`chunk` / `chunk_ack` in the plan's appendix C) is deferred. A file is read whole or in ranges, and a range is capped at 1 MB. | Build the chunked transport now, before anything needs it | The protocol, the agent, the server and every MCP tool would change for a limit nobody has hit: the largest legitimate call today is a 1 MB read, and the range path already covers bigger files in windows the caller asks for. Deferring is a decision, not an oversight, so it is recorded here and in `docs/status.md`; the trigger to build it is the first real caller who needs more than a 1 MB read in one answer | 2026-12-25 |
| D21 | The channel authenticates the connection, not each message: the agent signs the server's nonce once, and messages after `auth_ok` are trusted inside that socket. Appendix C asks for a signature on every message. | Sign every message as well | Every call would pay a signature on both sides for one threat: someone who already controls the tunnel or the server process. That party can read the socket's traffic regardless, so per-message signing buys little there and costs latency on the path that has to feel instant. The socket is WSS end to end, the key never leaves the machine, and a replayed `auth` cannot be reused because the nonce is fresh. Recorded rather than left as an unexplained gap between the plan and the code | 2026-12-25 |

## D22 — Mandatory passkeys for beta activation

Owner approved the D01 revision on 2026-12-25. Sign-in allows setup. Beta tool
access requires an enrolled passkey. Device approval, scope changes, revocation,
account resume and audit export each require a fresh, single-use passkey confirmation even
when the account has no key. Without a key those actions remain locked.
Pausing needs only an authenticated session. A resume proof is bound to the
current pause so it cannot restart work after a later stop.
Every new pairing starts pending, including the first and any replacement
after revocation. Approval names the exact pending device and public key.

The first registration requires a verified sign-in within five minutes.
Additional registrations and removals require their own existing-key confirmation.
Add a replacement before removing the last key. The dashboard notifies the
owner of additions and removals. Confirmations expire after two minutes,
bind the session, action, resource and payload, and are spent in the same
transaction as the change. This supersedes D17's interim approval mechanism.

## D23 — Invites and a waitlist replace the allowlist-only door

Owner's decision, 2026-12-28, modelled on yourhand. D13's allowlist stops being the only way in
and becomes the admin override: an address on it is always admitted, and the CLI keeps working.

Every account gets one personal code (`accounts.invite_code`), shown in the dashboard header as
"Invite friends (n of 5)". The code admits one person per use, up to `accounts.invite_quota`
(5 to start), and each admitted person is one `invite_redemptions` row, unique on the invitee.
The count is those rows, never a counter column, so an invite cannot be handed back by editing a
number. **The link is reusable up to the cap rather than single-use:** the alternative, minting
five separate one-use links, was rejected because the owner asked for one personal link with a
count of how many of its invites were used, and a person sharing five links has to keep track of
which they gave to whom. What "each invite works once" means here is that each use admits exactly
one person, once, and the same person cannot spend a second invite by landing again.

Someone who signs in with Google and holds no invite is not refused. They get a user row, a
session and a place in the line, and the product's routes refuse them through one check in
`accountForRequest`. The better-auth `user.create.before` hook that used to throw is gone: with it
in place the waitlist could never be reached, because the user row could not exist.

The invite code travels in an httpOnly, SameSite=Lax cookie (`regency_invite`, 15 minutes) that
the join page sets before the Google round trip, not in the callback URL. SameSite=Lax is sent on
the top-level cross-site redirect Google answers with, and the code then never sits in a URL, the
OAuth state row, browser history or a referrer header. The cost is that the code is bound to the
browser that opened the link; a link opened on one device and finished on another needs the link
again, which is the right trade for a one-use invite.

The waitlist itself is a modal on the landing page that takes an address before any sign-in, with
an "I have an invitation" path that carries a typed code into the same sign-in. The operator page
lists the line in order and can admit one person by hand, which also writes the address to the
allowlist so the admission survives a fresh sign-in.

## D24 — Passkeys are optional for connecting a device

Owner's decision, 2026-12-28 21:29 EET, taken while testing a second account on a friend's PC.
The device grant no longer requires an enrolled passkey. `activeGrant` keeps the ownership,
status, revocation and scope checks and drops the `exists(passkeys)` condition, which is what
turned a fresh account's consent request into a 400 whose message named neither the passkey nor
the rule behind it. D22's "beta tool access requires an enrolled passkey" is withdrawn.

What still holds from D22: approval, scope changes, revocation, account resume and audit export
each require a fresh, single-use passkey confirmation once the account has one, and stay open
while it has none (the D01 revision). Every new pairing still starts pending, and approval still
names the exact pending device and public key. The local approval on the machine is untouched: it
is the factor that decides a write or a command and it does not depend on the dashboard.

What is weaker: connecting a machine to an account now rests on the sign-in session alone, so a
live session can pair a machine without a second factor. What remains in the way is the pending
approval step, the per-device grant and the audit trail. If passkeys come back as mandatory, this
is the row to reverse.

## D25 — Consent grants write and execute access

The owner supersedes D5, D8, D19 and the local approval rule in D24.
The server checks the client's consent for this device and the current device
grant before dispatch. The owner manages access in the dashboard. A consented
client may call fs_write (including overwrite and append) and run_command
without a local window. The D19 workspace exception no longer decides when
to prompt. The agent still enforces file roots, working directory checks,
cancellation and the action journal.

The agent requires a fresh local decision for fs_delete. The relay checks
the matching request, action and approval for every tool that declares
requiresApproval. A missing decision or automatic response cannot authorize
a delete. A program launched with execute access can itself remove files.
The working directory check does not sandbox that program. A stolen client
session with write or execute access can use that access without a second
confirmation on the PC.

**Superseded in part by D29 (2027-01-01).** The delete rule above no longer
holds: no tool prompts, `requiresApproval` is gone from the catalogue, and the
relay no longer checks for a matching approval. What D25 says about consent,
the device grant and the working-directory check still stands.

A compromised server can dispatch writes and commands without any local
authorization check. The agent does not independently verify the client's
consent. An overwrite can destroy the previous contents of a file without
calling fs_delete, so the delete approval offers no protection against it.

Every mutation gets a tool_calls row before dispatch, including the client ID,
device ID and timestamp. That row is the audit record for writes and commands.
Neither produces a per-call approval row. A delete prompt also produces an
approvals row with the local decision. Historical calls and calls without a client identity have a null client ID.

## Change history

- 2027-01-01: added D27 (owner's decision): the tool catalogue matches YourHand's definition set; the icon is Regency's own.
- 2027-01-01: added D28 (owner's decision): ADR 0002 §7 is closed and the privileged service is approved as the ADR describes it.
- 2027-01-01: added D29 (owner's decision): per-call device approval is removed from every tool; D5, D8, D19, D24's local approval part, D25 and ADR 0002's per-request confirmation are superseded.
- 2027-01-01: added D30 (owner's decision): two scopes, devices.read and devices.control; fs.admin is a device grant, not a scope.
- 2027-01-01: added D31 (owner's decision): task checkpoints and device locks are stored on the server, keyed to the account.
- 2027-01-01: added D32 (owner's decision): one release; no interim cut between phase 2 and phase 3.
- 2027-01-01: added D33 (owner's decision): the privileged path is the device allowlist plus the fs.admin grant, and ADR 0002's body is rewritten to match.
- 2027-01-01: added D26 (owner's decision): D10 is withdrawn. UI automation, screenshots and browser control are in scope, and no file in this repository may describe them as a later-phase feature.

- 2026-12-28: added D24 (owner's decision): passkeys are optional for connecting a device;
  D22's mandatory-passkey rule is withdrawn and its step-up rules otherwise stand.

- 2026-12-28: added D23 (owner's decision): invite links with a quota and a waitlist replace
  allowlist-only sign-up; D13's list becomes the admin override.
- 2026-12-25: added D20 and D21, both deferred on the owner's approval at 14:35 EET: no chunked
  transfer, and connection-level authentication without a signature per message. Appendix C asks
  for both; the reasons they are not built are in the rows.
- 2026-12-24: added D19 (owner's instruction): a write to a path that does not exist runs
  without a window; anything that could replace or destroy existing content still asks. D5 is
  partially superseded.
- 2026-12-21: added D18 (owner's choice at 23:15 EET): better-auth takes over sign-in and OAuth;
  the address is stored in clear in its user table. See `docs/adr/0001-better-auth-for-oauth.md`.
- 2026-12-21: added D17 for the interim second-device approval while passkeys wait for P6.
- 2026-12-21: ratified D11 (it had been proposed) and added D14, D15 and D16 after a second P1
  audit. D14 and D15 change behaviour: sessions renew on use, and a sign-in no longer revokes the
  account's other sessions.
- 2026-12-21: added D13 for the P1 invite allowlist.
- 2026-12-21: added D12. The scaffold had shipped PostgreSQL 17 and Node 22 while the plan specifies PostgreSQL 16, so the image, the CI service and the plan now agree.

- 2026-12-21: added D0c and restated D1, D2, D3 and D7 as product-only decisions. Their earlier wording described a personal build (stdio transport, a configurable model provider with Ollama, a Telegram interface, SQLite) that is no longer part of this repository.

- 2026-12-25: original D22, superseded by the owner-approved D01 revision above. **The four account actions ask
  for a passkey once the account has one.** Adding a device, changing a device's scopes, revoking
  it, and exporting the audit trail each call `takeStepUp`, which looks for a confirmation that
  was answered by the account's own passkey in the last two minutes and not yet spent. One
  confirmation pays for one action, enforced by a conditional update rather than by trust. While
  an account has no passkey the gate opens: refusing every action until a passkey exists would
  lock a beta user out of the dashboard they already have, and removing the last passkey is
  itself gated, so the hole closes the moment a key is enrolled. This is what D17 was waiting
  for. The WebAuthn ceremony needs a real authenticator, so `test/step-up.test.ts` proves the
  decision the ceremony feeds, not the ceremony.

