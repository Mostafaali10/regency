#!/usr/bin/env bash
# promote-images.sh must promote every image or none of them.
#
# It runs in CI where a half-published commit is the failure being prevented, so the interesting
# cases are the ones where one image is absent: the script has to refuse, and it has to refuse
# before it has promoted anything.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

calls="$work/calls"
: > "$calls"

cat > "$work/docker" <<'STUB'
#!/usr/bin/env bash
echo "$*" >> "$CALLS"
if [[ "${1:-}" == "buildx" && "${2:-}" == "imagetools" && "${3:-}" == "inspect" ]]; then
  for tag in $PRESENT; do
    [[ "${4:-}" == "$tag" ]] && exit 0
  done
  exit 1
fi
exit 0
STUB
chmod +x "$work/docker"

run_promote() {
  CALLS="$calls" PRESENT="$1" DOCKER="$work/docker" \
    IMAGE_PREFIX="ghcr.io/Acme/Regency-" RELEASE_SHA="abc123" STAGING_SUFFIX="staging-abc123" \
    bash "$here/promote-images.sh"
}

both="ghcr.io/acme/regency-web:staging-abc123 ghcr.io/acme/regency-server:staging-abc123"

# Both images present: both are promoted to the commit and to latest.
: > "$calls"
run_promote "$both" >/dev/null
grep -qx -- "buildx imagetools create -t ghcr.io/acme/regency-web:abc123 -t ghcr.io/acme/regency-web:latest ghcr.io/acme/regency-web:staging-abc123" "$calls" \
  || { echo "the web image was not promoted with both tags" >&2; cat "$calls" >&2; exit 1; }
grep -qx -- "buildx imagetools create -t ghcr.io/acme/regency-server:abc123 -t ghcr.io/acme/regency-server:latest ghcr.io/acme/regency-server:staging-abc123" "$calls" \
  || { echo "the server image was not promoted with both tags" >&2; cat "$calls" >&2; exit 1; }

# One image missing: nothing is promoted, and the script fails.
for case in "ghcr.io/acme/regency-web:staging-abc123" "ghcr.io/acme/regency-server:staging-abc123" ""; do
  : > "$calls"
  if run_promote "$case" >/dev/null 2>&1; then
    echo "the script promoted a commit while an image was missing (present: '${case}')" >&2
    exit 1
  fi
  if grep -q -- "imagetools create" "$calls"; then
    echo "the script promoted something before checking every image (present: '${case}')" >&2
    cat "$calls" >&2
    exit 1
  fi
done

# A missing image has to be named, so the run says which service to look at.
: > "$calls"
if out="$(run_promote "ghcr.io/acme/regency-web:staging-abc123" 2>&1)"; then
  echo "expected a failure when the server image is absent" >&2
  exit 1
fi
case "$out" in
  *"missing: ghcr.io/acme/regency-server:staging-abc123"*) ;;
  *) echo "the missing image was not named: $out" >&2; exit 1 ;;
esac

echo "promote-images.sh promotes both images or neither"
