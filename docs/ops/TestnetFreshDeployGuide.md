# Vaipakam — Full Fresh Testnet Deployment: Operator Guide

Researched 2026-11-16 against `main` at `866110925` ("indexer: drop the
shared copy of the keeper runner lease (#3550)"). It describes the code as it
stood then: before acting on a step, check the cited script or runbook section
still says the same, and fix this guide in the same change when it does not.
Every step cites the file and section it comes from. Anything not confirmed
by reading code is marked **UNVERIFIED**.

**Where a doc and the code disagree** (§11 lists every case found), the two
kinds are handled differently, per AGENTS.md and
`docs/FunctionalSpecs/_CodeVsDocsAudit.md`:
- **Stale description** (a doc naming a script, key or count the code no
  longer has): the step uses what the code does today.
- **An intended requirement the code does not meet** (for example §11 item 6,
  `cf-www` bypassing the package-script deploy that CLAUDE.md requires): do
  not follow the code by default. Get an explicit owner decision, recorded in
  the deploy's notes, or fix the code first. Each such item in §11 is marked
  **NEEDS DECISION**.

All paths are repo-root relative unless they start with `/`. All
`bash contracts/script/...` commands are run from the repo root; all
`forge ...` commands from `contracts/` (CLAUDE.md, "Build & Test Commands").
Secrets are named by environment-variable NAME only. Never paste a value.

**Why a fresh deploy (not a refresh).** The live testnet Diamonds predate the
VaultBeacon / PositionNFT / ProtocolRegistry / PriceGuard build and the
vault-held protection of #3489 (commit `8ec306b61`); main cannot refresh them in
place. Several contract changes in `docs/ReleaseNotes/ReleaseNotes-2026-11-15.md`
explicitly "take effect at the next fresh testnet deploy". So every active
testnet gets `--fresh`.

**The precedent to follow.** The last full fresh deploy (3–4 Nov 2026) is
written up in `docs/ReleaseNotes/ReleaseNotes-2026-11-04.md`, threads "Fresh
all-waves deploy of Base Sepolia and Arbitrum Sepolia" and "Fresh all-waves
deploy of BNB testnet", and its lessons in
`docs/DesignsAndPlans/FreshDeployHardeningPlan.md` (status: proposal, **none of
its fixes is built** — confirmed: no `testnet-topology.json`, no `settings` /
`custody` / `recover` phase in `deploy-testnet.sh`). Its phase order was:
`contracts → ccip-wire → (BNB: swap-adapters) → testnet-mocks → configure →
reward-custody activation → launch → verify`, **no governance handover**, then
manual restoration of the operating settings. This guide follows that order and
adds what has changed since (#3360 reward-cap launch check, #3253 reward-pool
funding, #3379/#3431/#3569 vault code).

---

## 0. Scope and chain set

### 0.1 Active testnet set (from `contracts/deployments/.active-chains`)

| Slug | Chain id | Role | RPC env var (`contracts/.env`) | CCIP slug suffix | Worker RPC secret (Secrets Store) |
|---|---|---|---|---|---|
| `base-sepolia` | 84532 | **Canonical** VPFI + reward chain (hub) | `BASE_SEPOLIA_RPC_URL` | `BASE_SEPOLIA` | `RPC_BASE_SEPOLIA` |
| `arb-sepolia` | 421614 | Mirror | `ARB_SEPOLIA_RPC_URL` | `ARB_SEPOLIA` | `RPC_ARB_SEPOLIA` |
| `bnb-testnet` | 97 | Mirror (no 0x backend; PancakeSwap V3 adapter) | `BNB_TESTNET_RPC_URL` | `BNB_TESTNET` | `RPC_BNB_TESTNET` |

Source of the registry columns: `contracts/script/deploy-testnet.sh` (the
`case "$CHAIN_SLUG"` registry block) and DeploymentRunbook "Prerequisites:
one-time Worker RPC-secret setup".

Not in the set (do NOT deploy): `op-sepolia` (11155420) and `sepolia`
(11155111) are commented out as retired in `.active-chains`; `polygon-amoy`
(80002) is accepted by the script but not active. `anvil` is refused by
`deploy-testnet.sh`.

`contracts/deployments/` also holds mainnet slugs (`ethereum`, `base`,
`arbitrum`, `optimism`, `polygon`) — untouched by this procedure — and
`archive-manifest.json` (see §2.4) and `CCIP-INFRA-ADDRESSES.md` (reference for
the `CCIP_*` addresses).

### 0.2 Which script

Use the tiered **`contracts/script/deploy-testnet.sh <slug> --phase <phase>`**
(DeploymentRunbook "TL;DR — pick the right script": "Use this for the actual
testnet rehearsal cycle, NOT deploy-chain.sh"). `deploy-chain.sh` is the dev
one-shot: it does NOT run configure, the sanctions oracle, testnet-mocks or
launch (it only prints them as follow-ups; `deploy-chain.sh` closing block
"Follow-up steps NOT in this script").

Phases available (dispatch block at the end of `deploy-testnet.sh`):
`preflight, contracts, ccip-wire, swap-adapters, testnet-mocks, configure,
handover, handover-gate, launch, abi-sync, cf-app, cf-www, cf-keeper,
cf-indexer, cf-agent, verify, pause-rehearsal`. There is **no `--resume`** in
`deploy-testnet.sh` (only `deploy-chain.sh` has one).

### 0.3 Mainnet-only — skip on testnet

- `deploy-mainnet.sh` and every flag specific to it
  (`--confirm-purging-prior-mainnet-deploy`; hardware-signer and 48h
  handover deadline are HARD-FAIL there, WARN-only in `deploy-testnet.sh`).
- The DeploymentRunbook "6. Mainnet readiness checklist" items (Workers Paid
  plan, `MainnetOpsBaseline.md`, explorer verification on a mirror, the
  rehearsal-report archive) — read only for awareness.
- `ConfigureSanctionsOracle.s.sol` refuses every mainnet; on testnets it
  installs the admin's `TestnetSanctionsOverlay` (CLAUDE.md "Retail-deploy
  policy").
- Governance handover + `handover-gate` + Timelock-proposed `launch`: mainnet
  requires them; on testnets the precedent is **no handover** (see §6 for the
  decision and the conflicting docs).
- `PRIVATE_TX_RPCS` / private submission and the keeper signing-ceiling
  choices for mainnet chains (KeeperMachine.md §4).
- KYC / country-pair: not in the retail build (#3979); the launch check
  refuses a Diamond that still routes any of that surface.

---

## 1. One-time prerequisites

### 1.1 Tools

| Tool | Requirement | Source |
|---|---|---|
| Node | **22+** (root `package.json` `engines.node >=22.0.0`; the scripts' own preflight only demands 20+ and auto-switches via nvm) | `package.json`; `deploy-testnet.sh` "Node version preflight" |
| pnpm | 10.4.1 (`packageManager`) — run `pnpm install` at the repo root first; every `cf-*` phase refuses without `apps/<x>/node_modules`, and the abi-sync/typechecks need it (FreshDeployHardeningPlan lesson 10) | `package.json`; `deploy-testnet.sh` `phase_cf_*` |
| Foundry | forge/cast/anvil. CI's release gate pins **v1.10.1** (`.github/actions/setup-foundry/action.yml`, one version for every job); use the same locally, older ones lack `forge script --no-compile`. No `nice`/`ionice` prefix (CLAUDE.md "Executing forge") | CLAUDE.md "Three foundry.toml profiles" |
| jq, curl, git | used by every phase | `deploy-testnet.sh` |
| wrangler | via each app's devDependencies; Cloudflare auth for the account (`wrangler whoami` can false-negative on token scope — a deploy is the real test) | DeploymentRunbook "Prerequisites"; user memory |
| Sibling repo `vaipakam-keeper-bot` | optional; `abi-sync` exports to `<repo-root>/../vaipakam-keeper-bot` only if present. check that it is cloned beside the repo — without it the keeper-bot sync is skipped | `deploy-testnet.sh` `phase_abi_sync`; `exportAbis.sh` |

Work from a **clean checkout/worktree of `main`** at a known commit:
`deployment_source.json` stamps `(dirty)` when tracked source differs from
HEAD (`deploy-testnet.sh`, "Provenance snapshot").

### 1.2 The settings file and `contracts/.env`

Two files (#5225), both read as data (`contracts/script/lib/deploy-env.sh`):

- **`contracts/deployments/testnets.settings.env`** is committed and holds every
  setting below: addresses, lanes, feeds, delays, images. Change it by a
  reviewed pull request before the rehearsal. The rehearsal and the deploy after
  it read the same file, and the gate compares its digest.
- **`contracts/.env`** is never committed and holds secrets only: the keys, the
  RPC addresses, the provider credentials. Template: `contracts/.env.example`.

The deploy refuses a secret in the first, anything else in the second, a name no
deploy reads, and a name set twice. Check both before you start:

```bash
node script/rehearsal-inputs.mjs check-files deployments/testnets.settings.env .env
```

**A value in either file replaces one exported in the shell** (BNBTestnetDeploy.md
§2; FreshDeployHardeningPlan lesson 4), so per-run topology goes in the settings
file, not on the command line.

Keys and accounts:
- `DEPLOYER_PRIVATE_KEY`, `DEPLOYER_ADDRESS` — broadcasts the deploy scripts.
  `DeployDiamond` hands every role to the admin and the deployer renounces all
  (DeployDiamond.s.sol "Step 6"). Since #3891 every keyed role needs its
  `_ADDRESS` beside its key on a real chain: the signer library refuses a key
  whose address does not match, and a rehearsal signs as the address alone.
- `ADMIN_PRIVATE_KEY`, `ADMIN_ADDRESS` — the deploy-time admin (must match;
  DeploymentRunbook "0. Pre-flight", #947). Signs every configure/ccip-wire/
  launch call. Holds all roles on a testnet with no handover.
- `TREASURY_ADDRESS` — **fixed for the life of the deploy**: built into the
  vault code as an immutable `TREASURY` (#3569; DeployDiamond.s.sol step 5d;
  UpgradeSafety.md "Moving the treasury"). No setter exists. Also receives the
  23M canonical VPFI mint (DeployVPFIToken.s.sol header).
- `VPFI_OWNER`, `VPFI_TREASURY`, `VPFI_INITIAL_MINTER` — required by
  `phase_preflight` (the token script itself reads `ADMIN_ADDRESS`,
  `TREASURY_ADDRESS`; see §11).
- `PAUSER_ADDRESS`, `TIMELOCK_PROPOSER`, `EMERGENCY_REVOKER_ADDRESS` — the
  Pauser Safe, the Governance Safe (proposer) and the emergency revoker (must
  equal the proposer). Required by `phase_preflight` and `DeployTimelock`
  (GovernanceRunbook "1. Deploy the Timelock"). `PAUSER_ADDRESS` is also the
  feed-registry guardian at deploy (DeployDiamond.s.sol `setPriceGuardInputs`).
- `TIMELOCK_MIN_DELAY` (optional; testnet floor 1h, default 48h; the restart wait),
  `TIMELOCK_STANDARD_DELAY` (optional; default 7 days, never below the restart wait),
  `TIMELOCK_EXECUTOR` (leave unset = open execution).
- `KEEPER_ADDRESS`, `WATCHER_ADDRESS` — bot EOAs; required only by the
  `handover` phase. Leave `NOTIF_BILLER_ADDRESS` unset: nobody holds that
  role. `KEEPER_BOT_OWNER` (same EOA as the
  keeper).
- `CCIP_ROUTER_<SLUG>`, `CCIP_RMN_PROXY_<SLUG>` (contracts phase),
  `CCIP_TOKEN_ADMIN_REGISTRY_<SLUG>`, `CCIP_REGISTRY_MODULE_OWNER_CUSTOM_<SLUG>`
  (ccip-wire, launch, handover) for each of `BASE_SEPOLIA`, `ARB_SEPOLIA`,
  `BNB_TESTNET`. A bare `CCIP_*` without the slug form is a hard error
  (`deploy-testnet.sh` "Per-chain CCIP infrastructure dispatch").
- `CCIP_LANE_CHAIN_IDS_<SLUG>` — remote chains per pool. Precedent topology
  (ReleaseNotes-2026-11-04): `..._BASE_SEPOLIA=421614,97`,
  `..._ARB_SEPOLIA=84532`, `..._BNB_TESTNET=84532`. Resolved by
  `contracts/script/lib/ccip-lanes.sh`; `launch` requires the pool's lanes to
  equal this set EXACTLY.
- `CCIP_GUARDIAN` — **required** by `ccip-wire` (refuses if unset/zero); the
  incident guardian, normally the Pauser Safe address.
- Optional: `CCIP_DEST_GAS_LIMIT` (default 1000000, `CcipGas.DEST_GAS_LIMIT`; the heaviest receive, the mirror broadcast, needs about 490k on testnet), `CCIP_RATE_CAPACITY`
  (default 50,000 VPFI), `CCIP_RATE_REFILL` (default 5.8 VPFI/s).
- `BASE_CHAIN_ID` — required on mirrors by preflight (=84532); the configure
  phase derives it itself.
- `BASE_REWARD_DEPLOYMENT` (mirrors) and `MIRROR_REWARD_DEPLOYMENTS` (Base):
  leave them unset. The configure phase takes each from the chains' own
  records, which the contracts phases wrote, and refuses a set value
  that names any other Diamond (a stale one from the deployment being
  replaced).
  `REWARD_EXPECTED_SOURCE_CHAIN_IDS` — Base: `84532,421614,97` (**must include
  Base itself**; FreshDeployHardeningPlan lesson 4). Optional
  `REWARD_GRACE_SECONDS` (default 14400; precedent restored 43200 on Base),
  `REWARD_LAPSE_WINDOW_SECONDS`, `REWARD_DISPATCH_CUTOFF_GAP_SECONDS`
  (DeploymentRunbook "3b. Reward config wiring").
- Oracle/rig: `<PREFIX>_WETH_ADDRESS`, `<PREFIX>_ETH_USD_FEED`,
  `<PREFIX>_SEQUENCER_UPTIME_FEED` (leave unset: no testnet has a published
  one; see "Testnet sequencer feed" in the configure phase), `VPFI_STABLE_FEED_SYMBOLS` +
  `<PREFIX>_<SYM>_FEED`, `<PREFIX>_PAA_QUOTE_ASSETS`,
  `<PREFIX>_UNISWAP_V3_FACTORY`; the mock rig reads the same
  `<PREFIX>_WETH_ADDRESS` (one name everywhere since the hardening fix of
  lesson 8; BNB: **must be the mock WETH stand-in, never WBNB**, and has no
  default; BNBTestnetDeploy.md "Chain-specific quirks"). Optional `FAUCET_*` reuse vars
  (DeployTestnetMocks.s.sol).
- BNB only: `BNB_TESTNET_UNISWAP_V3_ROUTER` (**required** by `swap-adapters` on
  97). `DEPLOY_AGGREGATOR_ADAPTERS` stays unset on every testnet (no 0x or 1inch
  backend there).
- Optional gas: `<SLUG>_GAS_PRICE_WEI` (BNB defaults to 1 gwei) and
  `<SLUG>_PRIORITY_GAS_PRICE_WEI` (defaults to the pinned price whenever a
  price is pinned, so BNB's 0.1 gwei minimum tip is met; hardening lesson 8),
  `FORGE_GAS_MULTIPLIER` (default 130).
- Vault endpoints (optional, defaults baked in): `VAULT_SEAPORT`,
  `VAULT_ORDER_PROTOCOL`, `VAULT_LISTING_CONDUIT_KEY` — also immutables in the
  vault code (DeployDiamond.s.sol `_vaultEndpoints`).
- `PRICE_GUARD_DELAY_SECONDS` (optional; testnet default 0).
- `INTERACTION_LAUNCH_TIMESTAMP` (+ optional `INTERACTION_CAP_VPFI_PER_ETH`) for
  `SetInteractionLaunch.s.sol` — the SAME value on every chain.
- `REHEARSAL_ALLOW_CHAIN_ID` — ONLY for rehearsal flow scripts against a
  rehearsal Diamond (never the live one; §8).
- `ETHERSCAN_API_KEY` — only if verifying sources.
- Must NOT be set: `DEPLOY_SKIP_ARTIFACTS` (refused on a live broadcast),
  `SKIP_VPFI` (forced off by configure).

### 1.3 Funded accounts per chain

- Deployer EOA: gas for DeployDiamond (~110M gas on Base Sepolia per the
  2026-05 rehearsal notes; DeploymentRunbook "Rehearsal lessons learned") plus
  timelock, feed registry, launch gate, VPFI token, crosschain stack. BNB:
  ≥0.3 tBNB (BNBTestnetDeploy.md "Funding floor"). Exact amounts for the
  current build: **UNVERIFIED** — fund generously.
- Admin EOA: gas for ccip-wire, mocks, configure, sanctions overlay, custody
  activation, settings restoration, launch (BNB ≥0.05 tBNB per the same table;
  probably low).
- Admin on Base also needs **VPFI** to `fundRewardPool` (§5.5). The 23M mint
  lands on `TREASURY_ADDRESS`; moving some to the admin, or minting via
  `TreasuryFacet.mintVPFI`, is an operator decision (**UNVERIFIED** route).
- Keeper EOA (`KEEPER_PRIVATE_KEY` on the keeper machine): gas on every chain;
  it pays CCIP fees for day-close/broadcasts if `REWARD_DAY_CLOSE_ENABLED`
  (KeeperMachine.md §5 step 3).
- Optional: ETH for `ProtocolBroadcastFacet.topUpBroadcastBudget()` on Base
  (§5.7).

### 1.4 Cloudflare

- Secrets Store `1e66429d0fa24aa38a27bc05b7bcf63e` must already hold
  one RPC entry per service and network, each with `--scopes workers`,
  **before any Worker is published** (wrangler refuses a binding to an entry
  the store does not hold):
  - indexer: `RPC_BASE_SEPOLIA`, `RPC_ARB_SEPOLIA`, `RPC_BNB_TESTNET`
  - agent: `RPC_AGENT_BASE_SEPOLIA`, `RPC_AGENT_ARB_SEPOLIA`,
    `RPC_AGENT_BNB_TESTNET`
  - mesh watcher: `RPC_MESH_BASE_SEPOLIA`, `RPC_MESH_ARB_SEPOLIA`,
    `RPC_MESH_BNB_TESTNET`
  - apps' proxy: `RPC_PROXY_BASE_SEPOLIA`, `RPC_PROXY_ARB_SEPOLIA`,
    `RPC_PROXY_BNB_TESTNET`

  Verify (lists names only):
  `npx wrangler secrets-store secret list 1e66429d0fa24aa38a27bc05b7bcf63e --remote --per-page 100`
  (DeploymentRunbook "Prerequisites: one-time Worker RPC-secret setup"). The
  `cf-*` phases hard-fail if missing (`lib/worker-secrets.sh`).
- Alchemy webhook keys `ALCHEMY_WEBHOOK_SIGNING_KEY_<chainId>` already bound
  for 84532/421614/97 (DeploymentRunbook "#757"); no change needed for the
  same chains.
- D1: shared `vaipakam-warm` (owned by `apps/indexer`), keeper-private
  `vaipakam-keeper-db` (CLAUDE.md "Cloudflare D1 schema discipline").

### 1.5 Safes / multisig on testnet

Needed only if you run the `handover` phase (§6): the Governance Safe
(`TIMELOCK_PROPOSER` = `EMERGENCY_REVOKER_ADDRESS`) and Pauser Safe
(`PAUSER_ADDRESS`) must have **bytecode on every chain** (the handover refuses
otherwise; `deploy-testnet.sh` `phase_handover` "Multisig-bytecode preflight").
`DeployTimelock` needs the addresses even without a handover. The precedent
deploy did no handover.

---

## 2. Pre-deploy gate

### 2.1 Full regression — in chunks (only now, before the fresh deploy)

CLAUDE.md "Per-PR verification is TARGETED — full regression is a pre-deploy
gate only" and "Local full regression — run it via run-regression.sh":

```bash
cd contracts
bash script/build-and-regress.sh          # forge build --skip test, then run-regression.sh
# or, equivalently, the two stages:
FOUNDRY_PROFILE=default forge build --skip test
bash script/run-regression.sh             # chunked; add --invariants for the invariant suites
```

- Never run bare `forge test` / bare `forge build` (viaIR stack ceiling,
  #601). If a chunk trips the ceiling: `CHUNK_SIZE=N` / `SUBDIR_CHUNK_SIZE=N`
  (defaults 25 / 3; `run-regression.sh`).
- Fork suites self-gate on `FORK_URL_*`; leave them unset unless you want them.
- The run aborts if a test file is uncovered (exhaustiveness guard; add a new
  subdir to `SUBDIRS` in `run-regression.sh`).
- Transient-storage note: forge ≥1.8 splits test-body calls into separate
  transient contexts (CLAUDE.md "Test Structure") — use the pinned version.

### 2.2 predeploy-check (deploy-sanity, storage layout, ABI parity)

```bash
cd contracts
FOUNDRY_PROFILE=default bash script/predeploy-check.sh
```

Steps (`predeploy-check.sh`): `[1/4]` `forge build --skip test`; `[1b]`
storage-layout guard (refuses a stale `contracts/storage-layout/layout.golden.json`
or incomplete roots); `[1c]` measured-delivery guard; `[1d]` loan-terms writer
guard; `[1e]` permissionless-steps ledger; `[2/4]` deploy-sanity suite
(`test/deploy/*`: EIP-170 sizes, selector coverage); `[2b]`/`[2c]` guardrails;
`[3/4]` deploy shell-script lint; `[4/4]`/`[4b]` committed ABIs and TS
`Deployment` keys match.

Inside the rehearsal and the `contracts` phase the check works in a copy of the
build (`out-check/`, `cache-check/`, removed at the end), because a test run
rewrites forge's record of the build. Run by hand, as above, it uses `out/`
itself, so build again with `forge build --skip test` before a deploy step.

**One build per deploy.** The deploy scripts run every `forge script` with
`--no-compile`. A phase that finds no build, or a source changed after the
build, stops and names the file; it never compiles quietly. The rehearsal's
verdict records the build digest, and the `contracts` phase refuses a build
whose files differ. On a machine without the rehearsed build, a later phase
started by hand needs `FOUNDRY_PROFILE=default forge build --skip test` first.

A passing run records its verdict against the tree digest (every tracked or
untracked file outside `contracts/deployments`, plus the commit) under the
ignored `deployments/.forge-test/predeploy/`. The rehearsal driver and the
`contracts` phase's step `[1b]` reuse that verdict while the tree and the forge
version are unchanged, so the check runs once per tree instead of once per
chain (FreshDeployHardeningPlan lesson 10, #3896). Any edit to the tree runs
the check again. The full regression (`--full`, the mainnet deploy) is never
reused: its live-fork suites read chains and deployment records outside the
tree. A full pass is recorded and covers a later default check.

### 2.3 Storage-layout records

Nothing to do by hand for a fresh deploy: `--fresh` archives
`storage-layout.json` / `storage-layout.anchor.json` and `DeployDiamond` writes
fresh ones; `DeployVPFIToken` and `DeployCrosschain` check and rewrite them
(they run with `--ffi`) (CLAUDE.md "Storage-layout guard", "Each chain carries
its own record"). Commit both files with the deploy.

### 2.4 Before `--fresh` on chains that already carry state

1. **Drain Base's reward remittances** (DeploymentRunbook "Before a `--fresh`
   redeploy of a chain that already carries reward state: drain the
   remittances"):
   - On the keeper machine set `REWARD_REMIT_ENABLED=false` in
     `/etc/vaipakam/keeper.env` and apply it (KeeperMachine.md §6); leave
     `REWARD_REMIT_ACK_ENABLED` armed (needs owner OK for any flag change).
   - On the CURRENT Base Diamond read
     `cast call <old base diamond> 'getRemitReservationNonce()(uint256)' --rpc-url "$BASE_SEPOLIA_RPC_URL"`
     and every reservation from 1 up to AND INCLUDING that nonce
     (`getRemitReservation(...)`, `RewardRemittanceLensFacet`): the nonce is
     the highest id issued (dispatch takes `++remitReservationNonce`), so the
     latest reservation has exactly that id. Wait until each is status 2
     (acked) or 3 (released, stranded share resolved). Nonce 0 = nothing to
     drain.
   - Then disarm `REWARD_REMIT_ACK_ENABLED`. Record any reservation that will
     not settle, by id, in the deploy's release-note fragment.
2. **Orphan check.** `phase_contracts` reads `getActiveOffersCount()` /
   `getActiveLoansCount()` on the prior Diamond and refuses `--fresh` unless
   `--confirm-orphans-prior-onchain-state` is passed. The prior Diamond keeps
   its storage and stays settleable directly. Orphaning is an **owner
   decision** — get it explicitly.
3. **Archive manifest.** `--fresh` records the prior Diamond in the committed
   `contracts/deployments/archive-manifest.json` BEFORE moving the artifact to
   the gitignored `contracts/deployments/<slug>/.archive/<ISO>/`
   (`deploy-testnet.sh` `archive_chain_state`, via
   `packages/contracts/scripts/archive-manifest.mjs`). The indexer seeds retired
   Diamonds from this committed file (CLAUDE.md "A fresh Diamond ... is a new
   indexer EPOCH"). It must be committed with the deploy.
4. **What `--fresh` keeps and archives** (FreshDeployHardeningPlan lesson 3,
   fixed). The contracts phase carries the records that are not the Diamond's
   into the new artifact by itself: `keeperAddress`, `sanctionsList`,
   `sanctionsDelistingTimelock`, `sanctionsOracleStandIn` and
   `sanctionsClearanceAttestor` (`CARRY_FORWARD_KEYS` in `deploy-testnet.sh`;
   the run prints what it saved and what it carried). It archives
   `reward-custody-activated.json` with the rest of the old chain state, so
   the new Diamond is never described as already activated. A
   `.carry-forward.json` left in a chain directory means the merge did not
   run; the deploy names it. Lesson 6's operating settings are still manual
   (item 5).
5. **Record the old operating settings** to restore later (§5.6): read them
   from the archived Diamonds (precedent ReleaseNotes-2026-11-04).

---

## 3. Per-chain deploy

**Every switch is stated.** The desired file says, for each on/off switch an
admin can set and for each network, whether it is on or off and who decided:
a row under `settings`, or an entry under `switches`. The plan and the
readback refuse a file that leaves one out. Claim runs, grace-period sales,
rate auctions and basket loans are off on purpose; each has a `settings` row
that sets it off and reads it back. Turn one on by changing its row. The two
switches that need an earned tier start off too and go on after the warm-up
(section 7.6).

**Rehearse first (#3891).** From `contracts/`, print the plan from the desired
state and run it against local forks, with no key:

```bash
node script/deploy-plan.mjs plan deployments/testnets.desired.json \
  --anchor today --env-file deployments/testnets.settings.env > /tmp/plan.txt
bash script/rehearse.sh --plan /tmp/plan.txt
```

The run writes a report and a verdict under
`deployments/.forge-test/rehearsal/<run>/`. The plan is also the order of the
real deploy below: the phases in sections 3.1 to 3.10, and the steps in
section 5 as exact commands. Run those commands from `contracts/`, with both
files loaded (`load_deploy_env`) and `script/lib/rehearsal.sh` sourced. A step the plan lists as
`manual` has no command yet, and the rehearsal reports it as not covered.

A rehearsal can be saved and carried on (#5225). With
`--save-at-budget <minutes>` it stops before the time runs out, between two
steps after the off-chain stage, exits 3 and prints a save digest; carry it on
with:

```bash
bash script/rehearse.sh --continue <run> --save-digest <digest>
```

It needs the same commit, build, settings, folder path and forge version, and an
RPC that still serves the block the forks started from. A refusal names what differs and leaves
the save usable. The forks keep their first age, so the 24 hours do not start
again. A saved run is never green.

After the readback, the rehearsal runs the off-chain stack against the forks
(#3894, #3896): it builds the indexer's local database from zero, then on
each fork runs the real indexer pass and one tick of every keeper pass, armed
as the desired file's keeper list says, and builds each Worker with its
publish dry run. It needs the workspace installed (`pnpm install`). The
report names every keeper pass that reaches a service off the fork as not
rehearsed, and lists what the stage changed on the forks. A plan with no
`abi-sync` step builds no bundle for these runners, so its verdict is never
green.

Then the smoke stage runs every staged positive-flow module on each fork. The
deployer and the admin sign as their impersonated addresses; the four test
actors get keys made for the run, which no log shows. Every wait of a flow
moves every fork, so the run keeps one clock. The flows point the Diamond at
their own mock tokens and prices, which is why they run last, after the
readback and the off-chain stage. `RH_SMOKE_MODULES` narrows the list to look
into one module; a narrowed run's verdict is never green.

**The rehearsal gates the real deploy (#3896).** Keep the plan file the
rehearsal ran. The contracts phase of a fresh deploy takes it with `--plan`
and refuses unless a green verdict under `deployments/.forge-test/rehearsal/`
has the same commit, tree, settings, plan and chain set, with forks taken
less than 24 hours before that chain's contracts phase. The refusal names
each value that differs. Do not regenerate the plan for the real deploy: a
plan made on another day carries another anchor, so its digest differs. In an
emergency, `--without-rehearsal "<reason>"` passes instead; the reason is
written into the phase marker, the chain's `.history` and
`deployment_source.json`. A local verdict is a plain file, so the gate catches
mistakes, not someone who means to skip it. With `--signed deploy/<name>`
beside `--plan` the gate takes the signed result of the GitHub workflow in
place of a local verdict. Fetch and unpack that result first; the plan file is
the one it holds (DeploymentRunbook, "Prepare a deploy on GitHub").
`deploy-chain.sh` follows no plan, so on a testnet it deploys a Diamond only with `--without-rehearsal`.

Run each phase per chain and eyeball its output before the next. Do Base first.

### 3.1 preflight (read-only)

```bash
bash contracts/script/deploy-testnet.sh base-sepolia --phase preflight
bash contracts/script/deploy-testnet.sh arb-sepolia  --phase preflight
bash contracts/script/deploy-testnet.sh bnb-testnet  --phase preflight
```

Checks RPC chain id, required vars, deployer balance (`phase_preflight`).
A note that `BASE_REWARD_DEPLOYMENT` is unset is expected; configure takes it from the records and reads it back after the spell.

### 3.2 contracts (all three chains)

```bash
bash contracts/script/deploy-testnet.sh base-sepolia --phase contracts \
  --confirm-i-have-multisig-ready --fresh --plan /tmp/plan.txt \
  [--confirm-orphans-prior-onchain-state]
# then arb-sepolia, then bnb-testnet, same flags
```

What it does (`phase_contracts`): the rehearsal gate (`--plan`,
`--signed <tag>`, or `--without-rehearsal "<reason>"`); `[1c]` VPFI token preflight (canonical);
orphan guard; `[0a]` archive + manifest; `[0b]` retired-Diamond seed attempt;
`[1]` build (kept as rehearsed when the gate passed, else `forge build --skip
test`); `[1b]` predeploy-check; `[2·arb]`
`ARB_L2_DEPLOY_BLOCK` on Arbitrum; manifest `live-begin`;
`[2]` `DeployDiamond.s.sol` (`--ffi`); `[3]` `DeployTimelock.s.sol`; `[3a]`
`DeployLaunchGate.s.sol`; `[3a']` `DeployFeedRegistry.s.sol`; `[3b]`
`DeployVPFIToken.s.sol` (Base only, 23M to `TREASURY_ADDRESS`); `[4]`
`DeployCrosschain.s.sol`; `[5b]` `setPartialFillEnabled(true)`; manifest
`live-end`; writes `deployment_source.json`; marker `phase-contracts.done`.

Inside `DeployDiamond` (DeployDiamond.s.sol steps 5c–6z) — **all automatic,
no manual step**: PositionNFT (5c, `initializeNFT`), feed registry + PriceGuard
+ ProtocolRegistry (5c-ii; registry seeded with `PRICE_GUARD`, 3-day delay),
`initializeProtocolRegistry` (5c-iii, fixes the USD numeraire), aggregator
adapter template (5c-iv), VaultProtection + vault implementation + VaultBeacon (5d,
`initializeVaultBeacon`; checks `getTreasury()==TREASURY_ADDRESS`), reward
custody holder bound (5d-ii), Diamond **left paused** (5e), matcher on (5f),
roles moved deployer→admin (6), vault address derivation check (6z), artifact
+ Step 7b facet-key read-back.

Expected: `paused()==true`; `addresses.json` gains `diamond`, `facetCount`,
`vaultBeacon`, `positionNFT`, `protocolRegistry`, `priceGuard`, `feedRegistry`,
`timelock`, the CCIP stack (`ccipMessenger`, `vpfiTokenPool`,
`vpfiPoolRateGovernor`, `rewardMessenger`, plus Base `vpfiToken`,
`buybackRemittanceReceiver`, `vpfiReturnReceiver`; mirrors `vpfiMirror`,
`rewardRemittanceReceiver`, `vpfiReturnSender`). (Key names for the new
contracts: **UNVERIFIED** beyond `HandoverPlan.sol`, which reads
`feedRegistry`, `vaultBeacon`, `positionNFT`, `protocolRegistry`, `priceGuard`.)

Verify after each chain:

```bash
D=$(jq -r .diamond contracts/deployments/<slug>/addresses.json)
cast call $D 'paused()(bool)' --rpc-url "$<RPC_VAR>"            # true
cast call $D 'getTreasury()(address)' --rpc-url "$<RPC_VAR>"    # TREASURY_ADDRESS
jq -r .monorepoCommit contracts/deployments/<slug>/deployment_source.json  # no " (dirty)"
```

Nothing to copy into the settings file: configure reads the new Diamonds from these
records.

Known traps: an Arbitrum diamond cut sent with a too-low gas estimate left a
half-built Diamond in the precedent (hardening lesson 1) — raise
`FORGE_GAS_MULTIPLIER` if a cut fails, and see §9. dRPC throttling / stale
estimates: use a different `<CHAIN>_RPC_URL` for the run (DeploymentRunbook
"Rehearsal lessons learned").

### 3.3 ccip-wire (after `contracts` landed on ALL chains; any order)

```bash
bash contracts/script/deploy-testnet.sh base-sepolia --phase ccip-wire
bash contracts/script/deploy-testnet.sh arb-sepolia  --phase ccip-wire
bash contracts/script/deploy-testnet.sh bnb-testnet  --phase ccip-wire
```

See §4.

### 3.4 BNB only: swap-adapters (before testnet-mocks)

```bash
bash contracts/script/deploy-testnet.sh bnb-testnet --phase swap-adapters
```

Deploys `DeployUniV3Adapter.s.sol` (PancakeSwap V3) at adapter index 0; skips
0x/1inch on 97 (`phase_swap_adapters`). Base/Arb Sepolia: skip this phase (no
0x backend, and no Uniswap pools for the test tokens; their route is the
rig's MockSwapAdapter — `phase_testnet_mocks` comment).

### 3.5 testnet-mocks (every chain, BEFORE configure)

```bash
bash contracts/script/deploy-testnet.sh <slug> --phase testnet-mocks
```

`DeployTestnetMocks.s.sol`: faucet tokens/NFTs, their feeds, the price of the
network's gas token (`contracts/deployments/network-gas.json`), a registered
MockSwapAdapter, recorded under `.testnetMocks`. Never re-run without intent
(a second run deploys a second rig and orphans faucet balances); marker
`phase-testnet-mocks.done`. Check: `checkLiquidity(address)(uint8)` → 0 for
`.testnetMocks.liquidToken` / `.liquidToken2` (BNBTestnetDeploy.md §2).

### 3.6 configure (every chain, after testnet-mocks and after all Diamonds exist)

Before this phase, pin the approved position NFT pictures and set their env
vars (`NFT_CONTRACT_IMAGE`, the two `NFT_DEFAULT_IMAGE_*` and all fourteen
`NFT_IMAGE_<SIDE>_<STATUS>`: seventeen in all, none left unset). The files and the mapping are in DeploymentRunbook "0a. Position NFT
pictures"; testnet uses the same set and the same pinned CID as mainnet.

**Testnet sequencer feed (Arbitrum Sepolia).** To rehearse a sequencer outage,
deploy the switchable uptime feed first; configure then puts it in the price
guard. The admin key alone switches it (`setDown`, `setReadable`), and the
script refuses every mainnet. From `contracts/`:

```bash
forge script script/DeployTestnetSequencerFeed.s.sol \
  --rpc-url "$ARB_SEPOLIA_RPC_URL" --broadcast --slow
```

Leave it up and readable outside a rehearsal: while it is down or not readable,
and for one hour after, no price is trusted on that network.

```bash
bash contracts/script/deploy-testnet.sh <slug> --phase configure
```

Runs `DiamondConfigSpell.s.sol` (`ConfigureVPFIToken` — `setVPFIToken`, Base
`setCanonicalVPFIChain(true)`; `ConfigureOracle` — adopts the rig's wiring,
completes the PriceGuard entries under the testnet's zero delay, writes the PAA
quote list; `ConfigureRewardReporter`; the reward-custody activation, §5.4;
`ConfigureNFTImageURIs`) then
`ConfigureSanctionsOracle.s.sol` (testnet overlay) (`phase_configure`).

Read back (DeploymentRunbook "3b", "Post-step verification"):
`getRewardReporterConfig()` on every chain; on Base
`getExpectedSourceChainIds()`, `getMirrorRewardDeployment(421614|97)`,
`getCurrentLapseScheduleVersion()`; on mirrors `getBaseRewardDeployment()` ==
new Base Diamond; `getRewardRole()` (0 Base, 1 mirrors);
`getSanctionsOracle()` non-zero. An unset reward var only WARNs and skips on
testnet — check the readbacks.

### 3.7 Reward-custody activation (every chain) — part of `configure`, see §5.4

### 3.8 Settings restore, sanctions records, keeper role — MANUAL, see §5

### 3.9 launch — see §5.5 for the reward-cap ordering

```bash
bash contracts/script/deploy-testnet.sh <slug> --phase launch
```

`Launch.s.sol` prints each readiness check as `met / NOT MET / NOT CHECKED`;
on testnet refuses on any `NOT MET`, then the admin key unpauses (no handover)
(`phase_launch`; DeploymentRunbook `launch` row). Never unpause with `cast`.
Re-run the phase after any external unpause only to record.

### 3.10 verify

```bash
bash contracts/script/deploy-testnet.sh <slug> --phase verify
```

`[1]` sentinel reads, `[2]` exact facet count vs `.facetCount`, `[3]`
partial-fill flag, `[4]` pool `rateLimitAdmin`==governor and ≥1 lane, `[5]`
pause state + `Launch.s.sol report()`, `[6]` reward-pool funding (Base fails
if launched and unfunded) (`phase_verify`). Then the **manual per-lane limiter
read** in §4.3.

---

## 4. Cross-chain configuration (CCIP)

Source: DeploymentRunbook "2. Cross-chain CCIP wiring"; CcipCutoverRunbook.md
§3, §9; `ConfigureCcip.s.sol` header.

### 4.1 Order

1. `contracts` on every chain (deploys the CCIP stack via `DeployCrosschain`).
2. `ccip-wire` on every chain, any order (§3.3). Idempotent; re-run on partial
   failure. Requires `CCIP_LANE_CHAIN_IDS_<SLUG>`, `CCIP_GUARDIAN`,
   `CCIP_TOKEN_ADMIN_REGISTRY_<SLUG>`, `CCIP_REGISTRY_MODULE_OWNER_CUSTOM_<SLUG>`.

### 4.2 What `ConfigureCcip` wires (no separate manual step)

Every chain: `CcipMessenger` chain selectors, remote messengers, channels
`vpfi-reward`, `vpfi-buyback`, `vpfi-reward-budget`, `vpfi-return`
(hub-and-spoke with Base), guardian (`CCIP_GUARDIAN`) on every
`GuardianPausable`; TokenPool accepts ownership, governor as `rateLimitAdmin`,
one lane per remote with limits on (#3539/#3559), re-asserted via
`VpfiPoolRateGovernor`; `TokenAdminRegistry` CCT registration; Diamond
`setRepatriationTokenAdminRegistry` + `setRepatriationEndpoints` (Base
`(0, vpfiReturnReceiver)`, mirror `(vpfiReturnSender, 0)`); `TreasuryFacet`
messenger/buyback receiver; mirror `setRewardRemittanceReceiver`. Base:
`VaipakamRewardMessenger.setBroadcastDestinations`. Mirror:
`VPFIMirrorToken.setTokenPool`.

BNB: the node refuses a priority tip under 0.1 gwei. The precedent's first BNB
ccip-wire sent nothing because only the gas price was pinned. Since the
hardening fix of lesson 8, a pinned gas price pins the tip too
(`ETH_PRIORITY_GAS_PRICE`, which forge and cast read; `<SLUG>_PRIORITY_GAS_PRICE_WEI`
overrides it), and the run prints both. Every broadcast is followed by a
receipt check that stops at the first failed transaction (lesson 1).

### 4.3 Verification (CcipCutoverRunbook §9 + DeploymentRunbook `verify` row)

For every lane on every pool (the `verify` phase does not read limiter
config):

```bash
POOL=$(jq -r .vpfiTokenPool contracts/deployments/<slug>/addresses.json)
cast call $POOL 'getCurrentOutboundRateLimiterState(uint64)((uint128,uint32,bool,uint128,uint128))' <remoteSelector> --rpc-url "$<RPC_VAR>"
cast call $POOL 'getCurrentInboundRateLimiterState(uint64)((uint128,uint32,bool,uint128,uint128))'  <remoteSelector> --rpc-url "$<RPC_VAR>"
```

Expect `isEnabled==true`, capacity 50,000e18, rate ≈5.8e18/s; since #3559 the
bucket starts full. Also: `getSupportedChains()` = the lane set;
`getRepatriationTokenAdminRegistry()` non-zero on every Diamond; mirror
`VPFIMirrorToken.tokenPool()` == pool; Base
`getBroadcastDestinations()` lists 421614 and 97; VPFI registered in each
`TokenAdminRegistry`. Remote chain selectors: from `CCIP-INFRA-ADDRESSES.md`
or the messenger's `chainSelectorOf` (**UNVERIFIED** exact getter name;
CcipCutoverRunbook §9 names `chainSelectorOf` / `remoteMessengerOf`).

---

## 5. Post-deploy configuration the scripts do NOT do

All signed by `ADMIN_PRIVATE_KEY` while it still holds every role (no
handover). Order matters: §5.1–§5.4 before launch; §5.5 governs launch timing.

### 5.1 Sanctions — done by `configure`; carry forward the standalone records

- `ConfigureSanctionsOracle` sets the admin's `TestnetSanctionsOverlay` as the
  oracle (no manual call). Check `getSanctionsOracle()` and that the `launch`
  report's "sanctions oracle set" is met.
- **Manual:** re-add to each new `addresses.json` the standalone sanctions
  records saved in §2.4 (`sanctionsList`, `sanctionsDelistingTimelock`,
  `sanctionsClearanceAttestor`, `sanctionsOracleStandIn`) so the
  `ops/sanctions` services (they read the deployments bundle) keep working
  (hardening lesson 3). If the delisting/clearance route must be rewired to
  the new messengers, see `ConfigureSanctionsClearance.s.sol`,
  `DeploySanctionsDelisting.s.sol` (precedent ReleaseNotes-2026-11-04 BNB
  thread). The stand-in must be marked updated at least every 7 days or the
  automated delisting route closes (same thread). The plan has the exact
  steps: the chains listed under `sanctionsClearance.freshTimelocks` in the
  desired file get a new timelock in place of the recorded one, then the
  clearance is wired on every chain. Leave that list out to keep the recorded
  timelocks.

- A new admin wallet takes over the two carried contracts it has to own, the
  sanctions list and the oracle stand-in: before the tag, the admin before it
  takes its own roles off the list and sends `transferOwnership(<new admin>)`
  on each. The plan accepts both (`AcceptSanctionsHandover.s.sol`) after the
  preflights and before the first contract is deployed, and reads back that
  the admin owns them with nothing pending. With an unchanged admin that step
  sends nothing. The delisting delay contracts are not handed over: the plan
  makes new ones.

### 5.2 Keeper and bot roles (no handover path)

- Grant `KEEPER_ROLE` to the keeper EOA on every chain (precedent: "The keeper
  wallet holds the keeper role"):
  `cast send $D 'grantRole(bytes32,address)' $(cast keccak KEEPER_ROLE) <keeper EOA> --private-key "$ADMIN_PRIVATE_KEY" --rpc-url "$<RPC_VAR>"`
  (`LibAccessControl.KEEPER_ROLE = keccak256("KEEPER_ROLE")`). Gates the mirror
  commitment report, the asset-tier relay and a `ClaimFacet` keeper path.
- `WATCHER_ROLE` (gates `AdminFacet.autoPause`) goes only to the auto-pause
  watcher's own account, which may hold no other role (#4190,
  KeeperMachine.md section 4c). The deploy waits for no such account: while
  there is none, no bot gets the role, and the admin grants it later with the
  same call.
- `NOTIF_BILLER_ROLE` (`markNotifBilled`): **to nobody.** Nothing bills a
  notification and push alerts are off. The admin holds the role from the
  Diamond's initialization, so it gives it up on every chain (`roles.unheld`
  in `testnets.desired.json`; the deploy plan prints the step):
  `cast send $D 'renounceRole(bytes32,address)' $(cast keccak NOTIF_BILLER_ROLE) "$ADMIN_ADDRESS" --private-key "$ADMIN_PRIVATE_KEY" --rpc-url "$<RPC_VAR>"`,
  then read `hasRole` back as false. `readback.mjs` fails while any account
  holds it, the admin included. Undo: the admin grants it again.
- Base: the remittance keeper = keeper wallet (precedent; setter name
  **UNVERIFIED** — see AdminConfigurableKnobsAndSwitches.md reward sections).
- **`keeperAddress`** in each `contracts/deployments/<slug>/addresses.json`
  (the only manual artifact key; read by the app's Auto-lend card). Derive with
  `cast wallet address --private-key "$KEEPER_PRIVATE_KEY"` on the keeper
  machine, add the key, then re-export (§7) (DeploymentRunbook "Auto-lend keeper
  address (#625 WI-1)").

### 5.3 Terms of Service (`LegalFacet.publishTos`)

A fresh Diamond has `currentTosVersion==0`, which **disables the ToS gate**
(LegalFacet.sol `isTermsAccepted` notes). The Terms restart at **version 1**
with the fresh deploys (owner decision 2026-12-07, #4305): it is the only entry
in `apps/www/src/pages/terms/versions.ts`. Deploy `apps/www` first and check
`/terms/v1` and its fingerprint, then
`publishTos(1, <keccak hash from versions.ts>)` (ADMIN_ROLE; version must
strictly increase; hash non-zero) and read `getCurrentTos()` back
(GovernanceRunbook "Bumping the Terms of Service", "At a fresh deploy").
**On this deploy: arm it with version 1 on all three chains** (owner
decision, §12 item 5).

### 5.4 Reward-custody activation (every chain) — done by `configure`

The configure phase activates it itself (`DiamondConfigSpell` calls
`ActivateRewardCustody.fresh()` right after the reward role is set, under the
born-in pause). After its transactions are confirmed, the phase reads the
chain and writes `reward-custody-activated.json`
(`ActivateRewardCustody.recordFresh()`); if a run stopped in between, running
the phase again, or that entry alone, writes the missing record. Don't run the
script's own `run()` by hand after it: it refuses an active chain. Until activation `fundRewardPool` reverts `RewardCustodyNotActivated`.
The plan's two steps per chain only read it back:
`rewardCustodyActivated()==true`, `rewardCustodyHolder()` non-zero with code.
Commit `reward-custody-activated.json`. Extra `pause()` calls before launch
are harmless to the launch check (it reads the first-unpause record) —
**UNVERIFIED**, but the precedent launched after activation.

### 5.5 Rewards launch anchor, pool funding, reward-cap arming — gates `launch`

New since the last deploy (#3253, #3360 A+B; ReleaseNotes-2026-11-10 and -11;
`LibLaunchReadiness._rewardCapArmed`). `launch` now refuses on Base unless the
cap's first armed day D* is set, the reward clock runs, and today ≥ D*; on a
mirror unless Base's broadcast carrying D* has landed and today ≥ D*.

Order:
1. **Base: fund the pool** — `RewardCustodyFacet.fundRewardPool(amount)`
   (ADMIN; after activation; works while paused; pulls VPFI from the caller, so
   `approve(diamond, amount)` on the VPFI token first). Amount is the
   operator's decision (DeploymentRunbook "3b", "Fund Base's reward pool before
   Base's anchor"); **on this deploy: 100,000 VPFI, sourced from the treasury
   wallet through the admin** (§12 item 3). `SetInteractionLaunch` refuses Base's anchor while
   `getDeliveredFreshBound()` shows no headroom.
2. **Anchor, Base first, then mirrors, SAME value** (one-shot; a mirror on a
   different value has every day zeroed on Base):
   `bash script/with-env.sh --network testnet 'INTERACTION_LAUNCH_TIMESTAMP=<unix ts, 00:00 UTC> forge script script/SetInteractionLaunch.s.sol --rpc-url "$<RPC_VAR>" --broadcast'`
   (reads the Diamond from the artifact; `ADMIN_PRIVATE_KEY`). Precedent: the
   midnight UTC of the relaunch day.
3. **Base: arm D*** — no script exists:
   `cast send $BASE_D 'setGovernorCommitArmedFromDay(uint256)' <dayId> --private-key "$ADMIN_PRIVATE_KEY" --rpc-url "$BASE_SEPOLIA_RPC_URL"`
   One-shot; `dayId` must be > today's reward day (`getInteractionCurrentDay()`).
   Mirrors learn D* only from Base's broadcasts — no mirror-side arming
   (AdminConfigurableKnobsAndSwitches.md "Governor commitment arming").
4. **Wait until reward day D*** begins, then `--phase launch` on Base.
5. **Mirrors** launch only after Base (now unpaused) has finalized and
   broadcast a day after arming (keeper `REWARD_DAY_CLOSE_ENABLED`, or manual
   `closeDay` / `finalizeDay` / `broadcastGlobal`, which are `whenNotPaused`),
   that broadcast has landed (mirror ingress `onRewardBroadcastV3Received` is
   not pause-gated), and today ≥ D*. Base's `finalizeDay` while the mirrors are
   still paused (so not reporting) presumably waits out the reward grace —
   **UNVERIFIED**; read the mirror's `launch` report line "the fee-linked
   reward cap is armed before any loan", which names what is missing.

Consequence: a full mesh launch takes at least one to two UTC days.

### 5.6 Restore testnet operating settings (precedent, manual)

Read each from the archived Diamond and write onto the new one, then read
back (ReleaseNotes-2026-11-04; hardening lesson 6): service capacity on with
its deposit escrow bound (`serviceCapacityEscrow`), the 2% arming fee, solver
and keeper capacity curves, auto-extend, lender intents
(`LenderIntentFacet.setLenderIntentEnabled(true)`), the priority-routing perk
at 2 VPFI a credit; Base: fee entitlement, reward grace 43,200 s, remittance
keeper. Setter names: AdminConfigurableKnobsAndSwitches.md (sections "Full
VPFI tariff kill switch", "Standing-intent fill switch", "T-092 auto-lifecycle
kill switches", "Spend-gated perk configuration", "Reward grace seconds").
Exact calls: **UNVERIFIED**. Leave every other dark knob dark (that doc's "Dark
and dormant knobs are not 'unconfigured'").

**Then reconcile the artifact by hand before exporting** (hardening lesson 9).
`abi-sync` does NOT do this: `exportFrontendDeployments.sh` only copies each
existing `addresses.json` into the bundle and never reads the chain. For each
setting the artifact records, read it back from the new Diamond and write it
into that chain's `contracts/deployments/<slug>/addresses.json`, for example
the reward grace on Base:

```bash
g=$(cast call "$DIAMOND" 'getRewardGraceSeconds()(uint64)' --rpc-url "$BASE_SEPOLIA_RPC_URL")
jq --argjson g "$g" '.rewardGraceSeconds = $g' deployments/base-sepolia/addresses.json > /tmp/a.json \
  && mv /tmp/a.json deployments/base-sepolia/addresses.json
```

Only then run `abi-sync`, and check `git diff packages/contracts/src/deployments.json`
shows the restored values.

### 5.7 Optional

- `ProtocolBroadcastFacet.topUpBroadcastBudget()` (payable) on Base so tier
  pushes reach mirrors (code defers, not reverts, when empty — §11).
- `ConfigFacet.setMirrorTierMaxAgeSec` on mirrors (default 60 days).
- Periodic interest, auto-lend/refinance flags: ship off; owner decision.
- Nothing to do for: PriceGuard (built in DeployDiamond, completed by
  ConfigureOracle), ProtocolRegistry (seeded at construction), VaultBeacon,
  PositionNFT, LaunchGate (deployed in `contracts`), feed
  registry testnet delay (DeployFeedRegistry), treasury (immutable), matcher
  flag (on). The DeployDiamond comment saying swap adapters etc. "join through
  the registry's delayed add" and a "vault registry seeded" launch check is
  stale (§11).

---

## 6. Role handover on testnet

**Decision required.** The precedent deploys (Oct and 3–4 Nov 2026) did **no
handover** on any testnet ("Both remain owned by the admin key; there was no
governance handover, as on every testnet"), and CcipCutoverRunbook §4 says
"Testnet rehearsals stay deployer/admin-owned — no governance handover".
`deploy-testnet.sh` nevertheless carries `handover` / `handover-gate`, and
GovernanceRunbook "Testnet rehearsal" walks it with `TIMELOCK_MIN_DELAY=3600` and `TIMELOCK_STANDARD_DELAY=3600`.
**Recommendation: skip it** on the live testnets (after it, every setting —
including §5 — needs a Timelock proposal; the keeper/bot roles must then be
granted by the handover itself).

If the owner chooses to rehearse it (only after §5 is complete):

```bash
bash contracts/script/deploy-testnet.sh <slug> --phase handover --confirm-i-have-multisig-ready
```

`Handover.s.sol` (header and `HandoverPlan.sol`): DEFAULT_ADMIN_ROLE →
Timelock; EMERGENCY_REVOKER_ROLE → governance Safe; ADMIN/ORACLE/RISK/
VAULT/UNPAUSER → Timelock; PAUSER → Pauser Safe; ERC-173 → Timelock;
KEEPER/WATCHER → `KEEPER_ADDRESS`/`WATCHER_ADDRESS` (zero = unheld); NOTIF_BILLER
unheld; first leg of every owned contract's
transfer (CCIP stack, VPFI token, feedRegistry, vaultBeacon, positionNFT,
protocolRegistry, priceGuard, swap adapters, satellites, sanctions contracts)
→ Timelock; guardians → Pauser Safe (`_rotateGuardians`); CCT admin
`transferAdminRole` → Timelock; admin renounces every role last.

Then, through the Governance Safe: `TimelockController.schedule(target, 0,
acceptOwnership(), 0, salt, delay)` → wait → `execute(...)` for every target
that is actually pending (`pendingOwner()==timelock`, pool by event log), and
`acceptAdminRole(<vpfiToken>)` on the `TokenAdminRegistry` if pending
(GovernanceRunbook "5. Safe-schedule acceptOwnership()"). Then:

```bash
bash contracts/script/deploy-testnet.sh <slug> --phase handover-gate
```

Read-only; rebuilds every role holder from events, checks owners, pending
owners, guardians, CCT admin, Timelock delay/proposer/canceller
(`HandoverGate.s.sol`; GovernanceRunbook "6. Readback verification"). After a
handover, `--phase launch` prints a Timelock `scheduleBatch`/`executeBatch` for
`AdminFacet.launch(...)` instead of unpausing, and the launch must be the
Timelock's next call.

---

## 7. Off-chain

### 7.1 Export deployments + ABIs (after all on-chain steps, incl. §5.2 keeperAddress)

```bash
bash contracts/script/deploy-testnet.sh base-sepolia --phase abi-sync
# = exportFrontendAbis.sh + exportFrontendDeployments.sh
#   + exportAbis.sh (only if ../vaipakam-keeper-bot exists) + exportTenderlyAlerts.sh <slug>
pnpm --filter @vaipakam/app exec tsc -b --noEmit
pnpm --filter @vaipakam/keeper exec tsc -p . --noEmit
pnpm --filter @vaipakam/indexer exec tsc -p . --noEmit
pnpm --filter @vaipakam/agent exec tsc -p . --noEmit
```

(CLAUDE.md "Deployments sync", "Frontend ABI sync"). `exportFrontendDeployments.sh`
folds only chains listed in `.active-chains` (no change needed).

### 7.2 Keeper-bot ABI sync (CLAUDE.md "Keeper-bot ABI sync")

From a clean checkout: `cd contracts && forge build --skip test && cd ..`
then `KEEPER_BOT_DIR=../vaipakam-keeper-bot bash contracts/script/exportAbis.sh`;
in the bot repo review `git diff src/abis/`, `npm run typecheck`, commit
"Sync ABIs with vaipakam@<commit>". (The precedent left this uncommitted.)

### 7.3 Commit and merge

Commit on a branch, PR to `main` (CLAUDE.md "Codex PR-review policy", release
note fragment under `docs/ReleaseNotes/unreleased/`, e.g. the precedent's
`deploy-allwaves-base-arb-testnets.md`):
`contracts/deployments/archive-manifest.json`,
`contracts/deployments/<slug>/{addresses.json, deployment_source.json,
storage-layout.json, storage-layout.anchor.json, reward-custody-activated.json}`,
`packages/contracts/src/{deployments.json, _deployments_source.json, abis/}`,
`ops/tenderly/generated/`. (`.markers/`, `.history/`, `.archive/` are
gitignored.)

Merging matters operationally: **the keeper machine deploys `main`** (its
update timer pulls CI's build every 5 min; KeeperMachine.md §1), and Workers
Builds auto-deploys Workers on merge (CLAUDE.md "Migrations apply BEFORE code
ships").

### 7.4 Workers — indexer FIRST

```bash
bash contracts/script/deploy-testnet.sh base-sepolia --phase cf-indexer --fresh
bash contracts/script/deploy-testnet.sh base-sepolia --phase cf-keeper
bash contracts/script/deploy-testnet.sh base-sepolia --phase cf-agent
bash contracts/script/deploy-testnet.sh base-sepolia --phase cf-app
bash contracts/script/deploy-testnet.sh base-sepolia --phase cf-www   # NEEDS DECISION first: §11 item 6
```

(Each `cf-*` deploys the whole Worker once; the slug only selects which RPC
secret is checked — run `cf-indexer`/`cf-agent`/`cf-keeper` with each slug, or
check the other secrets by hand.)
- `cf-indexer`: `apps/indexer` `pnpm run deploy` = `deploy-shared-d1.mjs
  apply`: applies `vaipakam-warm` migrations, verifies, seeds retired Diamonds
  from the committed manifest, publishes. The indexer's first pass under the
  new bundle resets the chain's rows and restarts from the new `deployBlock`
  (epoch). Never seed or edit `indexer_cursor` by hand.
- `cf-keeper`: applies `vaipakam-keeper-db` migrations and publishes the
  Worker, which only serves as the migration applier; the keeper itself runs
  on the always-on machine and declines until the indexer adopts the same
  Diamond (KeeperMachine.md §2, §4a).
- `cf-agent`: verify-mode; publishes even with a pending migration (#3115).
- `cf-app`: `pnpm run deploy` (sets `REQUIRE_INDEXER_ORIGIN=1`). Read the
  printed #1854 advisory.
- Also deploy, outside the wrapper: `apps/alpha05` (`pnpm --filter <alpha05
  package> run deploy`), `ops/mesh-watcher` (reads the deployments bundle) —
  through their package scripts, never bare `wrangler deploy` (CLAUDE.md "Live
  testnet review"). Package names: **UNVERIFIED**.
- `ops/sanctions` services on their machine pick up the new bundle per their
  own README — **UNVERIFIED** procedure.

### 7.5 Keeper machine arming

(KeeperMachine.md §4–§5.) Flags live in `/etc/vaipakam/keeper.env` on the
machine (not Cloudflare). Each arming is an **owner decision**; arm one at a
time and watch `journalctl -u vaipakam-keeper -f` for `chains resolved: …`,
no `tick declined`, and the pass's `done in` line. Re-arm what the precedent
ran and what the new Diamonds need, notably: `KEEPER_ENABLED`,
`REWARD_DAY_CLOSE_ENABLED` (needed for §5.5 step 5 unless done by hand),
`REWARD_REMIT_ENABLED` + `REWARD_REMIT_ACK_ENABLED` (re-arm after §2.4 drain),
`REWARD_COMMIT_ENABLED`, `PRICE_CHECKPOINT_ENABLED` (without it every forced
sale uses the full slippage cap and guarded offers cannot fill),
`PERIODIC_SETTLE_ENABLED`, `GRACE_DEFAULT_ENABLED`, `PROTECTED_ACCOUNT_ENABLED`
(+ `PROTECTED_LOCK_ENABLED`, `PROTECTED_ALERTS_ENABLED`),
`VAULT_BEACON_UPKEEP_ENABLED`, and the rest listed in KeeperMachine.md §5
step 3. Note: `docs/ops/KeeperMachine.md` currently contains unresolved merge
markers (lines 333–416) — read both halves.

**Arm the price checkpoint first, then wait about two hours before the first
match (#4859).** Every fill from an Auto-lend slot (the keeper's
`matchIntent` and a borrower's instant borrow, and `previewIntent`, which asks
the same rule) refuses `PairNoCheckpoint` until the hourly price checkpoint
pass has written both assets' records for **the two completed UTC hours
before the current one**. The slot's calm check is on unless its owner turned
it off. A fresh Diamond has no records. So, on each network:

1. Arm `PRICE_CHECKPOINT_ENABLED` first, before the matcher's passes, and
   check its `done in` line in the journal.
2. Give the pass something to checkpoint. It records only the assets that
   something reads a checkpoint for: a funded Auto-lend slot with the calm
   check on, an active loan, or an open offer with the price guard, each with
   two ERC-20 legs. On an empty Diamond its journal line says `not worked this
   run` and nothing is recorded. So create and fund the slot for the pair you
   will match first (for the readiness run in §8 item 10, starting the run
   does this: its first step funds its own slot, and its match wait covers
   the two hours), then confirm in the journal that both of the pair's assets were
   recorded.
3. Plan the first match about two hours after those first records, not
   after arming the flag. The rule reads the
   checkpoints of the two UTC hours before the current one, and a checkpoint
   written at any minute of an hour counts for that hour. Example: the first
   checkpoint is written at 05:20 UTC (hour 05) and the next at 06:00
   (hour 06), so matching can pass from 07:00 UTC. An hour the pass misses
   pushes this back by an hour, so check that it writes every hour.
4. Until then, a borrow request that `previewIntent` refuses with
   `PairNoCheckpoint` is the protection working, not a fault. Do not turn
   the protection off to hurry the first match.

Seen on Arbitrum Sepolia on 2026-12-21: the preview refused until both
records existed, passed at 08:00 UTC, and the keeper matched at 08:00:13 UTC.

---

### 7.6 After the warm-up: the switches that need an earned tier

A tier is earned by the keeper's hourly readings and never given by hand, so
on a fresh network every asset starts with none. Two switches refuse loans on
such an asset. They are off at the deploy and go on later, per network:

- `ConfigFacet.setRiskAccessGateEnabled(true)`, the vault risk levels;
- `ConfigFacet.setDepthTieredLtvEnabled(true)`, the loan limits by tier.

1. **Keeper operator, at section 7.5:** arm the readings. They are the warm-up.
2. **Keeper operator, each day:** read `getEffectiveLiquidityTier` for each
   test asset. The loan limits need tier 1 or higher on every test asset,
   and the price-impact census taken (`SlippageCensusGuide.md`). The risk
   levels need every asset a default vault must be able to use to hold the
   tier the default level asks for. An asset that never gets there on the
   test markets is a finding to report, not a reason to skip the step.
3. **Whoever runs the deploy:** in `deployments/testnets.desired.json`, move
   the switch from `switches` to a `settings` row with the value `true`, in a
   reviewed change.
4. **The testnet admin (`ADMIN_ADDRESS`):** send that row's two commands, the
   setting and its readback, as the plan prints them.

## 8. Verification and smoke tests

1. `--phase verify` green on every chain (§3.10) + per-lane limiter reads
   (§4.3).
2. Launch report all `met` (as `phase_verify` runs it; by hand, from `contracts/`:
   `bash script/with-env.sh --network testnet 'CHAIN_SLUG=<slug> forge script script/Launch.s.sol --sig "report()" --rpc-url "$<RPC_VAR>"'`,
   which reads the settings file and then the secrets).
3. Reward reads (DeploymentRunbook "3b" post-step verification): identical
   `getInteractionLaunchTimestamp()` on all chains; Base
   `getDeliveredFreshBound()` remaining > 0.
4. ChainByChainChecks.md §1–§5b (structure only — its expected counts are
   stale, §11; access-control expectations in §2 assume a handover).
5. Indexer: `GET <indexer origin>/health/ingest` names the NEW Diamond per
   chain; cursor advancing:
   `cd apps/indexer && npx wrangler d1 execute vaipakam-warm --remote --json --command "SELECT chain_id, last_block, datetime(updated_at,'unixepoch') FROM indexer_cursor WHERE kind='diamond' ORDER BY chain_id;"`
   (DeploymentRunbook "Post-deploy verification").
6. Keeper journal: `Diamond changed … reset private …` once per chain, then
   normal ticks.
7. Live-fork check of the deployed bytecode (does not touch the live chain):
   `anvil --fork-url "$BASE_SEPOLIA_RPC_URL" --chain-id 84532`, then
   `cd contracts/script/fork-scenarios && npm ci && node run-all.mjs`
   (its README).
8. Do **NOT** run `PositiveFlows*`/`PartialFlows`/`NegativeFlows`/`Sepolia*`
   against the live Diamonds — they re-point the oracle/sanctions to mocks;
   they refuse unless `REHEARSAL_ALLOW_CHAIN_ID` is set (DeploymentRunbook
   "3. Smoke tests").
9. App live review (CLAUDE.md "Live testnet review is part of
   definition-of-done"): confirm `app.vaipakam.com` and the `workers.dev` URL
   serve the same `/assets/index-*.js`; drive the features end to end with the
   dev test wallets (Playwright driver; `apps/app/e2e/live/`,
   `run-live-batch.mjs`); never review `alpha02`.
10. **Auto-lend automation readiness, per network (#4858).** A network counts
    as automation-ready only after one full Auto-lend lifecycle has run on it,
    driven by our own live driver (`apps/app/e2e/live/`). In order:
    - the keeper matches a borrow request against a lender's Auto-lend slot;
    - the borrower repays part of the loan, and the keeper re-commits the held
      payment to the slot;
    - the borrower repays the rest, and the keeper rolls the closed loan's
      funds back into the slot;
    - the keeper opens a second loan from the slot, which needs the rolled
      funds, with no new lender funding.

    A keeper scan alone does not show that returned money is lent again.
    Run this only after the price checkpoints allow matching (§7.5). The
    per-network gas pricing check (#4855) must pass, and `/keeper/steps` must
    show the match, recommit and roll steps armed with no named refusal.
    Record the network, Diamond, transaction hashes and the slot's available
    balance at each stage. The Arbitrum Sepolia run of 2026-12-21 (loans 10
    and 11) is the reference.

---

## 9. Recovery from a mid-flight failure

- **Never `forge script --resume`** the storage-layout-checked scripts
  (`DeployVPFIToken`, `DeployCrosschain`, every in-place refresh script) —
  resume sends the saved plan without running the checks (CLAUDE.md
  "Storage-layout guard"; `deploy-testnet.sh` comment above `[2]`).
  `deploy-testnet.sh` itself has no `--resume`.
- **`contracts` failed mid-DeployDiamond** (e.g. out-of-gas cut): the phase
  marker is not written, a half-built Diamond is on chain, and the manifest's
  live-publication marker may still be held. Recover (hardening lesson 2):
  confirm no forge child is running; end the marker with the run's token
  `node packages/contracts/scripts/archive-manifest.mjs live-end contracts/deployments/archive-manifest.json <slug> <token> [<addresses.json>] [--force]`;
  record any on-chain half-built Diamond in the manifest (precedent recorded
  `0xA610…21E6`); restore/aside artifacts as needed; re-run `contracts` with
  `--fresh` (raise `FORGE_GAS_MULTIPLIER`). The script's `live-begin` refusal
  message names the condition.
- **`contracts` failed after DeployDiamond** (Timelock/VPFI/Crosschain):
  simplest testnet recovery is a full `--fresh` re-run (only gas is lost).
  Piecewise re-running individual scripts needs the live-publication token
  env (`VAIPAKAM_LIVE_PUBLICATION_TOKEN`) — **UNVERIFIED**, avoid.
- **ccip-wire**: idempotent, re-run. **configure / handover / testnet-mocks /
  contracts**: markers refuse re-runs; remove the marker only after reading
  the on-chain state and receipts (a second `testnet-mocks` deploys a second
  rig).
- **Hung tx (BNB)**: gas price pinned to 1 gwei; tip trap §4.2; check
  receipts before re-running.
- **Stale RPC estimate reverts** (dRPC): switch RPC and re-run the phase.
- `deploy-chain.sh --resume` exists for the one-shot script only (DeploymentRunbook
  "4. Recovery from a mid-flight failure"); not used here.

---

## 10. Checklist

- [ ] Clean `main` worktree, `pnpm install`, Node 22, forge v1.10.1.
- [ ] The settings file merged and `.env` complete (§1.2); Secrets Store RPCs present; accounts funded.
- [ ] `bash script/build-and-regress.sh` green (chunks); `predeploy-check.sh` green.
- [ ] Owner OK: orphan prior Diamonds; drain Base remittances (nonce/reservations settled); keeper remit flags disarmed.
- [ ] Recorded the old operating settings (§2.4 item 5); `--fresh` carries `keeperAddress` and the sanctions records and archives `reward-custody-activated.json` itself.
- [ ] `preflight` ×3.
- [ ] `contracts --fresh` Base, Arb, BNB; paused; treasury; clean stamp.
- [ ] Settings file: `REWARD_EXPECTED_SOURCE_CHAIN_IDS`, lane lists (reward deployments come from the records).
- [ ] `ccip-wire` ×3; limiter reads per lane.
- [ ] BNB `swap-adapters`.
- [ ] `testnet-mocks` ×3; mocks Liquid.
- [ ] `configure` ×3; reward/sanctions readbacks.
- [ ] Reward custody read back as active ×3, and its record names the new Diamond (`configure` activates it).
- [ ] KEEPER_ROLE (+ others as decided); `keeperAddress`; sanctions records; settings restored.
- [ ] (Optional) ToS; broadcast budget.
- [ ] Base: fund pool → anchor (Base, then mirrors, same ts) → arm D* → wait → `launch` Base.
- [ ] Day close/broadcast reaches mirrors → `launch` Arb, BNB.
- [ ] `verify` ×3.
- [ ] (Only if decided) handover → acceptOwnership via Timelock → handover-gate.
- [ ] `abi-sync`; typechecks; keeper-bot sync; commit; PR; merge.
- [ ] `cf-indexer` → `cf-keeper` → `cf-agent` → `cf-app` → `cf-www`; alpha05; mesh-watcher.
- [ ] Indexer `/health/ingest` new Diamonds; keeper ticks clean; arm keeper flags one by one (owner OK).
- [ ] `PRICE_CHECKPOINT_ENABLED` armed first on each network, a funded slot on the first pair, and the first match planned about 2 h after that pair's first checkpoints (§7.5).
- [ ] Fork-scenarios run; live app review on the deployed build.
- [ ] Auto-lend lifecycle readiness run per network (§8 item 10): match, partial repay, recommit, repay, roll, re-lend from rolled funds.

---

## 11. Doc-vs-code disagreements and stale material found

1. **Active chain set.** DeploymentRunbook "Mainnet rehearsal" / "1. Per-chain
   deploy" use Base ↔ Arb + **OP Sepolia** via `deploy-chain.sh`; the code's
   `.active-chains` is Base, Arb, **BNB**, and the tiered `deploy-testnet.sh`
   is the rehearsal script. `deploy-chain.sh` skips configure / mocks /
   sanctions / launch.
2. **NEEDS DECISION.** **Handover on testnet.** CcipCutoverRunbook §4 ("no governance handover")
   vs GovernanceRunbook "Testnet rehearsal" and the `handover` phase. Precedent:
   none. `deploy-testnet.sh`'s own header ("What this script does NOT do: Role
   rotation") contradicts its `handover` phase.
3. **`CCIP_GUARDIAN`**: optional in CcipCutoverRunbook §2.2; required by
   `phase_ccip_wire` and `ConfigureCcip`.
4. **Node version**: runbook says 20+; root `package.json` requires ≥22.
5. **Keeper/agent with pending migrations**: `deploy-testnet.sh` comments
   (header for cf-indexer, `phase_cf_indexer`) say they "refuse to publish";
   CLAUDE.md and the runbook phase table say they publish anyway (#3115).
6. **NEEDS DECISION.** **`cf-www`** runs `pnpm run build && pnpm exec wrangler deploy` — bypasses
   the package script (no prerender, no commit stamp), against CLAUDE.md
   "Deploy through the package script, never a bare wrangler deploy".
7. **`cf-keeper` comment** calls the Worker the "autonomous HF-liquidation
   Worker"; the keeper runs on the machine and the Worker's `scheduled`
   declines (KeeperMachine.md §2). CLAUDE.md lists keeper arming flags as
   Cloudflare secrets; KeeperMachine.md puts them in `/etc/vaipakam/keeper.env`.
8. **DeployDiamond.s.sol comment** (step 5c-ii) says swap adapters etc. join
   the ProtocolRegistry by delayed add and that launch checks "vault registry
   seeded"; no such check exists in `LibLaunchReadiness` (it checks "vault
   endpoints match"), and `RegistryKeys.SWAP_ADAPTERS` is referenced nowhere
   else in `src/`.
9. **T-087 broadcast budget**: DeploymentRunbook says budget exhaustion
   reverts the deposit/withdrawal; `ProtocolBroadcastFacet` emits
   `TierPushDeferred(…Budget)` and returns.
10. **DeploymentRunbook "4. VPFI token wiring"** names
    `DeployVPFICanonical.s.sol`, `DeployVPFIMirror.s.sol`,
    `WireVPFIPeers.s.sol` — none exists. BaseSepoliaDeploy.md §3–§11 and
    BNBTestnetDeploy.md §3–§10 are LayerZero-era (bannered).
11. **"How addresses get persisted"** table lists `DeployTestnetLiquidityMocks`
    keys; the current rig is `DeployTestnetMocks` (`.testnetMocks`), and the
    table omits `vaultBeacon`, `positionNFT`, `protocolRegistry`, `priceGuard`,
    `feedRegistry`, `rewardCustodyHolder`, sanctions keys.
12. **ChainByChainChecks.md §1** expects 29 facets; the precedent Diamonds had
    109 + diamond-cut (the `verify` phase uses `.facetCount`).
13. **DeploymentRunbook "0. Pre-flight"** says `forge build` / `forge test`
    bare — contradicts CLAUDE.md (viaIR ceiling; use `--skip test` and
    `run-regression.sh`).
14. **Fixed:** `--fresh` now archives `reward-custody-activated.json` and
    carries `keeperAddress` and the standalone sanctions keys (hardening
    lesson 3).
15. **Fixed:** mirror custody activation reads the mirror's `.vpfiMirror`
    through `Deployments.readVpfiToken` (hardening lesson 5).
16. **Fixed:** a pinned gas price pins the priority tip too, and the mock
    rig reads the same `<PREFIX>_WETH_ADDRESS` as the oracle (hardening
    lesson 8).
17. **`SetInteractionLaunch.s.sol` header** says `<CHAIN>_DIAMOND_ADDRESS` is
    required; the code reads the artifact (`Deployments.readDiamond()`).
18. **`docs/ops/KeeperMachine.md`** carried unresolved git conflict markers
    at `866110925`; #3695 removed them.
19. **`phase_contracts` "Next:"** list omits testnet-mocks, configure, custody,
    launch; `phase_verify` ends "Continue with the role-rotation ceremony"
    though testnets skip it.
20. **`preflight` requires `VPFI_OWNER`/`VPFI_TREASURY`/`VPFI_INITIAL_MINTER`**,
    which `DeployVPFIToken` does not read (it reads `ADMIN_ADDRESS`,
    `TREASURY_ADDRESS`).

## 12. Owner decisions for this deploy (2026-11-16)

The owner answered the open questions on 2026-11-16, for testnet and testing
purposes. They are the inputs for the next fresh testnet deploy; the deploy
itself had not been started when they were recorded.

**When the deploy may start (owner, 2026-11-16):** only after ALL contract
engineering work in every thread is finished and merged. Before starting,
confirm with the owner that no contract change is still open in any thread;
then take `main` at that point as the deploy's commit (§1.1).

1. **Abandon the live offers and loans on the current Diamonds: yes.** They
   exist only for testing. Pass `--confirm-orphans-prior-onchain-state` to the
   `contracts --fresh` phase on each chain (§2.4 item 2). The remittance drain
   (§2.4 item 1) still runs first.
2. **Role handover: skip it.** The testnets stay admin-owned; do not run the
   `handover` or `handover-gate` phases (§6). §11 item 2 is settled by this.
3. **Base reward pool: 100,000 VPFI, from the treasury wallet**
   (`TREASURY_ADDRESS` in the settings file). `fundRewardPool` is ADMIN-only
   and pulls from its caller, and the treasury wallet is not the admin, so:
   first check the treasury holds at least 100,000 VPFI on Base Sepolia
   (`balanceOf`), then transfer 100,000 VPFI from the treasury wallet to the
   admin wallet (signed with the treasury wallet's own key; it is not in
   `contracts/.env`), then, as admin, `approve(diamond, 100000e18)` and
   `fundRewardPool(100000e18)` (§5.5 step 1). Read `getDeliveredFreshBound()`
   afterwards. The pool's funding then records the admin as payer; the
   treasury-to-admin transfer is the visible first leg.
   **Replaced on 2026-12-24 for test networks:** the 100,000 VPFI are newly
   minted to the admin, who puts them into the pool; the treasury is
   untouched. `rewards.poolFundedFrom` in the desired file says `MINT`, and
   the plan has the steps (the admin takes the minting right for that one
   mint and gives it back). A main network's file may not say so.
4. **Rewards start: as soon as all three chains are deployed; Arbitrum
   Sepolia and BNB testnet may launch after Base Sepolia.** Concretely:
   once `contracts`, `ccip-wire`, `testnet-mocks`, `configure` and custody
   activation have landed on all three chains, set the anchor to 00:00 UTC
   of that day (the same value on all three, Base first, §5.5 step 2), and
   arm D\* to the EARLIEST day the contract accepts, which is the next reward
   day (`dayId` must be greater than today's, §5.5 step 3). So rewards start
   at the next 00:00 UTC: Base launches then, and the mirrors follow once
   Base's day broadcast reaches them (§5.5 steps 4–5).
5. **Terms of Service gate: on, version 1, on all three chains.** After the
   contracts exist and `apps/www` serves `/terms/v1`, set
   `publishTos(1, <hash>)` on each Diamond (§5.3). The Terms restarted at
   version 1 for the fresh deploys (owner decision 2026-12-07, #4305); the
   earlier test editions 1 to 4 are not served any more and git keeps their
   texts. The hash is the keccak256 of `docs/Terms/TermsOfService.md`; on
   2026-12-07 it was
   `0xc532127269b264af1f4c6549739a7c5687e7f8a8a56f2c8aff30a8f3242e405a`.
   Recompute it at deploy time; if the file changed, stop and ask. Read
   `getCurrentTos()` before (expect 0) and after (expect 1 and the hash).
6. **Keeper: arm the same passes as are armed now, plus the hourly price
   checkpoint (`PRICE_CHECKPOINT_ENABLED`); grant `WATCHER_ROLE` only to the
   auto-pause watcher's own account (§5.2).** Before the deploy, record the flags currently set
   in the keeper machine's `/etc/vaipakam/keeper.env` (KeeperMachine.md), so
   the same set is re-armed one at a time afterwards (§7.5).
   `NOTIF_BILLER_ROLE` goes to nobody (2026-12-23; it was on this list
   before): push alerts are off, and nothing bills.
7. **Sanctions delisting route: rewire it after all three chains exist, as
   last time** (§5.1), and re-record the standalone sanctions contracts in
   each `addresses.json`.
