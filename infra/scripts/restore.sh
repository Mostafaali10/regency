#!/usr/bin/env bash
# Restore a dump produced by backup.sh.
#
# Run this against a scratch database first. The plan makes a tested restore a monthly task, not
# an intention: a backup nobody has restored is a guess.
#
# The guard is deliberate. `pg_restore --clean` drops what it finds, so a wrong DATABASE_URL
# turns a routine drill into an outage. A target is accepted only when its database name ends in
# _restore_test, or when the operator says RESTORE_CONFIRM=yes and means it.
set -euo pipefail

DUMP_FILE="${1:-}"
: "${DATABASE_URL:?DATABASE_URL must be set}"

if [[ -z "$DUMP_FILE" || ! -f "$DUMP_FILE" ]]; then
  echo "usage: $0 <path-to-dump>" >&2
  exit 64
fi

DB_NAME="$(node -e '
const u = new URL(process.argv[1]);
process.stdout.write(u.pathname.replace(/^\//, ""));
' "$DATABASE_URL")"

if [[ "$DB_NAME" != *_restore_test && "${RESTORE_CONFIRM:-}" != "yes" ]]; then
  echo "refusing to restore into '$DB_NAME'." >&2
  echo "A restore drops what it finds. Point DATABASE_URL at a database whose name ends in" >&2
  echo "_restore_test, or set RESTORE_CONFIRM=yes when you are certain." >&2
  exit 65
fi

echo "restoring $DUMP_FILE into $DB_NAME"
pg_restore --dbname="$DATABASE_URL" --clean --if-exists --no-owner "$DUMP_FILE"

# TODO(regency): stop the server container before the restore and start it afterwards, and
# invalidate every session row so a restore cannot resurrect a token that was revoked later.

echo "restore finished"
