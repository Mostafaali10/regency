# Backups: how the off-box copy works, and how it is proven

The database holds accounts, devices and metadata. Nothing that came from a user's machine is
stored on the server, so a dump cannot contain file contents or command output. It still holds the
thing that would end the beta if it were lost: who has an account, which machines are paired, and
the audit trail.

## The shape of it

| Script | Does |
| --- | --- |
| `infra/scripts/backup.sh` | `pg_dump --format=custom`, excluding `revocations`, then uploads with rclone and reads the object back to compare SHA-256 with the local dump. Fails closed when no remote is set unless `REQUIRE_OFFBOX=0` |
| `infra/scripts/restore.sh` | Restores into a database whose name ends in `_restore_test`, refuses anything else without `RESTORE_CONFIRM=yes`, and revokes every restored session afterwards |
| `infra/scripts/check-backup-remote.sh` | Proves the target works now: write, read back, delete, and the `pg_dump` major version against the server |
| `infra/scripts/test-backup-restore.sh` | The whole loop against a real PostgreSQL, driven through `backup.sh` and `restore.sh` themselves |

The revocation ledger is deliberately not in the dump. It is the record of what must stay dead, and
a restore that carried it would hand back the rows it exists to re-apply.

## The ledger and a rebuilt box

The dump leaves `revocations` out, which is right for a restore in place: `pg_restore --clean` would
otherwise replace the live ledger with the snapshot's older copy and lose every revocation made
after the dump. The same choice is a trap on a rebuilt box, where there is no ledger at all: every
device and grant the snapshot remembers comes back, and an absent table looks exactly like a
database where nothing was ever revoked.

`backup.sh` therefore writes `regency-<stamp>.manifest` beside the dump, holding the ledger count
at the moment of the snapshot, and uploads it with the dump. `restore.sh` reads it after
`pg_restore` and before it lets the server start: a snapshot that carried revocations must land in
a database where every one of those rows is still present, or the restore stops with `exit 69` and the server
stays down. `RESTORE_ALLOW_UNPROVEN_LEDGER=1` is the explicit way past a snapshot that predates the
ledger, and it says so on the way through.

`infra/scripts/test-revocation-restore.sh` proves both halves in CI: the same snapshot is refused
by a rebuilt database and finishes once the ledger is there.

## Configure a remote once

rclone keeps remotes in its own config, outside this repository. For an S3-compatible bucket
(Cloudflare R2, Backblaze B2, Wasabi, AWS):

```bash
rclone config create r2 s3 \
  provider=Cloudflare \
  access_key_id=<key> \
  secret_access_key=<secret> \
  endpoint=<account-id>.r2.cloudflarestorage.com \
  region=auto
```

Then prove it before the first nightly run:

```bash
BACKUP_REMOTE=r2:regency-backups DATABASE_URL=... ./infra/scripts/check-backup-remote.sh
```

The nightly run is the backup script plus something that reads its exit code:

```cron
15 3 * * * cd /srv/regency && BACKUP_REMOTE=r2:regency-backups DATABASE_URL=... ./infra/scripts/backup.sh >> /var/log/regency-backup.log 2>&1
```

An unattended job whose exit code nobody reads is not a backup either: `backup.sh` exits 67 when
there is no remote and 68 when the object does not read back, so a wrapper that alerts on any
non-zero exit covers both.

## The drill

Do this once before the beta takes real accounts, and again after any change to the schema:

```bash
# 1. take a backup against the real remote
BACKUP_REMOTE=r2:regency-backups ./infra/scripts/backup.sh

# 2. restore it into a database that is not production
DATABASE_URL=postgres://.../regency_restore_test \
  ./infra/scripts/restore.sh <the dump rclone downloaded>

# 3. check it is the same database
psql "$RESTORE_URL" -Atc 'select count(*) from accounts'
psql "$RESTORE_URL" -Atc 'select count(*) from devices'
```

"Proven" means: the object came back byte for byte from the provider, the restore finished into a
`_restore_test` database, the counts match production at the time of the dump, and the sessions the
restore brought back were revoked.

## What is not proven yet

The loop has run end to end against a real PostgreSQL and against rclone's local backend. It has
not run against a real provider, because that needs credentials for one. Until it has, the honest
status is "works locally, target unverified", and `check-backup-remote.sh` is the first step of
closing it.
