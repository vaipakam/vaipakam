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
#
# Needs: halmos 0.3.3 on PATH (pip install --require-hashes -r
# test/proofs/requirements.txt), forge. Do not run it beside another forge
# build in the same checkout: halmos builds through forge.
set -euo pipefail

cd "$(dirname "$0")/.."

MODE="${1:-}"
HALMOS_FLAGS=(--forge-build-out out-proofs --solver z3 --solver-timeout-assertion 600s)
export FOUNDRY_PROFILE=proofs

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
ADVANCE_STAMP_TEXT='a\.treasuryFeeBps = uint16\(LibVaipakam\.cfgTreasuryFeeBps\(\)\);'
ADVANCE_FEE_STAMP="^src/facets/LenderAdvanceFacet\\.sol:[0-9]+:\\s*${ADVANCE_STAMP_TEXT}\\s*\$"
check_only_in "a fee setting" \
  '\.(treasuryFeeBps|loanInitiationFeeBps|liquidationHandlingFeeBps|maxLiquidatorIncentiveBps|lifMatcherFeeBps|maxLiquidationSlippageBps)\s*=[^=]' \
  'src/facets/ConfigFacet.sol|src/facets/FeeLevelsFacet.sol' \
  "$ADVANCE_FEE_STAMP"
# An advance's own treasury fee stamp: a copy of the bounded setting, taken
# once when the advance opens. It is the one treasury fee LenderAdvanceFacet
# writes, and the line must read exactly so.
if [[ "$(src_lines '\.treasuryFeeBps\s*=[^=]' | grep -c '^src/facets/LenderAdvanceFacet.sol:')" != 1 ]] \
  || [[ "$(src_lines "$ADVANCE_STAMP_TEXT" | grep -cE "$ADVANCE_FEE_STAMP")" != 1 ]]; then
  echo "✗ static: LenderAdvanceFacet's treasury fee stamp is not the one copy of cfgTreasuryFeeBps()"
  fail=1
else
  echo "✓ static: an advance's treasury fee stamp is one copy of cfgTreasuryFeeBps(), in LenderAdvanceFacet"
fi
check_only_in "an initiation fee term" '\.(baseTermDays|yearlyBps|yearDays)\s*=[^=]' \
  'src/facets/FeeLevelsFacet.sol'
check_only_in "a loan's treasury fee stamp" '\.treasuryFeeBpsAtInit\s*=[^=]' \
  'src/facets/LoanFacet.sol'

# Rule 1: the vault record's liened figure and the per-loan lien rows.
check_only_in "the liened figure" 'LibVaultLedger\.LIENED' \
  'src/libraries/LibEncumbrance.sol|src/libraries/LibVaultLedger.sol'
check_only_in "a whole loan lien row" 'loanCollateralLien\[[^]]*\]\s*=[^=]|delete\s+[^;]*loanCollateralLien\[' \
  'src/libraries/LibEncumbrance.sol'

# Rule 2, the claim half: a borrower claim is re-armed (`claimed = false`)
# only from the loan's LIVE collateral lien. Each re-arm must read the lien
# as `released ? 0 : amount`, arm only when that is above zero, and set the
# claim's amount to it, all within the dozen lines before the re-arm.
rearm_bad=""
while IFS= read -r hit; do
  [[ -z "$hit" ]] && continue
  f="${hit%%:*}"; rest="${hit#*:}"; n="${rest%%:*}"
  win="$(sed -n "$(( n > 12 ? n - 12 : 1 )),${n}p" "$f")"
  if ! grep -qE 'owedCollateral = lienRow\.released \? 0 : lienRow\.amount;' <<<"$win" \
     || ! grep -qE 'owedCollateral > 0' <<<"$win" \
     || ! grep -qE '\.amount = owedCollateral;' <<<"$win"; then
    rearm_bad+="${hit}"$'\n'
  fi
done <<<"$(src_lines '\.claimed\s*=\s*false\s*;')"
if [[ -n "$rearm_bad" ]]; then
  echo "✗ static: a claim is re-armed other than from the live lien:"; printf '%s' "$rearm_bad"; fail=1
else
  echo "✓ static: every claim re-arm reads the live lien, armed only above zero"
fi
# The two fallback steps that set the borrower row from the fallback
# snapshot instead (amounts held by the tests, see Proofs.md). A new
# computed arm elsewhere fails here and must be accounted for.
check_only_in "a computed claim arm" '\.claimed\s*=\s*[^tf;[:space:]][^;]*;' \
  'src/facets/FallbackCustodyFacet.sol|src/facets/FallbackMatchLegFacet.sol'

if [[ "$fail" != 0 ]]; then echo "static checks failed"; exit 1; fi
[[ "$MODE" == "--static-only" ]] && exit 0

# ── Proofs ────────────────────────────────────────────────────────────────
# contract  extra-halmos-flags
PROOFS=(
  "FeeCeilingProof|--loop 10"
  "LiquidationOrderProof|"
  "LoanCloseOnceProof|--loop 4"
  "VaultLienProof|"
  "BorrowerClaimLienProof|"
)

run_proof() {
  local contract="$1" extra="$2" log="$3"
  # shellcheck disable=SC2086
  halmos --contract "$contract" "${HALMOS_FLAGS[@]}" $extra >"$log" 2>&1
}

mkdir -p out-proofs/logs
status=0
for entry in "${PROOFS[@]}"; do
  contract="${entry%%|*}"; extra="${entry#*|}"
  log="out-proofs/logs/${contract}.log"
  if run_proof "$contract" "$extra" "$log"; then
    echo "✓ proof: ${contract}"
  else
    echo "✗ proof: ${contract} (log: ${log})"; sed 's/\x1b\[[0-9;]*m//g' "$log" | grep -E '^\[(FAIL|TIMEOUT|ERROR)\]' || tail -20 "$log"
    status=1
  fi
done
[[ "$MODE" == "--mutations" ]] || exit "$status"
[[ "$status" == 0 ]] || { echo "proofs failed; mutations not run"; exit 1; }

# ── Mutations ─────────────────────────────────────────────────────────────
# Each patch under test/proofs/mutations/ breaks one rule in src/. Applied
# alone, it must make the named proof FAIL: a proof that still passes under
# its mutation has stopped checking its rule. The tree is restored after
# each one, also on interrupt.
REPO_ROOT="$(git rev-parse --show-toplevel)"
restore() { if [[ -n "${applied:-}" ]]; then git -C "$REPO_ROOT" apply -R "$applied"; applied=""; fi; }
trap restore EXIT INT TERM
mstatus=0
for patch in "$PWD"/test/proofs/mutations/*.patch; do
  contract="$(sed -n 's/^# proof: //p' "$patch" | head -1)"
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
  if run_proof "$contract" "$extra" "$log"; then
    echo "✗ mutation $(basename "$patch"): ${contract} still PASSES"; mstatus=1
  elif sed 's/\x1b\[[0-9;]*m//g' "$log" | grep -qE '^\[FAIL\]'; then
    echo "✓ mutation $(basename "$patch"): ${contract} fails, as it must"
  else
    echo "✗ mutation $(basename "$patch"): ${contract} did not run to a counterexample (log: ${log})"; mstatus=1
  fi
  restore
done
exit "$mstatus"
