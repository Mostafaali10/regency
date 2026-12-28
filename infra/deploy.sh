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

WEB_IMAGE="ghcr.io/mostafaali10/regency-web:latest"
SERVER_IMAGE="ghcr.io/mostafaali10/regency-server:latest"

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

prev_web=$(docker image inspect --format '{{.Id}}' "$WEB_IMAGE" 2>/dev/null || true)
prev_server=$(docker image inspect --format '{{.Id}}' "$SERVER_IMAGE" 2>/dev/null || true)
echo "current: web=${prev_web:0:19} server=${prev_server:0:19}"

echo "pulling"
docker compose pull web server

echo "starting"
docker compose up -d --remove-orphans

if wait_healthy; then
  echo "healthy"
  docker image prune -f --filter "until=168h" >/dev/null 2>&1 || true
  exit 0
fi

echo "unhealthy after the swap" >&2
if [ -n "$prev_web" ]; then
  echo "rolling back to web=${prev_web:0:19}" >&2
  docker tag "$prev_web" "$WEB_IMAGE"
fi
if [ -n "$prev_server" ]; then
  docker tag "$prev_server" "$SERVER_IMAGE"
fi
docker compose up -d --remove-orphans
if wait_healthy; then
  echo "rolled back, healthy" >&2
else
  echo "rolled back and still unhealthy: look at docker compose logs" >&2
fi
exit 1
