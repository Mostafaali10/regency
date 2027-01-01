# Regency

**[regencyx.me](https://regencyx.me)** is the product site.

Regency is an MCP-only control layer for Windows PCs. A user signs in on the website, installs a small Windows agent, and connects their own AI client (Claude, and ChatGPT where the plan allows it) to a hosted MCP endpoint. The AI decides; Regency only carries the action out. There is no model of ours.

**Read the plan before writing code: `docs/plan/Product_Plan_AR_v1.3.pdf`.**
Decisions already made: `docs/decisions.md`. What actually runs today: `docs/status.md`. Rules for AI agents: `AGENTS.md`.

## Non-goals for v1
- No model, no prompt logic, no chat UI of our own.
- No public signup. The beta is invite-only, 5-10 known people.
- No Mac or Linux agent.
- The server stores metadata and account task state (D31). It never persists screenshots, file results or command output.

## Stack (decided)
| Layer | Choice |
|---|---|
| Website + dashboard | Next.js (TypeScript) |
| API, agent channel, MCP endpoint | Fastify (TypeScript) |
| Windows agent | .NET 10 LTS, per-user install, Velopack |
| Data | PostgreSQL, Drizzle ORM |
| Reverse proxy / TLS | Caddy |
| Deploy | One VPS, Docker Compose |

## Repo map
- `apps/web` - landing, sign-in, dashboard, connect instructions
- `apps/server` - REST API, agent WebSocket channel, MCP endpoint, policy
- `apps/agent` - .NET Windows agent, journal, privileged broker, installer
- `packages/protocol` - the single source of truth for channel messages
- `packages/mcp-tools` - MCP tool definitions shared by server and docs
- `tests/isolation` - the tenant-isolation gate (blocks the beta if it fails)
- `infra` - compose, Caddy, backup and monitoring scripts
- `docs` - decisions, ADRs, the plan

## The three guarantees that define the product
1. Every call is checked before it is dispatched - the token's scopes, the client's consent for that device and the device grant - and the device enforces its own roots. Every mutation is journaled there, a repeated action id is refused, and the dashboard can stop a device or the whole account.
2. Only account checkpoints and advisory locks may persist task content (D31).
3. Path roots, scopes and the private key are enforced **on the device**, not only on the server.
