#!/usr/bin/env bash
# Tests for stop-sale-venue.sh, with a stub `cast`: no chain, seconds.
# The rule they hold: the last venue's stop is never printed without the call
# that stops new loans, and a count that can't be read is treated as the last.
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "${work:?}"' EXIT
mkdir -p "$work/bin" "$work/chain" "$work/d/base-sepolia" "$work/d/empty-sepolia"
cat >"$work/bin/cast" <<'STUB'
#!/usr/bin/env bash
set -u
case "$1" in
  calldata) shift; echo "$*" | tr ' ' '|' ;;
  call)
    case "$3" in
      'getSwapAdapters()(address[])') cat "$CHAIN/list" ;;
      'isSwapAdapterDisabled(address)(bool)') cat "$CHAIN/$4" ;;
      *) echo "unexpected call $3" >&2; exit 9 ;;
    esac ;;
  *) echo "unexpected cast $1" >&2; exit 9 ;;
esac
STUB
chmod +x "$work/bin/cast"
export PATH="$work/bin:$PATH" CHAIN="$work/chain"
echo '{"chainId":84532,"diamond":"0xD1"}' >"$work/d/base-sepolia/addresses.json"
echo '{"chainId":5}' >"$work/d/empty-sepolia/addresses.json"

# shellcheck source=/dev/null
source "$here/close-network.sh"
# shellcheck source=/dev/null
source "$here/stop-sale-venue.sh"

A=0xAaAaaAAAaAaaAaAaAaaAAaAaAAAAAaAaAaAaaAaA
B=0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB
C=0xcccccccccccccccccccccccccccccccccccccccc
fails=0
check() {
  local name="$1"
  shift
  if "$@"; then echo "ok   $name"; else
    echo "FAIL $name"
    fails=$((fails + 1))
  fi
}
has() { grep -qF -- "$2" <<<"$1"; }
hasnt() { ! has "$1" "$2"; }
run() { out=$(stop_sale_venue "$1" "$2" "$work/d" 2>&1); rc=$?; }
STOP="setSwapAdapterDisabled(address,bool)|"
CLOSE='to=0xD1 data=setNetworkClosing(bool)|true'

unset BASE_SEPOLIA_RPC_URL
run base-sepolia "$A"
check "an unread network is not a success" [ $rc = 1 ]
check "its count is said to be unknown" has "$out" UNKNOWN
check "the venue's call is still printed" has "$out" "to=0xD1 data=${STOP}$A|true"
check "with the call that stops new loans" has "$out" "$CLOSE"
run base-sepolia ""
check "a list that was not read is not a success" [ $rc = 1 ]

export BASE_SEPOLIA_RPC_URL=x
echo "[$A, $B]" >"$CHAIN/list"
echo false >"$CHAIN/$A"
echo false >"$CHAIN/$B"
run base-sepolia ""
check "the list succeeds" [ $rc = 0 ]
check "it names each venue and its state" has "$out" "$B on"
check "and prints no call" hasnt "$out" "data="

echo false >"$CHAIN/${A,,}"
run base-sepolia "${A,,}"
check "a stop with another on succeeds" [ $rc = 0 ]
check "it says how many are left" has "$out" "Venues left on after this stop: 1"
check "it prints the stop" has "$out" "${STOP}${A,,}|true"
check "and only the stop" hasnt "$out" setNetworkClosing

echo true >"$CHAIN/$B"
run base-sepolia "$A"
check "the last venue that is on counts as the last" has "$out" "Venues left on after this stop: 0"
check "its stop comes with the stop of new loans" has "$out" "$CLOSE"
run base-sepolia "$B"
check "a venue already off is said to be" has "$out" "already off"
check "and the other one still counts" has "$out" "Venues left on after this stop: 1"

run base-sepolia "$C"
check "an unregistered venue is refused" [ $rc = 1 ]
check "without a call" hasnt "$out" "data="
run base-sepolia 0x12
check "a short address is refused" [ $rc = 1 ]

echo "no answer" >"$CHAIN/$B"
run base-sepolia "$A"
check "one unread venue makes the count unknown" has "$out" UNKNOWN
echo '' >"$CHAIN/list"
run base-sepolia "$A"
check "an empty answer is not an empty list" has "$out" UNKNOWN
echo '[]' >"$CHAIN/list"
run base-sepolia ""
check "no venues registered is said" has "$out" "none registered"

run nowhere "$A"
check "an unknown network is refused" [ $rc = 1 ]
run empty-sepolia "$A"
check "a network without a Diamond is refused" [ $rc = 1 ]

echo
if [ "$fails" = 0 ]; then echo "stop-sale-venue: all checks passed"; else
  echo "stop-sale-venue: $fails FAILED"
  exit 1
fi
