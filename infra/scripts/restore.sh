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

# Nothing may serve from this database while pg_restore drops and recreates its tables. Only a scratch drill can run without the service.
stopped=0
COMPOSE_FILE="${COMPOSE_FILE:-}"
if [[ "${RESTORE_STOP_SERVER:-0}" == "1" ]] && [[ -n "$COMPOSE_FILE" ]] && [[ -f "$COMPOSE_FILE" ]] && command -v docker >/dev/null 2>&1; then
  echo "stopping the server so nothing serves from the database during the restore"
  docker compose -f "$COMPOSE_FILE" stop server
  stopped=1
elif [[ "$DB_NAME" != *_restore_test || "${RESTORE_STOP_SERVER:-0}" == 1 ]]; then
  echo "Cannot verify service stop. Set RESTORE_STOP_SERVER=1 and COMPOSE_FILE." >&2
  exit 67
fi

echo "restoring $DUMP_FILE into $DB_NAME"
pg_restore --exit-on-error --dbname="$DATABASE_URL" --clean --if-exists --no-owner "$DUMP_FILE"

# The dump cannot carry the ledger, so a restore into a rebuilt database has no revocation table
# at all: every device and grant the snapshot remembers comes back, and nothing in the database
# says which of them were revoked afterwards. An absent table and a table that was always empty
# look the same from here, so the manifest backup.sh writes beside the dump is what tells them
# apart. A snapshot that carried revocations must land in a database that still holds at least
# that many, or this stops with the server down rather than serving access that was revoked.
MANIFEST="${DUMP_FILE%.dump}.manifest"
LEDGER_CSV="${DUMP_FILE%.dump}.ledger.csv"
EXPECTED=""
if [[ -f "$MANIFEST" ]]; then
  EXPECTED="$(sed -n 's/^revocations=//p' "$MANIFEST" | head -n 1)"
fi
PROVEN=0
MISSING=0
if [[ "$EXPECTED" =~ ^[0-9]+$ ]] && [[ "$EXPECTED" -eq 0 ]]; then
  # The snapshot itself carried nothing, so there is nothing a restore could un-revoke.
  PROVEN=1
elif [[ "$EXPECTED" =~ ^[0-9]+$ ]] && [[ -f "$LEDGER_CSV" ]]; then
  # Every revocation the snapshot recorded must still be there. A matching count is not enough:
  # two different snapshots can carry the same number of rows, and the rows are what say which
  # machines and grants must stay dead.
  ROWS_IN_FILE=0
  while IFS=, read -r subject_type subject_id; do
    [[ "$subject_type" == "subject_type" ]] && continue
    [[ -z "$subject_type" || -z "$subject_id" ]] && continue
    ROWS_IN_FILE=$((ROWS_IN_FILE + 1))
    # psql does not interpolate :variables inside --command, so the values are checked against a
    # strict shape and then used directly: anything that is not a plain type and id counts as
    # missing rather than reaching the query.
    if [[ ! "$subject_type" =~ ^[A-Za-z0-9_]+$ || ! "$subject_id" =~ ^[A-Za-z0-9_:-]+$ ]]; then
      MISSING=$((MISSING + 1))
      continue
    fi
    present="$(psql -XAt --set=ON_ERROR_STOP=1 --dbname="$DATABASE_URL" \
      --command="SELECT 1 FROM revocations WHERE subject_type = '$subject_type' AND subject_id = '$subject_id' LIMIT 1" 2>/dev/null || true)"
    [[ "$present" == "1" ]] || MISSING=$((MISSING + 1))
  done < "$LEDGER_CSV"
  # A file that lost rows looks exactly like a shorter ledger, so the file has to account for
  # every revocation the manifest counted before it can prove anything.
  if [[ "$ROWS_IN_FILE" -ne "$EXPECTED" ]]; then
    echo "ledger file lists $ROWS_IN_FILE revocations, the manifest counted $EXPECTED" >&2
    MISSING=$((MISSING + 1))
  fi
  if [[ "$MISSING" -eq 0 ]]; then PROVEN=1; fi
fi
if [[ "$PROVEN" != "1" ]]; then
  echo "refusing to finish: this snapshot cannot prove its revocations are still in force." >&2
  echo "  manifest revocations=${EXPECTED:-none}, ledger rows missing=$MISSING" >&2
  echo "  A rebuilt database has no ledger, so every device and grant the snapshot remembers would" >&2
  echo "  come back un-revoked. Restore the ledger from the box that still has it and run this again." >&2
  if [[ "${RESTORE_ALLOW_UNPROVEN_LEDGER:-0}" != "1" ]]; then
    echo "  Set RESTORE_ALLOW_UNPROVEN_LEDGER=1 only for a snapshot known to predate the ledger." >&2
    exit 69
  fi
  echo "  RESTORE_ALLOW_UNPROVEN_LEDGER=1, so an unproven ledger was accepted." >&2
fi
echo "ledger check: snapshot revocations=${EXPECTED:-none}, rows missing=$MISSING"

# A dump carries sessions, OAuth grants, passkeys and devices as they were when it was taken, so
# anything revoked afterwards comes back alive. The ledger is excluded from the dump (backup.sh)
# and is applied here before the server is allowed to serve again: a restore that skips this is a
# way to un-revoke a stolen session or a machine somebody threw out.
echo "reconciling revocations that happened after this snapshot"
if ! node "$(dirname "$0")/../../apps/server/scripts/reconcile-restore.mjs"; then
  echo "could not reconcile the restored credentials. Do not start the server against this database." >&2
  exit 66
fi

# Check database readiness while the application is still stopped.
[[ "$(psql -XAt --set=ON_ERROR_STOP=1 --dbname="$DATABASE_URL" --command='SELECT 1')" == 1 ]] || exit 68
if [[ "${stopped:-0}" == 1 ]]; then
  docker compose -f "$COMPOSE_FILE" start server
fi
echo "restore finished"
