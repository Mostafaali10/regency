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

health() {
  curl -fsS --max-time 5 --resolve regencyx.me:443:127.0.0.1 \
    https://regencyx.me/api/health >/dev/null 2>&1
}

wait_healthy() {
  for _ in $(seq 1 40); do
    if health; then return 0; fi
    sleep 3
  done
  return 1
}

# Resolve the release from the tag. A label can veto it, never select it.
images=$(docker compose config --images)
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
if docker compose up -d --no-build --pull never --remove-orphans && wait_healthy; then
  echo "healthy"
  docker image prune -f --filter "until=168h" >/dev/null 2>&1 || true
  exit 0
fi

echo "start or health check failed" >&2
if [[ -z $web ]]; then
  echo "No previous running release to restore" >&2
  exit 1
fi
docker compose -f docker-compose.yml -f - up -d --no-build --pull never --remove-orphans <<'YAML'
services:
  web:
    image: regency-rollback-web:previous
  server:
    image: regency-rollback-server:previous
YAML
if wait_healthy; then
  echo "rolled back, healthy" >&2
else
  echo "rolled back and still unhealthy: look at docker compose logs" >&2
fi
exit 1
