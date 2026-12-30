#!/usr/bin/env bash
# Run from the repository root. Local tests never invoke the Docker daemon.
set -euo pipefail
export registry=ghcr.io/mostafaali10/regency
export trace
trace=$(mktemp)
trap 'rm -f "$trace"' EXIT

sleep() {
  if [[ $scenario == unhealthy ]] && ! grep -q 'rollback-up' "$trace"; then
    SECONDS=$((SECONDS + 120))
  else
    SECONDS=$((SECONDS + 3))
  fi
}
curl() {
  if [[ $scenario == unhealthy ]] && ! grep -q 'rollback-up' "$trace"; then return 7; fi
  case "${!#}" in
    */api/health/ready) printf '{"ok":true,"database":"connected"}\n200:application/json' ;;
    */) printf '<title>Regency</title>\n200:text/html' ;;
    *) return 1 ;;
  esac
}
export -f sleep curl

# Real Compose and Engine on a disposable Actions runner. No registry writes,
# external requests, application processes, host ports or production volumes.
if [[ ${1:-} == --docker ]]; then
  [[ ${GITHUB_ACTIONS:-} == true && -n ${RUNNER_TEMP:-} ]]
  [[ $REGENCY_RELEASE_SHA == "$GITHUB_SHA" ]]
  docker compose config --quiet
  refs=$(docker compose config --images)
  for service in web server; do
    grep -Fxq "$registry-$service:$REGENCY_RELEASE_SHA" <<<"$refs"
  done
  echo 'R01-11 PASS rendered Compose images'

  root=$(mktemp -d)
  mkdir "$root/infra"
  cp infra/deploy.sh "$root/infra/"
  cd "$root"
  export COMPOSE_PROJECT_NAME=regency-pin-test
  trap 'command docker compose down; rm -f "$trace"' EXIT
  cat > docker-compose.yml <<'YAML'
services:
  web:
    image: ghcr.io/mostafaali10/regency-web:${REGENCY_RELEASE_SHA}
    entrypoint: ["sleep", "600"]
  server:
    image: ghcr.io/mostafaali10/regency-server:${REGENCY_RELEASE_SHA}
    entrypoint: ["sleep", "600"]
YAML
  for service in web server; do
    docker tag "regency-$service:ci" "$registry-$service:$REGENCY_RELEASE_SHA"
  done
  docker tag regency-server:ci "$registry-web:latest"
  docker tag regency-web:ci "$registry-server:latest"
  REGENCY_RELEASE_SHA=latest docker compose up -d --pull never
  # Move latest after startup. The running IDs still belong to the old pair.
  for service in web server; do
    docker tag caddy:2-alpine "$registry-$service:latest"
  done
  docker compose -f docker-compose.yml stop server
  docker compose -f docker-compose.yml start server
  [[ -n $(docker compose ps -q server) ]]
  echo 'R01-12 PASS restore stop/start'

  # GHCR pull is replaced by the runner's local images. Leave inspect, tag
  # and Compose real. Never prune the runner.
  docker() {
    case "$*" in
      pull\ *|image\ prune*) return 0 ;;
      # R02 exercises the actual one-shot command with PostgreSQL in its own fixture.
      'compose run --rm --no-deps --pull never -T server node dist/migrate.js') return 0 ;;
      'compose up '*)
        command docker "$@" || return 1
        for service in web server; do
          [[ $(command docker inspect --format '{{.Image}}' "$(command docker compose ps -q "$service")") == "$(command docker image inspect --format '{{.Id}}' "regency-$service:ci")" ]] || return 1
        done
        echo pinned-up >> "$trace"
        return 0 ;;
      compose*' -f - up '*) echo rollback-up >> "$trace" ;;
    esac
    command docker "$@"
  }
  export -f docker
  export scenario=unhealthy
  rc=0
  bash infra/deploy.sh || rc=$?
  [[ $rc == 1 ]]
  grep -q pinned-up "$trace"
  echo 'R01-08 PASS moving latest cannot change the selected images'
  grep -q rollback-up "$trace"
  for service in web server; do
    previous=web
    if [[ $service == web ]]; then previous=server; fi
    [[ $(docker inspect --format '{{.Image}}' "$(docker compose ps -q "$service")") == "$(docker image inspect --format '{{.Id}}' "regency-$previous:ci")" ]]
  done
  echo 'R01-09/10 PASS Docker rollback'
  exit 0
fi

export REGENCY_RELEASE_SHA=0123456789abcdef0123456789abcdef01234567
export scenario
web_id=sha256:$(printf 'a%.0s' {1..64})
server_id=sha256:$(printf 'b%.0s' {1..64})
export web_id server_id
timeout() { shift; "$@"; }
export -f timeout
docker() {
  echo "$*" >> "$trace"
  case "$*" in
    'compose ps -q web') echo running-web ;;
    'compose ps -q server') echo running-server ;;
    'image inspect --format {{.Id}} '*-web:*) echo "$web_id" ;;
    'image inspect --format {{.Id}} '*-server:*) echo "$server_id" ;;
    'exec -i running-server node -e '*) shift 3; "$@" ;;
    "inspect --format {{.Image}} running-web") echo "$web_id" ;;
    "inspect --format {{.Image}} running-server")
      if [[ $scenario != missing-id ]]; then echo "$server_id"; fi ;;
    "pull $registry-web:$REGENCY_RELEASE_SHA") [[ $scenario != missing-web ]] ;;
    "pull $registry-server:$REGENCY_RELEASE_SHA") [[ $scenario != missing-server ]] ;;
    'image inspect --format '*org.opencontainers.image.revision*)
      if [[ $scenario == mismatch && $* == *-server:* ]]; then echo deadbeef
      elif [[ $scenario == missing-label ]]; then echo '<no value>'
      else echo "$REGENCY_RELEASE_SHA"; fi ;;
    'compose config --images')
      echo "$registry-web:$REGENCY_RELEASE_SHA"
      echo "$registry-server:${override:-$REGENCY_RELEASE_SHA}" ;;
    'tag '*|'image prune '*) : ;;
    'compose run --rm --no-deps --pull never -T server node dist/migrate.js') : ;;
    'compose up '*) echo "switch $REGENCY_RELEASE_SHA" >> "$trace" ;;
    'compose -f docker-compose.yml -f - up '*)
      cat >> "$trace"
      echo rollback-up >> "$trace" ;;
    *) echo "unexpected Docker command: $*" >&2; return 1 ;;
  esac
}
export -f docker

run_case() {
  scenario=$1
  : > "$trace"
  local result=0
  REGENCY_RELEASE_SHA=$2 bash infra/deploy.sh || result=$?
  if grep -E ':latest|--build|^build ' "$trace"; then echo 'unsafe reference or build' >&2; exit 1; fi
  case "$scenario" in
    valid)
      [[ $result == 0 ]]
      grep -Fxq "switch $2" "$trace"
      grep -Fxq 'compose up -d --no-build --pull never --remove-orphans' "$trace"
      for service in web server; do
        grep -Fxq "pull $registry-$service:$2" "$trace"
        grep -Eq "^image inspect .*revision.* $registry-$service:$2$" "$trace"
      done ;;
    unhealthy)
      [[ $result == 1 ]]
      grep -Fxq 'rollback-up' "$trace"
      for service in web server; do
        local id="${service}_id"
        grep -Fxq "tag ${!id} regency-rollback-$service:previous" "$trace"
        grep -Fq "image: regency-rollback-$service:previous" "$trace"
      done ;;
    *)
      [[ $result != 0 ]]
      if grep -Eq ' up |rollback-up' "$trace"; then exit 1; fi
      if [[ $scenario == invalid ]]; then [[ ! -s $trace ]]; fi ;;
  esac
  echo "$3 PASS ($scenario)"
}

run_case invalid '' R01-02
run_case invalid 0123456 R01-03
run_case invalid "${REGENCY_RELEASE_SHA%?}z" R01-03
run_case invalid latest R01-04
run_case valid "$REGENCY_RELEASE_SHA" R01-01
run_case missing-web "$REGENCY_RELEASE_SHA" R01-05
run_case missing-server "$REGENCY_RELEASE_SHA" R01-06
run_case mismatch "$REGENCY_RELEASE_SHA" R01-07
run_case missing-label "$REGENCY_RELEASE_SHA" R01-07
override=ffffffffffffffffffffffffffffffffffffffff run_case mixed-tags "$REGENCY_RELEASE_SHA" R01-07
run_case missing-id "$REGENCY_RELEASE_SHA" R01-10
run_case unhealthy "$REGENCY_RELEASE_SHA" R01-09
grep -Fxq 'inspect --format {{.Image}} running-web' "$trace"
grep -Fxq 'inspect --format {{.Image}} running-server' "$trace"
echo 'R01-10 PASS actual container IDs'
