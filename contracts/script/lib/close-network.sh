#!/usr/bin/env bash
# close-network.sh: which calls shut one network off from the others, and
# whether they have landed. Sourced by script/close-network.sh.

# ccip_selector_of <chain id> <Deployments.sol>
#   The selector the deploy uses for that chain. Fails when there is none.
ccip_selector_of() {
  local s
  s=$(sed -nE "s/^[[:space:]]*if \(cid == $1\)[[:space:]]+return ([0-9]+);.*/\1/p" "$2")
  [[ "$s" =~ ^[0-9]+$ ]] || return 1
  echo "$s"
}

# _kind_of <slug>: a testnet only ever has lanes to testnets.
_kind_of() {
  case "$1" in
    *sepolia* | *testnet* | *amoy* | anvil*) echo testnet ;;
    *) echo mainnet ;;
  esac
}

# rpc_var_of <slug>: base-sepolia -> BASE_SEPOLIA_RPC_URL.
rpc_var_of() {
  echo "$(tr 'a-z-' 'A-Z_' <<<"$1")_RPC_URL"
}

# close_network <calldata|check> <attacked slug> <deployments dir> <Deployments.sol>
#   calldata: prints both calls for every other network of the same kind.
#   check:    reads both records there; returns 1 unless every one is closed.
#   Returns 1 when the attacked network's id or selector is unknown, or when
#   no other network carries a messenger: printing nothing must not read as
#   done. A network that lacks one of the two contracts is named.
close_network() {
  local mode="$1" attacked="$2" root="$3" sel_file="$4"
  local file="$root/$attacked/addresses.json" cid selector
  if [ ! -f "$file" ]; then
    echo "Error: no $file. The network is named by its folder under deployments/." >&2
    return 1
  fi
  cid=$(jq -r '.chainId // empty' "$file")
  if ! [[ "$cid" =~ ^[0-9]+$ ]] || ! selector=$(ccip_selector_of "$cid" "$sel_file"); then
    echo "Error: no chain id or CCIP selector known for $attacked." >&2
    return 1
  fi
  echo "Shutting off: $attacked  (chain id $cid, CCIP selector $selector)"
  if [ "$mode" = "calldata" ]; then
    echo "Sign BOTH calls on EVERY network below with its Pauser Safe, in parallel."
    echo "A network with no VPFI lane to $attacked refuses the second call"
    echo "(NonExistentChain): there is nothing to close there, and the first still counts."
  fi
  echo

  local dir slug m g data var rpc bad=0 seen=0
  for dir in "$root"/*/; do
    slug=$(basename "$dir")
    if [ "$slug" = "$attacked" ] || [ ! -f "$dir/addresses.json" ]; then continue; fi
    if [ "$(_kind_of "$slug")" != "$(_kind_of "$attacked")" ]; then continue; fi
    m=$(jq -r '.ccipMessenger // empty' "$dir/addresses.json")
    g=$(jq -r '.vpfiPoolRateGovernor // empty' "$dir/addresses.json")
    echo "── $slug"
    if [ -n "$m" ]; then seen=1; else echo "  (no ccipMessenger recorded: it takes no messages)"; fi
    if [ -z "$g" ]; then echo "  (no vpfiPoolRateGovernor recorded: it has no VPFI lane)"; fi
    if [ "$mode" = "calldata" ]; then
      if [ -n "$m" ]; then
        data=$(cast calldata 'closeLane(uint256)' "$cid") || return 1
        printf '  %-22s to=%s data=%s\n' ccipMessenger "$m" "$data"
      fi
      if [ -n "$g" ]; then
        data=$(cast calldata 'closeLane(uint64)' "$selector") || return 1
        printf '  %-22s to=%s data=%s\n' vpfiPoolRateGovernor "$g" "$data"
      fi
    else
      var=$(rpc_var_of "$slug")
      rpc="${!var:-}"
      if [ -z "$rpc" ]; then
        echo "  ✗ not read: $var is not set"
        bad=1
        continue
      fi
      if [ -n "$m" ]; then _closing_line ccipMessenger "$m" 'laneClosing(uint256)(bool,uint64)' "$cid" "$rpc" || bad=1; fi
      if [ -n "$g" ] && _has_no_token_lane "$g" "$selector" "$rpc"; then
        echo "  ✓ vpfiPoolRateGovernor   its pool has no lane to $attacked"
      elif [ -n "$g" ]; then _closing_line vpfiPoolRateGovernor "$g" 'laneClosing(uint64)(bool,uint64)' "$selector" "$rpc" || bad=1; fi
    fi
  done
  echo
  if [ "$seen" = 0 ]; then
    echo "Error: no other network with a messenger was found under $root." >&2
    return 1
  fi
  if [ "$mode" = "calldata" ]; then
    echo "Then: bash contracts/script/close-network.sh $attacked --check"
  elif [ "$bad" = 0 ]; then
    echo "✓ $attacked is shut off on every other network."
  else
    echo "✗ NOT shut off everywhere: see the lines above." >&2
    return 1
  fi
}

# _has_no_token_lane <governor> <selector> <rpc-url>
#   True only when the pool itself says it has no lane there. An answer that
#   can't be read is not one: the caller then reads the closing and says so.
_has_no_token_lane() {
  local pool lane
  pool=$(cast call "$1" 'pool()(address)' --rpc-url "$3" 2>/dev/null) || return 1
  lane=$(cast call "$pool" 'isSupportedChain(uint64)(bool)' "$2" --rpc-url "$3" 2>/dev/null) || return 1
  [ "$lane" = "false" ]
}

# _closing_line <key> <address> <signature> <argument> <rpc-url>
_closing_line() {
  local answer closed count
  if ! answer=$(cast call "$2" "$3" "$4" --rpc-url "$5" 2>/dev/null); then
    printf '  ✗ %-22s could not be read (%s)\n' "$1" "$2"
    return 1
  fi
  closed=$(sed -n 1p <<<"$answer")
  count=$(sed -n 2p <<<"$answer")
  if [ "$closed" = "true" ]; then
    printf '  ✓ %-22s closed; an opening names count %s\n' "$1" "${count%% *}"
  else
    printf '  ✗ %-22s OPEN (%s)\n' "$1" "$2"
    return 1
  fi
}
