#!/usr/bin/env bash
# Preflight for the off-box backup target.
#
#   BACKUP_REMOTE=r2:regency-backups DATABASE_URL=... ./infra/scripts/check-backup-remote.sh
#
# A backup that fails at 3am is discovered after the disk dies. This proves the target now: it
# writes a small object, reads it back byte for byte, deletes it again, and checks that the local
# pg_dump is not older than the server it would have to restore into.
set -euo pipefail

BACKUP_REMOTE="${BACKUP_REMOTE:-}"

if [[ -z "$BACKUP_REMOTE" ]]; then
  echo "ERROR: BACKUP_REMOTE is not set, so there is no off-box target to check." >&2
  echo "  Configure a remote once (docs/backup.md), then export BACKUP_REMOTE=<remote>:<bucket>." >&2
  exit 64
fi

if ! command -v rclone >/dev/null 2>&1; then
  echo "ERROR: rclone is not installed." >&2
  echo "  docs/backup.md has the install line for this platform." >&2
  exit 64
fi

PROBE="$BACKUP_REMOTE/.regency-preflight-$(date -u +%Y%m%dT%H%M%SZ)"
PAYLOAD="regency preflight $(date -u +%s)"

cleanup() {
  rclone deletefile "$PROBE" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "writing $PROBE"
printf '%s' "$PAYLOAD" | rclone rcat "$PROBE"

READ_BACK="$(rclone cat "$PROBE")"
if [[ "$READ_BACK" != "$PAYLOAD" ]]; then
  echo "ERROR: the object did not read back as it was written." >&2
  echo "  wrote  $PAYLOAD" >&2
  echo "  read   $READ_BACK" >&2
  exit 65
fi

# The size a listing reports is what an operator sees when they check by hand, so it has to be
# right too, not only the bytes.
LISTED="$(rclone lsl "$PROBE" 2>/dev/null | awk '{print $1}')"
if [[ -n "$LISTED" && "$LISTED" != "${#PAYLOAD}" ]]; then
  echo "ERROR: the listing reports $LISTED bytes for a ${#PAYLOAD}-byte object." >&2
  exit 65
fi

rclone deletefile "$PROBE"
listing="$(rclone lsf --include "${PROBE##*/}" "$BACKUP_REMOTE")"
if [[ -n "$listing" ]]; then
  echo "ERROR: probe still present after deletion" >&2
  exit 65
fi
trap - EXIT
echo "ok: $BACKUP_REMOTE takes a write, reads it back, and deletes it"

if rclone about "$BACKUP_REMOTE" >/dev/null 2>&1; then
  echo "quota:"
  rclone about "$BACKUP_REMOTE" | sed 's/^/  /'
else
  echo "quota: the provider does not answer rclone about, which is not an error"
fi

# A dump taken by an older pg_dump cannot always be restored by a newer server, and that failure
# shows up in the drill rather than here. Say it now, while someone is looking.
if [[ -n "${DATABASE_URL:-}" ]] && command -v psql >/dev/null 2>&1 && command -v pg_dump >/dev/null 2>&1; then
  SERVER_MAJOR="$(psql "$DATABASE_URL" -Atc 'show server_version_num' | cut -c1-2)"
  CLIENT_MAJOR="$(pg_dump --version | sed -E 's/.* ([0-9]+)\.[0-9]+.*/\1/')"
  if [[ ! "$SERVER_MAJOR" =~ ^[0-9]+$ || "$SERVER_MAJOR" != "$CLIENT_MAJOR" ]]; then
    echo "ERROR: pg_dump is major $CLIENT_MAJOR and the server is major $SERVER_MAJOR." >&2
    echo "  Install the client that matches the server before trusting the dump." >&2
    exit 66
  fi
  echo "pg_dump: major $CLIENT_MAJOR, same as the server"
elif [[ "${REQUIRE_PG_CHECK:-0}" == 1 ]]; then
  echo "ERROR: PostgreSQL version check required" >&2
  exit 66
else
  echo "pg_dump: skipped, DATABASE_URL or the PostgreSQL client is not set"
fi
