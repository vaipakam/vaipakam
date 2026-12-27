#!/usr/bin/env bash
# FIRST statement, before ANY assignment: every name's DECLARATION as this
# script found it. `load_env_file` compares each `.env` name against this, and
# a declaration that has changed means the script created or reassigned it —
# the set `.env` may not replace. Declarations rather than names, because a
# name INHERITED as exported is already present and reassigning it changes no
# name and no attribute (Codex #1938 r15/r16).
__lenv_baseline="$(declare -p $(compgen -v) 2>/dev/null)"
#
# deploy-mainnet.sh — mainnet tiered deploy.
#
# Mainnet routes real value. Every irreversible step is one phase
# behind a confirm gate. This script does NOT chain phases together;
# the operator runs each phase explicitly, eyeballs the diff, then
# moves to the next.
#
# Tiered flow:
#
#   bash contracts/script/deploy-mainnet.sh <chain-slug> --phase preflight
#       Reads .env, verifies RPC chainId, balance, expected env vars.
#       Read-only — no broadcasts. Run before any other phase.
#
#   bash contracts/script/deploy-mainnet.sh <chain-slug> --phase contracts \
#                                           --confirm-i-have-multisig-ready
#       Deploys Diamond + Timelock + VPFI lane + reward messenger.
#       The confirm flag is a deliberate friction — without it, the
#       script refuses. The flag asserts: governance multisig is
#       reachable for the role-rotation ceremony at the end of the
#       deploy day, and the operator has eyeballed the .env one more
#       time.
#       A FRESH deploy (--fresh, or the first on a chain with no Diamond
#       recorded) also needs `--plan <file> --signed <deploy tag>`: the
#       plan and the result GitHub signed for a rehearsal of this commit,
#       this build, these inputs and this chain set, forked under 24 hours
#       ago (#3896, #5225), with the message the admin's hardware wallet
#       signed. `node script/signed-result.mjs fetch <tag>` brings it here.
#       There is no override: an urgent fix of a live network goes through
#       the Timelock.
#
#   bash contracts/script/deploy-mainnet.sh <chain-slug> --phase ccip-wire
#       Runs ConfigureCcip.s.sol — wires CCIP chain selectors, remote
#       messengers, the vpfi-reward / vpfi-buyback / vpfi-reward-budget /
#       vpfi-return channel peers, the
#       per-lane TokenPool rate limits (via VpfiPoolRateGovernor), and
#       the TokenAdminRegistry CCT registration. Reads every chain's
#       addresses.json, so run it only after --phase contracts has
#       landed on EVERY chain in the topology. CCIP_LANE_CHAIN_IDS must
#       list the remote chains. CCIP has no DVN policy to review —
#       Chainlink operates a uniform committing/executing DON + RMN.
#
#   bash contracts/script/deploy-mainnet.sh <chain-slug> --phase swap-adapters
#       Runs DeploySwapAdapters.s.sol — deploys the Phase 7a
#       ZeroExAggregatorAdapter + OneInchAggregatorAdapter and
#       registers both in the diamond's swap-adapter chain via
#       AdminFacet.addSwapAdapter. Requires INITIAL_SETTLERS env
#       var (comma-separated 0x Settler addresses). Pull current
#       Settler set via the 0x deployer's ownerOf(...) at
#       0x00000000000004533Fe15556B1E086BB1A72cEae or by reading
#       transaction.to from a fresh /swap/allowance-holder/quote
#       call on this chain. Mantle operators ALSO set
#       ALLOWANCE_HOLDER_OVERRIDE — Mantle's AllowanceHolder
#       lives at 0x0000000000005E88410CcDFaDe4a5EfaE4b49562
#       instead of the Cancun-fork canonical 0x0000…2734.
#
#   bash contracts/script/deploy-mainnet.sh <chain-slug> --phase configure
#       Runs DiamondConfigSpell.s.sol — composes the Diamond-side
#       configure scripts (ConfigureVPFIToken / ConfigureOracle /
#       ConfigureRewardReporter / ConfigureNFTImageURIs) into a single
#       operator-action that lands them sequentially.
#       #884: ConfigureVPFIBuy is NOT among them. The launch posture is
#       peg-UNSET — the lender discount is delivered by direct reduction —
#       and pricing VPFI changes that product. Pass --configure-vpfi-peg
#       to run it for THIS deploy only; a stale CONFIGURE_VPFI_PEG in the
#       shared .env is forced off. Each child
#       broadcasts as ADMIN_PRIVATE_KEY; if any reverts, Foundry stops
#       the script so the operator can't accidentally skip the failed
#       subset. Run BEFORE --phase handover so the configs land while
#       ADMIN still holds every Diamond role.
#
#   bash contracts/script/deploy-mainnet.sh <chain-slug> --phase handover \
#                                           --confirm-i-have-multisig-ready
#       Runs Handover.s.sol — rotates DEFAULT_ADMIN_ROLE → Timelock
#       (D1, #934), EMERGENCY_REVOKER_ROLE → governance Safe (its only
#       Diamond role; revoke-only, no Timelock delay), the six
#       Timelock-bound roles → Timelock, PAUSER_ROLE → Pauser Safe (direct, fast
#       incident lever), ERC-173 Diamond ownership → Timelock, and
#       every cross-chain contract's Ownable2Step ownership → TIMELOCK
#       (first leg only — the TIMELOCK must call acceptOwnership() on
#       each, scheduled and executed through the governance Safe, before
#       the transfer takes effect; the script prints the acceptance
#       targets. A Safe calling acceptOwnership() directly reverts: it
#       is not the pending owner.) KEEPER / WATCHER go to the
#       bot keys in KEEPER_ADDRESS / WATCHER_ADDRESS (#669; zero leaves
#       one unheld); NOTIF_BILLER stays unheld, nothing bills. Then ADMIN
#       renounces every role it held and ends with none.
#
#   bash contracts/script/deploy-mainnet.sh <chain-slug> --phase handover-gate
#       The live exit gate (#944), run after the Timelock has accepted
#       every pending ownership. Read-only: HandoverGate.s.sol rebuilds
#       every role holder from the chain's role events and fails on any
#       key the governance plan does not name.
#
#   bash contracts/script/deploy-mainnet.sh <chain-slug> --phase launch
#       The first unpause (#945). The contracts phase leaves the Diamond
#       PAUSED, so it is never live under the hot admin key. After the
#       handover gate, Launch.s.sol reads every readiness requirement off
#       the chain (treasury, sanctions oracle, price feed, swap route,
#       CCIP lanes), and prints the Timelock `schedule` / `execute` calls
#       for the Governance Safe. Broadcasts nothing; re-run after the
#       Timelock executes to confirm and record it.
#
#   bash contracts/script/deploy-mainnet.sh <chain-slug> --phase abi-sync
#       Runs the three export scripts. No on-chain effect — safe to
#       re-run. Usually run after `--phase contracts` lands.
#
#   bash contracts/script/deploy-mainnet.sh <chain-slug> --phase cf-app
#       Builds apps/app (the dApp) and deploys to Cloudflare Workers
#       Static Assets via wrangler. Requires the monorepo's `pnpm
#       install` to have populated `apps/app/node_modules`.
#
#   bash contracts/script/deploy-mainnet.sh <chain-slug> --phase cf-www
#       Builds apps/www (the marketing site) and deploys via wrangler.
#       Same install prerequisite as cf-app.
#
#   bash contracts/script/deploy-mainnet.sh <chain-slug> --phase cf-keeper
#       Deploys apps/keeper (autonomous HF-liquidation Worker) via
#       wrangler. Stateless — reads RPC + signing key from per-Worker
#       wrangler secrets. The phase verifies the chain-specific RPC
#       secret is present on the Worker before claiming success.
#
#   bash contracts/script/deploy-mainnet.sh <chain-slug> --phase cf-indexer
#       Deploys apps/indexer (D1 indexer + read-only API) via
#       wrangler, then applies any pending D1 migrations to the shared
#       `vaipakam-warm` database. The indexer is the only Worker
#       that owns migrations — keeper + agent are stateless. It writes
#       no cursor: the indexer adopts a fresh Diamond as a new epoch
#       and scans from its deploy block (#2763).
#
#   bash contracts/script/deploy-mainnet.sh <chain-slug> --phase cf-agent
#       Deploys apps/agent (notifications + frames + agent surfaces)
#       via wrangler. Stateless; same per-Worker RPC-secret check as
#       cf-keeper.
#
#   bash contracts/script/deploy-mainnet.sh <chain-slug> --phase verify
#       Read-only smoke checks against the deployed Diamond.
#
#   --phase pause-rehearsal is REFUSED on mainnet — that phase is
#       testnet-only, where it exists in deploy-testnet.sh as a
#       sub-5-minute N-chain simultaneous-pause drill (cross-chain-incident-style
#       defense rehearsal). On mainnet a pause is a real incident
#       lever and runs from `pause-all-chains.sh`, not from a deploy
#       script.
#
# What this script does NOT do (and never should):
#   - Role rotation to multisig + timelock — multi-party ceremony.
#     See DeploymentRunbook §6. The signers run grantRole +
#     renounceRole one at a time after this script lands `--phase
#     contracts`.
#   - CCIP lane / channel wiring across chains is the `ccip-wire`
#     phase — but it must run AFTER --phase contracts has landed on
#     every chain in the topology (ConfigureCcip reads each chain's
#     addresses.json), so it is a deliberate post-all-chains pass
#     (any order across chains — #1568 C2's repatriation bounds read
#     each chain's own pool limiter LIVE, nothing per-lane to order).
#   - `wrangler secret put` — operator-specific (TG_BOT_TOKEN,
#     RPC_*  with API keys, PUSH_CHANNEL_PK, aggregator keys, keeper
#     PK). The script doesn't know what they are; it would have no
#     way to authenticate them; and they MUST live outside the repo.
#   - Auto-promote across phases. Each phase is a deliberate operator
#     action.

set -euo pipefail

# ── Node version preflight ────────────────────────────────────────────
# Vite 5+ and Wrangler 4+ both require Node 20+. The cf-{app,www,
# keeper,indexer,agent} phases call them deep into the deploy; a
# version mismatch there manifests as obscure crashes (e.g.
# `ReferenceError: CustomEvent is not defined` from Vite). Failing
# fast at the top catches the operator before they spend hours on
# an on-chain deploy that ends in a Worker-build crash.
#
# Auto-recovers via nvm if any installed Node ≥ 20 is on disk;
# hard-fails with a clear message otherwise. Mainnet-strict — this
# runs at script start regardless of which `--phase` is requested.
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/')"
else
  NODE_MAJOR=0
fi
if [ "${NODE_MAJOR:-0}" -lt 20 ]; then
  if [ -d "$HOME/.nvm/versions/node" ]; then
    BEST_NODE_BIN=""
    while IFS= read -r CANDIDATE; do
      CANDIDATE_MAJOR="$(basename "$CANDIDATE" | sed -E 's/^v([0-9]+).*/\1/')"
      if [ "${CANDIDATE_MAJOR:-0}" -ge 20 ]; then
        BEST_NODE_BIN="$CANDIDATE/bin"
      fi
    done < <(find "$HOME/.nvm/versions/node" -maxdepth 1 -mindepth 1 -type d 2>/dev/null | sort)
    if [ -n "$BEST_NODE_BIN" ]; then
      export PATH="$BEST_NODE_BIN:$PATH"
      echo "[node-preflight] auto-switched to $BEST_NODE_BIN (was Node v$NODE_MAJOR)"
    else
      echo "Error: Node v$NODE_MAJOR detected. cf-{app,www,keeper,indexer,agent} phases need Node 20+ for Vite + Wrangler." >&2
      echo "       Either run \`nvm install 20 && nvm use 20\`, or invoke this script with PATH" >&2
      echo "       overridden to a Node-20+ install (e.g. \`PATH=/path/to/node-20/bin:\$PATH bash …\`)." >&2
      exit 1
    fi
  else
    echo "Error: Node v$NODE_MAJOR detected. cf-{app,www,keeper,indexer,agent} phases need Node 20+ for Vite + Wrangler." >&2
    echo "       Install Node 20+ (or nvm) before running this script." >&2
    exit 1
  fi
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONTRACTS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=lib/load-env.sh
source "$SCRIPT_DIR/lib/load-env.sh"
# shellcheck source=lib/deploy-env.sh
source "$SCRIPT_DIR/lib/deploy-env.sh"
# shellcheck source=lib/sentinel-reads.sh
source "$SCRIPT_DIR/lib/sentinel-reads.sh"
# shellcheck source=lib/reward-funding.sh
source "$SCRIPT_DIR/lib/reward-funding.sh"
# The one Worker RPC-secret check (#2763, #1492).
source "$SCRIPT_DIR/lib/worker-secrets.sh"
# shellcheck source=lib/ccip-lanes.sh
source "$SCRIPT_DIR/lib/ccip-lanes.sh"
# shellcheck source=lib/artifact-code-check.sh
source "$SCRIPT_DIR/lib/artifact-code-check.sh"
# shellcheck source=lib/handover-proof.sh
source "$SCRIPT_DIR/lib/handover-proof.sh"
# shellcheck source=lib/launch-list.sh
source "$SCRIPT_DIR/lib/launch-list.sh"
# shellcheck source=lib/rehearsal.sh
source "$SCRIPT_DIR/lib/rehearsal.sh"
# shellcheck source=lib/rehearsal-gate.sh
source "$SCRIPT_DIR/lib/rehearsal-gate.sh"
# shellcheck source=lib/predeploy-once.sh
source "$SCRIPT_DIR/lib/predeploy-once.sh"
REPO_ROOT="$(cd "$CONTRACTS_DIR/.." && pwd)"

# ── Provenance snapshot — MUST be taken BEFORE this script writes anything ──
# (#1490) The tree state in the provenance stamp answers "which source state
# was this deploy made FROM". Testing it after the deploy has written its own
# artifacts (addresses.json and friends) always reports dirty, so the marker
# was set on every run and distinguished nothing — least of all the case it
# exists for: a deploy cut from a tree with real uncommitted edits, which
# cannot be reproduced from the recorded commit.
#
# `git diff --quiet HEAD` (not bare `git diff`) so STAGED-but-uncommitted
# edits count too; a bare `git diff` compares against the index and reports a
# fully-staged change as clean.
TREE_COMMIT_AT_START="$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo '?')"
TREE_DIRTY_AT_START=""
# Anchored at the REPO ROOT and excluding this script's OWN output
# (Codex #1495 r5 P2). Two things were wrong before: a pathspec was
# resolved relative to `-C` rather than the root, and — more
# importantly — the snapshot counted this script's own uncommitted
# output as source drift, so simply RE-RUNNING an export before
# committing its result recreated the false-dirty stamp this change
# exists to remove.
# NO exclusion here, deliberately (Codex #1495 r6 P2). This reading is
# taken before the deploy writes anything, so it has no output of its
# own to discount — and `contracts/deployments` is an INPUT this script
# consumes (preflight resolves the recorded token address from it), so
# excluding it would hide a real uncommitted edit that changes the run.
if ! git -C "$REPO_ROOT" diff --quiet HEAD 2>/dev/null; then
  TREE_DIRTY_AT_START=" (dirty)"
fi
# ── Live re-reading of the SOURCE tree (#1502; Codex #2070 r11 P1) ──────────
# The opening snapshot is not an immutable description of this run's inputs:
# the deploy consumes source for many minutes after it (forge build, forge
# script), and a tracked file edited in between would be built and broadcast
# while the stamp said clean. This helper re-reads the tree NOW, and it is
# the ONE comparison every later site uses — the gate before the build, the
# refusal before the first broadcast, and the stamp at the end — so the
# readings cannot compare different things (#1502's first failed attempt was
# three sites with three pathspecs, one of them a silent no-op).
#
# Anchored at the repo root with an EXCLUSION of this script's own output
# root, never an allowlist of inputs (an allowlist missed foundry.toml and
# the lib submodule pointers, both of which change bytecode). Everything
# this run writes lands under `contracts/deployments` — addresses.json,
# deployment_source.json, .history, the .archive tree and its manifest — so
# that one directory is judged ONCE, at start, when it holds no output of
# this run, and every other tracked path is source and is re-judged live.
# One directory boundary, not an enumeration of outputs (r10). A mid-run
# edit to a recorded artifact of ANOTHER chain is therefore outside this
# reading on purpose: it cannot change the bytecode this run deploys, which
# is the property the stamp certifies. A git failure reads as dirty, the
# same way the opening snapshot treats it.
source_tree_dirty_now() {
  ! git -C "$REPO_ROOT" diff --quiet HEAD -- . ':(exclude)contracts/deployments' 2>/dev/null
}
# Stage 3 / Stage 4 source-tree split — see CLAUDE.md "Worker ABI
# consumption (Stage 3 split)" + "Frontend ABI sync". apps/app and
# apps/www are the two SPAs; apps/{keeper,indexer,agent} are the
# three focused Workers that replaced the old `ops/hf-watcher`
# monolith. The legacy `ops/hf-watcher` tree is archived under
# `alpha/hf-watcher/` and is never deployed by this script.
APP_DIR="$REPO_ROOT/apps/app"
WWW_DIR="$REPO_ROOT/apps/www"
KEEPER_DIR="$REPO_ROOT/apps/keeper"
INDEXER_DIR="$REPO_ROOT/apps/indexer"
AGENT_DIR="$REPO_ROOT/apps/agent"

cd "$CONTRACTS_DIR"

# ── Args ──────────────────────────────────────────────────────────────

if [ $# -lt 3 ]; then
  cat >&2 <<EOF
Usage:
  bash contracts/script/deploy-mainnet.sh <chain-slug> --phase <phase> [confirm-flags]

Mainnet chain-slugs:
  ethereum  base  arbitrum  optimism  bnb  polygon

Phases:
  preflight       — Read-only, run first. No broadcasts.
  contracts       — Diamond + Timelock + CCIP cross-chain stack.
                    Requires --confirm-i-have-multisig-ready
  ccip-wire       — CCIP lane / channel wiring via ConfigureCcip.s.sol.
                    Run after `contracts` has landed on every chain.
  swap-adapters   — Phase 7a aggregator adapters via
                    DeploySwapAdapters.s.sol. Requires
                    INITIAL_SETTLERS env var.
  configure       — DiamondConfigSpell: ConfigureVPFIToken +
                    ConfigureOracle + ConfigureRewardReporter +
                    ConfigureNFTImageURIs in one operator-action.
                    ConfigureVPFIBuy is opt-in (--configure-vpfi-peg);
                    the launch posture leaves VPFI unpriced (#884).
  handover        — Rotate roles + ownership to governance topology.
                    Requires --confirm-i-have-multisig-ready
  handover-gate   — Read-only live exit gate (HandoverGate.s.sol): the
                    chain's role holders, owners and CCT admin must
                    match the governance topology. Run after the Safe
                    has executed every acceptOwnership.
  launch          — The first unpause (Launch.s.sol, #945). Broadcasts
                    nothing: requires every readiness check met and the
                    handover done, then prints the Timelock proposal the
                    Governance Safe schedules. Re-run to record it once
                    executed.
  abi-sync        — packages/contracts ABI + deployments.json sync
                    + sibling keeper-bot repo (when present).
  cf-app         — Build + wrangler deploy apps/app (the dApp).
  cf-www          — Build + wrangler deploy apps/www (marketing).
  cf-keeper       — wrangler deploy apps/keeper (autonomous keeper).
  cf-indexer      — D1 migrations (apply + verify), then wrangler deploy apps/indexer
                    on the shared `vaipakam-warm` database.
  cf-agent        — wrangler deploy apps/agent (notifications, frames).
  verify          — Read-only smoke checks.

For testnet rehearsals (mirrors this tiered phase model + adds a
pause-rehearsal phase), use deploy-testnet.sh.
For Anvil + dev quick-iteration, use deploy-chain.sh.
EOF
  exit 1
fi

# ── Load .env BEFORE parsing anything the operator typed ──────────────
#
# BOTH halves are needed and each fixes a different failure:
#
#   READ AS DATA (lib/load-env.sh) — `source` executes the file in this
#   shell, and no ordering survives that: it can `set -- …` and supply the
#   command line itself.
#
#   LOAD FIRST — data-loading alone does NOT stop a plain `FRESH=1` from
#   overwriting a parsed 0. #1938 r4 caught me removing this ordering after
#   the data-loader landed, on the reasoning that position no longer
#   mattered; it does, for exactly the case #1932 was filed about. Parsing
#   afterwards means what the operator typed is assigned last.
#
# Placed after the usage guard so `--help` and a no-argument run still exit
# without requiring a `.env`.
# A rehearsal (#3891) is decided before the load, so the loader can leave
# every key variable out of this shell.
rehearsal_prescan "$@"
# The settings come from the committed file, the secrets from `.env`
# (lib/deploy-env.sh). Only a rehearsal may do without a `.env`.
SETTINGS_FILE="$(deploy_settings_file mainnet)"
__env_optional=()
[ "$REHEARSE" = 1 ] && __env_optional=(--secrets-optional)
# shellcheck disable=SC2046 # zero or one option, never with spaces
load_deploy_env "${__env_optional[@]+"${__env_optional[@]}"}" "$SETTINGS_FILE" "$(deploy_secrets_file "$CONTRACTS_DIR/.env")" $(rehearsal_env_load_flags) || exit 1
# #3896 — the input digest the rehearsal gate compares, worked out here,
# before this script derives or exports anything, which is the point at which
# the rehearsal driver works out its own.
rehearsal_gate_capture_inputs "$SETTINGS_FILE"

CHAIN_SLUG="$1"; shift

PHASE=""
CONFIRM_MULTISIG=0
CONFIGURE_VPFI_PEG_OPT=0
CONFIRM_ORPHANS=0
FRESH=0
CONFIRM_PURGE_MAINNET=0
CONFIRM_HW_SIGNER=0
CONFIRM_DEADLINE_RESET=0

while [ $# -gt 0 ]; do
  case "$1" in
    --phase)
      shift
      PHASE="$1"
      ;;
    --confirm-i-have-multisig-ready) CONFIRM_MULTISIG=1 ;;
    --fresh)                         FRESH=1 ;;
    # #3896 — the rehearsal gate on a fresh deploy: the plan the rehearsal
    # ran.
    --plan)
      shift
      REHEARSAL_GATE_PLAN="${1:-}"
      ;;
    # #5225: the result GitHub signed for this deploy tag, in place of a
    # verdict made on this machine.
    --signed)
      shift
      REHEARSAL_GATE_SIGNED="${1:-}"
      [ -n "$REHEARSAL_GATE_SIGNED" ] || { echo "Error: --signed needs a deploy tag" >&2; exit 1; }
      ;;
    # #3891 — a deploy rehearsal on a local fork of the mainnet chain. Set
    # already by rehearsal_prescan; entered (or refused) once the RPC is known.
    --rehearse)                      REHEARSE=1 ;;
    # #884 — per-RUN opt-in to pricing VPFI. Deliberately a flag rather
    # than an env var: the wrappers source a shared .env, so an exported
    # CONFIGURE_VPFI_PEG=1 from another deploy would otherwise change this
    # deploy's PRODUCT silently. The configure phase forces the env value
    # off and reads only what this flag sets.
    --configure-vpfi-peg)            CONFIGURE_VPFI_PEG_OPT=1 ;;
    # MAINNET-only second gate. --fresh on mainnet wipes the
    # canonical deploy from this chain's directory; this confirm
    # asserts the operator has reviewed the archived state and
    # genuinely intends to abandon the prior on-chain deploy.
    --confirm-purging-prior-mainnet-deploy) CONFIRM_PURGE_MAINNET=1 ;;
    --confirm-orphans-prior-onchain-state)  CONFIRM_ORPHANS=1 ;;
    # Ratified 2026-05-14 — operator's signed statement that the
    # Admin EOA's signing path is a hardware wallet, not a .env
    # hot key. The script can't verify the signing path directly,
    # but the flag's presence is recorded in .markers/ for the
    # audit trail.
    --confirm-mainnet-hardware-signer) CONFIRM_HW_SIGNER=1 ;;
    # Operator's intentional override of the 48h handover deadline
    # (e.g. config truly took longer than 48h for legitimate
    # reasons — a chain bridge outage, an LZ DVN re-config).
    # Resetting the timestamp restarts the 48h window. Logged in
    # .markers/ for the audit trail.
    --reset-handover-deadline) CONFIRM_DEADLINE_RESET=1 ;;
    *)
      echo "Unknown flag: $1" >&2
      exit 1
      ;;
  esac
  shift
done

if [ -z "$PHASE" ]; then
  echo "Error: --phase <phase> required" >&2
  exit 1
fi

# ── Mainnet chain registry ────────────────────────────────────────────
# (#687-A removed the cross-chain VPFI buy adapter; the per-chain
# WETH-pull payment-token column it required is gone.)

case "$CHAIN_SLUG" in
  ethereum)
    CHAIN_ID=1;       RPC_VAR="ETHEREUM_RPC_URL";      IS_CANONICAL=0; CCIP_SLUG="ETHEREUM" ;;
  base)
    CHAIN_ID=8453;    RPC_VAR="BASE_RPC_URL";          IS_CANONICAL=1; CCIP_SLUG="BASE" ;;
  arbitrum)
    CHAIN_ID=42161;   RPC_VAR="ARBITRUM_RPC_URL";      IS_CANONICAL=0; CCIP_SLUG="ARBITRUM" ;;
  optimism)
    CHAIN_ID=10;      RPC_VAR="OPTIMISM_RPC_URL";      IS_CANONICAL=0; CCIP_SLUG="OPTIMISM" ;;
  polygon-zkevm)
    cat >&2 <<EOF
Refusing to run 'polygon-zkevm' from deploy-mainnet.sh.

zk-rollup chains are excluded from Vaipakam's cross-chain set by operator
decision — see LayerZeroToChainlinkCcipMigration.md §10. There is no CCIP
chain selector for chain 1101, so the 'ccip-wire' phase could not wire it;
the chain is intentionally not a deploy target.
EOF
    exit 1
    ;;
  bnb)
    CHAIN_ID=56;      RPC_VAR="BNB_RPC_URL";           IS_CANONICAL=0; CCIP_SLUG="BNB" ;;
  polygon)
    CHAIN_ID=137;     RPC_VAR="POLYGON_RPC_URL";       IS_CANONICAL=0; CCIP_SLUG="POLYGON" ;;
  anvil|sepolia|base-sepolia|arb-sepolia|op-sepolia|bnb-testnet|polygon-amoy)
    cat >&2 <<EOF
Refusing to run testnet chain '$CHAIN_SLUG' from deploy-mainnet.sh.
Use deploy-chain.sh — it's the testnet one-shot.
EOF
    exit 1
    ;;
  *)
    echo "Unknown chain-slug: $CHAIN_SLUG" >&2
    exit 1
    ;;
esac

# ── Load .env ─────────────────────────────────────────────────────────


RPC="${!RPC_VAR:-}"
# A rehearsal reaches the chain's fork on loopback, never the chain's RPC.
if [ "$REHEARSE" = 1 ]; then
  RPC="${VAIPAKAM_REHEARSAL_RPC_URL:-}"
  if [ -z "$RPC" ]; then
    echo "Error: --rehearse needs VAIPAKAM_REHEARSAL_RPC_URL (the fork script/rehearse.sh started)." >&2
    exit 1
  fi
fi
if [ -z "$RPC" ]; then
  echo "Error: \$$RPC_VAR not set in .env." >&2
  exit 1
fi

# ── Rehearsal or real run (#3891, design §11-§13) ─────────────────────
rehearsal_set_roots "$CONTRACTS_DIR"
rehearsal_enter "$RPC" "$CONTRACTS_DIR" "$CONTRACTS_DIR/.env" || exit 1
rehearsal_refuse_marker_node "$RPC" || exit 1

# ── Whether this chain carries the platform token (deploy step 4, #3824) ──
# The launch list decides it, not a flag: its `platform-token-and-transport`
# row for this chain (`not-installed` on every main network at launch).
# Read once here and used by every phase, so the contracts phase never
# deploys the token and its transport where the list says not installed,
# and the later phases never ask for settings that only exist with it.
# `--skip-vpfi` is the testnet wrappers' flag; here the list is the only
# source, so there is nothing to keep in agreement with it.
TOKEN_ROW=$(launch_list_value "$CHAIN_ID" 1 platform-token-and-transport) || exit 1
case "$TOKEN_ROW" in
  not-installed) SKIP_VPFI=1 ;;
  on|off)        SKIP_VPFI=0 ;;
  *)
    echo "Error: the launch list does not answer platform-token-and-transport for chain $CHAIN_ID ($TOKEN_ROW)." >&2
    echo "       Answer it in contracts/script/launch/launch-list.json before deploying a main network." >&2
    exit 1
    ;;
esac
if [ "$SKIP_VPFI" = "1" ]; then
  TOKEN_NOTE="the launch list says not-installed: no platform token, transport or rewards on this chain"
else
  TOKEN_NOTE="the launch list says $TOKEN_ROW: the platform token and its transport are deployed"
fi

# Per-chain CCIP infrastructure dispatch. The CCIP scripts read a
# single CCIP_ROUTER / CCIP_RMN_PROXY (the `contracts` phase) and
# CCIP_TOKEN_ADMIN_REGISTRY / CCIP_REGISTRY_MODULE_OWNER_CUSTOM (the
# `ccip-wire` phase), each the active chain's. All four differ per
# chain — Ethereum, Base, Arbitrum, Optimism, BNB, Polygon each have a
# distinct CCIP Router / RMN proxy / registry — so the .env carries a
# `<VAR>_<SLUG>` entry per chain and the active chain's set is resolved
# here.
#
# On mainnet a bare `CCIP_*` is NOT a safe fallback: if the per-slug var
# for the selected chain is missing, that bare value silently applies
# SOME OTHER chain's router / registry to this deploy — a miswired
# cross-chain lane that preflight (presence-only) would not catch. So a
# bare `CCIP_*` with no matching `<VAR>_<SLUG>` is a hard error here.
for _ccip_var in CCIP_ROUTER CCIP_RMN_PROXY \
                 CCIP_TOKEN_ADMIN_REGISTRY CCIP_REGISTRY_MODULE_OWNER_CUSTOM; do
  _ccip_slug_var="${_ccip_var}_${CCIP_SLUG}"
  if [ -n "${!_ccip_slug_var:-}" ]; then
    export "$_ccip_var"="${!_ccip_slug_var}"
  elif [ -n "${!_ccip_var:-}" ]; then
    echo "Error: $_ccip_slug_var is not set in the settings file, but a bare $_ccip_var is —" >&2
    echo "       that would wire the WRONG chain's CCIP address into the" >&2
    echo "       $CHAIN_SLUG deploy. Set $_ccip_slug_var explicitly." >&2
    exit 1
  fi
  # If neither is set, $_ccip_var stays unset — the env preflight / the
  # phase's own checks report it as a plain missing var.
done
# Deploy step 4: a chain without the platform token declares no CCIP router,
# registry or lane, whatever the shared .env holds. The launch check reads an
# unset registry and an empty lane list as "nothing declared" (met as not
# applicable); a value left over from a token chain would instead declare a
# pool this chain does not have.
if [ "$SKIP_VPFI" = "1" ]; then
  unset CCIP_ROUTER CCIP_RMN_PROXY CCIP_TOKEN_ADMIN_REGISTRY CCIP_REGISTRY_MODULE_OWNER_CUSTOM CCIP_LANE_CHAIN_IDS
fi

# ── Phase markers + history sidecar ───────────────────────────────────
# Mainnet runs each phase as a deliberate operator action — no auto-
# resume / auto-chain. Markers serve as a tamper-evident record of
# "did I already run this phase?" so the operator can audit ahead of
# the role-rotation ceremony, and so a re-run of a phase that already
# landed prints a loud notice (instead of silently re-broadcasting
# txs that would mint a duplicate Diamond etc.).

DEPLOY_DIR="$RECORDS_ROOT/$CHAIN_SLUG"
MARKERS_DIR="$DEPLOY_DIR/.markers"
HISTORY_DIR="$DEPLOY_DIR/.history"
mkdir -p "$DEPLOY_DIR" "$MARKERS_DIR" "$HISTORY_DIR"

phase_already_done() {
  local p="$1"
  [ -f "$MARKERS_DIR/phase-$p.done" ]
}

mark_phase_done() {
  local p="$1"
  date +"%Y-%m-%dT%H:%M:%S%z" > "$MARKERS_DIR/phase-$p.done"
}

snapshot_addresses() {
  local label="$1"
  if [ -f "$DEPLOY_DIR/addresses.json" ]; then
    cp "$DEPLOY_DIR/addresses.json" "$HISTORY_DIR/$label-$(date +%s).json"
  fi
}

# ── Preflight gate ────────────────────────────────────────────────────
# The phase dispatcher does NOT enforce that `--phase preflight` ran
# before a broadcasting phase — an operator can invoke `contracts`,
# `ccip-wire`, `swap-adapters`, `configure` or `handover` directly. So
# the two safety checks that MUST hold before any broadcast — the RPC
# actually serves the expected chain, and the mainnet hardware-signer
# attestation — are factored here and re-run at the top of every
# broadcasting phase. `phase_preflight` calls the same gate, then adds
# its fuller (env-presence / balance / WETH) checks.

_assert_rpc_chain() {
  # A mispointed RPC URL is the single most dangerous deploy mistake —
  # broadcasting a chain's deploy against the wrong network. Re-checked
  # before every broadcast, not just in the optional preflight phase.
  local hex dec
  hex=$(curl -s -X POST -H 'Content-Type: application/json' \
    -d '{"jsonrpc":"2.0","method":"eth_chainId","id":1}' "$RPC" \
    | sed -E 's/.*"result":"([^"]+)".*/\1/' || true)
  dec=$(printf "%d\n" "$hex" 2>/dev/null || echo 0)
  if [ "$dec" != "$CHAIN_ID" ]; then
    echo "FAIL: $RPC_VAR points at chainId=$dec, expected $CHAIN_ID for '$CHAIN_SLUG'." >&2
    exit 1
  fi
  echo "  ✓ RPC chainId matches  ($CHAIN_ID)"
}

_assert_mainnet_hw_signer() {
  # The Admin EOA holds ADMIN_ROLE / ORACLE_ADMIN_ROLE / etc. through
  # the entire config window between `--phase contracts` and `--phase
  # handover` (hours-to-days). A hot .env key compromised in that window
  # = full protocol control to the attacker. Refuse to broadcast on
  # mainnet unless the operator has attested to a hardware signer — the
  # `--confirm-mainnet-hardware-signer` flag is that signed statement
  # (the script can't verify the signing path directly; `.markers/`
  # records the flag was passed).
  if [ "$CONFIRM_HW_SIGNER" != "1" ]; then
    cat >&2 <<EOF

FAIL: mainnet broadcast requires the hardware-wallet attestation.

Refusing to broadcast with ADMIN_PRIVATE_KEY sourced from .env on
MAINNET. Re-run with --confirm-mainnet-hardware-signer once the Admin
EOA's signing path is a hardware wallet (Ledger / Trezor / Frame / …).
EOF
    exit 1
  fi
  echo "  ✓ Mainnet hardware-signer attestation passed"
}

_assert_review_findings_closed() {
  # The launch check `review findings closed` (#3937): every review-only pull
  # request closed, every review thread closed by a closing line whose fix is
  # in this checkout's HEAD, no open `review-finding` card in either
  # repository, the coverage report at 100% or every exception accepted by
  # the owner, and the committed findings report current. It reads the
  # private review repository with REVIEW_REPO_TOKEN (read-only); no answer
  # is a refusal. It prints the verdict and counts only.
  # The coverage report is made here, from this checkout, and never taken from
  # outside: a value of REVIEW_COVERAGE_JSON in the shell is not read.
  local coverage
  coverage="$(mktemp)"
  if ! node "$REPO_ROOT/contracts/script/review-coverage.mjs" report --json "$coverage" > /dev/null; then
    rm -f "$coverage"
    echo "FAIL: the coverage report could not be made from this checkout (#3937); no mainnet broadcast." >&2
    exit 1
  fi
  if ! (cd "$REPO_ROOT" && LAUNCH_COMMIT="$(git rev-parse HEAD)" \
        REVIEW_COVERAGE_JSON="$coverage" \
        PUBLIC_REPO="${PUBLIC_REPO:-vaipakam/vaipakam}" \
        node .github/scripts/review-findings-check.mjs); then
    rm -f "$coverage"
    echo "FAIL: review findings are not all closed (#3937); no mainnet broadcast." >&2
    exit 1
  fi
  rm -f "$coverage"
  echo "  ✓ Review findings closed"
}

_assert_second_round_complete() {
  # Every declaration of this checkout's HEAD read again, fresh and in full,
  # after the refactor (#5016). Needs the full history and tags. Prints counts
  # and the names still to read only.
  if ! node "$REPO_ROOT/contracts/script/second-round.mjs" gate; then
    echo "FAIL: the second round is not complete (#5016); no mainnet broadcast." >&2
    exit 1
  fi
  echo "  ✓ Second round complete"
}

# The critical gate every broadcasting phase runs first.
_preflight_gate() {
  _assert_rpc_chain
  # A rehearsal holds no key, so there is no signing path to attest; the
  # real run that follows it still must.
  if [ "$REHEARSE" = 1 ]; then
    echo "  · rehearsal: no key is loaded, so the hardware-signer attestation is the real run's"
  else
    _assert_mainnet_hw_signer
  fi
  _assert_review_findings_closed
  _assert_second_round_complete
}

# ── Phase: preflight ──────────────────────────────────────────────────

phase_preflight() {
  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-mainnet.sh — preflight  ($CHAIN_SLUG / $CHAIN_ID)"
  echo "═══════════════════════════════════════════════════════════════"

  # 1. The critical gate — RPC chain match + mainnet hardware-signer.
  _preflight_gate

  # 2. Required env vars
  MISSING=()
  echo "  platform token: $TOKEN_NOTE"
  # A rehearsal holds no key; it needs the role ADDRESSES instead (Signers).
  if [ "$REHEARSE" = 1 ]; then _signer_vars="DEPLOYER_ADDRESS ADMIN_ADDRESS"
  else _signer_vars="DEPLOYER_PRIVATE_KEY DEPLOYER_ADDRESS ADMIN_PRIVATE_KEY ADMIN_ADDRESS"; fi
  # shellcheck disable=SC2086 # a fixed list of names
  for v in $_signer_vars TREASURY_ADDRESS \
           TIMELOCK_PROPOSER PAUSER_ADDRESS; do
    if [ -z "${!v:-}" ]; then MISSING+=("$v"); fi
  done
  # Everything below belongs to the platform token, its transport and the
  # rewards, so a chain without them (deploy step 4) needs none of it.
  if [ "$SKIP_VPFI" = "0" ]; then
  for v in VPFI_OWNER VPFI_TREASURY VPFI_INITIAL_MINTER CCIP_ROUTER CCIP_RMN_PROXY; do
    if [ -z "${!v:-}" ]; then MISSING+=("$v"); fi
  done
  # Mirror chains need BASE_CHAIN_ID — canonical Base's EVM chain id —
  # for DeployCrosschain to wire the reward flow back to Base.
  if [ "$IS_CANONICAL" = "0" ] && [ -z "${BASE_CHAIN_ID:-}" ]; then
    MISSING+=("BASE_CHAIN_ID  (REQUIRED on mirror chains — canonical Base chain id, 8453)")
  fi
  # #3891, design ruling 2026-11-22 — BASE_REWARD_DEPLOYMENT and
  # MIRROR_REWARD_DEPLOYMENTS are no longer operator inputs: the new
  # Diamonds do not exist at preflight, and configure takes them from the
  # chains' own records (refusing on mainnet when a record is missing).
  # Canonical Base still needs its expected source set, which configure's
  # coverage check reads.
  if [ "$IS_CANONICAL" = "1" ] && [ -z "${REWARD_EXPECTED_SOURCE_CHAIN_IDS:-}" ]; then
    MISSING+=("REWARD_EXPECTED_SOURCE_CHAIN_IDS  (REQUIRED on canonical Base — every reward source chain id, Base included)")
  fi
  fi
  if [ ${#MISSING[@]} -ne 0 ]; then
    echo "FAIL: required values missing (settings in deployments/mainnets.settings.env, secrets in .env):"
    for v in "${MISSING[@]}"; do echo "    - $v"; done
    exit 1
  fi
  echo "  ✓ Required env vars present"

  # 3. Deployer balance
  DEPLOYER_ADDR=$(vk_role_address DEPLOYER 2>/dev/null || echo "?")
  BAL=$(cast balance "$DEPLOYER_ADDR" --rpc-url "$RPC" 2>/dev/null || echo "?")
  echo "  ✓ Deployer:  $DEPLOYER_ADDR    balance: $BAL wei"

  echo
  echo "preflight OK. Next: --phase contracts --confirm-i-have-multisig-ready"
}

# ── Helper: archive existing chain state under .archive/<ISO-8601>/ ──
# Same shape as deploy-testnet.sh's archive_chain_state — moves the
# state surface (addresses.json + deployment_source.json + .markers
# + .history + addresses.prior-rehearsal.* sidecars) into a single
# timestamped subdirectory, then re-creates empty .markers + .history
# scaffolding. On MAINNET this is a high-blast-radius action: it
# logically abandons the prior on-chain deploy. Gated behind
# --fresh + --confirm-purging-prior-mainnet-deploy so a typo on
# mainnet day cannot rotate the diamond.
# ── #1566: the archived deployment must land in the COMMITTED inventory as part
# of the archive operation (Codex #2070 r8 P1). `.archive/` is gitignored, so a
# clean checkout has no local entry for the census's staleness check to detect
# after the next --fresh; the manifest would read complete while omitting the
# retired Diamond. The check must BE the operation: this append happens here,
# in the same step that moves the artifact, and a failure to record it aborts
# the deploy before the new live artifact can replace the old one.
# Codex #2070 r12 P1 — this used to be an inline node read-modify-write, and
# two chains running --fresh at once could each read the old inventory, append
# only their own archive and overwrite in either order: both reported success,
# both moved their prior artifacts into the gitignored tree, and the last
# writer silently dropped the other Diamond from the committed record. The
# write now goes through the ONE manifest writer the census also uses —
# packages/contracts/scripts/archive-manifest.mjs — which takes an exclusive
# lock (mkdir, portable), merges over the file as it stands INSIDE the lock,
# writes by atomic rename and reads the result back before reporting. A lock
# it cannot take fails non-zero, and this function's non-zero return aborts
# the archive before anything is moved.
append_archive_manifest() {
  local chain_slug="$1" stamp="$2" addr="$3"
  local manifest="$RECORDS_ROOT/archive-manifest.json"
  local writer="$REPO_ROOT/packages/contracts/scripts/archive-manifest.mjs"
  [ -f "$addr" ] || { echo "  (no addresses.json to record)"; return 0; }
  command -v node >/dev/null 2>&1 || { echo "ERROR: node is required to record the archived deployment in $manifest" >&2; return 1; }
  [ -f "$writer" ] || { echo "ERROR: manifest writer missing at $writer" >&2; return 1; }
  # #2548 (Codex #2552 r3) — the code check is part of the append, so no
  # caller (top-level archive or reconcile) can record a phantom.
  append_verified_archive_entry "$manifest" "$writer" "$chain_slug" "$stamp" "$addr" "$RPC" || return 1
}

# Every local archive that the committed inventory does not yet list is
# recorded before anything else moves — a half-failed earlier run (append
# failed after the move, or the script died between the two) must not leave a
# retired Diamond unrecorded forever (Codex #2070 r9 P1). Idempotent.
reconcile_unrecorded_archives() {
  local chain_slug="$1"
  local deploy_dir="$RECORDS_ROOT/$chain_slug"
  [ -d "$deploy_dir/.archive" ] || return 0
  local d
  for d in "$deploy_dir"/.archive/*/; do
    [ -f "$d/addresses.json" ] || continue
    append_archive_manifest "$chain_slug" "$(basename "$d")" "$d/addresses.json" \
      || { echo "ERROR: could not reconcile archived deployment $(basename "$d") into archive-manifest.json" >&2; return 1; }
  done
}

archive_chain_state() {
  local chain_slug="$1"
  local deploy_dir="$RECORDS_ROOT/$chain_slug"
  local stamp
  stamp=$(date -u +%Y-%m-%dT%H-%M-%SZ)
  local archive="$deploy_dir/.archive/$stamp"

  # Reconcile first, then RECORD the artifact we are about to archive while it
  # is still in place — the committed inventory must never lag the move
  # (Codex #2070 r9 P1: an append that failed AFTER the mv left the archive
  # unrecorded, and the next --fresh saw no top-level artifact to revisit).
  # Nothing is moved unless both succeed.
  reconcile_unrecorded_archives "$chain_slug" \
    || { echo "ERROR: unrecorded local archives could not be reconciled; refusing to archive" >&2; exit 1; }
  append_archive_manifest "$chain_slug" "$stamp" "$deploy_dir/addresses.json" \
    || { echo "ERROR: could not record the deployment being archived in archive-manifest.json; refusing to archive" >&2; exit 1; }

  mkdir -p "$archive"
  for entry in addresses.json deployment_source.json storage-layout.json storage-layout.anchor.json .markers .history; do
    if [ -e "$deploy_dir/$entry" ]; then
      mv "$deploy_dir/$entry" "$archive/" 2>/dev/null || true
    fi
  done
  for prior in "$deploy_dir"/addresses.prior-rehearsal.*.json; do
    [ -f "$prior" ] && mv "$prior" "$archive/" 2>/dev/null || true
  done
  mkdir -p "$deploy_dir/.markers" "$deploy_dir/.history"

  echo "  ✓ archived prior chain state -> $(realpath --relative-to="$CONTRACTS_DIR" "$archive")/"
}

# ── Phase: contracts ──────────────────────────────────────────────────

phase_contracts() {
  _preflight_gate
  # #3824 — SKIP_VPFI comes from the launch list (above). The same check the
  # testnet wrappers run still refuses a chain whose artifact disagrees: one
  # that already records the token where the list now says not installed.
  require_skip_vpfi_agrees "$CHAIN_ID" 1 "$SKIP_VPFI" "$DEPLOY_DIR/addresses.json" || exit 1
  echo "  platform token: $TOKEN_NOTE"
  if [ "$CONFIRM_MULTISIG" != "1" ]; then
    cat >&2 <<EOF
Refusing --phase contracts on mainnet without --confirm-i-have-multisig-ready.

This phase deploys the Diamond and the Timelock on $CHAIN_SLUG, and the platform
token's lane and reward messenger where the launch list installs them ($TOKEN_NOTE).
Once landed, the role-rotation ceremony (DeploymentRunbook §6) must run on
the same day to renounce DEPLOYER_ROLE / DEFAULT_ADMIN_ROLE / etc.

Re-run with the flag once the multisig signers are reachable.
EOF
    exit 1
  fi

  # #3896 — the rehearsal gate, once per chain, before anything this phase
  # sends: a fresh deploy (--fresh, or no Diamond recorded yet) needs a green
  # rehearsal of this commit, these inputs and this plan, forked less than
  # 24 hours ago, signed by GitHub and approved by the admin (--signed). A
  # rehearsal run itself is what produces the verdict, so it skips this.
  if [ "$FRESH" = "1" ] || ! jq -e '.diamond // empty' "$DEPLOY_DIR/addresses.json" >/dev/null 2>&1; then
    rehearsal_gate_check mainnet "$CHAIN_SLUG" || exit 1
  fi

  # The build comes before the phase's first script: every `forge script` here
  # runs with --no-compile, so what is sent is what the gate just compared.
  echo "[1] build"
  rehearsal_gate_build || exit 1

  # #857 — VPFI-token config validation: ONE pre-broadcast gate. The single
  # source of truth for the fresh-mint / force-rotate / carry-forward decision
  # (and every reuse-address check) lives in DeployVPFIToken._resolveMode(); run
  # its no-broadcast preflight() HERE — before [2] DeployDiamond AND before the
  # --fresh archive (so it can still read the recorded .vpfiToken) — so any
  # invalid VPFI config fails BEFORE anything is broadcast (rather than at [3b],
  # after Diamond + Timelock already landed → partial deploy). No-op on mirror
  # chains. This replaces the former jq/cast preflight duplicated across the
  # three deploy scripts.
  if [ "$IS_CANONICAL" = "1" ] && [ "$SKIP_VPFI" = "0" ]; then
    echo "[1c] VPFI token preflight (mode validation, no broadcast)"
    # Pass $FRESH through as VPFI_TOKEN_FRESH so _resolveMode() knows a --fresh
    # redeploy is about to archive the recorded .vpfiToken — otherwise it would
    # read the still-present old token and reject the documented --fresh mint.
    VPFI_TOKEN_FRESH="$FRESH" \
      forge script script/DeployVPFIToken.s.sol --sig "preflight()" --rpc-url "$RPC"
  fi

  # ── Detect-and-refuse on a chain dir with a deployed Diamond ─────
  # Same shape as deploy-testnet.sh's gate but with a SECOND mainnet-
  # only confirm flag (--confirm-purging-prior-mainnet-deploy) on top
  # of --fresh. On mainnet, --fresh + the second confirm is the
  # operator's affirmative "yes, I am abandoning the prior on-chain
  # deploy and I have reviewed the archive". Without both, the
  # script refuses.
  # #1566 (Codex #2070 r10 P1) — on --fresh, reconcile every local archive into
  # the committed inventory BEFORE the live artifact is consulted; the
  # half-failed case (artifact already archived, append failed) has no
  # existing_diamond to read, so a reconcile inside archive_chain_state alone
  # never reached it. Nothing below proceeds until the inventory is whole.
  if [ "$FRESH" = "1" ]; then
    reconcile_unrecorded_archives "$CHAIN_SLUG" \
      || { echo "ERROR: unrecorded local archives could not be reconciled into archive-manifest.json; refusing --fresh" >&2; exit 1; }
  fi
  local existing_diamond
  existing_diamond=$(jq -r '.diamond // empty' "$DEPLOY_DIR/addresses.json" 2>/dev/null || echo "")
  if [ -n "$existing_diamond" ] && [ "$existing_diamond" != "null" ]; then
    if [ "$FRESH" != "1" ] || [ "$CONFIRM_PURGE_MAINNET" != "1" ]; then
      cat >&2 <<EOF
Refusing --phase contracts: $DEPLOY_DIR/addresses.json already has a
deployed Diamond at $existing_diamond.

A re-run without the --fresh dance would silently overwrite the
deployed addresses.json keys (Diamond, Timelock, CCIP-stack proxies)
with new addresses, leaving a mixed-state artifact the operator can't
tell at a glance is internally consistent.

To proceed (HIGH BLAST RADIUS — abandons the prior on-chain deploy):
  bash contracts/script/deploy-mainnet.sh $CHAIN_SLUG --phase contracts \\
    --confirm-i-have-multisig-ready \\
    --fresh \\
    --confirm-purging-prior-mainnet-deploy \\
    --plan <the rehearsed plan file>

Both --fresh AND --confirm-purging-prior-mainnet-deploy are required
on mainnet. --fresh archives the prior chain state under
$DEPLOY_DIR/.archive/<ISO-8601>/. The second confirm asserts you
have reviewed the archive and genuinely intend to walk away from the
prior on-chain deploy.

The re-deploy creates a NEW reward messenger at a NEW address — it is a
plain deploy, not CREATE2, so nothing needs bumping to force that. Every
other chain's lane config that names the old address must be re-pointed
at the one this run writes to addresses.json.
EOF
      exit 1
    fi
    # ── Orphan-state guard (mirror of deploy-testnet.sh:617) ────
    # Mainnet: refuse --fresh if the existing on-chain Diamond has
    # live offers/loans, unless the operator explicitly opts in.
    # Same bug class as the 2026-05-11 arb-sepolia incident — but on
    # mainnet the consequence is real-money offers/loans going
    # invisible to every off-chain consumer.
    PRIOR_DIAMOND=""
    if [ -f "$DEPLOY_DIR/addresses.json" ]; then
      PRIOR_DIAMOND=$(jq -r '.diamond // empty' "$DEPLOY_DIR/addresses.json" 2>/dev/null)
    fi
    if [ -n "$PRIOR_DIAMOND" ] && [ "$PRIOR_DIAMOND" != "null" ]; then
      ACTIVE_OFFERS=$(cast call "$PRIOR_DIAMOND" 'getActiveOffersCount()(uint256)' --rpc-url "$RPC" 2>/dev/null || echo "?")
      ACTIVE_LOANS=$(cast call "$PRIOR_DIAMOND" 'getActiveLoansCount()(uint256)' --rpc-url "$RPC" 2>/dev/null || echo "?")
      if [ "$ACTIVE_OFFERS" != "0" ] && [ "$ACTIVE_OFFERS" != "?" ] && [ -n "$ACTIVE_OFFERS" ] || \
         [ "$ACTIVE_LOANS" != "0" ] && [ "$ACTIVE_LOANS" != "?" ] && [ -n "$ACTIVE_LOANS" ]; then
        if [ "$CONFIRM_ORPHANS" != "1" ]; then
          cat >&2 <<EOF
Refusing mainnet --fresh for $CHAIN_SLUG: prior Diamond at $PRIOR_DIAMOND
has live on-chain state.

  Active offers: $ACTIVE_OFFERS
  Active loans:  $ACTIVE_LOANS

THIS IS REAL-MONEY MAINNET STATE. A --fresh archives off-chain
artifacts but cannot wipe Diamond storage. Post-deploy, those
offers/loans still exist on the prior Diamond, but every off-chain
consumer (indexer, frontend, keeper) is now pointed at the NEW
Diamond. User-visible result: "my offer disappeared, my loan
balance is gone" — followed by a support escalation.

If this is a planned migration where users have been notified and
the prior Diamond's state is being intentionally walked away from,
re-run with all three flags:
  --fresh
  --confirm-purging-prior-mainnet-deploy
  --confirm-orphans-prior-onchain-state

The third flag exists so that "yes, I am orphaning $ACTIVE_OFFERS
real offers and $ACTIVE_LOANS real loans on $CHAIN_SLUG mainnet" is
a deliberate three-step operator action.
EOF
          exit 1
        fi
        echo "  ⚠ MAINNET orphan: $ACTIVE_OFFERS active offer(s) + $ACTIVE_LOANS active loan(s)"
        echo "    on prior Diamond $PRIOR_DIAMOND will become invisible to off-chain consumers"
        echo "    (operator confirmed via --confirm-orphans-prior-onchain-state)"
      fi
    fi
    # (The canonical VPFI re-mint refusal ran in preflight above, before any
    # broadcast AND before this archive — see the "VPFI re-mint preflight" gate.)
    echo "[0a] --fresh + --confirm-purging-prior-mainnet-deploy: archiving prior chain state for $CHAIN_SLUG"
    archive_chain_state "$CHAIN_SLUG"
    echo
    echo "  ⚠ The re-deploy creates a NEW reward messenger at a NEW"
    echo "    address (plain deploy, not CREATE2). Re-point every other"
    echo "    chain's lane config at the address this run records."
    echo
  fi

  if phase_already_done "contracts"; then
    cat >&2 <<EOF
Refusing --phase contracts: marker file exists at
  $MARKERS_DIR/phase-contracts.done
indicating this phase already landed for $CHAIN_SLUG. Re-running would
deploy a SECOND Diamond with a different address and orphan the first.

If this is intentional (forensic redeploy / aborted prior attempt that
left a marker but no on-chain effect), remove the marker manually:
  rm $MARKERS_DIR/phase-contracts.done
then re-run. We refuse to auto-clear it because automated overwrites
on mainnet have a high blast radius.
EOF
    exit 1
  fi

  # Refuse a dirty working tree on mainnet. The deployment_source.json
  # is the load-bearing "which monorepo commit produced this bytecode"
  # record; with a dirty tree the recorded commit is a lie (the actual
  # bytecode includes uncommitted changes that no commit captures).
  # For testnet rehearsal the (dirty) flag is acceptable because the
  # whole rehearsal can be re-run; for mainnet it's a hard NO since
  # post-incident forensics depend on commit→bytecode equivalence.
  # Two readings, and BOTH must be clean (Codex #2070 r9 → r10 → r11):
  #  1. the tree AS IT WAS AT START — the provenance snapshot taken at the top
  #     of this script, before it wrote anything. By this point a --fresh has
  #     ALREADY run archive_chain_state: it wrote archive-manifest.json and
  #     MOVED the tracked addresses.json and deployment_source.json into the
  #     gitignored .archive tree, so a whole-tree diff here reports the
  #     deploy's own deliberate output as "uncommitted changes" and aborts
  #     every --fresh after the destructive archive (r9 P1; r10 P1 for the
  #     moved artifacts once only the manifest was excluded);
  #  2. the SOURCE tree as it stands NOW, via `source_tree_dirty_now` — a
  #     tracked file edited during the preflight / archive work is invisible
  #     to the snapshot and would be built and broadcast by the steps below
  #     (r11 P1). The helper excludes the one directory this run writes to,
  #     so the archive's outputs cannot trip it and nothing is enumerated.
  # The operator still commits the archive's outputs with the deploy.
  if [ -n "$TREE_DIRTY_AT_START" ] || source_tree_dirty_now; then
    cat >&2 <<EOF
Refusing --phase contracts: working tree is dirty (uncommitted changes).
Mainnet deploys must be reproducible from a commit hash; a dirty deploy
makes post-incident forensics ambiguous. Either commit / stash the
changes, or run from a clean checkout.

  git status --short

  # then either commit:
  git add -A && git commit -m "..."

  # or stash:
  git stash
EOF
    exit 1
  fi

  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-mainnet.sh — contracts  ($CHAIN_SLUG)"
  echo "═══════════════════════════════════════════════════════════════"

  # The gate's result, in the markers and the history record this phase's
  # archive just recreated (#3896).
  rehearsal_gate_record "$MARKERS_DIR" "$HISTORY_DIR"

  echo "[1b] Pre-deploy sanity check"
  # Deploy-sanity forge suite (facet sizes + selector coverage) + deploy
  # shell-script lint + committed-ABI sync. `--full` additionally runs
  # the entire regression suite — a mainnet deploy must not ship red
  # contracts. A failure aborts the deploy before any broadcast.
  # A rehearsal (#3891) runs the check once per tree, in its driver, before
  # the first step; running it again per chain would repeat a gate whose
  # verdict is a property of the tree, not of the chain. The full check is
  # the exception to the once-per-tree reuse (#3896): its live-fork suites
  # read chains and deployment records outside the tree. Only the run GitHub
  # made for this commit and signed (--signed, #5225) stands in for it.
  if [ "$REHEARSE" = 1 ]; then
    echo "  · rehearsal: the driver ran the pre-deploy check for this tree"
  else
    predeploy_check_once --full ${REHEARSAL_GATE_SIGNED:+--signed "$REHEARSAL_GATE_SIGNED"}
  fi

  # Arbitrum L2-block override (#853 Codex P2): forge sim can't emulate
  # `ArbSys(0x64)`, so `Deployments.currentL2Block()` reverts on Arbitrum unless
  # `ARB_L2_DEPLOY_BLOCK` is set. Derive it from THIS chain's RPC (returns the L2
  # head on Arbitrum) BEFORE the broadcast so the diamond can't land and then
  # abort before `addresses.json` is written.
  if [ "$CHAIN_ID" = "42161" ]; then
    ARB_L2_DEPLOY_BLOCK="$(cast block-number --rpc-url "$RPC" 2>/dev/null || true)"
    if [ -z "$ARB_L2_DEPLOY_BLOCK" ]; then
      echo "ERROR: could not fetch Arbitrum L2 block from \$RPC for ARB_L2_DEPLOY_BLOCK" >&2
      exit 1
    fi
    export ARB_L2_DEPLOY_BLOCK
    echo "[2·arb] ARB_L2_DEPLOY_BLOCK=$ARB_L2_DEPLOY_BLOCK (forge-sim ArbSys fallback)"
  fi

  # LAST point at which stopping is free (Codex #1495 r13 P1). Everything
  # below this line is irreversible on mainnet, so the HEAD check belongs
  # HERE — before the first broadcast — not after it.
  #
  # This is where the strict treatment is actually strict: refusing now costs
  # an operator a re-run. Refusing after [2]-[4] would cost a chain with live
  # contracts and no local record, which is why the post-broadcast path
  # records instead.
  if [ "$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo '?')" \
       != "$TREE_COMMIT_AT_START" ]; then
    cat >&2 <<EOF
Refusing to broadcast: HEAD moved between this script starting and the
first deploy transaction.
  started at: $TREE_COMMIT_AT_START
  now at:     $(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo '?')
Mainnet requires commit-to-bytecode equivalence for incident forensics, and
the artifacts built earlier in this run came from the starting commit.
Nothing has been broadcast — re-run from a stable checkout.
EOF
    exit 1
  fi

  # Same point, same reason, for the WORKTREE (Codex #2070 r11 P1; #1502):
  # an unchanged HEAD does not mean unchanged source. A tracked file edited
  # after the gate above is in the artifacts [1] just built, or would be in
  # the next script's compile, and the commit recorded at the end would not
  # reproduce them. This is still the last free stop, so refuse; after [2]
  # the same reading can only be recorded.
  if source_tree_dirty_now; then
    cat >&2 <<EOF
Refusing to broadcast: a tracked source file changed in the working tree
between this script starting and the first deploy transaction.
  git -C "$REPO_ROOT" status --short -- . ':(exclude)contracts/deployments'
Mainnet requires commit-to-bytecode equivalence for incident forensics, and
the recorded commit would not reproduce artifacts built from that edit.
Nothing has been broadcast — commit or revert the change, then re-run.
EOF
    exit 1
  fi

  echo
  # #1566 (Codex #2070 r24 P1) — mark the live publication IN PROGRESS under the
  # manifest lock BEFORE the broadcast writes addresses.json outside it; the
  # matching live-end after the artifact lands clears the marker and bumps the
  # generation. A census that takes the lock in between sees the marker and
  # refuses, so the unlocked write can no longer slip past its snapshot. Failing
  # to mark aborts here — nothing has been broadcast yet.
  # node + the manifest module are REQUIRED, not optional: the artifact's
  # identity keys are GATED in Deployments.sol on the env token matching this
  # marker (Codex #2070 r26 P1), so an unmarked run would broadcast and then
  # revert at the artifact write — fail here instead, before any broadcast.
  if ! command -v node >/dev/null 2>&1 || [ ! -f "$REPO_ROOT/packages/contracts/scripts/archive-manifest.mjs" ]; then
    echo "ERROR: node and packages/contracts/scripts/archive-manifest.mjs are required to mark the live publication before broadcasting" >&2; exit 1
  fi
  # Codex #2070 r27 P1 — a stale DEPLOY_SKIP_ARTIFACTS inherited from the
  # environment would deploy a Diamond the census inventory never sees.
  # DeployDiamond refuses it on a live broadcast before any transaction; fail
  # earlier still, before the marker is taken.
  if [ -n "${DEPLOY_SKIP_ARTIFACTS:-}" ]; then
    echo "ERROR: DEPLOY_SKIP_ARTIFACTS=${DEPLOY_SKIP_ARTIFACTS} is set — a live deploy MUST publish its artifact (the census inventory is built from it); unset it" >&2; exit 1
  fi
  LIVE_PUB_TOKEN="$$-$(date +%s)-$RANDOM"   # durable per-deploy token: only THIS deploy can end what it began (Codex #2070 r25 P1)
  node "$REPO_ROOT/packages/contracts/scripts/archive-manifest.mjs" live-begin "$RECORDS_ROOT/archive-manifest.json" "$CHAIN_SLUG" "$LIVE_PUB_TOKEN" "$$" \
    || { echo "ERROR: could not mark the live publication in archive-manifest.json (another deploy on $CHAIN_SLUG may be in progress — check for a live forge child before live-begin --force)" >&2; exit 1; }
  export VAIPAKAM_LIVE_PUBLICATION_TOKEN="$LIVE_PUB_TOKEN"
  echo "[2] DeployDiamond.s.sol"
  forge script script/DeployDiamond.s.sol --rpc-url "$RPC" --ffi --broadcast --slow

  echo
  echo "[3] DeployTimelock.s.sol"
  forge script script/DeployTimelock.s.sol --rpc-url "$RPC" --broadcast --slow

  # [3a] The LaunchGate (#945): the stateless contract the launch batch calls
  # to re-check readiness inside the Timelock's execution. Deterministic
  # address, no owner, no-op when already there. Deployed here so the launch
  # phase, which broadcasts nothing, finds it.
  echo
  echo "[3a] DeployLaunchGate.s.sol"
  forge script script/DeployLaunchGate.s.sol --rpc-url "$RPC" --broadcast --slow

  # [3a'] The feed registry (#2880): the Diamond's oracle prices every asset
  # but WETH through it, so it lands before the mock rig registers feeds into
  # it and before configure points the Diamond at it. Reused when recorded.
  echo
  echo "[3a'] DeployFeedRegistry.s.sol"
  forge script script/DeployFeedRegistry.s.sol --rpc-url "$RPC" --broadcast --slow

  # [3b] Canonical VPFI token — MUST land BEFORE DeployCrosschain, whose
  # canonical branch (Base) reads `.vpfiToken` to wrap the existing token in the
  # CCIP LockRelease pool; nothing upstream mints it, so a fresh Base mainnet run
  # fails at [4] without this step (#853 Codex P1). Mirror chains skip it — they
  # mint their own Burn/Mint VPFIMirrorToken inside [4]. DeployVPFIToken itself
  # hard-guards to canonical chain ids, so this IS_CANONICAL gate is
  # belt-and-suspenders. The duplicate-mint refusal for a --fresh re-deploy is
  # enforced in the "VPFI re-mint preflight" gate, before any broadcast — refusing here
  # would leave a partial deploy since [2]/[3] already landed (#853 Codex P2).
  # Pass $FRESH through as VPFI_TOKEN_FRESH so run()'s _resolveMode() mints fresh
  # even when the archive DIDN'T clear a recorded `.vpfiToken` — the archive gate
  # only fires when `.diamond` is present, so a pre-seeded `.vpfiToken`-only file
  # survives a --fresh; without FRESH here run() would revert AFTER Diamond +
  # Timelock already broadcast (#857 P1). Rotate/reuse stay driven by their own
  # env vars (FRESH only relaxes the mint-path no-overwrite guard).
  if [ "$IS_CANONICAL" = "1" ] && [ "$SKIP_VPFI" = "0" ]; then
    echo
    echo "[3b] DeployVPFIToken.s.sol  (canonical VPFI — before crosschain)"
    VPFI_TOKEN_FRESH="$FRESH" \
      forge script script/DeployVPFIToken.s.sol --rpc-url "$RPC" --ffi --broadcast --slow
  fi

  # DeployCrosschain.s.sol deploys the whole T-068 CCIP stack for this
  # chain in one run — CcipMessenger, the VPFI CCIP TokenPool
  # (lock/release on canonical Base, burn/mint on a mirror), the
  # VpfiPoolRateGovernor, the VaipakamRewardMessenger, and the remittance
  # contracts: the buyback and VPFI-return receivers (canonical), or the
  # mirror VPFI token, the reward-budget receiver and the VPFI-return
  # sender (mirror). It
  # selects canonical-vs-mirror from block.chainid.
  #
  # CCIP rate limits are a per-lane TokenPool concern, set via the
  # bounds-checked VpfiPoolRateGovernor in the `ccip-wire` phase — there
  # is no per-adapter setRateLimits step any more.
  # Deploy step 4: a chain the launch list leaves without the platform token
  # gets no cross-chain stack at all. Every contract in it carries the token
  # or the rewards it pays.
  echo
  if [ "$SKIP_VPFI" = "0" ]; then
    echo "[4] DeployCrosschain.s.sol  (CCIP cross-chain stack)"
    forge script script/DeployCrosschain.s.sol --rpc-url "$RPC" --ffi --broadcast --slow
  else
    echo "[3b]/[4] skipped: $TOKEN_NOTE."
  fi

  # #3824 — the chain's "not installed" declaration, from the launch list
  # and the live chain together (read-only; refuses a chain that disagrees).
  echo
  echo "[4z] RecordLaunchList.s.sol  (the chain's not-installed declaration)"
  record_launch_list "$RPC" || exit 1

  echo
  echo "✓ contracts phase done."
  snapshot_addresses "post-contracts"
  # #1566 (Codex #2070 r20 P1) — the live artifact was written by forge, outside
  # the manifest lock. Record its publication under the lock so a census that is
  # holding the lock through its own publication can tell that a Diamond went
  # live during its run (it compares this counter at start and at publication).
  # Non-zero aborts nothing that has already landed on chain — the artifact is
  # written; this only fails to RECORD it, which the operator must fix before
  # committing (the manifest must be committed with the deploy either way).
  if command -v node >/dev/null 2>&1 && [ -f "$REPO_ROOT/packages/contracts/scripts/archive-manifest.mjs" ]; then
    node "$REPO_ROOT/packages/contracts/scripts/archive-manifest.mjs" live-end "$RECORDS_ROOT/archive-manifest.json" "$CHAIN_SLUG" "${LIVE_PUB_TOKEN:-none}" "$DEPLOY_DIR/addresses.json" \
      || echo "WARNING: could not record the live artifact publication in archive-manifest.json — record it before committing (node packages/contracts/scripts/archive-manifest.mjs live-end ...)" >&2
  fi
  # Write deployment_source.json (commit + deployer + timestamp) —
  # same shape as deploy-chain.sh writes, so the operator can see
  # at a glance which monorepo commit is live on this chain.
  DEPLOYER_ADDR=$(vk_role_address DEPLOYER 2>/dev/null || echo "?")
  # Records the hash pinned WITH the opening snapshot, not a fresh read
  # (Codex #1495 r2 P2). A late `rev-parse` would name whatever HEAD is by
  # the time the deploy finishes, which is not necessarily the commit whose
  # source produced the bytecode this run just deployed.
  COMMIT_HASH="$TREE_COMMIT_AT_START"
  # #1495 r1 P2 — a deploy runs for many minutes and consumes source AFTER
  # the snapshot (forge build, forge script). The opening reading is
  # therefore not an immutable description of this run's inputs: a file
  # edited mid-run would otherwise stamp clean. Re-check the SOURCE paths
  # here and OR the result in.
  #
  # Scoped to source rather than the whole tree on purpose — by now the
  # deploy's OWN artifacts (addresses.json and friends) have legitimately
  # changed, and testing the whole tree at this point is precisely the
  # always-dirty bug #1490 fixed. This can only ever ADD dirtiness, never
  # clear it.

  # HEAD moved mid-deploy: RECORD it, do not exit (Codex #1495 r13 P1).
  #
  # An earlier revision aborted here. That was wrong at THIS point in the
  # script, and wrong in the most damaging way available: by now the
  # contracts at [2]-[4] have LANDED ON MAINNET and are irreversible, while
  # `deployment_source.json`, the `phase-contracts.done` marker and the
  # 48-hour Admin-EOA handover clock are all still unwritten. Exiting here
  # leaves a chain with live contracts and no local record of them — the
  # normal retry is refused by the existing-Diamond gate, the only remaining
  # route is the destructive `--fresh` path, and crucially the handover
  # deadline never starts, so the window in which an EOA holds the Diamond
  # is untracked.
  #
  # The rule this violated: never exit between an irreversible external
  # effect and the record that it happened. The stamp exists precisely to
  # carry this ambiguity, so carry it — loudly.
  if [ "$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo '?')" \
       != "$TREE_COMMIT_AT_START" ]; then
    TREE_DIRTY_AT_START=" (dirty)"
    cat >&2 <<EOF

WARNING: HEAD moved during this mainnet deploy.
  started at: $TREE_COMMIT_AT_START
  now at:     $(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo '?')
The contracts are already on chain and are recorded below against the
STARTING commit, marked "(dirty)" because that commit no longer matches
the tree. Treat this deploy as not reproducible from the recorded hash and
reconcile before handover.
EOF
  fi
  # The source re-check the #1495 r1 P2 comment above promises — until Codex
  # #2070 r11 P1 this site compared HEAD only, so a worktree edit made after
  # the opening snapshot stamped clean. Placed AFTER the last source-consuming
  # step ([2]-[4] are done), per #1502, and RECORDED rather than refused for
  # the same reason as the HEAD check: the contracts are already on chain.
  # `source_tree_dirty_now` is the reading the gate and the pre-broadcast
  # refusal used, so the three sites cannot disagree about what "source" is.
  if source_tree_dirty_now; then
    TREE_DIRTY_AT_START=" (dirty)"
    cat >&2 <<EOF

WARNING: a tracked source file is modified (uncommitted) at the end of this
mainnet deploy. The contracts are on chain and are recorded below against the
STARTING commit, marked "(dirty)": that commit may not reproduce the source
they were built from. Reconcile before handover:
  git -C "$REPO_ROOT" status --short -- . ':(exclude)contracts/deployments'
EOF
  fi
  COMMIT_DIRTY="$TREE_DIRTY_AT_START"
  DIAMOND_NOW=$(jq -r '.diamond // empty' "$DEPLOY_DIR/addresses.json" 2>/dev/null || echo "")
  cat > "$DEPLOY_DIR/deployment_source.json" <<EOF
{
  "chainSlug": "$CHAIN_SLUG",
  "chainId": $CHAIN_ID,
  "deployedAt": "$(date +%Y-%m-%dT%H:%M:%S%z)",
  "monorepoCommit": "$COMMIT_HASH$COMMIT_DIRTY",
  "deployer": "$DEPLOYER_ADDR",
  "diamond": "$DIAMOND_NOW",
  "rehearsalGate": $(rehearsal_gate_source_value "$MARKERS_DIR")
}
EOF
  mark_phase_done "contracts"
  rehearsal_gate_mark_phase "$MARKERS_DIR/phase-contracts.done"

  # Ratified 2026-05-14 — 48h Admin EOA → Multisig handover deadline.
  # Write the timestamp at which the Admin EOA TOOK OWNERSHIP of the
  # newly-deployed Diamond. From here forward, the entire config
  # window (LZ wiring, oracle config, peer protocols, NFT URIs, VPFI
  # buy, swap adapters) runs against this hot Admin EOA; the
  # planned `--phase handover` step rotates ownership off it onto
  # the Timelock + Pauser Safe.
  #
  # The deadline is enforced at the top of `phase_handover` — if
  # more than 48 hours have elapsed without `--phase handover`
  # landing, the script refuses to proceed. Either the operator
  # finishes within the window (industry-standard practice) OR
  # they pass `--reset-handover-deadline` after reviewing why
  # the window slipped (e.g. an LZ DVN config failure that needed
  # a rebroadcast, a bridge outage). The marker write itself
  # is the audit-trail anchor — the timestamp is human-readable
  # ISO-8601 to make the audit obvious.
  date +"%s" > "$MARKERS_DIR/handover-deadline-start.ts"
  date +"%Y-%m-%dT%H:%M:%S%z" > "$MARKERS_DIR/handover-deadline-start.iso"
  echo "  ✓ Handover deadline clock started:"
  echo "    Admin EOA owns the Diamond as of $(cat "$MARKERS_DIR/handover-deadline-start.iso")"
  echo "    --phase handover MUST land within 48 hours."

  echo
  echo "Next:"
  echo "  1. --phase abi-sync   (sync the freshly-written addresses.json)"
  if [ "$SKIP_VPFI" = "0" ]; then
    echo "  2. --phase ccip-wire   (after EVERY chain's contracts phase lands)"
  else
    echo "  2. (no ccip-wire: $TOKEN_NOTE)"
  fi
  echo "  3. --phase verify   (sentinel reads + facet count + rate-limit check)"
  echo "  4. Role rotation ceremony per DeploymentRunbook §6"
}

# ── Phase: ccip-wire ──────────────────────────────────────────────────
# Cross-chain CCIP wiring — chain selectors, remote messengers, the
# vpfi-reward / vpfi-buyback / vpfi-reward-budget / vpfi-return channel
# peers, the per-lane TokenPool rate
# limits (set through the bounds-checked VpfiPoolRateGovernor — the
# CLAUDE.md "Cross-Chain Security Policy" mainnet gate), and the
# TokenAdminRegistry CCT registration. `ConfigureCcip.s.sol` reads
# EVERY chain's addresses.json, so run this phase only after the
# `contracts` phase has landed on every chain in the topology.
#
# CCIP has no per-chain DVN policy to review — Chainlink operates a
# uniform committing DON + executing DON + an independent Risk
# Management Network for every integrator (CLAUDE.md "Cross-Chain
# Security Policy"). The LayerZero DVN-curation gate is therefore gone.

phase_ccip_wire() {
  _preflight_gate
  # Deploy step 4: with no platform token there is no pool, no messenger and
  # no channel to wire, so the phase has nothing to do on this chain.
  if [ "$SKIP_VPFI" = "1" ]; then
    echo "ccip-wire: nothing to wire on $CHAIN_SLUG ($TOKEN_NOTE)."
    return 0
  fi
  # The lane list is per chain (lib/ccip-lanes.sh, #2548): prefer
  # CCIP_LANE_CHAIN_IDS_<SLUG> from the settings, refuse when it disagrees with a
  # bare CCIP_LANE_CHAIN_IDS given for this run.
  resolve_ccip_lane_chain_ids "$CCIP_SLUG" || exit 1
  if [ -z "${CCIP_LANE_CHAIN_IDS:-}" ]; then
    cat >&2 <<EOF
Refusing --phase ccip-wire: neither CCIP_LANE_CHAIN_IDS_${CCIP_SLUG} (in the settings file)
nor CCIP_LANE_CHAIN_IDS (for this run) is set.

ConfigureCcip.s.sol wires a CCIP TokenPool lane to every REMOTE chain
in the topology. Set CCIP_LANE_CHAIN_IDS to a comma-separated list of
the OTHER chains' EVM chain ids, e.g.:

  CCIP_LANE_CHAIN_IDS=1,42161,10   # on Base (the canonical hub)
  CCIP_LANE_CHAIN_IDS=8453         # on a mirror (hub-spoke)

Every listed chain must already have had its \`contracts\` phase land —
ConfigureCcip reads each chain's deployments/<slug>/addresses.json to
resolve lane + channel peers. It also needs CCIP_TOKEN_ADMIN_REGISTRY
and CCIP_REGISTRY_MODULE_OWNER_CUSTOM (resolved per-slug from the settings file).

Mainnet gate (CLAUDE.md "Cross-Chain Security Policy"): the per-lane
rate limits this phase sets, and the CCT TokenAdminRegistry admin, are
load-bearing — confirm CCIP_RATE_CAPACITY / CCIP_RATE_REFILL match the
design §10 starting values before broadcasting.
EOF
    exit 1
  fi

  # #855 — CCIP_GUARDIAN is REQUIRED for ccip-wire. ConfigureCcip._setGuardians
  # SKIPS silently when unset, leaving every GuardianPausable cross-chain
  # contract (CcipMessenger / RewardMessenger / mirror VPFI / canonical VPFI, #937) with NO guardian.
  # Setting a guardian is owner-only, so once handover moves ownership to the
  # timelock the fast Pauser-Safe pause lever (pause-all-chains.sh) can no longer
  # freeze those contracts during an incident — it MUST be wired now, while ADMIN
  # still owns them. On MAINNET this is especially load-bearing (the incident
  # containment path). Single global address (the incident guardian / Pauser Safe).
  if [ -z "${CCIP_GUARDIAN:-}" ] || [ "${CCIP_GUARDIAN:-}" = "0x0000000000000000000000000000000000000000" ]; then
    cat >&2 <<EOF
Refusing --phase ccip-wire: CCIP_GUARDIAN unset (or zero) in the settings file.

ConfigureCcip wires the incident guardian onto every GuardianPausable
cross-chain contract. Left unset they get NO guardian, and after handover
only the governance timelock can pause them — defeating pause-all-chains.sh's
fast containment path on mainnet. Set CCIP_GUARDIAN to the incident guardian
address (the Pauser Safe) before running ccip-wire.
EOF
    exit 1
  fi

  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-mainnet.sh — ccip-wire  ($CHAIN_SLUG)"
  echo "═══════════════════════════════════════════════════════════════"
  forge script script/ConfigureCcip.s.sol --rpc-url "$RPC" --broadcast --slow
  mark_phase_done "ccip-wire"
}

# ── Phase: swap-adapters ──────────────────────────────────────────────

phase_swap_adapters() {
  _preflight_gate
  # Aggregator adapters (0x + 1inch via DeploySwapAdapters, need INITIAL_SETTLERS)
  # and/or an on-chain DEX adapter (UniV3Adapter via DeployUniV3Adapter, needs
  # <CHAIN>_UNISWAP_V3_ROUTER). Run whichever are configured; refuse only if
  # NEITHER (the chain would have no liquidation route, and ConfigureOracle would
  # then hard-fail). A no-0x chain uses only the UniV3 adapter (index 0).
  local _univ3_router_var="${CCIP_SLUG}_UNISWAP_V3_ROUTER"
  local _univ3_router="${!_univ3_router_var:-}"
  if [ -z "${INITIAL_SETTLERS:-}" ] && [ -z "$_univ3_router" ]; then
    cat >&2 <<EOF
Refusing --phase swap-adapters: no swap adapter would be registered.

Set at least one liquidation-route source:

  • INITIAL_SETTLERS  — 0x + 1inch aggregator adapters (DeploySwapAdapters.s.sol).
    The 0x adapter needs a seed Settler allowlist (rotates per 0x release); pull
    current Settlers via the 0x deployer's ownerOf(...) at
    0x00000000000004533Fe15556B1E086BB1A72cEae, or transaction.to from a fresh
    https://api.0x.org/swap/allowance-holder/quote call.
      Optional: ALLOWANCE_HOLDER_OVERRIDE (default 0x…2734; Mantle 0x…9562),
                ONEINCH_ROUTER_OVERRIDE   (default 0x…2A65).

  • ${_univ3_router_var}  — on-chain UniV3/PancakeSwap V3 adapter
    (DeployUniV3Adapter.s.sol). Set it to the chain's UniV3-style SwapRouter;
    REQUIRED on any chain with no 0x backend.

  INITIAL_SETTLERS=0xSettlerA,... ${_univ3_router_var}=0xRouter \\
    bash contracts/script/deploy-mainnet.sh $CHAIN_SLUG --phase swap-adapters
EOF
    exit 1
  fi

  # NOTE: no whole-phase refuse — the two adapter families are guarded
  # INDEPENDENTLY below so the phase is safe to re-run (e.g. to add the UniV3
  # adapter after the aggregators already landed) without doubling anything:
  # DeploySwapAdapters is NOT idempotent (appends a fresh 0x+1inch pair each run)
  # so it's gated by its own marker; DeployUniV3Adapter IS idempotent so it runs
  # freely (no-ops / fails-loud on a router mismatch).
  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-mainnet.sh — swap-adapters  ($CHAIN_SLUG)"
  echo "═══════════════════════════════════════════════════════════════"
  echo "  INITIAL_SETTLERS:           ${INITIAL_SETTLERS:-(unset — skipping 0x/1inch adapters)}"
  echo "  ${_univ3_router_var}: ${_univ3_router:-(unset — skipping UniV3 adapter)}"
  echo
  # Aggregators FIRST (stable indices 0x=0, 1inch=1); UniV3 appends (=2), or lands
  # at index 0 on a no-aggregator chain — matching the keeper's per-chain map.
  # (No no-0x-backend chain exists on mainnet — every mainnet 0x covers — so
  # there's no aggregator-skip branch here, unlike deploy-testnet.sh's BNB
  # testnet case.)
  if [ -n "${INITIAL_SETTLERS:-}" ]; then
    # #862: only the AGGREGATOR-specific marker proves DeploySwapAdapters ran.
    # (An earlier revision also honoured the old combined phase-swap-adapters.done
    # marker, but that's ambiguous — it was written even when INITIAL_SETTLERS was
    # empty and only UniV3 landed, so trusting it would skip 0x/1inch forever on a
    # later rerun. Pre-live: no in-progress pre-split deploy exists to migrate.)
    if [ -f "$MARKERS_DIR/swap-adapters-aggregators.done" ]; then
      echo "  [aggregators] 0x/1inch already registered ($MARKERS_DIR/swap-adapters-aggregators.done) — skipping to avoid a duplicate pair."
    else
      forge script script/DeploySwapAdapters.s.sol --rpc-url "$RPC" --broadcast --slow
      date +"%Y-%m-%dT%H:%M:%S%z" > "$MARKERS_DIR/swap-adapters-aggregators.done"
    fi
  fi
  if [ -n "$_univ3_router" ]; then
    forge script script/DeployUniV3Adapter.s.sol --rpc-url "$RPC" --broadcast --slow
  fi
  mark_phase_done "swap-adapters"
}

# ── Phase: configure ──────────────────────────────────────────────────
# Atomic composition of the four Diamond-side configure scripts via
# DiamondConfigSpell.s.sol. See the spell's header doc for the full
# rationale. Sequenced BEFORE --phase handover so the spell's
# ADMIN_PRIVATE_KEY broadcasts still have the role surface they need.

phase_configure() {
  _preflight_gate
  if phase_already_done "configure"; then
    cat >&2 <<EOF
Refusing --phase configure: marker file exists at
  $MARKERS_DIR/phase-configure.done
The four configures already landed for $CHAIN_SLUG. Re-running would
re-broadcast every set*-call against the Diamond. Most are idempotent
(same value -> same state), but ConfigureOracle's risk-param writes
overwrite any in-flight tweaks the operator made via the multisig
between the original spell run and now — undoing manual config.

If a re-run is genuinely needed, remove the marker manually:
  rm $MARKERS_DIR/phase-configure.done
then re-run.
EOF
    exit 1
  fi

  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-mainnet.sh — configure  ($CHAIN_SLUG)"
  echo "═══════════════════════════════════════════════════════════════"

  # ConfigureRewardReporter (one of the spell's children) needs
  # BASE_CHAIN_ID — the EVM chain id of canonical Base, the reward
  # flow's hub. On mainnet that is always Base (8453), whether this
  # chain is the canonical itself or a mirror. Derived here so the
  # .env needs no per-chain entry.
  export BASE_CHAIN_ID=8453
  # Deploy step 4: the reward settings below exist only with the platform
  # token. A chain without it runs no rewards, so none of them is asked for,
  # and pricing a token that is not there is refused outright.
  echo "  platform token: $TOKEN_NOTE"
  if [ "$SKIP_VPFI" = "1" ] && [ "$CONFIGURE_VPFI_PEG_OPT" = "1" ]; then
    echo "FAIL: --configure-vpfi-peg prices the platform token, which $CHAIN_SLUG does not carry ($TOKEN_NOTE)." >&2
    exit 1
  fi
  # #3891, design ruling 2026-11-22 — the reward identities come from the
  # records inside ConfigureRewardReporter, which refuses on mainnet when
  # Base's record (on a mirror) or any expected mirror's record (on Base) is
  # missing, and refuses an .env value that disagrees with a record or has
  # none behind it. The readback after the spell checks what landed.
  if [ "$SKIP_VPFI" = "0" ] && [ "$IS_CANONICAL" = "1" ] && [ -z "${REWARD_EXPECTED_SOURCE_CHAIN_IDS:-}" ]; then
    echo "FAIL: REWARD_EXPECTED_SOURCE_CHAIN_IDS is required on canonical Base (the mirror-registry coverage reference)." >&2
    exit 1
  fi
  # DeployCrosschain records the reward contract under `.rewardMessenger`.
  # Hand ConfigureRewardReporter that address explicitly via the legacy
  # env-var name `REWARD_MESSENGER_PROXY` (the legacy `REWARD_OAPP_PROXY`
  # is still accepted by the script). Pre-PR-#272
  # artifacts store the same address under `.rewardOApp`; fall back to it.
  #
  # IMPORTANT: explicitly unset the override before the read so a
  # stale carry-over from a prior chain's run in a multi-chain loop
  # cannot silently override this chain's correct artifact resolution.
  # Mirror of the same fix on `deploy-testnet.sh`'s phase_configure.
  #
  # BOTH names are cleared — `REWARD_MESSENGER_PROXY` is the current one
  # and outranks the legacy name in ConfigureRewardReporter, so leaving it
  # set would let a stale .env value beat the artifact resolved here.
  unset REWARD_MESSENGER_PROXY
  unset REWARD_OAPP_PROXY
  REWARD_MSGR=""
  if [ "$SKIP_VPFI" = "0" ]; then
    REWARD_MSGR=$(jq -r '.rewardMessenger // empty' "$DEPLOY_DIR/addresses.json" 2>/dev/null || echo "")
    if [ -z "$REWARD_MSGR" ]; then
      REWARD_MSGR=$(jq -r '.rewardOApp // empty' "$DEPLOY_DIR/addresses.json" 2>/dev/null || echo "")
    fi
  fi
  if [ -n "$REWARD_MSGR" ]; then
    export REWARD_MESSENGER_PROXY="$REWARD_MSGR"
  fi
  # If both keys missed, the override stays unset; ConfigureRewardReporter
  # then falls through to `Deployments.readRewardMessenger()` which has
  # its own library-level fallback (and reverts loudly if it also misses).

  # #857, deploy step 4 — the spell's SKIP_VPFI is the launch list's answer
  # for this chain (set at the top), never a value left in the shared .env:
  # a stale SKIP_VPFI=1 cannot skip the token's configure where the list
  # installs it, and a stale 0 cannot configure a token that is not there.
  # #884 — force CONFIGURE_VPFI_PEG=0 for the same shared-.env reason
  # SKIP_VPFI is forced above. The peg changes the PRODUCT (it moves the
  # lender hold discount from direct reduction to VPFI-payment-authoritative),
  # so a stale CONFIGURE_VPFI_PEG=1 left over from another deploy must never
  # price VPFI on this one. Opting in is per-run and explicit, via
  # --configure-vpfi-peg.
  SKIP_VPFI="$SKIP_VPFI" CONFIGURE_VPFI_PEG="${CONFIGURE_VPFI_PEG_OPT:-0}" \
    forge script script/DiamondConfigSpell.s.sol \
    --rpc-url "$RPC" --broadcast --slow

  # #3891, design ruling 2026-11-22 item 4 — read the reward identities back
  # before the marker. The spell warns and skips, so a rerun can leave an old
  # value in force; the Diamond must name exactly what the records name.
  forge script script/ConfigureRewardReporter.s.sol --sig 'verifyIdentities()' --rpc-url "$RPC" \
    || { echo "FAIL: the reward identities on this Diamond do not match the records (see above)." >&2; exit 1; }

  # The receipt of the custody activation, from the chain: the spell itself
  # writes none, because its files are written in forge's trial run, before
  # anything is sent. It also fills in a receipt a stopped run left out.
  forge script script/ActivateRewardCustody.s.sol --sig 'recordFresh()' --rpc-url "$RPC" \
    || { echo "FAIL: the reward custody activation is not confirmed on this chain, or its record could not be written (see above)." >&2; exit 1; }

  mark_phase_done "configure"
}

# ── Phase: handover ───────────────────────────────────────────────────
# Rotates DEFAULT_ADMIN_ROLE / Timelock-bound roles / PAUSER_ROLE /
# ERC-173 Diamond ownership / OApp Ownable2Step ownership off ADMIN.
# See script/Handover.s.sol for the full rationale + ordering. After
# this lands, the governance Safe must call `acceptOwnership()` on
# every OApp printed in the script's tail before the
# --phase handover-gate exit gate can pass.

phase_handover() {
  _preflight_gate
  if [ "$CONFIRM_MULTISIG" != "1" ]; then
    cat >&2 <<EOF
Refusing --phase handover without --confirm-i-have-multisig-ready.

This phase rotates DEFAULT_ADMIN_ROLE / Timelock-bound roles /
PAUSER_ROLE / ERC-173 ownership / cross-chain-contract ownership off ADMIN. The
multi-party Safe ceremony that follows (acceptOwnership on each
OApp, then --phase handover-gate as exit gate) MUST run within the
Ownable2Step pending-owner window — i.e. the multisig signers
need to be reachable.

Re-run with --confirm-i-have-multisig-ready once they are.
EOF
    exit 1
  fi

  # ── 48h Admin EOA → Multisig handover deadline (ratified 2026-05-14) ──
  # The hot Admin EOA holds ADMIN_ROLE during the entire config
  # window between `--phase contracts` (when the timestamp was
  # written) and now. On mainnet that window is real-value exposure
  # — hard-cap at 48h to bound key-compromise blast radius.
  # Operator overrides via --reset-handover-deadline only after
  # documenting WHY the window slipped (DVN reconfig, bridge
  # outage, etc.) in their incident log.
  if [ -f "$MARKERS_DIR/handover-deadline-start.ts" ]; then
    DEADLINE_START=$(cat "$MARKERS_DIR/handover-deadline-start.ts")
    NOW_TS=$(date +"%s")
    ELAPSED=$((NOW_TS - DEADLINE_START))
    DEADLINE_SECS=$((48 * 3600))
    if [ "$ELAPSED" -gt "$DEADLINE_SECS" ]; then
      ELAPSED_HOURS=$((ELAPSED / 3600))
      if [ "$CONFIRM_DEADLINE_RESET" != "1" ]; then
        cat >&2 <<EOF

FAIL: Admin EOA → Multisig handover deadline EXCEEDED (mainnet).

Elapsed: ${ELAPSED_HOURS}h since the deadline clock started at:
  $(cat "$MARKERS_DIR/handover-deadline-start.iso")

The 48h cap exists to bound the hot Admin EOA's key-compromise
blast radius. Refusing to proceed.

If the slippage is legitimate (LZ DVN reconfig forced a
rebroadcast, a bridge outage, a multisig signer scheduling
issue), document the reason in your incident log and re-run with
--reset-handover-deadline to acknowledge the override. The
override is logged in .markers/handover-deadline.log for the
audit trail.

If the slippage is NOT legitimate (key may be exposed; deploy
was paused for unrelated reasons; etc.), you should ABORT this
mainnet deploy and start fresh:
  1. Have governance pause the still-pending Diamond.
  2. transferOwnership to a fresh Admin EOA (or directly to
     Multisig if the config is unsalvageable).
  3. Re-deploy from scratch on the next mainnet window.

EOF
        exit 1
      fi
      echo "  ⚠ Handover deadline EXCEEDED (${ELAPSED_HOURS}h)"
      echo "  ✓ --reset-handover-deadline acknowledged — proceeding"
      date +"%Y-%m-%dT%H:%M:%S%z elapsed=${ELAPSED_HOURS}h reset=ack" \
        >> "$MARKERS_DIR/handover-deadline.log"
    else
      ELAPSED_HOURS=$((ELAPSED / 3600))
      echo "  ✓ Handover deadline OK: ${ELAPSED_HOURS}h elapsed of 48h budget"
    fi
  fi

  # ── Multisig-bytecode preflight ─────────────────────────────────
  # Refuse if any of the three Safe addresses has no contract code
  # on this chain. Granting a Diamond role to a Safe address with
  # no Safe behind it permanently bricks that role. On mainnet the
  # blast radius is real value, so this gate is non-negotiable.
  # See deploy-testnet.sh's identical helper for the rationale.
  local missing=()
  for label in EMERGENCY_REVOKER_ADDRESS PAUSER_ADDRESS TIMELOCK_PROPOSER; do
    local addr="${!label:-}"
    if [ -z "$addr" ]; then
      missing+=("$label (env var unset)")
      continue
    fi
    local code
    code=$(cast code "$addr" --rpc-url "$RPC" 2>/dev/null || echo "")
    if [ -z "$code" ] || [ "$code" = "0x" ]; then
      missing+=("$label=$addr (no contract on $CHAIN_SLUG)")
    fi
  done
  if [ ${#missing[@]} -gt 0 ]; then
    cat >&2 <<EOF
Refusing --phase handover on MAINNET: multi-sig bytecode preflight failed.

The following multi-sig addresses do NOT have a deployed Safe (or
any contract) on $CHAIN_SLUG:

$(for m in "${missing[@]}"; do echo "  - $m"; done)

On mainnet this is a hard NO. Granting a Diamond role to an address
with no contract behind it permanently bricks that role; combined
with ADMIN's renounce, the role surface becomes inaccessible. There
is no recovery path on mainnet — every signer who could sign the
Safe transaction does not exist.

Deploy the Safe to the matching deterministic CREATE2 address on
$CHAIN_SLUG via the Safe SDK BEFORE running --phase handover. The
Safe contract layer is chain-agnostic; the same (singleton + factory
+ initializer) tuple lands at the same address on every chain.
EOF
    exit 1
  fi

  if phase_already_done "handover"; then
    cat >&2 <<EOF
Refusing --phase handover: marker file exists at
  $MARKERS_DIR/phase-handover.done
indicating roles + ownership were already rotated. Re-running would
attempt grantRole on a Safe that already holds the role (idempotent
no-op) AND renounceRole from ADMIN (which would revert
NotARoleHolder). If the marker is stale (script aborted mid-flight,
on-chain effect incomplete), inspect addresses.json + on-chain
state, then either remove the marker manually or run a corrective
script.
EOF
    exit 1
  fi

  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-mainnet.sh — handover  ($CHAIN_SLUG)"
  echo "═══════════════════════════════════════════════════════════════"

  # #944 — the bot roles move to their own keys in this same ceremony
  # and the admin key renounces every role. The notification-billing role
  # stays unheld: nothing bills, and Handover.s.sol refuses a holder
  # (HandoverPlan.NOTIFICATIONS_BILLED). Each other holder must be
  # SET (the zero address leaves that role unheld on purpose), so a
  # forgotten variable stops here rather than as a mid-script revert.
  local unset_bots=()
  for v in KEEPER_ADDRESS WATCHER_ADDRESS; do
    [ -n "${!v:-}" ] || unset_bots+=("$v")
  done
  if [ ${#unset_bots[@]} -gt 0 ]; then
    cat >&2 <<EOF
Refusing --phase handover: bot-role holder(s) unset: ${unset_bots[*]}

Handover gives KEEPER_ROLE and WATCHER_ROLE to their bot keys, leaves
NOTIF_BILLER_ROLE unheld, and the admin key renounces every role. Set
each variable to its bot EOA (KEEPER_ADDRESS is the keeper's signer, the same EOA as
KEEPER_BOT_OWNER), or to 0x0000000000000000000000000000000000000000 to
leave that role unheld until a Timelock proposal grants it.
EOF
    exit 1
  fi

  CHAIN_SLUG="$CHAIN_SLUG" forge script script/Handover.s.sol \
    --rpc-url "$RPC" --broadcast --slow

  snapshot_addresses "post-handover"
  mark_phase_done "handover"

  echo
  echo "✓ handover phase done. Multi-sig follow-up:"
  echo "  1. acceptOwnership() on each OApp via the governance Safe UI"
  echo "     — calldata + addresses are printed above."
  echo "     The same goes for acceptAdminRole on the CCIP TokenAdminRegistry"
  echo "     when the script printed it."
  echo "  2. Run the live exit gate (read-only, no key):"
  echo "       bash contracts/script/deploy-mainnet.sh $CHAIN_SLUG --phase handover-gate"
  echo "     The chain is not handed off until it passes."
}

# ── Phase: handover-gate ──────────────────────────────────────────────
# The live exit gate (#944, #669). HandoverGate.s.sol reads THIS chain:
# every Diamond and Timelock role holder rebuilt from the role events since
# `deployBlock`, the Diamond owner and role admins, the Timelock delay and
# floor, every two-step target's owner and pending owner, and the VPFI CCT
# administrator. Read-only: no --broadcast, no key. It replaced
# DeployerZeroRolesTest, which built a throwaway Diamond and never read the
# chain, so it passed whatever the chain held.

phase_handover_gate() {
  _assert_rpc_chain
  # The local marker is advisory here: this phase only reads, and the chain,
  # not a file, decides whether the handover happened. A handover run
  # outside this wrapper, or one that died after broadcasting but before
  # writing its marker, must still be checkable (Codex #2660 r1).
  if ! phase_already_done "handover"; then
    echo "NOTE: no local handover marker for $CHAIN_SLUG; checking the chain anyway." >&2
  fi

  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-mainnet.sh — handover-gate  ($CHAIN_SLUG)"
  echo "═══════════════════════════════════════════════════════════════"

  # The gate prints what it proved, the role epoch and the Timelock's
  # executed-call count, on lines of their own; the launch binds its
  # Timelock call to both, so a role that changes hands (Codex #2686 r9) or
  # any Timelock call that executes (r14) after this proof makes the launch
  # refuse. The record is cleared first, so a failing gate leaves no older
  # proof behind; pipefail makes a failing gate fail this phase.
  clear_handover_proof "$MARKERS_DIR"
  local hg_log="$MARKERS_DIR/handover-gate.log"
  CHAIN_SLUG="$CHAIN_SLUG" forge script script/HandoverGate.s.sol \
    --rpc-url "$RPC" 2>&1 | tee "$hg_log"
  record_handover_proof "$hg_log" "$MARKERS_DIR" || exit 1
  load_handover_proof "$MARKERS_DIR" || exit 1
  # #3824 — the record the daily launch check re-runs this comparison from.
  write_handover_record "$hg_log" "$DEPLOY_DIR" || exit 1

  mark_phase_done "handover-gate"
  echo
  echo "✓ handover-gate passed: the chain holds the governance topology (role epoch $HANDOVER_ROLE_EPOCH, after Timelock call $HANDOVER_TIMELOCK_CALLS)."
  echo "  Commit $DEPLOY_DIR/handover.json: the daily launch check reads it."
}

# ── Phase: launch ─────────────────────────────────────────────────────
# The first unpause of a production Diamond (#945; owner decision
# 2026-10-23: the Timelock unpauses after handover). DeployDiamond leaves
# the Diamond paused, so it is never live under the hot admin key. This
# phase BROADCASTS NOTHING: Launch.s.sol requires every LibLaunchReadiness
# check to be met (NOT MET and NOT CHECKED both refuse), the Timelock to
# hold UNPAUSER_ROLE and the admin key to hold neither it nor the role
# root, then prints the Timelock `scheduleBatch` call for the Governance
# Safe, the `executeBatch` call for after the delay, and the operation's
# state. The call is AdminFacet.launch(epoch, gate, assertReady(...)): the
# Diamond calls LaunchGate.assertReady itself and unpauses only when it
# returns, so the checks are read again on-chain when it executes, an
# incident pause recorded during the delay makes it revert, and so does a
# role changing hands after the handover gate proved them (the call carries
# that phase's role epoch). The CCIP checks read the VPFI pool from
# CCIP_TOKEN_ADMIN_REGISTRY and require it to be the artifact's
# vpfiTokenPool, carrying exactly the CCIP_LANE_CHAIN_IDS lanes (resolved
# per chain, as ccip-wire does); the proposal prints those declared values
# and the WETH for the Safe to review. The phase is recorded only when
# Launch.requireLaunched() finds the Diamond's own first-unpause record
# naming the Timelock and a launch gate; any other unpause makes
# Launch.s.sol refuse.
phase_launch() {
  _assert_rpc_chain
  if ! phase_already_done "handover-gate"; then
    cat >&2 <<EOF
Refusing --phase launch on MAINNET: the handover gate has not passed here.
A production Diamond is unpaused only by the Timelock, after the live gate
has proven the governance topology. Run:
  bash contracts/script/deploy-mainnet.sh $CHAIN_SLUG --phase handover-gate
EOF
    exit 1
  fi

  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-mainnet.sh — launch  ($CHAIN_SLUG)"
  echo "═══════════════════════════════════════════════════════════════"

  # The launch declares the lane set the VPFI pool must carry EXACTLY
  # (Codex #2686 r7): the same per-chain list the ccip-wire phase wired. A
  # chain without the platform token declares none (deploy step 4).
  if [ "$SKIP_VPFI" = "0" ]; then
    resolve_ccip_lane_chain_ids "$CCIP_SLUG" || exit 1
  fi

  # What the handover gate proved (the role epoch and the Timelock's call
  # count): the Timelock call is bound to both, and Launch.s.sol refuses a
  # production proposal without them, or once a role has changed hands or
  # the Timelock has executed a call since (re-run --phase handover-gate).
  local proof_rc=0
  load_handover_proof "$MARKERS_DIR" || proof_rc=$?
  if [ "$proof_rc" -ne 0 ]; then
    echo "Refusing --phase launch on MAINNET: no handover proof recorded by --phase handover-gate. Re-run it." >&2
    exit 1
  fi

  CHAIN_SLUG="$CHAIN_SLUG" forge script script/Launch.s.sol --rpc-url "$RPC"

  # Recorded only on the Diamond's own evidence (Launch.requireLaunched:
  # its first unpause was the Timelock's, through a launch gate), never from
  # the pause bit — an unpause by anyone else, or a plain Timelock unpause,
  # must not be written down as the launch.
  # The message is the decision's own `launched:` line, which says whether
  # the Diamond is paused NOW: a launch followed by an incident pause is
  # recorded as launched, and must not be reported as live.
  if LAUNCH_EVIDENCE=$(CHAIN_SLUG="$CHAIN_SLUG" forge script script/Launch.s.sol --sig "requireLaunched()" \
       --rpc-url "$RPC" 2>/dev/null); then
    mark_phase_done "launch"
    echo
    echo "✓ launch recorded: $(printf '%s\n' "$LAUNCH_EVIDENCE" | sed -n 's/^ *launched: //p' | head -n 1)"
  else
    echo
    echo "launch: readiness passed and the Timelock proposal is printed above."
    echo "The Diamond stays PAUSED until the Governance Safe schedules it and,"
    echo "after the delay, it is executed. Re-run --phase launch afterwards to"
    echo "confirm and record it."
  fi
}

# ── Phase: abi-sync ───────────────────────────────────────────────────

phase_abi_sync() {
  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-mainnet.sh — abi-sync"
  echo "═══════════════════════════════════════════════════════════════"
  # Single canonical export target after the Stage 3 split:
  # `packages/contracts/src/{abis,deployments.json}`. Every consumer in
  # the monorepo — apps/{app,www} (the SPAs) and apps/{keeper,indexer,
  # agent} (the Workers) — imports from `@vaipakam/contracts`. So this
  # one step keeps the entire downstream surface (SPA reads, Worker
  # event decode, sibling keeper-bot reads) on the same compiled-
  # bytecode shape — no manual follow-up before the cf-* phases.
  #
  # The historical `exportWatcherAbis.sh` was deleted alongside
  # `ops/hf-watcher` itself in the Stage 3 cleanup; positional-decode
  # drift of the kind captured in ReleaseNotes-2026-05-05.md
  # (`periodicInterestCadence` shifting `getOfferDetails` tuple
  # positions) can't recur because every Worker now imports the
  # Solidity-compiler-emitted JSON instead of hand-typed `as const`
  # arrays.
  # A rehearsal (#3891) builds the bundle in its scratch folder, from a copy
  # of the package, and publishes nothing outside it.
  if [ "$REHEARSE" = 1 ]; then
    local pkg="$RECORDS_ROOT/.bundle/contracts-pkg"
    rehearsal_copy_contracts_pkg "$REPO_ROOT/packages/contracts" "$pkg" || return 1
    CONTRACTS_PKG_DIR="$pkg" bash "$SCRIPT_DIR/exportFrontendAbis.sh"
    CONTRACTS_PKG_DIR="$pkg" bash "$SCRIPT_DIR/exportFrontendDeployments.sh"
    echo "  · rehearsal: bundle built at ${pkg#"$CONTRACTS_DIR/"}; the keeper-bot and tenderly exports are skipped"
    mark_phase_done "abi-sync"
    return 0
  fi
  bash "$SCRIPT_DIR/exportFrontendAbis.sh"
  bash "$SCRIPT_DIR/exportFrontendDeployments.sh"

  KEEPER_BOT_DIR_DEFAULT="$REPO_ROOT/../vaipakam-keeper-bot"
  if [ -d "$KEEPER_BOT_DIR_DEFAULT" ]; then
    bash "$SCRIPT_DIR/exportAbis.sh"
  else
    echo "    (skipping keeper-bot ABI export — sibling repo not at $KEEPER_BOT_DIR_DEFAULT)"
  fi

  # ops/tenderly export — best-effort, scoped to THIS chain. A no-op
  # for chains its target system can't name.
  #
  # The lz-watcher secrets emitter was REMOVED with that Worker (#1440),
  # and the reference subgraph's ABI export with the subgraph (#2337).
  if [ -d "$REPO_ROOT/ops/tenderly" ]; then
    bash "$SCRIPT_DIR/exportTenderlyAlerts.sh" "$CHAIN_SLUG"
  fi

  echo
  echo "Review and commit:"
  echo "  git diff packages/contracts/src/abis/ packages/contracts/src/deployments.json"
  echo "  git diff ops/tenderly/generated/"
  if [ -d "$KEEPER_BOT_DIR_DEFAULT" ]; then
    echo "  cd $KEEPER_BOT_DIR_DEFAULT && git diff src/abis/"
  fi
  mark_phase_done "abi-sync"
}

# ── Phase: cf-app ────────────────────────────────────────────────────
# Builds + deploys apps/app (the dApp — connected wallet, OfferBook,
# LoanList, vault management). Cloudflare Workers Static Assets target
# is `vaipakam-app`. Stage 4 split (May 2026) made this its own app
# distinct from apps/www; per-phase deploys let the operator iterate
# on one without touching the other.

phase_cf_app() {
  if [ ! -d "$APP_DIR/node_modules" ]; then
    echo "Error: $APP_DIR/node_modules missing — run \`pnpm install\` at the monorepo root first." >&2
    exit 1
  fi
  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-mainnet.sh — cf-app"
  echo "═══════════════════════════════════════════════════════════════"
  # `pnpm run deploy`, NOT `build && wrangler deploy`: the package's
  # deploy script sets REQUIRE_INDEXER_ORIGIN=1, which promotes the
  # missing-VITE_INDEXER_ORIGIN check in vite.config.ts from a warning
  # to a hard failure. A bare build only warns (deliberately, so CI and
  # preview builds without operator env still pass), so the old form
  # would publish a production app with no offer-book feed, no push
  # rail and no config snapshot — silently. (#1958 Codex F4.)
  #
  # CUTOVER ADVISORY (#1854). This phase publishes the `vaipakam-app`
  # Worker, and #1959 completed the cutover: the last two unported
  # destinations were built here and `APP_TARGET` was flipped, so the
  # marketing site's links resolve to `app.vaipakam.com`.
  #
  # The advisory stays, in a much narrower form, because the fact it
  # guards is still one no script can read from the repository: the
  # marketing site is a SEPARATE Worker with its own build, so a flip
  # committed in the source reaches users only once apps/www has been
  # rebuilt and deployed with it. A stale `vaipakam-www` build keeps
  # sending people to the legacy host no matter what this repository
  # says, and there is no second frontend to fall back on — the retired
  # app's source was deleted with #1854, so `vaipakam-defi` CANNOT be
  # rebuilt to carry new addresses.
  #
  # An advisory rather than a hard stop: blocking every contract deploy
  # on a state this script cannot verify is a worse failure mode than an
  # operator who has been told what to check.
  cat >&2 <<'ADVISORY'

  ─────────────────────────────────────────────────────────────────────
  NOTE — confirm the marketing site is serving the cutover (#1854)

  This publishes the `vaipakam-app` Worker. `app.vaipakam.com` is bound
  to it, and since #1959 the repository's APP_TARGET points here, so a
  current apps/www build sends users to this Worker.

  What this script cannot check is whether the DEPLOYED marketing site
  is such a build. apps/www is a separate Worker: if `vaipakam-www` is
  still serving a build made before the flip, users are being sent to
  the LEGACY host and will not see any contract addresses this run
  changed. The legacy frontend cannot be rebuilt to carry them — its
  code was deleted with #1854.

  Check: load the marketing site and confirm a tool link (Analytics,
  NFT Verifier, Protocol Console) points at app.vaipakam.com rather
  than defi.vaipakam.com. If it does not, redeploy apps/www.

  Still deliberately on the legacy host: the /recover guide links,
  which wait on the legacy host's in-flight recovery attempts draining
  rather than on any route existing here.

  Full sequence: the notes beside APP_TARGET in
  apps/www/src/lib/appUrl.ts and the hostname map in
  docs/ops/DeploymentRunbook.md.
  ─────────────────────────────────────────────────────────────────────

ADVISORY
  ( cd "$APP_DIR" && pnpm run deploy )
  mark_phase_done "cf-app"
}

# ── Phase: cf-www ─────────────────────────────────────────────────────
# Builds + deploys apps/www (the marketing site — landing, docs, blog,
# brand surfaces). Cloudflare Workers Static Assets target is
# `vaipakam-www`. Same install prerequisite as cf-app (root pnpm
# install populates both `node_modules` symlink chains).

phase_cf_www() {
  if [ ! -d "$WWW_DIR/node_modules" ]; then
    echo "Error: $WWW_DIR/node_modules missing — run \`pnpm install\` at the monorepo root first." >&2
    exit 1
  fi
  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-mainnet.sh — cf-www"
  echo "═══════════════════════════════════════════════════════════════"
  ( cd "$WWW_DIR" && pnpm run build && pnpm exec wrangler deploy )
  mark_phase_done "cf-www"
}

# ── Worker RPC-secret check ───────────────────────────────────────────
# `verify_rpc_secret_on_worker` comes from lib/worker-secrets.sh (#2763,
# #1492): it reads where each Worker's wrangler.jsonc binds the chain's
# RPC secret (the account's Secrets Store, for every Stage 3 Worker) and
# hard-fails the phase when that entry is missing — the silent-drop mode
# (the Worker drops the chain from its round-robin, D1 stays empty) the
# May-2026 rehearsal hit.


# ── Phase: cf-keeper ──────────────────────────────────────────────────
# Deploys apps/keeper — the autonomous HF-liquidation Worker. Stateless:
# signs `triggerLiquidation` on-chain when an active loan's HF drops
# below 1e18. Reads RPC + signing key from per-Worker wrangler secrets;
# no D1 writes (consumes indexer reads via internal fetch).

phase_cf_keeper() {
  if [ ! -d "$KEEPER_DIR" ]; then
    echo "Error: $KEEPER_DIR not present." >&2
    exit 1
  fi
  if [ ! -d "$KEEPER_DIR/node_modules" ]; then
    echo "Error: $KEEPER_DIR/node_modules missing — run \`pnpm install\` at the monorepo root first." >&2
    exit 1
  fi
  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-mainnet.sh — cf-keeper"
  echo "═══════════════════════════════════════════════════════════════"

  echo "[a] wrangler deploy"
  # `pnpm run deploy`, NOT `pnpm exec wrangler deploy` (#1896, Codex
  # #1924 r8). The package script carries `--keep-vars`; a bare deploy
  # deletes every var NOT in `wrangler.jsonc` before applying the ones
  # that are, and what is not in that config is exactly the
  # dashboard-managed tuning the keeper reads (HF_SCALE, LIQ_CONFIDENCE_*,
  # LIQ_TIER3_*, SPLIT_MIN_IMPROVEMENT_BPS, PARTIAL_LIQ_MIN_HF_BPS).
  # Losing them here is silent: the keeper is unscheduled, so nothing
  # runs to reveal it, and the re-enable deploy then faithfully
  # preserves the absence and arms liquidation on defaults.
  ( cd "$KEEPER_DIR" && pnpm run deploy )

  check_chain_rpc_secret "$KEEPER_DIR" "vaipakam-keeper" "$CHAIN_SLUG" "$CHAIN_ID" || exit 1

  mark_phase_done "cf-keeper"
}

# ── Phase: cf-indexer ─────────────────────────────────────────────────
# Deploys apps/indexer — the D1 indexer + read-only API. Owns the
# shared `vaipakam-warm` D1 database + its migrations (the keeper
# and agent Workers BIND the same D1 but never run migrations against
# it). Two sub-steps:
#   [a] D1 migrations apply, verify, THEN wrangler deploy — via the
#       package `deploy` script, so a failed or partial apply never
#       publishes (#2214 / #2409). This is the ONLY phase that applies
#       migrations (needs D1 Edit). The cf-keeper and cf-agent phases
#       VERIFY the schema read-only and refuse to publish while a
#       migration is pending — so when a release carries a migration,
#       run this phase FIRST.
#   [b] RPC-secret check for this chain
#
# Note on the indexer cursor: no deploy script writes it (#2763). A fresh
# Diamond is a new indexer epoch the indexer owns
# (apps/indexer/src/deploymentEpoch.ts): its first pass on the new
# Diamond resets the chain's rows and restarts the cursor from the
# deploy block, so nothing emitted after the deploy is skipped. Do not
# hand-edit `indexer_cursor` either: a cursor moved past blocks the
# indexer has not read orphans their events.

phase_cf_indexer() {
  if [ ! -d "$INDEXER_DIR" ]; then
    echo "Error: $INDEXER_DIR not present." >&2
    exit 1
  fi
  if [ ! -d "$INDEXER_DIR/node_modules" ]; then
    echo "Error: $INDEXER_DIR/node_modules missing — run \`pnpm install\` at the monorepo root first." >&2
    exit 1
  fi
  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-mainnet.sh — cf-indexer"
  echo "═══════════════════════════════════════════════════════════════"

  echo "[a] D1 migrations apply, then wrangler deploy (the package deploy script)"
  # MIGRATIONS FIRST, and the publish only if they applied (#2214). The order
  # lives in ONE place — apps/indexer's `deploy` script — so this phase, the
  # runbook and an operator typing `pnpm run deploy` cannot drift apart. The
  # apply is idempotent (wrangler skips applied files); a failure exits the
  # subshell non-zero and `set -e` stops the phase BEFORE the new code is
  # published, so a failed migration never leaves new code on an old schema.
  # The Worker carries its own schema gate as well (src/schemaGate.ts), which
  # holds scheduled ingest on any route that publishes without migrating.
  ( cd "$INDEXER_DIR" && pnpm run deploy )

  check_chain_rpc_secret "$INDEXER_DIR" "vaipakam-indexer" "$CHAIN_SLUG" "$CHAIN_ID" || exit 1

  mark_phase_done "cf-indexer"
}

# ── Phase: cf-agent ───────────────────────────────────────────────────
# Deploys apps/agent — notifications + Farcaster frames + agent
# endpoints. Stateless: signs Telegram + Push notification dispatches,
# hosts the natural-language agent surface. Reads RPC + signing keys
# from per-Worker wrangler secrets; no D1 writes.

phase_cf_agent() {
  if [ ! -d "$AGENT_DIR" ]; then
    echo "Error: $AGENT_DIR not present." >&2
    exit 1
  fi
  if [ ! -d "$AGENT_DIR/node_modules" ]; then
    echo "Error: $AGENT_DIR/node_modules missing — run \`pnpm install\` at the monorepo root first." >&2
    exit 1
  fi
  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-mainnet.sh — cf-agent"
  echo "═══════════════════════════════════════════════════════════════"

  echo "[a] wrangler deploy"
  # `pnpm run deploy`, NOT `pnpm exec wrangler deploy`: the package script
  # carries --keep-vars. A bare deploy "will delete all vars before setting
  # those found in the Wrangler configuration", and apps/agent/src/env.ts
  # reads RECIPIENT_VALIDATING_TOKENS and OPENSEA_OFFERS_MAX_PAGES, which
  # apps/agent/wrangler.jsonc does not declare (the latter appears only in a
  # comment there). So every ordinary cf-agent phase silently switched
  # recipient-token validation off and reset OpenSea pagination
  # (Codex #1924 r43). The keeper phase above was fixed earlier in this PR;
  # this one was documented as fixed without being fixed.
  ( cd "$AGENT_DIR" && pnpm run deploy )

  check_chain_rpc_secret "$AGENT_DIR" "vaipakam-agent" "$CHAIN_SLUG" "$CHAIN_ID" || exit 1

  mark_phase_done "cf-agent"
}

# ── Phase: verify ─────────────────────────────────────────────────────

phase_verify() {
  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-mainnet.sh — verify  ($CHAIN_SLUG)"
  echo "═══════════════════════════════════════════════════════════════"

  DIAMOND=$(jq -r '.diamond // empty' "$RECORDS_ROOT/$CHAIN_SLUG/addresses.json" 2>/dev/null || echo "")
  if [ -z "$DIAMOND" ]; then
    echo "FAIL: no diamond address in deployments/$CHAIN_SLUG/addresses.json — was --phase contracts run?"
    exit 1
  fi
  echo "  diamond: $DIAMOND"

  echo
  echo "[1] Sentinel reads"
  # One shared list (lib/sentinel-reads.sh, #2548). An unreadable sentinel
  # fails the phase: the old per-script copies printed `?` for two retired
  # selectors and passed, so the check had silently stopped checking.
  SENTINEL_FAILED=0
  sentinel_reads "$DIAMOND" "$RPC" || SENTINEL_FAILED=$?
  if [ "$SENTINEL_FAILED" -ne 0 ]; then
    echo "  FAIL: $SENTINEL_FAILED sentinel read(s) unreadable on $DIAMOND — a Diamond that is not cut, not deployed, or not on this RPC's chain." >&2
    exit 1
  fi

  echo
  echo "[2] Facet-count verification (DiamondLoupe)"
  # Same check as deploy-chain.sh step 2b — the two-half diamondCut
  # split (commit `585179f`) can leave the diamond half-cut if the
  # second half silently drops due to a gas spike or RPC hiccup. Catch
  # it here on mainnet too, before any role-rotation ceremony locks
  # the deploy in.
  # DiamondCutFacet is callable but not loupe-enumerated, so the loupe
  # count equals the cut-entry count exactly. DeployDiamond records the
  # authoritative count in addresses.json (.facetCount, Issue #69) —
  # read it and require an EXACT match; a `>=` floor would green-light
  # a stale / half-cut diamond that is MISSING a facet.
  EXPECTED_FACETS=$(jq -r '.facetCount // empty' "$DEPLOY_DIR/addresses.json" 2>/dev/null || echo "")
  if [ -z "$EXPECTED_FACETS" ]; then
    echo "  FAIL: .facetCount missing from $DEPLOY_DIR/addresses.json — re-run --phase contracts." >&2
    exit 1
  fi
  # One shared count (lib/sentinel-reads.sh, #2548): a failed loupe read is a
  # refusal, never a "0" that the comparison below could not evaluate.
  if ! FACET_COUNT_RAW=$(diamond_facet_count "$DIAMOND" "$RPC"); then
    echo "  FAIL: could not read the loupe (facetAddresses) on $DIAMOND=${DIAMOND} — a Diamond that is not deployed, not cut, or not on this RPC's chain." >&2
    exit 1
  fi
  if [ "$FACET_COUNT_RAW" -ne "$EXPECTED_FACETS" ]; then
    echo "  FAIL: $FACET_COUNT_RAW facets registered, expected exactly $EXPECTED_FACETS (stale / half-cut diamond)." >&2
    echo "        Run --phase contracts again before any other phase." >&2
    exit 1
  fi
  echo "  ✓ all $FACET_COUNT_RAW expected facets registered"

  echo
  echo "[3] Master flag state"
  echo "  getPartialFillEnabled() = $(cast call "$DIAMOND" 'getPartialFillEnabled()(bool)' --rpc-url "$RPC" 2>/dev/null | tr '\n' ' ' || echo '?')"

  # CCIP per-lane rate limits live on the VPFI TokenPool and are set
  # through the bounds-checked VpfiPoolRateGovernor — the CLAUDE.md
  # "Cross-Chain Security Policy" mainnet gate. Verify the wiring is in
  # place: the governor must be the pool's rateLimitAdmin, and at least
  # one CCIP lane must be configured (per-lane limits cannot exist
  # without a lane). A missing or wrong wiring means `--phase ccip-wire`
  # has not run — fail-hard and refuse to mark verify done.
  if [ "$SKIP_VPFI" = "1" ]; then
    echo
    echo "[4] CCIP TokenPool rate-limit wiring: not applicable ($TOKEN_NOTE)."
    # Deploy step 4: a pool or governor recorded here would contradict the
    # launch list, which the contracts phase's record step already refuses.
    if [ -n "$(jq -r '.vpfiTokenPool // empty' "$RECORDS_ROOT/$CHAIN_SLUG/addresses.json" 2>/dev/null)" ]; then
      echo "  ✗ FAIL: the artifact records a vpfiTokenPool, but the launch list says the token is not installed." >&2
      exit 1
    fi
  else
    POOL=$(jq -r '.vpfiTokenPool // empty' "$RECORDS_ROOT/$CHAIN_SLUG/addresses.json" 2>/dev/null || echo "")
    GOVERNOR=$(jq -r '.vpfiPoolRateGovernor // empty' "$RECORDS_ROOT/$CHAIN_SLUG/addresses.json" 2>/dev/null || echo "")
    echo
    echo "[4] CCIP TokenPool rate-limit wiring"
    # The contracts phase deploys the TokenPool + governor on EVERY chain,
    # so a missing key is not "n/a" — it means the phase did not land (or a
    # stale pre-CCIP artifact is in place). Fail hard rather than skip the
    # checks and still print a green verify.
    if [ -z "$POOL" ] || [ -z "$GOVERNOR" ]; then
      echo "  ✗ FAIL: vpfiTokenPool / vpfiPoolRateGovernor missing from"
      echo "          deployments/$CHAIN_SLUG/addresses.json — the contracts phase"
      echo "          did not land. Re-run --phase contracts before verify."
      exit 1
    fi
    RL_ADMIN=$(cast call "$POOL" 'getRateLimitAdmin()(address)' --rpc-url "$RPC" 2>/dev/null || echo "")
    SUPPORTED=$(cast call "$POOL" 'getSupportedChains()(uint64[])' --rpc-url "$RPC" 2>/dev/null || echo "")
    echo "  rateLimitAdmin   = $RL_ADMIN"
    echo "  supported lanes  = $SUPPORTED"
    if [ -z "$RL_ADMIN" ]; then
      echo "  ✗ getRateLimitAdmin() call failed — pool may not be deployed at $POOL."
      exit 1
    fi
    # cast returns checksummed addresses — lowercase both sides to compare.
    if [ "$(echo "$RL_ADMIN" | tr 'A-F' 'a-f')" != "$(echo "$GOVERNOR" | tr 'A-F' 'a-f')" ]; then
      echo "  ✗ FAIL: the pool's rateLimitAdmin is not the VpfiPoolRateGovernor."
      echo "          The bounded rate-limit path is not wired — run --phase"
      echo "          ccip-wire before declaring the deploy ready."
      exit 1
    fi
    if [ -z "$SUPPORTED" ] || [ "$SUPPORTED" = "[]" ]; then
      echo "  ✗ FAIL: the pool has no CCIP lanes configured. Per-lane rate"
      echo "          limits cannot exist without a lane — run --phase ccip-wire."
      exit 1
    fi
    echo "  ✓ governor is rateLimitAdmin + lanes present — rate limits enforced."
  fi

  echo
  echo
  echo "[5] Pause state and launch readiness (#945, #946)"
  # The contracts phase leaves the Diamond PAUSED and only --phase launch
  # unpauses it. A Diamond that is live with no launch recorded went live
  # some other way, before anything proved it was configured: fail.
  VERIFY_PAUSED=$(cast call "$DIAMOND" 'paused()(bool)' --rpc-url "$RPC" 2>/dev/null || echo "")
  if [ -z "$VERIFY_PAUSED" ]; then
    echo "  ✗ FAIL: paused() unreadable on $DIAMOND." >&2
    exit 1
  fi
  if phase_already_done "launch"; then
    echo "  launch recorded; paused() = $VERIFY_PAUSED"
  elif [ "$VERIFY_PAUSED" != "true" ]; then
    echo "  ✗ FAIL: the Diamond is UNPAUSED but no launch is recorded for $CHAIN_SLUG." >&2
    echo "          It went live outside --phase launch, before the readiness" >&2
    echo "          checks were read. Investigate who unpaused it." >&2
    exit 1
  else
    echo "  ✓ paused, as it must be until --phase launch"
  fi
  # The lane set the launch declares, resolved as --phase launch does.
  if [ "$SKIP_VPFI" = "0" ]; then
    resolve_ccip_lane_chain_ids "$CCIP_SLUG" || exit 1
  fi
  # And the handover proof it binds, loaded as --phase launch does (Codex
  # #2686 r14): without it the report and the verdict below judge a launch
  # the launch phase would never propose. Absent before the handover gate
  # has run, which the report then names as the reason.
  local verify_proof_rc=0
  load_handover_proof "$MARKERS_DIR" || verify_proof_rc=$?
  [ "$verify_proof_rc" -eq 2 ] && exit 1
  # The same readiness list --phase launch enforces, reported here so a
  # green verify never implies a launch would pass. A NOT MET line (the
  # sanctions oracle above all, #946) is printed, not hidden; the launch
  # phase is where it refuses.
  CHAIN_SLUG="$CHAIN_SLUG" forge script script/Launch.s.sol --sig "report()" --rpc-url "$RPC"
  # The launch verdict is stated, not implied by "verify OK": verify checks
  # the deployment and runs before the handover, when a launch still
  # refuses by design, so a refusal here does not fail the phase.
  if CHAIN_SLUG="$CHAIN_SLUG" forge script script/Launch.s.sol --sig "requireLaunchable()" \
       --rpc-url "$RPC" >/dev/null 2>&1; then
    VERIFY_LAUNCH="a launch run would proceed, or has launched (see the report above)"
  else
    VERIFY_LAUNCH="NOT launchable yet - --phase launch refuses for the reason the report above prints"
  fi

  echo
  echo "[6] Reward pool funding (#3253)"
  # The 69M interaction pool is an allocation, not a balance: on the
  # canonical chain the remittances to the mirrors draw on what
  # fundRewardPool has delivered, so a launched, unfunded Base sends
  # nothing. Unreadable is a failure, never "funded".
  local funding_rc=0
  reward_pool_funding "$DIAMOND" "$RPC" || funding_rc=$?
  if [ "$funding_rc" -ne 0 ]; then
    [ "$funding_rc" -eq 2 ] && echo "  ✗ FAIL: the reward funding could not be read on $DIAMOND." >&2
    exit 1
  fi

  echo
  echo "verify OK: the deployment checks above passed."
  echo "Launch: $VERIFY_LAUNCH."
  echo "Continue with the role-rotation ceremony (DeploymentRunbook §6)."
  mark_phase_done "verify"
}

# ── Dispatch ──────────────────────────────────────────────────────────

# A rehearsal (#3891) never runs a Cloudflare phase: those publish to the
# real account. Its own runners stand in for them.
if [ "$REHEARSE" = 1 ]; then
  case "$PHASE" in
    cf-*)
      echo "Error: --phase $PHASE publishes to the real Cloudflare account; a rehearsal runs the off-chain stack locally (script/rehearse.sh)." >&2
      exit 1 ;;
  esac
fi

case "$PHASE" in
  preflight)     phase_preflight ;;
  contracts)     phase_contracts ;;
  ccip-wire)     phase_ccip_wire ;;
  swap-adapters) phase_swap_adapters ;;
  configure)     phase_configure ;;
  handover)      phase_handover ;;
  handover-gate) phase_handover_gate ;;
  launch)        phase_launch ;;
  abi-sync)      phase_abi_sync ;;
  cf-app)       phase_cf_app ;;
  cf-www)        phase_cf_www ;;
  cf-keeper)     phase_cf_keeper ;;
  cf-indexer)    phase_cf_indexer ;;
  cf-agent)      phase_cf_agent ;;
  verify)        phase_verify ;;
  pause-rehearsal)
    cat >&2 <<EOF
Refusing --phase pause-rehearsal on mainnet.

This phase is testnet-only — it lives in deploy-testnet.sh as a
sub-5-minute N-chain simultaneous-pause drill (cross-chain-incident-style defense
rehearsal). On MAINNET a pause is a real incident lever: never a
drill, never a deploy-script step. If you genuinely need to pause
production, run pause-all-chains.sh from the operator runbook.

  bash contracts/script/deploy-testnet.sh <slug> --phase pause-rehearsal   # rehearsal
  bash contracts/script/pause-all-chains.sh                                # real incident
EOF
    exit 1
    ;;
  cf-frontend|cf-watcher)
    cat >&2 <<EOF
Phase '$PHASE' was retired in the Stage 3/4 source-tree split.

Replacement phases (run them in order):
  --phase cf-app       (apps/app  — the dApp)
  --phase cf-www        (apps/www   — marketing site)
  --phase cf-keeper     (apps/keeper  — autonomous keeper)
  --phase cf-indexer    (apps/indexer — D1 indexer + migrations)
  --phase cf-agent      (apps/agent   — notifications, frames)
EOF
    exit 1
    ;;
  *)
    echo "Unknown phase: $PHASE" >&2
    exit 1
    ;;
esac
