#!/usr/bin/env bash
# Proves a dump taken with pg_dump restores into a scratch database and reads back.
#
# The role in DATABASE_URL needs CREATEDB: the scratch database is created through the same
# connection. In CI the service user is a superuser; locally, grant it to the development role.
#
# The scratch database is created if it is missing and is never dropped by this script, so a
# failure leaves it in place for inspection. Restore targets are derived with a real URL parser
# (node) rather than a regex: a query string such as ?sslmode=require must survive the rewrite,
# otherwise the restore silently lands on the source database.
set -euo pipefail

# psql takes --dbname= rather than a positional: on Windows it stops parsing options at the
# first positional argument, so `psql "$URL" --command=...` drops the options there.

: "${DATABASE_URL:?DATABASE_URL must be set}"

RESTORE_DB="${RESTORE_DB:-regency_restore_test}"

if [[ ! "$RESTORE_DB" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
  echo "RESTORE_DB must be a plain identifier, got: $RESTORE_DB" >&2
  exit 64
fi

read -r MAINTENANCE_URL RESTORE_URL <<<"$(node -e '
const raw = process.argv[1];
const target = process.argv[2];
const withDb = (name) => { const u = new URL(raw); u.pathname = "/" + name; return u.toString(); };
process.stdout.write(withDb("postgres") + " " + withDb(target));
' "$DATABASE_URL" "$RESTORE_DB")"

if [[ -z "$MAINTENANCE_URL" || -z "$RESTORE_URL" ]]; then
  echo "could not derive the restore connection strings from DATABASE_URL" >&2
  exit 65
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

psql --no-password --set=ON_ERROR_STOP=1 --dbname="$DATABASE_URL" --command="
  CREATE TABLE IF NOT EXISTS p0_backup_probe (
    id integer PRIMARY KEY,
    marker text NOT NULL
  );
  INSERT INTO p0_backup_probe (id, marker)
  VALUES (1, 'backup-restore-ok')
  ON CONFLICT (id) DO UPDATE SET marker = EXCLUDED.marker;
"

if [[ "$(psql --no-password --tuples-only --no-align --set=ON_ERROR_STOP=1 --dbname="$MAINTENANCE_URL" \
    --command="SELECT 1 FROM pg_database WHERE datname = '$RESTORE_DB'")" != "1" ]]; then
  echo "creating scratch database $RESTORE_DB"
  psql --no-password --set=ON_ERROR_STOP=1 --dbname="$MAINTENANCE_URL" \
    --command="CREATE DATABASE \"$RESTORE_DB\""
fi

BACKUP_FILE="$TMP_DIR/regency-backup.dump"
pg_dump --dbname="$DATABASE_URL" --format=custom --file="$BACKUP_FILE"

pg_restore --dbname="$RESTORE_URL" --clean --if-exists --no-owner --exit-on-error "$BACKUP_FILE"

MARKER="$(psql --no-password --tuples-only --no-align --set=ON_ERROR_STOP=1 --dbname="$RESTORE_URL" \
  --command="SELECT marker FROM p0_backup_probe WHERE id = 1;")"

if [[ "$MARKER" != "backup-restore-ok" ]]; then
  echo "backup/restore probe marker mismatch: got '$MARKER'" >&2
  exit 1
fi

echo "backup/restore test passed"
