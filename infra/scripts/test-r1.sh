#!/usr/bin/env bash
set -euo pipefail
export DATABASE_URL=postgres://localhost/mock RESTORE_CONFIRM=yes RESTORE_STOP_SERVER=1 COMPOSE_FILE=README.md
export trace=$(mktemp)
# The ledger guard is proven separately below; the loop here is about stop/start ordering.
export RESTORE_ALLOW_UNPROVEN_LEDGER=1
trap 'rm -f "$trace" "$trace.data"' EXIT
docker() { case "$*" in *stop*) echo stop >> "$trace";; *start*) echo start >> "$trace";; esac; }
pg_restore() { [[ $fail != restore ]]; }
node() { if [[ $1 == -e ]]; then echo mock; else [[ $fail != reconcile ]]; fi; }
psql() { [[ $fail != probe ]] && echo 1; }
rclone() {
  case "$1" in
    rcat) cat > "$trace.data";;
    cat) cat "$trace.data";;
    lsl) wc -c < "$trace.data";;
    lsf) [[ $fail != delete ]] || echo "$3";;
    about) return 1;;
  esac
}
curl() {
  if [[ $* == *ready ]]; then echo '{"database":"connected"}'; return; fi
  for name in build_info http_requests_total http_request_duration_ms_count http_request_duration_ms_sum rate_limit_refusals_total agent_connections_open; do
    if [[ $fail == "$name" ]]; then continue; fi
    if [[ $name == agent_connections_open || $name == rate_limit_refusals_total ]]; then
      echo "regency_$name 0"
    else
      echo "regency_$name{} 1"
    fi
  done
}
export -f docker pg_restore node psql rclone curl
export fail
for fail in restore reconcile probe ok; do
  : > "$trace"
  if bash infra/scripts/restore.sh README.md; then [[ $fail == ok ]]; else [[ $fail != ok ]]; fi
  if [[ $fail == ok ]]; then [[ $(cat "$trace") == $'stop\nstart' ]]; else [[ $(cat "$trace") == stop ]]; fi
done
# A snapshot with no manifest cannot say how many revocations it carried, so a rebuilt database
# looks identical to one where nothing was ever revoked. That case must stop with the server down.
: > "$trace"
unset RESTORE_ALLOW_UNPROVEN_LEDGER
fail=ok
if bash infra/scripts/restore.sh README.md; then
  echo 'restore.sh finished a snapshot with no manifest: the ledger guard did not fire' >&2
  exit 1
fi
if [[ "$(cat "$trace")" != stop ]]; then
  echo 'the ledger guard fired after the server was started' >&2
  exit 1
fi
export RESTORE_ALLOW_UNPROVEN_LEDGER=1

export BACKUP_REMOTE=mock:
unset DATABASE_URL
fail=delete
if bash infra/scripts/check-backup-remote.sh; then exit 1; fi
fail=ok
bash infra/scripts/check-backup-remote.sh
if REQUIRE_PG_CHECK=1 bash infra/scripts/check-backup-remote.sh; then exit 1; fi
bash infra/scripts/check-metrics.sh
for fail in $(grep -oE 'regency_[a-z_]+' infra/alerts/regency.rules.yml | sort -u | sed 's/^regency_//'); do
  if bash infra/scripts/check-metrics.sh; then exit 1; fi
done
echo 'R1 checks passed'
