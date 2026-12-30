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
- Set `REGENCY_RELEASE_SHA` in the local shell to a published commit and use the deployment
  script below. For an empty Docker host, pull Caddy and PostgreSQL first.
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

The VM selects both images by the same full, lowercase Git SHA tag. The script checks
each image's `org.opencontainers.image.revision` label against that tag before changing
containers. A missing image, missing label or mismatch stops the upgrade. Use a release
built with these labels. Older images can still be rollback targets by ID.

Building on the box is not an option: `docker compose up --build` of `web` on 887 MB of RAM ran
the Next.js compiler out of memory, the box swapped, `sshd` stopped answering, and the site served
502s until the VM was restarted from the provider console.

One-time setup, in GitHub: **Packages** -> `regency-web` -> *Package settings* -> *Change
visibility* -> **Public**, and the same for `regency-server`. Without that the pull is refused
with `unauthorized`. (The alternative is `docker login ghcr.io` on the VM with a token that has
`read:packages`, which means keeping another secret on the box.)

### First transition from latest and subsequent upgrades

1. Use the checkout for the successful main run. Run only one upgrade at a time.
   Keep both current containers running. On a new host without either service, pre-pull
   Caddy and PostgreSQL with `docker compose pull caddy postgres` after exporting the SHA.
   Before the first deployment start only the database with
   `docker compose up -d --wait --no-build --pull never postgres`.
2. From the checkout root, export the exact commit and run the script with Bash.
   The export is required even if Compose has a default in the local `.env`.

   ```bash
   export REGENCY_RELEASE_SHA="$(git rev-parse --verify HEAD)"
   bash infra/deploy.sh
   ```

3. Before the switch the script records both running containers' image IDs using
   `docker inspect --format '{{.Image}}'` and tags those IDs locally as
   `regency-rollback-web:previous` and `regency-rollback-server:previous`.
   Keep the printed IDs with the release record. Neither a moved `latest` nor a
   re-pull selects the rollback images. A partial running pair blocks the upgrade.
4. After capturing the running IDs, the script runs the migration step below. Only
   on success does it switch with builds and pulls disabled and check both
   services through Caddy. A failed switch returns a nonzero exit even after
   successful rollback. A first installation has no prior pair to restore.
5. After success, set `REGENCY_RELEASE_SHA` in the VM's local `.env` to the working SHA
   for standalone Compose commands and restore jobs. After failure, unset the shell
   override and keep the previous setting. During the first transition, supply the
   SHA in the environment for Compose stop/start until a working pin is saved.
   Do not run a bare `compose up` to recover the old latest-based installation.

### Identify the running builds

Compare the `X-Regency-Revision` HTTP response header on `/` (Web) and
`/api/health` or `/api/health/ready` (Server) with the full commit expected
for each image. Readiness also carries the header on 503. After rollback
compare with the previous release. A missing header on an older build or
`unknown` on an unstamped build cannot confirm identity.

CI and the image publisher supply `REGENCY_BUILD_SHA` at build time. Next
records it in the route manifest. Server reads its packaged stamp. Changing
the runtime environment does not select the reported revision. The existing
JSON version is the server package version. The Windows agent has its own
release version. This header is diagnostic and grants no permissions.

### Health and recovery

Export `REGENCY_HOST` as the TLS hostname if it differs from `regencyx.me`.
Probes connect directly to local Caddy on 127.0.0.1:443 with certificate
verification and no proxy or redirect following. Each verification phase has
a 120-second budget. Requests get at most five seconds each. Two consecutive
successful rounds three seconds apart are required. Every round checks:

- both running container image IDs against the selected local images,
- HTTP 200 JSON from `/api/health/ready` with `ok: true` and `database: connected`,
- HTTP 200 HTML from `/` with the Regency title.

The script uses the server container's Node runtime for JSON and the Linux
`timeout` utility to bound Docker probes. Keep the previous image pair until
recovery has been verified. A failed start or verification triggers at most
one rollback. The same checks apply to the captured IDs after rollback.

| After the switch attempt | Meaning and response |
| --- | --- |
| 0 | Candidate verified. Record the release. |
| 1 | Previous pair verified. Keep its configuration and investigate the failed candidate. |
| 2 | Critical. Rollback failed or could not be verified. Check `docker compose ps`, both running IDs and service logs before any retry. |
| 3 | First installation failed without a prior pair. Diagnose and correct the initial release. |

Prior to switching, input and image validation use 64/65. Pull or migration
failures propagate their own status. Check the logged stage before interpreting
an exit code. Recovery never reruns migrations, reverses schema changes or
prunes images. The verification budget excludes image pulls and Compose startup.

### Release migrations

The verified Server SHA supplies the one-shot process and its SQL files. The
deployment script runs this command before the switch, once per deployment.

```bash
docker compose run --rm --no-deps --pull never -T server node dist/migrate.js
```

PostgreSQL must already be available. The entry point reads the journal and SQL
from `/app/dist/db/migrations` relative to its own module. No migration directory
is mounted. The VM needs neither pnpm nor drizzle-kit. Server startup does not
run migrations. A session lock excludes concurrent migration runners.

Drizzle applies only the pending suffix. The runner first verifies each recorded
hash and timestamp against the release and rejects a missing revocation table
when 0011 is recorded. A current database prints `Applied 0 migrations`.
On failure the script stops before switching. Check database availability, the
release tag, the image contents and the history on an isolated copy. Stop on
unexplained drift. Never edit the journal, force a replay or rerun old SQL by
hand. Container rollback does not undo schema changes. Only ship changes
compatible with the previous server.

### Rehearsal on a local PostgreSQL 16 instance

Run `pnpm --filter @regency/server exec vitest run test/release-migrations.test.ts`
with a local test role allowed to create disposable databases. A applies the
release to an empty database. B preserves synthetic accounts, devices, grants,
sessions, activity and revocations across the upgrade from 0013.

For the 0014 reference snapshot, set `REGENCY_SCHEMA_SNAPSHOT` to an external
trusted directory with the three files below. Put PostgreSQL 16 client tools on
PATH. Keep the files outside the repository, Docker context and hosted CI.

- `schema.sql` contains schema-only SQL without ownership or privileges.
- `journal.tsv` contains the original headerless `id|hash|created_at` export ordered by ID.
- `rowcounts.tsv` contains headerless `public_table_name|count` rows.

C imports the unmodified journal via COPY into a new scratch database. It
checks the public table inventory and compares normalized schema-only dumps
with A and a separate Drizzle Kit reference database. Counts describe the
source only. No source application rows are restored or synthesized from counts.
Without the snapshot, C does not run. The hosted Docker rehearsal uses a
disposable database and the PR base (previous commit on main) as its compatibility
reference. No live GHCR pulls of application images are needed.
