#!/usr/bin/env bash
# Run on the isolated Linux CI runner after Compose validation.
set -euo pipefail

docker compose config --format json | node -e '
const assert = require("node:assert/strict");
const { services } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
for (const key of ["caddy", "web", "server", "postgres"]) {
  const logging = services[key].logging;
  assert.deepEqual(logging, {driver:"json-file", options:{"max-size":"10m","max-file":"3"}}, key);
  console.log(key, JSON.stringify(logging));
}'

# The first three records each exceed the test limit, so each following
# record starts a new file. Pause after the first to prove it was readable.
probe=$(docker create --network none --log-driver json-file --log-opt max-size=2k --log-opt max-file=3 \
  --entrypoint sh caddy:2-alpine -ec '
    sample() { printf "%s %02304d\n" "$1" 0; }
    sample oldest-marker
    n=0
    while [ ! -e /tmp/continue ]; do
      n=$((n + 1))
      [ "$n" -le 30 ] || exit 1
      sleep 1
    done
    sample second-marker
    sample third-marker
    echo newest-marker')
trap 'docker rm -f "$probe" >/dev/null' EXIT
docker start "$probe" >/dev/null
for _ in {1..50}; do
  before=$(docker logs "$probe")
  if [[ "$before" == oldest-marker* ]]; then break; fi
  sleep 0.1
done
[[ "$before" == oldest-marker* ]]
echo 'Before rotation: oldest-marker readable'
docker exec "$probe" touch /tmp/continue
test "$(docker wait "$probe")" = 0

# Only inspect file metadata. Read records through the Docker API.
path=$(docker inspect --format '{{.LogPath}}' "$probe")
test -n "$path"
sudo test -s "$path"
sudo test -s "$path.1"
sudo test -s "$path.2"
if sudo test -e "$path.3"; then exit 1; fi
markers=$(docker logs "$probe" | cut -d' ' -f1)
test "$markers" = $'second-marker\nthird-marker\nnewest-marker'
echo 'After rotation: active file and two archives, oldest-marker evicted'
printf 'Retained in order:\n%s\n' "$markers"
