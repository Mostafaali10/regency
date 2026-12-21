# infra - one VPS, boring on purpose

## Services (docker compose)
- `caddy` - TLS termination, automatic certificates
- `web` - Next.js
- `server` - Fastify (REST + WS + MCP)
- `postgres` - the database
- `redis` - optional: queues and rate limits (v1 can run without it)

## Operations
- `scripts/backup.sh` - nightly database dump. With `BACKUP_REMOTE` set (an rclone remote such as `r2:regency-backups`) it uploads the dump and reads it back to prove it arrived; without it the dump is a local staging copy and the script says so. Set `REQUIRE_OFFBOX=1` on the server so a missing remote fails the run instead of passing quietly
- `scripts/restore.sh` - documented restore, tested before the beta
- `scripts/rotate-keys.sh` - rotate the OAuth signing keys and the broker secret
- `monitoring/` - Uptime Kuma checks for the site, the API and one MCP handshake

## P0 verification
- Copy `.env.example` to `.env` and set real local values before starting Compose.
- Start the local stack: `docker compose up --build`
- Liveness: `curl -f http://localhost/health`
- Readiness: `curl -f http://localhost/api/health/ready`
- Database: `bash infra/scripts/verify-db.sh`
- Backup and restore: `bash infra/scripts/test-backup-restore.sh`

## Rules
- Nothing is stored on disk that came from a user's machine. Backups cover accounts, devices and metadata only.
- Secrets live in `.env` on the box, never in the repo.
- A single VPS is a known concentration risk; the runbook says what happens when it dies.
