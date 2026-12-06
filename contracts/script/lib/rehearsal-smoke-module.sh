#!/usr/bin/env bash
# rehearsal-smoke-module.sh URL MODULE — one staged positive-flow module on
# one fork of a deploy rehearsal (#3896, the smoke stage of script/rehearse.sh).
#
# Enters rehearsal mode on the fork (loopback, marker, scratch root; every key
# variable pinned to zero), then gives the four test actors the keys the
# driver made for the run (SMOKE_<ACTOR>_PRIVATE_KEY) and runs the module's
# stages with positive-flows/run-staged.sh. The deployer and the admin carry
# no key: the flows sign as them through Signers, as the impersonated
# addresses, and the sourced forge wrapper unlocks a broadcasting script.
# RH_STAGED_RUNNER replaces the runner (tests).
set -euo pipefail
url="${1:?usage: rehearsal-smoke-module.sh <fork-url> <module>}"
module="${2:?usage: rehearsal-smoke-module.sh <fork-url> <module>}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
contracts="$(cd "$here/../.." && pwd)"
# Exported before the source: the runner sources rehearsal.sh again, and its
# forge wrapper unlocks a broadcast only when REHEARSE=1 reaches it.
export REHEARSE=1
# shellcheck source=rehearsal.sh
source "$here/rehearsal.sh"
rehearsal_enter "$url" "$contracts" "${RH_ENV_FILE:-$contracts/.env}"
for a in LENDER BORROWER NEW_LENDER NEW_BORROWER; do
  k="SMOKE_${a}_PRIVATE_KEY"
  [ -n "${!k:-}" ] || { echo "rehearsal-smoke-module.sh: $k is not set; the driver makes the actors' keys" >&2; exit 2; }
  export "${a}_PRIVATE_KEY=${!k}"
  export "${a}_ADDRESS=$(cast wallet address --private-key "${!k}")"
done
export RPC_URL="$url"
cd "$contracts"
exec bash "${RH_STAGED_RUNNER:-$contracts/script/positive-flows/run-staged.sh}" "$module"
