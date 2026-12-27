#!/usr/bin/env bash
# FIRST statement, before ANY assignment (lib/load-env.sh compares against it).
__lenv_baseline="$(declare -p $(compgen -v) 2>/dev/null)"
#
# rehearse.sh — the deploy rehearsal driver (#3891, deploy rehearsal design
# §4, §11-§14, §18).
#
# Runs the REAL deploy plan, step by step, against local forks of the target
# chains, with no key, and writes a report and a verdict. It contains no deploy
# logic: every on-chain step is the deploy script's own phase, run with
# `--rehearse`.
#
# Usage (from contracts/):
#   bash script/rehearse.sh --plan <plan-file> [--network testnet|mainnet]
#                           [--run <name>] [--port-base <n>]
#                           [--save-at-budget <minutes>] [--for-signing]
#   bash script/rehearse.sh --continue <run> [--save-digest <hex>]
#                           [--save-at-budget <minutes>]
#
# --save-at-budget saves the run and stops, between two of its steps after the
# off-chain stage, before a step that might not end within that many minutes of this process's start
# (the time used so far plus one and a half times the longest step of its kind
# so far). The run's folder is then the save: --continue carries it on, in this
# checkout or in another of the same commit with the same build, settings and
# folder path. A saved run is not a result: it exits 3 and its verdict says
# "saved", which no gate accepts. --save-digest names the exact save to carry
# on (the digest the saving run printed). See script/rehearsal-save.mjs.
#
# --for-signing is the rehearsal GitHub runs and signs
# (.github/workflows/prepare-deploy.yml). It differs in two points. The
# pre-deploy check is left to that workflow's own jobs, so the verdict says
# `predeploy: "elsewhere"` and counts for nothing until signed-result.mjs
# joins it with them. And a second provider must confirm the block every fork
# was taken from (script/fork-agreement.mjs), or the run stops there.
#
# The plan is a text file, one step per line (`#` starts a comment):
#
#   chains base-sepolia arb-sepolia       the chains to fork (first line)
#   step <chain> <phase> [flags...]       a deploy-script phase on that chain
#   clock +<seconds> | clock @<unix>      move every fork to one time
#   clock armed <chain>                   move every fork to the start of the
#                                         reward day armed on <chain> (its
#                                         launch timestamp + armed day x 1
#                                         day); no move when already past it
#   clock grace <chain>                   move every fork past <chain>'s
#                                         reward grace from now (its
#                                         getRewardGraceSeconds() + 1)
#   cmd <chain> -- <command...>           a hand step, as its exact command
#                                         text, run in the chain's rehearsal
#                                         environment
#   manual <chain> -- <what>              a step with no command yet: reported
#                                         as not covered; the run stops there
#                                         and the verdict is never green
#   relay <from> <to>                     deliver pending cross-chain messages
#                                         from one fork to the other (#3892)
#
# The plan comes from the desired-state file (#3111), never typed by hand:
#   node script/deploy-plan.mjs plan deployments/testnets.desired.json \
#     --anchor today --env-file deployments/testnets.settings.env > /tmp/plan.txt
# The plan's digest is part of the verdict, and the plan's first line carries
# the desired file's hash, so the digest covers the file too.
#
# Stages, in order. Any failure stops the run, writes the report and a
# failing verdict, and stops the forks:
#   1. plan      parse and check the plan; its digest
#   2. build     the one build every step reuses (same profile and flags), the
#                storage-layout guard's build, and the pre-deploy check, once
#                for this tree
#   3. snapshot  every file in the working tree by path and content hash
#   4. forks     one fork per chain (lib/rehearsal-forks.sh), marker placed,
#                role addresses impersonated, one clock
#   5. records   the committed records copied into the run's scratch folder
#   6. steps     the plan, each step's output redacted into the run's logs
#   7. readback  the end state against the desired file the plan's first
#                line names (script/readback.mjs, #3893); a plan with no
#                desired file is not covered, so its verdict is never green
#   8. offchain  after the readback, on the state it read: the indexer's
#                local database built from zero, then on each fork the real
#                indexer pass and one tick of every keeper pass (#3894), then
#                the Workers' publish steps as dry runs. It may change the
#                forks (bot keys funded and granted their roles, blocks
#                mined) and the report lists what it changed. A plan with no
#                bundle (no abi-sync step) or no desired file is not covered
#   9. smoke     the staged positive-flow modules on each fork, with test
#                actors whose keys are made for the run, the roles signing
#                as their impersonated addresses, and every wait a step of
#                the one clock. They point the Diamond at their own mock
#                prices and tokens; the report lists what they changed
#  10. compare   nothing outside the scratch folder changed
#  11. verdict   commit, tree digest, input digest, plan digest, chain set,
#                fork blocks and time; the report lists the limits
#
# alpha05's subset (#3895) and the cross-chain smoke (one reward day and the
# platform token's round trip) join as stages when they land; until then the
# report names each as not run.
#
# Testable with stubs (rehearse.test.sh): every external command is reached
# through a variable (RH_FORGE, RH_NODE, RH_DEPLOY_SCRIPT, RH_PREDEPLOY, …),
# and RH_SKIP_FORKS=1 replaces the forks with the URLs in RH_FAKE_FORKS.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONTRACTS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$CONTRACTS_DIR/.." && pwd)"
# shellcheck source=lib/load-env.sh
source "$SCRIPT_DIR/lib/load-env.sh"
# shellcheck source=lib/deploy-env.sh
source "$SCRIPT_DIR/lib/deploy-env.sh"
# shellcheck source=lib/rehearsal-forks.sh
source "$SCRIPT_DIR/lib/rehearsal-forks.sh"
# shellcheck source=lib/predeploy-once.sh
source "$SCRIPT_DIR/lib/predeploy-once.sh"

RH_FORGE="${RH_FORGE:-forge}"
RH_BUILD_OUTPUT="${RH_BUILD_OUTPUT:-$SCRIPT_DIR/build-output.mjs}"
RH_NODE="${RH_NODE:-node}"
RH_PREDEPLOY="${RH_PREDEPLOY:-$SCRIPT_DIR/predeploy-check.sh}"
RH_LAYOUT_GUARD="${RH_LAYOUT_GUARD:-$SCRIPT_DIR/storage-layout-guard.mjs}"
RH_ENV_FILE="${RH_ENV_FILE:-$CONTRACTS_DIR/.env}"
RH_SETTINGS_FILE="${RH_SETTINGS_FILE:-}"
RH_MAX_VERDICT_AGE_HOURS="${RH_MAX_VERDICT_AGE_HOURS:-24}"
RH_READBACK="${RH_READBACK:-$SCRIPT_DIR/readback.mjs}"
RH_FORK_AGREEMENT="${RH_FORK_AGREEMENT:-$SCRIPT_DIR/fork-agreement.mjs}"
RH_LIVE_CODE="${RH_LIVE_CODE:-$SCRIPT_DIR/live-code.mjs}"

PLAN=""
NETWORK="testnet"
RUN_NAME="run-$(date -u +%Y%m%dT%H%M%SZ)"
PORT_BASE=18645
BUDGET_MIN=""
CONTINUE=0
SAVE_DIGEST=""
GIVEN_FOR_A_NEW_RUN=""
PREDEPLOY=here   # who runs the pre-deploy check: here, or elsewhere (--for-signing)
while [ $# -gt 0 ]; do
  case "$1" in
    --plan) PLAN="$2"; GIVEN_FOR_A_NEW_RUN="$1"; shift ;;
    --network) NETWORK="$2"; GIVEN_FOR_A_NEW_RUN="$1"; shift ;;
    --run) RUN_NAME="$2"; GIVEN_FOR_A_NEW_RUN="$1"; shift ;;
    --port-base) PORT_BASE="$2"; GIVEN_FOR_A_NEW_RUN="$1"; shift ;;
    --for-signing) PREDEPLOY=elsewhere; GIVEN_FOR_A_NEW_RUN="$1" ;;
    --save-at-budget) BUDGET_MIN="$2"; shift ;;
    --continue) CONTINUE=1; RUN_NAME="$2"; shift ;;
    --save-digest) SAVE_DIGEST="$2"; shift ;;
    -h | --help) sed -n '5,/^# Stages/{/^# Stages/!p}' "$0"; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done
case "$RUN_NAME" in '' | . | .. | *[!A-Za-z0-9._-]*) echo "Error: a run's name takes letters, digits, '.', '_' and '-'" >&2; exit 2 ;; esac
case "$BUDGET_MIN" in *[!0-9]*) echo "Error: --save-at-budget takes whole minutes" >&2; exit 2 ;; esac
export VAIPAKAM_REHEARSAL_ROOT="deployments/.forge-test/rehearsal/$RUN_NAME"
SCRATCH="$CONTRACTS_DIR/$VAIPAKAM_REHEARSAL_ROOT"
LOGS="$SCRATCH/logs"
SAVE_FILE="$SCRATCH/save/save.json"
RH_SAVE="${RH_SAVE:-$SCRIPT_DIR/rehearsal-save.mjs}"
if [ "$CONTINUE" = 1 ]; then
  # What the run is comes from the save, never from the command line.
  [ -z "$GIVEN_FOR_A_NEW_RUN" ] || { echo "Error: $GIVEN_FOR_A_NEW_RUN belongs to a new run; --continue takes it from the save" >&2; exit 2; }
  "$RH_NODE" "$RH_SAVE" open "$SCRATCH" ${SAVE_DIGEST:+--digest "$SAVE_DIGEST"} > /dev/null || exit 2
  SAVE_DIGEST=$(sha256sum "$SAVE_FILE" | cut -d' ' -f1)
  NETWORK=$(jq -r .network "$SAVE_FILE")
  PORT_BASE=$(jq -r .portBase "$SAVE_FILE")
  PLAN="$SCRATCH/plan.txt"
elif [ -n "$SAVE_DIGEST" ]; then
  echo "Error: --save-digest goes with --continue" >&2; exit 2
fi
[ -n "$PLAN" ] || { echo "Error: --plan <file> is required" >&2; exit 2; }
[ -f "$PLAN" ] || { echo "Error: plan $PLAN not found" >&2; exit 2; }
case "$NETWORK" in
  testnet) RH_DEPLOY_SCRIPT="${RH_DEPLOY_SCRIPT:-$SCRIPT_DIR/deploy-testnet.sh}" ;;
  mainnet) RH_DEPLOY_SCRIPT="${RH_DEPLOY_SCRIPT:-$SCRIPT_DIR/deploy-mainnet.sh}" ;;
  *) echo "Error: --network is testnet or mainnet" >&2; exit 2 ;;
esac
[ -n "$RH_SETTINGS_FILE" ] || RH_SETTINGS_FILE="$(deploy_settings_file "$NETWORK")"

if [ "$CONTINUE" = 0 ]; then
  if [ -e "$SCRATCH" ]; then
    echo "Error: $VAIPAKAM_REHEARSAL_ROOT already exists; choose another --run" >&2
    exit 2
  fi
  mkdir -p "$LOGS"
  # The run's own copy, so a run carried on elsewhere reads the same plan.
  cp "$PLAN" "$SCRATCH/plan.txt"
fi
# The relay between forks (#3892, design section 15): installed once, before
# the first step, when the plan relays; each relay step rejoins it from here.
# RH_RELAY replaces the command (tests); it takes install / deliver / report.
RELAY_STATE="$SCRATCH/relay"
RH_RELAY="${RH_RELAY:-pnpm --silent --dir $REPO_ROOT --filter @vaipakam/anvil-harness exec tsx src/forkRelayCli.ts}"
HAS_RELAY=0
# The off-chain stage (#3894 runners, wired by #3896): the indexer's local
# database, the per-fork indexer pass and keeper tick, and the Workers' publish
# dry runs. Each is reached through a variable so the driver's tests stub it.
RH_INDEXER_DB="${RH_INDEXER_DB:-pnpm --silent --dir $REPO_ROOT --filter @vaipakam/indexer run migrate:rehearsal}"
RH_OFFCHAIN="${RH_OFFCHAIN:-pnpm --silent --dir $REPO_ROOT --filter @vaipakam/keeper run rehearsal:offchain}"
RH_PUBLISH_DRY="${RH_PUBLISH_DRY:-pnpm --silent --dir $REPO_ROOT --filter @vaipakam/keeper run rehearsal:publish-dry}"
RH_OFFCHAIN_SUMMARY="${RH_OFFCHAIN_SUMMARY:-$SCRIPT_DIR/rehearsal-offchain-summary.mjs}"
# The smoke stage's flows on chain (#3896): the staged positive-flow modules,
# each run on each fork by its own runner. RH_SMOKE_MODULES narrows the list
# (space-separated module names) for looking into one; a narrowed run's
# verdict is never green. Unset, every staged module runs.
RH_SMOKE_RUN="${RH_SMOKE_RUN:-$SCRIPT_DIR/lib/rehearsal-smoke-module.sh}"
# RH_FORK_SCENARIOS=1 also runs the fork-scenarios driver, once, on each fork
# whose records carry the testnet fixtures it drives, before the flows change
# the fork. Needs `npm ci` in script/fork-scenarios first. Its result is a
# line of the report and does not decide the verdict: it is the check the
# deploy guide runs again on the live deployment, read by a person.
RH_SCENARIOS_RUN="${RH_SCENARIOS_RUN:-node $SCRIPT_DIR/fork-scenarios/run-all.mjs}"
RH_FLOWS_DIR="${RH_FLOWS_DIR:-$SCRIPT_DIR/positive-flows}"
RH_CLOCK_CMD="${RH_CLOCK_CMD:-bash $SCRIPT_DIR/lib/rehearsal-clock.sh}"
RH_CAST="${RH_CAST:-cast}"

# ── The chain registry: slug → chain id and the RPC variable to fork from.
# The same table as the deploy scripts' (deploy-testnet.sh, deploy-mainnet.sh).
chain_of() {
  case "$1" in
    base-sepolia) echo "84532 BASE_SEPOLIA_RPC_URL testnet" ;;
    sepolia) echo "11155111 SEPOLIA_RPC_URL testnet" ;;
    arb-sepolia) echo "421614 ARB_SEPOLIA_RPC_URL testnet" ;;
    op-sepolia) echo "11155420 OP_SEPOLIA_RPC_URL testnet" ;;
    bnb-testnet) echo "97 BNB_TESTNET_RPC_URL testnet" ;;
    polygon-amoy) echo "80002 POLYGON_AMOY_RPC_URL testnet" ;;
    ethereum) echo "1 ETHEREUM_RPC_URL mainnet" ;;
    base) echo "8453 BASE_RPC_URL mainnet" ;;
    arbitrum) echo "42161 ARBITRUM_RPC_URL mainnet" ;;
    optimism) echo "10 OPTIMISM_RPC_URL mainnet" ;;
    polygon) echo "137 POLYGON_RPC_URL mainnet" ;;
    *) return 1 ;;
  esac
}

RESULT="fail"
SEALED=0         # 1 only once a saved run's folder is sealed
FAILED_STAGE=""
STAGES_RUN=()
DESIRED=""
DESIRED_SHA=""
READBACK_SUMMARY=""
OFFCHAIN_SUMMARY=""
SMOKE_ROWS=()
SMOKE_CHANGES=()
declare -A FORK_URL FORK_BLOCK FORK_NONCES
CHAINS=()
STEP_LINES=()
UNCOVERED=()
smoke_failed=()
SAVES=()
# uncovered TEXT — add a line to the report's "Not covered" list, once: a run
# carried on reads the plan again and must not list a line twice.
uncovered() {
  local u
  for u in "${UNCOVERED[@]+"${UNCOVERED[@]}"}"; do [ "$u" = "$1" ] && return 0; done
  UNCOVERED+=("$1")
}

# Until a saved run is accepted (OPENING_SAVE=1) nothing is written to its
# folder, so a refusal, or an RPC that did not answer, leaves the save usable.
OPENING_SAVE="$CONTINUE"
log() {
  if [ "$OPENING_SAVE" = 1 ]; then printf '%s\n' "$*" | rh_redact; return 0; fi
  printf '%s\n' "$*" | rh_redact | tee -a "$LOGS/driver.log"
}

finish() {
  local rc=$?
  set +e
  # A saved run is already sealed: nothing may write to its folder again.
  [ "$SEALED" = 1 ] && { rh_fork_stop_all; exit 3; }
  # Stopped before the seal, a run is not saved, whatever its report says.
  [ "$RESULT" = saved ] && RESULT=fail
  if [ "$OPENING_SAVE" = 1 ]; then
    rh_fork_stop_all
    echo "✗ the run was not carried on; its save is unchanged" >&2
    exit 1
  fi
  unit_close
  [ "$rc" -ne 0 ] && [ -z "$FAILED_STAGE" ] && FAILED_STAGE="${CURRENT_STAGE:-unknown}"
  write_report_and_verdict
  rh_fork_stop_all
  if [ "$RESULT" = pass ]; then
    log "✓ rehearsal passed — verdict at $VAIPAKAM_REHEARSAL_ROOT/verdict.json"
  else
    log "✗ rehearsal FAILED at stage: ${FAILED_STAGE:-unknown} — report at $VAIPAKAM_REHEARSAL_ROOT/report.md"
  fi
  exit "$([ "$RESULT" = pass ] && echo 0 || echo 1)"
}
trap finish EXIT

stage() {
  CURRENT_STAGE="$1"
  case " ${STAGES_RUN[*]+"${STAGES_RUN[*]}"} " in *" $1 "*) ;; *) STAGES_RUN+=("$1") ;; esac
  log ""
  log "── stage: $1"
}

# ── Units: where a run may be saved (#5225, part 3) ───────────────────
# Everything after the forks and records is a list of units: the relay's
# install, each plan step, the readback, the off-chain stage, the fork
# scenarios, and the smoke flows of one network. A run is saved only between
# two units: a step's half-done state lives in its own process, and so do the
# smoke actors' keys, made for one network's flows and never written down.
# And it is saved only after the off-chain stage: a saved node keeps no state
# from before its save (rh_fork_save), and that stage's indexer reads the chain
# as it was at the block of each earlier event. Tests alone set
# RH_SAVE_ANYWHERE=1, to cut a run between any two of its units.
SAVES_OPEN="${RH_SAVE_ANYWHERE:-0}"
TOLD_NO_SAVE=0
UNITS=0          # units reached, counting the ones a saved run already did
UNITS_DONE=0     # units the save had already done
UNITS_HERE=0     # units this process ran
UNIT_NAME=""; UNIT_KIND=""; UNIT_STARTED=0
LAST_UNIT=""
TIMES="$SCRATCH/times.tsv"

# unit_guess KIND — seconds to allow for a kind no unit of this run has shown
# yet: the longest seen in the trials of December 2026, rounded up.
unit_guess() {
  case "$1" in contracts) echo 1200 ;; smoke) echo 3600 ;; scenarios) echo 1800 ;; offchain) echo 900 ;; *) echo 300 ;; esac
}

# unit_close — end the unit in progress and note what it took.
unit_close() {
  [ -n "$UNIT_NAME" ] || return 0
  printf '%s\t%s\t%s\n' "$UNIT_KIND" "$((SECONDS - UNIT_STARTED))" "$UNIT_NAME" >> "$TIMES"
  LAST_UNIT="$UNIT_NAME"
  UNIT_NAME=""
}

# unit NAME KIND — begin a unit. Succeeds when the caller must run it, fails
# when the save this run came from had it done. Saves the run and ends the
# process instead when the unit might not end within the budget; a process
# always runs at least one unit, so a run carried on always moves.
unit() {
  local longest
  unit_close
  UNITS=$((UNITS + 1))
  if [ "$UNITS" -le "$UNITS_DONE" ]; then
    if [ "$UNITS" -eq "$UNITS_DONE" ] && [ "$1" != "$LAST_UNIT" ]; then
      FAILED_STAGE="continue (the save stopped after \"$LAST_UNIT\", and this run has \"$1\" there)"
      exit 1
    fi
    return 1
  fi
  if [ -n "$BUDGET_MIN" ] && [ "$UNITS_HERE" -gt 0 ]; then
    longest=$(awk -F'\t' -v k="$2" '$1 == k && $2 + 0 > m { m = $2 + 0 } $1 == k { n = 1 } END { if (n) print m }' "$TIMES" 2>/dev/null || true)
    [ -n "$longest" ] || longest=$(unit_guess "$2")
    if [ "$((SECONDS * 2 + longest * 3))" -gt "$((BUDGET_MIN * 120))" ]; then
      if [ "$SAVES_OPEN" = 1 ]; then
        UNITS=$((UNITS - 1))
        save_run "$1" || { FAILED_STAGE="save (before $1)"; exit 1; }
        exit 0
      fi
      [ "$TOLD_NO_SAVE" = 1 ] || log "  ! $1 might not end within the $BUDGET_MIN minutes, and a run is saved only after the off-chain stage; going on"
      TOLD_NO_SAVE=1
    fi
  fi
  UNITS_HERE=$((UNITS_HERE + 1))
  UNIT_NAME="$1"; UNIT_KIND="$2"; UNIT_STARTED=$SECONDS
  return 0
}

# json_lines [LINE...] — the arguments as a JSON array of strings.
json_lines() { jq -nc '$ARGS.positional' --args -- "$@"; }

# restamp_feeds WHERE — after the forks' time has jumped, by a clock step or by
# the wait between two parts of a run, bring every chain's price sources to the
# new time (ruling on design open item 4). A chain with no price guard in
# its records yet (a clock step before the contracts phase) has nothing to do.
FEEDS_TSV="$SCRATCH/feeds.tsv"
restamp_feeds() {
  local where="$1" c guard code
  [ "${RH_SKIP_FEED_RESTAMP:-0}" = 1 ] && return 0
  code=$(jq -r '.deployedBytecode.object' "$CONTRACTS_DIR/out/RehearsalFeedStandIn.sol/RehearsalFeedStandIn.json" 2>/dev/null || true)
  for c in "${CHAINS[@]}"; do
    guard=$(jq -r '.priceGuard // empty' "$SCRATCH/$c/addresses.json" 2>/dev/null || true)
    [ -n "$guard" ] || continue
    if [ -z "$code" ] || [ "$code" = null ]; then
      log "  ✗ the feed stand-in is not built (out/RehearsalFeedStandIn.sol)"
      FAILED_STAGE="steps ($where feed re-stamp)"; exit 1
    fi
    if ! (cd "$CONTRACTS_DIR" && FOUNDRY_BROADCAST="$SCRATCH/.forge/broadcast" FOUNDRY_CACHE_PATH="$SCRATCH/.forge/cache" \
          rh_feeds_restamp "$c" "${FORK_URL[$c]}" "$guard" "${FORK_BLOCK[$c]}" "$code" "$FEEDS_TSV") 2>&1 \
        | rh_redact | tee -a "$LOGS/driver.log"; then
      FAILED_STAGE="steps ($where feed re-stamp on $c)"; exit 1
    fi
    log "  ✓ $c feeds re-stamped"
  done
}

# tree_snapshot and tree_compare — nothing outside the run's folder may be
# written by it. Each part of a run answers for the checkout it ran on: a run
# carried on may be on another one, which holds its own files that git ignores.
tree_snapshot() {
  "$RH_NODE" "$SCRIPT_DIR/rehearsal-tree.mjs" snapshot "$SCRATCH/tree.before.json" --scratch "contracts/$VAIPAKAM_REHEARSAL_ROOT"
}
tree_compare() {
  "$RH_NODE" "$SCRIPT_DIR/rehearsal-tree.mjs" snapshot "$SCRATCH/tree.after.json" --scratch "contracts/$VAIPAKAM_REHEARSAL_ROOT" || return 1
  "$RH_NODE" "$SCRIPT_DIR/rehearsal-tree.mjs" compare "$SCRATCH/tree.before.json" "$SCRATCH/tree.after.json" 2>&1 \
    | tee -a "$LOGS/driver.log"
}

# save_run NEXT — write the save and end the run as "saved". The order
# matters: the forks' states, then the report, then the nodes stop, and the
# seal over every file is the last write.
save_run() {
  local c cid facts=() digest
  log ""
  log "── saving the run before: $1"
  tree_compare || return 1
  mkdir -p "$SCRATCH/save" || return 1
  if [ "${RH_SKIP_FORKS:-0}" != 1 ]; then
    for c in "${CHAINS[@]}"; do
      read -r cid _ <<<"$(chain_of "$c")"
      facts+=("$(rh_fork_save "$c" "$cid" "${FORK_BLOCK[$c]}" "${FORK_URL[$c]}" "$SCRATCH/save")") || return 1
      [ -n "${facts[-1]}" ] || return 1
      facts[-1]=$(jq -c --argjson n "${FORK_NONCES[$c]}" '. + {nonces: $n}' <<<"${facts[-1]}") || return 1
      log "  ✓ $c saved at block $(jq -r .latestBlock <<<"${facts[-1]}")"
    done
  fi
  RESULT=saved
  write_report_and_verdict || return 1
  jq -n --arg network "$NETWORK" --argjson portBase "$PORT_BASE" --arg planDigest "$PLAN_DIGEST" \
    --arg tree "$TREE_JSON" --arg build "$BUILD_JSON" --arg input "$INPUT_JSON" \
    --argjson forkTakenAt "$FORK_TIME" --argjson savedAt "$(date -u +%s)" \
    --argjson unitsDone "$UNITS" --arg lastUnit "$LAST_UNIT" --arg next "$1" \
    --argjson forks "$(printf '%s\n' "${facts[@]+"${facts[@]}"}" | jq -sc .)" \
    --argjson saves "$(json_lines "${SAVES[@]+"${SAVES[@]}"}")" \
    --argjson stages "$(json_lines "${STAGES_RUN[@]}")" \
    --argjson uncovered "$(json_lines "${UNCOVERED[@]+"${UNCOVERED[@]}"}")" \
    --argjson smokeRows "$(json_lines "${SMOKE_ROWS[@]+"${SMOKE_ROWS[@]}"}")" \
    --argjson smokeChanges "$(json_lines "${SMOKE_CHANGES[@]+"${SMOKE_CHANGES[@]}"}")" \
    --argjson smokeFailed "$(json_lines "${smoke_failed[@]+"${smoke_failed[@]}"}")" \
    --arg predeploy "$PREDEPLOY" --arg readback "$READBACK_SUMMARY" --arg offchain "$OFFCHAIN_SUMMARY" \
    '{network:$network,portBase:$portBase,planDigest:$planDigest,tree:$tree,build:$build,input:$input,
      forkTakenAt:$forkTakenAt,savedAt:$savedAt,unitsDone:$unitsDone,lastUnit:$lastUnit,next:$next,forks:$forks,saves:$saves,
      memory:{stages:$stages,uncovered:$uncovered,smokeRows:$smokeRows,smokeChanges:$smokeChanges,smokeFailed:$smokeFailed,
              predeploy:$predeploy,readback:$readback,offchain:$offchain}}' > "$SCRATCH/save/body.json" || return 1
  log "  ✓ $UNITS steps done; carry on with --continue $RUN_NAME"
  rh_fork_stop_all
  digest=$("$RH_NODE" "$RH_SAVE" seal "$SCRATCH" "$SCRATCH/save/body.json") || return 1
  SEALED=1
  # To the terminal only: the folder is sealed.
  echo "saved: $VAIPAKAM_REHEARSAL_ROOT"
  echo "save digest: $digest"
}

# fork_nonces CHAIN — how many transactions each signing role had sent when the
# fork was taken, as {"<address>":<count>}. The new contracts' addresses follow
# from it, so a deploy begins only where the counts are still these
# (run-deploy.mjs).
fork_nonces() {
  local a n out='{}'
  for a in "${roles[@]}"; do
    n=$(cast nonce "$a" --rpc-url "${FORK_URL[$1]}") || return 1
    out=$(jq -c --arg a "$a" --argjson n "$n" '.[$a | ascii_downcase] = $n' <<<"$out") || return 1
  done
  printf '%s' "$out"
}

# save_field NAME — one text field of the save this run came from.
save_field() { jq -r ".$1" "$SAVE_FILE"; }

# continue_run ADDRESS... — carry a saved run on: the same tree, build and
# inputs, or nothing; then each fork from its state, and the driver's memory.
continue_run() {
  local c rpc_var facts now
  log "  save $SAVE_DIGEST, $(save_field unitsDone) steps done, next: $(save_field next)"
  [ "$(save_field planDigest)" = "$PLAN_DIGEST" ] || { log "✗ the plan is not the one the run was saved with"; return 1; }
  TREE_JSON=$("$RH_NODE" "$SCRIPT_DIR/rehearsal-tree.mjs" digest) || return 1
  BUILD_JSON=$("$RH_NODE" "$RH_BUILD_OUTPUT" digest) || return 1
  INPUT_JSON=$("$RH_NODE" "$SCRIPT_DIR/rehearsal-inputs.mjs" digest "$RH_SETTINGS_FILE") || return 1
  [ "$TREE_JSON" = "$(save_field tree)" ] || { log "✗ this checkout is not the tree the run was saved with"; return 1; }
  [ "$(digest_in "$BUILD_JSON" buildDigest)" = "$(digest_in "$(save_field build)" buildDigest)" ] \
    || { log "✗ the compiled files here are not the ones the run was saved with"; return 1; }
  [ "$INPUT_JSON" = "$(save_field input)" ] || { log "✗ the deploy's settings are not the ones the run was saved with"; return 1; }
  FORK_TIME=$(save_field forkTakenAt)
  now=$(date -u +%s)
  [ "$((now - FORK_TIME))" -lt "$((RH_MAX_VERDICT_AGE_HOURS * 3600))" ] \
    || { log "✗ the forks were taken more than $RH_MAX_VERDICT_AGE_HOURS hours ago; start a new rehearsal"; return 1; }
  for c in "${CHAINS[@]}"; do
    if [ "${RH_SKIP_FORKS:-0}" = 1 ]; then fake_fork "$c"; continue; fi
    read -r _ rpc_var _ <<<"$(chain_of "$c")"
    facts=$(jq -c --arg c "$c" '.forks[] | select(.chain == $c)' "$SAVE_FILE") || return 1
    rh_fork_resume "$facts" "$rpc_var" "$SCRATCH/save" "$LOGS" "$@" || return 1
    FORK_URL[$c]="$RH_LAST_URL"
    FORK_BLOCK[$c]=$(jq -r .forkBlock <<<"$facts")
    FORK_NONCES[$c]=$(jq -c .nonces <<<"$facts")
    log "  ✓ $c carried on from block $(jq -r .latestBlock <<<"$facts") (forked at ${FORK_BLOCK[$c]})"
  done
  if [ "${RH_SKIP_FORKS:-0}" != 1 ]; then
    # shellcheck disable=SC2046 # loopback URLs, no spaces
    rh_clock_align $(fork_urls) || return 1
  fi
  UNITS_DONE=$(save_field unitsDone)
  LAST_UNIT=$(save_field lastUnit)
  mapfile -t SAVES < <(jq -r '.saves[]' "$SAVE_FILE"); SAVES+=("$SAVE_DIGEST")
  mapfile -t STAGES_RUN < <(jq -r '.memory.stages[]' "$SAVE_FILE")
  mapfile -t SMOKE_ROWS < <(jq -r '.memory.smokeRows[]' "$SAVE_FILE")
  mapfile -t SMOKE_CHANGES < <(jq -r '.memory.smokeChanges[]' "$SAVE_FILE")
  mapfile -t smoke_failed < <(jq -r '.memory.smokeFailed[]' "$SAVE_FILE")
  while IFS= read -r c; do uncovered "$c"; done < <(jq -r '.memory.uncovered[]' "$SAVE_FILE")
  READBACK_SUMMARY=$(save_field memory.readback)
  OFFCHAIN_SUMMARY=$(save_field memory.offchain)
  PREDEPLOY=$(save_field memory.predeploy)
  # Used up: what follows changes the folder, so this save cannot be opened
  # again. Its digest stays in the run's chain of saves.
  rm -rf "${SCRATCH:?}/save"
  OPENING_SAVE=0
  log "  ✓ carried on from save $SAVE_DIGEST after $UNITS_DONE steps"
}

# digest_in JSON NAME — a 64-digit hash field of one of the digest tools' answers.
digest_in() { printf '%s' "$1" | sed -n 's/.*"'"$2"'":"\([0-9a-f]*\)".*/\1/p'; }

# fake_fork CHAIN — tests only (RH_SKIP_FORKS=1): the URL from RH_FAKE_FORKS.
fake_fork() {
  FORK_URL[$1]=$(printf '%s\n' "${RH_FAKE_FORKS:-}" | tr ' ' '\n' | sed -n "s|^$1=||p")
  FORK_BLOCK[$1]=0
}

# ── The report and the verdict, written on every exit ─────────────────
# The verdict is what the real deploy's gate (#3896) compares: the commit and
# tree digest, the input digest, the plan digest, the chain set, and when the
# forks were taken. The report is for a person, redacted like every log.
write_report_and_verdict() {
  local commit tree_digest build_digest input_digest chains_json forks_json saves_json created
  created=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  commit=$(digest_in "${TREE_JSON:-}" commit)
  tree_digest=$(digest_in "${TREE_JSON:-}" treeDigest)
  build_digest=$(digest_in "${BUILD_JSON:-}" buildDigest)
  input_digest=$(digest_in "${INPUT_JSON:-}" inputDigest)
  chains_json=$(printf '"%s",' "${CHAINS[@]+"${CHAINS[@]}"}"); chains_json="[${chains_json%,}]"
  [ "$chains_json" = '[""]' ] && chains_json='[]'
  forks_json=""
  local c
  for c in "${CHAINS[@]+"${CHAINS[@]}"}"; do
    forks_json+=$(printf '{"chain":"%s","forkBlock":%s,"nonces":%s},' "$c" "${FORK_BLOCK[$c]:-null}" "${FORK_NONCES[$c]:-null}")
  done
  forks_json="[${forks_json%,}]"
  saves_json=$(printf '"%s",' "${SAVES[@]+"${SAVES[@]}"}"); saves_json="[${saves_json%,}]"
  [ "$saves_json" = '[""]' ] && saves_json='[]'
  cat > "$SCRATCH/verdict.json" <<JSON
{
  "kind": "vaipakam-deploy-rehearsal-verdict",
  "version": 1,
  "result": "$RESULT",
  "failedStage": "${FAILED_STAGE}",
  "network": "$NETWORK",
  "commit": "${commit}",
  "treeDigest": "${tree_digest}",
  "buildDigest": "${build_digest}",
  "inputDigest": "${input_digest}",
  "planDigest": "${PLAN_DIGEST:-}",
  "chains": $chains_json,
  "forks": $forks_json,
  "forkTakenAt": ${FORK_TIME:-null},
  "saves": $saves_json,
  "predeploy": "$PREDEPLOY",
  "maxAgeHours": $RH_MAX_VERDICT_AGE_HOURS,
  "createdAt": "$created"
}
JSON
  {
    echo "# Deploy rehearsal report"
    echo
    echo "- Result: **$RESULT**${FAILED_STAGE:+ (failed at: $FAILED_STAGE)}"
    echo "- Run: \`$VAIPAKAM_REHEARSAL_ROOT\`, $created"
    echo "- Network: $NETWORK; chains: ${CHAINS[*]+"${CHAINS[*]}"}"
    echo "- Commit: ${commit:-not reached}; tree digest: ${tree_digest:-not reached}"
    echo "- Build digest: ${build_digest:-not reached} (every file: \`build-files.txt\`)"
    echo "- Input digest: ${input_digest:-not reached}; plan digest: ${PLAN_DIGEST:-not reached}"
    echo "- Stages run: ${STAGES_RUN[*]+"${STAGES_RUN[*]}"}"
    [ "$PREDEPLOY" = here ] || echo "- The pre-deploy check is not part of this run: another job runs it, and this verdict counts only once the two are joined and signed"
    if [ "${#SAVES[@]}" -gt 0 ]; then
      echo "- Saved and carried on ${#SAVES[@]} time(s), from saves: ${SAVES[*]}"
    fi
    echo
    if [ -s "$TIMES" ]; then
      echo "## Time"
      echo "| Kind of step | Steps | Longest (s) | Total (s) |"
      echo "| --- | --- | --- | --- |"
      awk -F'\t' '{ n[$1]++; t[$1] += $2; if ($2 + 0 > m[$1]) m[$1] = $2 + 0 } END { for (k in n) printf "| %s | %d | %d | %d |\n", k, n[k], m[k], t[k] }' "$TIMES" | sort
      echo
      echo "Every step: \`$VAIPAKAM_REHEARSAL_ROOT/times.tsv\`"
      echo
    fi
    echo "## Forks"
    for c in "${CHAINS[@]+"${CHAINS[@]}"}"; do echo "- $c: forked at block ${FORK_BLOCK[$c]:-not started}"; done
    echo
    if [ "${#UNCOVERED[@]}" -gt 0 ]; then
      echo "## Not covered (the verdict cannot be green while any remain)"
      for u in "${UNCOVERED[@]}"; do echo "- $u"; done
      echo
    fi
    echo "## Not run in this rehearsal"
    [ "$HAS_RELAY" = 1 ] || echo "- The relay between forks: the plan has no relay step, so no cross-chain message was delivered."
    case " ${STAGES_RUN[*]+"${STAGES_RUN[*]}"} " in
      *" offchain "*) : ;;
      *) echo "- The indexer and keeper against the forks, and the Workers' publish dry runs: the run stopped before the off-chain stage." ;;
    esac
    echo "- alpha05's scenario subset against the forks (#3895)."
    echo "- The cross-chain smoke: one reward day closed, finalized and broadcast from Base and received on each mirror, and the platform token sent to a mirror and back (#3896)."
    case " ${STAGES_RUN[*]+"${STAGES_RUN[*]}"} " in
      *" smoke "*) : ;;
      *) echo "- The flows on chain: the run stopped before the smoke stage." ;;
    esac
    echo
    echo "## Limits (design section 10)"
    echo "- A fork is one chain's state at one block: real sequencers, mempools, gas markets and outside actors are absent."
    echo "- Arbitrum's block.number on a fork follows the fork, not the L1 block number the real chain reports."
    echo "- After a clock step each price feed is brought to the new time with its round, answer and decimals unchanged; a feed that always answers with the present time is left as it is, and a real feed is replaced by a stand-in to do it (listed below). The sequencer status feed is left alone, and a Pyth or secondary query source fails the run."
    [ "${#SAVES[@]}" -eq 0 ] || echo "- The run was saved and carried on: each fork's node was stopped and started again from its saved state on the same block, with $RH_SAVE_TAIL blocks mined on top and its clock moved on by the time between."
    echo "- Role addresses are impersonated: the rehearsal proves the deploy as those addresses, and the real run proves its keys give them."
    echo
    if [ -s "${FEEDS_TSV:-/nonexistent}" ]; then
      echo "## Waiting: feeds re-stamped after a clock step"
      echo "| Chain | Feed | Source | How | Answer | Time before | Time after |"
      echo "| --- | --- | --- | --- | --- | --- | --- |"
      awk -F'\t' '{ printf "| %s | %s | %s | %s | %s | %s | %s |\n", $1, $2, $3, $4, $5, $6, $7 }' "$FEEDS_TSV"
      echo
    fi
    # The relay's own section (lanes, every delivered message with its fee,
    # gas limit and gas used, and what is not rehearsed), refreshed after the
    # install and after each relay step.
    if [ -s "$RELAY_STATE/report.md" ]; then
      cat "$RELAY_STATE/report.md"
      echo
    fi
    if [ -n "$READBACK_SUMMARY" ]; then
      echo "## Readback (#3893)"
      echo "$READBACK_SUMMARY"
      echo
      echo "Every row: \`$VAIPAKAM_REHEARSAL_ROOT/readback.json\`"
      echo
    fi
    if [ -n "$OFFCHAIN_SUMMARY" ]; then
      echo "## Off-chain stage (#3894)"
      echo "$OFFCHAIN_SUMMARY"
      echo
    fi
    if [ "${#SMOKE_ROWS[@]}" -gt 0 ]; then
      echo "## Smoke flows on chain (#3896)"
      echo "| Chain | Module | Result | Log |"
      echo "| --- | --- | --- | --- |"
      printf '%s\n' "${SMOKE_ROWS[@]}"
      echo
      echo "What the stage changed on the forks:"
      printf -- '- %s\n' "${SMOKE_CHANGES[@]+"${SMOKE_CHANGES[@]}"}"
      echo
    fi
    echo "## Logs"
    echo "\`$VAIPAKAM_REHEARSAL_ROOT/logs/\`"
  } > "$SCRATCH/report.md"
}

# ── 1. plan ────────────────────────────────────────────────────────────
stage plan
PLAN_DIGEST=$(sha256sum "$PLAN" | cut -d' ' -f1)
lineno=0
while IFS= read -r line || [ -n "$line" ]; do
  lineno=$((lineno + 1))
  # The plan's first line names the desired file and its hash; the readback
  # reads that file, and only while its hash still matches.
  if [[ "$line" =~ ^\#\ desired\ ([^[:space:]]+)\ sha256\ ([0-9a-f]{64})$ ]]; then
    DESIRED="${BASH_REMATCH[1]}"; DESIRED_SHA="${BASH_REMATCH[2]}"
  fi
  line="${line%%#*}"
  line="${line#"${line%%[![:space:]]*}"}"
  line="${line%"${line##*[![:space:]]}"}"
  [ -n "$line" ] || continue
  read -r -a words <<<"$line"
  case "${words[0]}" in
    chains)
      [ "${#CHAINS[@]}" -eq 0 ] || { log "✗ plan:$lineno: a second chains line"; exit 1; }
      for c in "${words[@]:1}"; do
        info=$(chain_of "$c") || { log "✗ plan:$lineno: unknown chain $c"; exit 1; }
        [ "${info##* }" = "$NETWORK" ] || { log "✗ plan:$lineno: $c is not a $NETWORK chain"; exit 1; }
        CHAINS+=("$c")
      done
      ;;
    step)
      [ "${#words[@]}" -ge 3 ] || { log "✗ plan:$lineno: step needs a chain and a phase"; exit 1; }
      case "${words[2]}" in cf-*) log "✗ plan:$lineno: ${words[2]} publishes to Cloudflare and is never rehearsed"; exit 1 ;; esac
      for w in "${words[@]:3}"; do [ "$w" = "--rehearse" ] && { log "✗ plan:$lineno: the driver adds --rehearse itself"; exit 1; }; done
      STEP_LINES+=("$lineno|$line")
      ;;
    clock)
      if [ "${words[1]:-}" = "armed" ] || [ "${words[1]:-}" = "grace" ]; then
        [ "${#words[@]}" -eq 3 ] || { log "✗ plan:$lineno: clock ${words[1]} takes one chain"; exit 1; }
      else
        [[ "${words[1]:-}" =~ ^[+@][0-9]+$ ]] || { log "✗ plan:$lineno: clock takes +<seconds>, @<unix>, armed <chain> or grace <chain>"; exit 1; }
      fi
      STEP_LINES+=("$lineno|$line")
      ;;
    cmd)
      [ "${words[2]:-}" = "--" ] && [ "${#words[@]}" -ge 4 ] || { log "✗ plan:$lineno: cmd <chain> -- <command...>"; exit 1; }
      STEP_LINES+=("$lineno|$line")
      ;;
    manual)
      # A step the plan knows but has no command for yet (design section 3):
      # reported as not covered, and the verdict is never green.
      [ "${words[2]:-}" = "--" ] && [ "${#words[@]}" -ge 4 ] || { log "✗ plan:$lineno: manual <chain> -- <what the step does>"; exit 1; }
      STEP_LINES+=("$lineno|$line")
      uncovered "plan:$lineno ${words[1]}: ${line#*-- }"
      ;;
    relay)
      # Deliver every pending cross-chain message from one fork to another.
      [ "${#words[@]}" -eq 3 ] || { log "✗ plan:$lineno: relay <from-chain> <to-chain>"; exit 1; }
      STEP_LINES+=("$lineno|$line")
      HAS_RELAY=1
      ;;
    *) log "✗ plan:$lineno: unknown step kind ${words[0]}"; exit 1 ;;
  esac
done < "$PLAN"
[ "${#CHAINS[@]}" -gt 0 ] || { log "✗ plan: no chains line"; exit 1; }
for s in "${STEP_LINES[@]}"; do
  read -r -a words <<<"${s#*|}"
  case "${words[0]}" in step | cmd | manual | relay | clock)
    [ "${words[0]}" = clock ] && [ "${words[1]}" != armed ] && [ "${words[1]}" != grace ] && continue
    named=("${words[1]}")
    [ "${words[0]}" = relay ] && named+=("${words[2]}")
    [ "${words[0]}" = clock ] && named=("${words[2]}")
    for want in "${named[@]}"; do
      in_set=0
      for c in "${CHAINS[@]}"; do [ "$c" = "$want" ] && in_set=1; done
      [ "$in_set" = 1 ] || { log "✗ plan:${s%%|*}: chain $want is not in the chains line"; exit 1; }
    done
  esac
done
log "  ✓ plan: ${#STEP_LINES[@]} steps over ${CHAINS[*]} (digest $PLAN_DIGEST)"
for u in "${UNCOVERED[@]+"${UNCOVERED[@]}"}"; do log "  ! not covered: $u"; done

# The networks' settings and the operator's .env, both read as data and with
# every key variable left out: the driver never holds a key. It needs the role
# addresses to impersonate (settings) and the RPC URLs to fork from (.env, or
# the environment where there is no .env).
load_deploy_env --secrets-optional "$RH_SETTINGS_FILE" "$RH_ENV_FILE" --drop-key-vars || exit 1
for v in DEPLOYER_ADDRESS ADMIN_ADDRESS; do
  [ -n "${!v:-}" ] || { log "✗ $v is required: a rehearsal signs as the role's stated address"; exit 1; }
done

roles=("$DEPLOYER_ADDRESS" "$ADMIN_ADDRESS")
# Other signing roles a plan step names by address (the treasury wallet
# moving the reward funding, for one, and the #4365 plan caller that deploys
# the same-address contracts) are impersonated too.
for v in TREASURY_ADDRESS VPFI_SOURCE_ADDRESS MOCK_OWNER_ADDRESS PLAN_CALLER_ADDRESS; do
  [ -n "${!v:-}" ] && roles+=("${!v}")
done
fork_urls() { local c; for c in "${CHAINS[@]}"; do printf '%s ' "${FORK_URL[$c]}"; done; }

if [ "$CONTINUE" = 1 ]; then
# ── A saved run carried on: it was built, forked and given its records ──
stage continue
continue_run "${roles[@]}" || { FAILED_STAGE=continue; exit 1; }
tree_snapshot
restamp_feeds continue
else
# ── 2. build ───────────────────────────────────────────────────────────
stage build
(cd "$CONTRACTS_DIR" && FOUNDRY_PROFILE=default "$RH_FORGE" build --skip test) 2>&1 | rh_redact >> "$LOGS/build.log"
(cd "$CONTRACTS_DIR" && "$RH_NODE" "$RH_LAYOUT_GUARD" check) 2>&1 | rh_redact >> "$LOGS/build.log"
# The pre-deploy check once per tree (#3896): a verdict a passing run already
# recorded for this tree is reused, and the deploy that follows reuses the one
# this run records. A mainnet rehearsal runs the full check, as the mainnet
# deploy does; the full check is never reused.
if [ "$PREDEPLOY" = here ]; then
  predeploy_mode=()
  [ "$NETWORK" = mainnet ] && predeploy_mode=(--full)
  (cd "$CONTRACTS_DIR" && predeploy_check_once_with "$RH_PREDEPLOY" "${predeploy_mode[@]+"${predeploy_mode[@]}"}") 2>&1 | rh_redact >> "$LOGS/build.log"
  log "  ✓ built once; storage-layout guard and pre-deploy check passed for this tree"
else
  log "  ✓ built once; storage-layout guard passed; the pre-deploy check is another job's"
fi

# ── 3. snapshot ────────────────────────────────────────────────────────
stage snapshot
tree_snapshot
TREE_JSON=$("$RH_NODE" "$SCRIPT_DIR/rehearsal-tree.mjs" digest)
# The compiled output, file by file: the real deploy's gate compares it, so
# what is sent is what was rehearsed.
BUILD_JSON=$("$RH_NODE" "$RH_BUILD_OUTPUT" list "$SCRATCH/build-files.txt")
INPUT_JSON=$("$RH_NODE" "$SCRIPT_DIR/rehearsal-inputs.mjs" digest "$RH_SETTINGS_FILE")
log "  ✓ tree and build recorded"

# ── 4. forks ───────────────────────────────────────────────────────────
stage forks
i=0
for c in "${CHAINS[@]}"; do
  read -r cid rpc_var _ <<<"$(chain_of "$c")"
  if [ "${RH_SKIP_FORKS:-0}" = 1 ]; then
    fake_fork "$c"
  else
    rh_fork_start "$c" "$cid" "$rpc_var" "$((PORT_BASE + i))" "$LOGS" "${roles[@]}"
    FORK_URL[$c]="$RH_LAST_URL"
    FORK_BLOCK[$c]=$(awk -F'\t' -v s="$c" '$1 == s { print $3 }' "$LOGS/forks.tsv" | tail -1)
  fi
  [ -n "${FORK_URL[$c]}" ] || { log "✗ no fork for $c"; exit 1; }
  if [ "${RH_SKIP_FORKS:-0}" != 1 ]; then
    FORK_NONCES[$c]=$(fork_nonces "$c") || { log "✗ the signing roles' transaction counts on $c could not be read"; exit 1; }
  fi
  log "  ✓ $c forked at block ${FORK_BLOCK[$c]} (chain id $cid)"
  i=$((i + 1))
done
if [ "${RH_SKIP_FORKS:-0}" != 1 ]; then
  # shellcheck disable=SC2046 # loopback URLs, no spaces
  rh_clock_align $(fork_urls)
fi
if [ "$PREDEPLOY" = elsewhere ]; then
  sources=()
  for c in "${CHAINS[@]}"; do read -r _ rpc_var _ <<<"$(chain_of "$c")"; sources+=("$c=$rpc_var"); done
  "$RH_NODE" "$RH_FORK_AGREEMENT" check --forks "$LOGS/forks.tsv" --out "$SCRATCH/fork-agreement.json" "${sources[@]}" 2>&1 \
    | rh_redact | tee -a "$LOGS/driver.log" || { FAILED_STAGE="forks (second provider)"; exit 1; }
fi
FORK_TIME=$(date -u +%s)

# ── 5. records ─────────────────────────────────────────────────────────
stage records
for c in "${CHAINS[@]}"; do
  if [ -d "$CONTRACTS_DIR/deployments/$c" ]; then
    cp -R "$CONTRACTS_DIR/deployments/$c" "$SCRATCH/$c"
  fi
done
[ -f "$CONTRACTS_DIR/deployments/archive-manifest.json" ] && cp "$CONTRACTS_DIR/deployments/archive-manifest.json" "$SCRATCH/"
# Records of chains outside the plan stay readable (ConfigureCcip reads each
# lane's peer); they are copied too, so a step reads the scratch copy and the
# committed file is never opened for writing.
for d in "$CONTRACTS_DIR"/deployments/*/; do
  name=$(basename "$d")
  case "$name" in .forge-test | .*) continue ;; esac
  [ -e "$SCRATCH/$name" ] || cp -R "$d" "$SCRATCH/$name"
done
log "  ✓ records copied into $VAIPAKAM_REHEARSAL_ROOT"
fi

# ── 6. steps ───────────────────────────────────────────────────────────
stage steps
# The relay's report section, rewritten after the install and each relay step.
# A report that cannot be written never leaves an older one standing (it could
# say no message was delivered when one was): the section says the report is
# unavailable, and the caller fails the run.
relay_report() {
  rm -f "$RELAY_STATE/report.md"
  if $RH_RELAY report --state "$RELAY_STATE" 2> >(rh_redact > "$LOGS/relay-report.log") | rh_redact > "$RELAY_STATE/report.md.new" \
     && [ -s "$RELAY_STATE/report.md.new" ]; then
    mv "$RELAY_STATE/report.md.new" "$RELAY_STATE/report.md"
    return 0
  fi
  rm -f "$RELAY_STATE/report.md.new"
  printf '## Cross-chain relay\n\nThe relay report could not be written (logs/relay-report.log), so this run does not state which messages were delivered or what they cost.\n' > "$RELAY_STATE/report.md"
  return 1
}
relay_report_or_fail() {
  relay_report && return 0
  FAILED_STAGE="steps (relay report)"
  log "  ✗ the relay report could not be written; see logs/relay-report.log"
  exit 1
}
if [ "$HAS_RELAY" = 1 ] && unit "relay install" relay; then
  # Every fork of the run takes part, so each lane between them is found and
  # each destination gets the stand-in once. Each router is CCIP_ROUTER_<PREFIX>
  # as load_deploy_env set it above: one reading of the files, the deploy's.
  relay_forks=()
  for c in "${CHAINS[@]}"; do relay_forks+=("$c=${FORK_URL[$c]}@${FORK_BLOCK[$c]}"); done
  log "  → relay: installing the stand-in off-ramps across ${CHAINS[*]}"
  mkdir -p "$RELAY_STATE"
  if ! $RH_RELAY install --state "$RELAY_STATE" "${relay_forks[@]}" 2>&1 | rh_redact > "$LOGS/relay-install.log"; then
    FAILED_STAGE="steps (relay install)"
    tail -20 "$LOGS/relay-install.log" | sed 's/^/      /' | tee -a "$LOGS/driver.log"
    exit 1
  fi
  relay_report_or_fail
fi
# run_plan_line LINE CHAIN — a deploy step or hand command, run by the program
# that sends the real deploy (run-deploy.mjs), against the chain's fork. So
# each rehearsal also proves that program and its ledger of broadcasts.
#
# RH_CUT_LINE names one line to switch off in its middle: once its fork has
# RH_CUT_BLOCKS (20) new blocks, every process of the line is killed at once,
# as a power cut would, and the line is started again.
run_plan_line() {
  local args=(line --state "$SCRATCH/run" --plan "$PLAN" --line "$1" --local-url "${FORK_URL[$2]}"
    --deploy-script "$RH_DEPLOY_SCRIPT" --env-file "$RH_ENV_FILE") pid from now
  if [ "${RH_CUT_LINE:-}" = "$1" ]; then
    from=$(cast block-number --rpc-url "${FORK_URL[$2]}") || return 1
    "$RH_NODE" "$SCRIPT_DIR/run-deploy.mjs" "${args[@]}" &
    pid=$!
    while kill -0 "$pid" 2>/dev/null; do
      now=$(cast block-number --rpc-url "${FORK_URL[$2]}") || return 1
      if [ "$now" -ge "$((from + ${RH_CUT_BLOCKS:-20}))" ]; then
        kill_tree "$pid"
        echo "== switched off here after $((now - from)) blocks, and started again =="
        break
      fi
      sleep 0.2
    done
    wait "$pid" 2>/dev/null || true
  fi
  "$RH_NODE" "$SCRIPT_DIR/run-deploy.mjs" "${args[@]}"
}

# kill_tree PID — stop a process and everything below it, all at once: each is
# held first, so none can start another or clean up in between. It returns
# once all of them have ended: a large forge takes a moment to go.
kill_tree() {
  local all=("$1") i=0 p
  while [ "$i" -lt "${#all[@]}" ]; do
    kill -STOP "${all[$i]}" 2>/dev/null || true
    while IFS= read -r p; do [ -n "$p" ] && all+=("$p"); done < <(pgrep -P "${all[$i]}" || true)
    i=$((i + 1))
  done
  kill -KILL "${all[@]}" 2>/dev/null || true
  for p in "${all[@]}"; do
    while case "$(ps -o stat= -p "$p" 2>/dev/null)" in '' | Z*) false ;; esac; do sleep 0.1; done
  done
}
if [ -n "${RH_CUT_LINE:-}" ]; then
  uncovered "plan:$RH_CUT_LINE was switched off in its middle on purpose and started again (RH_CUT_LINE)"
fi

n=0
for s in "${STEP_LINES[@]}"; do
  n=$((n + 1))
  ln="${s%%|*}"
  read -r -a words <<<"${s#*|}"
  # A deploy phase is its own kind (a contracts phase takes minutes, a
  # settings step seconds); the other steps are one kind per word.
  kind="${words[0]}"; [ "$kind" = step ] && kind="${words[2]}"
  unit "plan:$ln" "$kind" || continue
  case "${words[0]}" in
    step)
      chain="${words[1]}"; phase="${words[2]}"
      log "  → [$n] plan:$ln $chain $phase"
      steplog="$LOGS/$(printf '%03d' "$n")-$chain-$phase.log"
      if ! run_plan_line "$ln" "$chain" 2>&1 | rh_redact > "$steplog"; then
        FAILED_STAGE="steps (plan:$ln $chain $phase)"
        tail -20 "$steplog" | sed 's/^/      /' | tee -a "$LOGS/driver.log"
        exit 1
      fi
      ;;
    clock)
      arg="${words[1]}"
      if [ "$arg" = "armed" ] || [ "$arg" = "grace" ]; then
        # Read from the chain itself, never a fixed distance: the armed day's
        # start (a future anchor or a late-day arming would miss it), or the
        # reward grace as installed (whatever set it).
        ac="${words[2]}"
        ad=$(jq -r '.diamond // empty' "$SCRATCH/$ac/addresses.json" 2>/dev/null)
        [ -n "$ad" ] || { FAILED_STAGE="steps (plan:$ln clock $arg: no Diamond recorded on $ac)"; exit 1; }
        # shellcheck disable=SC2046 # loopback URLs, no spaces
        now=$(rh_clock_now $(fork_urls) || true)
        if [ "$arg" = "armed" ]; then
          launch=$(cast call "$ad" 'getInteractionLaunchTimestamp()(uint256)' --rpc-url "${FORK_URL[$ac]}" 2>/dev/null | cut -d' ' -f1 || true)
          armed=$(cast call "$ad" 'getGovernorCommitState()(uint256,uint256,uint256,uint256)' --rpc-url "${FORK_URL[$ac]}" 2>/dev/null | sed -n 1p | cut -d' ' -f1 || true)
          if ! [[ "$launch" =~ ^[0-9]+$ && "$armed" =~ ^[0-9]+$ && "$now" =~ ^[0-9]+$ ]] || [ "$launch" = 0 ] || [ "$armed" = 0 ]; then
            FAILED_STAGE="steps (plan:$ln clock armed: $ac has no launch timestamp or armed day)"; exit 1
          fi
          target=$((launch + armed * 86400))
          [ "$target" -ge "$now" ] || target="$now"
        else
          grace=$(cast call "$ad" 'getRewardGraceSeconds()(uint64)' --rpc-url "${FORK_URL[$ac]}" 2>/dev/null | cut -d' ' -f1 || true)
          if ! [[ "$grace" =~ ^[0-9]+$ && "$now" =~ ^[0-9]+$ ]]; then
            FAILED_STAGE="steps (plan:$ln clock grace: $ac's reward grace is unreadable)"; exit 1
          fi
          target=$((now + grace + 1))
        fi
      elif [ "${arg:0:1}" = "@" ]; then target="${arg:1}"; else
        # shellcheck disable=SC2046
        now=$(rh_clock_now $(fork_urls))
        target=$((now + ${arg:1}))
      fi
      log "  → [$n] plan:$ln clock to $target"
      # shellcheck disable=SC2046
      rh_clock_set "$target" $(fork_urls)
      restamp_feeds "plan:$ln"
      ;;
    manual)
      log "  → [$n] plan:$ln ${words[1]} manual step with no command: ${s#*-- }"
      FAILED_STAGE="steps (plan:$ln not covered: a manual step with no command)"
      exit 1
      ;;
    relay)
      from="${words[1]}"; to="${words[2]}"
      log "  → [$n] plan:$ln relay $from to $to"
      steplog="$LOGS/$(printf '%03d' "$n")-relay-$from-$to.log"
      if ! $RH_RELAY deliver --state "$RELAY_STATE" "$from" "$to" 2>&1 | rh_redact > "$steplog"; then
        relay_report || true
        FAILED_STAGE="steps (plan:$ln relay $from to $to)"
        tail -20 "$steplog" | sed 's/^/      /' | tee -a "$LOGS/driver.log"
        exit 1
      fi
      relay_report_or_fail
      ;;
    cmd)
      # The hand step runs under `set -eo pipefail`: a compound step stops at
      # its first failing command, and the run stops with it (design §4).
      chain="${words[1]}"
      text="${s#*|}"; text="${text#*-- }"
      log "  → [$n] plan:$ln $chain hand step: $text"
      steplog="$LOGS/$(printf '%03d' "$n")-$chain-cmd.log"
      if ! run_plan_line "$ln" "$chain" 2>&1 | rh_redact > "$steplog"; then
        FAILED_STAGE="steps (plan:$ln hand step)"
        tail -20 "$steplog" | sed 's/^/      /' | tee -a "$LOGS/driver.log"
        exit 1
      fi
      ;;
  esac
done
log "  ✓ ${#STEP_LINES[@]} steps ran"

# ── 7. readback ────────────────────────────────────────────────────────
# The end state against the desired file, on the state the steps left and
# before anything else touches it (design sections 6 and 17).
stage readback
desired_abs="$DESIRED"; [ "${DESIRED#/}" = "$DESIRED" ] && desired_abs="$CONTRACTS_DIR/$DESIRED"
if ! unit readback readback; then
  log "  ✓ done before the save: $READBACK_SUMMARY"
elif [ -z "$DESIRED" ]; then
  uncovered "the readback (#3893): the plan names no desired file (its first line, written by deploy-plan.mjs)"
  log "  ✗ the plan names no desired file; the readback cannot run"
else
  [ -f "$desired_abs" ] || { FAILED_STAGE="readback ($DESIRED not found)"; exit 1; }
  [ "$(sha256sum "$desired_abs" | cut -d' ' -f1)" = "$DESIRED_SHA" ] \
    || { FAILED_STAGE="readback ($DESIRED changed since the plan was made)"; exit 1; }
  rb_args=("$desired_abs" --records "$VAIPAKAM_REHEARSAL_ROOT" --json "$SCRATCH/readback.json")
  rb_args+=(--env-file "$RH_SETTINGS_FILE")
  for c in "${CHAINS[@]}"; do rb_args+=(--rpc "$c=${FORK_URL[$c]}"); done
  set +e
  (cd "$CONTRACTS_DIR" && "$RH_NODE" "$RH_READBACK" "${rb_args[@]}") 2>&1 | rh_redact > "$LOGS/readback.log"
  rb_rc=${PIPESTATUS[0]}
  set -e
  READBACK_SUMMARY=$(tail -1 "$LOGS/readback.log" | sed 's/^ *//')
  if [ "$rb_rc" -ne 0 ]; then
    grep -E '^(not met|unreadable)' "$LOGS/readback.log" | head -20 | sed 's/^/      /' | tee -a "$LOGS/driver.log"
    FAILED_STAGE="readback (${READBACK_SUMMARY:-exit $rb_rc})"
    exit 1
  fi
  log "  ✓ $READBACK_SUMMARY"
  # What the live networks have to hold after the real deploy, address by
  # address (live-code.mjs), read before a later stage adds to the forks.
  lc_args=(collect --records "$SCRATCH" --out "$SCRATCH/live-code.json")
  for c in "${CHAINS[@]}"; do lc_args+=(--rpc "$c=${FORK_URL[$c]}"); done
  if ! lc=$("$RH_NODE" "$RH_LIVE_CODE" "${lc_args[@]}" 2>&1 | rh_redact); then
    log "  ✗ $lc"
    FAILED_STAGE="readback (the code at each address)"
    exit 1
  fi
  log "  ✓ code recorded at every address ($lc)"
fi

# ── 8. offchain ────────────────────────────────────────────────────────
# After the readback, so the readback reads the state the steps left (design
# section 7). The runners read the run's own bundle, which the plan's abi-sync
# step builds in the scratch folder, and the desired file's arming list.
stage offchain
BUNDLE="$SCRATCH/.bundle/contracts-pkg/src/deployments.json"
if ! unit offchain offchain; then
  log "  ✓ done before the save"
elif [ -z "$DESIRED" ]; then
  uncovered "the off-chain stage (#3894): the plan names no desired file, so no keeper pass has an arming list"
  log "  ✗ the off-chain stage needs the desired file's arming list; not run"
elif [ ! -f "$BUNDLE" ]; then
  uncovered "the off-chain stage (#3894): the plan built no deployments bundle (no abi-sync step), so the indexer and keeper have nothing to read"
  log "  ✗ no deployments bundle in the run folder; the off-chain stage cannot run"
else
  offchain_env=(VAIPAKAM_REHEARSAL=1 VAIPAKAM_REHEARSAL_ROOT="$VAIPAKAM_REHEARSAL_ROOT" VAIPAKAM_REHEARSAL_DESIRED_STATE="$desired_abs")
  if ! (cd "$CONTRACTS_DIR" && env "${offchain_env[@]}" $RH_INDEXER_DB) 2>&1 | rh_redact > "$LOGS/offchain-d1.log"; then
    tail -20 "$LOGS/offchain-d1.log" | sed 's/^/      /' | tee -a "$LOGS/driver.log"
    FAILED_STAGE="offchain (the indexer's local database)"
    exit 1
  fi
  log "  ✓ the indexer's local database built from zero"
  offchain_failed=()
  for c in "${CHAINS[@]}"; do
    # Every chain runs even after a failed one, so the report covers them all.
    if (cd "$CONTRACTS_DIR" && env "${offchain_env[@]}" VAIPAKAM_REHEARSAL_RPC_URL="${FORK_URL[$c]}" $RH_OFFCHAIN) 2>&1 \
        | rh_redact > "$LOGS/offchain-$c.log"; then
      log "  ✓ $c: the indexer adopted the Diamond and every keeper pass ran its tick"
    else
      offchain_failed+=("$c")
      log "  ✗ $c: the off-chain stage failed (logs/offchain-$c.log)"
    fi
  done
  publish_ok=1
  if (cd "$CONTRACTS_DIR" && env "${offchain_env[@]}" $RH_PUBLISH_DRY) 2>&1 | rh_redact > "$LOGS/publish-dry.log"; then
    log "  ✓ the Workers' publish steps ran as dry runs"
  else
    publish_ok=0
    log "  ✗ a Worker's publish dry run failed (logs/publish-dry.log)"
  fi
  OFFCHAIN_SUMMARY=$("$RH_NODE" "$RH_OFFCHAIN_SUMMARY" "$SCRATCH" "${CHAINS[@]}" 2>&1 | rh_redact) \
    || OFFCHAIN_SUMMARY="${OFFCHAIN_SUMMARY:-the reports of the stage could not be read}"
  if [ "${#offchain_failed[@]}" -gt 0 ]; then
    FAILED_STAGE="offchain (${offchain_failed[*]})"
    exit 1
  fi
  [ "$publish_ok" = 1 ] || { FAILED_STAGE="offchain (publish dry runs)"; exit 1; }
fi

SAVES_OPEN=1

# ── 9. smoke ───────────────────────────────────────────────────────────
# The staged positive flows on each fork (design section 7, "Flows on
# chain"). The roles (the deployer deploys the flows' mocks, the admin points
# the Diamond at them) sign as their impersonated addresses through Signers;
# the four test actors are keys made here, funded on the fork, and never
# written anywhere (their variable names end in PRIVATE_KEY, so the redactor
# replaces them in every log). Every wait moves every fork (lib/rehearsal-clock.sh).
stage smoke
smoke_modules=()
if [ -n "${RH_SMOKE_MODULES:-}" ]; then
  read -r -a smoke_modules <<<"$RH_SMOKE_MODULES"
  # A narrowed run is for looking into a module; it never stands for the deploy.
  uncovered "the smoke stage ran only the modules RH_SMOKE_MODULES named (${smoke_modules[*]}), not every staged module"
else
  while IFS= read -r m; do smoke_modules+=("$(basename "$m" .s.sol)"); done \
    < <(grep -l "is PositiveFlowsStaged" "$RH_FLOWS_DIR"/*.s.sol | sort)
fi
[ "${#smoke_modules[@]}" -gt 0 ] || { FAILED_STAGE="smoke (no staged flow module found)"; exit 1; }
clock_urls=$(fork_urls)
clock_urls="${clock_urls% }"
smoke_chains=("${CHAINS[@]}")
if [ "$NETWORK" = mainnet ]; then
  # The flows' fixture sets its prices through the chain's feed registry and
  # price guard in one run, which needs both delays at 0 (a testnet's). A
  # mainnet fork keeps the production delays, so the flows cannot run there
  # yet; the run says so and is never green (#4295).
  uncovered "smoke: the flows' fixture needs the feed registry's and the price guard's delays at 0, and a mainnet fork keeps the production delays (#4295)"
  log "  ! smoke not run: a mainnet fork keeps the feed registry's and price guard's delays (#4295)"
  smoke_chains=()
fi
# The fork scenarios run on every fork before the first flow module: the flows'
# waits move every fork's clock (up to a month), and the scenarios read the
# real price feeds, which would be stale by then. Each fork is put back after.
if [ "${RH_FORK_SCENARIOS:-}" = 1 ] && unit "fork scenarios" scenarios; then
  for c in "${smoke_chains[@]+"${smoke_chains[@]}"}"; do
    url="${FORK_URL[$c]}"
    slog="$LOGS/fork-scenarios-$c.log"
    if ! jq -e '.testnetMocks.mockSwapAdapter // empty' "$SCRATCH/$c/addresses.json" >/dev/null 2>&1; then
      SMOKE_ROWS+=("| $c | fork scenarios (does not decide the verdict) | not run: no testnet fixtures here | |")
      log "  - $c: fork scenarios not run (its records carry no testnet fixtures)"
    else
      # The driver restores the fork after each file; this restores what it
      # sets up before the first one, so the flows start from the same fork.
      snap=$($RH_CAST rpc --rpc-url "$url" evm_snapshot 2>/dev/null | tr -d '"' || true)
      [ -n "$snap" ] || { FAILED_STAGE="smoke (a snapshot of $c before the fork scenarios)"; exit 1; }
      if (cd "$CONTRACTS_DIR" && FORK_RPC_URL="$url" FORK_CHAIN_SLUG="$c" $RH_SCENARIOS_RUN) 2>&1 | rh_redact > "$slog"; then
        outcome=passed; log "  ✓ $c: fork scenarios"
      else
        outcome="**not clean, read the log**"
        log "  ! $c: the fork scenarios were not clean (logs/$(basename "$slog")); this does not decide the verdict"
      fi
      SMOKE_ROWS+=("| $c | fork scenarios (does not decide the verdict) | $outcome | logs/$(basename "$slog") |")
      [ "$($RH_CAST rpc --rpc-url "$url" evm_revert "$snap" 2>/dev/null || true)" = true ] \
        || { FAILED_STAGE="smoke (restoring $c after the fork scenarios)"; exit 1; }
    fi
  done
fi
# smoke_result LOG — reads a module's own result line and its skip lines, and
# prints how the report shows a module that exited cleanly: "passed", or
# "passed, N skipped: [id] reason; ...". A skipped scenario checked nothing, so
# it is never shown as passed. Fails when the log carries no result line.
smoke_result() {
  local line skipped reasons
  line=$(grep -oE '\(staged\): [0-9]+ passed, [0-9]+ skipped' "$1" | tail -1) || return 1
  skipped="${line##*passed, }"; skipped="${skipped%% *}"
  if [ "$skipped" = 0 ]; then echo passed; return 0; fi
  reasons=$(grep -oE '\[[A-Z]+-[0-9]+[^]]*\] SKIP .*' "$1" | sort -u | sed 's/\] SKIP /] /; s/|/\//g' | paste -sd ';' | sed 's/;/; /g')
  echo "passed, **$skipped skipped**: ${reasons:-the log names no reason}"
}
for c in "${smoke_chains[@]+"${smoke_chains[@]}"}"; do
  # One unit per network: its actors' keys live only in this process.
  unit "smoke $c" smoke || continue
  url="${FORK_URL[$c]}"
  # Keys made for this chain's run. Exported under *_PRIVATE_KEY names so the
  # redactor knows their values; the module helper hands them to the actors
  # after rehearsal_enter pins every key variable to zero.
  funded=("$DEPLOYER_ADDRESS" "$ADMIN_ADDRESS")
  for actor in LENDER BORROWER NEW_LENDER NEW_BORROWER; do
    kv="SMOKE_${actor}_PRIVATE_KEY"
    # Newer cast wraps the list in {"data": [...]}; older cast prints the list.
    key=$($RH_CAST wallet new --json | jq -r '(.data // .)[0].private_key')
    [ -n "$key" ] && [ "$key" != null ] || { FAILED_STAGE="smoke (making the $actor key)"; exit 1; }
    printf -v "$kv" '%s' "$key"
    export "${kv?}"
    funded+=("$($RH_CAST wallet address --private-key "$key")")
  done
  for who in "${funded[@]}"; do
    # 100 of the native coin each: a module's gas, with room.
    if ! $RH_CAST rpc --rpc-url "$url" anvil_setBalance "$who" 0x56BC75E2D63100000 >/dev/null 2>&1; then
      FAILED_STAGE="smoke (funding $who on $c)"; exit 1
    fi
  done
  SMOKE_CHANGES+=("$c: the deployer, the admin and four test actors made for the run each set to 100 of the native coin (${funded[*]})")
  for m in "${smoke_modules[@]}"; do
    mlog="$LOGS/smoke-$c-$m.log"
    if (cd "$CONTRACTS_DIR" && RH_ENV_FILE="$RH_ENV_FILE" RH_CLOCK_URLS="$clock_urls" STAGED_CLOCK_CMD="$RH_CLOCK_CMD" \
          $RH_SMOKE_RUN "$url" "$m") 2>&1 | rh_redact > "$mlog" && outcome=$(smoke_result "$mlog"); then
      SMOKE_ROWS+=("| $c | $m | $outcome | logs/$(basename "$mlog") |")
      log "  ✓ $c: $m $outcome"
    else
      SMOKE_ROWS+=("| $c | $m | **failed** | logs/$(basename "$mlog") |")
      smoke_failed+=("$c:$m")
      log "  ✗ $c: $m failed (logs/$(basename "$mlog"))"
      tail -8 "$mlog" | sed 's/^/      /' | tee -a "$LOGS/driver.log"
    fi
  done
  SMOKE_CHANGES+=("$c: the Diamond and its price guard pointed at the flows' own mock tokens, price feeds, pool and sanctions list, and the positions the flows opened and closed")
done
[ "${#smoke_chains[@]}" -eq 0 ] || SMOKE_CHANGES+=("every fork: the clock moved by the flows' waits, ending at $($RH_CAST block latest --field timestamp --rpc-url "${FORK_URL[${CHAINS[0]}]}" 2>/dev/null || echo unknown)")
if [ "${#smoke_failed[@]}" -gt 0 ]; then
  FAILED_STAGE="smoke (${smoke_failed[*]})"
  exit 1
fi

# ── 10. compare ────────────────────────────────────────────────────────
unit_close
stage compare
tree_compare || { FAILED_STAGE=compare; exit 1; }

stage verdict
if [ "${#UNCOVERED[@]}" -gt 0 ]; then FAILED_STAGE="verdict (${#UNCOVERED[@]} step(s) not covered)"; exit 1; fi
RESULT="pass"
exit 0
