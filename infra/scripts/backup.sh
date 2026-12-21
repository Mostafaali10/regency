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
pg_dump --dbname="$DATABASE_URL" --format=custom --file="$DUMP"

if [[ -z "$BACKUP_REMOTE" ]]; then
  echo "WARNING: BACKUP_REMOTE is not set." >&2
  echo "  $DUMP is a local staging copy, not a backup." >&2
  echo "  Set BACKUP_REMOTE to an rclone remote, for example r2:regency-backups." >&2
  if [[ "${REQUIRE_OFFBOX:-0}" == "1" ]]; then
    echo "  REQUIRE_OFFBOX=1, so this run is a failure." >&2
    exit 67
  fi
else
  TARGET="$BACKUP_REMOTE/regency-$STAMP.dump"
  echo "uploading to $TARGET"
  rclone copyto "$DUMP" "$TARGET"
  if ! rclone lsf "$BACKUP_REMOTE" --files-only | grep -qx "regency-$STAMP.dump"; then
    echo "upload verification failed: regency-$STAMP.dump is not in $BACKUP_REMOTE" >&2
    exit 68
  fi
  echo "uploaded and verified: $TARGET"
fi

# Local copies are only the staging area; the remote keeps the history.
if [[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] && [[ "$RETENTION_DAYS" -gt 0 ]]; then
  find "$BACKUP_DIR" -name 'regency-*.dump' -type f -mtime "+$RETENTION_DAYS" -print -delete || true
fi

echo "done: $DUMP"
