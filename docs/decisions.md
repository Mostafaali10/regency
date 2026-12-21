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
| D5 | Approval required for every write, delete, execute, privileged action. Read-only runs on scope alone. | Confirm only "dangerous" calls | The distinction is unreliable; the user is the boundary | 2026-12-21 |
| D6 | File roots enforced on the device with a signed config, deny by default | Server-side check only | A compromised server must still not read the disk | 2026-12-21 |
| D7 | PostgreSQL only: one database, one schema, for the product. | SQLite anywhere | The product is multi-tenant and hosted; a second engine buys nothing and doubles the migration surface | 2026-12-21 |
| D8 | Device-local approval is the anti-session-theft control; device keys only prove device identity | Signed agent replies | Signing replies proves the device, not the user's intent | 2026-12-21 |
| D9 | Idempotency: client-supplied action_id with a device-side journal (hash + fsync before side effects) | Deriving the key from an argument hash | An argument hash blocks legitimate repeats of the same command | 2026-12-21 |
| D10 | UI automation and screenshots are post-beta | Ship them in the beta | They break with OS and app updates and would dominate support | 2026-12-21 |
| D11 | PostgreSQL is the only durable data store. Redis, if enabled, is ephemeral-only for presence/rate limits and is never authoritative for accounts, devices or sessions. | Use Redis or another engine as persistent product storage | The plan references Redis as infrastructure, while D7 is PostgreSQL-only for authoritative state. This resolution preserves D7 without treating a cache or coordination broker as a second product database | 2026-12-21 |
| D12 | Runtime versions are pinned to the plan: PostgreSQL 16 and Node 24 LTS in CI and in the images. A newer Node on a development machine is allowed, CI is the reference. | Track the newest release of each | The plan is the approved document and a version drift between plan, CI and image is how a bug that only appears in production gets built | 2026-12-21 |
| D13 | P1 invitation access uses an `invited_emails` allowlist keyed by the SHA-256 hash of the normalized email address. The beta is invite-only and the allowlist is seeded by migration or controlled database operations. | Public signup or account creation from Google alone | It is the smallest secure implementation for 5-10 known beta users; the allowlist can be replaced or extended later without changing OAuth or session code | 2026-12-21 |
| D14 | The session window is thirty days, renewed on every authenticated request, with a 24-hour idle timeout and no absolute cap. The row and the browser cookie both move forward. | A fixed thirty-day expiry from sign-in | Plan 2.2 says a renewable thirty-day session; a fixed cap logs out a daily user on day thirty for no security gain. What ends a session is the idle timeout, sign-out, a device change (P2) and revoke-all, which is what the plan actually relies on | 2026-12-21 |
| D15 | A new sign-in leaves the account's other sessions alive. revoke-all is the only "sign out everywhere". | Revoke the other sessions on every sign-in | The plan revokes on sign-out or device change only, and the product is meant to be open on the dashboard and a second device at once. A silent single-session rule is a decision nobody made, and it would have logged the dashboard out whenever the user signed in elsewhere | 2026-12-21 |
| D16 | The Google flow stays handwritten through P2. better-auth, with its MCP plugin, replaces it at the start of P3, before a single line of the OAuth 2.1 server is written. | Handwrite the OAuth server, or migrate the whole auth layer now | The plan names a library for auth and lists handwritten auth as the rejected alternative. What that rule protects is the OAuth server, discovery, registration, PKCE and token rotation, which is P3's work; P1's criteria are behavioral and already met, and P2 (pairing, device tokens, the WS channel) does not touch the session layer. The trigger is written here so the switch cannot be skipped by starting P3 in a hurry | 2026-12-21 |

## Change history

- 2026-12-21: ratified D11 (it had been proposed) and added D14, D15 and D16 after a second P1
  audit. D14 and D15 change behaviour: sessions renew on use, and a sign-in no longer revokes the
  account's other sessions.
- 2026-12-21: added D13 for the P1 invite allowlist.
- 2026-12-21: added D12. The scaffold had shipped PostgreSQL 17 and Node 22 while the plan specifies PostgreSQL 16, so the image, the CI service and the plan now agree.

- 2026-12-21: added D0c and restated D1, D2, D3 and D7 as product-only decisions. Their earlier wording described a personal build (stdio transport, a configurable model provider with Ollama, a Telegram interface, SQLite) that is no longer part of this repository.
