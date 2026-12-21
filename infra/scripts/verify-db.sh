#!/usr/bin/env bash
# Proves the database in DATABASE_URL accepts a connection and answers a query.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must be set}"

psql "$DATABASE_URL" --no-password --set=ON_ERROR_STOP=1 --command="SELECT 1;" >/dev/null

echo "database connectivity ok"
