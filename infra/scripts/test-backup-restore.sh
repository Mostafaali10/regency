#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must be set}"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

RESTORE_DATABASE_URL="${RESTORE_DATABASE_URL:-}"
if [[ -z "$RESTORE_DATABASE_URL" ]]; then
  RESTORE_DATABASE_URL="$(printf '%s' "$DATABASE_URL" | sed 's#/[^\?]*$#/regency_restore_test#')"
fi

psql "$DATABASE_URL" --no-password --set=ON_ERROR_STOP=1 --command="
  CREATE TABLE IF NOT EXISTS p0_backup_probe (
    id integer PRIMARY KEY,
    marker text NOT NULL
  );
  INSERT INTO p0_backup_probe (id, marker)
  VALUES (1, 'backup-restore-ok')
  ON CONFLICT (id) DO UPDATE SET marker = EXCLUDED.marker;
"

BACKUP_FILE="$TMP_DIR/regency-backup.dump"
pg_dump --dbname="$DATABASE_URL" --format=custom --file="$BACKUP_FILE"

createdb --dbname="$RESTORE_DATABASE_URL"
pg_restore --dbname="$RESTORE_DATABASE_URL" --no-owner --exit-on-error "$BACKUP_FILE"

MARKER="$(psql "$RESTORE_DATABASE_URL" --no-password --tuples-only --no-align --set=ON_ERROR_STOP=1 --command="
  SELECT marker FROM p0_backup_probe WHERE id = 1;
")"

if [[ "$MARKER" != "backup-restore-ok" ]]; then
  echo "backup/restore probe marker mismatch" >&2
  exit 1
fi

echo "backup/restore test passed"
