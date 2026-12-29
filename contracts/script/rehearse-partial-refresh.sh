#!/usr/bin/env bash
#
# rehearse-partial-refresh.sh — #1649 upgrade rehearsal on a local chain.
#
# WHY THIS EXISTS
#
# #1503 gave both lender-exit sale paths a cross-facet call to
# `saleAdmission` (on `RiskPreviewFacet` then, `SaleAdmissionFacet` since
# #3843). The two CURATED partial-refresh scripts
# each reinstall facets that make that call:
#
#   RedeployFacets      -> EarlyWithdrawalFacet       (listing creation;
#                          completion on EarlyWithdrawalSettleFacet since #3902)
#                       -> EarlyWithdrawalDirectFacet (the direct sale)
#   ReplaceStaleFacets  -> OfferAcceptFacet           (the binding listing accept)
#
# Three hosts, not two, since #1780 split the direct route into its own facet.
# RedeployFacets reinstalls BOTH halves of that pair for the reason its own
# header gives: refreshing one alone leaves the other running pre-split code.
#
# Run either against an existing Diamond that predates #1503 and, before the
# fix, you got the worst outcome available: the new sale bytecode live, calling
# a selector nothing routes, so every sale reverted `FunctionDoesNotExist`
# through the Diamond fallback. A `forge build` cannot see this — the call is
# assembled from a selector at runtime — which is exactly why the fix is
# rehearsed against a real chain rather than signed off on a clean compile.
#
# `test/deploy/PartialRefreshRoutingTest` pins the same property inside
# `forge test` and is the CI gate. This script is the belt to that suspenders:
# it exercises the scripts the way an operator actually invokes them —
# `forge script --broadcast` against a live node, reading the Diamond address
# from `deployments/anvil/addresses.json`, with real transactions and real
# nonces — and then drives an actual sale to completion.
#
# WHAT IT DOES
#
#   1. Fresh anvil (chain-id 31337) + full `anvil-bootstrap.sh` playground.
#   2. Reduces that Diamond to the pre-#1503 shape by REMOVING `saleAdmission`.
#   3. Asserts the break: the script's mapped sale scenario must fail there,
#      and the failure
#      must be the routing one. Without this step the rehearsal could "pass"
#      against a fixture that was never broken.
#   4. Runs the refresh script under test with `--broadcast`.
#   5. Asserts every `RiskPreviewFacet` selector routes, and all to ONE host,
#      and the same for `SaleAdmissionFacet` (the sale reads) and
#      `IntentPreviewFacet` (the standing-intent preview), both #3843 —
#      a partition bug that split them across old and new addresses would leave
#      the Diamond routed but running two builds of the same facet.
#   6. Drives that same scenario with `--broadcast`: a real sale refused under its
#      floor, then the SAME sale settling once the price recovers.
#
# USAGE
#
#   bash contracts/script/rehearse-partial-refresh.sh                  # both scripts
#   bash contracts/script/rehearse-partial-refresh.sh RedeployFacets   # just one
#
# Each script gets its own fresh anvil, because step 2 mutates the Diamond and
# step 4 spends nonces; sharing one chain between two refresh runs would test
# the second against a Diamond the first already fixed.
#
# The keys below are Foundry's default mnemonic accounts — public knowledge,
# never usable on a real network. This script refuses any chain but 31337.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONTRACTS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$CONTRACTS_DIR"

RPC="${ANVIL_RPC_URL:-http://localhost:8545}"
WORKDIR="$(mktemp -d)"
trap 'rm -rf "$WORKDIR"; [ -n "${ANVIL_PID:-}" ] && kill "$ANVIL_PID" 2>/dev/null || true' EXIT

# Anvil's standard prefunded accounts.
DEPLOYER_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
ADMIN_KEY=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d
ADMIN_ADDR=0x70997970C51812dc3A010C7d01b50e0d17dc79C8

# `saleAdmission(uint256)`. Hard-coded rather than derived so a rename shows up
# here as a loud failure instead of silently rehearsing a selector that is no
# longer the one the sale paths call.
SALE_ADMISSION_SEL=0x2c87c1a3

# The full RiskPreviewFacet surface, in `FacetSelectors.riskPreview()` order.
# `RedeploySelectorParityTest` pins that list against the compiled ABI, so this
# is the same set the refresh scripts cut.
RISK_PREVIEW_SELECTORS=(
  0x52138660  # previewOfferAcceptBlock
  0x5744d07f  # assertMatchAllowed
  0x7b198f9a  # previewMatchRiskBlock
  0x012c433a  # assertObligationTransferAllowed
  0x978e1471  # acceptMidTierAckPair
  0x314efc12  # previewCreatorBlock
  0x4e69fd7d  # previewSignedOfferRiskBlocks (#3577)
  0xa81cd082  # initRiskBounds (#3326; moved from OfferPreviewFacet in #3328)
)

# The full SaleAdmissionFacet surface, in `FacetSelectors.saleAdmission()`
# order: the three sale reads #3843 split off RiskPreviewFacet, and the
# listed-loan read the accept preview asks. Pinned the same
# way by `RedeploySelectorParityTest`.
SALE_ADMISSION_SELECTORS=(
  0x2c87c1a3  # saleAdmission
  0xda39c1e5  # quoteSellerBounds       (#1503 item 4)
  0x1a3370e0  # getSaleListingBounds    (#2672)
  0x101af8af  # previewListedLoan       (#4537)
  0x6be009dd  # saleFees                (#4525)
)

# The full IntentPreviewFacet surface, in `FacetSelectors.intentPreview()`
# order: the standing-intent preview #3843 split off RiskPreviewFacet. Pinned
# the same way by `RedeploySelectorParityTest`.
INTENT_PREVIEW_SELECTORS=(
  0x51e43cd9  # previewIntent  (#3626: gained the intent slot; was 0x1835a83c, before #2459 r4 0xa7aaae7f)
)

# KNOWN FAILURE — ReplaceStaleFacets still fails at step 6, and the failure is
# REAL, not a flaw in this script. Do not "fix" it by pointing the rehearsal
# back at PF-230-floor — that is precisely the blind spot that hid the defect
# (Codex #1635 r5).
#
# The DIAGNOSIS first recorded here was wrong on every substantive point, and
# the corrected one matters because it changes who should pick this up:
#
#   - The revert is `ERC20InsufficientAllowance` (0xfb8f41b2), NOT
#     `ERC721InsufficientApproval` (0x177e802f). The original trace's revert
#     data carries three words, which the ERC-721 error cannot encode. The
#     failing call is an ERC-20 `transferFrom` whose third argument is an
#     AMOUNT, not a tokenId — the lender position never moves by transfer at
#     all (`LibLoan.migrateLenderPosition` burns and re-mints it).
#   - It is NOT caused by the refresh. It reproduces on a plain
#     `anvil-bootstrap.sh` chain with no refresh applied.
#   - The defect is that sale completion settles accrued interest by pulling
#     from the SELLER's wallet on allowance (T-037's direct-from-payer
#     pattern). That assumes the payer is the transaction's caller, which is
#     true on the direct sale and false on the resting-listing accept, where
#     the BUYER is the caller. It is masked whenever accrued interest is zero,
#     which is every same-timestamp simulation and in-process test.
#
# So PF-230-floor surviving a refresh and PF-231 not is about WHO CALLS, not
# about which facet was reinstalled. Tracked as #1659, retitled accordingly,
# with the corrected trace.
fail() { echo "REHEARSAL FAILED: $*" >&2; exit 1; }
step() { echo; echo "--- $*"; }

# The scenario-driver env. ONLY_SCENARIO runs the one sale scenario, on its
# module's own fixture, so each step drives exactly the path under test. The ids
# are the positive-flow ids of `script/positive-flows/` (#848); this script's
# history and the issues it cites call PF-230-floor "N25" and PF-231 "N26".
#
# WHICH scenario is chosen per refresh script, and that is load-bearing (Codex
# #1635 r5). Each script reinstalls a DIFFERENT guarded sale path, and a
# scenario that does not traverse the path a given script refreshes would stay
# green with that script's guard broken or dropped:
#
#   RedeployFacets     -> EarlyWithdrawalDirectFacet -> PF-230-floor
#                         (direct sellLoanViaBuyOffer)
#   ReplaceStaleFacets -> OfferAcceptFacet           -> PF-231
#                         (resting-listing accept)
#
# Rehearsing ReplaceStaleFacets against PF-230-floor was exactly that mistake:
# PF-230-floor's only acceptOffer call originates an ordinary loan and never
# reaches the sale branch.
#
# Since #1780 the direct sale PF-230-floor drives lives in
# `EarlyWithdrawalDirectFacet`, not `EarlyWithdrawalFacet` — named precisely
# here because this mapping's whole job is to say which scenario proves which
# script's guard, and looking for `sellLoanViaBuyOffer` in the facet this line
# used to name would come back empty. RedeployFacets reinstalls both halves,
# so the pairing still holds.
#
# The module that carries both sale scenarios. `--disable-block-gas-limit`:
# a forge script's whole run is one simulated frame, capped at the block gas
# limit without it (see script/PositiveFlows.s.sol).
FLOW_SCRIPT=script/positive-flows/PositiveFlowsAdvancedCredit.s.sol
FLOW_SCRIPT_NAME=PositiveFlowsAdvancedCredit.s.sol
FLOW_MODULE=PositiveFlowsAdvancedCredit
# A staged run that stopped leaves its record; a fresh chain starts without it.
FLOW_RECORD=deployments/anvil/positive-flows-staged-$FLOW_MODULE.json
export DEPLOYER_PRIVATE_KEY="$DEPLOYER_KEY"
export ADMIN_PRIVATE_KEY="$ADMIN_KEY"
export ADMIN_ADDRESS="$ADMIN_ADDR"
export LENDER_PRIVATE_KEY=0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a
export LENDER_ADDRESS=0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC
export BORROWER_PRIVATE_KEY=0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6
export BORROWER_ADDRESS=0x90F79bf6EB2c4f870365E785982E1f101E93b906
export NEW_LENDER_PRIVATE_KEY=0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a
export NEW_LENDER_ADDRESS=0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65
export NEW_BORROWER_PRIVATE_KEY=0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba
export NEW_BORROWER_ADDRESS=0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc

start_anvil() {
  pkill -f 'anvil --chain-id 31337' 2>/dev/null || true
  # Give the OS a moment to release the port before rebinding it.
  until ! curl -s -X POST -H 'Content-Type: application/json' \
        -d '{"jsonrpc":"2.0","method":"eth_chainId","id":1}' "$RPC" >/dev/null 2>&1; do
    sleep 1
  done
  anvil --chain-id 31337 --silent > "$WORKDIR/anvil.log" 2>&1 &
  ANVIL_PID=$!
  until curl -s -X POST -H 'Content-Type: application/json' \
        -d '{"jsonrpc":"2.0","method":"eth_chainId","id":1}' "$RPC" >/dev/null 2>&1; do
    sleep 1
  done
  local chain
  chain=$(cast chain-id --rpc-url "$RPC")
  [ "$chain" = "31337" ] || fail "expected chain-id 31337, got $chain"
}

# Every selector of one facet routed, and all to the same host.
# Usage: assert_one_host <diamond> <facet label> <selector>...
assert_one_host() {
  local diamond="$1" label="$2" host="" addr
  shift 2
  for sel in "$@"; do
    addr=$(cast call "$diamond" "facetAddress(bytes4)(address)" "$sel" --rpc-url "$RPC")
    [ "$addr" != "0x0000000000000000000000000000000000000000" ] \
      || fail "$sel unrouted after refresh"
    if [ -z "$host" ]; then
      host="$addr"
    elif [ "$addr" != "$host" ]; then
      fail "$label split across hosts: $sel -> $addr, expected $host"
    fi
  done
  echo "    $label: all $# selectors -> $host"
}

# Every RiskPreviewFacet selector routed to one host, and the same for the two
# facets #3843 split off it, SaleAdmissionFacet and IntentPreviewFacet.
assert_risk_preview_routed() {
  assert_one_host "$1" RiskPreviewFacet "${RISK_PREVIEW_SELECTORS[@]}"
  assert_one_host "$1" SaleAdmissionFacet "${SALE_ADMISSION_SELECTORS[@]}"
  assert_one_host "$1" IntentPreviewFacet "${INTENT_PREVIEW_SELECTORS[@]}"
}

# Which scenario exercises the sale path each script refreshes.
scenario_for() {
  case "$1" in
    RedeployFacets) echo PF-230-floor ;;
    ReplaceStaleFacets) echo PF-231 ;;
    *) fail "no sale scenario mapped for $1 - add one rather than reusing another script's" ;;
  esac
}

rehearse() {
  local refresh_script="$1"
  local scen
  scen="$(scenario_for "$refresh_script")"
  echo
  echo "================================================================"
  echo "  Rehearsing: $refresh_script"
  echo "================================================================"

  step "1/6  fresh anvil + bootstrap"
  start_anvil
  # forge's per-script broadcast cache keys on chain id, so a previous run's
  # nonces would be replayed against this brand-new chain.
  rm -rf "broadcast/$refresh_script.s.sol/31337" \
         "cache/$refresh_script.s.sol/31337" \
         "broadcast/$FLOW_SCRIPT_NAME/31337" \
         "cache/$FLOW_SCRIPT_NAME/31337" \
         "$FLOW_RECORD"
  bash script/anvil-bootstrap.sh > "$WORKDIR/bootstrap.log" 2>&1 \
    || { tail -30 "$WORKDIR/bootstrap.log"; fail "anvil-bootstrap failed"; }

  local diamond
  diamond=$(jq -r .diamond deployments/anvil/addresses.json)
  [ -n "$diamond" ] && [ "$diamond" != "null" ] || fail "no diamond in addresses.json"
  echo "    diamond: $diamond"

  step "2/6  reduce to the pre-#1503 shape (remove saleAdmission)"
  # Post-handover the Diamond owner is the ADMIN account, not the deployer.
  cast send "$diamond" "diamondCut((address,uint8,bytes4[])[],address,bytes)" \
    "[(0x0000000000000000000000000000000000000000,2,[$SALE_ADMISSION_SEL])]" \
    0x0000000000000000000000000000000000000000 0x \
    --private-key "$ADMIN_KEY" --rpc-url "$RPC" > /dev/null
  local routed
  routed=$(cast call "$diamond" "facetAddress(bytes4)(address)" \
    "$SALE_ADMISSION_SEL" --rpc-url "$RPC")
  [ "$routed" = "0x0000000000000000000000000000000000000000" ] \
    || fail "saleAdmission still routed to $routed - fixture did not take"
  echo "    saleAdmission unrouted"

  step "3/6  assert the break: $scen's sale must fail for the ROUTING reason"
  if ONLY_SCENARIO="$scen" forge script "$FLOW_SCRIPT" \
       --rpc-url "$RPC" --disable-block-gas-limit > "$WORKDIR/pre.log" 2>&1; then
    fail "$scen succeeded on the pre-#1503 fixture - the break was not reproduced"
  fi
  grep -q "FunctionDoesNotExist" "$WORKDIR/pre.log" \
    || { tail -30 "$WORKDIR/pre.log"; fail "$scen failed, but not with FunctionDoesNotExist"; }
  echo "    sale reverted FunctionDoesNotExist, as the finding describes"

  step "4/6  run $refresh_script --broadcast"
  # The script broadcasts the diamondCut, so its signer must be the Diamond
  # owner; post-handover that is the admin key.
  DEPLOYER_PRIVATE_KEY="$ADMIN_KEY" \
    forge script "script/$refresh_script.s.sol" --rpc-url "$RPC" --ffi --broadcast \
      > "$WORKDIR/refresh.log" 2>&1 \
    || { tail -30 "$WORKDIR/refresh.log"; fail "$refresh_script broadcast failed"; }
  grep -E "RiskPreview selectors" "$WORKDIR/refresh.log" || true

  step "5/6  assert routing"
  assert_risk_preview_routed "$diamond"

  step "6/6  drive a real sale: $scen, broadcast in stages"
  # The scenario posts and then fills, and a fill waits for the terms to stand
  # the minimum age (#3412), so it broadcasts through the staged runner, which
  # steps this Anvil's clock between stages (#3502). Its read-only finish
  # prints the scenario's result.
  ONLY_SCENARIO="$scen" RPC_URL="$RPC" \
    bash script/positive-flows/run-staged.sh "$FLOW_MODULE" > "$WORKDIR/post.log" 2>&1 \
    || { tail -30 "$WORKDIR/post.log"; fail "$scen broadcast failed after refresh"; }
  grep -qF "[$scen] PASS" "$WORKDIR/post.log" \
    || { tail -30 "$WORKDIR/post.log"; fail "$scen did not report PASSED"; }
  grep -q "ONCHAIN EXECUTION COMPLETE" "$WORKDIR/post.log" \
    || { tail -30 "$WORKDIR/post.log"; fail "$scen simulated but did not execute on chain"; }
  echo "    sale refused under its floor, then settled once recovered - on chain"

  kill "$ANVIL_PID" 2>/dev/null || true
  ANVIL_PID=""
  echo
  echo "  ✅ $refresh_script: rehearsal passed"
}

TARGETS=("$@")
if [ ${#TARGETS[@]} -eq 0 ]; then
  TARGETS=(RedeployFacets ReplaceStaleFacets)
fi

for t in "${TARGETS[@]}"; do
  rehearse "$t"
done

echo
echo "All rehearsals passed: ${TARGETS[*]}"
