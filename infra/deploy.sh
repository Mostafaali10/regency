#!/usr/bin/env bash
# Deploy on the VM: pull what CI built, swap, prove it healthy, roll back if it isn't.
#
# Nothing is built here. A `docker compose up --build` of the web image on this box drove it into
# swap, took sshd with it, and served 502s until the VM was restarted from the provider console.
# The images come from .github/workflows/images.yml.
#
# One-time prerequisite: the two GHCR packages must be public, or this box must be logged in to
# ghcr.io. See "Deploying" in infra/README.md.
set -euo pipefail

cd "$(dirname "$0")/.."

if [[ ! ${REGENCY_RELEASE_SHA:-} =~ ^[0-9a-f]{40}$ ]]; then
  echo "Export REGENCY_RELEASE_SHA as a full lowercase 40-character commit SHA." >&2
  exit 64
fi

host=${REGENCY_HOST:-regencyx.me}
if [[ ! $host =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*$ ]]; then
  echo "REGENCY_HOST must be a hostname" >&2
  exit 64
fi

# Share one deadline across both probes and all daemon calls in this phase.
bounded_docker() {
  local left=$((deadline - SECONDS))
  (( left > 0 )) || return 1
  timeout "$left" docker "$@"
}

probe() {
  local left=$((deadline - SECONDS))
  (( left > 0 )) || return 1
  if (( left > 5 )); then left=5; fi
  curl -q -4fsS --noproxy '*' --max-time "$left" --resolve "$host:443:127.0.0.1" \
    --write-out '\n%{http_code}:%{content_type}' "https://$host$1"
}

health() {
  local web_container server_container response
  web_container=$(bounded_docker compose ps -q web) || return 1
  server_container=$(bounded_docker compose ps -q server) || return 1
  [[ -n $web_container && -n $server_container ]] || return 1
  [[ $(bounded_docker inspect --format '{{.Image}}' "$web_container") == "$1" ]] || return 1
  [[ $(bounded_docker inspect --format '{{.Image}}' "$server_container") == "$2" ]] || return 1

  response=$(probe /api/health/ready) || return 1
  [[ ${response##*$'\n'} == 200:application/json* ]] || return 1
  # Use the verified server's Node runtime to parse JSON, without a host runtime.
  bounded_docker exec -i "$server_container" node -e '
    try {
      const body = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
      if (body.ok !== true || body.database !== "connected") process.exit(1);
    } catch { process.exit(1); }
  ' <<<"${response%$'\n'*}" || return 1
  response=$(probe /) || return 1
  [[ ${response##*$'\n'} == 200:text/html* && $response == *'<title>Regency'* ]]
}

wait_healthy() {
  local deadline=$((SECONDS + 120)) consecutive=0
  while (( SECONDS < deadline )); do
    if health "$1" "$2" 2>/dev/null; then
      consecutive=$((consecutive + 1))
      if (( consecutive == 2 && SECONDS < deadline )); then return 0; fi
    else
      consecutive=0
    fi
    if (( SECONDS + 3 >= deadline )); then break; fi
    sleep 3
  done
  return 1
}

# Resolve the release from the tag. A label can veto it, never select it.
images=$(docker compose config --images)
declare -A target
for service in web server; do
  image="ghcr.io/mostafaali10/regency-$service:$REGENCY_RELEASE_SHA"
  if ! grep -Fxq "$image" <<<"$images"; then
    echo "Compose did not select $image" >&2
    exit 65
  fi
  docker pull "$image"
  revision=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")
  if [[ $revision != "$REGENCY_RELEASE_SHA" ]]; then
    echo "Missing or mismatched revision on $image" >&2
    exit 65
  fi
  target[$service]=$(docker image inspect --format '{{.Id}}' "$image")
  [[ ${target[$service]} =~ ^sha256:[0-9a-f]{64}$ ]] || exit 65
done

# A tag can move after container creation. Keep the actual running IDs even
# on the first upgrade from latest. Never rewrite a release tag on rollback.
web=$(docker compose ps -q web)
server=$(docker compose ps -q server)
if [[ -n $web || -n $server ]]; then
  if [[ -z $web || -z $server ]]; then
    echo "Cannot capture a rollback pair with only one service running" >&2
    exit 65
  fi
  prev_web=$(docker inspect --format '{{.Image}}' "$web")
  prev_server=$(docker inspect --format '{{.Image}}' "$server")
  if [[ ! $prev_web =~ ^sha256:[0-9a-f]{64}$ || ! $prev_server =~ ^sha256:[0-9a-f]{64}$ ]]; then
    echo "Cannot verify both running image IDs" >&2
    exit 65
  fi
  echo "rollback: web=$prev_web server=$prev_server"
  docker tag "$prev_web" regency-rollback-web:previous
  docker tag "$prev_server" regency-rollback-server:previous
fi

echo "migrating $REGENCY_RELEASE_SHA"
# Run from the verified server image before touching either running service.
docker compose run --rm --no-deps --pull never -T server node dist/migrate.js

echo "starting"
if docker compose up -d --no-build --pull never --remove-orphans &&
    wait_healthy "${target[web]}" "${target[server]}"; then
  echo "healthy"
  docker image prune -f --filter "until=168h" >/dev/null 2>&1 || true
  exit 0
fi

echo "start or health check failed" >&2
if [[ -z $web ]]; then
  echo "No previous running release to restore" >&2
  exit 3
fi
if ! docker compose -f docker-compose.yml -f - up -d --no-build --pull never --remove-orphans <<'YAML'
services:
  web:
    image: regency-rollback-web:previous
  server:
    image: regency-rollback-server:previous
YAML
then
  echo "CRITICAL: rollback command failed. Inspect docker compose ps and logs." >&2
  exit 2
fi
if wait_healthy "$prev_web" "$prev_server"; then
  echo "rolled back, healthy" >&2
  exit 1
fi
echo "CRITICAL: restored image IDs or readiness unverified. Inspect docker compose ps and logs." >&2
exit 2
