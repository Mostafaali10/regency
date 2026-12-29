#!/usr/bin/env bash
# GitHub-hosted runner only. Disposable network, synthetic data, no published ports.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && -n ${RUNNER_TEMP:-} && $REGENCY_RELEASE_SHA == "$GITHUB_SHA" ]]
root=$(mktemp -d)
mkdir "$root/infra"
cp infra/deploy.sh "$root/infra/"
mkdir -p "$root/incomplete/meta"
cp apps/server/src/db/migrations/meta/_journal.json "$root/incomplete/meta/"
cd "$root"
export COMPOSE_PROJECT_NAME=regency-migration-test
export registry=ghcr.io/mostafaali10/regency
server="$registry-server:$REGENCY_RELEASE_SHA"
docker tag regency-server:ci "$server"
docker tag regency-web:ci "$registry-web:$REGENCY_RELEASE_SHA"
docker run --rm "$server" sh -ec '
  test -f dist/migrate.js
  test -f dist/db/migrations/meta/_journal.json
  test ! -d node_modules/drizzle-kit
  test ! -e node_modules/.bin/drizzle-kit
'
echo 'R02-07 PASS runtime layout'

cat > docker-compose.yml <<'YAML'
services:
  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_HOST_AUTH_METHOD: trust
      POSTGRES_DB: release_test
    healthcheck:
      test: ["CMD", "pg_isready", "-U", "postgres", "-d", "release_test"]
      interval: 1s
      timeout: 3s
      retries: 45
  server:
    image: ghcr.io/mostafaali10/regency-server:${REGENCY_RELEASE_SHA}
    environment:
      DATABASE_URL: postgres://postgres@postgres:5432/release_test
      SESSION_SECRET: ${TEST_SESSION_SECRET}
      EMAIL_ENCRYPTION_KEY: ${TEST_EMAIL_KEY}
      GOOGLE_CLIENT_ID: ci
      GOOGLE_CLIENT_SECRET: ci
      PUBLIC_BASE_URL: http://localhost:3000
      MCP_BASE_URL: http://localhost:3001
      PORT: "3001"
  web:
    image: ghcr.io/mostafaali10/regency-web:${REGENCY_RELEASE_SHA}
    entrypoint: ["sleep", "900"]
YAML
export TEST_SESSION_SECRET TEST_EMAIL_KEY
TEST_SESSION_SECRET=$(openssl rand -hex 32)
TEST_EMAIL_KEY=$(openssl rand -base64 32)
trap 'command docker compose down --volumes' EXIT
docker compose up -d --wait postgres
docker tag regency-server:previous "$registry-server:previous"
docker tag regency-web:ci "$registry-web:previous"
REGENCY_RELEASE_SHA=previous docker compose up -d --pull never server web
old=$(docker compose ps -q server)
ready() {
  [[ -n $old && $(docker compose ps -q server) == "$old" ]] || return 1
  docker exec "$old" node -e 'fetch("http://localhost:3001/api/health/ready").then(r=>process.exit(r.ok?0:1))'
}
for _ in {1..30}; do if ready 2>/dev/null; then break; fi; sleep 1; done
ready
sql() { docker compose exec -T postgres psql -XAt -v ON_ERROR_STOP=1 -U postgres -d release_test -c "$1"; }
# Pull is local. Refuse any switch or external probe on these negative paths.
docker() {
  case "$*" in
    pull\ *) return 0 ;;
    compose*' up '*) touch attempted-switch; return 1 ;;
    *) command docker "$@" ;;
  esac
}
curl() { return 1; }
export -f docker curl
refuse() {
  if bash infra/deploy.sh > result.log 2>&1; then exit 1; fi
  grep -Fq "$1" result.log || { echo "Expected failure not observed: $1" >&2; exit 1; }
  [[ ! -e attempted-switch ]]
  ready
}
docker tag regency-server:previous "$server"
refuse 'Missing or mismatched revision'
docker tag regency-server:ci "$server"
echo 'R02-14 PASS wrong image rejected'

sql 'CREATE TABLE waitlist_entries (fixture integer)'
refuse 'Release migration failed'
[[ $(sql "SELECT to_regclass('public.accounts') IS NULL") == t ]]
echo 'R02-05/06 PASS SQL failure before switch, previous server still ready'
# Discard only the deliberate fixture, never a migration or journal row.
sql 'DROP TABLE waitlist_entries'
migrate() { docker compose run --rm --no-deps --pull never -T "$@" server node dist/migrate.js; }
if migrate -e DATABASE_URL=postgres://postgres@127.0.0.1:1/release_test; then exit 1; fi
echo 'R02-12 PASS unavailable PostgreSQL rejected'
if migrate -v "$root/incomplete:/app/dist/db/migrations:ro"; then exit 1; fi
echo 'R02-09 PASS missing release files rejected'
# Deliberately invalid host content must not participate in a normal run.
mkdir -p apps/server/src/db/migrations
echo invalid > apps/server/src/db/migrations/0000_baseline.sql
migrate
count=$(sql 'SELECT count(*) FROM drizzle.__drizzle_migrations')
[[ $count -ge 15 ]]
migrate | grep -F 'Applied 0 migrations'
[[ $(sql 'SELECT count(*) FROM drizzle.__drizzle_migrations') == "$count" ]]
echo 'R02-01/04/08 PASS release files and no-op'
ready
docker exec "$old" node -e 'fetch("http://localhost:3001/api/audit").then(r=>process.exit(r.status===401?0:1))'
echo 'R02-15 PASS previous server ready and audit still requires a session'
