#!/usr/bin/env bash
# FIRST statement, before ANY assignment: every name's DECLARATION as this
# script found it. `load_env_file` compares each `.env` name against this, and
# a declaration that has changed means the script created or reassigned it —
# the set `.env` may not replace. Declarations rather than names, because a
# name INHERITED as exported is already present and reassigning it changes no
# name and no attribute (Codex #1938 r15/r16).
__lenv_baseline="$(declare -p $(compgen -v) 2>/dev/null)"
#
# pause-all-chains.sh — production-grade simultaneous-pause helper.
#
# Scope: a real incident lever. Walks every chain under
# `contracts/deployments/` and emits the `pause()` calldata for every
# pauseable contract on every chain (Diamond + LZ OApps/OFTs), so the
# operator can fan out across N Pauser-Safe UIs in parallel.
#
# This script does NOT broadcast. The Pauser Safe is the on-chain
# authority; this script just produces the calldata + addresses. The
# value-add is generating that material from a single source
# (addresses.json) at the moment of incident, when every second
# spent looking up addresses widens the drainable window.
#
# Why standalone (not a deploy-script phase): pausing on mainnet is
# never a deploy-script side-effect; it's its own ceremony with its
# own runbook. The testnet rehearsal of this same flow lives at
# `deploy-testnet.sh --phase pause-rehearsal --mode {calldata,check,
# unpause-calldata}` so the operator practises THIS exact UX before
# they ever need it on mainnet.
#
# A September 2024 cross-chain incident lost ~$621k on Arbitrum in the gap between an
# incident detection and a sequential Safe-pause across chains. The
# 5-minute budget in the rehearsal phase encodes the learnings from
# that post-mortem; this script makes it physically possible by
# eliminating the addresses-lookup step from the critical path.
#
# Usage:
#   bash contracts/script/pause-all-chains.sh                    # all chains, calldata mode
#   bash contracts/script/pause-all-chains.sh --check            # read paused() across all chains
#   bash contracts/script/pause-all-chains.sh --unpause-calldata # inverse, post-incident cleanup
#   bash contracts/script/pause-all-chains.sh --chains base,ethereum  # subset
#
# Required env (sourced from contracts/.env if present):
#   <CHAIN>_RPC_URL  — for --check mode RPC reads. Calldata mode
#                       needs no RPC; --unpause-calldata also needs
#                       none.
#
# Settings, per chain, from the reviewed file of its networks
# (deployments/<testnets|mainnets>.settings.env, #5225), or from the
# environment, which wins:
#   PAUSER_ADDRESS          — shown beside each chain's pause calldata.
#   POST_HANDOVER, UNPAUSE_TIMELOCK_DELAY, UNPAUSE_TIMELOCK_SALT
#                           — read by --unpause-calldata, which stops when it
#                             can read neither place. Pause never stops on it.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONTRACTS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=lib/load-env.sh
source "$SCRIPT_DIR/lib/load-env.sh"
# shellcheck source=lib/deploy-env.sh
source "$SCRIPT_DIR/lib/deploy-env.sh"


# ── Args ──────────────────────────────────────────────────────────────

# Load .env BEFORE the flags below, for the same two reasons as the deploy
# wrappers (#1932 / #1938): it is read as DATA so it cannot execute, and it is
# read FIRST so a plain `CHAINS_FILTER=base` in the file cannot replace what
# the operator passed with `--chains`. It sat after this block until #1938 r5.
#
# Optional here: calldata and unpause modes need no RPC, and the --check
# branch enforces presence per-chain.
# Initialised on EVERY path. It was not, and under `set -euo pipefail` this
# script then aborted with "unbound variable" whenever `.env` was absent or
# loaded cleanly — i.e. normally. I shipped that: the assignment was added
# with a text replace I did not assert, in the same commit where I asserted
# the others, and `bash -n` cannot see an unset variable (Codex #1938 r11).
__env_load_failed=0
if [ -f "$CONTRACTS_DIR/.env" ]; then
  # NON-FATAL here, unlike the deploy wrappers. This is the emergency pause
  # path: `calldata` and `--unpause-calldata` need no RPC at all, and a
  # malformed or undocumented `.env` must not stop an operator producing
  # pause calldata during an incident (Codex #1938 r6). The `--check` branch
  # enforces per-chain RPC presence itself, so a skipped load surfaces there
  # as a specific error rather than as a silent gap.
  load_env_file "$CONTRACTS_DIR/.env" || __env_load_failed=1
fi

# Script-owned state, initialised AFTER the load — deliberately.
#
# `.env` setting `DEPLOY_ROOT`, `SENTINEL_DIR` or `PAUSE_BUDGET_S` used to
# overwrite these, which during an incident means calldata generated from the
# wrong deployment tree, a sentinel written to the wrong path, or an
# over-budget pause certified under an inflated limit (Codex #1938 r10).
#
# Assigning them after the load fixes the whole class rather than adding three
# more names to a reserved list — the loader only has to reserve what MUST
# exist before it runs (`SCRIPT_DIR`, `CONTRACTS_DIR`), and everything else is
# simply set later and wins by ordering, which is the same principle the CLI
# flags use.
DEPLOY_ROOT="$CONTRACTS_DIR/deployments"
SENTINEL_DIR="$CONTRACTS_DIR/.pause-runs"
PAUSE_BUDGET_S=300
mkdir -p "$SENTINEL_DIR"

MODE="calldata"
CHAINS_FILTER=""
SELF_TEST=0
while [ $# -gt 0 ]; do
  case "$1" in
    --check)             MODE="check" ;;
    --unpause-calldata)  MODE="unpause" ;;
    # Runs the ordinary calldata path and stops before the sentinel write. The
    # run-the-scripts guard needs the early path exercised, not an audit record
    # invented for an incident that never happened — and it was previously
    # relying on its own output truncation to stop us getting that far, which is
    # not a property of this script at all (Codex #1938 r15). A FLAG rather than
    # an environment variable, so it cannot be reached from `.env`.
    --self-test)         SELF_TEST=1 ;;
    --chains)            shift; CHAINS_FILTER="$1" ;;
    *)
      echo "Unknown flag: $1" >&2
      exit 1
      ;;
  esac
  shift
done


# A rejected `.env` is tolerable for pause calldata and NOT for unpause.
#
# Atomic staging means a rejected file imports nothing — including
# `POST_HANDOVER`. Unpause reads that to decide whether ownership has moved to
# the timelock, so an unset value silently defaults to pre-handover and the
# script would label direct calls valid after a handover (Codex #1938 r10). My
# own atomicity fix created that: partial import became no import, and the
# missing declaration then read as a safe default.
#
# Pausing is the action an incident needs and it consults no such declaration,
# so it still proceeds.
if [ "$MODE" = "unpause" ]; then
  # Validated for the mode that READS it, and whatever its source. Without this,
  # `POST_HANDOVER=true` passed the non-empty test below and then failed the
  # `= "1"` test at the emit site, labelling pre-handover direct calls valid on a
  # handed-over chain — the failure the fallback exists to prevent (r13).
  #
  # Scoped to unpause, because r13 put it before the mode dispatch and a stale
  # `.env` then aborted PAUSE calldata over a declaration the pause path never
  # reads — breaking the incident path the comment below promises still proceeds,
  # which is a worse outcome than the one being fixed (r14).
  env_assert_bool POST_HANDOVER || exit 1
fi

if [ "$__env_load_failed" = "1" ]; then
  case "$MODE" in
    unpause)
      # An explicitly EXPORTED value is trusted and the run continues: the
      # loader never applied anything from the rejected file, so this came from
      # the operator's own environment, which is the documented fallback the
      # error message itself recommends. Refusing it would tell an operator to
      # do something and then reject them for doing it (Codex #1938 r11).
      if [ -n "${POST_HANDOVER:-}" ]; then
        echo "Warning: .env was not loaded; using POST_HANDOVER from the environment." >&2
      else
        echo "Error: .env could not be loaded. It may hold a POST_HANDOVER from before" >&2
        echo "       the settings file, which chooses between direct and timelock calls." >&2
        echo "       Fix .env, or set POST_HANDOVER explicitly in the environment." >&2
        exit 1
      fi ;;
    *)
      echo "Warning: .env was not loaded; --check will report any RPC it needs." >&2 ;;
  esac
fi

# Map chain-slug → RPC env var. Mirrors deploy-{chain,mainnet,
# testnet}.sh so naming stays consistent across every script that
# touches a chain.
chain_rpc_var() {
  case "$1" in
    ethereum)        echo "ETHEREUM_RPC_URL" ;;
    base)            echo "BASE_RPC_URL" ;;
    arbitrum)        echo "ARBITRUM_RPC_URL" ;;
    optimism)        echo "OPTIMISM_RPC_URL" ;;
    polygon-zkevm)   echo "POLYGON_ZKEVM_RPC_URL" ;;
    bnb)             echo "BNB_RPC_URL" ;;
    polygon)         echo "POLYGON_RPC_URL" ;;
    base-sepolia)    echo "BASE_SEPOLIA_RPC_URL" ;;
    sepolia)         echo "SEPOLIA_RPC_URL" ;;
    arb-sepolia)     echo "ARB_SEPOLIA_RPC_URL" ;;
    op-sepolia)      echo "OP_SEPOLIA_RPC_URL" ;;
    bnb-testnet)     echo "BNB_TESTNET_RPC_URL" ;;
    polygon-amoy)    echo "POLYGON_AMOY_RPC_URL" ;;
    *)               echo "" ;;
  esac
}

# The set of networks a chain's settings file belongs to; empty for a local
# chain, which has none.
chain_network_set() {
  case "$1" in
    ethereum | base | arbitrum | optimism | polygon | polygon-zkevm | bnb) echo mainnet ;;
    *sepolia | *-testnet | *-amoy) echo testnet ;;
  esac
}

# chain_setting <slug> <NAME>: one setting for one chain. The environment wins,
# then the committed settings file of the chain's networks. Returns 1 when that
# file is missing or refused, so the caller decides what an unknown value means:
# a chain can never pass as "not handed over" because a file was not read.
chain_setting() {
  if [ -n "${!2:-}" ]; then printf '%s' "${!2}"; return 0; fi
  local set file
  set="$(chain_network_set "$1")"
  [ -n "$set" ] || return 0
  file="$(deploy_settings_file "$set")"
  [ -f "$file" ] || { echo "$file not found" >&2; return 1; }
  # In a process of its own: two sets of networks can be read in one run without
  # one's values standing in for the other's.
  ( load_env_file "$file" || exit 1; printf '%s' "${!2:-}" )
}

# ── Resolve chain list ────────────────────────────────────────────────

ALL_CHAINS=()
if [ -d "$DEPLOY_ROOT" ]; then
  while IFS= read -r d; do
    [ -z "$d" ] && continue
    ALL_CHAINS+=("$(basename "$d")")
  done < <(find "$DEPLOY_ROOT" -maxdepth 1 -mindepth 1 -type d 2>/dev/null | sort)
fi

if [ -n "$CHAINS_FILTER" ]; then
  IFS=',' read -ra CHAINS <<< "$CHAINS_FILTER"
else
  CHAINS=("${ALL_CHAINS[@]}")
fi

if [ ${#CHAINS[@]} -eq 0 ]; then
  echo "Error: no chains found under $DEPLOY_ROOT/ — has any deploy landed?" >&2
  exit 1
fi

# ── Helper: enumerate pauseable targets for a chain ───────────────────
# Echoes "key:address" lines, one per pauseable contract present in
# the chain's addresses.json. Skips canonical/mirror keys that don't
# apply to that chain (per CLAUDE.md "omit-keys policy").

list_pause_targets() {
  local slug="$1"
  local addr_file="$DEPLOY_ROOT/$slug/addresses.json"
  [ ! -f "$addr_file" ] && return 1
  # #853 Codex P2 — include the CCIP-adapter surface. `ccipMessenger` (the
  # provider-agnostic send/receive adapter) and the Base-side
  # `buybackRemittanceReceiver` both carry `GuardianPausable` with
  # `whenNotPaused`-guarded handlers; omitting them let an incident pause report
  # success while those inbound/outbound paths stayed live. `vpfiTokenPool` /
  # `vpfiPoolRateGovernor` are governed by CCIP rate-limits, not a pause switch,
  # so they stay out. Missing keys are skipped by the emptiness check below.
  # #776 — the mirror-side rewardRemittanceReceiver is a GuardianPausable
  # inbound surface (Base->mirror reward-budget deliveries); include it so an
  # incident pause actually freezes that ingress and operators can keep just it
  # paused while resuming other CCIP channels.
  # #1568 C2 (Codex #1618 r3) — the vpfi-return channel endpoints are
  # GuardianPausable send/receive controls in their own right
  # (VpfiReturnSender on mirrors, VpfiReturnReceiver on Base); without them
  # the sweep could report full containment while the repatriation channel's
  # endpoint-local pause was never engaged or verified. Role-scoped keys —
  # each chain carries exactly one; the emptiness check skips the other.
  # #937 — the canonical `vpfiToken` (Base only) is GuardianPausable too, so
  # the Pauser Safe can freeze it like the mirror tokens. Before #937 its
  # pause() was owner-only and a Pauser-Safe call would have reverted, which
  # is why it was left out.
  for KEY in diamond rewardMessenger vpfiOftAdapter vpfiMirror vpfiToken \
             ccipMessenger buybackRemittanceReceiver rewardRemittanceReceiver \
             vpfiReturnSender vpfiReturnReceiver; do
    local ADDR=$(jq -r --arg k "$KEY" '.[$k] // empty' "$addr_file" 2>/dev/null)
    # Legacy fallback: pre-T-068 deployment artifacts stored the cross-
    # chain reward messenger under the LayerZero-era key `rewardOApp`.
    # Mirrors the same fallback pattern in `deploy-testnet.sh` /
    # `deploy-mainnet.sh`. Without this, an emergency pause run against
    # older addresses.json files (which is most of them today) would
    # SILENTLY skip the reward messenger — gutting the documented
    # 5-minute containment path. Caught by Codex review on PR #272.
    if [ "$KEY" = "rewardMessenger" ] && { [ -z "$ADDR" ] || [ "$ADDR" = "null" ]; }; then
      ADDR=$(jq -r '.rewardOApp // empty' "$addr_file" 2>/dev/null)
    fi
    if [ -n "$ADDR" ] && [ "$ADDR" != "null" ]; then
      echo "$KEY:$ADDR"
    fi
  done
}

# ── Mode dispatch ─────────────────────────────────────────────────────

case "$MODE" in
  calldata)
    cat <<'BANNER'
╔══════════════════════════════════════════════════════════════════════╗
║  pause-all-chains.sh — PRODUCTION INCIDENT LEVER                     ║
║                                                                      ║
║  Sign EVERY tx below via the Pauser Safe on its respective chain.    ║
║  Fan out across N Safe UIs in parallel — DO NOT serialize.           ║
║  Budget: 5 minutes from this banner to all contracts paused.         ║
║                                                                      ║
║  After the incident is resolved, run:                                ║
║    bash contracts/script/pause-all-chains.sh --check                 ║
║      (verify all paused, confirm sub-5-min)                          ║
║    bash contracts/script/pause-all-chains.sh --unpause-calldata      ║
║      (cleanup once root cause is fixed)                              ║
╚══════════════════════════════════════════════════════════════════════╝
BANNER
    PAUSE_SELECTOR=$(cast sig 'pause()' 2>/dev/null || echo "0x8456cb59")
    RUN_ID="$(date +%Y%m%dT%H%M%S)"
    echo
    echo "Run ID:        $RUN_ID"
    echo "Started at:    $(date '+%Y-%m-%d %H:%M:%S %Z')"
    echo "Selector:      pause()  =  $PAUSE_SELECTOR"
    echo

    for slug in "${CHAINS[@]}"; do
      local_addr_file="$DEPLOY_ROOT/$slug/addresses.json"
      if [ ! -f "$local_addr_file" ]; then
        echo "── $slug — SKIPPED (no addresses.json) ──────────────────"
        continue
      fi
      echo "── $slug ───────────────────────────────────────────────────"
      pauser="$(chain_setting "$slug" PAUSER_ADDRESS)" || pauser=""
      echo "  Pauser Safe: ${pauser:-(PAUSER_ADDRESS not set — confirm against the runbook)}"
      while IFS=: read -r key addr; do
        printf "  %-22s to=%s data=%s\n" "$key" "$addr" "$PAUSE_SELECTOR"
      done < <(list_pause_targets "$slug")
      echo
    done

    # Stamp a sentinel so --check knows when this run started. One
    # sentinel per run — keeps the audit trail across multiple
    # incidents.
    if [ "$SELF_TEST" = "1" ]; then
      echo "(--self-test: stopping before the sentinel write)"
      exit 0
    fi

    SENTINEL="$SENTINEL_DIR/run-$RUN_ID.epoch"
    date +%s > "$SENTINEL"
    {
      echo "ranAt=$(date +%Y-%m-%dT%H:%M:%S%z)"
      echo "chains=${CHAINS[*]}"
    } >> "$SENTINEL"
    echo "Sentinel: $(realpath --relative-to="$CONTRACTS_DIR" "$SENTINEL")"
    echo
    echo "When all Safe txs land, run:"
    echo "  bash contracts/script/pause-all-chains.sh --check"
    ;;

  check)
    # Find the most recent sentinel — that's the run we're checking.
    LATEST=$(find "$SENTINEL_DIR" -maxdepth 1 -name 'run-*.epoch' -print 2>/dev/null \
      | sort | tail -n 1)
    if [ -z "$LATEST" ]; then
      echo "Error: no pause-run sentinel under $SENTINEL_DIR." >&2
      echo "       Did you run --calldata mode first?" >&2
      exit 1
    fi
    STARTED_AT=$(head -1 "$LATEST")
    NOW=$(date +%s)
    ELAPSED=$((NOW - STARTED_AT))

    echo "═══════════════════════════════════════════════════════════════"
    echo "pause-all-chains.sh — CHECK"
    echo "  Run sentinel:  $(basename "$LATEST")"
    echo "  Started at:    $(date -d "@$STARTED_AT" '+%Y-%m-%d %H:%M:%S %Z')"
    echo "  Elapsed:       ${ELAPSED}s   (budget: ${PAUSE_BUDGET_S}s)"
    echo "═══════════════════════════════════════════════════════════════"

    OVERALL_OK=1
    for slug in "${CHAINS[@]}"; do
      RPC_VAR=$(chain_rpc_var "$slug")
      if [ -z "$RPC_VAR" ]; then
        echo "── $slug — skipped (no RPC mapping) ───────────────────"
        continue
      fi
      RPC_URL="${!RPC_VAR:-}"
      if [ -z "$RPC_URL" ]; then
        echo "── $slug — skipped ($RPC_VAR not set in .env) ─────────"
        OVERALL_OK=0
        continue
      fi
      echo "── $slug  (via \$$RPC_VAR) ─────────────────────────────"
      while IFS=: read -r key addr; do
        PAUSED=$(cast call "$addr" 'paused()(bool)' --rpc-url "$RPC_URL" 2>/dev/null || echo "?")
        if [ "$PAUSED" = "true" ]; then
          printf "  ✓ %-22s paused=true   ($addr)\n" "$key"
        else
          printf "  ✗ %-22s paused=%s  ($addr)\n" "$key" "$PAUSED"
          OVERALL_OK=0
        fi
      done < <(list_pause_targets "$slug")
      echo
    done

    if [ "$OVERALL_OK" = "1" ] && [ "$ELAPSED" -le "$PAUSE_BUDGET_S" ]; then
      echo "✓ ALL PAUSED, ${ELAPSED}s ≤ ${PAUSE_BUDGET_S}s budget. Incident contained."
    elif [ "$OVERALL_OK" = "1" ]; then
      echo "⚠ ALL PAUSED but ${ELAPSED}s > ${PAUSE_BUDGET_S}s budget."
      echo "  The drainable window during the over-budget gap is documented in"
      echo "  the post-incident review. Tighten Safe-quorum / RPC latency before"
      echo "  the next rehearsal."
    else
      echo "✗ NOT ALL PAUSED. Investigate the unpaused contracts above."
      echo "  - Did the Safe tx revert? Check the Safe's tx history."
      echo "  - Did the Pauser Safe lack PAUSER_ROLE on this chain? Check"
      echo "    AccessControlFacet.hasRole(PAUSER_ROLE, <safe>)."
      echo "  - Did the operator paste the wrong calldata? Re-run --calldata"
      echo "    mode and compare."
      exit 1
    fi
    ;;

  unpause)
    cat <<'BANNER'
╔══════════════════════════════════════════════════════════════════════╗
║  pause-all-chains.sh — UNPAUSE (post-incident cleanup)               ║
║                                                                      ║
║  Unpause is deliberately owner-only (asymmetric-pause design): the    ║
║  Pauser Safe can pause FAST, but unpausing requires the owner. WHO    ║
║  the owner is depends on handover state — and the calldata differs:   ║
║                                                                      ║
║   • PRE-handover  (testnets / a fresh mainnet): owner = admin/Pauser  ║
║     EOA. Call unpause() DIRECTLY on each contract (first block).      ║
║   • POST-handover (mainnet cutover done): owner = governance          ║
║     TIMELOCK. Queue the batch via schedule/execute (second block) —   ║
║     never the fast Pauser path.                                       ║
║                                                                      ║
║  ONLY run this once root cause is confirmed fixed and reviewed by    ║
║  the security on-call. There is no "unpause budget" — go slow,       ║
║  verify each chain comes back healthy before unpausing the next.     ║
╚══════════════════════════════════════════════════════════════════════╝
BANNER
    UNPAUSE_SELECTOR=$(cast sig 'unpause()' 2>/dev/null || echo "0x3f4ba83a")
    ZERO32=0x0000000000000000000000000000000000000000000000000000000000000000
    # The timelock has two waits (#3828) and refuses a delay below what the
    # batch needs (safe failure). Only the Diamond's own unpause() is on its
    # restart list; this batch also unpauses the cross-chain contracts, so it
    # waits the STANDARD delay (default 7 days) unless the Pauser Safe first
    # approves its exact id as urgent (approveUrgent), which lets it run at
    # the restart delay (getMinDelay, 48h). Confirm with
    # `cast call <timelock> "requiredDelay(bytes32,address[],uint256[],bytes[])(uint256)"`.
    # Override with UNPAUSE_TIMELOCK_DELAY (e.g. 172800 after an urgent approval).
    # Read per chain below: the two sets of networks have their own settings.
    # Salt MUST be run-unique: OZ TimelockController keeps executed ops
    # registered as Done and scheduleBatch() rejects any id that already exists,
    # so a zero (constant) salt would let only the FIRST incident's unpause be
    # queued — a later identical unpause on the same target set would revert with
    # no obvious cause during a recovery window. Default to a run-specific nonce
    # (overridable); the per-chain salt below folds in the slug so each chain's
    # op id is distinct too. RUN_NONCE is stamped once so schedule + execute of a
    # given chain share the same salt.
    RUN_NONCE="$(date +%s)"
    echo
    echo "Selector:      unpause()  =  $UNPAUSE_SELECTOR"
    echo "Timelock delay: stated per chain (default 604800 s; override UNPAUSE_TIMELOCK_DELAY; must be >= the timelock's requiredDelay for the batch:"
    echo "               the standard delay, or getMinDelay once the Pauser Safe has approved the batch id as urgent)"
    echo "Salt nonce:    $RUN_NONCE (per-chain salt = keccak(vaipakam-unpause-<slug>-$RUN_NONCE); override UNPAUSE_TIMELOCK_SALT)"
    echo "Handover:      set POST_HANDOVER=1 for chains where the timelock already owns unpause"
    echo "               (makes missing-cast a hard failure; default treats it as pre-handover)"
    echo

    for slug in "${CHAINS[@]}"; do
      if [ ! -f "$DEPLOY_ROOT/$slug/addresses.json" ]; then
        echo "── $slug — SKIPPED (no addresses.json) ──────────────────"
        continue
      fi
      echo "── $slug ───────────────────────────────────────────────────"
      # Read before anything is printed as valid for this chain.
      if ! post_handover="$(chain_setting "$slug" POST_HANDOVER)" \
        || ! TL_DELAY="$(chain_setting "$slug" UNPAUSE_TIMELOCK_DELAY)" \
        || ! TL_SALT_OVERRIDE="$(chain_setting "$slug" UNPAUSE_TIMELOCK_SALT)"; then
        if [ -z "${POST_HANDOVER:-}" ]; then
          echo "Error: the settings of $slug could not be read, and POST_HANDOVER there" >&2
          echo "       chooses between direct and timelock calls. Fix the settings file," >&2
          echo "       or set POST_HANDOVER explicitly in the environment." >&2
          exit 1
        fi
        echo "Warning: the settings of $slug were not read; using the environment." >&2
        post_handover="$POST_HANDOVER"
        TL_DELAY="${UNPAUSE_TIMELOCK_DELAY:-}"
        TL_SALT_OVERRIDE="${UNPAUSE_TIMELOCK_SALT:-}"
      fi
      env_assert_bool post_handover || exit 1
      TL_DELAY="${TL_DELAY:-604800}"
      # (1) PRE-handover: direct owner call on each contract.
      echo "  [pre-handover] admin/Pauser EOA -> unpause() direct:"
      addrs=()
      while IFS=: read -r key addr; do
        printf "    %-20s to=%s data=%s\n" "$key" "$addr" "$UNPAUSE_SELECTOR"
        addrs+=("$addr")
      done < <(list_pause_targets "$slug")

      # (2) POST-handover: wrap the WHOLE set in ONE timelock batch op (atomic
      # unpause, single review window). Only when a `.timelock` is recorded AND
      # `cast` can encode the array calldata.
      tl=$(jq -r '.timelock // empty' "$DEPLOY_ROOT/$slug/addresses.json" 2>/dev/null || echo "")
      if [ -z "$tl" ]; then
        echo "  [post-handover] (no .timelock recorded — pre-handover deploy; use the direct calls above)"
      elif ! command -v cast >/dev/null 2>&1; then
        # A recorded `.timelock` does NOT by itself mean this chain is
        # post-handover: DeployTimelock records it in the contracts phase, while
        # Handover.s.sol grants UNPAUSER_ROLE / transfers Ownable ownership to it
        # only later. We can't confirm that ownership on-chain here (no cast), so
        # infer handover state from the operator's explicit POST_HANDOVER signal:
        #   - POST_HANDOVER=1 → the timelock OWNS unpause and the direct calls
        #     above are NOT executable; without cast we can't emit the required
        #     timelock calldata → abort rather than green-light an incomplete
        #     recovery plan (#857 round-7).
        #   - default (pre-handover, e.g. testnets that stay admin-owned) → the
        #     direct unpause() calls above ARE the valid path, so a missing cast
        #     is non-fatal; just note the timelock block couldn't be emitted
        #     (#857 round-8 P3).
        if [ "${post_handover:-0}" = "1" ]; then
          echo "  [post-handover] ERROR: POST_HANDOVER=1 but 'cast' is unavailable — cannot emit" >&2
          echo "  the timelock scheduleBatch/executeBatch calldata this chain requires (the direct" >&2
          echo "  calls above don't work once the timelock owns unpause). Install foundry (cast)" >&2
          echo "  and re-run. Aborting." >&2
          exit 1
        fi
        echo "  [post-handover] (cast unavailable — timelock batch calldata not emitted; the"
        echo "                  pre-handover direct calls above are valid here. If this chain is"
        echo "                  already handed over, install foundry + re-run, or set"
        echo "                  POST_HANDOVER=1 to make this a hard failure. timelock=$tl)"
      elif [ "${#addrs[@]}" -eq 0 ]; then
        echo "  [post-handover] (no pausable targets resolved for this chain)"
      else
        T=$(IFS=,; echo "${addrs[*]}")
        V=$(printf '0,%.0s' $(seq "${#addrs[@]}")); V="${V%,}"
        P=$(printf "$UNPAUSE_SELECTOR,%.0s" $(seq "${#addrs[@]}")); P="${P%,}"
        # Run-unique per-chain salt (see RUN_NONCE note above). An explicit
        # UNPAUSE_TIMELOCK_SALT override wins verbatim.
        if [ -n "$TL_SALT_OVERRIDE" ]; then
          salt="$TL_SALT_OVERRIDE"
        elif ! salt=$(cast keccak "vaipakam-unpause-${slug}-${RUN_NONCE}" 2>/dev/null); then
          echo "  ERROR: cast keccak failed computing the timelock salt for $slug — aborting." >&2
          exit 1
        fi
        # A failed encode must ABORT — emitting a `<placeholder>` that an operator
        # could paste into the timelock/Safe during a live recovery is worse than
        # a hard stop they can diagnose (bad salt / array format / cast version).
        if ! sched=$(cast calldata "scheduleBatch(address[],uint256[],bytes[],bytes32,bytes32,uint256)" \
          "[$T]" "[$V]" "[$P]" "$ZERO32" "$salt" "$TL_DELAY" 2>/dev/null); then
          echo "  ERROR: cast failed to encode scheduleBatch for $slug — aborting (check salt/array/cast version)." >&2
          exit 1
        fi
        if ! execd=$(cast calldata "executeBatch(address[],uint256[],bytes[],bytes32,bytes32)" \
          "[$T]" "[$V]" "[$P]" "$ZERO32" "$salt" 2>/dev/null); then
          echo "  ERROR: cast failed to encode executeBatch for $slug — aborting." >&2
          exit 1
        fi
        echo "  [post-handover] governance timelock ($tl) -> scheduleBatch then executeBatch:"
        echo "    salt=$salt"
        echo "    [1] queue:   to=$tl data=$sched"
        echo "    [2] execute: to=$tl data=$execd   (after >= $TL_DELAY s, same salt)"
      fi
      echo
    done
    ;;
esac
