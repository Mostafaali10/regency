#!/usr/bin/env bash
# Rotate the secrets the deployment owns: the OAuth signing key and the privileged broker secret.
#
# Re-encrypting data with a new key is a separate, slower job (the plan allows 90 days for it);
# this script only swaps the keys and restarts the services that read them.
set -euo pipefail

ENV_FILE="${ENV_FILE:-.env}"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "no $ENV_FILE in $(pwd)" >&2
  exit 66
fi

echo "rotating keys in $ENV_FILE"
# TODO(regency): generate the new OAuth signing key and broker secret, write them to $ENV_FILE
# without printing them, restart the server, and re-encrypt stored secrets with the new key.
# Nothing is rotated yet: this script only checks that the env file exists.

echo "done (no key was changed: the rotation steps are not implemented)"
