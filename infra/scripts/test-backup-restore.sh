#!/usr/bin/env bash
# Proves the backup and restore path end to end, using the scripts that actually run in
# production rather than a parallel copy of their commands.
#
#   backup.sh  writes a dump of DATABASE_URL
#   restore.sh puts it back, into a scratch database
#   a marker row written before the dump is read afterwards
#
# The role in DATABASE_URL needs CREATEDB: the scratch database is created through the same
# connection. In CI the service user is a superuser; locally, grant it to the development role.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must be set}"

RESTORE_DB="${RESTORE_DB:-regency_restore_test}"

if [[ ! "$RESTORE_DB" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
  echo "RESTORE_DB must be a plain identifier, got: $RESTORE_DB" >&2
  exit 64
fi

# psql takes --dbname= rather than a positional: on Windows it stops parsing options at the
# first positional argument, so `psql "$URL" --command=...` drops the options there.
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

echo "seeding the marker row"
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

echo "running infra/scripts/backup.sh"

# backup.sh now refuses a local-only dump unless it is asked for, so the drill asks, and proves the
# refusal first: a default that is only documented is a default nobody has seen work.
if BACKUP_REMOTE= REQUIRE_OFFBOX=1 BACKUP_DIR="$TMP_DIR/refused" bash infra/scripts/backup.sh >/dev/null 2>&1; then
  echo "backup.sh passed with REQUIRE_OFFBOX=1 and no remote: it must refuse" >&2
  exit 67
fi

REQUIRE_OFFBOX=0 BACKUP_DIR="$TMP_DIR/backups" bash infra/scripts/backup.sh

DUMP_FILE="$(find "$TMP_DIR/backups" -name 'regency-*.dump' -type f | head -n 1)"
if [[ -z "$DUMP_FILE" || ! -f "$DUMP_FILE" ]]; then
  echo "backup.sh produced no dump in $TMP_DIR/backups" >&2
  exit 66
fi

echo "running infra/scripts/restore.sh against $RESTORE_DB"
DATABASE_URL="$RESTORE_URL" bash infra/scripts/restore.sh "$DUMP_FILE"

MARKER="$(psql --no-password --tuples-only --no-align --set=ON_ERROR_STOP=1 --dbname="$RESTORE_URL" \
  --command="SELECT marker FROM p0_backup_probe WHERE id = 1;")"

if [[ "$MARKER" != "backup-restore-ok" ]]; then
  echo "backup/restore probe marker mismatch: got '$MARKER'" >&2
  exit 1
fi

echo "backup/restore test passed (backup.sh -> restore.sh -> marker read back)"
