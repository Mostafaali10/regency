#!/usr/bin/env bash
# Rotate the secrets the deployment owns.
#
# NOT IMPLEMENTED. This script exists so the gap has a name and a failure code instead of a
# comment: run it and it exits non-zero, because a rotation that prints "done" while changing
# nothing is worse than one that refuses.
#
# What a real rotation has to do, in this order, and why the order matters:
#
#   1. EMAIL_ENCRYPTION_KEY. Every accounts.email value is ciphertext under the current key
#      (lib/field-crypto.ts). A new key without a re-encryption pass makes every stored address
#      unreadable, so the new key and the migration that re-encrypts must land together, inside
#      one transaction, with the old key kept until the pass is verified. The plan allows 90 days
#      for this, and it is the reason this is a job and not a shell line.
#   2. SESSION_SECRET. Rotating it invalidates every live session, which is a deliberate,
#      user-visible effect: everyone signs in again. It must be announced, not slipped in.
#   3. The privileged broker secret. The paired agent holds the current one, so rotation needs a
#      re-handshake path that the agent already understands, or every device goes offline.
#   4. The OAuth client secret lives in the Google console, not here: rotating it means updating
#      the console and the env file together, and a mismatch breaks sign-in for everyone.
#
# Until that exists, changing a key by hand means stopping the stack, editing .env, and knowing
# exactly what each one breaks.
set -euo pipefail

echo "rotate-keys.sh does not rotate anything yet." >&2
echo "Read the header of this script: each key has a different blast radius, and the email key" >&2
echo "needs a re-encryption migration in the same change. Refusing instead of reporting success." >&2
exit 69
