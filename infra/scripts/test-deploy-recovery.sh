#!/usr/bin/env bash
# Exercise Caddy over trusted local TLS on a disposable hosted runner.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && -n ${RUNNER_TEMP:-} && $REGENCY_RELEASE_SHA == "$GITHUB_SHA" ]]
root=$(mktemp -d)
mkdir "$root/infra"
cp infra/deploy.sh "$root/infra/"
cp Caddyfile "$root/"
cd "$root"
export COMPOSE_PROJECT_NAME=regency-recovery-test REGENCY_HOST=localhost
export TEST_SESSION_SECRET TEST_EMAIL_KEY
TEST_SESSION_SECRET=$(openssl rand -hex 32)
TEST_EMAIL_KEY=$(openssl rand -base64 32)
cat > docker-compose.yml <<'YAML'
services:
  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_HOST_AUTH_METHOD: trust
      POSTGRES_DB: recovery_test
    healthcheck:
      test: ["CMD", "pg_isready", "-U", "postgres", "-d", "recovery_test"]
      interval: 1s
      timeout: 3s
      retries: 45
  server:
    image: ghcr.io/mostafaali10/regency-server:${REGENCY_RELEASE_SHA}
    environment:
      DATABASE_URL: postgres://postgres@postgres:5432/recovery_test
      SESSION_SECRET: ${TEST_SESSION_SECRET}
      EMAIL_ENCRYPTION_KEY: ${TEST_EMAIL_KEY}
      GOOGLE_CLIENT_ID: ci
      GOOGLE_CLIENT_SECRET: ci
      PUBLIC_BASE_URL: https://localhost
      MCP_BASE_URL: https://localhost
      PORT: "3001"
  web:
    image: ghcr.io/mostafaali10/regency-web:${REGENCY_RELEASE_SHA}
    environment:
      SERVER_INTERNAL_URL: http://server:3001
      HOSTNAME: 0.0.0.0
  caddy:
    image: caddy:2-alpine
    environment:
      REGENCY_HOST: localhost
      ACME_EMAIL: ci@example.com
    ports: ["127.0.0.1:443:443"]
    volumes: ["./Caddyfile:/etc/caddy/Caddyfile:ro"]
YAML
trap 'command docker compose down --volumes' EXIT
registry=ghcr.io/mostafaali10/regency
docker tag regency-web:ci "$registry-web:$REGENCY_RELEASE_SHA"
docker tag regency-server:ci "$registry-server:$REGENCY_RELEASE_SHA"
docker compose up -d --wait postgres caddy
export CURL_CA_BUNDLE="$root/ca.crt"
for _ in {1..30}; do
  if docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt ca.crt 2>/dev/null; then break; fi
  sleep 1
done
test -s ca.crt

# Only local tags. Stop the candidate web container after the second switch.
docker() {
  case "$*" in
    pull\ *|image\ prune*) return 0 ;;
    'compose up '*)
      command docker "$@" || return 1
      if [[ $break_web == yes ]]; then
        command docker compose stop -t 1 web || return 1
        touch fault-injected
      fi
      return 0 ;;
    'compose -f docker-compose.yml -f - up '*) touch recovering ;;
  esac
  command docker "$@"
}
export -f docker
export break_web=no
bash infra/deploy.sh
old_web=$(docker inspect --format '{{.Image}}' "$(docker compose ps -q web)")
old_server=$(docker inspect --format '{{.Image}}' "$(docker compose ps -q server)")
sql() { docker compose exec -T postgres psql -XAt -v ON_ERROR_STOP=1 -U postgres -d recovery_test -c "$1"; }
sql 'CREATE TABLE recovery_probe (id integer PRIMARY KEY); INSERT INTO recovery_probe VALUES (1)'
before=$(sql 'SELECT count(*) FROM drizzle.__drizzle_migrations')
export break_web=yes
rc=0
bash infra/deploy.sh || rc=$?
[[ $rc == 1 && -f fault-injected && -f recovering ]]
[[ $(docker inspect --format '{{.Image}}' "$(docker compose ps -q web)") == "$old_web" ]]
[[ $(docker inspect --format '{{.Image}}' "$(docker compose ps -q server)") == "$old_server" ]]
[[ $(sql 'SELECT id FROM recovery_probe') == 1 ]]
[[ $(sql 'SELECT count(*) FROM drizzle.__drizzle_migrations') == "$before" ]]
curl -4fsS --noproxy '*' --max-time 5 https://localhost/api/health/ready | grep -F 'connected'
curl -4fsS --noproxy '*' --max-time 5 https://localhost/ | grep -F 'Regency' >/dev/null
echo 'R03 PASS local TLS recovery with original images and data'
