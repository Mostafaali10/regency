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
