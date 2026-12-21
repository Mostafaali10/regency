#!/usr/bin/env bash
# Restore a dump produced by backup.sh.
#
# Run this against a scratch database first. The plan makes a tested restore a monthly task, not
# an intention: a backup nobody has restored is a guess.
set -euo pipefail

DUMP_FILE="${1:-}"
: "${DATABASE_URL:?DATABASE_URL must be set}"

if [[ -z "$DUMP_FILE" || ! -f "$DUMP_FILE" ]]; then
  echo "usage: $0 <path-to-dump>" >&2
  exit 64
fi

echo "restoring $DUMP_FILE into the database in DATABASE_URL"
pg_restore --dbname="$DATABASE_URL" --clean --if-exists --no-owner "$DUMP_FILE"

# TODO(regency): stop the server container before the restore and start it afterwards, and
# invalidate every session row so a restore cannot resurrect a token that was revoked later.

echo "restore finished"
