#!/usr/bin/env bash
# Nightly dump of the Regency database.
#
# The database holds accounts, devices and metadata only. Nothing that came from a user's
# machine is stored on the server, so this dump cannot contain file contents or command output.
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/var/backups/regency}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
: "${DATABASE_URL:?DATABASE_URL must be set}"

mkdir -p "$BACKUP_DIR"

echo "dumping to $BACKUP_DIR/regency-$STAMP.dump"
pg_dump --dbname="$DATABASE_URL" --format=custom --file="$BACKUP_DIR/regency-$STAMP.dump"

# TODO(regency): upload the dump to object storage off this box, then delete local dumps older
# than 7 days. Until the upload exists the local file is a staging copy, not a backup: the plan
# requires the copy to live somewhere other than the VPS.

echo "done: $BACKUP_DIR/regency-$STAMP.dump"
