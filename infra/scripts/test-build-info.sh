#!/usr/bin/env bash
# Read only the local CI containers. Check the real HTTP response against
# both the revision on the image and the expected checkout SHA.
set -euo pipefail
case "${1:-}" in
  web) urls=(http://127.0.0.1:3000/) ;;
  server) urls=(http://127.0.0.1:3001/api/health http://127.0.0.1:3001/api/health/ready) ;;
  *) exit 64 ;;
esac
[[ $GITHUB_SHA =~ ^[0-9a-f]{40}$ ]]
label=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "regency-$1:ci")
[[ $label == "$GITHUB_SHA" ]]
for url in "${urls[@]}"; do
  # The standalone server probe has no database. A 503 must still identify the build.
  headers=$(curl -q -sS --noproxy '*' --max-time 10 -D - -o /dev/null "$url")
  revision=$(awk 'tolower($1) == "x-regency-revision:" {sub(/\r$/, ""); print $2}' <<<"$headers")
  if [[ $revision != "$GITHUB_SHA" ]]; then
    echo "Missing or mismatched $1 revision" >&2
    exit 1
  fi
  echo "R04 PASS $url"
done
