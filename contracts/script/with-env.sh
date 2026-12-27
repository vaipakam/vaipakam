#!/usr/bin/env bash
# FIRST statement, before ANY assignment: the declarations `load_env_file`
# compares each `.env` name against (see lib/load-env.sh and deploy-chain.sh).
# shellcheck disable=SC2046
__lenv_baseline="$(declare -p $(compgen -v) 2>/dev/null)"
#
# with-env.sh — run a hand-typed command with contracts/.env loaded AS DATA,
# and with --network also that set of networks' committed settings.
#
# #1939. The runbooks used to say `set -a; source .env; set +a` before a
# credential-bearing forge run. `source` EXECUTES the file in the operator's
# shell, and anything it exports (`BASH_ENV`, `NODE_OPTIONS`, …) runs again in
# every child that carries the deploy keys. The deploy wrappers stopped doing
# that in #1938; this gives a typed command the same reader, `load_env_file`
# (lib/load-env.sh): plain `NAME=value` lines only, nothing expanded, the
# startup-hook and request-redirect names refused, and nothing exported unless
# the whole file parses.
#
# USAGE (from contracts/)
#   bash script/with-env.sh [--network testnet|mainnet] 'COMMANDS'
#       Runs COMMANDS in bash with the settings exported. Single-quote them, so
#       `$NAME` is expanded by that bash, after the load, not by your shell
#       before it.
#       Several commands go in the one quoted argument, separated by `&&`
#       or newlines.
#       `.env` holds secrets only. A command that needs a role address or any
#       other setting names its networks with --network, which loads
#       deployments/<testnets|mainnets>.settings.env first (lib/deploy-env.sh).
#
# There is deliberately NO interactive mode. An interactive bash runs prompt
# hooks (`PROMPT_COMMAND`, `PS0`, `PS1` command substitutions, …) taken from
# its environment, so a shell opened over the loaded settings would execute
# whatever such a line in `.env` says. A denylist of those names can never be
# shown complete; one non-interactive `bash -c` has none of them to run.
#
# A refused file stops here with a line number and no content, and nothing
# runs.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONTRACTS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

NETWORK_SET=""
if [ "${1:-}" = "--network" ]; then
  case "${2:-}" in
    testnet | mainnet) NETWORK_SET="$2" ;;
    *) echo "Error: --network is testnet or mainnet" >&2; exit 2 ;;
  esac
  shift 2
fi
if [ "$#" -ne 1 ]; then
  echo "Usage: bash script/with-env.sh [--network testnet|mainnet] 'COMMANDS'  (one single-quoted argument)" >&2
  exit 2
fi

# shellcheck source=lib/load-env.sh
source "$SCRIPT_DIR/lib/load-env.sh"
# shellcheck source=lib/deploy-env.sh
source "$SCRIPT_DIR/lib/deploy-env.sh"
if [ -n "$NETWORK_SET" ]; then
  if ! load_deploy_env "$(deploy_settings_file "$NETWORK_SET")" "$(deploy_secrets_file "$CONTRACTS_DIR/.env")"; then
    echo "The settings and contracts/.env were NOT loaded (see the error above); nothing was run." >&2
    exit 1
  fi
elif ! load_env_file "$CONTRACTS_DIR/.env"; then
  echo "contracts/.env was NOT loaded (see the error above); nothing was run." >&2
  exit 1
fi
unset __lenv_baseline

exec bash -c "$1"
