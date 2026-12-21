#!/usr/bin/env bash
# Rotate the secrets the deployment owns.
#
# What this does today: re-encrypts every stored account email from the current
# EMAIL_ENCRYPTION_KEY to EMAIL_ENCRYPTION_KEY_NEW, in one transaction, and revokes every session
# so the old signing key cannot keep anyone signed in. Both are real, and both are verified.
#
# What it does not do, and why it refuses rather than pretending:
#
#   - The OAuth client secret lives in the Google console, not here. Rotating it means updating
#     the console and the env file together; a mismatch breaks sign-in for everyone. Do it by
#     hand, in that order.
#   - The privileged broker secret is held by every paired agent. Rotating it needs a
#     re-handshake the agent already understands, or every device goes offline at once.
#
# Usage:
#   EMAIL_ENCRYPTION_KEY=<current> \
#   EMAIL_ENCRYPTION_KEY_NEW=<new 32 bytes, base64> \
#   DATABASE_URL=... \
#   bash infra/scripts/rotate-keys.sh
#
# Generate a new key with:
#   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
#
# After it succeeds, put the new key in .env as EMAIL_ENCRYPTION_KEY and restart the server. The
# old key stays valid until you do, which is the safe order: nothing breaks while you are halfway.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must be set}"
: "${EMAIL_ENCRYPTION_KEY:?EMAIL_ENCRYPTION_KEY (the current key) must be set}"
: "${EMAIL_ENCRYPTION_KEY_NEW:?EMAIL_ENCRYPTION_KEY_NEW (the new key) must be set}"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

echo "1/2 re-encrypting stored account emails"
(
  cd "$REPO_ROOT"
  pnpm --filter @regency/server exec tsx scripts/rotate-email-key.ts
)

echo "2/2 revoking every session, so the old signing key keeps nobody signed in"
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q \
  -c "update sessions set revoked_at = now() where revoked_at is null"

cat <<'NEXT'
done.

Still to do by hand, in this order:
  1. Put the new key in .env as EMAIL_ENCRYPTION_KEY and restart the server. Until you do, the
     running process holds the old key and reads nothing.
  2. Rotate the OAuth client secret in the Google console, then update .env, then restart.
  3. Rotate the broker secret only alongside an agent re-handshake; otherwise every paired device
     goes offline.
NEXT
