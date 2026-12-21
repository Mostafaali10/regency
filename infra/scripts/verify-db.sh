#!/usr/bin/env bash
# Proves the database in DATABASE_URL accepts a connection and answers a query.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must be set}"

# --dbname= rather than a bare positional: psql stops parsing options at the first positional
# argument on Windows, so `psql "$URL" --command=...` silently drops the options there.
psql --no-password --set=ON_ERROR_STOP=1 --dbname="$DATABASE_URL" --command="SELECT 1;" >/dev/null

echo "database connectivity ok"
