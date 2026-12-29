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

## Off-box backups (Cloudflare R2)

The dump is uploaded to the `regency-backups` bucket through an rclone remote named `r2`.

The API token is scoped to that one bucket, and a bucket-scoped R2 token cannot list the
account's buckets. rclone reads that refusal as "the bucket does not exist" and tries to create
it, which the token is not allowed to do, so the upload fails with a 403 on CreateBucket. The
remote therefore needs one extra line:

```
[r2]
type = s3
provider = Cloudflare
endpoint = https://<account-id>.r2.cloudflarestorage.com
acl = private
no_check_bucket = true
```

Keys live in the rclone config on the server (`~/.config/rclone/rclone.conf`), never in the
repository. On the server, run the nightly backup with `REQUIRE_OFFBOX=1` so a missing or broken
remote fails the run instead of passing quietly.

## Rules
- Nothing is stored on disk that came from a user's machine. Backups cover accounts, devices and metadata only.
- Secrets live in `.env` on the box, never in the repo.
- A single VPS is a known concentration risk; the runbook says what happens when it dies.

## Deploying

On a push to `main`, CI calls `.github/workflows/images.yml` only after `required` passes.
Pull requests run the checks without publishing. Images has no manual trigger.
In the CI run for the commit, check both `publish-images` matrix jobs before deploying.
Each checks out the tested SHA and tags its GHCR image with that SHA and `latest`.
The two pushes are independent, so verify both tags if either job fails.

The VM pulls `latest` for both services. `infra/deploy.sh` swaps the stack, waits for
`/api/health` through Caddy, and puts the previous images back if the new ones do not come up.

Building on the box is not an option: `docker compose up --build` of `web` on 887 MB of RAM ran
the Next.js compiler out of memory, the box swapped, `sshd` stopped answering, and the site served
502s until the VM was restarted from the provider console.

One-time setup, in GitHub: **Packages** -> `regency-web` -> *Package settings* -> *Change
visibility* -> **Public**, and the same for `regency-server`. Without that the pull is refused
with `unauthorized`. (The alternative is `docker login ghcr.io` on the VM with a token that has
`read:packages`, which means keeping another secret on the box.)

Then, on the VM:

    cd ~/regency && ./infra/deploy.sh
