#!/usr/bin/env bash
# launch-list.sh — the deploy wrappers' reads of the launch list (#3824).
#
# The list, `contracts/script/launch/launch-list.json`, is the ONE statement
# of what a chain is meant to carry at launch. The wrappers use it twice:
#   - before anything is broadcast, `require_skip_vpfi_agrees` refuses a run
#     whose `--skip-vpfi` choice disagrees with the list's
#     `platform-token-and-transport` row for the chain, in both directions;
#   - after the last deploy step, `record_launch_list` runs
#     `RecordLaunchList.s.sol` (read-only, nothing broadcast), which writes
#     the chain's `notInstalled` declaration into its addresses.json from the
#     list and the live chain together, and refuses a chain that disagrees.
#
# Sourced by deploy-chain.sh, deploy-testnet.sh and deploy-mainnet.sh.

LAUNCH_LIST_FILE="${LAUNCH_LIST_FILE:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/launch/launch-list.json}"

# launch_list_value <chain id> <production 0|1> <row id>
#   Prints the row's value for the chain: its own `chains.<id>` entry, else
#   its class's (`mainnet` when production, else `testnet`), else
#   `unanswered`. The same resolution as LaunchList.sol. Fails on a row the
#   list does not carry or a value outside on / off / not-installed.
launch_list_value() {
  python3 - "$LAUNCH_LIST_FILE" "$1" "$2" "$3" <<'PY'
import json, sys
path, chain, production, row_id = sys.argv[1], sys.argv[2], sys.argv[3] == "1", sys.argv[4]
doc = json.load(open(path))
if doc.get("schema") != 1:
    sys.exit("launch list: schema is not 1")
for row in doc.get("rows", []):
    if row.get("id") != row_id:
        continue
    launch = row.get("launch", {})
    value = launch.get("chains", {}).get(chain)
    if value is None:
        value = launch.get("mainnet" if production else "testnet")
    if value is None:
        print("unanswered")
        sys.exit(0)
    if value not in ("on", "off", "not-installed"):
        sys.exit(f"launch list: '{value}' is not a launch list value")
    print(value)
    sys.exit(0)
sys.exit(f"launch list: no row {row_id}")
PY
}

# require_skip_vpfi_agrees <chain id> <production 0|1> <skip 0|1> <addresses.json>
#   The platform token and its transport are installed by this run unless
#   `--skip-vpfi` is passed. Refuses:
#     - a run that installs them where the list says `not-installed`;
#     - a `--skip-vpfi` run where the list expects them, unless the chain's
#       artifact already records them (a re-run after the stack landed, which
#       leaves the chain as the list expects).
require_skip_vpfi_agrees() {
  local chain="$1" production="$2" skip="$3" artifact="$4" value
  value=$(launch_list_value "$chain" "$production" platform-token-and-transport) || return 1
  if [ "$value" = "not-installed" ]; then
    if [ "$skip" != "1" ]; then
      echo "Error: the launch list says platform-token-and-transport is not-installed on chain $chain," >&2
      echo "       but this run would deploy the platform token and its transport. Pass --skip-vpfi." >&2
      return 1
    fi
    return 0
  fi
  [ "$skip" = "1" ] || return 0
  if [ -f "$artifact" ] && python3 -c '
import json, sys
a = json.load(open(sys.argv[1]))
token = a.get("vpfiToken") or a.get("vpfiMirror")
reward = a.get("rewardMessenger") or a.get("rewardOApp")
sys.exit(0 if token and reward and a.get("ccipMessenger") else 1)
' "$artifact"; then
    return 0
  fi
  echo "Error: the launch list says platform-token-and-transport is '$value' on chain $chain," >&2
  echo "       but --skip-vpfi would leave it out and the artifact does not record it yet." >&2
  return 1
}

# record_launch_list <rpc url>
#   Writes the chain's `notInstalled` declaration (RecordLaunchList.s.sol,
#   read-only). Needs CHAIN_SLUG in the environment, as every forge script
#   of the wrappers does.
record_launch_list() {
  forge script script/RecordLaunchList.s.sol --rpc-url "$1"
}
