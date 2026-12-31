#!/usr/bin/env bash
# Smoke test for the scrape: does the running server expose the series the alerts are written on?
#
#   BASE_URL=https://app.example.com METRICS_TOKEN=... ./infra/scripts/check-metrics.sh
#
# Exits non-zero with the missing series named, so a deploy that shipped without metrics fails
# loudly instead of quietly leaving the alerts with nothing to fire on.
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:3001}"
AUTH=()
if [[ -n "${METRICS_TOKEN:-}" ]]; then
  AUTH=(-H "Authorization: Bearer ${METRICS_TOKEN}")
fi

scrape="$(curl -fsS "${AUTH[@]}" "${BASE_URL%/}/metrics")"

missing=0
for series in \
  'regency_build_info' \
  'regency_http_requests_total' \
  'regency_http_request_duration_ms_sum' \
  'regency_http_request_duration_ms_count' \
  'regency_rate_limit_refusals_total' \
  'regency_agent_connections_open'
do
  if ! grep -Eq "^${series}([[:space:]]|\\{)" <<<"${scrape}"; then
    echo "missing: ${series}" >&2
    missing=1
  fi
done

if [[ "${missing}" -ne 0 ]]; then
  echo "the scrape at ${BASE_URL%/}/metrics is not the one the alert rules expect" >&2
  exit 1
fi

ready="$(curl -fsS "${BASE_URL%/}/api/health/ready")"
if ! grep -q '"database":"connected"' <<<"${ready}"; then
  echo "readiness is not connected: ${ready}" >&2
  exit 1
fi

echo "ok: metrics and readiness answer, and every series the alerts use is present"
