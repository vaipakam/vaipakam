#!/usr/bin/env bash
# FIRST statement, before ANY assignment: every name's DECLARATION as this
# script found it. `load_env_file` compares each `.env` name against this, and
# a declaration that has changed means the script created or reassigned it —
# the set `.env` may not replace. Declarations rather than names, because a
# name INHERITED as exported is already present and reassigning it changes no
# name and no attribute (Codex #1938 r15/r16).
__lenv_baseline="$(declare -p $(compgen -v) 2>/dev/null)"
#
# deploy-testnet.sh — testnet rehearsal-grade tiered deploy.
#
# Mirrors deploy-mainnet.sh phase-for-phase so a testnet rehearsal
# exercises the SAME ceremony, the SAME confirm-flag friction, and
# the SAME operator muscle memory as the eventual mainnet day. The
# only deltas:
#   1. Testnet chain registry (Anvil + Sepolias + BNB testnet + Amoy)
#      instead of mainnet slugs.
#   2. `--phase pause-rehearsal` is ENABLED — sub-5-minute N-chain
#      simultaneous-pause drill. Refused on the mainnet script
#      (where pause is a real incident lever, not a drill).
#   3. The dirty-tree refusal in `--phase contracts` is LIFTED —
#      testnet rehearsals routinely iterate on uncommitted local
#      changes, and the reproducibility property mainnet needs
#      (commit→bytecode equivalence for post-incident forensics)
#      doesn't apply.
#
# Everything else — phase ordering, confirm flags, multisig-ready
# gate, DVN-policy-reviewed gate, swap-adapter Settler env-var
# requirement, RPC-secret hard-fail — is identical to mainnet.
# Practising the friction is the whole point.
#
# This script does NOT chain phases together; the operator runs each
# phase explicitly, eyeballs the diff, then moves to the next.
#
# Tiered flow:
#
#   bash contracts/script/deploy-testnet.sh <chain-slug> --phase preflight
#       Reads .env, verifies RPC chainId, balance, expected env vars.
#       Read-only — no broadcasts. Run before any other phase.
#
#   bash contracts/script/deploy-testnet.sh <chain-slug> --phase contracts \
#                                           --confirm-i-have-multisig-ready
#       Deploys Diamond + Timelock + VPFI lane + reward messenger.
#       The confirm flag is a deliberate friction — without it, the
#       script refuses. The flag asserts: governance multisig is
#       reachable for the role-rotation ceremony at the end of the
#       deploy day, and the operator has eyeballed the .env one more
#       time.
#       A FRESH deploy (--fresh, or the first on a chain with no Diamond
#       recorded) also needs `--plan <file>`: the plan file a green
#       rehearsal ran (script/rehearse.sh) of this commit, these .env
#       inputs and this chain set, forked under 24 hours ago (#3896).
#       `--signed <deploy tag>` takes the result GitHub signed for that tag
#       in place of a verdict made here (#5225; `fetch` and `unpack` it
#       first with script/signed-result.mjs).
#       In an emergency `--without-rehearsal "<reason>"` passes instead,
#       and the reason is written into the phase marker, the chain's
#       history record and deployment_source.json.
#
#   bash contracts/script/deploy-testnet.sh <chain-slug> --phase ccip-wire
#       Runs ConfigureCcip.s.sol — wires CCIP chain selectors, remote
#       messengers, the vpfi-reward / vpfi-buyback / vpfi-reward-budget /
#       vpfi-return channel peers, the
#       TokenPool lanes + rate limits, and the TokenAdminRegistry CCT
#       registration. Reads every chain's addresses.json, so run it
#       only after `--phase contracts` has landed on EVERY chain in
#       the topology. CCIP_LANE_CHAIN_IDS must list the remote chains
#       (see the phase's own refusal message). CCIP has no DVN policy
#       to review — Chainlink operates a uniform DON + RMN set.
#
#   bash contracts/script/deploy-testnet.sh <chain-slug> --phase swap-adapters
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
#   bash contracts/script/deploy-testnet.sh <chain-slug> --phase configure
#       Runs DiamondConfigSpell.s.sol — same composition as mainnet:
#       ConfigureVPFIToken + ConfigureOracle + ConfigureRewardReporter +
#       ConfigureNFTImageURIs in one operator-action. Practising the
#       spell on testnet under the same flow as mainnet is the whole
#       point of the rehearsal.
#       #884: ConfigureVPFIBuy is NOT part of it. Pricing VPFI changes
#       the product (the lender hold discount stops being delivered by
#       direct reduction), so it is opt-in per run via
#       --configure-vpfi-peg. Rehearsing the launch means rehearsing it
#       peg-UNSET.
#
#   bash contracts/script/deploy-testnet.sh <chain-slug> --phase handover \
#                                           --confirm-i-have-multisig-ready
#       Runs Handover.s.sol — same role / ownership rotation as
#       mainnet (DEFAULT_ADMIN_ROLE → Timelock, EMERGENCY_REVOKER_ROLE
#       → governance Safe direct, six Timelock-bound roles → Timelock,
#       PAUSER_ROLE → Pauser Safe direct, ERC-173 + every cross-chain
#       contract's Ownable2Step → Timelock). Practising this on testnet is the whole point of the
#       rehearsal.
#
#   bash contracts/script/deploy-testnet.sh <chain-slug> --phase abi-sync
#       Runs the three export scripts. No on-chain effect — safe to
#       re-run. Usually run after `--phase contracts` lands.
#
#   bash contracts/script/deploy-testnet.sh <chain-slug> --phase cf-app
#       Builds apps/app (the dApp) and deploys to Cloudflare Workers
#       Static Assets via wrangler. Requires the monorepo's `pnpm
#       install` to have populated `apps/app/node_modules`.
#
#   bash contracts/script/deploy-testnet.sh <chain-slug> --phase cf-www
#       Builds apps/www (the marketing site) and deploys via wrangler.
#       Same install prerequisite as cf-app.
#
#   bash contracts/script/deploy-testnet.sh <chain-slug> --phase cf-keeper
#       Deploys apps/keeper (autonomous HF-liquidation Worker) via
#       wrangler. Stateless — reads RPC + signing key from per-Worker
#       wrangler secrets. The phase verifies the chain-specific RPC
#       secret is present on the Worker before claiming success.
#
#   bash contracts/script/deploy-testnet.sh <chain-slug> --phase cf-indexer [--fresh]
#       Applies any pending D1 migrations to the shared `vaipakam-warm`
#       database, verifies them, THEN deploys apps/indexer (D1 indexer +
#       read-only API) — a failed apply never publishes. The indexer is
#       the only Worker that applies migrations; the keeper and agent
#       phases verify the schema and refuse to publish while one is
#       pending, so run this phase first on a migration-bearing release. With
#       `--fresh` it reminds you that the indexer itself resets this
#       chain's stale D1 rows (offers/loans/activity/cursor/…) on its first
#       pass under the new bundle, once the retired Diamond is recorded
#       (the contracts phase does that), so the reindex starts clean from
#       the new deployBlock. Without `--fresh` the D1 is left intact
#       (mainnet redeploys almost always preserve the diamond + history).
#
#   bash contracts/script/deploy-testnet.sh <chain-slug> --phase cf-agent
#       Deploys apps/agent (notifications + frames + agent surfaces)
#       via wrangler. Stateless; same per-Worker RPC-secret check as
#       cf-keeper.
#
#   bash contracts/script/deploy-testnet.sh <chain-slug> --phase verify
#       Read-only smoke checks against the deployed Diamond.
#
#   bash contracts/script/deploy-testnet.sh <chain-slug> --phase pause-rehearsal
#       sub-5-minute N-chain simultaneous-pause drill.
#       Reads addresses.json on this chain, prints the `pause()`
#       calldata for the Diamond + every GuardianPausable CCIP contract
#       (CcipMessenger, VaipakamRewardMessenger) so the operator can
#       sign through the Pauser Safe UI on this
#       chain and the same set across every other chain in parallel.
#       After the drill, re-run with `--mode check` to read paused()
#       on every contract and report elapsed time vs the 5-minute
#       budget. `--mode unpause-calldata` prints the inverse calldata.
#       Mainnet refuses this phase outright — pause there is an
#       incident lever, not a drill.
#
# What this script does NOT do (and never should):
#   - Role rotation to multisig + timelock — multi-party ceremony.
#     See DeploymentRunbook §6. The signers run grantRole +
#     renounceRole one at a time after this script lands `--phase
#     contracts`.
#   - CCIP lane / channel wiring across chains is the `ccip-wire`
#     phase — but it must run AFTER `--phase contracts` has landed on
#     every chain in the topology (ConfigureCcip reads each chain's
#     addresses.json), so it is a deliberate post-all-chains pass.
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
# shellcheck source=lib/retired-deployment.sh
source "$SCRIPT_DIR/lib/retired-deployment.sh"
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
# the deploy consumes source for many minutes after it, and a tracked file
# edited in between would be built while the stamp said clean. This is the
# ONE comparison the late stamp uses (deploy-mainnet.sh uses the identical
# helper to REFUSE before its first broadcast; a testnet rehearsal only
# records). Anchored at the repo root, excluding this script's own output
# root — `contracts/deployments` holds every artifact this run writes, so it
# is judged once, at start, and every other tracked path is source and is
# re-judged live. One directory boundary, never an allowlist of inputs and
# never an enumeration of outputs. A git failure reads as dirty.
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
  bash contracts/script/deploy-testnet.sh <chain-slug> --phase <phase> [confirm-flags]

Testnet chain-slugs:
  base-sepolia  sepolia  arb-sepolia  op-sepolia  bnb-testnet  polygon-amoy
  (anvil delegates to deploy-chain.sh / anvil-bootstrap.sh)

Phases (mirror mainnet phase-for-phase except pause-rehearsal):
  preflight        — Read-only, run first. No broadcasts.
  contracts        — Diamond + Timelock + CCIP cross-chain stack.
                     Requires --confirm-i-have-multisig-ready
  ccip-wire        — CCIP lane / channel wiring via ConfigureCcip.s.sol.
                     Run after `contracts` has landed on every chain.
  swap-adapters    — Phase 7a aggregator adapters via
                     DeploySwapAdapters.s.sol. Requires
                     INITIAL_SETTLERS env var.
  testnet-mocks    — Faucet mock rig (DeployTestnetMocks.s.sol), incl. a
                     registered MockSwapAdapter. Run BEFORE configure on a
                     testnet with no real swap venue (#2548).
  configure        — DiamondConfigSpell: ConfigureVPFIToken +
                     ConfigureOracle + ConfigureRewardReporter +
                     ConfigureNFTImageURIs in one operator-action.
                     ConfigureVPFIBuy is opt-in (--configure-vpfi-peg);
                     the launch posture leaves VPFI unpriced (#884).
                     Then ConfigureSanctionsOracle, and
                     ConfigureRateReference (mock rate sources, a series
                     and the standard levels per liquid mock asset, #3337).
  handover         — Rotate roles + ownership to governance topology.
                     Requires --confirm-i-have-multisig-ready
  handover-gate    — Read-only live exit gate (HandoverGate.s.sol): the
                     chain's role holders, owners and CCT admin must
                     match the governance topology. Run after the Safe
                     has executed every acceptOwnership.
  launch           — The first unpause (Launch.s.sol, #945). The deploy
                     leaves the Diamond paused; this refuses while any
                     readiness check (treasury, sanctions oracle, price
                     feed, swap route, CCIP lanes) is NOT MET, then the
                     admin key unpauses. Run after configure.
  abi-sync         — packages/contracts ABI + deployments.json sync
                     + sibling keeper-bot repo (when present).
  cf-app          — Build + wrangler deploy apps/app (the dApp).
  cf-www           — Build + wrangler deploy apps/www (marketing).
  cf-keeper        — wrangler deploy apps/keeper (autonomous keeper).
  cf-indexer       — D1 migrations (apply + verify), then wrangler deploy apps/indexer
                     on the shared \`vaipakam-warm\` database.
  cf-agent         — wrangler deploy apps/agent (notifications, frames).
  verify           — Read-only smoke checks.
  pause-rehearsal  — TESTNET-ONLY sub-5-min pause drill.
                     --mode {calldata|check|unpause-calldata}

--rehearse runs a phase against a local fork of the chain, as part of a deploy
rehearsal (#3891): no key is read, the role addresses are impersonated, and
every record and journal goes to the run's scratch folder. Only
script/rehearse.sh, which starts the forks and exports the scratch folder,
runs it. The cf-* phases refuse it.

For mainnet, use deploy-mainnet.sh (refuses pause-rehearsal).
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
SETTINGS_FILE="$(deploy_settings_file testnet)"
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
# Ratified 2026-05-14 — the rehearsal SHAPE must mirror mainnet's
# friction so operator muscle memory carries over. Both flags are
# WARN-mode here (not hard-fail like mainnet) because (a) testnet
# rehearsals don't need a real hardware wallet and (b) rehearsals
# legitimately drag past 48h when iterating. The script logs the
# flag presence to .markers/ regardless so the audit trail records
# what the operator practised.
CONFIRM_HW_SIGNER=0
CONFIRM_DEADLINE_RESET=0
# --mode is only consulted by --phase pause-rehearsal. Defaults to
# "calldata" (print pause() calldata for the operator to sign through
# the Pauser Safe UI). "check" reads paused() on every contract and
# reports elapsed time vs the 5-min budget. "unpause-calldata" prints
# the inverse calldata for the rehearsal cleanup.
PAUSE_MODE="calldata"

while [ $# -gt 0 ]; do
  case "$1" in
    --phase)
      shift
      PHASE="$1"
      ;;
    --confirm-i-have-multisig-ready) CONFIRM_MULTISIG=1 ;;
    --confirm-orphans-prior-onchain-state) CONFIRM_ORPHANS=1 ;;
    --fresh)                         FRESH=1 ;;
    # #3896 — the rehearsal gate on a fresh deploy: the plan the rehearsal
    # ran, or the emergency override with its reason.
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
    --without-rehearsal)
      shift
      REHEARSAL_GATE_OVERRIDE_SET=1
      REHEARSAL_GATE_OVERRIDE_REASON="${1:-}"
      ;;
    # #3891 — a deploy rehearsal on a local fork. Set already by
    # rehearsal_prescan; entered (or refused) once the RPC is known.
    --rehearse)                      REHEARSE=1 ;;
    # #884 — per-RUN opt-in to pricing VPFI. Deliberately a flag rather
    # than an env var: the wrappers source a shared .env, so an exported
    # CONFIGURE_VPFI_PEG=1 from another deploy would otherwise change this
    # deploy's PRODUCT silently. The configure phase forces the env value
    # off and reads only what this flag sets.
    --configure-vpfi-peg)            CONFIGURE_VPFI_PEG_OPT=1 ;;
    # Same flag shape as mainnet, WARN-only on testnet.
    --confirm-mainnet-hardware-signer) CONFIRM_HW_SIGNER=1 ;;
    --reset-handover-deadline) CONFIRM_DEADLINE_RESET=1 ;;
    --mode)
      shift
      PAUSE_MODE="$1"
      ;;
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

# ── Testnet chain registry ────────────────────────────────────────────
# Mirrors deploy-mainnet.sh's registry shape (CHAIN_ID + RPC_VAR +
# IS_CANONICAL + CCIP_SLUG) so every downstream phase can stay
# phase-for-phase identical to mainnet.
# (#687-A removed the cross-chain VPFI buy adapter and its per-chain
# WETH-pull payment-token column.)

case "$CHAIN_SLUG" in
  base-sepolia)
    CHAIN_ID=84532;     RPC_VAR="BASE_SEPOLIA_RPC_URL";   IS_CANONICAL=1
    CCIP_SLUG="BASE_SEPOLIA" ;;
  sepolia)
    CHAIN_ID=11155111;  RPC_VAR="SEPOLIA_RPC_URL";        IS_CANONICAL=0
    CCIP_SLUG="SEPOLIA" ;;
  arb-sepolia)
    CHAIN_ID=421614;    RPC_VAR="ARB_SEPOLIA_RPC_URL";    IS_CANONICAL=0
    CCIP_SLUG="ARB_SEPOLIA" ;;
  op-sepolia)
    CHAIN_ID=11155420;  RPC_VAR="OP_SEPOLIA_RPC_URL";     IS_CANONICAL=0
    CCIP_SLUG="OP_SEPOLIA" ;;
  bnb-testnet)
    CHAIN_ID=97;        RPC_VAR="BNB_TESTNET_RPC_URL";    IS_CANONICAL=0
    CCIP_SLUG="BNB_TESTNET" ;;
  polygon-amoy)
    CHAIN_ID=80002;     RPC_VAR="POLYGON_AMOY_RPC_URL";   IS_CANONICAL=0
    CCIP_SLUG="POLYGON_AMOY" ;;
  anvil)
    cat >&2 <<EOF
Refusing to run anvil from deploy-testnet.sh — the tiered phase model
makes no sense against a local devnet that gets wiped between runs.
Use deploy-chain.sh anvil — it delegates to anvil-bootstrap.sh which
mocks + flag-flips + seeds offers in one shot.
EOF
    exit 1
    ;;
  ethereum|base|arbitrum|optimism|polygon-zkevm|bnb|polygon)
    cat >&2 <<EOF
Refusing to run mainnet chain '$CHAIN_SLUG' from deploy-testnet.sh.
Use deploy-mainnet.sh — same tiered phase model, but with mainnet
chain slugs and dirty-tree refusal active.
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
# A rehearsal reaches the chain's fork, which its driver started on loopback;
# the chain's own RPC variable is never used, so a rehearsal cannot reach the
# real chain by falling back to it.
if [ "$REHEARSE" = 1 ]; then
  RPC="${VAIPAKAM_REHEARSAL_RPC_URL:-}"
  if [ -z "$RPC" ]; then
    echo "Error: --rehearse needs VAIPAKAM_REHEARSAL_RPC_URL (the fork script/rehearse.sh started)." >&2
    exit 1
  fi
fi

# #2548 — pin the gas price where the node's own estimate cannot be trusted.
# The rule and its reasons live in script/lib/rehearsal.sh, because the plan's
# hand steps, which run outside this script, need the same pin.
vk_pin_gas_price "$CHAIN_SLUG" || exit 1
if [ -z "$RPC" ]; then
  echo "Error: \$$RPC_VAR not set in .env." >&2
  exit 1
fi

# ── Rehearsal or real run (#3891, design §11-§13) ─────────────────────
# The roots every record path and forge journal path below is built on. A
# rehearsal moves both into its scratch folder; a real run refuses a node
# that carries the local-node marker.
rehearsal_set_roots "$CONTRACTS_DIR"
rehearsal_enter "$RPC" "$CONTRACTS_DIR" "$CONTRACTS_DIR/.env" || exit 1
rehearsal_refuse_marker_node "$RPC" || exit 1

# Per-chain CCIP infrastructure dispatch — same shape as
# deploy-chain.sh. The CCIP scripts read a single CCIP_ROUTER /
# CCIP_RMN_PROXY (the `contracts` phase) and CCIP_TOKEN_ADMIN_REGISTRY
# / CCIP_REGISTRY_MODULE_OWNER_CUSTOM (the `ccip-wire` phase), each the
# active chain's; all four differ per chain, so the .env carries a
# `<VAR>_<SLUG>` entry per chain and the active chain's set is resolved
# here so one .env serves every chain without manual editing.
#
# A bare `CCIP_*` is NOT a safe fallback when a per-slug var is missing:
# it would silently apply some OTHER chain's router / registry to this
# rehearsal. Mirroring deploy-mainnet.sh, a bare `CCIP_*` with no
# matching `<VAR>_<SLUG>` is a hard error.
for _ccip_var in CCIP_ROUTER CCIP_RMN_PROXY \
                 CCIP_TOKEN_ADMIN_REGISTRY CCIP_REGISTRY_MODULE_OWNER_CUSTOM; do
  _ccip_slug_var="${_ccip_var}_${CCIP_SLUG}"
  if [ -n "${!_ccip_slug_var:-}" ]; then
    export "$_ccip_var"="${!_ccip_slug_var}"
  elif [ -n "${!_ccip_var:-}" ]; then
    echo "Error: $_ccip_slug_var is not set in the settings file, but a bare $_ccip_var is —" >&2
    echo "       that would wire the WRONG chain's CCIP address into the" >&2
    echo "       $CHAIN_SLUG rehearsal. Set $_ccip_slug_var explicitly." >&2
    exit 1
  fi
  # If neither is set, $_ccip_var stays unset — the env preflight / the
  # phase's own checks report it as a plain missing var.
done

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
# `ccip-wire`, `swap-adapters`, `configure` or `handover` directly. The
# one safety check that MUST hold before any broadcast — the RPC
# actually serves the expected chain — is factored here and re-run at
# the top of every broadcasting phase. (The mainnet hardware-signer
# attestation has no testnet analogue; deploy-mainnet.sh's gate adds
# it. `phase_preflight` calls this gate, then its fuller checks.)

_assert_rpc_chain() {
  # A mispointed RPC URL is the single most dangerous deploy mistake —
  # broadcasting a chain's deploy against the wrong network.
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

# The critical gate every broadcasting phase runs first.
_preflight_gate() {
  _assert_rpc_chain
}

# ── Phase: preflight ──────────────────────────────────────────────────

phase_preflight() {
  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-testnet.sh — preflight  ($CHAIN_SLUG / $CHAIN_ID)"
  echo "═══════════════════════════════════════════════════════════════"

  # 1. The critical gate — RPC chain match.
  _preflight_gate

  # 2. Required env vars
  MISSING=()
  # A rehearsal holds no key; it needs the role ADDRESSES instead (Signers).
  if [ "$REHEARSE" = 1 ]; then _signer_vars="DEPLOYER_ADDRESS ADMIN_ADDRESS"
  else _signer_vars="DEPLOYER_PRIVATE_KEY DEPLOYER_ADDRESS ADMIN_PRIVATE_KEY ADMIN_ADDRESS"; fi
  # shellcheck disable=SC2086 # a fixed list of names
  for v in $_signer_vars TREASURY_ADDRESS \
           VPFI_OWNER VPFI_TREASURY VPFI_INITIAL_MINTER \
           TIMELOCK_PROPOSER PAUSER_ADDRESS CCIP_ROUTER CCIP_RMN_PROXY; do
    if [ -z "${!v:-}" ]; then MISSING+=("$v"); fi
  done
  # Mirror chains need BASE_CHAIN_ID — the canonical Base EVM chain id —
  # for DeployCrosschain to wire the reward flow back to Base.
  if [ "$IS_CANONICAL" = "0" ] && [ -z "${BASE_CHAIN_ID:-}" ]; then
    MISSING+=("BASE_CHAIN_ID  (REQUIRED on mirror chains — canonical Base chain id)")
  fi
  # #1434 P2-w1 (Codex #1632 r2) — mirror chains also need the canonical
  # Base DIAMOND address: the V3 broadcast era ground truth
  # (ConfigureRewardReporter → setBaseRewardDeployment). WARN-only, in
  # step with the spell's own loud warning: without it the kind-10
  # ingress stays fail-closed dark on this mirror (day figures still
  # flow on the kind-5 wire) until the operator arms it.
  if [ "$IS_CANONICAL" = "0" ] && [ -z "${BASE_REWARD_DEPLOYMENT:-}" ]; then
    echo "  · BASE_REWARD_DEPLOYMENT unset — configure takes canonical Base's"
    echo "    Diamond from its record (#3891); with no record the V3 (kind-10)"
    echo "    broadcast ingress stays DARK on this mirror."
  fi
  # #1434 P2-w3 (#1636 r4) — the canonical-side reciprocal. WARN-only
  # on testnet (lanes come up incrementally); mainnet HARD-FAILS.
  if [ "$IS_CANONICAL" = "1" ] && [ -z "${MIRROR_REWARD_DEPLOYMENTS:-}" ]; then
    echo "  · MIRROR_REWARD_DEPLOYMENTS unset — configure takes each mirror's"
    echo "    Diamond from its record (#3891); a mirror with no record keeps"
    echo "    its compensation-quote (kind-11) ingress DARK."
  fi
  if [ ${#MISSING[@]} -ne 0 ]; then
    echo "FAIL: required values missing (settings in deployments/testnets.settings.env, secrets in .env):"
    for v in "${MISSING[@]}"; do echo "    - $v"; done
    exit 1
  fi
  echo "  ✓ Required env vars present"

  # 3. Deployer balance
  DEPLOYER_ADDR=$(vk_role_address DEPLOYER 2>/dev/null || echo "?")
  BAL=$(cast balance "$DEPLOYER_ADDR" --rpc-url "$RPC" 2>/dev/null || echo "?")
  echo "  ✓ Deployer:  $DEPLOYER_ADDR    balance: $BAL wei"

  # Mainnet-parity rehearsal signal: WARN-only, log presence to .markers/.
  # The mainnet equivalent HARD-FAILS on missing flag; testnet WARNS so
  # rehearsals stay fast while still surfacing the muscle-memory cue.
  if [ "$CONFIRM_HW_SIGNER" = "1" ]; then
    echo "  ✓ Mainnet hardware-signer attestation acknowledged (testnet rehearsal)"
    date +"%Y-%m-%dT%H:%M:%S%z" > "$MARKERS_DIR/hw-signer-attestation.iso"
  else
    echo "  ⚠ --confirm-mainnet-hardware-signer NOT set (testnet OK; mainnet HARD-FAILS)"
    echo "    Rehearsal tip: pass the flag here too to build muscle memory."
  fi

  echo
  echo "preflight OK. Next: --phase contracts --confirm-i-have-multisig-ready"
}

# ── Helper: archive existing chain state under .archive/<ISO-8601>/ ──
# Moves addresses.json, deployment_source.json, .markers/, .history/,
# and any prior addresses.prior-rehearsal.* sidecars into a single
# timestamped subdirectory so the operator can inspect the prior
# attempt forensically (mid-flight reverts, unexpected addresses,
# etc.). Called by `phase_contracts` when --fresh is passed against
# a chain dir that already has a deploy.
#
# Why a sibling .archive/<ISO>/ inside the chain dir (not a sibling
# folder one level up): keeps related artefacts together, fits the
# existing .markers/ + .history/ layout, and a single .gitignore
# entry (`contracts/deployments/*/.archive/`) covers every chain.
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

# FreshDeployHardeningPlan lesson 1 — a broadcast can land a FAILED
# transaction and carry on (on Arbitrum Sepolia a diamond cut ran out of gas,
# leaving a half-built Diamond that later steps built on). After every
# broadcast, read the run's receipts and stop at the first failed one, naming
# it, before any later step builds on it.
# Seconds since the epoch when this run started: a broadcast record older than
# this is a previous run's (read by require_broadcast_ok).
DEPLOY_RUN_STARTED_AT=$(date +%s)
require_broadcast_ok() {
  local script_file="$1"
  local run="$BROADCAST_ROOT/$script_file/$CHAIN_ID/run-latest.json"
  # forge writes a broadcast record only when it broadcast something, and a
  # script that fails exits non-zero (set -e stops the run before this). So no
  # record, or one older than this deploy run (a previous run's), means the
  # script sent nothing now: a verified no-op such as an idempotent re-run or
  # DeployLaunchGate finding its deterministic address already deployed.
  # forge stamps the record in milliseconds.
  if [ ! -f "$run" ]; then
    echo "  · $script_file broadcast nothing in this run"
    return 0
  fi
  local stamped
  stamped=$(jq -r '.timestamp // 0' "$run")
  if [ "$stamped" -gt 100000000000 ] 2>/dev/null; then stamped=$((stamped / 1000)); fi
  if [ "$stamped" -lt "$DEPLOY_RUN_STARTED_AT" ] 2>/dev/null; then
    echo "  · $script_file broadcast nothing in this run"
    return 0
  fi
  local failed
  failed=$(jq -r '[.receipts // [] | to_entries[] | select((.value.status // "0x1") != "0x1") | "#\(.key + 1) \(.value.transactionHash)"] | join("; ")' "$run")
  if [ -n "$failed" ]; then
    echo "ERROR: $script_file broadcast a FAILED transaction on chain $CHAIN_ID: $failed" >&2
    echo "       Stop here: nothing later may build on it. Inspect it with 'cast receipt <hash> --rpc-url \$$RPC_VAR'." >&2
    exit 1
  fi
  local sent got
  sent=$(jq '[.transactions // [] | .[]] | length' "$run")
  got=$(jq '[.receipts // [] | .[]] | length' "$run")
  if [ "$got" -lt "$sent" ]; then
    echo "ERROR: $script_file sent $sent transaction(s) but only $got receipt(s) are recorded on chain $CHAIN_ID; confirm every one landed before continuing" >&2
    exit 1
  fi
  echo "  ✓ $script_file: $got transaction(s), every receipt succeeded"
}

# FreshDeployHardeningPlan lesson 3 — the artifact keys a fresh deploy carries
# forward: records of contracts and wallets that do not belong to the Diamond.
# Everything else in addresses.json is the Diamond's and is written anew.
CARRY_FORWARD_KEYS=(keeperAddress sanctionsList sanctionsDelistingTimelock sanctionsOracleStandIn sanctionsClearanceAttestor)

# Save the carried keys the current artifact holds (non-empty only) beside it.
save_carry_forward_records() {
  local deploy_dir="$1"
  local src="$deploy_dir/addresses.json"
  local out="$deploy_dir/.carry-forward.json"
  [ -f "$src" ] || return 0
  local keys_json tmp
  keys_json=$(printf '%s\n' "${CARRY_FORWARD_KEYS[@]}" | jq -R . | jq -s .)
  tmp=$(mktemp)
  if ! jq --argjson keys "$keys_json" \
      'with_entries(select(.key as $k | $keys | index($k)) | select(.value != null and .value != ""))' \
      "$src" > "$tmp"; then
    rm -f "$tmp"
    echo "ERROR: could not save the records to carry forward from $src" >&2
    exit 1
  fi
  # A save still pending means an earlier --fresh stopped before its merge, so
  # the artifact being archived now is that run's partial one and may lack the
  # records. Never overwrite the pending save: keep every record it holds and
  # add only keys it does not have (Codex #3749 r1).
  if [ -f "$out" ]; then
    echo "  a carry-forward save from an interrupted --fresh run is pending; keeping its records"
    if ! jq -s '.[1] + .[0]' "$out" "$tmp" > "$tmp.merged"; then
      rm -f "$tmp" "$tmp.merged"
      echo "ERROR: could not combine the pending carry-forward save $out with $src" >&2
      exit 1
    fi
    mv "$tmp.merged" "$tmp"
  fi
  mv "$tmp" "$out"
  echo "  saved $(jq 'length' "$out") record(s) to carry into the new artifact: $(jq -r 'keys | join(", ")' "$out")"
}

# Merge the saved records into the new artifact, then remove the save. A key
# the new deploy already wrote keeps the deploy's own value, and is reported.
merge_carry_forward_records() {
  local deploy_dir="$1"
  local saved="$deploy_dir/.carry-forward.json"
  local dst="$deploy_dir/addresses.json"
  [ -f "$saved" ] || return 0
  [ -f "$dst" ] || { echo "ERROR: no new artifact at $dst to carry the saved records into (kept at $saved)" >&2; exit 1; }
  local k carried=""
  for k in $(jq -r 'keys[]' "$saved"); do
    if [ -n "$(jq -r --arg k "$k" '.[$k] // empty' "$dst")" ]; then
      echo "  carry-forward: $k was written by this deploy; kept the new value"
    else
      carried="${carried:+$carried, }$k"
    fi
  done
  local tmp
  tmp=$(mktemp)
  if ! jq --slurpfile saved "$saved" \
      '. as $d | $d + ($saved[0] | with_entries(select(($d[.key] // "") == "")))' \
      "$dst" > "$tmp"; then
    rm -f "$tmp"
    echo "ERROR: could not merge the saved records into $dst (kept at $saved)" >&2
    exit 1
  fi
  mv "$tmp" "$dst"
  echo "  ✓ carried forward into the new artifact: ${carried:-nothing}"
  rm -f "$saved"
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

  # FreshDeployHardeningPlan lesson 3 — records that do not belong to the
  # Diamond outlive it, so a fresh deploy carries them into the new artifact
  # instead of archiving them away: the keeper wallet the app reads, and the
  # standalone sanctions contracts (the rehearsal list, its delisting
  # timelock, the oracle stand-in, the clearance attestor) the sanctions
  # services read from the bundle. Saved here, merged back by
  # merge_carry_forward_records once the new artifact exists.
  save_carry_forward_records "$deploy_dir"

  # Move every chain-state file/dir we know about. The `2>/dev/null`
  # tolerates missing entries (e.g. .history/ may not exist on a
  # half-failed deploy). reward-custody-activated.json records the OLD
  # Diamond's custody activation (lesson 3): left behind, it would claim the
  # new Diamond was already activated.
  for entry in addresses.json deployment_source.json storage-layout.json storage-layout.anchor.json reward-custody-activated.json vesting-wallets.json .markers .history; do
    if [ -e "$deploy_dir/$entry" ]; then
      mv "$deploy_dir/$entry" "$archive/" 2>/dev/null || true
    fi
  done

  # Sweep any addresses.prior-rehearsal.<unix-ts>.json sidecars from
  # earlier `--fresh`-equivalent runs. They're already gitignored;
  # moving them into the new archive consolidates the chronological
  # record under one timestamp.
  for prior in "$deploy_dir"/addresses.prior-rehearsal.*.json; do
    [ -f "$prior" ] && mv "$prior" "$archive/" 2>/dev/null || true
  done

  # Re-create the empty top-level scaffolding that the deploy expects.
  mkdir -p "$deploy_dir/.markers" "$deploy_dir/.history"

  echo "  ✓ archived prior chain state -> $(realpath --relative-to="$CONTRACTS_DIR" "$archive")/"
}

# Helper: record the RETIRED Diamond for the indexer (#1566, Codex #2545 r1–r6).
# The record IS the committed archive manifest (written at [0a] BEFORE the
# artifact moves); this only triggers the best-effort immediate seed from it.
# The indexer's own deploy seeds from the manifest regardless, between the
# migration apply and the publish. See lib/retired-deployment.sh.
record_retired_diamond_for_indexer() {
  local prior_diamond="${1:-}" prior_block="${2:-}"
  if [ -n "$prior_diamond" ] && [ "$prior_diamond" != "null" ]; then
    echo "  retired Diamond $prior_diamond (deploy block ${prior_block:-0}) is in archive-manifest.json for chainId=$CHAIN_ID"
  else
    echo "  (no artifact on disk — whatever archive-manifest.json records for $CHAIN_SLUG is what the indexer seeds)"
  fi
  seed_retired_deployments_now "$REPO_ROOT"
}

# ── Phase: contracts ──────────────────────────────────────────────────

# What the contracts phase does once, before its first broadcast: the token
# preflight, and the archive of the deployment it replaces. A stop in here has
# sent nothing, so the phase is simply run again.
prepare_fresh_contracts() {
  # #857 — VPFI-token config validation: ONE pre-broadcast gate. The single
  # source of truth for the fresh-mint / force-rotate / carry-forward decision
  # (and every reuse-address check) lives in DeployVPFIToken._resolveMode(); run
  # its no-broadcast preflight() HERE — before [2] DeployDiamond AND before the
  # --fresh archive (so it can still read the recorded .vpfiToken) — so any
  # invalid VPFI config fails BEFORE anything is broadcast. No-op on mirror
  # chains. Replaces the former jq/cast preflight duplicated across the scripts.
  if [ "$IS_CANONICAL" = "1" ]; then
    echo "[1c] VPFI token preflight (mode validation, no broadcast)"
    # Pass $FRESH through as VPFI_TOKEN_FRESH so _resolveMode() knows a --fresh
    # redeploy is about to archive the recorded .vpfiToken — otherwise it would
    # read the still-present old token and reject the documented --fresh mint.
    VPFI_TOKEN_FRESH="$FRESH" \
      forge script script/DeployVPFIToken.s.sol --sig "preflight()" --rpc-url "$RPC"
  fi

  # ── Detect-and-refuse: a chain dir with a `diamond` key in
  # addresses.json indicates a prior deploy. Re-running --phase
  # contracts without --fresh would silently overwrite the
  # addresses.json deployed keys (Diamond, Timelock, VPFI lane impls,
  # reward messenger) with NEW addresses while other chains' lane
  # config still names the old ones, leaving a mixed-state set the
  # operator can't tell at a glance is internally consistent. Refuse
  # with --fresh as the explicit opt-in; with --fresh, archive the
  # prior state to .archive/<ISO-8601>/ before wiping.
  # #1566 (Codex #2070 r10 P1, placed where it can run in r13 P1) — reconcile
  # FIRST, on EVERY --fresh, BEFORE the live artifact is consulted: in the
  # half-failed case this repairs, the artifact is already in .archive/ and
  # there is no live Diamond to read. The r10 revision put this call inside
  # the existing-Diamond branch below, which is skipped in exactly that case,
  # so an unrecorded retired Diamond could still be missing from a
  # clean-checkout census. Same placement as deploy-mainnet.sh. Nothing below
  # proceeds until every local archive is in the committed inventory.
  if [ "$FRESH" = "1" ]; then
    reconcile_unrecorded_archives "$CHAIN_SLUG" \
      || { echo "ERROR: unrecorded local archives could not be reconciled into archive-manifest.json; refusing --fresh" >&2; exit 1; }
  fi
  local existing_diamond
  existing_diamond=$(jq -r '.diamond // empty' "$DEPLOY_DIR/addresses.json" 2>/dev/null || echo "")
  if [ -n "$existing_diamond" ] && [ "$existing_diamond" != "null" ]; then
    if [ "$FRESH" != "1" ]; then
      cat >&2 <<EOF
Refusing --phase contracts: $DEPLOY_DIR/addresses.json already has a
deployed Diamond at $existing_diamond.

A re-run without --fresh would silently overwrite the deployed
addresses.json keys (Diamond, Timelock, CCIP-stack proxies) with new
addresses, leaving a mixed-state artifact the operator can't tell is
internally consistent.

To proceed, pass --fresh:
  bash contracts/script/deploy-testnet.sh $CHAIN_SLUG --phase contracts \\
    --confirm-i-have-multisig-ready --fresh --plan <the rehearsed plan file>

--fresh archives the prior chain state under
$DEPLOY_DIR/.archive/<ISO-8601>/. The redeploy creates a NEW reward
messenger at a new address; nothing needs bumping for that to happen
(the CREATE2 bootstrap that once required it is gone).
EOF
      exit 1
    fi
    # --fresh: archive + wipe.
    # ── Pre-archive guard: refuse if the existing on-chain Diamond
    #    has live offers / loans, unless the operator explicitly opts
    #    in to orphaning them. This catches the "rehearse over a
    #    chain that already has user-visible state" foot-gun (hit on
    #    2026-05-11 with arb-sepolia: 8 active offers + 14 active
    #    loans went invisible to the indexer after a --fresh). The
    #    archive moves the OFF-chain artifacts out of the way, but
    #    the ON-chain Diamond retains its storage — those offers
    #    keep existing, the indexer just stops seeing them once the
    #    cursor row is wiped + reseeded forward.
    PRIOR_DIAMOND=""
    PRIOR_DEPLOY_BLOCK=""
    if [ -f "$DEPLOY_DIR/addresses.json" ]; then
      PRIOR_DIAMOND=$(jq -r '.diamond // empty' "$DEPLOY_DIR/addresses.json" 2>/dev/null)
      PRIOR_DEPLOY_BLOCK=$(jq -r '.deployBlock // empty' "$DEPLOY_DIR/addresses.json" 2>/dev/null)
    fi
    if [ -n "$PRIOR_DIAMOND" ] && [ "$PRIOR_DIAMOND" != "null" ]; then
      ACTIVE_OFFERS=$(cast call "$PRIOR_DIAMOND" 'getActiveOffersCount()(uint256)' --rpc-url "$RPC" 2>/dev/null || echo "?")
      ACTIVE_LOANS=$(cast call "$PRIOR_DIAMOND" 'getActiveLoansCount()(uint256)' --rpc-url "$RPC" 2>/dev/null || echo "?")
      if [ "$ACTIVE_OFFERS" != "0" ] && [ "$ACTIVE_OFFERS" != "?" ] && [ -n "$ACTIVE_OFFERS" ] || \
         [ "$ACTIVE_LOANS" != "0" ] && [ "$ACTIVE_LOANS" != "?" ] && [ -n "$ACTIVE_LOANS" ]; then
        if [ "$CONFIRM_ORPHANS" != "1" ]; then
          cat >&2 <<EOF
Refusing --fresh for $CHAIN_SLUG: prior Diamond at $PRIOR_DIAMOND
has live on-chain state.

  Active offers: $ACTIVE_OFFERS
  Active loans:  $ACTIVE_LOANS

A --fresh archives the OFF-chain artifacts (addresses.json,
.markers/, indexer rows) but cannot wipe ON-chain Diamond
storage. After the new deploy lands, those offers/loans still
exist on the prior Diamond, but every off-chain consumer
(indexer, frontend, keeper) is now pointed at the NEW Diamond.
The user-visible result is "my offer disappeared from the UI"
plus an orphaned Diamond holding live state until manually
cancelled / settled.

Re-run with both flags if you genuinely intend this:
  bash contracts/script/deploy-testnet.sh $CHAIN_SLUG --phase contracts \\
    --confirm-i-have-multisig-ready --fresh \\
    --confirm-orphans-prior-onchain-state --plan <the rehearsed plan file>

The --confirm-orphans-prior-onchain-state flag exists so that
"yes, I know I'm orphaning $ACTIVE_OFFERS offers + $ACTIVE_LOANS
loans on the prior Diamond" is a deliberate operator action and
not a typo on a chain where someone forgot to wind down state.
EOF
          exit 1
        fi
        echo "  ⚠ orphaning $ACTIVE_OFFERS active offer(s) + $ACTIVE_LOANS active loan(s)"
        echo "    on prior Diamond $PRIOR_DIAMOND (operator confirmed via --confirm-orphans-prior-onchain-state)"
      fi
    fi
    echo "[0a] --fresh: archiving prior chain state for $CHAIN_SLUG"
    archive_chain_state "$CHAIN_SLUG"
    echo "[0b] --fresh: recording the retired Diamond for the indexer (chainId=$CHAIN_ID)"
    record_retired_diamond_for_indexer "$PRIOR_DIAMOND" "$PRIOR_DEPLOY_BLOCK"
    echo
    echo "  ⚠ The re-deploy will create a NEW reward messenger at a NEW"
    echo "    address (DeployCrosschain.s.sol uses a plain \`new\`, not"
    echo "    CREATE2). Anything holding the old address — an operator .env,"
    echo "    a peer registry on another chain — must be re-pointed at the"
    echo "    address this run writes to addresses.json."
    echo
  elif [ "$FRESH" = "1" ]; then
    # --fresh with no on-disk addresses.json: a clean first deploy, or a
    # re-run after an earlier half-failed --fresh already archived the
    # artifacts. This run cannot name the retired Diamond, so it prints the
    # record statement for the operator; the indexer resets the chain on
    # its next pass once the retired Diamond is recorded (#1566).
    echo "[0] --fresh: no addresses.json present — the retired Diamond is unknown to this run"
    record_retired_diamond_for_indexer "" ""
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
}

# A contracts phase the sending program stopped in after its first broadcast
# (#5225 part 6, broadcast-ledger.mjs). The program names one folder per plan
# line; the time in this file is when the phase began to send. Going on then
# means: the same signed rehearsal, judged at the time the deploy began to send
# (its 24 hours are for starting a deploy, not for finishing one), no second archive and no second
# token preflight, and every broadcast through the ledger, which never repeats
# one. Prints the time, or nothing when this is a new start.
contracts_begun_at() {
  [ -n "${DEPLOY_LEDGER_DIR:-}" ] && [ -f "$DEPLOY_LEDGER_DIR/contracts.begun" ] || return 0
  cat "$DEPLOY_LEDGER_DIR/contracts.begun"
}

phase_contracts() {
  local begun_at
  begun_at=$(contracts_begun_at)
  _preflight_gate
  # #3824 — this phase always deploys the platform token and its transport;
  # the launch list must expect them on this chain.
  if ! require_skip_vpfi_agrees "$CHAIN_ID" 0 0 "$DEPLOY_DIR/addresses.json"; then
    exit 1
  fi
  if [ "$CONFIRM_MULTISIG" != "1" ]; then
    cat >&2 <<EOF
Refusing --phase contracts on mainnet without --confirm-i-have-multisig-ready.

This phase deploys Diamond + Timelock + VPFI lane + reward messenger on $CHAIN_SLUG.
Once landed, the role-rotation ceremony (DeploymentRunbook §6) must run on
the same day to renounce DEPLOYER_ROLE / DEFAULT_ADMIN_ROLE / etc.

Re-run with the flag once the multisig signers are reachable.
EOF
    exit 1
  fi

  # #3896 — the rehearsal gate, once per chain, before anything this phase
  # sends: a fresh deploy (--fresh, or no Diamond recorded yet) needs a green
  # rehearsal of this commit, these inputs and this plan, forked less than
  # 24 hours ago, or --without-rehearsal "<reason>". A rehearsal run itself is
  # what produces the verdict, so it skips this.
  if [ "$FRESH" = "1" ] || ! jq -e '.diamond // empty' "$DEPLOY_DIR/addresses.json" >/dev/null 2>&1; then
    # The age of the rehearsal is asked until the deploy begins to send, on any
    # of its networks (run-deploy.mjs says since when; nobody else may).
    local sending_since=""
    [ -z "${DEPLOY_LEDGER_DIR:-}" ] || sending_since="${DEPLOY_SENDING_SINCE:-}"
    rehearsal_gate_check testnet "$CHAIN_SLUG" "${sending_since:-$begun_at}" || exit 1
  fi

  # The build comes before the phase's first script: every `forge script` here
  # runs with --no-compile, so what is sent is what the gate just compared.
  echo "[1] build"
  rehearsal_gate_build || exit 1

  if [ -z "$begun_at" ]; then
    prepare_fresh_contracts
  else
    echo "[0] going on with the contracts phase that began to send at $(date -u -d "@$begun_at" +%Y-%m-%dT%H:%MZ)"
  fi

  # Dirty-tree check is INTENTIONALLY LIFTED on testnet (deploy-mainnet.sh
  # keeps it). Testnet rehearsals routinely iterate on uncommitted
  # local changes — refusing each iteration would make the rehearsal
  # cycle unbearable. The deployment_source.json still records the
  # commit hash with a "(dirty)" suffix when the tree has uncommitted
  # changes, so post-rehearsal forensics still see the right shape;
  # the difference is that on mainnet a dirty record is unacceptable
  # (commit→bytecode equivalence is load-bearing for incident
  # response), where on testnet it's just informational.

  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-testnet.sh — contracts  ($CHAIN_SLUG)"
  echo "═══════════════════════════════════════════════════════════════"

  # The gate's result, in the markers and the history record this phase's
  # archive just recreated (#3896).
  rehearsal_gate_record "$MARKERS_DIR" "$HISTORY_DIR"

  echo "[1b] Pre-deploy sanity check"
  # Deploy-sanity forge suite (facet sizes + selector coverage) + deploy
  # shell-script lint. A failure aborts the deploy before any broadcast.
  # A rehearsal (#3891) runs the check once per tree, in its driver, before
  # the first step; running it again per chain would repeat a gate whose
  # verdict is a property of the tree, not of the chain. A real run reuses
  # the verdict a passing check recorded for this very tree (#3896), so the
  # second chain of a launch, or a deploy right after its rehearsal, does not
  # run it again; any change to the tree runs it again.
  if [ "$REHEARSE" = 1 ]; then
    echo "  · rehearsal: the driver ran the pre-deploy check for this tree"
  else
    predeploy_check_once ${REHEARSAL_GATE_SIGNED:+--signed "$REHEARSAL_GATE_SIGNED"}
  fi

  # Broadcast robustness posture (#853 Codex P2): `--slow` sequences one tx
  # at a time (waiting for each receipt, avoiding nonce races) and
  # `--gas-estimate-multiplier` (default 130%) pads the per-tx gas limit so a
  # batched diamondCut clears the drpc per-tx gas ceiling. There is NO
  # send-retry flag here — forge's `--retries`/`--delay` govern VERIFICATION
  # retries only, not `eth_sendRawTransaction`, so they were removed rather than
  # left as misleading knobs. A transient RPC 5xx on send aborts the phase; the
  # recovery is to re-run it — with `--broadcast --resume` forge replays the
  # saved broadcast and skips already-landed txs, or (on a --fresh testnet run)
  # simply re-run the phase from a clean state. `--resume` is for DeployDiamond
  # only: DeployVPFIToken and DeployCrosschain run the storage-layout check
  # (#2092), and a resume sends their saved plan without running it. Re-run
  # those instead (on a --fresh testnet run, from a clean state).
  # Arbitrum L2-block override (#853 Codex P2). On Arbitrum `block.number`
  # returns the L1 block; the artifact writer uses `ArbSys(0x64).arbBlockNumber()`
  # for the real L2 block, but forge's SIMULATION doesn't emulate that precompile,
  # so `Deployments.currentL2Block()` reverts unless `ARB_L2_DEPLOY_BLOCK` is set.
  # Derive it from THIS chain's RPC (on Arbitrum `cast block-number` returns the
  # L2 head) BEFORE the broadcast, so the diamond can't land on-chain and then
  # abort before `addresses.json` is written. Fail loudly if the fetch fails —
  # better than a mid-run revert after a successful broadcast.
  if [ "$CHAIN_ID" = "421614" ] || [ "$CHAIN_ID" = "42161" ]; then
    ARB_L2_DEPLOY_BLOCK="$(cast block-number --rpc-url "$RPC" 2>/dev/null || true)"
    if [ -z "$ARB_L2_DEPLOY_BLOCK" ]; then
      echo "ERROR: could not fetch Arbitrum L2 block from \$RPC for ARB_L2_DEPLOY_BLOCK" >&2
      echo "       (needed because forge sim can't emulate ArbSys). Aborting before broadcast." >&2
      exit 1
    fi
    export ARB_L2_DEPLOY_BLOCK
    echo "[2·arb] ARB_L2_DEPLOY_BLOCK=$ARB_L2_DEPLOY_BLOCK (forge-sim ArbSys fallback)"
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
  node "$REPO_ROOT/packages/contracts/scripts/archive-manifest.mjs" live-begin "$RECORDS_ROOT/archive-manifest.json" "$CHAIN_SLUG" "$LIVE_PUB_TOKEN" "$$" ${begun_at:+--force} \
    || { echo "ERROR: could not mark the live publication in archive-manifest.json (another deploy on $CHAIN_SLUG may be in progress — check for a live forge child before live-begin --force)" >&2; exit 1; }
  export VAIPAKAM_LIVE_PUBLICATION_TOKEN="$LIVE_PUB_TOKEN"
  # From here on this phase sends. Going on after a stop takes over the marker
  # above, which it may only once the stopped run's processes are proven gone.
  if [ -n "${DEPLOY_LEDGER_DIR:-}" ] && [ -z "$begun_at" ]; then
    printf '%s' "$DEPLOY_RUN_STARTED_AT" > "$DEPLOY_LEDGER_DIR/contracts.begun"
    sync "$DEPLOY_LEDGER_DIR/contracts.begun"
  fi
  echo "[2] DeployDiamond.s.sol"
  forge script script/DeployDiamond.s.sol --rpc-url "$RPC" --ffi --broadcast --slow --gas-estimate-multiplier "${FORGE_GAS_MULTIPLIER:-130}"
  require_broadcast_ok DeployDiamond.s.sol

  echo
  echo "[3] DeployTimelock.s.sol"
  forge script script/DeployTimelock.s.sol --rpc-url "$RPC" --broadcast --slow --gas-estimate-multiplier "${FORGE_GAS_MULTIPLIER:-130}"
  require_broadcast_ok DeployTimelock.s.sol

  # [3a] The LaunchGate (#945): the stateless contract a Timelock launch batch
  # calls to re-check readiness inside its execution. Deterministic address,
  # no owner, no-op when already there.
  echo
  echo "[3a] DeployLaunchGate.s.sol"
  forge script script/DeployLaunchGate.s.sol --rpc-url "$RPC" --broadcast --slow --gas-estimate-multiplier "${FORGE_GAS_MULTIPLIER:-130}"
  require_broadcast_ok DeployLaunchGate.s.sol

  # [3a'] The feed registry (#2880): the Diamond's oracle prices every asset
  # but WETH through it, so it lands before the mock rig registers feeds into
  # it and before configure points the Diamond at it. Reused when recorded.
  echo
  echo "[3a'] DeployFeedRegistry.s.sol"
  forge script script/DeployFeedRegistry.s.sol --rpc-url "$RPC" --broadcast --slow --gas-estimate-multiplier "${FORGE_GAS_MULTIPLIER:-130}"
  require_broadcast_ok DeployFeedRegistry.s.sol

  # [3b] Canonical VPFI token — MUST land BEFORE DeployCrosschain. On the
  # canonical chain (Base / Base Sepolia) DeployCrosschain's canonical branch
  # reads `.vpfiToken` to wrap the existing token in the CCIP LockRelease pool;
  # nothing upstream mints it, so without this step a fresh canonical run fails
  # at [4] unless a token was hand-deployed first (#853 Codex P1). Mirror chains
  # skip it — they mint their own Burn/Mint VPFIMirrorToken inside [4]. The
  # DeployVPFIToken script itself hard-guards to canonical chain ids, so this
  # IS_CANONICAL gate is belt-and-suspenders. The mode (fresh-mint / rotate /
  # reuse) was already validated by the [1c] preflight; no FORCE injection is
  # needed. Pass $FRESH through as VPFI_TOKEN_FRESH so run()'s _resolveMode()
  # mints fresh even when the archive above DIDN'T clear a recorded `.vpfiToken`
  # — the detect-and-refuse/archive block only fires when `.diamond` is present,
  # so a pre-seeded `.vpfiToken`-only file survives a --fresh; without FRESH here
  # run() would revert AFTER Diamond+Timelock already broadcast (#857 P1). A
  # deliberate rotate/reuse is still driven by VPFI_TOKEN_FORCE_REDEPLOY /
  # VPFI_TOKEN_REUSE_ADDRESS, which run() reads directly (FRESH only relaxes the
  # mint-path no-overwrite guard; it does not touch the reuse-match).
  if [ "$IS_CANONICAL" = "1" ]; then
    echo
    echo "[3b] DeployVPFIToken.s.sol  (canonical VPFI — before crosschain)"
    VPFI_TOKEN_FRESH="$FRESH" \
      forge script script/DeployVPFIToken.s.sol --rpc-url "$RPC" --ffi --broadcast --slow --gas-estimate-multiplier "${FORGE_GAS_MULTIPLIER:-130}"
      require_broadcast_ok DeployVPFIToken.s.sol
  fi

  # DeployCrosschain.s.sol deploys the whole T-068 CCIP stack for this
  # chain in one run — CcipMessenger, the VPFI CCIP TokenPool
  # (lock/release on canonical Base, burn/mint on a mirror), the
  # VpfiPoolRateGovernor, the VaipakamRewardMessenger, and the remittance
  # contracts: the buyback and VPFI-return receivers (canonical), or the
  # mirror VPFI token, the reward-budget receiver and the VPFI-return
  # sender (mirror). It
  # selects canonical-vs-mirror from block.chainid. CCIP rate limits
  # are a TokenPool concern set via the governor in the lane-wiring
  # phase — there is no per-adapter setRateLimits step any more.
  echo
  echo "[4] DeployCrosschain.s.sol  (CCIP cross-chain stack)"
  forge script script/DeployCrosschain.s.sol --rpc-url "$RPC" --ffi --broadcast --slow --gas-estimate-multiplier "${FORGE_GAS_MULTIPLIER:-130}"
  require_broadcast_ok DeployCrosschain.s.sol

  # ── Master-flag flip (testnet ergonomics) ───────────────────────
  # The matching kill switch (`partialFillEnabled`) defaults `false`
  # on every fresh deploy; ranged offers need no flag (always on, the
  # range master flags were retired in #2812). Mainnet keeps the
  # matcher dormant — deploy-mainnet.sh does NOT call this block. On
  # testnet, the PositiveFlows / PartialFlows scenarios assume it is ON
  # (Anvil's BootstrapAnvil flips it; testnet deploy-chain.sh flips it
  # at step [5b]). Flipping here mirrors that ergonomic.
  # Idempotent: setPartialFillEnabled(true) on an already-true flag is
  # a successful no-op state write.
  echo
  echo "[5b] Master-flag flip (testnet ergonomics)"
  DIAMOND_FOR_FLAGS=$(jq -r '.diamond // empty' "$DEPLOY_DIR/addresses.json" 2>/dev/null || echo "")
  if [ -z "$DIAMOND_FOR_FLAGS" ]; then
    echo "    (no diamond address yet — skipping master-flag flip)"
  elif ! vk_role_address ADMIN >/dev/null 2>&1; then
    echo "    (no ADMIN signer — skipping master-flag flip)"
  else
    # Ranged offers need no flag (always on, #2812); the matcher is the one switch.
    for fn in setPartialFillEnabled; do
      echo "  cast send $fn(true) on $DIAMOND_FOR_FLAGS"
      # A send that fails stops the phase: later contracts take their
      # addresses from this wallet's transaction count.
      vk_cast_send ADMIN "$DIAMOND_FOR_FLAGS" "$fn(bool)" true --rpc-url "$RPC" >/dev/null \
        || { echo "ERROR: $fn(true) was not sent on $CHAIN_SLUG" >&2; exit 1; }
    done
    echo "  Final partial-fill flag: $(cast call $DIAMOND_FOR_FLAGS 'getPartialFillEnabled()(bool)' --rpc-url $RPC | tr '\n' ' ')"
    # #4129 — DeployDiamond step 5h switches flash lending on where its
    # launch list row is `on` (every network, owner decision 2026-12-02).
    # Read it back here; the daily launch check compares it.
    echo "  Final flash lending switch: $(cast call $DIAMOND_FOR_FLAGS 'getFlashLendingConfig()(bool,uint16,uint16,uint8)' --rpc-url $RPC | sed -n 1p)"
  fi

  # ── Indexer cursor: the indexer owns it ─────────────────────────
  # A fresh Diamond is a new indexer EPOCH (apps/indexer/src/
  # deploymentEpoch.ts): the first pass that sees the bundle's new Diamond
  # resets the chain's rows and restarts its cursor from the deploy block.
  # No deploy script seeds the cursor. The safe-head seed helper that used
  # to sit in this file is gone (#2763): a seed skips every event between
  # the deploy and the seed, and on 2026-05-11 it orphaned 8 offers and 14
  # loans (docs/ReleaseNotes/ReleaseNotes-2026-05-11.md).

  # #3824 — the chain's "not installed" declaration, from the launch list
  # and the live chain together (read-only; refuses a chain that disagrees).
  echo
  echo "[4z] RecordLaunchList.s.sol  (the chain's not-installed declaration)"
  record_launch_list "$RPC" || exit 1

  echo
  echo "✓ contracts phase done."
  snapshot_addresses "post-contracts"
  # FreshDeployHardeningPlan lesson 3 — the records a --fresh run saved
  # (keeper wallet, standalone sanctions contracts) go into the new artifact
  # before it is recorded as published below.
  merge_carry_forward_records "$DEPLOY_DIR"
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

  # HEAD can MOVE during a long deploy: an operator committing mid-run
  # would otherwise leave the late stamp naming a NEW commit while the
  # bytecode came from the old one.
  if [ "$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo '?')" \
       != "$TREE_COMMIT_AT_START" ]; then
    TREE_DIRTY_AT_START=" (dirty)"
  fi
  # And the SOURCE re-check the comment above promises (Codex #2070 r11 P1;
  # the source-tree half of #1502). Until then only HEAD movement was
  # checked here, so a worktree edit made after the opening snapshot stamped
  # clean. Placed after the last source-consuming step; a rehearsal only
  # RECORDS — the (dirty) marker is acceptable on testnet, a lie is not.
  if source_tree_dirty_now; then
    TREE_DIRTY_AT_START=" (dirty)"
    echo "WARNING: tracked source modified (uncommitted) during this deploy — stamping (dirty)." >&2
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

  # Mainnet-parity rehearsal — same Admin-EOA-took-ownership
  # timestamp write as mainnet. The 48h handover-deadline check
  # at `phase_handover` is WARN-only on testnet (mainnet HARD-FAILS).
  # Rehearsals legitimately drag past 48h when iterating; the warn
  # still trains the operator's awareness of the deadline without
  # blocking testnet progress.
  date +"%s" > "$MARKERS_DIR/handover-deadline-start.ts"
  date +"%Y-%m-%dT%H:%M:%S%z" > "$MARKERS_DIR/handover-deadline-start.iso"
  echo "  ✓ Handover deadline clock started (testnet rehearsal):"
  echo "    Admin EOA owns the Diamond as of $(cat "$MARKERS_DIR/handover-deadline-start.iso")"
  echo "    Mainnet WOULD enforce a 48h deadline; testnet WARNS only."

  echo
  echo "Next:"
  echo "  1. --phase abi-sync   (sync the freshly-written addresses.json)"
  echo "  2. --phase ccip-wire   (after EVERY chain's contracts phase lands)"
  echo "  3. --phase verify   (sentinel reads + facet count + rate-limit check)"
  echo "  4. Role rotation ceremony per DeploymentRunbook §6"
}

# ── Phase: ccip-wire ──────────────────────────────────────────────────
# Cross-chain CCIP wiring — chain selectors, remote messengers, the
# vpfi-reward / vpfi-buyback / vpfi-reward-budget / vpfi-return channel
# peers, the TokenPool lanes + rate
# limits, and the TokenAdminRegistry CCT registration.
# `ConfigureCcip.s.sol` reads EVERY chain's addresses.json, so run this
# phase only after the `contracts` phase has landed on every chain in
# the topology. Run it once per chain, in any order (#1568 C2: the
# repatriation lane-capacity bounds read each chain's own pool limiter
# LIVE, so no per-lane ceilings are derived or ordered here — the only
# repatriation wiring is setRepatriationTokenAdminRegistry).
#
# CCIP has no per-chain DVN policy — Chainlink operates a uniform
# committing DON + executing DON + an independent Risk Management
# Network for every integrator (per CLAUDE.md "Cross-Chain Security
# Policy"), so the old --confirm-dvn-policy-reviewed gate is gone.

phase_ccip_wire() {
  _preflight_gate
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

  CCIP_LANE_CHAIN_IDS=421614   # on Base Sepolia (the hub) — the active mirror(s)
  CCIP_LANE_CHAIN_IDS=84532             # on a mirror (hub-spoke)

Every listed chain must already have had its \`contracts\` phase land —
ConfigureCcip reads each chain's deployments/<slug>/addresses.json to
resolve lane + channel peers. It also needs CCIP_TOKEN_ADMIN_REGISTRY
and CCIP_REGISTRY_MODULE_OWNER_CUSTOM (resolved per-slug from the settings file).
EOF
    exit 1
  fi

  # #855 — CCIP_GUARDIAN is REQUIRED for ccip-wire. ConfigureCcip._setGuardians
  # SKIPS silently when it's unset, leaving every GuardianPausable cross-chain
  # contract (CcipMessenger / RewardMessenger / mirror VPFI / canonical VPFI, #937) with NO guardian.
  # Setting a guardian is owner-only, so once handover moves ownership to the
  # timelock the fast Pauser-Safe pause lever (pause-all-chains.sh) can no longer
  # freeze those contracts during an incident — it MUST be wired now, while ADMIN
  # still owns them. The guardian is a single global address (the incident
  # guardian, typically the Pauser Safe), the same on every chain.
  if [ -z "${CCIP_GUARDIAN:-}" ] || [ "${CCIP_GUARDIAN:-}" = "0x0000000000000000000000000000000000000000" ]; then
    cat >&2 <<EOF
Refusing --phase ccip-wire: CCIP_GUARDIAN unset (or zero) in the settings file.

ConfigureCcip wires the incident guardian onto every GuardianPausable
cross-chain contract. Left unset they get NO guardian, and after handover
only the governance timelock can pause them — defeating pause-all-chains.sh's
fast containment path. Set CCIP_GUARDIAN to the incident guardian address
(typically the Pauser Safe) before running ccip-wire.
EOF
    exit 1
  fi

  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-testnet.sh — ccip-wire  ($CHAIN_SLUG)"
  echo "═══════════════════════════════════════════════════════════════"
  forge script script/ConfigureCcip.s.sol --rpc-url "$RPC" --broadcast --slow --gas-estimate-multiplier "${FORGE_GAS_MULTIPLIER:-130}"
  require_broadcast_ok ConfigureCcip.s.sol
  mark_phase_done "ccip-wire"
}

# ── Phase: swap-adapters ──────────────────────────────────────────────

phase_swap_adapters() {
  _preflight_gate
  # Two adapter families feed the Diamond's swap-adapter failover chain:
  #   • Aggregator adapters (0x + 1inch) via DeploySwapAdapters — need
  #     INITIAL_SETTLERS + an 0x/1inch backend (all mainnets + most testnets).
  #   • An on-chain DEX adapter (UniV3Adapter → Uniswap/PancakeSwap V3) via
  #     DeployUniV3Adapter — needs a <CHAIN>_UNISWAP_V3_ROUTER. REQUIRED on
  #     chains with NO 0x backend (BNB testnet: 0x covers BNB mainnet 56, not
  #     97), where it's the sole liquidation route (registered at index 0, which
  #     the keeper + ConfigureOracle's no-0x check both expect).
  # Run whichever are configured; refuse only if NEITHER is (the chain would
  # have no liquidation route, and ConfigureOracle would then hard-fail).
  local _univ3_router_var="${CCIP_SLUG}_UNISWAP_V3_ROUTER"
  local _univ3_router="${!_univ3_router_var:-}"
  # #862: on a no-0x-backend chain (BNB testnet 97) the on-chain DEX adapter is
  # the SOLE liquidation route — 0x/1inch have no backend, and ConfigureOracle
  # now only WARNS on a missing adapter, so the shell must be the guarantor.
  # Hard-require the router; a stale INITIAL_SETTLERS in a shared .env must NOT
  # be allowed to satisfy the "at least one source" gate below and leave the
  # chain with no route (aggregators get skipped on 97 further down).
  if [ "$CHAIN_ID" = "97" ] && [ -z "$_univ3_router" ]; then
    echo "Refusing --phase swap-adapters on no-0x chain $CHAIN_SLUG ($CHAIN_ID): ${_univ3_router_var} is REQUIRED. The on-chain UniV3/PancakeSwap adapter is the only liquidation route here (0x/1inch have no testnet backend); 0x/1inch aggregators are skipped on this chain even if INITIAL_SETTLERS is set." >&2
    exit 1
  fi
  if [ -z "${INITIAL_SETTLERS:-}" ] && [ -z "$_univ3_router" ]; then
    cat >&2 <<EOF
Refusing --phase swap-adapters: no swap adapter would be registered.

This phase registers the Diamond's liquidation-swap adapters. Set at least one:

  • INITIAL_SETTLERS  — deploys the 0x + 1inch aggregator adapters
    (DeploySwapAdapters.s.sol). The 0x adapter needs a seed Settler allowlist
    (rotates per 0x release); pull current Settlers via the 0x deployer's
    ownerOf(...) at 0x00000000000004533Fe15556B1E086BB1A72cEae, or transaction.to
    from a fresh https://api.0x.org/swap/allowance-holder/quote call.
      Optional: ALLOWANCE_HOLDER_OVERRIDE (default 0x…2734; Mantle 0x…9562),
                ONEINCH_ROUTER_OVERRIDE   (default 0x…2A65).

  • ${_univ3_router_var}  — deploys the on-chain UniV3/PancakeSwap V3 adapter
    (DeployUniV3Adapter.s.sol). REQUIRED on chains with no 0x backend (e.g. BNB
    testnet); set it to the chain's UniV3-style SwapRouter.

  INITIAL_SETTLERS=0xSettlerA,... ${_univ3_router_var}=0xRouter \\
    bash contracts/script/deploy-testnet.sh $CHAIN_SLUG --phase swap-adapters
EOF
    exit 1
  fi

  # NOTE: no whole-phase refuse here. The two adapter families are guarded
  # INDEPENDENTLY below so the phase is safe to re-run (e.g. to add the UniV3
  # adapter after the aggregators already landed) without doubling anything:
  # DeploySwapAdapters is NOT idempotent (it appends a fresh 0x+1inch pair each
  # run) so it's gated by its own marker; DeployUniV3Adapter IS idempotent (it
  # no-ops / fails-loud on a router mismatch) so it runs freely.
  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-testnet.sh — swap-adapters  ($CHAIN_SLUG)"
  echo "═══════════════════════════════════════════════════════════════"
  echo "  INITIAL_SETTLERS:           ${INITIAL_SETTLERS:-(unset — skipping 0x/1inch adapters)}"
  echo "  ${_univ3_router_var}: ${_univ3_router:-(unset — skipping UniV3 adapter)}"
  echo
  # Aggregator adapters FIRST so their indices are stable (0x=0, 1inch=1) and
  # the UniV3 adapter appends after (=2) — matching the keeper's per-chain map.
  # On a no-aggregator chain (only the router set) the UniV3 adapter lands at
  # index 0, which the keeper's no-0x config + ConfigureOracle both require.
  if [ -n "${INITIAL_SETTLERS:-}" ]; then
    if [ "$CHAIN_ID" = "97" ]; then
      # #862: never register 0x/1inch on a known no-0x-backend chain even if a
      # stale INITIAL_SETTLERS is left in the shared .env — they'd be useless AND
      # would push the UniV3 adapter off index 0 (the keeper + ConfigureOracle
      # expect UniV3 at index 0 on no-0x chains).
      echo "  [aggregators] SKIP on no-0x chain $CHAIN_SLUG ($CHAIN_ID) — 0x has no testnet backend here; ignoring INITIAL_SETTLERS. Liquidations route via the UniV3 adapter only."
    elif [ -f "$MARKERS_DIR/swap-adapters-aggregators.done" ]; then
      # #862: only the AGGREGATOR-specific marker proves DeploySwapAdapters ran.
      # (An earlier revision also honoured the old combined phase-swap-adapters.done
      # marker, but Codex correctly flagged that as ambiguous — that marker was
      # written even when INITIAL_SETTLERS was empty and only UniV3 landed, so
      # trusting it would skip 0x/1inch forever on a later rerun. Pre-live testnets
      # deploy fresh, so there's no real in-progress pre-split deploy to migrate.)
      echo "  [aggregators] 0x/1inch already registered ($MARKERS_DIR/swap-adapters-aggregators.done) — skipping to avoid a duplicate pair."
    else
      forge script script/DeploySwapAdapters.s.sol --rpc-url "$RPC" --broadcast --slow --gas-estimate-multiplier "${FORGE_GAS_MULTIPLIER:-130}"
      require_broadcast_ok DeploySwapAdapters.s.sol
      date +"%Y-%m-%dT%H:%M:%S%z" > "$MARKERS_DIR/swap-adapters-aggregators.done"
    fi
  fi
  if [ -n "$_univ3_router" ]; then
    forge script script/DeployUniV3Adapter.s.sol --rpc-url "$RPC" --broadcast --slow --gas-estimate-multiplier "${FORGE_GAS_MULTIPLIER:-130}"
    require_broadcast_ok DeployUniV3Adapter.s.sol
  fi
  mark_phase_done "swap-adapters"
}

# ── testnet-mocks (#2548) ─────────────────────────────────────────────
# The faucet mock rig (DeployTestnetMocks.s.sol): the faucet's tokens and
# NFTs, their oracle wiring, and a registered MockSwapAdapter. On a testnet
# with no usable on-chain swap venue (Base and Arbitrum Sepolia have neither
# a 0x Settler/AllowanceHolder pair on Base nor a v1 SwapRouter on either)
# the rig's adapter is the liquidation route `configure` requires.
#
# Ordering: run it BEFORE `configure`. ConfigureOracle adopts the rig's
# recorded oracle wiring (feed registry, factory, ETH/USD feed, WETH),
# proven against the chain, so the two no longer overwrite each other and
# one pass is enough. (Before #2548 configure set the chain's real feeds
# over the rig and the mock script had to run a second time.)
#
# A completed run is not repeated: a second pass deploys a fresh rig and
# orphans the first one's faucet balances. Re-running deliberately means
# removing the phase marker and passing the FAUCET_* reuse variables.
phase_testnet_mocks() {
  _preflight_gate
  if phase_already_done "testnet-mocks"; then
    echo "testnet-mocks already ran on $CHAIN_SLUG ($MARKERS_DIR/phase-testnet-mocks.done)."
    echo "  A second pass deploys a NEW rig. To re-run on purpose, remove that marker and"
    echo "  export the FAUCET_* reuse variables for the assets to keep (see DeployTestnetMocks.s.sol)."
    return 0
  fi
  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-testnet.sh — testnet-mocks  ($CHAIN_SLUG)"
  echo "═══════════════════════════════════════════════════════════════"
  snapshot_addresses "pre-testnet-mocks"
  forge script script/DeployTestnetMocks.s.sol --rpc-url "$RPC" --broadcast --slow --gas-estimate-multiplier "${FORGE_GAS_MULTIPLIER:-130}"
  require_broadcast_ok DeployTestnetMocks.s.sol
  mark_phase_done "testnet-mocks"
  echo "  ✓ mock rig recorded under .testnetMocks — run --phase configure next"
}

# ── Phase: configure ──────────────────────────────────────────────────
# Same shape as deploy-mainnet.sh's configure phase — composes the
# Diamond-side configure scripts via DiamondConfigSpell.s.sol.
# #884: ConfigureVPFIBuy is not among them at launch — the peg stays
# unset unless --configure-vpfi-peg is passed for this run.
# Practising the spell on testnet exercises the same operator-action
# count + the same ADMIN signer surface as mainnet day.

phase_configure() {
  _preflight_gate
  if phase_already_done "configure"; then
    cat >&2 <<EOF
Refusing --phase configure: marker file exists at
  $MARKERS_DIR/phase-configure.done
The four configures already landed for $CHAIN_SLUG. Re-running would
re-broadcast every set*-call against the Diamond. If a re-run is
genuinely needed, remove the marker manually:
  rm $MARKERS_DIR/phase-configure.done
then re-run.
EOF
    exit 1
  fi

  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-testnet.sh — configure  ($CHAIN_SLUG)"
  echo "═══════════════════════════════════════════════════════════════"

  # ConfigureRewardReporter (one of the scripts the spell composes)
  # needs BASE_CHAIN_ID — the EVM chain id of canonical Base, the
  # reward flow's hub. Derive it here so the .env needs no per-chain
  # entry: on a canonical chain it is this chain; on a mirror it is
  # the canonical testnet (Base Sepolia, 84532).
  if [ "$IS_CANONICAL" = "1" ]; then
    export BASE_CHAIN_ID="$CHAIN_ID"
  else
    export BASE_CHAIN_ID=84532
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
  # Without the reset, chain B would inherit chain A's exported value if
  # chain B's addresses.json happens to be missing both keys — pointing
  # at the wrong-chain messenger silently.
  # Flagged in the second-round external review of PR #272.
  #
  # BOTH names are cleared. `REWARD_MESSENGER_PROXY` is the current one
  # and takes priority in ConfigureRewardReporter; clearing only the
  # legacy name would let a value the operator left in .env outrank the
  # artifact we resolve here and trip the mismatch check.
  unset REWARD_MESSENGER_PROXY
  unset REWARD_OAPP_PROXY
  REWARD_MSGR=$(jq -r '.rewardMessenger // empty' "$DEPLOY_DIR/addresses.json" 2>/dev/null || echo "")
  if [ -z "$REWARD_MSGR" ]; then
    REWARD_MSGR=$(jq -r '.rewardOApp // empty' "$DEPLOY_DIR/addresses.json" 2>/dev/null || echo "")
  fi
  if [ -n "$REWARD_MSGR" ]; then
    export REWARD_MESSENGER_PROXY="$REWARD_MSGR"
  fi
  # If both keys missed, the override stays unset; ConfigureRewardReporter
  # then falls through to `Deployments.readRewardMessenger()` which has
  # its own library-level fallback (and reverts loudly if it also misses).

  # #857 — a full testnet deploy ALWAYS configures VPFI (there is no
  # `--skip-vpfi` here). Force SKIP_VPFI=0 for the spell so a stale
  # SKIP_VPFI=1 left in the shared .env / a prior --skip-vpfi run can't
  # silently skip ConfigureVPFIToken/RewardReporter/VPFIBuy while the
  # configure phase still reports success.
  # #884 — force CONFIGURE_VPFI_PEG=0 for the same shared-.env reason
  # SKIP_VPFI is forced above. The peg changes the PRODUCT (it moves the
  # lender hold discount from direct reduction to VPFI-payment-authoritative),
  # so a stale CONFIGURE_VPFI_PEG=1 left over from another deploy must never
  # price VPFI on this one. Opting in is per-run and explicit, via
  # --configure-vpfi-peg.
  SKIP_VPFI=0 CONFIGURE_VPFI_PEG="${CONFIGURE_VPFI_PEG_OPT:-0}" \
    forge script script/DiamondConfigSpell.s.sol \
    --rpc-url "$RPC" --broadcast --slow
  require_broadcast_ok DiamondConfigSpell.s.sol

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

  # #946 — the sanctions screen is part of configuring a chain, not an
  # operator's memory. Until it is set every wallet reads as unsanctioned;
  # on a testnet the screen is the admin's TestnetSanctionsOverlay (#2439),
  # kept when the Diamond already screens against a fit one. `--phase launch`
  # refuses to unpause a Diamond without it.
  forge script script/ConfigureSanctionsOracle.s.sol \
    --rpc-url "$RPC" --broadcast --slow
  require_broadcast_ok ConfigureSanctionsOracle.s.sol

  # #3337 — every feature is on for testnets (owner, 2026-11-22), and the
  # rate links need a series per asset: the rate reference is born with none.
  # ConfigureRateReference gives each liquid mock lending asset four mock
  # sources, a series and the standard cap / floor levels; it is idempotent.
  # It needs the faucet rig, so it is skipped (and said so) without one.
  if [ -n "$(jq -r '.testnetMocks.liquidToken2 // empty' "$DEPLOY_DIR/addresses.json" 2>/dev/null)" ]; then
    forge script script/ConfigureRateReference.s.sol \
      --rpc-url "$RPC" --broadcast --slow
    require_broadcast_ok ConfigureRateReference.s.sol
  else
    echo "  · ConfigureRateReference skipped: no testnet mock rig on $CHAIN_SLUG (run --phase testnet-mocks first, then re-run it by hand)"
  fi

  mark_phase_done "configure"
}

# ── Phase: handover ───────────────────────────────────────────────────
# Same shape as deploy-mainnet.sh's handover phase (see Handover.s.sol
# for the full rationale). Practising it on testnet under the same
# confirm-flag friction is the whole point of the rehearsal: any
# misconfig in EMERGENCY_REVOKER_ADDRESS / PAUSER_ADDRESS / Timelock
# gets caught here, where the only cost is faucet ETH.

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

  # 48h handover-deadline check — WARN-only on testnet (mainnet
  # HARD-FAILS). Logs to .markers/ regardless so the rehearsal
  # records what would have happened on mainnet.
  if [ -f "$MARKERS_DIR/handover-deadline-start.ts" ]; then
    DEADLINE_START=$(cat "$MARKERS_DIR/handover-deadline-start.ts")
    NOW_TS=$(date +"%s")
    ELAPSED=$((NOW_TS - DEADLINE_START))
    DEADLINE_SECS=$((48 * 3600))
    if [ "$ELAPSED" -gt "$DEADLINE_SECS" ]; then
      ELAPSED_HOURS=$((ELAPSED / 3600))
      echo "  ⚠ Admin EOA → Multisig handover deadline EXCEEDED on testnet"
      echo "    Elapsed: ${ELAPSED_HOURS}h since the deadline clock started."
      echo "    Mainnet would HARD-FAIL here — testnet WARNS only."
      if [ "$CONFIRM_DEADLINE_RESET" = "1" ]; then
        echo "  ✓ --reset-handover-deadline acknowledged — proceeding."
        date +"%Y-%m-%dT%H:%M:%S%z elapsed=${ELAPSED_HOURS}h reset=ack" \
          >> "$MARKERS_DIR/handover-deadline.log"
      else
        echo "    Rehearsal tip: pass --reset-handover-deadline here too"
        echo "    so the mainnet day muscle memory is built."
        date +"%Y-%m-%dT%H:%M:%S%z elapsed=${ELAPSED_HOURS}h reset=missing" \
          >> "$MARKERS_DIR/handover-deadline.log"
      fi
    else
      ELAPSED_HOURS=$((ELAPSED / 3600))
      echo "  ✓ Handover deadline OK (testnet): ${ELAPSED_HOURS}h elapsed of 48h budget"
    fi
  fi

  # ── Multisig-bytecode preflight ─────────────────────────────────
  # Refuse if any of the three Safe addresses (DEFAULT_ADMIN,
  # PAUSER, TIMELOCK_PROPOSER) has no contract code on this chain.
  # Granting a Diamond role to an EOA-shaped address that has no
  # Safe behind it permanently bricks that role: the only entity
  # that can call as that address is the Safe at that address, and
  # it doesn't exist. Combined with ADMIN's renounce step that
  # follows, the role surface becomes inaccessible.
  #
  # Safe support gap: as of 2026-05-10 Safe's testnet UI supports
  # Ethereum Sepolia + Base Sepolia but NOT Arbitrum Sepolia. A
  # handover on Arb Sepolia (without first deploying the Safe
  # singletons there via the SDK to the same deterministic CREATE2
  # address) would land roles on dead addresses. This gate catches
  # that out of the box.
  local missing=()
  for label in EMERGENCY_REVOKER_ADDRESS PAUSER_ADDRESS TIMELOCK_PROPOSER; do
    local addr="${!label:-}"
    if [ -z "$addr" ]; then
      missing+=("$label (env var unset)")
      continue
    fi
    # cast code returns "0x" for EOAs / addresses without bytecode.
    local code
    code=$(cast code "$addr" --rpc-url "$RPC" 2>/dev/null || echo "")
    if [ -z "$code" ] || [ "$code" = "0x" ]; then
      missing+=("$label=$addr (no contract on $CHAIN_SLUG)")
    fi
  done
  if [ ${#missing[@]} -gt 0 ]; then
    cat >&2 <<EOF
Refusing --phase handover: multi-sig bytecode preflight failed.

The following multi-sig addresses do NOT have a deployed Safe (or
any contract) on $CHAIN_SLUG:

$(for m in "${missing[@]}"; do echo "  - $m"; done)

Granting a Diamond role to an address with no contract behind it
permanently bricks that role — the only entity that can sign as
that address is the Safe at that address, and it doesn't exist.
ADMIN's renounce step at the end of handover would then make the
role surface inaccessible.

Recovery options:
  1. Deploy the Safe singletons to the same deterministic CREATE2
     address on $CHAIN_SLUG via the Safe SDK (works even on chains
     where Safe's UI doesn't expose support — Safe contracts are
     chain-agnostic).
  2. Choose a different recipient for that role on this chain
     (e.g. a chain-local custom multisig). Update .env's *_ADDRESS
     for that role to the new recipient and re-run.
  3. Skip --phase handover on this chain. The Diamond stays under
     ADMIN's ownership; rotation can happen later.

If option 3, the abi-sync + cf-* + verify phases can still run
post-deploy. Operator-side note: the Diamond on this chain is NOT
production-ready until the multi-sig governance topology is wired.
EOF
    exit 1
  fi

  if phase_already_done "handover"; then
    cat >&2 <<EOF
Refusing --phase handover: marker file exists at
  $MARKERS_DIR/phase-handover.done
indicating roles + ownership were already rotated. If the marker
is stale (script aborted mid-flight), inspect addresses.json +
on-chain state, then either remove the marker manually or run a
corrective script.
EOF
    exit 1
  fi

  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-testnet.sh — handover  ($CHAIN_SLUG)"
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
  echo "       bash contracts/script/deploy-testnet.sh $CHAIN_SLUG --phase handover-gate"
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
  echo "deploy-testnet.sh — handover-gate  ($CHAIN_SLUG)"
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
# The first unpause (#945). DeployDiamond leaves the Diamond paused; this
# phase reads every LibLaunchReadiness requirement off the chain (treasury,
# sanctions oracle, price feed, an enabled swap route, CCIP lanes) and
# refuses while any is NOT MET. One the chain cannot answer is printed as
# NOT CHECKED. The admin key then unpauses; after a rehearsal handover the
# Timelock holds UNPAUSER_ROLE and the phase prints its gated call instead
# (AdminFacet.launch, which calls LaunchGate.assertReady itself), which
# needs every check met, the admin key to hold no role and the role epoch
# the handover gate proved. The CCIP checks read the
# VPFI pool from CCIP_TOKEN_ADMIN_REGISTRY and compare it with the
# artifact's vpfiTokenPool, and its lanes with CCIP_LANE_CHAIN_IDS
# (resolved per chain, as ccip-wire does): exactly that set. An
# already-unpaused Diamond is recorded only while no answered check is NOT
# MET; Launch.s.sol refuses otherwise.
phase_launch() {
  _assert_rpc_chain
  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-testnet.sh — launch  ($CHAIN_SLUG)"
  echo "═══════════════════════════════════════════════════════════════"

  # The launch declares the lane set the VPFI pool must carry EXACTLY
  # (Codex #2686 r7): the same per-chain list the ccip-wire phase wired.
  resolve_ccip_lane_chain_ids "$CCIP_SLUG" || exit 1

  # After a rehearsal handover the Timelock call is bound to what the
  # handover gate proved (the role epoch and the Timelock's call count),
  # when that phase ran here; without it the proposal binds the live values
  # and says so (a production one refuses). A malformed record refuses.
  local proof_rc=0
  load_handover_proof "$MARKERS_DIR" || proof_rc=$?
  [ "$proof_rc" -eq 2 ] && exit 1

  CHAIN_SLUG="$CHAIN_SLUG" forge script script/Launch.s.sol \
    --rpc-url "$RPC" --broadcast --slow

  # Recorded by Launch.requireLaunched(), the same evidence rule a re-run
  # applies (unpaused, and no answered check NOT MET), not by the pause bit
  # alone.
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
    echo "launch: the Diamond is still paused - the Timelock proposal printed above must be scheduled and executed. Re-run --phase launch afterwards to record it."
  fi
}

# ── Phase: abi-sync ───────────────────────────────────────────────────

phase_abi_sync() {
  echo "═══════════════════════════════════════════════════════════════"
  echo "deploy-testnet.sh — abi-sync"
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
  # of the package, and publishes nothing outside it: the rehearsal's own
  # indexer, keeper and app read that copy.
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
  # for chains its target system can't name. Practising this auto-export step on testnet is part of the
  # "no surprises on mainnet" rehearsal.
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
  echo "deploy-testnet.sh — cf-app"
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
  echo "deploy-testnet.sh — cf-www"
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
  echo "deploy-testnet.sh — cf-keeper"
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
  echo "deploy-testnet.sh — cf-indexer"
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
  # The retired Diamonds the committed archive manifest records are SEEDED by
  # the applier between the migration apply and the publish — before the new
  # code can run, so its first pass finds the retired Diamond and resets the
  # chain rather than adopting the new one blind (#1566, Codex #2545 r3/r6).
  ( cd "$INDEXER_DIR" && pnpm run deploy )

  check_chain_rpc_secret "$INDEXER_DIR" "vaipakam-indexer" "$CHAIN_SLUG" "$CHAIN_ID" || exit 1

  # [d] Fresh-deploy D1 hygiene — automated so operators don't hand-run it.
  # After a `--fresh` contract redeploy the Diamond changed; the indexer
  # notices on its first pass under the NEW bundle (deploymentEpoch.ts) and
  # resets this chain's chain-scoped rows itself, cursor included, so the
  # scan reseeds from the new deployBlock. Nothing to delete here (#1566).
  if [ "$FRESH" = "1" ]; then
    echo
    echo "[d] --fresh: the indexer resets this chain's rows itself on its first pass under the new bundle"
    echo "    (deploymentEpoch.ts — confirm with GET /health/ingest: the chain's deployment must name the NEW Diamond)"
  fi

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
  echo "deploy-testnet.sh — cf-agent"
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
  echo "deploy-testnet.sh — verify  ($CHAIN_SLUG)"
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
  # "Cross-Chain Security Policy" gate. Verify the wiring is in place:
  # the governor must be the pool's rateLimitAdmin, and at least one
  # CCIP lane must be configured (per-lane limits cannot exist without
  # a lane). A missing or wrong wiring means `--phase ccip-wire` has
  # not run — fail-hard and refuse to mark verify done.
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
  resolve_ccip_lane_chain_ids "$CCIP_SLUG" || exit 1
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

# ── Phase: pause-rehearsal (testnet-only) ─────────────────────────────
# sub-5-minute simultaneous-pause drill. Reads
# addresses.json on this chain, picks out every Vaipakam-controlled
# contract that exposes `pause()` (Diamond + every LZ OApp/OFT), and
# either prints calldata for the operator's Pauser Safe to sign, or
# reads paused() across all of them to verify the drill landed in
# under 5 minutes, or prints the inverse calldata for the rehearsal
# cleanup.
#
# This is intentionally a "print + read" surface, not "broadcast":
#   - The Pauser Safe is the on-chain authority. The script never has
#     a private key for it; it just supplies the calldata.
#   - Practising the calldata-paste path on testnet is exactly what
#     the operator will do on mainnet during a real incident.
#
# Contracts pauseable on this chain (resolved from addresses.json):
#   - diamond            (Diamond — PausableFacet.pause())
#   - ccipMessenger      (CCIP adapter — GuardianPausable, both paths)
#   - rewardMessenger    (VaipakamRewardMessenger — GuardianPausable)
# (#687-A removed the VPFI fixed-rate buy receiver/adapter — no longer a
#  pause target on any chain.)
# The VPFI CCIP TokenPool carries no pause — its blast radius is bounded
# by the per-lane CCIP rate limits + the Risk Management Network.
#
# Sentinel file (records drill start time):
#   $DEPLOY_DIR/.markers/pause-rehearsal-$slug-started.epoch

phase_pause_rehearsal() {
  if [ ! -f "$DEPLOY_DIR/addresses.json" ]; then
    echo "Error: $DEPLOY_DIR/addresses.json not found — was --phase contracts run?" >&2
    exit 1
  fi

  # Discover pauseable contracts by intersecting addresses.json keys
  # with the known-pauseable set. Skip null / missing entries cleanly
  # so canonical chains skip the mirror keys and vice versa.
  local PAUSE_TARGETS=()
  # #776 — the mirror rewardRemittanceReceiver is GuardianPausable; include it
  # so the rehearsal exercises the same pause surface production uses (missing
  # keys are skipped by the `// empty` filter below, so Base is unaffected).
  # #1568 C2 (Codex #1618 r3) — likewise the vpfi-return channel endpoints
  # (VpfiReturnSender on mirrors / VpfiReturnReceiver on Base): the rehearsal
  # must exercise the same endpoint-local pause the production sweep now
  # verifies, or a rehearsal "all paused" proves less than production needs.
  for KEY in diamond ccipMessenger rewardMessenger rewardRemittanceReceiver \
             vpfiReturnSender vpfiReturnReceiver; do
    local ADDR=$(jq -r --arg k "$KEY" '.[$k] // empty' "$DEPLOY_DIR/addresses.json" 2>/dev/null)
    # Legacy fallback: pre-PR #272 artifacts stored the reward messenger
    # under the LayerZero-era key `rewardOApp`. Same pattern as
    # `pause-all-chains.sh`. Without this, the pause rehearsal
    # SILENTLY omits the messenger on legacy artifacts — the very
    # contract the 5-minute containment path depends on.
    if [ "$KEY" = "rewardMessenger" ] && { [ -z "$ADDR" ] || [ "$ADDR" = "null" ]; }; then
      ADDR=$(jq -r '.rewardOApp // empty' "$DEPLOY_DIR/addresses.json" 2>/dev/null)
    fi
    if [ -n "$ADDR" ] && [ "$ADDR" != "null" ]; then
      PAUSE_TARGETS+=("$KEY:$ADDR")
    fi
  done

  if [ ${#PAUSE_TARGETS[@]} -eq 0 ]; then
    echo "Error: no pauseable contracts found in $DEPLOY_DIR/addresses.json." >&2
    echo "       Run --phase contracts first."
    exit 1
  fi

  local SENTINEL="$MARKERS_DIR/pause-rehearsal-$CHAIN_SLUG-started.epoch"
  local PAUSE_BUDGET_S=300   # 5-minute hard budget (cross-chain incident post-mortem)

  case "$PAUSE_MODE" in
    calldata)
      echo "═══════════════════════════════════════════════════════════════"
      echo "deploy-testnet.sh — pause-rehearsal  ($CHAIN_SLUG / $CHAIN_ID)"
      echo "  THIS IS A DRILL. Practising the Pauser-Safe sign path."
      echo "  Hard budget: ${PAUSE_BUDGET_S}s wall-clock from this banner"
      echo "  to all contracts paused on this chain."
      echo "═══════════════════════════════════════════════════════════════"
      echo
      # `pause()` selector = 0x8456cb59 (keccak256("pause()") truncated).
      # No args, so calldata is the bare 4-byte selector.
      local PAUSE_SELECTOR
      PAUSE_SELECTOR=$(cast sig 'pause()' 2>/dev/null || echo "0x8456cb59")
      echo "Sign these via Pauser Safe (UI → New Transaction → Contract Interaction):"
      echo
      printf "  %-22s %s\n" "Contract" "to / data"
      printf "  %-22s %s\n" "----------------------" "-------------------------------------------"
      for ENTRY in "${PAUSE_TARGETS[@]}"; do
        local KEY="${ENTRY%%:*}"
        local ADDR="${ENTRY#*:}"
        printf "  %-22s to=%s\n" "$KEY" "$ADDR"
        printf "  %-22s data=%s\n" "" "$PAUSE_SELECTOR"
        echo
      done
      date +%s > "$SENTINEL"
      echo "Drill started at $(date -d "@$(cat "$SENTINEL")" '+%Y-%m-%d %H:%M:%S %Z')"
      echo "When the Safe-signed pause txs land, re-run with:"
      echo "  bash contracts/script/deploy-testnet.sh $CHAIN_SLUG --phase pause-rehearsal --mode check"
      ;;

    check)
      if [ ! -f "$SENTINEL" ]; then
        echo "Error: no drill-start sentinel at $SENTINEL." >&2
        echo "       Run --phase pause-rehearsal --mode calldata first." >&2
        exit 1
      fi
      local STARTED_AT
      STARTED_AT=$(cat "$SENTINEL")
      local NOW=$(date +%s)
      local ELAPSED=$((NOW - STARTED_AT))

      echo "═══════════════════════════════════════════════════════════════"
      echo "deploy-testnet.sh — pause-rehearsal CHECK  ($CHAIN_SLUG)"
      echo "  Drill started:   $(date -d "@$STARTED_AT" '+%Y-%m-%d %H:%M:%S %Z')"
      echo "  Elapsed:         ${ELAPSED}s   (budget: ${PAUSE_BUDGET_S}s)"
      echo "═══════════════════════════════════════════════════════════════"

      local ALL_PAUSED=1
      for ENTRY in "${PAUSE_TARGETS[@]}"; do
        local KEY="${ENTRY%%:*}"
        local ADDR="${ENTRY#*:}"
        local PAUSED
        PAUSED=$(cast call "$ADDR" 'paused()(bool)' --rpc-url "$RPC" 2>/dev/null || echo "?")
        if [ "$PAUSED" = "true" ]; then
          printf "  ✓ %-22s paused=true   ($ADDR)\n" "$KEY"
        else
          printf "  ✗ %-22s paused=%s  ($ADDR)\n" "$KEY" "$PAUSED"
          ALL_PAUSED=0
        fi
      done

      echo
      if [ "$ALL_PAUSED" = "1" ] && [ "$ELAPSED" -le "$PAUSE_BUDGET_S" ]; then
        echo "✓ DRILL PASS — every contract paused, ${ELAPSED}s ≤ ${PAUSE_BUDGET_S}s budget."
        echo "  Next: --mode unpause-calldata to clean up."
      elif [ "$ALL_PAUSED" = "1" ]; then
        echo "⚠ DRILL OVER-BUDGET — every contract paused, but ${ELAPSED}s > ${PAUSE_BUDGET_S}s."
        echo "  On mainnet this would mean drainable contracts during the gap."
        echo "  Investigate: Pauser Safe quorum, signer availability, Safe UI"
        echo "  latency, RPC latency. Re-rehearse until under budget."
      else
        echo "✗ DRILL FAIL — at least one contract is NOT paused."
        echo "  Investigate the unpaused contract above. Did the Safe tx revert?"
        echo "  Did the Pauser Safe lack PAUSER_ROLE on this chain? Did the"
        echo "  operator paste the wrong calldata?"
        exit 1
      fi
      ;;

    unpause-calldata)
      # This drill compares `POST_HANDOVER` against the literal `1`, so `true` or
      # `yes` would be taken as pre-handover rather than refused. Validated here,
      # in the ONE phase that reads it: r13 put this at the top of the script and
      # a stale `.env` then aborted every other phase over a declaration none of
      # them consult (Codex #1938 r13/r14, swept from `pause-all-chains.sh`).
      env_assert_bool POST_HANDOVER || exit 1
      echo "═══════════════════════════════════════════════════════════════"
      echo "deploy-testnet.sh — pause-rehearsal UNPAUSE-CALLDATA  ($CHAIN_SLUG)"
      echo "  Cleanup phase. Unpause is deliberately owner-only (#857). WHO the"
      echo "  owner is depends on handover state, and the calldata differs:"
      echo "   • PRE-handover  (testnet rehearsal): admin/Pauser EOA calls"
      echo "     unpause() DIRECTLY on each contract (first block)."
      echo "   • POST-handover (mainnet cutover done): the governance TIMELOCK"
      echo "     queues scheduleBatch/executeBatch (second block)."
      echo "  This mirrors the real pause-all-chains.sh --mode unpause path so"
      echo "  operators practise the exact recovery they'll run on mainnet."
      echo "═══════════════════════════════════════════════════════════════"
      echo
      local UNPAUSE_SELECTOR
      UNPAUSE_SELECTOR=$(cast sig 'unpause()' 2>/dev/null || echo "0x3f4ba83a")
      local ZERO32=0x0000000000000000000000000000000000000000000000000000000000000000
      # The batch below unpauses more than the Diamond, so it is not on the
      # timelock's restart list (#3828): it waits the standard delay, or the
      # restart delay once the Pauser Safe approves its id as urgent.
      local TL_DELAY="${UNPAUSE_TIMELOCK_DELAY:-604800}"
      local RUN_NONCE; RUN_NONCE="$(date +%s)"
      # (1) PRE-handover: direct owner call on each contract.
      echo "  [pre-handover] admin/Pauser EOA -> unpause() direct:"
      local UADDRS=()
      for ENTRY in "${PAUSE_TARGETS[@]}"; do
        local KEY="${ENTRY%%:*}"
        local ADDR="${ENTRY#*:}"
        printf "    %-20s to=%s data=%s\n" "$KEY" "$ADDR" "$UNPAUSE_SELECTOR"
        UADDRS+=("$ADDR")
      done
      # (2) POST-handover: ONE atomic timelock batch (matches pause-all-chains.sh).
      local TL
      TL=$(jq -r '.timelock // empty' "$DEPLOY_DIR/addresses.json" 2>/dev/null || echo "")
      if [ -z "$TL" ]; then
        echo "  [post-handover] (no .timelock recorded — pre-handover; use the direct calls above)"
      elif [ "${#UADDRS[@]}" -eq 0 ]; then
        echo "  [post-handover] (no pausable targets resolved)"
      elif ! command -v cast >/dev/null 2>&1; then
        # `.timelock` is recorded in the contracts phase, BEFORE handover — and a
        # testnet stays admin-owned (no handover), so this drill is pre-handover
        # by default and the direct calls above are the valid path. Missing cast
        # must NOT fail the drill; the timelock batch is educational here. Only
        # abort if the operator explicitly rehearses the post-handover flow
        # (POST_HANDOVER=1), where the direct calls wouldn't work (#857 round-9 P3).
        if [ "${POST_HANDOVER:-0}" = "1" ]; then
          echo "  [post-handover] ERROR: POST_HANDOVER=1 but 'cast' is unavailable — cannot emit" >&2
          echo "  the timelock scheduleBatch/executeBatch calldata. Install foundry + re-run. Aborting." >&2
          exit 1
        fi
        echo "  [post-handover] (cast unavailable — timelock batch calldata not emitted; this"
        echo "                  testnet drill is pre-handover, so the direct calls above are the"
        echo "                  valid path. Set POST_HANDOVER=1 to make missing cast fatal.)"
      else
        local UT UV UP USALT USCHED UEXEC
        UT=$(IFS=,; echo "${UADDRS[*]}")
        UV=$(printf '0,%.0s' $(seq "${#UADDRS[@]}")); UV="${UV%,}"
        UP=$(printf "$UNPAUSE_SELECTOR,%.0s" $(seq "${#UADDRS[@]}")); UP="${UP%,}"
        if [ -n "${UNPAUSE_TIMELOCK_SALT:-}" ]; then
          USALT="$UNPAUSE_TIMELOCK_SALT"
        elif ! USALT=$(cast keccak "vaipakam-unpause-${CHAIN_SLUG}-${RUN_NONCE}" 2>/dev/null); then
          echo "  ERROR: cast keccak failed computing the timelock salt — aborting." >&2
          exit 1
        fi
        if ! USCHED=$(cast calldata "scheduleBatch(address[],uint256[],bytes[],bytes32,bytes32,uint256)" \
          "[$UT]" "[$UV]" "[$UP]" "$ZERO32" "$USALT" "$TL_DELAY" 2>/dev/null); then
          echo "  ERROR: cast failed to encode scheduleBatch — aborting (check cast version)." >&2
          exit 1
        fi
        if ! UEXEC=$(cast calldata "executeBatch(address[],uint256[],bytes[],bytes32,bytes32)" \
          "[$UT]" "[$UV]" "[$UP]" "$ZERO32" "$USALT" 2>/dev/null); then
          echo "  ERROR: cast failed to encode executeBatch — aborting." >&2
          exit 1
        fi
        echo "  [post-handover] governance timelock ($TL) -> scheduleBatch then executeBatch:"
        echo "    salt=$USALT   delay=$TL_DELAY s (must be >= the timelock's requiredDelay: standard, or getMinDelay after an urgent approval)"
        echo "    [1] queue:   to=$TL data=$USCHED"
        echo "    [2] execute: to=$TL data=$UEXEC   (after >= $TL_DELAY s, same salt)"
      fi
      echo
      # Clear the sentinel so a future drill starts fresh.
      rm -f "$SENTINEL"
      ;;

    *)
      echo "Error: --mode '$PAUSE_MODE' not recognized." >&2
      echo "       Valid modes: calldata (default), check, unpause-calldata" >&2
      exit 1
      ;;
  esac
}

# ── Dispatch ──────────────────────────────────────────────────────────

# A rehearsal (#3891) runs every on-chain phase and the bundle export. The
# Cloudflare phases publish to the real Workers and sites, so a rehearsal
# never runs them; its own runners (#3894, #3895) stand in for them, on the
# scratch bundle and a local database.
if [ "$REHEARSE" = 1 ]; then
  case "$PHASE" in
    cf-*)
      echo "Error: --phase $PHASE publishes to the real Cloudflare account; a rehearsal runs the off-chain stack locally (script/rehearse.sh)." >&2
      exit 1 ;;
  esac
fi

case "$PHASE" in
  preflight)        phase_preflight ;;
  contracts)        phase_contracts ;;
  ccip-wire)        phase_ccip_wire ;;
  swap-adapters)    phase_swap_adapters ;;
  testnet-mocks)    phase_testnet_mocks ;;
  configure)        phase_configure ;;
  handover)         phase_handover ;;
  handover-gate)    phase_handover_gate ;;
  launch)           phase_launch ;;
  abi-sync)         phase_abi_sync ;;
  cf-app)          phase_cf_app ;;
  cf-www)           phase_cf_www ;;
  cf-keeper)        phase_cf_keeper ;;
  cf-indexer)       phase_cf_indexer ;;
  cf-agent)         phase_cf_agent ;;
  verify)           phase_verify ;;
  pause-rehearsal)  phase_pause_rehearsal ;;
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
