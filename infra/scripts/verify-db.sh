#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must be set}"

psql "$DATABASE_URL" --no-password --set=ON_ERROR_STOP=1 --command="SELECT 1;"
