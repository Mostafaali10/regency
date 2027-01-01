#!/usr/bin/env bash
# Both images for a commit are published together, or not at all.
#
# The build matrix used to push :sha and :latest from each leg on its own. When one leg died in its
# build and the other had already pushed, the run went red with a half-published commit behind it:
# a web image on the registry and no server image for the same SHA. A deploy that pins that SHA
# then pulls something it cannot start.
#
# So the matrix only pushes a staging tag. This script promotes the pair to :sha and :latest only
# after it has seen every staging image, and it promotes nothing at all when one is missing.
set -euo pipefail

: "${IMAGE_PREFIX:?IMAGE_PREFIX is required, for example ghcr.io/owner/repo-}"
: "${RELEASE_SHA:?RELEASE_SHA is required}"
: "${STAGING_SUFFIX:?STAGING_SUFFIX is required, for example staging-<sha>}"
SERVICES="${SERVICES:-web server}"

# Docker rejects an upper-case repository name, and this one is Mostafaali10/regency.
IMAGE_PREFIX="${IMAGE_PREFIX,,}"

docker_bin="${DOCKER:-docker}"

missing=0
for service in $SERVICES; do
  staging="${IMAGE_PREFIX}${service}:${STAGING_SUFFIX}"
  if ! "$docker_bin" buildx imagetools inspect "$staging" >/dev/null 2>&1; then
    echo "missing: $staging" >&2
    missing=$((missing + 1))
  fi
done

if [[ "$missing" -gt 0 ]]; then
  echo "refusing to publish: ${missing} of the ${SERVICES} images for ${RELEASE_SHA} were not built." >&2
  echo "Nothing was promoted, so the commit stays unpublished instead of half-published." >&2
  exit 1
fi

for service in $SERVICES; do
  staging="${IMAGE_PREFIX}${service}:${STAGING_SUFFIX}"
  "$docker_bin" buildx imagetools create \
    -t "${IMAGE_PREFIX}${service}:${RELEASE_SHA}" \
    -t "${IMAGE_PREFIX}${service}:latest" \
    "$staging"
  echo "promoted ${service}: ${RELEASE_SHA} and latest"
done
