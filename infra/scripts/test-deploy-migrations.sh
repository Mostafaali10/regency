#!/usr/bin/env bash
# Exercise the real deployment script with a private command trace and no daemon.
set -euo pipefail
export REGENCY_RELEASE_SHA=0123456789abcdef0123456789abcdef01234567
export trace scenario
trace=$(mktemp)
trap 'rm -f "$trace"' EXIT

docker() {
  case "$*" in
    'compose config --images')
      for service in web server; do
        echo "ghcr.io/mostafaali10/regency-$service:$REGENCY_RELEASE_SHA"
      done ;;
    'pull '*|'image prune '*) : ;;
    'image inspect '*)
      if [[ $scenario == wrong-tag && $* == *-server:* ]]; then echo wrong
      else echo "$REGENCY_RELEASE_SHA"; fi ;;
    'compose ps -q '*) echo "${4}-running" ;;
    'inspect --format {{.Image}} '*) printf 'sha256:%064d\n' 1 ;;
    'tag '*) echo capture >> "$trace" ;;
    'compose run --rm --no-deps --pull never -T server node dist/migrate.js')
      echo migrate >> "$trace"
      [[ $scenario == ok ]] ;;
    'compose up '*) echo switch >> "$trace" ;;
    *) echo "unexpected Docker command: $*" >&2; return 1 ;;
  esac
}
curl() { echo health >> "$trace"; }
export -f docker curl
for scenario in failed wrong-tag ok; do
  : > "$trace"
  rc=0
  bash infra/deploy.sh || rc=$?
  case "$scenario" in
    failed)
      if [[ $rc == 0 || $(cat "$trace") != $'capture\ncapture\nmigrate' ]]; then
        echo 'R02-06 FAIL: migration failure must stop before switch' >&2
        cat "$trace" >&2
        exit 1
      fi ;;
    wrong-tag) [[ $rc != 0 && ! -s $trace ]] ;;
    ok) [[ $rc == 0 && $(cat "$trace") == $'capture\ncapture\nmigrate\nswitch\nhealth' ]] ;;
  esac
  echo "R02 deployment order PASS ($scenario)"
done
