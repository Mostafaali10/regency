#!/usr/bin/env bash
# R27.1: prove that a restore cannot quietly un-revoke anything.
#
# The dump deliberately leaves the revocation ledger out, so a database rebuilt from a dump has
# no ledger at all. An absent table and a table that was always empty are indistinguishable from
# the restore's side, which is how a revoked device or grant could come back without anyone
# noticing. backup.sh therefore records the ledger count beside the dump, and restore.sh refuses
# to finish when a snapshot that carried revocations lands somewhere that cannot show them.
#
# This drill proves both halves against a real PostgreSQL:
#   1. a snapshot taken with two revocations is refused by a rebuilt database;
#   2. the same snapshot finishes once the ledger is there, and reconcile runs.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must be set}"

RESTORE_DB="${RESTORE_DB:-regency_ledger_restore_test}"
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

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

psql_() { psql --no-password --set=ON_ERROR_STOP=1 --dbname="$1" --command="$2"; }

echo "seeding two revocations in the source database"
DEVICE_ID="11111111-1111-4111-8111-111111111111"
GRANT_ID="22222222-2222-4222-8222-222222222222"
ACCOUNT_ID="33333333-3333-4333-8333-333333333333"
psql_ "$DATABASE_URL" "
  INSERT INTO revocations (account_id, subject_type, subject_id, reason)
  VALUES ('$ACCOUNT_ID', 'device', '$DEVICE_ID', 'r27 drill device'),
         ('$ACCOUNT_ID', 'device_grant', '$GRANT_ID', 'r27 drill grant')
  ON CONFLICT DO NOTHING;
"

echo "running infra/scripts/backup.sh"
REQUIRE_OFFBOX=0 BACKUP_DIR="$TMP_DIR/backups" bash infra/scripts/backup.sh

DUMP_FILE="$(find "$TMP_DIR/backups" -name 'regency-*.dump' -type f | head -n 1)"
MANIFEST="${DUMP_FILE%.dump}.manifest"
if [[ ! -f "$MANIFEST" ]]; then
  echo "backup.sh wrote no manifest beside $DUMP_FILE" >&2
  exit 66
fi
RECORDED="$(sed -n 's/^revocations=//p' "$MANIFEST" | head -n 1)"
if [[ ! "$RECORDED" =~ ^[0-9]+$ || "$RECORDED" -lt 2 ]]; then
  echo "manifest recorded '$RECORDED' revocations, expected at least 2" >&2
  exit 66
fi
echo "manifest recorded $RECORDED revocations"

echo "creating the rebuilt database $RESTORE_DB"
psql --no-password --set=ON_ERROR_STOP=1 --dbname="$MAINTENANCE_URL" \
  --command="DROP DATABASE IF EXISTS \"$RESTORE_DB\" WITH (FORCE)" >/dev/null
psql --no-password --set=ON_ERROR_STOP=1 --dbname="$MAINTENANCE_URL" \
  --command="CREATE DATABASE \"$RESTORE_DB\"" >/dev/null

echo "1/2 a rebuilt database must refuse this snapshot"
set +e
DATABASE_URL="$RESTORE_URL" bash infra/scripts/restore.sh "$DUMP_FILE" >"$TMP_DIR/refused.log" 2>&1
REFUSED=$?
set -e
if [[ "$REFUSED" -ne 69 ]]; then
  echo "restore.sh exited $REFUSED, expected 69 for a snapshot with revocations and no ledger" >&2
  cat "$TMP_DIR/refused.log" >&2
  exit 67
fi
if ! grep -q 'refusing to finish' "$TMP_DIR/refused.log"; then
  echo "restore.sh refused but did not say why" >&2
  cat "$TMP_DIR/refused.log" >&2
  exit 67
fi
echo "   refused as expected (exit 69)"

echo "2/2 the same snapshot finishes once the ledger is present"
psql_ "$RESTORE_URL" "
  CREATE TABLE IF NOT EXISTS revocations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id uuid NOT NULL,
    subject_type text NOT NULL,
    subject_id text NOT NULL,
    reason text,
    revoked_at timestamp with time zone NOT NULL DEFAULT now()
  );
  INSERT INTO revocations (account_id, subject_type, subject_id, reason)
  VALUES ('$ACCOUNT_ID', 'device', '$DEVICE_ID', 'r27 drill device'),
         ('$ACCOUNT_ID', 'device_grant', '$GRANT_ID', 'r27 drill grant');
"
DATABASE_URL="$RESTORE_URL" bash infra/scripts/restore.sh "$DUMP_FILE"

LEDGER="$(psql --no-password --tuples-only --no-align --set=ON_ERROR_STOP=1 --dbname="$RESTORE_URL" \
  --command="SELECT count(*) FROM revocations WHERE subject_id IN ('$DEVICE_ID', '$GRANT_ID')")"
if [[ "$LEDGER" != "2" ]]; then
  echo "after the restore the ledger holds $LEDGER of the two revocations, expected 2" >&2
  exit 68
fi

SESSIONS="$(psql --no-password --tuples-only --no-align --set=ON_ERROR_STOP=1 --dbname="$RESTORE_URL" \
  --command="SELECT CASE WHEN to_regclass('public.auth_session') IS NULL THEN 0 ELSE (SELECT count(*) FROM auth_session) END")"
if [[ "$SESSIONS" != "0" ]]; then
  echo "the restore left $SESSIONS live sessions behind, expected 0" >&2
  exit 68
fi

echo "3/3 a truncated ledger file must be refused too"
LEDGER_CSV="${DUMP_FILE%.dump}.ledger.csv"
if [[ ! -f "$LEDGER_CSV" ]]; then
  echo "backup.sh wrote no $LEDGER_CSV" >&2
  exit 66
fi
cp "$LEDGER_CSV" "$LEDGER_CSV.full"
head -n 1 "$LEDGER_CSV.full" > "$LEDGER_CSV"
set +e
DATABASE_URL="$RESTORE_URL" bash infra/scripts/restore.sh "$DUMP_FILE" >"$TMP_DIR/truncated.log" 2>&1
TRUNCATED=$?
set -e
mv "$LEDGER_CSV.full" "$LEDGER_CSV"
if [[ "$TRUNCATED" -ne 69 ]]; then
  echo "restore.sh exited $TRUNCATED on a ledger file with no rows, expected 69" >&2
  cat "$TMP_DIR/truncated.log" >&2
  exit 67
fi
echo "   refused a ledger file that lost its rows (exit 69)"

echo "revocation ledger drill passed: refused without the ledger, enforced with it"
