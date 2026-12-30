#!/usr/bin/env bash
#
# predeploy-check.sh — pre-deploy sanity gate for the Vaipakam contracts.
#
# Run this before deploying to any chain. It fails (exit non-zero) on the
# first sign of a problem so a broken build, an over-size facet, an uncut
# selector, a selector collision, a malformed deploy script, or a stale
# committed ABI can never reach a broadcast.
#
# Checks:
#
#   1. forge build — the contracts compile.
#
#   1b. Storage-layout guard (#1274 / #2092) — the committed
#       `storage-layout/layout.golden.json` describes the code just built,
#       and every namespaced storage struct and UUPS implementation is a
#       listed root. With STORAGE_LAYOUT_BASE=<golden file> it also checks
#       append-only against that base (CI passes the PR base's file).
#       Acknowledged breaks (storage-layout/breaks.ack.json) are read only
#       when STORAGE_LAYOUT_HONOUR_ACKS=1, which CI's pull-request check
#       sets. Never set it for a comparison against a deployed chain's
#       layout: an acknowledged break is still one no chain may be upgraded
#       in place across.
#
#   1c. Measured-delivery guard (#2440) — every ERC-20 move written in src/
#       outside `src/libraries/LibDelivery.sol` is listed, with its reason,
#       in `script/measured-delivery-allowlist.json`. Read from the
#       compiler's AST, not the source text.
#
#   1d5. Carried-value entry guard (#3851) — every entry point that takes
#       a value carried while a loan is agreed (a LibCarried struct or the
#       offer itself) is callable only by the Diamond, read from the same
#       AST artifacts as 1c.
#   1d8. Vault arrival guard (#2624) — every asset the Diamond pushes into
#       a user's vault is booked through `LibVaultArrival`; any other call
#       to `recordVaultDeposit` is listed with its reason in
#       `script/check-vault-arrival.mjs`.
#
#   1e. Permissionless-steps ledger (#2984) — every entry point anyone may
#       call, on the Diamond and the contracts beside it, has a row in
#       `permissionless-steps.json` (keeper-backed, user-driven, a recorded
#       gap, ...), read from the same AST artifacts as 1c.
#
#   1f. Error raisers (#3916) — `packages/contracts/src/errorRaisers.json`,
#       the "raised by" half of the error catalogue, matches what the same
#       AST artifacts say: every entry function whose reachable code can
#       raise each error.
#   1f2. Function comments (#3951) — no function comment states a
#       statement, refusal, preview, event or example that is wrong; every
#       function in a path `function-comments.json` enforces meets the whole
#       standard; and `preview-gaps.json` (every action naming no read-only
#       preview) is current. Read from the same AST artifacts as 1c.
#   1g. Signer seam guard (#3891) — every operator script signs and starts a
#       broadcast only through script/lib/Signers.sol.
#   1g1. In-place change guard — every script entry that changes deployed code
#       in place first asks script/lib/InPlaceChange.sol, which allows a local
#       node or a local fork and refuses a live network.
#
#   2. Forge test suite:
#        • default            — the deploy-sanity suite (test/deploy/*),
#            in chunks of DEPLOY_CHUNK_SIZE suites (default 16, #2712) so
#            its compile fits a 16 GB CI runner:
#            FacetSizeLimitTest    (every facet within EIP-170; #66),
#            SelectorCoverageTest  (every facet selector cut into the
#                                   Diamond + no 4-byte selector
#                                   collision; #71).
#        • with `--full`      — the entire regression suite, by DELEGATING
#            to `run-regression.sh` (chunked `--match-path` invocations +
#            an exhaustiveness guard, so no compile unit trips the viaIR
#            stack ceiling and no suite can be silently skipped).
#            Invariants excluded — run those separately; they are slow.
#            Use for a mainnet preflight: do not deploy contracts whose
#            tests are red. `deploy-mainnet.sh` passes `--full`, as does
#            the release-track `mainnet-gate.yml` workflow.
#
#   3. Deploy shell-script lint — `deploy-{chain,testnet,mainnet}.sh`:
#        • `bash -n` syntax check.
#        • `shellcheck` at error severity, if shellcheck is installed.
#        • each script references `DeployDiamond.s.sol`.
#        • stale-LayerZero-residue guard — the CCIP migration (T-068
#          Phase 6.4) removed the old LZ deploy variables; this stops
#          them creeping back in.
#
#   4. ABI-export-in-sync — every committed per-facet ABI JSON matches
#      current `forge inspect <Facet> abi`, AND every facet the export
#      script's `FACETS=(...)` list expects has a committed JSON (a
#      *missing* required ABI — a facet added without committing its
#      JSON, or a JSON deleted — is caught here, not just a stale one).
#      A stale or missing committed ABI ships consumers that mis-decode
#      (or cannot bind) the deployed contract. Frontend ABIs
#      (packages/contracts/src/abis) ship inside this monorepo, so drift
#      there fails the gate. Keeper-bot ABIs (the sibling
#      vaipakam-keeper-bot repo, when checked out) are re-synced and
#      redeployed on their own cadence — drift there is advisory, not a
#      contract-deploy blocker.
#
# Usage:
#   bash script/predeploy-check.sh            # deploy-sanity suite only
#   bash script/predeploy-check.sh --full     # + full (chunked) regression
#   bash script/predeploy-check.sh --full --shard 2/4 --manifest m/2.tsv
#                                             # CI only: shard 2 of the regression
#                                             # (#2770; see run-regression.sh)
#   bash script/predeploy-check.sh --list-deploy-chunks
#                                             # print step 2's chunks, run nothing
#   bash script/predeploy-check.sh --without-deploy-suites
#                                             # CI only: every step but 2, whose
#                                             # chunks ci.yml runs on their own
#                                             # runners. Not a deploy verdict.
#
# It is also invoked automatically as a preflight step inside
# `deploy-chain.sh`, `deploy-testnet.sh` and `deploy-mainnet.sh`, so a
# deploy physically cannot proceed past a failing sanity check.
#
# Once per tree (#3896). The check reads a property of the tree, not of a
# chain, so a passing run records its verdict against the tree digest
# (`predeploy-verdict.mjs`, under the ignored deployments/.forge-test/), and
# the deploy scripts and the rehearsal driver reuse it through
# `lib/predeploy-once.sh` for the default check when it covers the present
# tree and context (forge version, FOUNDRY_* settings). The full check always
# runs: its live-fork suites read chains and deployment records outside the
# tree. A full pass is recorded and covers a later default step.
# Not recorded: a shard of the regression (one shard is no verdict), a run
# without the deploy-sanity suites (the same reason), a run
# with a storage-layout baseline (STORAGE_LAYOUT_BASE names a file outside
# the tree digest, so its comparison is always run, never reused), a run that
# honours acknowledged storage breaks (a weaker check), and a run during which
# the tree changed.
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONTRACTS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$CONTRACTS_DIR/.." && pwd)"
cd "$CONTRACTS_DIR"

# ── Arguments ─────────────────────────────────────────────────────────
MODE_FULL=0
SKIP_DEPLOY_SUITES=0
LIST_DEPLOY_CHUNKS=0
# `--shard i/N` / `--manifest FILE` (#2770) pass straight to run-regression.sh,
# which owns the shard rule; they mean nothing without `--full`.
REGRESSION_ARGS=()
while (( $# )); do
  case "$1" in
    --full) MODE_FULL=1 ;;
    --without-deploy-suites) SKIP_DEPLOY_SUITES=1 ;;
    --list-deploy-chunks) LIST_DEPLOY_CHUNKS=1 ;;
    --shard|--manifest)
      if (( $# < 2 )); then echo "predeploy-check.sh: $1 needs a value" >&2; exit 2; fi
      REGRESSION_ARGS+=("$1" "$2"); shift ;;
    --shard=*|--manifest=*) REGRESSION_ARGS+=("$1") ;;
    *) echo "predeploy-check.sh: unknown argument '$1'" >&2; exit 2 ;;
  esac
  shift
done
if (( ${#REGRESSION_ARGS[@]} )) && [ "$MODE_FULL" -ne 1 ]; then
  echo "predeploy-check.sh: --shard / --manifest shard the full regression and need --full" >&2
  exit 2
fi
if (( SKIP_DEPLOY_SUITES + LIST_DEPLOY_CHUNKS + MODE_FULL > 1 )); then
  echo "predeploy-check.sh: --full, --without-deploy-suites and --list-deploy-chunks exclude each other" >&2
  exit 2
fi

# shellcheck source=lib/forge-chunks.sh
source "$SCRIPT_DIR/lib/forge-chunks.sh"
DEPLOY_SUITES_PER_CHUNK="${DEPLOY_CHUNK_SIZE:-16}"
if (( LIST_DEPLOY_CHUNKS )); then
  deploy_sanity_globs "$DEPLOY_SUITES_PER_CHUNK"
  exit
fi

FAIL=0

# The tree as the check starts, for the once-per-tree verdict (#3896).
PREDEPLOY_START=""
if (( ${#REGRESSION_ARGS[@]} == 0 && ! SKIP_DEPLOY_SUITES )) && [ -z "${STORAGE_LAYOUT_BASE:-}" ] && [ "${STORAGE_LAYOUT_HONOUR_ACKS:-}" != "1" ]; then
  PREDEPLOY_START=$(node "$SCRIPT_DIR/predeploy-verdict.mjs" start 2>/dev/null) || PREDEPLOY_START=""
fi

# ── 1. Build ──────────────────────────────────────────────────────────
# `--skip test` is load-bearing, not an optimisation (#636). A deploy
# preflight only needs `src/` + the deploy/config `script/`s to compile —
# the test compile is exercised by step [2] below. A bare `forge build`
# compiles `src/` + ALL `test/` + ALL `script/` in one non-sparse solc
# unit; this codebase sits right at the viaIR whole-unit stack ceiling, so
# the standalone deploy scripts tip it over with `Variable size is N too
# deep in the stack` — a compilation-unit-size limit, NOT a code bug (see
# CLAUDE.md "Local full regression" + Issue #636). Skipping the test files
# keeps the unit under the ceiling while still validating every contract a
# deploy actually touches.
echo "[predeploy 1/4] forge build (--skip test — see #636)"
BUILD_OK=0
if forge build --skip test; then
  echo "  ✓ contracts compile (src + scripts)"
  BUILD_OK=1
else
  echo "  ✗ forge build failed" >&2
  FAIL=1
fi

# ── 1b. Storage-layout guard ──────────────────────────────────────────
# The guard builds its own artifacts (src/ under the quick profile, with the
# storage layouts and ASTs it reads, into out-storage-layout/), so it never
# depends on what step 1 left in out/. It is skipped when step 1 failed: the
# same sources would fail its build too. Node is a REQUIRED dependency
# here, like python3 for step 2c: a deploy gate that drops a storage check
# when an interpreter is missing is the silent in-place corruption #2092
# found, waiting to happen again.
echo
echo "[predeploy 1b/4] storage-layout guard (#1274 / #2092)"
if [ "$FAIL" -ne 0 ]; then
  echo "  ✗ skipped — the build failed, so its storage layouts are not current" >&2
elif ! command -v node >/dev/null 2>&1; then
  echo "  ✗ node not installed — this guard is a REQUIRED predeploy" >&2
  echo "    dependency and cannot be skipped. Install node (>= 18)." >&2
  FAIL=1
else
  LAYOUT_ARGS=(check)
  if [ -n "${STORAGE_LAYOUT_BASE:-}" ]; then
    LAYOUT_ARGS+=(--base "$STORAGE_LAYOUT_BASE")
    if [ "${STORAGE_LAYOUT_HONOUR_ACKS:-}" = "1" ]; then
      LAYOUT_ARGS+=(--honour-acks)
    fi
  fi
  if node "$SCRIPT_DIR/storage-layout-guard.mjs" "${LAYOUT_ARGS[@]}"; then
    : # the script prints its own lines
  else
    echo "  ✗ storage-layout guard failed — see above" >&2
    FAIL=1
  fi
fi

# ── 1c. Measured-delivery guard ───────────────────────────────────────
# The protocol books only what a token move delivered, and LibDelivery is
# where that rule is written (#2440). This fails on any ERC-20 move written
# in src/ outside the library that the allowlist does not name with its
# reason, so a settlement path cannot go back to booking a figure nobody
# measured. It builds its own artifacts from scratch (AST node ids are
# numbered per compilation job, so an incremental build cannot be read
# across files), into out-measured-delivery/. Node is REQUIRED here for the
# same reason as step 1b; skipped only when step 1 failed.
echo
echo "[predeploy 1c/4] measured-delivery guard (#2440)"
if [ "$BUILD_OK" -ne 1 ]; then
  echo "  ✗ skipped — the build failed" >&2
elif ! command -v node >/dev/null 2>&1; then
  echo "  ✗ node not installed — this guard is a REQUIRED predeploy" >&2
  echo "    dependency and cannot be skipped. Install node (>= 18)." >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-measured-delivery.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ measured-delivery guard failed — route the move through" >&2
  echo "    LibDelivery, or list it with its reason (see above)" >&2
  FAIL=1
fi

# ── 1d. Loan-terms writer guard ───────────────────────────────────────
# The interest ledger prices each stretch of a loan at the principal and
# rate in force over it, so both are written only through LibInterestLedger,
# which closes the stretch first (#1808). This fails on any other write in
# src/ that its own list does not name with a reason. It reads the AST
# artifacts step 1c just built, so it runs only when 1c's build succeeded.
echo
echo "[predeploy 1d/4] loan-terms writer guard (#1808)"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-loan-terms-writer.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ loan-terms writer guard failed — write principal and rate through" >&2
  echo "    LibInterestLedger, or list the site with its reason (see above)" >&2
  FAIL=1
fi

# ── 1d2. Loan-collateral writer guard ─────────────────────────────────
# A lower collateral amount is value leaving the loan's positions, so it is
# written only through LibLoanCollateral, which marks the position tokens
# (state number, wait, metadata refresh) (#3710). Same AST artifacts as 1d.
echo
echo "[predeploy 1d2/4] loan-collateral writer guard (#3710)"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-loan-collateral-writer.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ loan-collateral writer guard failed — write the collateral amount" >&2
  echo "    through LibLoanCollateral, or list the site with its reason (see above)" >&2
  FAIL=1
fi

# ── 1d2b. Collateral read guard ───────────────────────────────────────
# A loan or offer may carry a basket of collateral legs (#4537), for which the
# single-collateral fields describe nothing. Every read of those fields goes
# through LibLoanCollateral, which answers for one collateral and refuses a
# basket. Same AST artifacts as 1d.
echo
echo "[predeploy 1d2b/4] collateral read guard (#4537)"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-collateral-reads.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ collateral read guard failed — read a loan's or offer's collateral" >&2
  echo "    through LibLoanCollateral (see above)" >&2
  FAIL=1
fi

# The slot lists hold pair slots and basket slots (#4537 A3d); a walk reads a
# slot's terms only through LibVaipakam.intentAt, and a pair entry refuses the
# basket key by name before it reads a pair slot. Same AST artifacts as 1d.
echo
echo "[predeploy 1d2c/4] slot terms read guard (#4537)"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-intent-reads.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ slot terms read guard failed — read a slot's terms through" >&2
  echo "    LibVaipakam.intentAt, or refuse the basket key first (see above)" >&2
  FAIL=1
fi

# ── 1d4. Loan start/term writer guard ─────────────────────────────────
# A new loan term is a new position, so a loan's start and term are written
# only by the steps that ask the Terms rule for every wallet taking the term
# on (#3734): origination, the in-place extension and the obligation
# handover. Same AST artifacts as 1d.
echo
echo "[predeploy 1d4/4] loan start/term writer guard (#3734)"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-loan-start-term-writer.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ loan start/term writer guard failed — ask LibTerms.requireCurrent for" >&2
  echo "    every wallet taking the term on, and list the site (see above)" >&2
  FAIL=1
fi

# ── 1d4b. Grace schedule guard ────────────────────────────────────────
# An open loan keeps the grace schedule it opened with, so only the listed
# sites may ask for the one in force now, and the number is written once.
# Same AST artifacts as 1d.
echo
echo "[predeploy 1d4b/4] grace schedule guard"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-grace-schedule.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ grace schedule guard failed — look a loan's grace up by its own" >&2
  echo "    number, or list the site with its reason (see above)" >&2
  FAIL=1
fi

# ── 1d5. Lender-side store writer guard ───────────────────────────────
# What a loan's lender side receives rests in two stores (heldForLender,
# lenderClaims), written only inside LibLenderSide, which books an open
# advance's part of every arrival and settles it before every take (#3760).
# Same AST artifacts as 1d.
echo
echo "[predeploy 1d5/4] lender-side store writer guard (#3760)"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-lender-side-writer.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ lender-side store writer guard failed — add to and take from" >&2
  echo "    heldForLender / lenderClaims only through LibLenderSide (see above)" >&2
  FAIL=1
fi

# ── 1d5a. Vault creation guard ─────────────────────────────────────────
# A user vault is made in one function, which refuses to make a payee's: a
# payment for a wallet without one is held or refused (VLT-034, #4302). Same
# AST artifacts as 1d.
echo
echo "[predeploy 1d5a/4] vault creation guard (#4302)"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-vault-creation.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ vault creation guard failed — reach a vault only through" >&2
  echo "    LibFacet.vaultOf (see above)" >&2
  FAIL=1
fi

# ── 1d5b. Wallet-list walk guard ───────────────────────────────────────
# A wallet's list can be made longer by somebody else, so no step walks one:
# a liquidation or a default must cost the same for every holder. Same AST
# artifacts as 1d.
echo
echo "[predeploy 1d5b/4] wallet-list walk guard"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-wallet-list-walks.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ wallet-list walk guard failed — ask the flag beside the list" >&2
  echo "    (LibUserLoans) or page through it (see above)" >&2
  FAIL=1
fi

# ── 1d8. Vault arrival guard ──────────────────────────────────────────
# Every asset the Diamond pushes into a user's vault is booked by one helper,
# LibVaultArrival, which checks the vault is the owner's own and records what
# arrived. A recordVaultDeposit anywhere else must be listed with its reason
# (#2624). Same AST artifacts as 1d.
echo
echo "[predeploy 1d8/4] vault arrival guard (#2624)"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-vault-arrival.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ vault arrival guard failed — push into a vault through LibVaultArrival," >&2
  echo "    or list the site with its reason (see above)" >&2
  FAIL=1
fi

# ── 1d6. Loan accrual writer guard ────────────────────────────────────
# Whether an interest period is short is read from the loan's settled
# interest against its accrual, so the accrual restarts only through
# LibInterestLedger.restartAccrual and the settled interest is written only
# there and by LibInterestPayment.book (#3779). Same AST artifacts as 1d.
echo
echo "[predeploy 1d6/4] loan accrual writer guard (#3779)"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-loan-accrual-writer.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ loan accrual writer guard failed — restart the accrual through" >&2
  echo "    LibInterestLedger.restartAccrual (see above)" >&2
  FAIL=1
fi

# ── 1d6b. Loan fee record guard ───────────────────────────────────────
# An open loan's fees are its own record, and a fee level that is waiting is
# never read as the one that applies. So the record is written only by
# LibLoanFees, from its listed steps, and the stored levels are named only in
# LibFeeLevels (#4525). Same AST artifacts as 1d.
echo
echo "[predeploy 1d6b/4] loan fee record guard (#4525)"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-loan-fees-writer.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ loan fee record guard failed — go through LibLoanFees or" >&2
  echo "    LibFeeLevels (see above)" >&2
  FAIL=1
fi

# ── 1d8. Carried-value entry guard ────────────────────────────────────
# While a loan is agreed, the offer and the fill's figures travel between
# steps as values (#3851). Every entry point that takes one trusts it, so it
# must be callable only by the Diamond itself. Same AST artifacts as 1d.
echo
echo "[predeploy 1d8/4] carried-value entry guard (#3851)"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-carried-entries.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ carried-value entry guard failed — open the entry's body with" >&2
  echo "    if (msg.sender != address(this)) revert …; (see above)" >&2
  FAIL=1
fi

# ── 1d7. Holder-step reason guard ─────────────────────────────────────
# A movement out of a vault that names a loan whose borrower side the vault's
# owner holds waits out the newly-held period and is refused while the
# account is locked, unless it returns the value to the owner's own side or
# carries a reason on the guard's one closed list of forced steps. The check
# holds those exempt reasons to the forced-step files, the guard's lists to
# its own, the lien-release credit to its hosts, and the policy to asking the
# guard (#4211). Same AST artifacts as 1d.
echo
echo "[predeploy 1d7/4] holder-step reason guard (#4211)"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-holder-step-reasons.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ holder-step reason guard failed — a route the holder chooses must" >&2
  echo "    move under a reason the guard judges, not an exempt one (see above)" >&2
  FAIL=1
fi

# ── 1d3. Raw payout guard ─────────────────────────────────────────────
# The Diamond pays users only through the outflow policy or LibDelivery, the
# two places protected mode's delay is applied (#3710 §3.8, #3568). Any other
# token or native transfer in facets or libraries must be listed with its
# reason. Same AST artifacts as 1d.
echo
echo "[predeploy 1d3/4] raw payout guard (#3710)"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-raw-payouts.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ raw payout guard failed — pay through LibVaultOutflow or LibDelivery," >&2
  echo "    or list the site with its reason (see above)" >&2
  FAIL=1
fi

# ── 1d3s. Sanctions screen guard (PLT-065, VLT-173) ───────────────────
# A step that opens a position asks the strict opening screen, which refuses
# while the screen is set and cannot be read. Every read of the fail-open
# gate or the raw status is listed with why it may pass on an outage, and the
# confirmed-flag registry is read for an account only through
# confirmedFlagged. Same AST artifacts as 1d.
echo
echo "[predeploy 1d3s/4] sanctions screen guard (PLT-065)"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-sanctions-screens.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ sanctions screen guard failed — an opening step asks assertMayOpenScreen," >&2
  echo "    or list the read with its reason (see above)" >&2
  FAIL=1
fi

# ── 1d3b. Wallet payout guard ─────────────────────────────────────────
# The payout rule (owner decision 2026-11-19): a party is paid into its
# vault; only the one Withdraw and the protected payout queue reach a
# party's wallet. Every other direct push is listed with its reason. Same
# AST artifacts as 1d.
echo
echo "[predeploy 1d3b/4] wallet payout guard (payout rule)"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-wallet-payouts.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ wallet payout guard failed — pay a party into its vault, or list a" >&2
  echo "    non-party or vault push with its reason (see above)" >&2
  FAIL=1
fi

# ── 1d-ii. Intent-origin writer guard ─────────────────────────────────
# A loan is recorded as made by a lender intent slot only in matchIntent,
# where every slot check (terms, funding, the calm-price check) runs. Same
# AST artifacts as 1d.
echo
echo "[predeploy 1d-ii/4] intent-origin writer guard"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-intent-origin-writer.mjs"; then
  :
else
  echo "  ✗ intent-origin writer guard failed — record slot loans only through LibIntentFill.recordSlotLoan from a listed fill step" >&2
  FAIL=1
fi

# ── 1d9. Address plan guard (#4365) ───────────────────────────────────
# The same-address contracts are deployed through a CREATE3 factory, so their
# constructors and initializers see the factory's proxy as msg.sender. None may
# read it, and the plan and the checker's list of what runs at construction
# must name the same rows. Same AST artifacts as 1d.
echo
echo "[predeploy 1d9/4] address plan guard (#4365)"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-address-plan.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ address plan guard failed — a planned contract reads msg.sender at" >&2
  echo "    construction, or the plan and the checker disagree (see above)" >&2
  FAIL=1
fi

# ── 1e. Permissionless-steps ledger ───────────────────────────────────
# Every entry point anyone may call has a row in permissionless-steps.json
# saying what backs it, and every keeper-backed row names a pass, flag and
# sending file that exist (#2984). Caller gates are read from the same AST
# artifacts as 1d, so a new open step cannot ship unrecorded.
echo
echo "[predeploy 1e/4] permissionless-steps ledger (#2984)"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-permissionless-steps.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ permissionless-steps ledger failed — classify each open entry point" >&2
  echo "    in contracts/permissionless-steps.json (see above)" >&2
  FAIL=1
fi

# ── 1e2. Refactor reports (#3914) ─────────────────────────────────────
# The five refactor reports (silent functions, swallowed failures, ambiguous
# errors, write-only storage, event categories) compared with the committed
# results in contracts/refactor-reports/. Until the refactor pass ends a new
# finding is a warning (refactor-reports/config.json "blocking": false); a
# malformed ledger fails. Same AST artifacts as 1d.
echo
echo "[predeploy 1e2/4] refactor reports (#3914)"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/refactor-reports.mjs" check; then
  : # the script prints its own lines
else
  echo "  ✗ refactor reports failed — fix the ledger, or the new finding while" >&2
  echo "    contracts/refactor-reports/config.json says blocking (see above)" >&2
  FAIL=1
fi

# ── 1e3. Review coverage (#3936) ──────────────────────────────────────
# The review coverage pass's ledger (contracts/review-coverage/ledger.json):
# every hash must be a declaration at the commit its entry names, carry only
# the allowed fields, and keep a reader's thread apart from the thread that
# wrote the fix (ReviewCoveragePassDesign §10). A bad entry fails. The
# coverage report itself is printed as a warning until the audit freeze.
# It reads the compiler's resolved syntax tree and generates no code, so it
# needs no build artifacts: about half a minute for the report, and the same
# for each different source tree the ledger's entries name (#4007).
echo
echo "[predeploy 1e3/4] review coverage ledger (#3936)"
if node "$SCRIPT_DIR/review-coverage.mjs" check; then
  node "$SCRIPT_DIR/review-coverage.mjs" report || true
else
  echo "  ✗ review-coverage ledger refused an entry (see above)" >&2
  FAIL=1
fi
# The second round's record (#5016): well formed, never whether it is
# complete. Completeness is asked of the audit tag and the mainnet deploy.
if ! node "$SCRIPT_DIR/second-round.mjs" check; then
  echo "  ✗ second-round record refused (see above)" >&2
  FAIL=1
fi

# ── 1e4. Entry gates (#3944) ─────────────────────────────────────────
# Each entry point's checks (modifiers, and the gate calls reached before it
# first changes state) compared with the cross-cutting rules file. The rules
# stay in the private review repository until the check reports nothing; with
# no contracts/entry-gate-rules.json this step says so and passes. Once the
# file is here, a finding fails. Same AST artifacts as 1d.
echo
echo "[predeploy 1e4/4] entry gates (#3944)"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-entry-gates.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ an entry point lacks a check its kind requires, or the rules file is malformed (see above)" >&2
  FAIL=1
fi

# ── 1f. Error raisers ─────────────────────────────────────────────────
# The error catalogue's "raised by" lists come from the same AST artifacts
# as 1d/1e (#3916). The catalogue itself (names, values, meanings) is checked
# by the @vaipakam/contracts package test; this is the half that needs forge.
echo
echo "[predeploy 1f/4] error raisers (#3916)"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/error-raisers.mjs" --check; then
  : # the script prints its own lines
else
  echo "  ✗ error raisers are stale — run node contracts/script/error-raisers.mjs," >&2
  echo "    then node packages/contracts/scripts/build-error-catalogue.mjs (or the ABI export)" >&2
  FAIL=1
fi

# ── 1f1. Basket steps (#4537) ─────────────────────────────────────────
# Every entry whose code can refuse a basket has a recorded decision. Reads
# the raisers map the step above just held to the source.
echo
echo "[predeploy 1f1/4] basket steps (#4537)"
if node "$SCRIPT_DIR/check-basket-steps.mjs"; then
  : # the script prints its own lines
else
  echo "  ✗ basket steps — decide what each entry named above does on a basket" >&2
  echo "    loan, and record it in contracts/basket-steps.json" >&2
  FAIL=1
fi

# ── 1f2. Function comments (#3951) ────────────────────────────────────
# The comment standard of CanonicalSpecDesign §13, read from the compiler's
# devdoc / userdoc in the same artifacts as 1c.
echo
echo "[predeploy 1f2/4] function comments (#3951)"
if [ "$BUILD_OK" -ne 1 ] || [ ! -d "$SCRIPT_DIR/../out-measured-delivery" ]; then
  echo "  ✗ skipped — no AST artifacts to read (step 1 or 1c failed)" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-function-comments.mjs" --check; then
  : # the script prints its own lines
else
  echo "  ✗ function comments — fix the comments named above, or run" >&2
  echo "    node contracts/script/check-function-comments.mjs --write if only the gap list is stale" >&2
  FAIL=1
fi

# ── 1g. Signer seam guard (#3891) ─────────────────────────────────────
# Every operator script reads a signing key and starts a broadcast only
# through script/lib/Signers.sol, and the deploy scripts send from the shell
# only through lib/rehearsal.sh. That seam is what lets a deploy rehearsal run
# the real scripts on a fork with no key. It reads the parser's AST of
# script/ with the solc forge installed (step 1 put it there), so it does not
# depend on step 1c's artifacts.
echo
echo "[predeploy 1g/4] signer seam guard (#3891)"
if [ "$BUILD_OK" -ne 1 ]; then
  echo "  ✗ skipped — step 1 failed, so the pinned solc may be missing" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-signer-seam.mjs"; then
  : # the script prints its own line
else
  echo "  ✗ signer seam guard failed — sign through script/lib/Signers.sol" >&2
  echo "    (see above), or exempt a test-actor script with its reason" >&2
  FAIL=1
fi

# ── 1g00. Environment number guard ────────────────────────────────────
# A script narrows an environment number only through
# script/lib/EnvNumbers.sol, which refuses one too large and names it; a
# plain cast would keep its low bits. Parser AST, like 1g.
echo
echo "[predeploy 1g00/4] environment number guard"
if [ "$BUILD_OK" -ne 1 ]; then
  echo "  ✗ skipped — step 1 failed, so the pinned solc may be missing" >&2
  FAIL=1
elif ! node "$SCRIPT_DIR/check-env-numbers.mjs"; then
  echo "  ✗ environment number guard failed — read it through script/lib/EnvNumbers.sol" >&2
  FAIL=1
fi

# ── 1g0. Deploy inputs guard (#3891) ──────────────────────────────────
# Every variable an operator script reads is in deploy-inputs.json, so the
# digest that ties a rehearsal to a deploy covers it and a wrong name in a
# settings file is refused. Parser AST and shell text, like 1g.
echo
echo "[predeploy 1g0/4] deploy inputs guard (#3891)"
if [ "$BUILD_OK" -ne 1 ]; then
  echo "  ✗ skipped — step 1 failed, so the pinned solc may be missing" >&2
  FAIL=1
elif node "$SCRIPT_DIR/rehearsal-inputs.mjs" check; then
  : # the script prints its own line
else
  echo "  ✗ deploy inputs guard failed — name the variable in contracts/deploy-inputs.json (see above)" >&2
  FAIL=1
fi

# ── 1g1. In-place change guard ─────────────────────────────────────────
# A live network, main or test, takes new contract code by a fresh deploy.
# Every script that changes deployed code in place asks the one rule,
# InPlaceChange.requireLocal, before anything else, so a new script cannot
# leave it out. Parser AST only, like 1g.
echo
echo "[predeploy 1g1/4] in-place change guard"
if [ "$BUILD_OK" -ne 1 ]; then
  echo "  ✗ skipped — step 1 failed, so the pinned solc may be missing" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-in-place-change.mjs"; then
  : # the script prints its own line
else
  echo "  ✗ in-place change guard failed — open the entry with" >&2
  echo "    InPlaceChange.requireLocal(\"<script>\") (see above)" >&2
  FAIL=1
fi

# ── 1g2. Oracle outside-read guard ─────────────────────────────────────
# Every outside read in src/oracle goes through the one safe read
# (LibSafeRead): no try on an outside call (a reply in another shape
# reverts the caller, so one source could stop every price), no high-level
# call on a converted address and no raw call outside the library, unless
# allowed with its reason. Parser AST only, like 1g.
echo
echo "[predeploy 1g2/4] oracle outside-read guard"
if [ "$BUILD_OK" -ne 1 ]; then
  echo "  ✗ skipped — step 1 failed, so the pinned solc may be missing" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-oracle-outside-reads.mjs"; then
  : # the script prints its own line
else
  echo "  ✗ oracle outside-read guard failed — read through src/oracle/LibSafeRead.sol" >&2
  echo "    (see above), or allow the call with its reason" >&2
  FAIL=1
fi

# ── 1g3. Test proxy deploy guard (#2789) ───────────────────────────────
# No test deploys a proxy with `new`: that compiles the proxy's creation code
# into every test contract that inherits the one saying it, and a large enough
# test contract then stops compiling. Tests deploy proxies from the artifact
# (ArtifactDeploy). Parser AST of test/ only, like 1g.
echo
echo "[predeploy 1g3/4] test proxy deploy guard (#2789)"
if [ "$BUILD_OK" -ne 1 ]; then
  echo "  ✗ skipped — step 1 failed, so the pinned solc may be missing" >&2
  FAIL=1
elif node "$SCRIPT_DIR/check-test-proxy-deploy.mjs"; then
  : # the script prints its own line
else
  echo "  ✗ test proxy deploy guard failed — deploy the proxy with" >&2
  echo "    ArtifactDeploy.deploy(type(X).name, abi.encode(...)) (see above)" >&2
  FAIL=1
fi

# ── 1g4. Licenses (#4447) ───────────────────────────────────────────────
# Every file's SPDX header, every package.json license field, the group
# LICENSE and NOTICE files and the root LICENSE's parameters agree with the
# one map, licensing.json. No compile needed.
echo
echo "[predeploy 1g4/4] licenses (#4447)"
if node "$SCRIPT_DIR/../../licensing/check-licenses.mjs"; then
  : # the script prints its own line
else
  echo "  ✗ licenses out of step with licensing.json — run" >&2
  echo "    node licensing/apply-headers.mjs, then check again (see above)" >&2
  FAIL=1
fi

# ── 2. Forge test suite ───────────────────────────────────────────────
echo
if [ "$MODE_FULL" -eq 1 ]; then
  echo "[predeploy 2/4] full forge regression (mainnet preflight)"
  # DELEGATED to `run-regression.sh` — deliberately NOT a second copy of the
  # regression command (#1620). This branch used to run its own single
  # `forge test --match-path 'test/*.t.sol'` pass. That sparse-compile form
  # was correct when written, but `run-regression.sh` has since recorded
  # that ordinary feature growth (#591) re-crossed the viaIR whole-unit
  # stack ceiling for even that single pass — which is why that script
  # moved to CHUNKED `--match-path` invocations. This branch never followed,
  # so the mainnet preflight (and `mainnet-gate.yml`, which runs this same
  # `--full` path on the release track) was running the form its sibling
  # script documents as outgrown. A ceiling trip here is a COMPILE failure,
  # and it sets the same FAIL=1 as a red test — so it would read as
  # "regression failed, do not deploy" while having tested nothing.
  #
  # One chunking implementation (script/lib/forge-chunks.sh, shared with the
  # non-full branch below since #2712), one exhaustiveness guard, one place
  # to fix when the ceiling moves again. Invariants stay excluded (they are slow —
  # 100 runs — and run as their own pass); plain `run-regression.sh` without
  # `--invariants` is exactly that scope, so the gate's semantics are
  # unchanged. It forces FOUNDRY_PROFILE=default itself.
  #
  # Sharded (#2770): with `--shard i/N` this step runs only shard i's chunks
  # and every OTHER step runs in full, so each shard is a complete preflight
  # over 1/N of the regression. A green shard is not a green regression:
  # `run-regression.sh --verify-shards` over every shard's `--manifest` is.
  # The gas suite (test/gas/, #3915) writes its measurements during this run;
  # a leftover from an earlier run must not stand in for one this run skipped.
  (( ${#REGRESSION_ARGS[@]} )) || rm -rf "$CONTRACTS_DIR/out-gas-suite"
  if bash "$SCRIPT_DIR/run-regression.sh" ${REGRESSION_ARGS[@]+"${REGRESSION_ARGS[@]}"}; then
    if (( ${#REGRESSION_ARGS[@]} )); then
      echo "  ✓ this shard of the full regression passes (verify every shard before relying on it)"
    else
      echo "  ✓ full regression passes"
    fi
  else
    echo "  ✗ regression failed — do not deploy red contracts" >&2
    FAIL=1
  fi

  echo
  echo "[predeploy 2a/4] gas budgets per user action (#3915)"
  # A warning until the refactor pass ends (gas-suite/budgets.json
  # "blocking": false); a raised budget with an unchanged reason fails always.
  # A shard holds only some of the suite's chunks, so a sharded run cannot
  # say whether every action is within budget: it says so and checks nothing.
  #
  # The raise rule needs the budgets as they stood before this change: the
  # file at GAS_BUDGETS_BASE_REF (default: where HEAD left origin/main). CI
  # checks it on every pull request too; here it covers a deploy from a
  # branch, and an uncommitted edit to the file on main. A base that cannot
  # be resolved fails the step: the rule is never skipped silently.
  if (( ${#REGRESSION_ARGS[@]} )); then
    echo "  · sharded run: the gas budgets are checked by an unsharded --full run"
  else
    gas_base_ref="${GAS_BUDGETS_BASE_REF:-}"
    if [[ -z "$gas_base_ref" ]]; then
      gas_base_ref="$(git -C "$CONTRACTS_DIR" merge-base HEAD origin/main 2>/dev/null || true)"
    fi
    gas_base_file="$(mktemp)"
    if [[ -z "$gas_base_ref" ]]; then
      echo "  ✗ no base for the gas budgets: fetch origin/main or set GAS_BUDGETS_BASE_REF" >&2
      FAIL=1
    elif ! git -C "$CONTRACTS_DIR" cat-file -e "$gas_base_ref:contracts/gas-suite/budgets.json" 2>/dev/null; then
      # The file is new since the base: there is no earlier budget to raise.
      echo "  · gas-suite/budgets.json is new since $gas_base_ref: no earlier budgets to compare"
      if ! node "$SCRIPT_DIR/check-gas-budgets.mjs" --dir "$CONTRACTS_DIR/out-gas-suite"; then
        echo "  ✗ gas budget check failed" >&2
        FAIL=1
      fi
    elif ! git -C "$CONTRACTS_DIR" show "$gas_base_ref:contracts/gas-suite/budgets.json" > "$gas_base_file"; then
      echo "  ✗ could not read the base gas budgets at $gas_base_ref" >&2
      FAIL=1
    elif ! node "$SCRIPT_DIR/check-gas-budgets.mjs" --dir "$CONTRACTS_DIR/out-gas-suite" --base "$gas_base_file"; then
      echo "  ✗ gas budget check failed" >&2
      FAIL=1
    fi
    rm -f "$gas_base_file"
  fi
elif (( SKIP_DEPLOY_SUITES )); then
  echo "[predeploy 2/4] deploy-sanity forge suite: NOT RUN HERE (--without-deploy-suites)"
  echo "  · each chunk of --list-deploy-chunks runs on its own runner"
else
  echo "[predeploy 2/4] deploy-sanity forge suite (test/deploy/*)"
  # In CHUNKS of DEPLOY_CHUNK_SIZE suites (default 16), cut by the same helper
  # run-regression.sh uses (#2712). The whole suite as one `forge test` built
  # one compile unit that peaked at 14.7 GB of solc on CI's 16 GB runner,
  # which a few more deploy tests would have pushed out of memory; two chunks
  # peaked under 10 GB, measured cold. Sizing by files rather than a fixed
  # chunk COUNT means the suite gains chunks as it grows instead of its
  # chunks growing back toward the old peak. Lower it if a chunk ever runs
  # out of memory; every chunk runs even after one fails, so one red run
  # reports every failing suite.
  #
  # `-vv` so PASSING tests print their logs. `FacetSizeLimitTest`'s headroom
  # report (#1780) always passes by design — it reports facets running out of
  # EIP-170 room rather than failing them — and Foundry hides logs from passing
  # tests below `-vv`. Without this the report is invisible in exactly the
  # green run it exists to inform, which is the whole point of it.
  DEPLOY_OK=1
  if ! DEPLOY_GLOBS_OUT=$(deploy_sanity_globs "$DEPLOY_SUITES_PER_CHUNK"); then
    DEPLOY_OK=0
  else
    mapfile -t DEPLOY_GLOBS <<<"$DEPLOY_GLOBS_OUT"
    echo "  ${#DEPLOY_GLOBS[@]} chunk(s)"
    i=0
    for glob in "${DEPLOY_GLOBS[@]}"; do
      i=$((i+1))
      echo "  ── chunk $i/${#DEPLOY_GLOBS[@]}: $glob"
      if ! forge test --match-path "$glob" -vv; then
        echo "  ✗ deploy-sanity chunk $i failed: $glob" >&2
        DEPLOY_OK=0
      fi
    done
  fi
  if (( DEPLOY_OK )); then
    echo "  ✓ FacetSizeLimitTest + SelectorCoverageTest pass"
  else
    echo "  ✗ deploy-sanity suite failed — a facet is over EIP-170, a" >&2
    echo "    facet selector is not cut into the Diamond, or two" >&2
    echo "    selectors collide. See the test output above (UNCUT /" >&2
    echo "    COLLISION lines name the offending functions)." >&2
    FAIL=1
  fi
fi

# ── 2b. Sanctions frozen-claimant register-coverage (source scan, #1132) ──
# Complements the compiled-artifact deploy-sanity suite above with a SOURCE
# scan: every deferred-claim / held-credit write in src/ must be co-located
# with a side-matched fail-closed frozen-claimant register (S10 central
# enforcement). Fails the gate on any un-registered write.
echo
echo "[predeploy 2b/4] sanctions register-coverage guardrail (#1132)"
if command -v node >/dev/null 2>&1; then
  if node "$SCRIPT_DIR/check-sanctions-register-coverage.mjs"; then
    : # the script prints its own ✓ line
  else
    echo "  ✗ a deferred-claim / held write is missing its co-located" >&2
    echo "    fail-closed frozen-claimant register (S10) — see the" >&2
    echo "    offenders above." >&2
    FAIL=1
  fi
else
  echo "  · node not installed — skipping (CI's contracts-fast job enforces it)"
fi

# ── 2c. Retired availability-formula guardrail (#1577) ────────────────
# The per-chain commitment bound is subtraction-first. Two retired shapes keep
# reappearing in comments — the pre-B3 bare form and the overflow-prone
# addition form — and prose failed to hold the line three times inside a single
# PR. This makes the claim executable instead of asserted; see the script header
# for the history that motivated it.
echo
echo "[predeploy 2c/4] retired availability-formula guardrail (#1577)"
if command -v python3 >/dev/null 2>&1; then
  if python3 "$SCRIPT_DIR/check-commitment-formula.py"; then
    : # the script prints its own OK line
  else
    echo "  ✗ a comment states a retired availability form — see above." >&2
    echo "    Correct shapes: sat(consumed - released) <= reported, and" >&2
    echo "    reported - sat(consumed - released) - netRepatriationDraw." >&2
    FAIL=1
  fi
else
  # FAIL CLOSED. A deploy gate that silently drops a check when an interpreter
  # is missing is not a gate. CI having python3 does not cover local source
  # drift after the checked commit, which is exactly when this runs.
  echo "  ✗ python3 not installed — this guard is a REQUIRED predeploy" >&2
  echo "    dependency and cannot be skipped. Install python3." >&2
  FAIL=1
fi

# ── 3. Deploy shell-script lint ───────────────────────────────────────
echo
echo "[predeploy 3/4] deploy shell-script lint"
DEPLOY_SH=(deploy-chain.sh deploy-testnet.sh deploy-mainnet.sh)

# 3a. bash -n syntax.
for s in "${DEPLOY_SH[@]}"; do
  if bash -n "$SCRIPT_DIR/$s" 2>/dev/null; then
    echo "  ✓ $s — bash -n syntax OK"
  else
    echo "  ✗ $s — bash -n syntax error" >&2
    FAIL=1
  fi
done

# 3b. shellcheck (error severity only) — advisory if not installed.
if command -v shellcheck >/dev/null 2>&1; then
  for s in "${DEPLOY_SH[@]}"; do
    if shellcheck --severity=error "$SCRIPT_DIR/$s"; then
      echo "  ✓ $s — shellcheck (error severity) clean"
    else
      echo "  ✗ $s — shellcheck found error-level issues" >&2
      FAIL=1
    fi
  done
else
  echo "  · shellcheck not installed — skipping (install it for deeper lint)"
fi

# 3c. Each deploy script must orchestrate the Diamond deploy.
for s in "${DEPLOY_SH[@]}"; do
  if grep -q 'DeployDiamond.s.sol' "$SCRIPT_DIR/$s"; then
    echo "  ✓ $s — references DeployDiamond.s.sol"
  else
    echo "  ✗ $s — no reference to DeployDiamond.s.sol (renamed/removed?)" >&2
    FAIL=1
  fi
done

# 3c-ante. #1938 r11 — RUN each operator script's early path. `bash -n` parses
# and cannot see an unset variable: `pause-all-chains.sh` shipped with an
# uninitialised sentinel and aborted with "unbound variable" in every mode,
# including the incident path, while `bash -n` reported it clean.
if bash "$SCRIPT_DIR/check-scripts-run.sh"; then
  :
else
  echo "  x an operator script dies on unbound state" >&2
  FAIL=1
fi

# 3c-bis. #1932 / #1938 — `.env` must be read as DATA, never sourced. Sourcing
# executes it in the deploy shell, and three review rounds showed no amount of
# ordering or restoring survives that: the file could redefine the restore
# list, `readonly` a target, `set +e`, replace `printf`, or `set -- …` to
# supply the command line itself. `lib/load-env.sh` reads plain NAME=value.
if command -v python3 >/dev/null 2>&1; then
  if python3 "$SCRIPT_DIR/check-env-is-data.py"; then
    :
  else
    echo "  x a script sources .env instead of reading it as data" >&2
    FAIL=1
  fi
else
  echo "  · python3 not installed — skipping .env data-load check"
fi

# 3d. Provenance-stamp ordering (#1490). Any script that writes a
# `monorepoCommit` stamp must snapshot the working-tree state BEFORE it
# writes its own output — otherwise the dirty marker is set on every run by
# the script's own artifacts and distinguishes nothing, which is exactly the
# state #1490 found: six of the seven stamping scripts, six always-dirty
# stamps. (The seventh, `exportAbis.sh`, writes into a SIBLING checkout, so
# its own output never dirtied the tree it tested — it was correct, and is
# held to the same idiom only so no script here is a special case.)
#
# Checks the property DIRECTLY rather than by counting `git diff` calls. An
# earlier revision grepped for the literal `git diff --quiet`, which matched
# only the explanatory COMMENTS — every real call is spelled
# `git -C "$SOMEWHERE" diff --quiet HEAD`, so the check was counting its own
# prose and would have passed a late recomputation written the way the
# scripts actually write it (Codex #1495 r1 P2). Counting was also the wrong
# idea outright: `deploy-mainnet.sh` legitimately calls `git diff --quiet` a
# second time to REFUSE a dirty mainnet deploy, which is a gate, not a stamp.
#
# So instead: find the variable actually interpolated into the stamp, and
# require that it is assigned exactly once, from the snapshot, and that the
# snapshot precedes the first write.
#
# COVERAGE LIMIT, stated rather than implied: "first write" is found by
# looking for `forge inspect`, `contract_abi `, `python3 - `, `jq ` and `cat > "$`. A script
# writing by some other means is checked for the idiom but NOT for ordering.
# Widen the pattern rather than trusting silence.
# Discovery keys on the SHAPE of the emission, never on the NAMES of the
# interpolated variables (Codex #1495 r5 P2). Matching a variable containing
# `DIRTY` meant an ordinary rename silently dropped a script from this list
# while the non-empty check stayed green — so a rename bypassed every
# predicate below without a single failure. Discovery finds the file; the
# parser below validates the variables.
STAMPING_SH=()
while IFS= read -r f; do STAMPING_SH+=("$(basename "$f")"); done < <(
  grep -rlE 'monorepoCommit"?:? "?\$' "$SCRIPT_DIR"/*.sh 2>/dev/null \
    | grep -v '/predeploy-check\.sh$' | sort
)
if [ ${#STAMPING_SH[@]} -eq 0 ]; then
  echo "  ✗ no provenance-stamping scripts matched — pattern drifted?" >&2
  FAIL=1
else
  for s in "${STAMPING_SH[@]}"; do
    f="$SCRIPT_DIR/$s"
    # The dirty variable is the SECOND interpolation in the stamp value.
    # EVERY emission, not just the first (Codex #1495 r7 P2).
    # The retired subgraph export stamped twice — an ABI bundle and a
    # per-chain manifest — so a `head -1` parser validated one pair and let a
    # second, independently-assigned pair bypass every predicate. Scripts that
    # stamp more than once are exactly where a refactor would introduce a late
    # read, since the second emission is the one nobody remembers.
    dirty_vars="$(sed -nE 's/.*monorepoCommit"?:? "?\$[A-Za-z_][A-Za-z0-9_]*\$([A-Za-z_][A-Za-z0-9_]*).*/\1/p' "$f" | sort -u)"
    commit_vars="$(sed -nE 's/.*monorepoCommit"?:? "?\$([A-Za-z_][A-Za-z0-9_]*)\$[A-Za-z_][A-Za-z0-9_]*.*/\1/p' "$f" | sort -u)"
    dirty_var="$(echo "$dirty_vars" | head -1)"
    # The COMMIT half must be pinned with the snapshot too (Codex #1495 r3
    # P2). Pairing an early dirty reading with a late `rev-parse` lets a
    # commit landing in between attribute output to a commit that did not
    # produce it — and that half went unchecked for a whole round because the
    # guard only knew about the dirty half.
    commit_var="$(echo "$commit_vars" | head -1)"
    # Any emission whose variables are NOT the ones validated below is an
    # unvalidated second stamp; reject rather than silently ignore it.
    # Count emissions BEFORE parsing pairs (Codex #1495 r8 P2): an emission
    # that drops its dirty interpolation matches neither regex, so it vanished
    # from both sets and the remaining valid stamp kept everything looking
    # green. A stamp with no dirty half is exactly the regression worth
    # catching, and it was the one shape that could hide from the checker.
    emissions="$(grep -cE 'monorepoCommit"?:? "?\$' "$f" || true)"
    pairs="$(grep -cE 'monorepoCommit"?:? "?\$[A-Za-z_][A-Za-z0-9_]*\$[A-Za-z_]' "$f" || true)"
    extra_pairs=0
    [ "$emissions" -eq "$pairs" ] || extra_pairs=1
    for v in $dirty_vars; do [ "$v" = "$dirty_var" ] || extra_pairs=1; done
    for v in $commit_vars; do [ "$v" = "$commit_var" ] || extra_pairs=1; done
    # Anchor on the ACTUAL git state read, not the empty initializer (Codex
    # #1495 r2 P2). Anchoring on `TREE_DIRTY_AT_START=""` meant an edit that
    # left the initializer early while moving the `git diff` conditional after
    # the first write still passed — the same mistake as the guard this
    # replaced, which anchored on a grep for prose instead of the command.
    # `TREE_DIRTY_AT_START=" (dirty)"` sits INSIDE that conditional, so it
    # moves with it.
    snap_line="$(grep -n '^[[:space:]]*TREE_DIRTY_AT_START=" (dirty)"' "$f" | head -1 | cut -d: -f1)"
    snap_init="$(grep -c '^TREE_DIRTY_AT_START=""' "$f" || true)"
    # ANY reset to empty, at any indentation, anywhere (Codex #1495 r5 P2).
    # Counting only the column-zero initializer let a later
    # `if true; then TREE_DIRTY_AT_START=""; fi` clear a dirty run while every
    # other predicate stayed green — a dirty tree stamped clean, the precise
    # outcome this guard exists to prevent.
    # Count EVERY assignment-to-empty anywhere in the file and require exactly
    # one — the column-zero initializer. Anything else is a reset. A first
    # attempt enumerated the shapes a reset might take (leading whitespace, or
    # after a `;`) and missed `if true; then TREE_DIRTY_AT_START=""; fi`
    # entirely, which is why this counts rather than pattern-matches: an
    # enumeration of bad forms is only ever as good as the imagination behind
    # it, whereas "exactly one, in the right place" has no gaps.
    snap_empty_total="$(grep -cF 'TREE_DIRTY_AT_START=""' "$f" || true)"
    # The COMMIT snapshot needs the same placement check as the dirty one
    # (Codex #1495 r6 P2): verifying that the stamp derives from
    # TREE_COMMIT_AT_START says nothing about WHERE that variable is
    # populated, so moving its assignment late restored the very late-read
    # this check exists to forbid.
    commit_snap_line="$(grep -n '^TREE_COMMIT_AT_START=' "$f" | head -1 | cut -d: -f1)"
    commit_snap_total="$(grep -oE '(^|[;[:space:]])TREE_COMMIT_AT_START=' "$f" | wc -l | tr -d ' ')"
    first_write="$(grep -nE 'forge inspect|contract_abi |python3 - |jq |cat > "\$' "$f" \
      | grep -v '^[0-9]*:#' | head -1 | cut -d: -f1)"
    if [ "$extra_pairs" -ne 0 ]; then
      echo "  ✗ $s — emits more than one provenance stamp with DIFFERENT variables; every emission must use the validated pair (#1490)" >&2
      FAIL=1
      continue
    fi
    if [ -z "$dirty_var" ]; then
      echo "  ✗ $s — cannot identify the stamp's dirty variable (#1490)" >&2
      FAIL=1
      continue
    fi
    # Every assignment of that variable, anywhere in the file.
    # Counted anywhere on the LINE, not just at line start (Codex #1495 r6 P2).
    # A line-anchored count missed `if true; then DIRTY=""; fi`, so an inline
    # reset forced the stamp clean with every predicate green. Same defect I
    # had already fixed for the snapshot variable and not for these two —
    # fixing one instance of a class and leaving its siblings, again.
    assigns="$(grep -oE "(^|[;[:space:]])${dirty_var}=" "$f" | wc -l | tr -d ' ')"
    commit_from_snap="$(grep -cE "^[[:space:]]*${commit_var}=\"\\\$TREE_COMMIT_AT_START\"" "$f" || true)"
    # TOTAL assignments too, symmetric with the dirty variable (Codex #1495 r4
    # P2). Checking only "is assigned from the snapshot once" let a LATE
    # reassignment from `rev-parse` sit alongside it and pass — the same
    # half-a-property blind spot that let the commit half through in r3.
    commit_assigns="$(grep -oE "(^|[;[:space:]])${commit_var}=" "$f" | wc -l | tr -d ' ')"
    from_snap="$(grep -cE "^[[:space:]]*${dirty_var}=\"\\\$TREE_DIRTY_AT_START\"" "$f" || true)"
    if [ -z "$snap_line" ] || [ "$snap_init" -ne 1 ] || [ "$snap_empty_total" -ne 1 ]; then
      echo "  ✗ $s — stamps monorepoCommit but has no TREE_DIRTY_AT_START snapshot (#1490)" >&2
      FAIL=1
    elif [ "$assigns" -ne 1 ] || [ "$from_snap" -ne 1 ]; then
      echo "  ✗ $s — \$$dirty_var must be assigned exactly once, from the snapshot (found $assigns assignment(s), $from_snap from snapshot) (#1490)" >&2
      FAIL=1
    elif [ -z "$commit_snap_line" ] || [ "$commit_snap_total" -ne 1 ] \
         || { [ -n "$first_write" ] && [ "$commit_snap_line" -gt "$first_write" ]; }; then
      echo "  ✗ $s — TREE_COMMIT_AT_START must be assigned exactly once, before the first write (#1490)" >&2
      FAIL=1
    elif [ "$commit_from_snap" -ne 1 ] || [ "$commit_assigns" -ne 1 ]; then
      echo "  ✗ $s — \$$commit_var must be pinned from \$TREE_COMMIT_AT_START, not re-read at stamp time (#1490)" >&2
      FAIL=1
    elif [ -n "$first_write" ] && [ "$snap_line" -gt "$first_write" ]; then
      echo "  ✗ $s — the git state read at line $snap_line comes AFTER the first write at line $first_write (#1490)" >&2
      FAIL=1
    else
      echo "  ✓ $s — stamp derives from a snapshot taken before the first write"
    fi
  done
fi

# 3d. Stale LayerZero deploy-residue guard. T-068 Phase 6.4 stripped the
#     old LZ deploy variables when the cross-chain layer moved to CCIP,
#     and the follow-up sweep removed the last of it: the eid resolver and
#     its `lzEid` artifact stamp, the dead `.env.example` blocks for
#     deleted scripts, and the LZ inherited-event allowlist.
#
#     `lzEid` IS now banned — it used to be tolerated as "inert chain
#     metadata", but nothing read it, the typed deployment loader already
#     documented it as gone, and an artifact key naming a retired
#     transport is exactly the kind of thing that gets copied forward.
#     `LayerZero` in prose is still allowed: the migration comments that
#     explain why a thing is shaped the way it is are worth keeping.
#
#     `.env.example` is scanned too. It is not a deploy script, but it is
#     what an operator copies, and so is the committed settings file its
#     settings moved to (#5225). It was the worst offender — it shipped
#     LZ_ENDPOINT_* and a whole fixed-rate-buy block for deleted scripts
#     while omitting every CCIP_* variable the current deploy requires.
#     The scanned SET matters as much as the pattern. `lzEid` /
#     `lzEidForChain` can only come back from the artifact writer, the
#     deploy script that calls it, or a committed artifact — none of
#     which are shell wrappers. Scanning only the wrappers would have
#     made those two patterns decorative: they would never have matched
#     anything, and the guard would have reported success for a residue
#     it structurally could not see. So the writer, `DeployDiamond`, the
#     per-chain artifacts and the consolidated bundle are all in scope.
LZ_RESIDUE='BASE_EID|LOCAL_EID|RewardOApp|OFTAdapter|LZ_ENDPOINT|REMOTE_EID|LOCAL_OAPP|lzEid|lzEidForChain|VPFI_BUY_RECEIVER_EID|WireVPFIPeers'
LZ_SCAN=(
  "${DEPLOY_SH[@]}"
  "../.env.example"
  "../deployments/testnets.settings.env"
  "lib/Deployments.sol"
  "DeployDiamond.s.sol"
)
# Committed deployment artifacts + the bundle every consumer imports.
while IFS= read -r _f; do
  LZ_SCAN+=("${_f#"$SCRIPT_DIR/"}")
done < <(ls "$SCRIPT_DIR"/../deployments/*/addresses.json 2>/dev/null)
LZ_SCAN+=("../../packages/contracts/src/deployments.json")

# Comment lines are exempt: a note saying "this variable is gone, do not
# carry it forward" must be allowed to name the thing it retires. The
# comment syntax is per-language — the scan set spans shell, Solidity and
# JSON. Getting this wrong in the strict direction is the dangerous one:
# a Solidity migration note like `// lzEid was removed` would fail every
# preflight, and the fix a hurried operator reaches for is deleting the
# note rather than the residue.
#
# JSON has no comment syntax, so its filter is the shell one (matching
# nothing) — correct by construction: a key in an artifact is never a
# comment.
_lz_hits() {
  case "$1" in
    *.sol) grep -nE "$LZ_RESIDUE" "$1" | grep -vE '^[0-9]+:[[:space:]]*(//|/\*|\*)' ;;
    *)     grep -nE "$LZ_RESIDUE" "$1" | grep -vE '^[0-9]+:[[:space:]]*#' ;;
  esac
}
for s in "${LZ_SCAN[@]}"; do
  [ -f "$SCRIPT_DIR/$s" ] || continue
  if _lz_hits "$SCRIPT_DIR/$s" >/dev/null 2>&1; then
    echo "  ✗ $s — stale LayerZero deploy residue (removed in T-068" >&2
    echo "    Phase 6.4 — the CCIP migration):" >&2
    _lz_hits "$SCRIPT_DIR/$s" | sed 's/^/      /' >&2
    FAIL=1
  else
    echo "  ✓ $s — no stale LayerZero deploy residue"
  fi
done

# ── 4. ABI-export-in-sync ─────────────────────────────────────────────
echo
echo "[predeploy 4/4] committed ABIs match the compiled contracts"
if ! command -v jq >/dev/null 2>&1; then
  echo "  ✗ jq not installed — required to compare ABIs" >&2
  FAIL=1
else
  # Compare one committed per-facet ABI JSON against step 1's build.
  # A non-facet JSON (no resolvable contract) is skipped.
  #
  # `hard` arg: 1 = drift fails the gate (frontend ABIs ship inside this
  # monorepo, so a contract deploy must not outrun them); 0 = drift is
  # advisory only (the keeper bot is a separately-deployed sibling repo —
  # its ABIs are re-synced and redeployed on their own cadence, so a
  # contract deploy must not be hard-blocked on that repo's state, but
  # the operator is still told to re-sync it).
  # Drift is classified (lib/abi-drift.sh, #1564): `calls` when a
  # function's selector, arguments or result changed, `decode` when only the
  # error/event list did. A hard dir fails on either. An advisory dir warns on
  # call drift and only NOTES decode drift, because the shared error list
  # changes on nearly every contract PR and a permanent warning hides the
  # call drift that actually breaks the keeper bot.
  # shellcheck source=lib/abi-drift.sh
  source "$SCRIPT_DIR/lib/abi-drift.sh"
  # shellcheck source=lib/contract-abi.sh
  source "$SCRIPT_DIR/lib/contract-abi.sh"
  # Step 1's build is what is compared; without one, forge compiles again.
  compiled_abi() {
    if [ "$BUILD_OK" -eq 1 ]; then contract_abi "$1"; else forge inspect "$1" abi --json; fi
  }
  # A 5th argument names the facet manifest of a SPLIT directory (#4443):
  # there a facet's file holds its functions only, and the errors and events
  # every facet shares are written once in _shared.json. For a facet the
  # comparison is then its functions against the compiled functions, and its
  # compiled errors and events must each be in the committed shared list.
  # After the loop the shared list must hold nothing that no compiled facet
  # (or the Diamond proxy) declares, so the list is held exactly both ways.
  check_abi_dir() {
    local label="$1" dir="$2" hard="$3" export_script="$4" manifest="${5:-}" \
      drift=0 decode_drift=0 checked=0
    if [ ! -d "$dir" ]; then
      echo "  · $label — $dir not present, skipping"
      return 0
    fi
    local tmp_committed tmp_fresh tmp_shared="" tmp_seen="" split_facets=""
    tmp_committed="$(mktemp)"
    tmp_fresh="$(mktemp)"
    if [ -n "$manifest" ]; then
      tmp_shared="$(mktemp)"
      tmp_seen="$(mktemp)"
      split_facets=" $(jq -r '.facets[]' "$manifest" | tr '\n' ' ') "
      local rel_s
      rel_s="$(git -C "$dir" ls-files --full-name -- _shared.json 2>/dev/null)"
      if [ -z "$rel_s" ] || ! git -C "$dir" show "HEAD:$rel_s" >"$tmp_shared" 2>/dev/null; then
        echo "  ✗ $label — the shared error and event list _shared.json is not committed" >&2
        echo '[]' >"$tmp_shared"
        drift=$((drift + 1))
      fi
      local proxy_name proxy_abi
      for proxy_name in $(jq -r '.proxy[]?' "$manifest"); do
        if proxy_abi="$(compiled_abi "$proxy_name" 2>/dev/null)"; then
          printf '%s' "$proxy_abi" \
            | jq -c '.[] | select(.type == "error" or .type == "event")' >>"$tmp_seen"
        fi
      done
    fi
    local f name fresh
    for f in "$dir"/*.json; do
      [ -e "$f" ] || continue
      name="$(basename "$f" .json)"
      # Allowlisted non-contract metadata files — intentionally not ABIs.
      # _shared is the split directory's shared list, checked below.
      case "$name" in _source|deployments|_shared) continue ;; esac
      # The keeper bot's Diamond error set (exportAbis.sh) is the errors of
      # the combined Diamond ABI, which the frontend check above holds to
      # the compiled facets; compare it with those, as decode drift only.
      if [ "$name" = "DiamondErrors" ]; then
        local rel_e
        rel_e="$(git -C "$dir" ls-files --full-name -- "$name.json" 2>/dev/null)"
        [ -n "$rel_e" ] || continue
        checked=$((checked + 1))
        git -C "$dir" show "HEAD:$rel_e" >"$tmp_committed" 2>/dev/null || : >"$tmp_committed"
        jq '[.[] | select(.type == "error")]' "$REPO_ROOT/packages/contracts/src/diamondAbi.json" >"$tmp_fresh"
        if [ "$(abi_drift_kind "$tmp_committed" "$tmp_fresh")" != none ]; then
          if [ "$hard" -eq 1 ]; then
            echo "  ✗ $label — committed $name.json is stale vs the Diamond's errors" >&2
            drift=$((drift + 1))
          else
            echo "  · $label — committed $name.json lists other errors than the Diamond" \
              "(revert decoding only)"
            decode_drift=$((decode_drift + 1))
          fi
        fi
        continue
      fi
      if ! fresh="$(compiled_abi "$name" 2>/dev/null)"; then
        # No resolvable contract for this JSON. For a hard dir that is a
        # failure — a facet renamed/removed but its committed ABI left
        # behind would otherwise ship stale selectors while the gate
        # stayed green. For an advisory dir, skip quietly.
        if [ "$hard" -eq 1 ]; then
          echo "  ✗ $label — $name.json has no resolvable contract" >&2
          echo "    (facet renamed/removed? delete the stale JSON, or" >&2
          echo "    allowlist it in predeploy-check.sh)" >&2
          drift=$((drift + 1))
        fi
        continue
      fi
      # Compare the COMMITTED content (git HEAD) against the compiled ABI,
      # not the working-tree file. The deploy's consumers receive the
      # committed/published package, not the local working tree — a
      # regenerated-but-uncommitted JSON would otherwise read in-sync
      # here while the committed state is still stale.
      local rel
      rel="$(git -C "$dir" ls-files --full-name -- "$name.json" 2>/dev/null)"
      if [ -z "$rel" ]; then
        # Untracked — reported by the FACETS cross-check below as
        # "present but UNTRACKED". Skip the content compare (no committed
        # content to read).
        continue
      fi
      checked=$((checked + 1))
      git -C "$dir" show "HEAD:$rel" >"$tmp_committed" 2>/dev/null || : >"$tmp_committed"
      if [ -n "$split_facets" ] && [ "${split_facets#* "$name" }" != "$split_facets" ]; then
        # A facet of a split directory: its own entries against the file,
        # its errors and events against the shared list.
        printf '%s' "$fresh" \
          | jq '[.[] | select(.type != "error" and .type != "event")]' >"$tmp_fresh"
        printf '%s' "$fresh" \
          | jq -c '.[] | select(.type == "error" or .type == "event")' >>"$tmp_seen"
        local missing
        missing="$(printf '%s' "$fresh" | jq -r --slurpfile sh "$tmp_shared" '
          .[] | select(.type == "error" or .type == "event") | . as $e
          | select(any($sh[0][]; $e == .) | not) | "\(.type) \(.name)"')"
        if [ -n "$missing" ]; then
          echo "  ✗ $label — the shared list lacks $name's compiled entries:" >&2
          printf '%s\n' "$missing" | sed 's/^/      /' >&2
          drift=$((drift + 1))
        fi
      else
        printf '%s' "$fresh" >"$tmp_fresh"
      fi
      case "$(abi_drift_kind "$tmp_committed" "$tmp_fresh")" in
        none) ;;
        decode)
          if [ "$hard" -eq 1 ]; then
            echo "  ✗ $label — committed $name.json is stale vs the compiled ABI (error/event list)" >&2
            drift=$((drift + 1))
          else
            echo "  · $label — committed $name.json lists other errors/events than the compiled ABI" \
              "(revert and event decoding only; every function matches)"
            decode_drift=$((decode_drift + 1))
          fi
          ;;
        *)
          if [ "$hard" -eq 1 ]; then
            echo "  ✗ $label — committed $name.json is stale vs the compiled ABI" >&2
          else
            echo "  ⚠ $label — committed $name.json is stale vs the compiled ABI: a function's" >&2
            echo "    selector, arguments or result differs, so the bot's calls may not match" >&2
          fi
          drift=$((drift + 1))
          ;;
      esac
    done
    if [ -n "$manifest" ]; then
      # Every shared entry must be declared by some compiled facet or the
      # proxy: a stale one would decode a revert no contract can raise.
      local extra
      extra="$(jq -r --slurpfile seen <(jq -s '.' "$tmp_seen") '
        .[] | . as $e | select(any($seen[0][]; $e == .) | not)
        | "\(.type) \(.name)"' "$tmp_shared")"
      if [ -n "$extra" ]; then
        echo "  ✗ $label — _shared.json carries entries no compiled contract declares:" >&2
        printf '%s\n' "$extra" | sed 's/^/      /' >&2
        drift=$((drift + 1))
      fi
      rm -f "$tmp_shared" "$tmp_seen"
    fi
    rm -f "$tmp_committed" "$tmp_fresh"
    # Cross-check the directory against the export script's `FACETS=(...)`
    # list — catch a required ABI that is missing OR present-but-untracked.
    # The loop above only sees files that exist, so a missing one would
    # otherwise pass silently; and consumers receive the committed /
    # published package state, not the local working tree, so a
    # generated-but-uncommitted JSON must not pass either — require the
    # file to be git-tracked.
    if [ -n "$export_script" ] && [ -f "$export_script" ]; then
      local expected why
      for expected in $(sed -n '/FACETS=(/,/^)/p' "$export_script" \
                          | grep -oE '"[A-Za-z0-9_]+"' | tr -d '"'); do
        git -C "$dir" ls-files --error-unmatch -- "$expected.json" \
          >/dev/null 2>&1 && continue
        if [ -f "$dir/$expected.json" ]; then
          why="present but UNTRACKED (not committed)"
        else
          why="MISSING"
        fi
        if [ "$hard" -eq 1 ]; then
          echo "  ✗ $label — required ABI $expected.json is $why" >&2
        else
          echo "  ⚠ $label — required ABI $expected.json is $why" >&2
        fi
        drift=$((drift + 1))
      done
    fi
    if [ "$drift" -eq 0 ] && [ "$decode_drift" -eq 0 ]; then
      echo "  ✓ $label — $checked facet ABI(s) in sync"
    elif [ "$drift" -eq 0 ]; then
      echo "  ✓ $label — every function in $checked facet ABI(s) matches; $decode_drift list(s)"
      echo "    other errors/events, so some reverts decode as raw bytes until the next"
      echo "    keeper-bot ABI sync (exportAbis.sh)"
    elif [ "$hard" -eq 1 ]; then
      echo "    re-run exportFrontendAbis.sh and commit the result" >&2
      FAIL=1
    else
      echo "    advisory — re-sync the keeper-bot repo (exportAbis.sh)" >&2
      echo "    before the keeper bot is redeployed; not a" >&2
      echo "    contract-deploy blocker." >&2
    fi
  }
  check_abi_dir "frontend ABIs" \
    "$REPO_ROOT/packages/contracts/src/abis" 1 \
    "$SCRIPT_DIR/exportFrontendAbis.sh" \
    "$REPO_ROOT/packages/contracts/scripts/diamond-facets.json"
  check_abi_dir "keeper-bot ABIs" \
    "$REPO_ROOT/../vaipakam-keeper-bot/src/abis" 0 \
    "$SCRIPT_DIR/exportAbis.sh"
fi

# ── [4b] deployments.json facet-key drift (#1356) ────────────────────
# Every facet key a deploy script writes into addresses.json
# (`Deployments.writeFacet("<key>", ...)`) must exist as a typed field on
# the TS `Deployment` type — an untyped key is invisible to every consumer
# of `@vaipakam/contracts/deployments` (frontend + the three Workers), so
# the deploy would record an address nobody can read. Hard failure.
# The reverse direction (typed keys no script writes) is advisory: some
# fields are written by chain-specific tooling outside script/*.s.sol.
echo
echo "[predeploy 4b] deploy-script facet keys match the TS Deployment type"
DEPLOYMENTS_TS="$REPO_ROOT/packages/contracts/src/deployments.ts"
if [ ! -f "$DEPLOYMENTS_TS" ]; then
  echo "  · $DEPLOYMENTS_TS not present, skipping"
else
  # Two call shapes write facet keys: literal `writeFacet("<key>", ...)`
  # AND the in-place refresh path's `Item("<key>", ...)` entries, whose
  # keys reach writeFacet through a variable (`items[i].key`) — harvesting
  # only the literal writeFacet calls would let a typo'd refresh key bypass
  # the hard gate entirely (Codex #1411 r1).
  # Newline-tolerant (Codex #1411 r2): several refresh entries wrap the
  # key onto the line after `Item(`, so the sources are flattened before
  # matching — a single-line grep silently omitted those keys.
  WRITTEN_KEYS="$(cat "$SCRIPT_DIR"/*.s.sol | tr '\n' ' ' \
    | grep -oE '(writeFacet|Item)\(\s*"[A-Za-z0-9]+"' \
    | sed -E 's/.*"([A-Za-z0-9]+)".*/\1/' | sort -u)"
  TYPED_KEYS="$(grep -oE '^[[:space:]]+[A-Za-z0-9]+Facet\?' "$DEPLOYMENTS_TS" \
    | sed -E 's/[[:space:]]+//; s/\?//' | sort -u)"
  MISSING="$(comm -23 <(printf '%s\n' "$WRITTEN_KEYS") <(printf '%s\n' "$TYPED_KEYS") || true)"
  if [ -n "$MISSING" ]; then
    echo "  ✗ facet keys written by deploy scripts but MISSING from the TS type:" >&2
    printf '      %s\n' $MISSING >&2
    echo "    add them to packages/contracts/src/deployments.ts (Deployment type)" >&2
    FAIL=1
  else
    echo "  ✓ every written facet key is typed on Deployment"
  fi
  UNWRITTEN="$(comm -13 <(printf '%s\n' "$WRITTEN_KEYS") <(printf '%s\n' "$TYPED_KEYS") || true)"
  if [ -n "$UNWRITTEN" ]; then
    echo "  · advisory — typed facet keys no script/*.s.sol writes:"
    printf '      %s\n' $UNWRITTEN
  fi
fi

# ── [4c] REMOVED — the facet-registry gate LIVES IN THE DEPLOY (#1800) ──
#
# This step read `DeployDiamond.s.sol` and `RefreshAllFacetsInPlace.s.sol` as
# TEXT and tried to prove that every cut facet is also recorded in the
# deployment artifact. Over four review rounds it collected thirteen separate
# ways to get a registration past it — a conditional and its body on one line, a
# braceless conditional, a `for` header whose own semicolons split the statement,
# a registration in a helper (called, uncalled, or overloaded), a member call
# resolving to a same-named local, a helper parameter shadowing an outer
# variable, a reassigned facet variable, an escaped key literal, a non-canonical
# writer with the same method name, and the generic `Deployments.writeAddress`
# reaching the same `.facets.*` namespace by a different door.
#
# Every one was real, and every fix opened the next. That is not a run of bad
# luck: proving "this registration executes, under this identity, on every
# chain" is a question about scope, control flow and aliasing, and a shell
# parser reading lines of Solidity cannot answer it. The gate was reaching a
# green verdict it had not earned, which on a pre-deploy check is worse than
# having no check — a red one gets read.
#
# What actually settles the question needs no parsing at all, and IT NOW EXISTS
# (#1800): `DeployDiamond` Step 7b reads back the artifact the run just wrote and
# requires every address `facetAddresses()` reports, the
# `diamondCutFacet` the Diamond's constructor installs included, to appear
# under some `.facets.*` key. It does not care how a registration is spelled,
# which function hosts it, what guards it, or which writer performed it.
#
# It lives in the DEPLOY rather than here, and that placement is the point. A
# first version asserted the same property from a test that deployed across a
# matrix of chain ids; review found the matrix incomplete twice running, because
# a write can be guarded on chain id, on admin≠deployer, on the treasury, on
# anything — so a matrix only ever covers what somebody enumerated. Inside the
# deploy there is no matrix to be incomplete: the conditions under test are the
# conditions in effect. This gate therefore does NOT re-check the property; a
# pre-deploy check over committed files could only reintroduce the enumeration.
#
# The thirteen MISSING writes this PR found are fixed in `DeployDiamond.s.sol`
# regardless — that was the bug. What remains outstanding is only the
# refresh-key-identity check (that `RefreshAllFacetsInPlace`'s artifact key for
# each facet equals `DeployDiamond`'s), which `RefreshScriptFacetParityTest`
# documents as out of its own scope.
# ── Verdict ───────────────────────────────────────────────────────────
echo
if [ "$FAIL" -ne 0 ]; then
  echo "✗ pre-deploy sanity check FAILED — do not deploy until the" >&2
  echo "  problems above are resolved." >&2
  exit 1
fi
if (( ${#REGRESSION_ARGS[@]} )); then
  # One shard's green says nothing about the chunks other shards hold.
  echo "✓ pre-deploy sanity check passed for THIS SHARD of the regression — not a"
  echo "  deploy verdict until run-regression.sh --verify-shards accepts every shard."
  exit 0
fi
if (( SKIP_DEPLOY_SUITES )); then
  echo "✓ pre-deploy steps passed WITHOUT the deploy-sanity suites — not a deploy"
  echo "  verdict until every chunk of --list-deploy-chunks passed too."
  exit 0
fi
echo "✓ pre-deploy sanity check passed — safe to proceed with the deploy."
if [ -n "$PREDEPLOY_START" ]; then
  start_digest=$(printf '%s' "$PREDEPLOY_START" | sed -n 's/.*"treeDigest":"\([0-9a-f]\{64\}\)".*/\1/p')
  start_context=$(printf '%s' "$PREDEPLOY_START" | sed -n 's/.*"contextDigest":"\([0-9a-f]\{64\}\)".*/\1/p')
  if [ "$MODE_FULL" -eq 1 ]; then verdict_mode=full; else verdict_mode=default; fi
  node "$SCRIPT_DIR/predeploy-verdict.mjs" record --mode "$verdict_mode" --start "$start_digest" --start-context "$start_context" \
    || echo "  · the pre-deploy verdict could not be recorded; the next step runs the check again"
fi
