#!/usr/bin/env bash
# Exercise the real deploy script with a simulated clock, daemon and HTTP responses.
set -euo pipefail
export REGENCY_RELEASE_SHA=0123456789abcdef0123456789abcdef01234567
export REGENCY_HOST=probe.test
export root scenario
root=$(mktemp -d)
trap 'rm -f "$root"/{phase,trace,log}; rmdir "$root"' EXIT
export trace="$root/trace"

image_id() { printf 'sha256:%064d\n' "$1"; }
timeout() { shift; "$@"; }
sleep() {
  [[ $1 == 3 ]] || exit 90
  echo "sleep $SECONDS" >> "$trace"
  if [[ $(<"$root/phase") == rollback ]]; then SECONDS=$((SECONDS + 3)); return; fi
  case $scenario in
    slow|flap|deadline|ok) SECONDS=$((SECONDS + 3)) ;;
    *) SECONDS=$((SECONDS + 120)) ;;
  esac
}
docker() {
  local phase
  phase=$(<"$root/phase")
  case "$*" in
    'compose config --images')
      for s in web server; do echo "ghcr.io/mostafaali10/regency-$s:$REGENCY_RELEASE_SHA"; done ;;
    'image inspect --format {{.Id}} '*-web:*) image_id 3 ;;
    'image inspect --format {{.Id}} '*-server:*) image_id 4 ;;
    'image inspect '*revision*) echo "$REGENCY_RELEASE_SHA" ;;
    'pull '*|'tag '*) : ;;
    'compose ps -q '*)
      if [[ $scenario != first || $phase != before ]]; then echo "$4-container"; fi ;;
    'inspect --format {{.Image}} web-container')
      if [[ $phase == candidate || ( $phase == rollback && $scenario == partial ) ]]; then image_id 3
      else image_id 1; fi ;;
    'inspect --format {{.Image}} server-container')
      if [[ $phase == candidate && $scenario != wrong-id ]]; then image_id 4
      else image_id 2; fi ;;
    'compose run '*) echo migrate >> "$trace"; [[ $scenario != migration ]] ;;
    'compose up '*)
      echo candidate > "$root/phase"
      echo switch >> "$trace"
      [[ $scenario != start && $scenario != first ]] ;;
    'compose -f docker-compose.yml -f - up '*)
      cat >/dev/null
      echo rollback > "$root/phase"
      echo rollback >> "$trace"
      [[ $scenario != rollback-command ]] ;;
    'exec -i server-container node -e '*) shift 3; "$@" ;;
    'image prune '*) echo prune >> "$trace" ;;
    *) echo "unexpected Docker command: $*" >&2; return 99 ;;
  esac
}
curl() {
  local phase count
  phase=$(<"$root/phase")
  # Liveness remains green during a database outage.
  if [[ ${!#} == */api/health ]]; then printf '{"ok":true}'; return 0; fi
  [[ $* == *'--resolve probe.test:443:127.0.0.1'* && $* == *'--max-time 5'* ]] || return 98
  if [[ ${!#} == https://probe.test/api/health/ready ]]; then
    echo "$phase ready" >> "$trace"
    count=$(grep -c 'candidate ready' "$trace" || :)
    if [[ $phase == candidate ]]; then
      case $scenario in
        db) printf '{"ok":true,"database":"disconnected"}\n200:application/json'; return ;;
        proxy|deadline|rollback-command|rollback-health|partial|recover|no-repeat|no-prune) return 7 ;;
        slow) if [[ $count == 1 ]]; then return 7; fi ;;
        flap) if [[ $count == 2 ]]; then return 7; fi ;;
      esac
    elif [[ $scenario == rollback-health ]]; then return 7; fi
    printf '{"ok":true,"database":"connected"}\n200:application/json'
  elif [[ ${!#} == https://probe.test/ ]]; then
    echo "$phase web" >> "$trace"
    if [[ $phase == candidate && $scenario == web ]]; then printf 'Regency\n502:text/html'
    elif [[ $phase == candidate && $scenario == content ]]; then printf 'wrong site\n200:text/html'
    else printf '<html><title>Regency | Windows</title></html>\n200:text/html; charset=utf-8'; fi
  else return 97; fi
}
export -f image_id timeout sleep docker curl

run() {
  local id=$1 expected=$3 result=0
  scenario=$2
  echo before > "$root/phase"
  : > "$trace"
  bash infra/deploy.sh >"$root/log" 2>&1 || result=$?
  if [[ $result != "$expected" ]]; then
    echo "$id FAIL $scenario expected $expected got $result" >&2
    cat "$root/log" >&2
    exit 1
  fi
  [[ $(grep -c '^migrate$' "$trace") == 1 ]]
  if [[ $scenario == migration ]]; then
    [[ $(cat "$trace") == migrate ]]
  elif [[ $expected == 0 ]]; then
    [[ $(grep -c 'candidate ready' "$trace") == "$4" ]]
    [[ $(grep -c 'candidate web' "$trace") -ge 2 ]]
    grep -qx prune "$trace"
    if grep -qx rollback "$trace"; then exit 1; fi
  elif [[ $expected == 3 ]]; then
    grep -q 'No previous' "$root/log"
    if grep -qx rollback "$trace"; then exit 1; fi
  else
    [[ $(grep -cx rollback "$trace") == 1 ]]
    if [[ $expected == 1 ]]; then
      [[ $(grep -cx 'rollback ready' "$trace") == 2 && $(grep -cx 'rollback web' "$trace") == 2 ]]
      grep -q 'rolled back, healthy' "$root/log"
    else
      grep -q CRITICAL "$root/log"
    fi
  fi
  if [[ $expected != 0 ]] && grep -qx prune "$trace"; then exit 1; fi
  if [[ $scenario == deadline ]]; then
    attempts=$(grep -cx 'candidate ready' "$trace")
    [[ $attempts -ge 35 && $attempts -le 40 ]]
  fi
  echo "$id PASS $scenario"
}
run R03-02 db 1
run R03-01 ok 0 2
run R03-03 web 1
run R03-04 content 1
run R03-05 proxy 1
run R03-06 slow 0 3
run R03-07 flap 0 4
run R03-08 deadline 1
run R03-09 wrong-id 1
run R03-10 start 1
run R03-11 recover 1
run R03-12 rollback-command 2
run R03-13 rollback-health 2
run R03-14 partial 2
run R03-15 first 3
run R03-16 migration 1
run R03-17 no-repeat 1
run R03-18 no-prune 1
