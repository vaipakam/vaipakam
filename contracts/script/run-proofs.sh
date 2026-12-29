#!/usr/bin/env bash
# run-proofs.sh — the machine-checked proofs of the four money rules (#4188).
#
# Runs the symbolic proofs under test/proofs/ with halmos (pinned in
# test/proofs/requirements.txt), after the static checks those proofs
# depend on. Each proof file states its rule, its bounds and what it does
# NOT prove; docs/procedures/Proofs.md lists them together.
#
# Usage (from contracts/):
#   bash script/run-proofs.sh               # static checks + every proof
#   bash script/run-proofs.sh --mutations   # also: each recorded mutation
#                                           # must make its proof FAIL
#   bash script/run-proofs.sh --static-only # the static checks alone
#   bash script/run-proofs.sh --proof <Contract>     # static checks + one proof
#   bash script/run-proofs.sh --mutation <file.patch> # static checks + one mutation
#   bash script/run-proofs.sh --list proofs|mutations # JSON array, for CI's matrix
#
# CI (proofs.yml) runs the static checks, then each proof and each mutation
# as its own job, from the lists this script prints, so no job holds every
# solver at once and the lists cannot drift from the workflow.
#
# Needs: halmos 0.3.3 on PATH (pip install --require-hashes -r
# test/proofs/requirements.txt), forge. Do not run it beside another forge
# build in the same checkout: halmos builds through forge.
set -euo pipefail

cd "$(dirname "$0")/.."

MODE="${1:-}"
ARG="${2:-}"
case "$MODE" in
  ""|--mutations|--static-only|--list) ;;
  --proof|--mutation) [[ -n "$ARG" ]] || { echo "$MODE needs an argument" >&2; exit 2; } ;;
  *) echo "unknown option: $MODE" >&2; exit 2 ;;
esac
# Solver bounds. halmos starts one z3 process per CPU by default, with no
# memory limit; under the fee-order mutation four of them grew past 4 GB
# each at once, the kernel killed them, and on CI the runner lost contact
# with the service at about 77 minutes, twice, with no log kept (W6a,
# #4188). halmos's own --solver-max-memory caps only its in-process solver,
# not those z3 processes, so the cap is z3's own -memory option, set through
# the solver command. A solver stopped at its cap reads as an error, never
# as a pass.
#
# A mutation needs one counterexample, not every path: it runs its one named
# check, stops at the first counterexample (--early-exit), and runs a single
# solver with more room. The fee-order mutation's counterexample needs z3 to
# solve the real 256-bit multiply and divide (halmos's refinement step):
# about 7 minutes and 4 GB on its first path, locally.
SOLVER_THREADS="${PROOF_SOLVER_THREADS:-2}"
SOLVER_MAX_MB="${PROOF_SOLVER_MAX_MB:-5000}"
MUTATION_SOLVER_MAX_MB="${PROOF_MUTATION_SOLVER_MAX_MB:-10000}"
halmos_flags() { # <threads> <max-mb> <assertion-timeout>
  SOLVER_CAP_MB="$2"
  HALMOS_FLAGS=(--forge-build-out out-proofs --solver-command "z3 -memory:$2"
    --solver-timeout-assertion "$3" --solver-threads "$1" --solver-max-memory "$2")
}
halmos_flags "$SOLVER_THREADS" "$SOLVER_MAX_MB" 600s
export FOUNDRY_PROFILE=proofs

# ── Proofs ────────────────────────────────────────────────────────────────
# contract  extra-halmos-flags
PROOFS=(
  "FeeCeilingProof|--loop 10"
  "LiquidationOrderProof|"
  "LoanCloseOnceProof|--loop 4"
  "VaultLienProof|"
  "BorrowerClaimLienProof|"
)

MUTATION_DIR="$PWD/test/proofs/mutations"
if [[ "$MODE" == "--list" ]]; then
  case "$ARG" in
    proofs) names=(); for e in "${PROOFS[@]}"; do names+=("${e%%|*}"); done ;;
    mutations) names=(); for f in "$MUTATION_DIR"/*.patch; do names+=("$(basename "$f")"); done ;;
    *) echo "--list proofs|mutations" >&2; exit 2 ;;
  esac
  printf '%s\n' "${names[@]}" | python3 -c 'import json,sys; print(json.dumps([l.strip() for l in sys.stdin if l.strip()]))'
  exit 0
fi

# ── Static checks ─────────────────────────────────────────────────────────
# Each proof is an induction over the code that writes a value. These
# checks hold the "only writer" half of that argument; a new writer fails
# here, loudly, and the proof must be extended to cover it.

fail=0
# Source lines without whole-line comments, as "file:line: text".
src_lines() { grep -rnE "$1" --include=*.sol src | grep -vE '^[^:]+:[0-9]+:\s*(//|\*|/\*)' || true; }

check_only_in() {
  local what="$1" pattern="$2" allowed="$3" except="${4:-}"
  local bad
  bad="$(src_lines "$pattern" | grep -vE "^(${allowed}):" || true)"
  # A line the caller accounts for by its own, narrower check.
  if [[ -n "$except" && -n "$bad" ]]; then bad="$(grep -vE "$except" <<<"$bad" || true)"; fi
  if [[ -n "$bad" ]]; then
    echo "✗ static: ${what} is written outside ${allowed}:"
    echo "$bad"
    fail=1
  else
    if [[ "$allowed" == NONE ]]; then echo "✓ static: ${what} is written nowhere in src/"; else echo "✓ static: ${what} is written only in ${allowed}"; fi
  fi
}

# Rule 2: the loan status.
check_only_in "a loan's status" '\.status\s*=[^=;]*LoanStatus|\.status\s*=\s*to\s*;' \
  'src/libraries/LibLifecycle.sol'
check_only_in "a whole loan record" '\bs\.loans\[[^]]*\]\s*=[^=]|delete\s+[^;]*\bloans\[' 'NONE'
init_calls="$(src_lines 'LibLifecycle\.initialize\(' | wc -l)"
if [[ "$init_calls" != "1" ]] || ! src_lines 'LibLifecycle\.initialize\(' | grep -q '^src/facets/LoanFacet.sol:'; then
  echo "✗ static: LibLifecycle.initialize must have exactly one caller, in LoanFacet"; fail=1
else
  echo "✓ static: LibLifecycle.initialize is called once, from LoanFacet"
fi

# Rule 4: the fee settings.
# Every fee a rise of which waits is written by one function, LibFeeLevels,
# which only FeeLevelsFacet's setters call.
check_only_in "a fee level" '\.(feeLevels|assetRewardCap)\b' 'src/libraries/LibFeeLevels.sol'
check_only_in "a call of the fee level writer" 'LibFeeLevels\.write\(' 'src/facets/FeeLevelsFacet.sol'
check_only_in "the matcher's slice" '\.(matcherBps|matcherSet)\s*=[^=]|\bfeeShareCfg\s*=[^=]' \
  'src/facets/FeeLevelsFacet.sol'
check_only_in "the forced sale's slippage limit" '\.maxLiquidationSlippageBps\s*=[^=]' 'src/facets/ConfigFacet.sol'
# A loan's own fee figures: LibLoanFees records and lowers them. Two other
# lines name the same field of another record: an advance's own share, one copy
# of the figure in force taken when the advance opens, and the opening event's
# copy of the loan's.
ADVANCE_STAMP_TEXT='a\.treasuryFeeBps = uint16\(LibFeeLevels\.interestShareBps\(\)\);'
ADVANCE_FEE_STAMP="^src/facets/LenderAdvanceFacet\\.sol:[0-9]+:\\s*${ADVANCE_STAMP_TEXT}\\s*\$"
OPEN_RECORD_COPY='^src/facets/LoanOpenRecordFacet\.sol:[0-9]+:\s*d\.treasuryFeeBps = loan\.treasuryFeeBps;\s*$'
check_only_in "a loan's own fee figure" \
  '\.(treasuryFeeBps|liquidationHandlingFeeBps|rewardBaseBps|rewardMostBps|rewardAssetCapBps|matchFeeBpsPlusOne)\s*=[^=]' \
  'src/libraries/LibLoanFees.sol' \
  "${ADVANCE_FEE_STAMP}|${OPEN_RECORD_COPY}"
if [[ "$(src_lines '\.treasuryFeeBps\s*=[^=]' | grep -c '^src/facets/LenderAdvanceFacet.sol:')" != 1 ]]; then
  echo "✗ static: LenderAdvanceFacet must stamp an advance's share of interest exactly once"
  fail=1
else
  echo "✓ static: an advance's share of interest is one copy of the figure in force, in LenderAdvanceFacet"
fi

# Rule 1: the vault record's liened figure and the per-loan lien rows.
check_only_in "the liened figure" 'LibVaultLedger\.LIENED' \
  'src/libraries/LibEncumbrance.sol|src/libraries/LibVaultLedger.sol'
check_only_in "a whole loan lien row" 'loanCollateralLien\[[^]]*\]\s*=[^=]|delete\s+[^;]*loanCollateralLien\[' \
  'src/libraries/LibEncumbrance.sol'

# Rule 2, the claim half: a borrower claim is re-armed (`claimed = false`)
# only from the loan's LIVE collateral lien, in one place:
# `LibBorrowerCollateralClaim.record`. Its figure reads zero from a released
# lien, nothing is armed at zero, and the claim's amount is that figure.
REARM='src/libraries/LibBorrowerCollateralClaim.sol'
check_only_in "a claim re-arm" '\.claimed\s*=\s*false\s*;' "$REARM"
rearm_code="$(sed -E 's@//.*$@@' "$REARM" | tr -s '[:space:]' ' ')"
if grep -qE 'function owed\([^{]*\{ LibVaipakam\.Storage storage s = LibVaipakam\.storageSlot\(\); LibVaipakam\.Encumbrance storage lien = s\.loanCollateralLien\[loanId\]; if \(lien\.released \|\|[^;{]*\) return 0;' <<<"$rearm_code" \
   && grep -qE 'function record\([^{]*\{ amount = owed\(loanId\); if \(amount == 0\) return 0;.* claim\.amount = amount;.* claim\.claimed = false; \}' <<<"$rearm_code"; then
  echo "✓ static: the claim re-arm reads the live lien, armed only above zero"
else
  echo "✗ static: the claim re-arm in $REARM no longer reads the live lien as the proof assumes"; fail=1
fi
# The two fallback steps that set the borrower row from the fallback
# snapshot instead (amounts held by the tests, see Proofs.md). A new
# computed arm elsewhere fails here and must be accounted for.
check_only_in "a computed claim arm" '\.claimed\s*=\s*[^tf;[:space:]][^;]*;' \
  'src/facets/FallbackCustodyFacet.sol|src/facets/FallbackMatchLegFacet.sol'

if [[ "$fail" != 0 ]]; then echo "static checks failed"; exit 1; fi
[[ "$MODE" == "--static-only" ]] && exit 0

# Proofs solved with z3's own SMT core instead of its default bit-blasting.
# The opening fee's rate multiplies settings by days, and the compiler checks
# each of those products by dividing it back; bit-blasting those 256-bit
# divisions passes 5 GB, the SMT core closes the same queries within the cap.
SMT_CORE="FeeCeilingProof"
run_proof() {
  local contract="$1" extra="$2" log="$3" core=()
  [[ " $SMT_CORE " == *" $contract "* ]] \
    && core=(--solver-command "z3 -memory:${SOLVER_CAP_MB} tactic.default_tactic=smt")
  # shellcheck disable=SC2086
  halmos --contract "$contract" "${HALMOS_FLAGS[@]}" "${core[@]}" $extra >"$log" 2>&1
}

# A proof asserts only over the paths that succeed, so one whose every step
# is refused passes having checked nothing. That happened: wave 9 moved the
# lien entries onto a vault call the stand-in vault did not answer, and both
# lien proofs stayed green. A proof contract therefore declares `reach_`
# functions, each ending in `assert(false)` past a step that must be able to
# succeed; every one of them must give a counterexample. The contracts named
# here must have them; any other that declares some is held to them too.
REACH_REQUIRED="VaultLienProof BorrowerClaimLienProof"
run_reach() { # <contract> <extra>: 0 when every reach_ function is reached
  local contract="$1" extra="$2" log="out-proofs/logs/$1-reach.log" names name bad=0
  names="$(grep -oE 'function reach_[A-Za-z0-9_]+' "test/proofs/${contract}.t.sol" | awk '{print $2}' || true)"
  if [[ -z "$names" ]]; then
    [[ " $REACH_REQUIRED " == *" $contract "* ]] || return 0
    echo "✗ reach: ${contract} declares no reach_ function"; return 1
  fi
  run_proof "$contract" "$extra --function reach_ --early-exit" "$log" || true
  for name in $names; do
    if ! sed 's/\x1b\[[0-9;]*m//g' "$log" | grep -qE "^\[FAIL\] ${name}\("; then
      echo "✗ reach: ${contract}.${name}: the step never succeeds, so its proof checks nothing (log: ${log})"; bad=1
    fi
  done
  [[ "$bad" == 0 ]] && echo "✓ reach: ${contract}: every step can succeed ($(wc -w <<<"$names"))"
  return "$bad"
}

mkdir -p out-proofs/logs
status=0
ran=0
for entry in "${PROOFS[@]}"; do
  contract="${entry%%|*}"; extra="${entry#*|}"
  # --proof runs one; --mutation runs none (CI ran the proofs in their own jobs).
  [[ "$MODE" == "--proof" && "$contract" != "$ARG" ]] && continue
  [[ "$MODE" == "--mutation" ]] && continue
  ran=$((ran + 1))
  log="out-proofs/logs/${contract}.log"
  if run_proof "$contract" "$extra" "$log"; then
    echo "✓ proof: ${contract}"
  else
    echo "✗ proof: ${contract} (log: ${log})"; sed 's/\x1b\[[0-9;]*m//g' "$log" | grep -E '^\[(FAIL|TIMEOUT|ERROR)\]' || tail -20 "$log"
    status=1
  fi
  run_reach "$contract" "$extra" || status=1
done
if [[ "$MODE" == "--proof" && "$ran" == 0 ]]; then echo "no proof named ${ARG}" >&2; exit 2; fi
[[ "$MODE" == "--mutations" || "$MODE" == "--mutation" ]] || exit "$status"
[[ "$status" == 0 ]] || { echo "proofs failed; mutations not run"; exit 1; }

# ── Mutations ─────────────────────────────────────────────────────────────
# Each patch under test/proofs/mutations/ breaks one rule in src/. Applied
# alone, it must make the named proof FAIL: a proof that still passes under
# its mutation has stopped checking its rule. A patch's "# check:" line
# names the check it breaks; only that check runs, and it must be the one
# that fails. The tree is restored after each one, and an interrupt
# restores it and stops (it used to restore and go on to the next patch).
REPO_ROOT="$(git rev-parse --show-toplevel)"
# It also drops the broken build of the proof: forge does not rebuild a proof
# that deploys a facet when only the facet's body changed back, so the next
# local run of that proof would check the broken facet.
restore() {
  [[ -n "${applied:-}" ]] || return 0
  git -C "$REPO_ROOT" apply -R "$applied"; applied=""
  [[ -z "${contract:-}" ]] || rm -f "out-proofs/${contract}.t.sol/${contract}.json"
}
trap restore EXIT
trap 'restore; exit 130' INT TERM
mstatus=0
if [[ "$MODE" == "--mutation" ]]; then
  [[ "$ARG" == */* || ! -f "$MUTATION_DIR/$ARG" ]] && { echo "no mutation named ${ARG}" >&2; exit 2; }
  patches=("$MUTATION_DIR/$ARG")
else
  patches=("$MUTATION_DIR"/*.patch)
fi
for patch in "${patches[@]}"; do
  contract="$(sed -n 's/^# proof: //p' "$patch" | head -1)"
  check="$(sed -n 's/^# check: //p' "$patch" | head -1)"
  extra=""; for entry in "${PROOFS[@]}"; do [[ "${entry%%|*}" == "$contract" ]] && extra="${entry#*|}"; done
  git -C "$REPO_ROOT" apply "$patch"; applied="$patch"
  log="out-proofs/logs/mutation-$(basename "$patch" .patch).log"
  if [[ "$contract" == static ]]; then
    # A mutation of a static check: the static checks must refuse it.
    if bash "$0" --static-only >"$log" 2>&1; then
      echo "✗ mutation $(basename "$patch"): the static checks still PASS"; mstatus=1
    else
      echo "✓ mutation $(basename "$patch"): the static checks fail, as they must"
    fi
    restore; continue
  fi
  if [[ -z "$check" ]]; then
    echo "✗ mutation $(basename "$patch"): no '# check:' line names the check it breaks"; mstatus=1
    restore; continue
  fi
  halmos_flags 1 "$MUTATION_SOLVER_MAX_MB" 1800s
  if run_proof "$contract" "$extra --function $check --early-exit" "$log"; then
    echo "✗ mutation $(basename "$patch"): ${contract}.${check} still PASSES"; mstatus=1
  elif sed 's/\x1b\[[0-9;]*m//g' "$log" | grep -qE "^\[FAIL\] ${check}\("; then
    echo "✓ mutation $(basename "$patch"): ${contract}.${check} fails, as it must"
  else
    echo "✗ mutation $(basename "$patch"): ${contract} did not run to a counterexample (log: ${log})"; mstatus=1
  fi
  restore
done
exit "$mstatus"
