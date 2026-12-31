#!/usr/bin/env bash
# Nightly dump of the Regency database, uploaded off the box.
#
# The database holds accounts, devices and metadata only. Nothing that came from a user's
# machine is stored on the server, so this dump cannot contain file contents or command output.
#
# A dump that stays on the same machine is not a backup: it dies with the box. When BACKUP_REMOTE
# is set the dump is uploaded with rclone and read back to prove it arrived. When it is not set
# the script says so out loud, and refuses to pass when REQUIRE_OFFBOX=1.
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/var/backups/regency}"
BACKUP_REMOTE="${BACKUP_REMOTE:-}"
RETENTION_DAYS="${RETENTION_DAYS:-7}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
: "${DATABASE_URL:?DATABASE_URL must be set}"

mkdir -p "$BACKUP_DIR"
DUMP="$BACKUP_DIR/regency-$STAMP.dump"

echo "dumping to $DUMP"
# The revocation ledger is never restored: it is the record of what must stay dead, and a
# backup that carried it would hand a restore the very rows it is supposed to re-apply.
pg_dump --dbname="$DATABASE_URL" --format=custom --file="$DUMP" --exclude-table=revocations

# The ledger is not in the dump, so the dump alone cannot say whether the database it came from
# had revocations to re-apply. A restore into a rebuilt box has no ledger table at all, and an
# empty or absent table looks exactly like a database where nothing was ever revoked. Record the
# count next to the dump so restore.sh can tell those two apart and refuse the ambiguous case.
MANIFEST="$BACKUP_DIR/regency-$STAMP.manifest"
LEDGER_ROWS="$BACKUP_DIR/regency-$STAMP.ledger.csv"
REVOCATIONS="$(psql -XAt --set=ON_ERROR_STOP=1 --dbname="$DATABASE_URL" \
  --command="SELECT CASE WHEN to_regclass('public.revocations') IS NULL THEN -1 ELSE (SELECT count(*) FROM revocations) END")"
printf 'stamp=%s\nrevocations=%s\n' "$STAMP" "$REVOCATIONS" > "$MANIFEST"
# The count alone cannot tell two snapshots apart. The rows themselves can, so they travel with
# the dump and a restore is only accepted when every one of them is present afterwards.
if [[ "$REVOCATIONS" =~ ^[0-9]+$ ]] && [[ "$REVOCATIONS" -gt 0 ]]; then
  psql --no-password --set=ON_ERROR_STOP=1 --dbname="$DATABASE_URL" \
    --command="\copy (SELECT subject_type, subject_id FROM revocations ORDER BY subject_type, subject_id) TO '$LEDGER_ROWS' WITH (FORMAT csv, HEADER true)"
fi
echo "ledger at snapshot: $REVOCATIONS revocations (manifest $MANIFEST)"

if [[ -z "$BACKUP_REMOTE" ]]; then
  echo "ERROR: BACKUP_REMOTE is not set." >&2
  echo "  $DUMP is a local staging copy, not a backup." >&2
  echo "  Set BACKUP_REMOTE to an rclone remote, for example r2:regency-backups." >&2
  # Fail closed. A run that exits 0 with the off-box copy missing is the one discovered after the
  # disk dies, so the default is a failure and a deliberately local dump says so out loud.
  if [[ "${REQUIRE_OFFBOX:-1}" == "1" ]]; then
    echo "  Set REQUIRE_OFFBOX=0 for a deliberately local dump." >&2
    exit 67
  fi
  echo "  REQUIRE_OFFBOX=0, so this run staged a local copy and nothing else." >&2
else
  TARGET="$BACKUP_REMOTE/regency-$STAMP.dump"
  echo "uploading to $TARGET"
  rclone copyto "$DUMP" "$TARGET"

  # A listing only proves a name exists: an object truncated by a failed multipart upload still
  # appears in it. This reads the stored object back and compares it byte for byte with the local
  # dump, which is the only thing that answers "could I restore from this".
  rclone copyto "$MANIFEST" "$BACKUP_REMOTE/regency-$STAMP.manifest"
  if [[ -f "$LEDGER_ROWS" ]]; then rclone copyto "$LEDGER_ROWS" "$BACKUP_REMOTE/regency-$STAMP.ledger.csv"; fi

  LOCAL_SHA="$(sha256sum "$DUMP" | awk '{print $1}')"
  REMOTE_SHA="$(rclone cat "$TARGET" | sha256sum | awk '{print $1}')"
  if [[ "$LOCAL_SHA" != "$REMOTE_SHA" ]]; then
    echo "upload verification failed: $TARGET does not read back as the local dump" >&2
    echo "  local  $LOCAL_SHA" >&2
    echo "  remote $REMOTE_SHA" >&2
    exit 68
  fi
  echo "uploaded and read back: $TARGET (sha256 $LOCAL_SHA)"
fi

# Local copies are only the staging area; the remote keeps the history.
if [[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] && [[ "$RETENTION_DAYS" -gt 0 ]]; then
  find "$BACKUP_DIR" -name 'regency-*.dump' -type f -mtime "+$RETENTION_DAYS" -print -delete || true
fi

echo "done: $DUMP"
