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
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
contracts="$(cd "$SCRIPT_DIR/.." && pwd)"
# Exported before the source: the runner sources rehearsal.sh again, and its
# forge wrapper unlocks a broadcast only when REHEARSE=1 reaches it.
export REHEARSE=1
# The run's actor keys are read BEFORE rehearsal_enter, which pins every
# variable ending in PRIVATE_KEY to zero (theirs included), and given to the
# actors after it.
actors=(LENDER BORROWER NEW_LENDER NEW_BORROWER)
declare -A actor_key=()
for a in "${actors[@]}"; do
  k="SMOKE_${a}_PRIVATE_KEY"
  [ -n "${!k:-}" ] || { echo "rehearsal-smoke-module.sh: $k is not set; the driver makes the actors' keys" >&2; exit 2; }
  actor_key[$a]="${!k}"
done
# shellcheck source=rehearsal.sh
source "$SCRIPT_DIR/lib/rehearsal.sh"
rehearsal_enter "$url" "$contracts" "${RH_ENV_FILE:-$contracts/.env}"
# The sourced forge wrapper broadcasts with --unlocked, and forge then sends
# EVERY transaction unsigned, the ones a flow broadcasts with an actor's key
# included. So the fork impersonates the actors as it does the roles; their
# keys still sign what a flow signs off chain (a permit, an offer).
for a in "${actors[@]}"; do
  addr="$(cast wallet address --private-key "${actor_key[$a]}")"
  export "${a}_PRIVATE_KEY=${actor_key[$a]}"
  export "${a}_ADDRESS=$addr"
  cast rpc --rpc-url "$url" anvil_impersonateAccount "$addr" >/dev/null
done
# The roles again: the off-chain stage before this one stops impersonating the
# admin when it has granted the bots their roles, and the flows' fixture signs
# as the deployer and the admin. Impersonating an address twice is a no-op.
for v in DEPLOYER_ADDRESS ADMIN_ADDRESS TREASURY_ADDRESS VPFI_SOURCE_ADDRESS MOCK_OWNER_ADDRESS; do
  [ -n "${!v:-}" ] || continue
  cast rpc --rpc-url "$url" anvil_impersonateAccount "${!v}" >/dev/null
done
export RPC_URL="$url"
cd "$contracts"
exec bash "${RH_STAGED_RUNNER:-$contracts/script/positive-flows/run-staged.sh}" "$module"
