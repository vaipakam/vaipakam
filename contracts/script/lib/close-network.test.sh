#!/usr/bin/env bash
# Tests for close-network.sh, with a stub `cast`: no chain, seconds.
# The rule they hold: every other network of the same kind is named, and one
# that is open, or can't be read, is never reported as closed.
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin" "$work/chain" "$work/d"
cat >"$work/bin/cast" <<'STUB'
#!/usr/bin/env bash
set -u
case "$1" in
  calldata) shift; echo "$*" | tr ' ' '|' ;;
  call)
    case "$3" in
      'pool()(address)') echo 0xPool ;;
      'isSupportedChain(uint64)(bool)') cat "$CHAIN/lane" ;;
      laneClosing*) cat "$CHAIN/$2.$4" ;;
      *) echo "unexpected call $3" >&2; exit 9 ;;
    esac ;;
  *) echo "unexpected cast $1" >&2; exit 9 ;;
esac
STUB
chmod +x "$work/bin/cast"
export PATH="$work/bin:$PATH" CHAIN="$work/chain"
net() { mkdir -p "$work/d/$1"; echo "$2" >"$work/d/$1/addresses.json"; }
net base-sepolia '{"chainId":84532,"ccipMessenger":"0xM1","vpfiPoolRateGovernor":"0xG1"}'
net sepolia '{"chainId":11155111,"ccipMessenger":"0xM2","vpfiPoolRateGovernor":"0xG2"}'
net bnb-testnet '{"chainId":97,"ccipMessenger":"0xM3"}'
net base '{"chainId":8453,"ccipMessenger":"0xM4","vpfiPoolRateGovernor":"0xG4"}'
net odd-sepolia '{"chainId":5}'
unset SEPOLIA_RPC_URL BNB_TESTNET_RPC_URL ODD_SEPOLIA_RPC_URL

# shellcheck source=/dev/null
source "$here/close-network.sh"
sel="$here/Deployments.sol"
SEL_BASE_SEPOLIA=10344971235874465080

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

out=$(close_network calldata base-sepolia "$work/d" "$sel" 2>&1)
check "calldata succeeds" [ $? = 0 ]
check "the messenger call names the chain id" has "$out" 'to=0xM2 data=closeLane(uint256)|84532'
check "the token lane call names the selector" has "$out" "to=0xG2 data=closeLane(uint64)|$SEL_BASE_SEPOLIA"
check "every other network is named" has "$out" 'to=0xM3 data=closeLane(uint256)|84532'
check "a missing contract is said" has "$out" "no vpfiPoolRateGovernor recorded"
check "no call goes to the network itself" hasnt "$out" 0xM1
check "nor to a mainnet" hasnt "$out" 0xM4

out=$(close_network calldata nowhere "$work/d" "$sel" 2>&1)
check "an unknown network is refused" [ $? = 1 ]
out=$(close_network calldata odd-sepolia "$work/d" "$sel" 2>&1)
check "a network without a selector is refused" [ $? = 1 ]
out=$(close_network calldata base "$work/d" "$sel" 2>&1)
check "no other network to close on is refused" [ $? = 1 ]

export SEPOLIA_RPC_URL=x BNB_TESTNET_RPC_URL=x ODD_SEPOLIA_RPC_URL=x
echo true >"$CHAIN/lane"
printf 'true\n3\n' >"$CHAIN/0xM2.84532"
printf 'true\n1\n' >"$CHAIN/0xM3.84532"
printf 'true\n2\n' >"$CHAIN/0xG2.$SEL_BASE_SEPOLIA"
out=$(close_network check base-sepolia "$work/d" "$sel" 2>&1)
check "closed everywhere passes" [ $? = 0 ]
check "and gives the count an opening names" has "$out" "an opening names count 3"

printf 'false\n0\n' >"$CHAIN/0xG2.$SEL_BASE_SEPOLIA"
out=$(close_network check base-sepolia "$work/d" "$sel" 2>&1)
check "one open lane fails" [ $? = 1 ]
echo false >"$CHAIN/lane"
out=$(close_network check base-sepolia "$work/d" "$sel" 2>&1)
check "a pool with no lane there has nothing to close" [ $? = 0 ]
echo true >"$CHAIN/lane"
printf 'true\n2\n' >"$CHAIN/0xG2.$SEL_BASE_SEPOLIA"
rm "$CHAIN/0xM3.84532"
out=$(close_network check base-sepolia "$work/d" "$sel" 2>&1)
check "an unread answer fails" [ $? = 1 ]
printf 'true\n1\n' >"$CHAIN/0xM3.84532"
unset BNB_TESTNET_RPC_URL
out=$(close_network check base-sepolia "$work/d" "$sel" 2>&1)
check "a missing RPC fails" [ $? = 1 ]

[ "$fails" = 0 ] || { echo "$fails failed"; exit 1; }
echo "all passed"
