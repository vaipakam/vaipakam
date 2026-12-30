#!/usr/bin/env bash
# stop-sale-venue.sh: the venues of one network, and the call that stops one.
# Sourced by script/stop-sale-venue.sh, after close-network.sh (rpc_var_of).

# _venues_of <diamond> <rpc-url>
#   One line per registered venue, in the order sales try them:
#   "<address> on" or "<address> off". Fails when any part can't be read: a
#   short list would count wrong.
_venues_of() {
  local list a off
  list=$(cast call "$1" 'getSwapAdapters()(address[])' --rpc-url "$2" 2>/dev/null) || return 1
  [[ "$list" == \[*\] ]] || return 1
  for a in $(tr -d '[],' <<<"$list"); do
    off=$(cast call "$1" 'isSwapAdapterDisabled(address)(bool)' "$a" --rpc-url "$2" 2>/dev/null) || return 1
    case "$off" in
      true) echo "$a off" ;;
      false) echo "$a on" ;;
      *) return 1 ;;
    esac
  done
}

# stop_sale_venue <slug> <adapter or empty> <deployments dir>
#   Lists the venues; with an adapter, says how many would be left on and
#   prints the call. Returns 1 when that count is not known, though the call
#   is still printed, because an incident may include the RPC.
stop_sale_venue() {
  local slug="$1" adapter="$2" root="$3"
  local file="$root/$slug/addresses.json" diamond var rpc venues read=1
  if [ ! -f "$file" ]; then
    echo "Error: no $file. The network is named by its folder under deployments/." >&2
    return 1
  fi
  diamond=$(jq -r '.diamond // empty' "$file")
  if [ -z "$diamond" ]; then
    echo "Error: no Diamond is recorded for $slug." >&2
    return 1
  fi
  if [ -n "$adapter" ] && ! [[ "$adapter" =~ ^0x[0-9a-fA-F]{40}$ ]]; then
    echo "Error: the venue is named by its adapter's full address." >&2
    return 1
  fi
  var=$(rpc_var_of "$slug")
  rpc="${!var:-}"
  if [ -z "$rpc" ]; then
    echo "✗ venues not read: $var is not set"
    read=0
  elif ! venues=$(_venues_of "$diamond" "$rpc"); then
    echo "✗ venues not read: $slug did not answer"
    read=0
  else
    echo "Sale venues on $slug, in the order sales try them:"
    if [ -n "$venues" ]; then sed 's/^/  /' <<<"$venues"; else echo "  none registered"; fi
  fi
  if [ -z "$adapter" ]; then
    [ "$read" = 1 ]
    return
  fi

  local a state found="" left=0 data
  if [ "$read" = 1 ]; then
    while read -r a state; do
      [ -n "$a" ] || continue
      if [ "${a,,}" = "${adapter,,}" ]; then
        found="$state"
      elif [ "$state" = on ]; then
        left=$((left + 1))
      fi
    done <<<"$venues"
    echo
    if [ -z "$found" ]; then
      echo "Error: $adapter is not a registered venue of $slug." >&2
      return 1
    fi
    if [ "$found" = off ]; then
      echo "$adapter is already off. A repeat is accepted and counts as a new stop,"
      echo "so a restart waiting for the earlier one no longer applies."
    fi
    echo "Venues left on after this stop: $left"
  else
    echo
    echo "How many venues would be left is UNKNOWN: treat this as the last one."
  fi

  data=$(cast calldata 'setSwapAdapterDisabled(address,bool)' "$adapter" true) || return 1
  echo
  if [ "$left" -gt 0 ]; then
    echo "Sign with the pause wallet:"
    printf '  %-22s to=%s data=%s\n' "stop the venue" "$diamond" "$data"
  else
    echo "With no venue on, no collateral can be sold: liquidations and sales of"
    echo "overdue loans are refused. Decide in one step with it either the platform"
    echo "pause (pause-all-chains.sh) or at least no new loans. Sign BOTH with the"
    echo "pause wallet, the first one first:"
    local closing
    closing=$(cast calldata 'setNetworkClosing(bool)' true) || return 1
    printf '  %-22s to=%s data=%s\n' "stop new loans" "$diamond" "$closing"
    printf '  %-22s to=%s data=%s\n' "stop the venue" "$diamond" "$data"
  fi
  [ "$read" = 1 ]
}
