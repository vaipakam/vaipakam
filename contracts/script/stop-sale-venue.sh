#!/usr/bin/env bash
# FIRST statement, before ANY assignment: the declarations `load_env_file`
# compares each `.env` name against (see lib/load-env.sh).
# shellcheck disable=SC2046
__lenv_baseline="$(declare -p $(compgen -v) 2>/dev/null)"
#
# stop-sale-venue.sh — stop one sale venue on one network.
#
# A sale of collateral tries the registered venues that are on, in order. A
# venue that can't be trusted is stopped with one call by the pause wallet,
# effective at once. With none left, no collateral can be sold at all, so the
# last venue's stop belongs in one decision with stopping new loans: this
# script says how many would be left and then prints both calls.
#
# It sends nothing. The Diamond's address comes from
# deployments/<slug>/addresses.json, the rest from the chain (<CHAIN>_RPC_URL).
#
# Usage:
#   bash contracts/script/stop-sale-venue.sh <slug>            # the venues
#   bash contracts/script/stop-sale-venue.sh <slug> <adapter>  # the call to sign
#
# See docs/ops/IncidentRunbook.md, "Stopping a sale venue".
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONTRACTS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=lib/close-network.sh
source "$SCRIPT_DIR/lib/close-network.sh" # rpc_var_of
# shellcheck source=lib/stop-sale-venue.sh
source "$SCRIPT_DIR/lib/stop-sale-venue.sh"

if [ $# -lt 1 ] || [ $# -gt 2 ] || [[ "$1" == -* ]]; then
  echo "Usage: bash contracts/script/stop-sale-venue.sh <network folder name> [adapter address]" >&2
  exit 1
fi

if [ -f "$CONTRACTS_DIR/.env" ]; then
  # shellcheck source=lib/load-env.sh
  source "$SCRIPT_DIR/lib/load-env.sh"
  # This only reads, so the signing keys are left out. Not fatal: a network that can't be read is said to be unread.
  load_env_file "$CONTRACTS_DIR/.env" --drop-key-vars || echo "Warning: .env was not loaded." >&2
fi

stop_sale_venue "$1" "${2:-}" "$CONTRACTS_DIR/deployments"
