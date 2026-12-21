# ADR 0001: better-auth owns sign-in, and the address is stored in clear in its user table

- Status: accepted (owner decision, 2026-12-21 23:15 EET)
- Supersedes nothing. Extends D16.

## Context

D16 says better-auth, with its MCP plugin, replaces the handwritten Google flow before a line of
the OAuth 2.1 server is written. When the migration was attempted, one collision had to be
resolved first.

better-auth brings its own `user`, `session`, `account` and `verification` tables and looks users
up by the email column's value. This schema stores the address encrypted at rest (AES-256-GCM in
`accounts.email`, with `email_hash` for lookups), because the plan asks for it and because the
address is the most identifying field in the database. An encrypted column cannot be matched by
value, so better-auth cannot find a user by email in it without a custom adapter that would have
to rewrite its own queries.

Two options were put to the owner:

1. better-auth as planned; the address is stored in clear in better-auth's `user.email`; the
   encrypted copy stays in `accounts` as the audited record.
2. Keep the handwritten sign-in and write the OAuth 2.1 server ourselves, keeping the address
   encrypted.

## Decision

Option 1. The owner chose it on 2026-12-21 at 23:15 EET.

## Consequences

- `user.email` holds the address in clear. The property "no address is stored in clear" no longer
  holds, and `docs/status.md` and the schema comments must say so where they claim otherwise.
- `accounts` keeps the encrypted copy and `email_hash`; those stay the record this product reads
  and the key that devices, pairing requests and sessions hang from. Losing `EMAIL_ENCRYPTION_KEY`
  still costs every stored address, as before.
- Sign-in, sessions and the OAuth 2.1 endpoints (authorization, PKCE, token, refresh, revocation,
  discovery) come from a maintained library rather than from this repository. That is the reason
  the owner picked it: security-critical code we do not write is code we cannot get subtly wrong.
- The MCP plugin's protected-resource metadata (`/.well-known/oauth-protected-resource`) and the
  authorization-server metadata are served by the plugin, which closes the `OAuth discovery` row
  that is currently `not started`.
- The dashboard's own session becomes better-auth's session. The existing session rules (D14's
  renewing thirty-day window, the 24-hour idle timeout, D15's leave-other-sessions-alone) must be
  reproduced in the better-auth configuration, or D14 and D15 are silently dropped by the
  migration. That is the part of this work most likely to regress quietly, so it needs tests
  before the migration is called done.
- Invitations (D13) stay an allowlist keyed by the SHA-256 of the normalised address, enforced in
  a `databaseHooks.user.create.before` hook so no path can create a user around it.
