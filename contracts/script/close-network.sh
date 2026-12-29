#!/usr/bin/env bash
# FIRST statement, before ANY assignment: the declarations `load_env_file`
# compares each `.env` name against (see lib/load-env.sh).
# shellcheck disable=SC2046
__lenv_baseline="$(declare -p $(compgen -v) 2>/dev/null)"
#
# close-network.sh — shut one network off from all the others.
#
# When a network (its nodes, its sequencer, or our contracts on it) can't be
# trusted, what it sends can't be trusted either, and neither can a pause sent
# to it. So the closing is made on every OTHER network: each stops taking
# messages and tokens from it, and stops sending there.
#
# On each other network that is two calls, both by the Pauser Safe (the
# guardian), both effective at once:
#   ccipMessenger.closeLane(<chain id>)            messages, both ways
#   vpfiPoolRateGovernor.closeLane(<ccip selector>) VPFI, both ways
# Nothing else on those networks stops. What is on its way is kept by CCIP as
# a failed delivery and can be run again once the lane is open.
#
# This script sends nothing: it prints the calls. The addresses come from
# deployments/<slug>/addresses.json and the CCIP selector from
# script/lib/Deployments.sol, the one list the deploy uses.
#
# Usage:
#   bash contracts/script/close-network.sh <slug>          # the calls to sign
#   bash contracts/script/close-network.sh <slug> --check  # is it closed everywhere
#
# --check needs each other network's <CHAIN>_RPC_URL and also prints the count
# an opening must name. Opening is the owner's (the governance Timelock):
#   ccipMessenger.openLane(<chain id>, <count>)
#   vpfiPoolRateGovernor.openLane(<selector>, <count>, <outbound>, <inbound>)
# See docs/ops/GovernanceRunbook.md, "Shutting one network off".
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONTRACTS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=lib/close-network.sh
source "$SCRIPT_DIR/lib/close-network.sh"

usage() {
  echo "Usage: bash contracts/script/close-network.sh <slug of the network to shut off> [--check]" >&2
  exit 1
}

ATTACKED="" MODE="calldata"
while [ $# -gt 0 ]; do
  case "$1" in
    --check) MODE="check" ;;
    -*) usage ;;
    *) [ -z "$ATTACKED" ] || usage; ATTACKED="$1" ;;
  esac
  shift
done
[ -n "$ATTACKED" ] || usage

if [ "$MODE" = "check" ] && [ -f "$CONTRACTS_DIR/.env" ]; then
  # shellcheck source=lib/load-env.sh
  source "$SCRIPT_DIR/lib/load-env.sh"
  # This only reads, so the signing keys are left out. Not fatal: a network whose RPC is missing is reported as not read.
  load_env_file "$CONTRACTS_DIR/.env" --drop-key-vars || echo "Warning: .env was not loaded." >&2
fi

close_network "$MODE" "$ATTACKED" "$CONTRACTS_DIR/deployments" "$SCRIPT_DIR/lib/Deployments.sol"
