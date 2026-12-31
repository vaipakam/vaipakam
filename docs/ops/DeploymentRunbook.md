# Deployment Runbook

Step-by-step procedure for a fresh deployment of the Vaipakam Diamond on a target chain, including cross-chain reward plumbing.

Audience: release engineer + signing multisig.

> **T-068 status banner (added 2026-05-23).** This runbook predates
> T-068's migration of the cross-chain layer from LayerZero to
> Chainlink CCIP (PR #46, merged 2026-05-18). The Diamond-side
> deployment, ABI sync, JSON wiring, multisig handover, and
> per-phase orchestration logic in §1-§8 are all still current.
>
> The **cross-chain sections** below (§9 LayerZero security watcher;
> any §3-§5 step that references `ConfigureLZConfig.s.sol`,
> `DeployVPFIMirror.s.sol`, `DeployVPFIBuyAdapter.s.sol`,
> `DeployRewardOAppCreate2.s.sol`, `WireVPFIPeers.s.sol`, `lzEid`,
> `lzEndpoint`, or any DVN env var) describe the **pre-T-068
> LayerZero architecture** and are deprecated. The current cross-
> chain deploy + wiring is two scripts:
>
> 1. **`DeployCrosschain.s.sol`** — per-chain, deploys `CcipMessenger`,
>    `VaipakamRewardMessenger`, `VpfiPoolRateGovernor`, `VPFIMirrorToken`
>    (mirrors), the stock CCIP `LockReleaseTokenPool` /
>    `BurnMintTokenPool`, and (canonical chain) the buyback-remittance
>    receiver. (The cross-chain fixed-rate buy pair — `VpfiBuyAdapter`
>    on mirrors / `VpfiBuyReceiver` on Base — was removed with the
>    on-chain issuer sale, #687-A; any BuyAdapter step below is
>    historical.)
> 2. **`ConfigureCcip.s.sol`** — channel peers, lane rate limits,
>    `TokenAdminRegistry` registration, guardian wiring. Idempotent.
>
> **Amendment — the last of the LZ residue is now gone from the code.**
> `lzEid` is no longer written into `addresses.json` (the eid resolver
> that produced it is deleted), so it will not appear in any new
> deployment artifact or in the consolidated `deployments.json` bundle;
> `.env.example` no longer carries `LZ_ENDPOINT_*`, `LOCAL_EID`,
> `BASE_EID`, `REMOTE_EID` or the fixed-rate-buy block, and it now
> documents the `CCIP_*` variables the current deploy actually requires
> — four of which have no default and abort the run if unset. The
> pre-deploy gate's LayerZero-residue guard was widened to cover all of
> that, `.env.example` included. Prose that *explains* the migration is
> deliberately still allowed.
>
> See [`docs/adr/0004-ccip-over-layerzero.md`](../adr/0004-ccip-over-layerzero.md)
> for the migration rationale and
> [`contracts/RUNBOOK.md`](../../contracts/RUNBOOK.md) for the CCIP
> deploy sequence. The LayerZero-era subsections below stay in place
> as a historical reference; a structured rewrite of this runbook to
> CCIP-only is tracked under a follow-up card.

---

## TL;DR — pick the right script

> **Full fresh testnet deploy:** follow
> [`TestnetFreshDeployGuide.md`](TestnetFreshDeployGuide.md), the
> end-to-end operator guide for the active testnet set (Base Sepolia,
> Arbitrum Sepolia, BNB testnet): the pre-deploy gate, every
> `deploy-testnet.sh` phase in order, the manual steps the scripts do not
> perform, the reward-launch ordering, the off-chain steps, and the places
> where this runbook and the code disagree.

Three deploy scripts after the 2026-05-10 modernization sweep
(see ReleaseNotes-2026-05-10.md for the full story):

| Target | Script | Notes |
|---|---|---|
| Local dev (anvil) | `bash contracts/script/anvil-bootstrap.sh` | Full local playground — diamond + mocks + Multicall3 etch + Range Orders flags ON + seed offers + ABI/JSON sync (one command). |
| Testnet one-shot (anvil + dev quick-loop) | `bash contracts/script/deploy-chain.sh <chain-slug> [flags]` | Auto-chains every step. Stage 3/4-aware: deploys two SPAs (`apps/app`, `apps/www`) + three Workers (`apps/keeper`, `apps/indexer`, `apps/agent`). Refuses mainnet slugs. |
| Testnet rehearsal-grade (mirrors mainnet ceremony) | `bash contracts/script/deploy-testnet.sh <chain-slug> --phase <phase>` | Same tiered phase model as mainnet; lifted dirty-tree refusal; adds `--phase pause-rehearsal` (sub-5-min N-chain simultaneous-pause drill). Use this for the actual testnet rehearsal cycle, NOT deploy-chain.sh. |
| Cross-chain CCIP wiring | `bash contracts/script/deploy-{testnet,mainnet}.sh <chain-slug> --phase ccip-wire` | Run on each chain ONCE after EVERY chain's `contracts` phase has landed (that phase deploys the CCIP stack via `DeployCrosschain.s.sol`). Runs `ConfigureCcip.s.sol`, which reads every chain's `deployments/<slug>/addresses.json` and registers chain selectors, remote messengers, channel peers, the per-lane VPFI TokenPool rate limits (through the bounds-checked `VpfiPoolRateGovernor`), and the `TokenAdminRegistry` CCT registration. Idempotent. (The LayerZero-era `deploy-peers.sh` script and the Buy lane are gone — T-068 / #687-A.) |
| Mainnet | `bash contracts/script/deploy-mainnet.sh <chain-slug> --phase <phase>` | Tiered. Each phase is a deliberate operator action. Refuses `--phase pause-rehearsal` (testnet-only drill). Refuses testnet slugs. |
| Production incident lever | `bash contracts/script/pause-all-chains.sh [--check\|--unpause-calldata]` | Standalone (not a deploy phase). Walks every chain's `deployments/<slug>/addresses.json`, prints `pause()` calldata for the operator to fan out across N Pauser-Safe UIs in parallel. `--unpause-calldata` prints the inverse; after handover (`POST_HANDOVER=1`) it is the Timelock operation, naming the pause in force on each contract, read over that chain's RPC, and it fails if one can't be read. 5-minute budget tracked via the run sentinel; `--check` reads `paused()` post-fact and reports elapsed vs budget. |

### Mainnet / testnet phases (deploy-{mainnet,testnet}.sh)

| Phase | Confirm flag | Description |
|---|---|---|
| `preflight` | — | Read-only. RPC chainId, deployer balance, env-var presence, WETH-pull validation on bnb/polygon. Always run first. |
| `contracts` | `--confirm-i-have-multisig-ready` | Deploys Diamond + Timelock + LaunchGate + VPFI lane + Reward OApp. The LaunchGate (`DeployLaunchGate.s.sol`, #945) is a stateless, ownerless contract at a deterministic CREATE2 address; the Timelock launch batch calls it to re-check readiness when it executes, and a re-run is a no-op. Step `[1b]` runs `predeploy-check.sh` right after the `forge build` — the deploy-sanity forge suite (`test/deploy/*`: facet EIP-170 sizes + selector coverage + selector-collision check), deploy shell-script lint, and committed-ABI sync — and aborts before any broadcast if it fails (the mainnet script runs the full regression too, via `--full`). On testnets a verdict a passing check already recorded for this exact tree and forge version is reused instead of running it again (#3896), so the check runs once per tree, not once per chain; the mainnet `--full` check always runs. Auto-steps: master-flag flip (testnet only). (There is no per-adapter `setRateLimits` step any more — the buy adapter is removed, #687-A; per-lane CCIP rate limits live on the VPFI TokenPool and are set through the bounds-checked `VpfiPoolRateGovernor` in the `ccip-wire` phase.) Refuses to re-run if `addresses.json` already has a `diamond` key — pass `--fresh` (testnet) or `--fresh --confirm-purging-prior-mainnet-deploy` (mainnet) to archive prior state under `.archive/<ISO-8601>/` and redeploy. |
| `ccip-wire` | — | Runs `ConfigureCcip.s.sol` — CCIP lane/channel wiring: chain selectors, remote messengers, channel peers, per-lane VPFI TokenPool rate limits (via the bounds-checked `VpfiPoolRateGovernor`), guardian wiring, `TokenAdminRegistry` CCT registration. Run only after the `contracts` phase has landed on EVERY chain in the topology (it reads each chain's `addresses.json`). Requires `CCIP_LANE_CHAIN_IDS` + `CCIP_GUARDIAN` (refuses to run without them; #855). No DVN policy to review — CCIP's DON/RMN security is uniform for every integrator, so the LayerZero-era `--confirm-dvn-policy-reviewed` gate is gone. |
| `swap-adapters` | — | Phase 7a aggregator adapters via `DeploySwapAdapters.s.sol`. A mainnet always gets the 0x and 1inch adapters; a testnet gets them only with `DEPLOY_AGGREGATOR_ADAPTERS=1`. Then run `check-aggregator-targets.mjs` ("Aggregator adapter construction" below). **Required before routing value (conformance-review L-i, decided 2026-07-11):** at least one swap adapter MUST be registered here, and on a mainnet two, one of them selling without a quote from an outside service, or the launch refuses. A forced close / liquidation on a deployment with **zero** registered adapters reverts `NoSwapAdaptersConfigured` — it does NOT silently fall through to the in-kind collateral fallback (that per-loan fallback engages only after configured routes are actually attempted and fail; spec `ProjectDetailsREADME §7`). `verify` does not check the adapter set, so confirm it is non-empty before `handover`, or every liquidation on that chain will revert. The adapters have no owner and no settings; which ones the Diamond uses is decided on the Diamond. |
| `configure` | — | `DiamondConfigSpell.s.sol` — composes ConfigureVPFIToken + ConfigureOracle + ConfigureRewardReporter + ConfigureNFTImageURIs into one operator-action. On a testnet the phase then runs `ConfigureSanctionsOracle.s.sol`, which sets the admin's test sanctions list as the Diamond's oracle (#946); without it the `launch` phase refuses. Requires per-chain Chainlink feed addresses + WETH. |
| `handover` | `--confirm-i-have-multisig-ready` | `Handover.s.sol` — rotates DEFAULT_ADMIN_ROLE → Timelock (D1, #934), EMERGENCY_REVOKER_ROLE → governance Safe (`EMERGENCY_REVOKER_ADDRESS`, its only Diamond role), ADMIN/ORACLE/RISK/VAULT/UNPAUSER → Timelock, PAUSER → Pauser Safe (direct), ERC-173 → Timelock, ownership of every owned contract → Timelock: the cross-chain contracts and VPFI token, and every other contract `addresses.json` or the Diamond names (swap adapters, rate model, satellites, sanctions-list contracts) whose owner is not the Diamond (#2743). Two-step contracts get the first leg (the Timelock is the pending and final owner); a one-step `Ownable` moves at once. KEEPER / WATCHER → the bot keys in `KEEPER_ADDRESS` / `WATCHER_ADDRESS` (both required; the zero address leaves that role unheld), NOTIF_BILLER → nobody (nothing bills a notification; the script refuses a holder), and ADMIN then renounces EVERY role and ends with none (#669). **Preflight runs first**: refuses if a bot variable is unset or names the admin, a Safe, the Timelock or the Diamond, if a contract this chain must hand over is missing from `addresses.json` on a production chain, if any owned contract is owned by a key other than the admin or the Timelock on a production chain (the admin could not move it, #2743), if a change the admin proposed still waits on any of those contracts (**apply or cancel every waiting change first**: one still waiting becomes void when the Timelock accepts, and the Timelock would have to propose it again and wait again; the refusal names each contract), if a Safe address has zero bytecode on the target chain, if the Timelock does not grant `PROPOSER_ROLE` to the governance Safe and `CANCELLER_ROLE` to the Pauser Safe, or if its restart wait or its floor is below 48h on any chain that is not a known testnet (BNB Chain included), or a production chain's standard wait or its floor is below 7 days. The second ownership leg is `acceptOwnership()` called BY THE TIMELOCK: the governance Safe queues it as a Timelock operation (it is the proposer), and anyone executes it after the delay. Calling `acceptOwnership()` from the Safe directly reverts. |
| `handover-gate` | — | `HandoverGate.s.sol` — the live exit gate (#944), run after the Timelock has accepted every pending two-step transfer. Read-only: no key, no broadcast. Rebuilds every holder of every Diamond and Timelock role from the chain's role events since `deployBlock`, compares each observed pair with `hasRole` in both directions, and fails on any holder the plan does not name; refuses a log range that does not reach both contracts' construction. Also checks the Diamond owner and role admins, the Timelock delay, floor, proposer, canceller and executor, every owned contract's owner and pending owner (the same found set `handover` moved, so a swap adapter or any other contract still on the deployer or admin key fails), each `guardian()`, and the VPFI CCT administrator. On a pass it prints the Diamond's role epoch (a count of every role-table change) as `HANDOVER_ROLE_EPOCH=<n>` and the Timelock's executed-call count as `HANDOVER_TIMELOCK_CALLS=<n>`, both read in the state it proved; the wrapper records the two together (`handover-gate.proof`, cleared before every run so a failing gate leaves no older proof), and the `launch` phase and the verify report both load that record and bind the Timelock call to it. Anything it cannot check fails on a production chain and is reported as not checked on a testnet. The chain is not handed off until it passes. A missing local `handover` marker is only a note: the chain decides. |
| `launch` | — | `Launch.s.sol` — the ONE first unpause (#945, #946). The `contracts` phase leaves the Diamond **paused** (it used to unpause at the end of that phase, before any price feed, sanctions screen or swap route existed). This phase reads its launch requirements off the chain and prints each as `met`, `NOT MET` or `NOT CHECKED`: treasury set, sanctions oracle set to a contract that answers both `isSanctioned(address)` and `listedByOwnList(address)` with a boolean (the Diamond asks the first of an opening step and the second of every other, and reads any other answer as an outage), the declared WETH configured, an 18-decimal token contract, and priced by the Diamond's own oracle from the ETH reference feed right now (`getAssetPriceStatus(getWethContract())` is `Priced`, so a missing, stale, malformed or distrusted feed is `NOT MET` by the oracle's own rules), at least two enabled swap adapters, one of them selling without a quote from an outside service (a testnet: one enabled adapter), VPFI routed through the declared pool, and exactly the declared lanes on that pool, with every lane's inbound and outbound rate limits enabled and inside the `VpfiPoolRateGovernor` bounds, and a quote-asset (PAA) list naming an asset besides WETH that the Diamond prices now (#2747: the tier search never quotes WETH against itself and skips a quote it cannot price, so without such a quote WETH resolves to liquidity tier 0; the check asks the Diamond's `isLiquidityQuoteUsable`, the tier search's own quote test, so a listed stablecoin with only a peg reference and no asset price feed is `NOT MET`; the `configure` phase writes the list from the mock rig's mUSDC, or from `<CHAIN>_PAA_QUOTE_ASSETS` elsewhere), and the Diamond pricing through the artifact's `feedRegistry` (#2880), which must file a quote under both keys the oracle asks it under (its feed count is printed, not required), on the canonical reward chain a zeroed-day lapse schedule in force (#2909), and the Diamond's reward role (`getRewardRole()`) equal to the one the launch declares (#2920): `Canonical` on Base, `Mirror` on any other chain whose artifact records a `rewardMessenger`, and `Unconfigured` when it records none (a `--skip-vpfi` deployment runs no rewards). On the canonical reward chain the fee-linked reward cap must also be armed before any loan can open (#3360): `setGovernorCommitArmedFromDay` has set the first armed reward day, `setInteractionLaunchTimestamp` has started the reward clock, and today is that day or later. Otherwise the first loans would earn under the older per-ETH cap, which self-loans between one person's wallets can profit from. So on Base start the clock and arm the cap at least one reward day before the launch. Since #3360 part B the check applies on a mirror too, whose loans carry the same cap: a mirror does not arm the cap itself, it takes the first armed day from Base's broadcast, so launch a mirror only after Base has armed the cap, Base's next broadcast has landed on the mirror, and that day has arrived. Until then the mirror's check reads `NOT MET` and says so. A `Detached` role is always `NOT MET`, and an `Unconfigured` Base Diamond (the reward configure step never ran) is `NOT MET` rather than reading as a chain with no rewards. The chain is checked against DECLARED values (`Launch.declaredFromEnv`), never against itself: the pool the chain's CCIP `TokenAdminRegistry` (`CCIP_TOKEN_ADMIN_REGISTRY`) maps the Diamond's VPFI token to must be the artifact's `vpfiTokenPool` (which `handover-gate` proves Timelock-owned, registry-routed and bound to the rate governor; the gate re-reads at execution that the registry administrator, pool owner and governor owner are the Diamond's owner and the pool's rate admin is the artifact's `vpfiPoolRateGovernor`), and its lanes must be exactly `CCIP_LANE_CHAIN_IDS` (resolved from `CCIP_LANE_CHAIN_IDS_<SLUG>` as `ccip-wire` does), none missing and none extra, each reaching exactly the peer the remote chain's artifact records: its VPFI token (`vpfiToken` on Base, `vpfiMirror` on a mirror) and its `vpfiTokenPool` as the only remote pool (read through the helper `ccip-wire` wires them with). On a mirror chain the VPFI token's own mint authority (`tokenPool()`) must be the routed pool and the token owned by the Diamond's owner with no transfer pending. The WETH is the configured one, printed in the proposal for the Safe to verify against the chain's bridge registry. With the registry unset both CCIP checks are `NOT CHECKED`; with no lane set declared the lane check is `NOT CHECKED`; with no VPFI token and nothing declared (`--skip-vpfi`) both are met as not applicable. **Testnet**: refuses on any `NOT MET`; `NOT CHECKED` (for example a chain with no VPFI pool) is reported and allowed. The admin key unpauses while it holds `UNPAUSER_ROLE` and the Diamond has never been live (it carries no first-unpause record); after a rehearsal handover the Timelock batch is printed instead, and then every check must be `met`. **Mainnet**: run AFTER `handover` and `handover-gate` (it refuses without the gate's marker). Every check must be `met` (`NOT CHECKED` refuses too), the Timelock must hold `UNPAUSER_ROLE` and own the Diamond, the admin key must hold no Diamond role at all, the role epoch and the Timelock's call count must still be the ones `handover-gate` recorded (refused without them, or once a role has changed hands or the Timelock has executed any call since: re-run `handover-gate`), and the LaunchGate must be deployed. It broadcasts nothing: it prints the Timelock `scheduleBatch` call for the governance Safe to propose, the `executeBatch` call for after the delay, and the operation's current state, so the first unpause waits the timelock's standard wait (7 days on a production chain): the launch call is not on the restart list, and the script prints the delay the timelock requires for it. The operation is ONE call, `AdminFacet.launch(epoch, gate, LaunchGate.assertReady(diamond, declared, handover))`, with the declared registry, pool, rate governor, lanes, WETH, feed registry and reward role and the handover (admin key, Diamond owner, proven role epoch, and the count of calls the Timelock had executed when `handover-gate` proved the topology) in the calldata. The Diamond makes the gate call itself, refuses one that is not `assertReady` for itself, and unpauses only when it returns: every check, the owner, the admin key holding no Diamond role and the role epoch are read again on-chain inside the execution, so if one stopped holding during the delay (including a role granted to anyone) the execution reverts and the Diamond stays paused. The launch must also be the Timelock's NEXT call: any other Timelock call executed after `handover-gate` proved the topology (a `diamondCut`, a pool ownership transfer, a rate-governor upgrade, anything) refuses the proposal or, once it is scheduled, reverts it with `TimelockActedDuringDelay`, because not every such effect can be read back on-chain; execute or cancel other queued operations first, then run `handover-gate` and print the proposal. The Diamond records the gate its first unpause went through. The epoch is the pause count when the proposal was printed, so a Guardian pause or watcher auto-pause during the delay also makes it revert; re-run the phase for a fresh proposal after such an incident. Re-run the phase after `executeBatch` to mark it done. The phase is marked only when `Launch.s.sol --sig "requireLaunched()"` passes, never from the pause bit: the Diamond's own first-unpause record (on mainnet it must name the Timelock and this checkout's LaunchGate: a Timelock operation that only unpauses is refused, and so is a first unpause through any other contract answering `assertReady`, since what it checked is unknown), on a testnet a first unpause outside a launch gate counts only while no answered check is `NOT MET`, paused now or not. After the launch every check is still read, and one that is `NOT MET` now is reported beside the launch record rather than hidden. Otherwise the phase refuses, so an unpause outside this step is never recorded as a launch. The record is read first: once the Diamond has been live, a re-run during an incident pause reports the launch and proposes nothing. The verify phases print the same decision (`report()`), so they never call a deployment launchable that the launch would refuse, including before the handover. The swap-route check counts an adapter only when it is enabled, has code and answers `adapterName()`, and says how many it counted. The mainnet sanctions oracle comes from `ConfigureSanctionsOracle`, which refuses mainnets until the #2443 adder host is decided, so a mainnet launch refuses until then. |
| `abi-sync` | — | Runs the export scripts: `exportFrontendAbis.sh` + `exportFrontendDeployments.sh` + `exportTenderlyAlerts.sh` + (sibling repo present) `exportAbis.sh` for the keeper-bot. |
| `cf-app` / `cf-www` | — | Build + `wrangler deploy` apps/app (the dApp) / apps/www (marketing). |
| `cf-keeper` / `cf-indexer` / `cf-agent` | — | `pnpm run deploy` of each Worker. All three bind the shared `vaipakam-warm` D1. Only `cf-indexer` APPLIES pending migrations (D1 Edit), verifies them, then publishes; `cf-keeper` / `cf-agent` read the schema record read-only, warn by name about any pending migration and publish anyway (#3115: their scheduled work declines until the migrations land) — run `cf-indexer` first on a migration-bearing release so that window is empty (#2214 / #2409). Each checks the Worker can read the chain's `RPC_<CHAIN>`: the entry its `secrets_store_secrets` binds must exist in that store with the workers scope (hard-fail if missing or if the store cannot be listed). A chain the Worker's config binds no RPC for refuses on `cf-indexer` and `cf-agent`, and is reported and skipped on `cf-keeper`, whose chain set is what its config binds (#2763). |
| `verify` | — | Read-only smoke checks: `paused()` (an unpaused Diamond with no `launch` marker fails verify: something unpaused it outside the launch step), the launch readiness report (`Launch.s.sol --sig "report()"`, the same checks the `launch` phase acts on), `getTreasury()`, facet count (exact-matches the live `DiamondLoupe.facetAddresses().length` against `addresses.json` `.facetCount` recorded at deploy — fails on any mismatch, not just a low count), master flag state, and the VPFI TokenPool rate-limit **wiring**: the pool's `getRateLimitAdmin()` must be the `VpfiPoolRateGovernor` (which range-bounds every value and refuses to disable a lane's limit) and `getSupportedChains()` must be non-empty — refuses to mark verify-done otherwise. **Known limit of the automated check**: it does NOT read each lane's limiter config, so a lane wired before #3559, or changed outside `ccip-wire`, can be present with its rate limit disabled (or zeroed) and still pass verify. Since #3559 `ccip-wire` creates each lane with both limits already on, so an interrupted run no longer leaves an unlimited lane. **Manual operator step (required)**: after verify, for EVERY expected lane read the pool's per-lane limiter state (`cast call $POOL 'getCurrentOutboundRateLimiterState(uint64)((uint128,uint32,bool,uint128,uint128))' <remoteChainSelector>` and the `getCurrentInboundRateLimiterState` equivalent; the returned tuple is `(tokens, lastUpdated, isEnabled, capacity, rate)`) and confirm `isEnabled == true` with the finite capacity/rate values from the design §10 starting numbers (capacity 50,000 VPFI, refill ≈5.8 VPFI/s) before proceeding to handover. **What `tokens` reads depends on how the lane was wired.** Since #3559 a lane is created limited, and CCIP fills a new lane's bucket to its capacity; the governor's re-assert that follows keeps the smaller of the capacity and what the bucket holds, so the bucket starts FULL and the first crossing has the whole capacity. A lane wired before #3559 was added with no limit and limited in a second transaction, and that bucket started EMPTY and refills at its rate (CCIP kept the smaller of the new capacity and the tokens already in the bucket, which was none); a `tokens` near 0 on such a lane is expected, not a fault. On such a lane, until it refills, a crossing larger than what has accrued is refused with `TokenRateLimitReached(minWaitInSeconds, available, token)`: at the starting numbers a 100 VPFI transfer needs about 17 s after wiring, and a full 50,000 VPFI bucket about 2.4 h. This applies to the first reward-budget remittance too, so leave the lane to refill before sending a large one (#2852). (Hardening follow-up: extend the verify phase to read per-lane limiter configs itself. The former BuyAdapter rate-limit-cap check is gone with the adapter, #687-A.) |
| `pause-rehearsal` (testnet only) | `--mode {calldata\|check\|unpause-calldata}` | Sub-5-min N-chain simultaneous-pause drill. `--mode calldata` (default) prints `pause()` calldata for the operator to sign through the Pauser Safe UI; `--mode check` reads `paused()` on every contract and reports elapsed wall-clock vs the 300s budget; `--mode unpause-calldata` prints the inverse for cleanup. Refused on mainnet. |

### Flags

`deploy-chain.sh` (testnet one-shot, all flags optional):
- `--skip-app / --skip-www / --skip-keeper / --skip-indexer / --skip-agent / --skip-cf` — per-app gating for the Cloudflare deploys. `--skip-cf` is the alias for "skip all five".
- `--skip-vpfi` — skip the VPFI lane + Reward OApp.
- `--fresh` — wipe `addresses.json` + step markers (testnet only; auto-archives prior state).
- `--resume` — re-run after partial-fail; skips marker-completed steps.
- `--verify-contracts` — `forge verify-contract --watch` on every deployed contract. Needs `ETHERSCAN_API_KEY`.

`deploy-{testnet,mainnet}.sh`:
- `--phase <phase>` (required) — see the phases table above.
- `--confirm-i-have-multisig-ready` — gates `--phase contracts` and `--phase handover`.
- `--fresh` — opt-in archive + wipe (testnet) or archive + wipe (mainnet — also requires `--confirm-purging-prior-mainnet-deploy`).
- `--plan <file>` — the plan file a green rehearsal ran (`script/rehearse.sh`). Required by `--phase contracts` on a fresh deploy (`--fresh`, or no Diamond recorded yet): the phase refuses unless a green verdict has the same commit, tree, settings, plan and chain set, forked under 24 hours ago (#3896).
- `--signed <tag>` — use the signed result of `.github/workflows/prepare-deploy.yml` for that `deploy/` tag instead of a local verdict (#5225). It goes beside `--plan`, and the result must be fetched and unpacked first: the script checks its signature, tag, commit and age, and that the build here is the signed one. Required on a main network. "Prepare a deploy on GitHub" below has the steps.
- `--without-rehearsal "<reason>"` — testnets only: the emergency override for that gate. A main network has none. The reason is written into the phase marker, the chain's `.history` and `deployment_source.json`. `deploy-chain.sh` takes it too, and needs it to deploy a Diamond on a testnet, because the dev loop follows no rehearsed plan.
- `--mode <mode>` — only for `--phase pause-rehearsal`.

**Prepare a deploy on GitHub** (#5225). GitHub builds, checks and rehearses
the deploy and signs the result. It sends nothing and holds no wallet key.

1. The owner makes a tag on a commit of `main`: `deploy/testnets-<name>` or
   `deploy/mainnets-<name>` (GitHub's website: Releases, Tags, or a new tag
   from the commit's page). Nobody else can make one.
2. The build and the pre-deploy check start by themselves. The rehearsal waits
   for the owner's approval of the environment `deploy-rehearsal`. A rehearsal
   that needs a second job asks again.
3. When every part passed, the tag gets a release with the verdict, the plan,
   the report, the settings values, the build and the signature. A run that
   failed leaves no release; its report is on the run's page.
4. The machine that sends takes a checkout of the tag's commit with no build in
   it, and in `contracts/` runs `node script/signed-result.mjs fetch <tag>` and
   `node script/signed-result.mjs unpack <tag>`. Then it runs the deploy scripts
   with `--plan <the fetched plan.txt> --signed <tag>`. A result is good for 24 hours
   from the moment its forks were taken, and one tag has one result: after a
   failure, or when it is too old, make a new tag.

**Artifacts every deploy now writes** (under
`contracts/deployments/<slug>/`):

- `addresses.json` — the canonical "where everything lives" file
  every other tool reads.
- `deployment_source.json` — fresh on every successful deploy:
  ```json
  {
    "chainSlug": "base-sepolia",
    "chainId": 84532,
    "deployedAt": "2026-05-06T10:30:00+0530",
    "monorepoCommit": "<git HEAD sha>[ (dirty)]",
    "deployer": "0x...",
    "diamond": "0x..."
  }
  ```
  Solves "which version is actually live?" — the prior `deployedAt`
  field inside `addresses.json` was stale because the deploy script
  never updated it on redeploy.
- `.markers/<step>.done` — per-step sentinel (testnet) /
  `.markers/phase-<phase>.done` per-phase sentinel (mainnet).
- `.history/post-<step>-<unix-ts>.json` — snapshot of
  `addresses.json` after each major step, for forensic reconstruction
  of mid-flight failures.
- `.history/health-<unix-ts>.log` — sentinel reads (`paused()`,
  `getTreasury()`, `nextOfferId()`, `nextLoanId()`, facet count,
  `getPartialFillEnabled()`, and the VPFI TokenPool's `rateLimitAdmin` —
  per-lane CCIP rate limits themselves are wired later by the
  `ccip-wire` pass via `VpfiPoolRateGovernor`) captured by the
  post-deploy health check on every chain.

**What the scripts deliberately do NOT do** (every chain — these stay
manual for safety):

- **Role rotation** to governance multisig + timelock — multi-party
  ceremony, see §6 below.
- **Wrangler secrets** — operator-specific (TG_BOT_TOKEN, RPC API
  keys, push-channel PK, aggregator keys, keeper PK). `wrangler secret
  put <KEY>` per the watcher's docs; never in any repo.
- **Mainnet phases auto-chained** — each `--phase` invocation lands
  one stage so the operator eyeballs the diff before the next.

Cross-chain wiring is scripted via the deploy scripts' `--phase
ccip-wire` step (above) — no longer a manual step. There is no
per-chain DVN policy to configure: CCIP's DON/RMN security is uniform
for every integrator (the LayerZero-era `deploy-peers.sh` + DVN-policy
steps are gone — T-068).

The sections below remain the canonical step-by-step. The new scripts
just bundle the routine forge-script + export-script + wrangler steps
into reproducible flows; the ceremonies (§6 role rotation, LZ peer
wiring) stay one-by-one.

---

## Mainnet rehearsal — full end-to-end flow

Before mainnet, run the full deployment sequence on testnets that
mirror the mainnet topology. Today's rehearsal target:
**Base Sepolia (canonical) ↔ Arb Sepolia + OP Sepolia (mirrors)**.

### Rehearsal lessons learned (2026-05-06)

These bit us during the multi-chain redeploy and would bite again on
mainnet without preflight discipline:

- **Node version: 20+ required.** The deploy script's step `[7]`
  Frontend build invokes `vite build`; Vite 5.x requires Node 20+. The
  `[8]` watcher deploy invokes `wrangler`; Wrangler 4.x requires Node
  20+. Both fail with cryptic errors under the system's Node 18
  default (`ReferenceError: CustomEvent is not defined` for Vite,
  hard exit for wrangler). The wrapper script propagates exit-0
  even when these inner steps fail — flagged for a follow-up
  patch. Until that lands: source `nvm` and `nvm use 20` (or 25)
  BEFORE running `deploy-chain.sh`. Confirm with `which node && node
  --version` ≥ 20.0.0.
- **`REWARD_VERSION` / CREATE2 collision recovery — retired (T-068).**
  This bullet used to describe bumping a CREATE2 salt when a rehearsal
  had already landed the Reward OApp. That deploy path is gone: the
  reward messenger is deployed with an ordinary `new` by
  `DeployCrosschain.s.sol`, no script reads `REWARD_VERSION`, and there
  is no salt to bump. See the dead-section banner further down.
- **drpc.live throttling on Base Sepolia.** Sustained high-frequency
  reads during forge's broadcast prep phase silently throttle on
  `lb.drpc.live/base-sepolia/...`, causing the deploy to hang for
  30+ minutes at `Estimated total gas used`. Workaround: set
  `BASE_SEPOLIA_RPC_URL=https://base-sepolia-rpc.publicnode.com` for
  the deploy run (export inline before invoking `deploy-chain.sh`).
  publicnode handled the full ~110M gas budget cleanly.
- **`.active-chains` is the inclusion gate.** The export script
  reads `contracts/deployments/.active-chains` to filter which
  per-chain folders fold into the consolidated `deployments.json`.
  Folders for retired chains stay on disk for forensic value but
  stop being crawled by the watcher and stop appearing in the
  frontend's chain picker. NOT auto-updated by deploy scripts —
  adding/removing a chain is a one-line operator edit.
- **Rate-limit verification gate (Item 1, 2026-05-06).**
  *(Historical — the BuyAdapter and its `getRateLimits()` view were
  removed with the on-chain issuer sale, #687-A.)* The production-
  readiness gate is now the VPFI TokenPool's per-lane CCIP rate
  limits, configured through the bounds-checked `VpfiPoolRateGovernor`
  (which refuses to disable a lane's limit): the `verify` phase
  hard-fails unless the governor is the pool's `rateLimitAdmin` and
  at least one CCIP lane is configured — same replace-the-soft-warn
  intent, new lever.
- **dRPC `eth_estimateGas` stale-view reverts during high-rate
  broadcasts.** `forge script --broadcast --skip-simulation` leans on
  the RPC's `eth_estimateGas` to size each tx's gas before submission.
  dRPC's load-balancer occasionally answers with a slightly-stale
  state snapshot (a few blocks behind the canonical tip), so a tx
  whose pre-conditions JUST landed in the prior tx can revert in the
  estimator with a custom error like `InvalidLoanStatus()` (selector
  `0x8e0f1450`), `ERC20InsufficientAllowance(...)` (`0xfb8f41b2`), or
  `NFTMintFailed()` (`0xb70f4664`) — even though `cast estimate` and
  `cast call` against the same calldata succeed seconds later when
  the RPC catches up. The 2026-05-06 rehearsal hit this three times
  (PositiveFlows OP @ tx 152 `claimAsLender`; PartialFlows OP @ tx 57
  `acceptOffer`; PartialFlows Base @ tx 53 `createOffer`). Mitigation:
  drop `--skip-simulation` from testnet smoke runs — forge then runs
  its own on-chain simulation locally against the live state at
  submission time, bypasses the RPC's stale view, and broadcast
  proceeds clean. Tradeoff is slower per-tx submission (full local
  sim each tx) but reliability wins for smoke-test sweeps. Keep
  `--skip-simulation` only for re-runs where you've confirmed the
  prior sim already passed and you just want to broadcast faster.
  **Anti-pattern — do NOT combine `--no-skip-simulation` with
  `--gas-estimate-multiplier 100`.** The latter removes forge's
  default 30 % safety buffer above its gas estimate. With local
  simulation enabled, the estimate is tight (it doesn't predict
  Base's L1-fee accounting or warm/cold storage transitions on
  chain), so the buffer is what saves the broadcast from
  out-of-gas reverts on edge-case admin setup txs. Today's Base
  PartialFlows v3 hit exactly this: 33,268 gas used against a
  33,350 limit on `setUsdChainlinkDenominator`, only 82 gas of
  slack. Use `--gas-estimate-multiplier 100` only when forge's
  pad is itself the problem (`intrinsic gas too high` rejects at
  submit time on certain RPCs, fixed in v1 → v2 of today's run);
  otherwise leave the multiplier at its 130 % default.
- **Silent chain-skip on missing per-chain RPC secret.**
  `getChainConfigs(env)` in the INDEXER (`apps/indexer/src/env.ts:309`
  — the one `chainIndexer.ts` consults to decide which chains populate
  the offer/loan tables) drops any chain whose `RPC_<CHAIN>` binding
  is unset — the indexing cron then never visits that chain, D1 stays
  empty for its `chain_id`, and the OfferBook / loan tables show zero
  rows for it. The keeper has its own copy (`apps/keeper/src/env.ts:296`)
  gating liquidation/notification passes — repairing that one does NOT
  un-skip indexing. The deploy scripts' RPC-secret check is hard-fail
  (was warn-only pre-2026-05-06): the deploy stops with a clear setup
  command if the expected `RPC_<CHAIN>` value is missing. **Prerequisite — set ALL per-chain
  RPC secrets before the first deploy targeting that chain** (see
  next section).

### Prerequisites: one-time Worker RPC-secret setup

The pre-split `hf-watcher` Worker is gone (Stage 3 split). Its role is
now `apps/{keeper,indexer,agent}`, their per-chain `RPC_*` values live in
the account-level Secrets Store, and the shared database is
`vaipakam-warm`. This section describes that topology (#1455).


Per `CLAUDE.md`, RPC URLs carry operator-curated paid-tier API keys
and live ONLY as Cloudflare Worker secrets — never in the repo. Set
once per chain, BEFORE the first `deploy-chain.sh <slug>` (or the
`deploy-mainnet.sh` Worker phases `cf-keeper` / `cf-indexer` /
`cf-agent`) targeting that chain. The
deploy script's hard-fail check refuses to proceed without them:

All three Stage 3 Workers bind their `RPC_*` values from the shared
account-level Secrets Store (`store_id 1e66429d0fa24aa38a27bc05b7bcf63e`
in each `wrangler.jsonc`) — a per-Worker `wrangler secret put` would
provision only that one Worker and leave the indexer/agent bindings
unset. Create each entry once in the store (`create` for a new name,
`update --secret-id` for an existing one; `--remote` targets the
deployed store, and wrangler prompts for the value so it never lands in
shell history):

```bash
# Existing entries and their IDs (default page size is 10 and the store
# holds 20+ names, so raise it or the entry you need may not be shown):
npx wrangler secrets-store secret list 1e66429d0fa24aa38a27bc05b7bcf63e \
    --remote --per-page 100

# New entry (e.g. first deploy of a chain). --scopes is REQUIRED by the
# create subcommand; "workers" grants the Workers runtime access:
npx wrangler secrets-store secret create 1e66429d0fa24aa38a27bc05b7bcf63e \
    --name RPC_BASE_SEPOLIA --scopes workers --remote
```

**One entry per service.** On a network with a deployment the indexer, the
agent, the mesh watcher and the apps' proxy each read an entry of their own:
`RPC_<NETWORK>`, `RPC_AGENT_<NETWORK>`, `RPC_MESH_<NETWORK>` and
`RPC_PROXY_<NETWORK>`. The binding names inside the Workers are unchanged,
and the deploy check looks up whichever entry a Worker's own config names.

The full name set the deploy scripts expect, per chain slug (see the
`EXPECTED_RPC_SECRET` maps in `deploy-{chain,testnet,mainnet}.sh`):
testnets `RPC_BASE_SEPOLIA` / `RPC_ARB_SEPOLIA` / `RPC_OP_SEPOLIA` /
`RPC_SEPOLIA` / `RPC_BNB_TESTNET` / `RPC_POLYGON_AMOY`; mainnets
`RPC_ETH` / `RPC_BASE` / `RPC_ARB` / `RPC_OP` / `RPC_BNB` /
`RPC_POLYGON`. The per-Worker chain sets differ — the keeper's
`wrangler.jsonc` deliberately omits `RPC_POLYGON` / `RPC_POLYGON_AMOY`
(agent-only) and `RPC_ZKEVM` (out of scope) — so check the target
Worker's `secrets_store_secrets` block when in doubt.

Verify against the STORE, not a Worker: re-run the `secret list`
command above and confirm the name is present. (A per-Worker
`npx wrangler secret list` cannot see store-bound values.) The deploy
scripts' preflight does the same: `check_chain_rpc_secret` in
`contracts/script/lib/worker-secrets.sh`, the one copy all three
scripts source, reads the Worker's own `secrets_store_secrets` block
and looks for the bound entry in that store (#1492, #2763). Since every
Worker binds every RPC it reads from the store, a chain whose RPC its
config does not bind is a chain it does not serve: the indexer and the
agent refuse (every deployed chain must be indexed and served), the
keeper reports it and moves on (its chain set is what its config binds;
it deliberately omits Polygon and Polygon Amoy). A store listing it
cannot read refuses the phase with its own message; it is never taken
as "present".

### Auto post-deploy steps performed by the script

`deploy-chain.sh` and the `deploy-mainnet.sh` Worker phases
(`cf-keeper` / `cf-indexer` / `cf-agent` — the retired `cf-watcher`
phase is rejected by the script) already
perform these AUTOMATICALLY after the contract deploy lands — no
manual follow-up required when the prerequisites are in place:

1. **ABI + deployments sync** (step `[6]` / `phase_abi_sync`) — re-
   exports per-facet ABIs to `packages/contracts/src/abis/` and (if
   the sibling repo is present) `vaipakam-keeper-bot/src/abis/`.
   Regenerates the consolidated `deployments.json` that every consumer
   — the React surfaces and all three Workers — reads, with the new
   diamond + facet addresses.
2. **App build + Cloudflare deploy** (step `[7a]`) — runs
   `pnpm run deploy` from `apps/app/`. Use that packaged script, NOT
   `build` followed by a bare `wrangler deploy`: it sets
   `REQUIRE_INDEXER_ORIGIN=1`, which turns a missing or misspelled
   `VITE_INDEXER_ORIGIN` into a hard failure instead of a warning that
   still ships an app with no offer-book feed, push rail or config
   snapshot. Skip with `--skip-app` if the build is intentionally
   lagging. (The flag was `--skip-frontend` and the phase
   `phase_cf_frontend` before #1854; neither name exists now.)
3. **Indexer Cloudflare deploy** — FIRST among the Workers (phase `cf-indexer`) —
   `pnpm run deploy` from `apps/indexer/`, which applies
   `wrangler d1 migrations apply vaipakam-warm --remote` FIRST and
   publishes only if the apply succeeded (#2214 — it used to publish
   first, leaving new code on the old schema for the gap, or for good
   if the apply failed). The Worker's schema gate (`src/schemaGate.ts`)
   additionally holds scheduled ingest on any route that publishes
   without migrating — including Workers Builds, whose deploy command
   is dashboard config; see `apps/indexer/README.md` for the gate and
   the recommended Builds setting. The agent's cron and the keeper
   machine's tick carry the same gate on the same list (#2410), so on
   those routes too, scheduled work waits for the migrations rather than
   meeting an older schema. **This is the only phase that
   APPLIES migrations** (D1 Edit; #2409 — one applier, because three
   racing appliers left partial releases). The keeper and agent phases
   run their package deploys in VERIFY mode: one read-only look at the
   schema record, a warning naming any migration still pending, then
   publish (#3115 — they never wait, because Workers Builds runs one build
   at a time and a waiting build held the slot the indexer needed; their
   scheduled work declines until the migrations land) — so on a release
   that carries a migration, run `cf-indexer` before them (`deploy-chain.sh` deploys its indexer
   first, as step 8a, for the same reason — there is no second apply
   path). The wrapper
   (`apps/indexer/scripts/deploy-shared-d1.mjs`) verifies every required
   migration is recorded before it publishes and takes no arguments — a
   dry run is `pnpm run deploy:dry`, which never touches the database.
   Every migration must be additive: it lands while the old Workers are
   still serving. On `--fresh`, also seeds the indexer
   cursor at the current safe head so the first cron tick starts AT
   head instead of backfilling an empty pre-deploy range.
4. **Keeper Cloudflare deploy** (phase `cf-keeper`) —
   `pnpm run deploy` from `apps/keeper/`, plus the
   RPC-secret presence check (**hard-fails if a per-chain
   `RPC_<CHAIN>` secret is missing** — see prerequisite above).
   The package script carries `--keep-vars` (#1896); the phase used
   to call `pnpm exec wrangler deploy`, which bypassed it and deleted
   the dashboard-managed `HF_SCALE` / `LIQ_*` / `SPLIT_*`
   tuning on every deploy.
   **The keeper also binds a PRIVATE database, `vaipakam-keeper-db`
   (`KEEPER_DB`, #2450), and its package deploy applies that schema
   itself** (`apps/keeper/scripts/deploy-keeper.mjs`: apply, verify in the
   database, then the shared `verify` and publish). The one-time cutover
   that preceded the first such deploy is done and retired — see "Keeper
   private D1 — one-time cutover".
5. **Agent Cloudflare deploy** (phase `cf-agent`) —
   `pnpm --filter @vaipakam/agent run deploy` — the packaged script, which
   carries `--keep-vars`. Since #1995 the agent's `wrangler.jsonc` also
   declares `"keep_vars": true`, so a bare deploy no longer drops the
   dashboard-managed `RECIPIENT_VALIDATING_TOKENS` /
   `OPENSEA_OFFERS_MAX_PAGES` either — preservation is a property of the
   configuration now, not of remembering a flag. Use the packaged script
   anyway: it is the canonical entry point and carries the rest of the
   phase's behaviour (notifications,
   Telegram webhook, frames). The retired single-watcher `cf-watcher`
   phase is explicitly rejected by `deploy-mainnet.sh`; all three
   phases above must run for a Stage 3 deploy — stopping after
   `cf-keeper` leaves indexing, migrations and the public agent
   endpoints on the previous deployment.

### Warm-up before announcing lending (every fresh deploy)

Owner decision 2026-12-09: a fresh Diamond is not announced (the app and the
site are not pointed at it) until each launch asset has earned room under the
exposure limit (#4164). Every asset starts with no proven confidence step, so
its exposure limit sits at the floor size (5,000 in the unit of account) times
5, which is 25,000 pledged in total. The lending limit is held the same way. The limit is first come, so in that
window one large borrower can fill an asset cheaply. The warm-up closes that
window before anyone is invited.

1. **Arm the keeper's confidence-tier pass at deploy time, not at launch.**
   The chain proves a step only from hourly readings (#4083), which the pass
   (`liquidityConfidence`) records with `recordReading` and then `callStep`.
   Those sends need `KEEPER_ENABLED` and `CONFIDENCE_READING_ENABLED`. Arm
   them as soon as the `contracts` phase has written the Diamond, so readings
   count from hour 0. **Before that switch goes on, name every launch asset of
   the network in `CONFIDENCE_EXTRA_ASSETS`**: a fresh network has no loan or
   offer for the pass to find them from. A mainnet's desired-state file lists
   them under `keeper.launchAssets`, and `script/deploy-plan.mjs` refuses the
   file when it arms the readings on a network without that list; the plan
   prints the whole setting to copy. After changing the list, run
   `node packages/contracts/scripts/build-launch-assets.mjs` and commit the
   copy it writes, which is what a service build reads. `LIQUIDITY_TIER_ENABLED` (the keeper's hold, which can
   only lower a tier) may be armed with them. `LIQUIDITY_TIER_ALERT_ENABLED` and
   `CONFIDENCE_NO_VERDICT_ALERT_ENABLED` (read-only ops alerts) may be armed with it.
   On a network whose pending transactions are public (every network but Base,
   Arbitrum and OP Mainnet and their Sepolia networks), readings go only by a
   private route (`PRIVATE_TX_RPCS`), never by a public one: without one the
   pass skips the readings and alerts the ops chat. BNB Chain testnet is the
   one exception (owner decision, PRC-528): no provider offers a private route
   there, so its readings go in the open, and the keeper says so in its route
   line at start-up and in each send's log. That exception is a fixed list in
   the keeper's code, never a setting, and holds no main network. Ethereum
   Sepolia stays strict: without a private route it takes no readings. See
   [`KeeperMachine.md`](KeeperMachine.md) §5, where the flag is listed.

   **On a mainnet the keeper's readings go by private send, at varied times
   within each hour** (#4454, a launch condition). Only the keeper's readings
   decide an hour, and a reading sent through the public pending pool at a
   fixed minute tells anyone when to move liquidity around it. So the
   keeper's reading sends use a private route only, and when that route is
   down the reading is skipped and ops is alerted; it never falls back to a
   public send. On Base, Arbitrum and OP Mainnet the sequencer keeps pending
   transactions unseen, so the ordinary send is the private route there; every
   other mainnet needs `PRIVATE_TX_RPCS`. Each hour's readings go at times
   drawn afresh within the hour, still at least the confirmation gap apart
   (the keeper draws them itself; there is no setting). Before declaring
   `private-varied`, confirm on the keeper machine that the no-private-route
   alert is quiet for every mainnet in the set. The launch declares this
   for the Governance Safe to review: set `KEEPER_READING_SEND=private-varied`
   when running `Launch.s.sol` (`public` declares anything else; unset leaves
   the launch check row "keeper readings sent privately" NOT CHECKED). A
   mainnet launch refuses `public`. The same launch check also reports
   "confidence read reach": the price band and probe slippage must keep a
   0.05% pool's whole reach within one pool's read bound.

   **On a mainnet, payments that wait are looked after** (a launch
   condition). A payment a token refused stays in the paying side's vault,
   recorded for whom it is owed to, until it is sent on. Anyone may do that;
   the launch needs the keeper to do it and the apps to tell the party. Before
   declaring it, confirm that in `contracts/permissionless-steps.json` the rows
   `SettlementLegFacet.releaseParkedHeldLeg` and
   `SellerClaimFacet.releaseParkedSellerShare` name a keeper pass and not a
   gap, that those passes are armed for the network, and that the apps show a
   waiting payment. Then set `KEEPER_WAITING_PAYMENTS=served` when running
   `Launch.s.sol` (`not-served` declares anything else; unset leaves the
   launch check row "waiting payments looked after" NOT CHECKED). A mainnet
   launch refuses `not-served`.

   **On a mainnet, no fee rise may be waiting** (a launch condition). The
   check reads it on the Diamond (`isFeeRiseWaiting()`), so nothing is
   declared: set every fee before the launch, and if a rise was announced,
   wait for its date or withdraw it by setting the fee in force again.
2. **Wait for the first two steps.** For a deep asset (one that passes all
   three test sizes), the room grows as follows:

   | From the first readings | Proven step | Exposure limit (5 times the size) |
   | --- | --- | --- |
   | 0 to about 24 clearing hours | none | 25,000 |
   | about 24 to 48 clearing hours | first | 250,000 |
   | from about 48 clearing hours | second | 2,500,000 |
   | after about 30 days | top | 25,000,000 |

   A step counts only clearing hours (no gap longer than the pass interval
   between runs with evidence), so the wait can be longer than 48 hours. An
   asset that never passes the first size stays at the floor. That is
   intended, and such an asset is not a launch asset.
3. **Check before announcing.** For each launch asset, read the exposure
   limit and confirm that its size is the second tier's (500,000, giving a
   limit of 2,500,000):

   ```bash
   cast call "$DIAMOND" 'getExposure(address)' "$ASSET" --rpc-url "$RPC"
   ```

   Do not announce while any launch asset reads a smaller size. The read comes
   with #4164. Until that build is on the chain there is nothing to check, and
   the announcement waits for it.
4. **Then announce:** point the app and the site at the new Diamond.

The wait is a runbook step, not code. No governance step can raise a proven
step, so it cannot be shortened by seeding tiers.

### Post-deploy verification (do this before announcing)

Within ~5 minutes of `deploy-chain.sh <slug>` returning success,
confirm the watcher is actually indexing the new chain:

```bash
# 1. Confirm the cursor is advancing (not just seeded).
#    The Stage 3 database is vaipakam-warm, owned by apps/indexer —
#    vaipakam-alerts-db is the retired pre-split database, and querying
#    it would inspect data the new indexer never writes.
cd apps/indexer
npx wrangler d1 execute vaipakam-warm --remote --json --command \
  "SELECT chain_id, last_block, datetime(updated_at,'unixepoch') as updated
     FROM indexer_cursor WHERE kind='diamond' ORDER BY chain_id;" \
  | jq '.[0].results'
# Each chain's `updated` should be within the last ~3 minutes.

# 2. Confirm offers / loans rows materialise for the new chain
#    once smoke-test events have landed on chain.
npx wrangler d1 execute vaipakam-warm --remote --json --command \
  "SELECT chain_id, COUNT(*) FROM offers GROUP BY chain_id;
   SELECT chain_id, COUNT(*) FROM loans  GROUP BY chain_id;" \
  | jq '.[0].results, .[1].results'

# 3. Direct on-chain truth — count events emitted by the diamond
#    in the last ~10k blocks; should match the D1 row counts.
DIAMOND=$(jq -r '.diamond' deployments/<slug>/addresses.json)
OFFER_TOPIC=$(cast keccak "OfferCreated(uint256,address,uint8)")
LOAN_TOPIC=$(cast keccak \
  "LoanInitiated(uint256,uint256,address,address,uint256,uint256)")
cast logs --rpc-url "$RPC" --from-block latest-10000 \
  --address "$DIAMOND" "$OFFER_TOPIC" --json | jq 'length'
cast logs --rpc-url "$RPC" --from-block latest-10000 \
  --address "$DIAMOND" "$LOAN_TOPIC"  --json | jq 'length'
```

Mismatches mean the watcher pass is silently throwing for that
chain. Tail the live Worker logs to inspect:

```bash
cd apps/indexer && npx wrangler tail --format=pretty
```

### T-087 — Cross-chain VPFI discount post-deploy activation

> Tracked under the post-T-087 operator-activation umbrella card
> [#492](https://github.com/vaipakam/vaipakam/issues/492) (single
> index for every operator-gated activation step + Phase-1
> follow-up; sub-cards #486–#491 cover the Phase-1 contract work).

The VPFI tier + discount system (T-087, shipped across 5 sub-cards
by 2026-06-10) needs explicit post-deploy configuration. Without
these calls the accumulator runs but the cross-chain discount
surface stays inert.

**On canonical (Base):**

1. `VPFITokenFacet.setCanonicalVPFIChain(true)` — flips
   `s.isCanonicalVpfiChain`. Without this, `ProtocolBroadcastFacet`
   silently skips every tier broadcast because the canonical-only
   gate fails closed. Sub 1.C round-3 P2 #2 deferral.

2. `RewardReporterFacet.setRewardMessenger(<VaipakamRewardMessenger>)`
   — points the diamond at the CCIP messenger contract. Without
   this, the broadcast facet reverts at fire time.

3. Configure the messenger's broadcast destination chain IDs to
   list every mirror chain (via the messenger's admin surface —
   `addBroadcastDestination` or equivalent). Without an entry for
   a mirror, that mirror's `userTierCache` never receives pushes.

4. `ProtocolBroadcastFacet.topUpBroadcastBudget()` (payable) — seed
   the protocol-funded broadcast budget with enough ETH to cover
   a realistic burn rate. Monitor `ProtocolTierBroadcastSent` /
   `BroadcastBudgetToppedUp` events; top up before the budget can't
   cover the next non-deduped push. **The fail mode is hard-fail:
   budget exhaustion reverts the underlying deposit / withdrawal /
   pokeMyTier that triggered the rollup.**

**On each mirror chain:**

5. `RewardReporterFacet.setRewardMessenger(<mirror messenger>)` —
   the messenger contract authorised to write tier cache entries.

6. `RewardReporterFacet.setBaseChainId(<EVM chain.id of canonical>)`
   — the source-chain gate. Use the canonical EVM chain ID
   (Base mainnet 8453; Base Sepolia 84532), NOT Base's Chainlink
   CCIP chain selector — the adapter normalises selectors
   internally. **Never pass zero here to "reset" a chain**: an explicit
   zero write records the `Detached` reward role and is the deliberate
   detach procedure FOR A MIRROR, whereas a chain that was simply never
   configured resolves `Unconfigured` and keeps single-chain semantics
   without any call. To detach a CANONICAL chain two writes are needed, in
   this order: first `setBaseChainId(0)` (the chain stays `Canonical`, since
   the flag dominates a base — no mirror window opens), then
   `setIsCanonicalRewardChain(false)`, which resolves `Detached` now that
   the base is zero. The reverse order is unsafe: clearing the flag while a
   base is still stored resolves `Mirror` and leaves delivered-fresh payouts
   enabled until the base is cleared. A canonical deployment normally stores
   its own base, so the flag alone never detaches it. **What detaching stops is narrower than "all rewards"**: the
   `Detached` role sets the delivered-fresh bound to zero, so payouts that
   would be funded from delivered-fresh budget stop; schedule rewards paid
   before arming are not consulted against that bound, and recycled-funded
   legs still settle. It is not a payout kill-switch — an incident that
   needs every reward outflow stopped needs the reward facets paused, not
   a detach. Confirm with
   `getRewardRole()` (0 Canonical, 1 Mirror, 2 Unconfigured, 3 Detached).
   On an in-place refresh (local forks only, UpgradeSafety.md), declare each chain's role with
   `REWARD_ROLE_EXPECTED_<PREFIX>` — the refresh reads the role back while
   paused and backfills a pre-field detached chain.

   **Retiring a detached mirror (#917).** A mirror you will never
   re-attach can be retired so its leftover reward VPFI (the
   `PendingSurplus` custody row, filled when `finalizeCustodyEra`
   releases a closed era while the chain is `Detached`) goes back to
   the base it detached from. The steps:
   1. Detach it first with `setBaseChainId(0)`. The chain records that
      base chain and the Base Diamond it last served
      (`setBaseRewardDeployment`'s last non-zero value), and
      `getRewardChainRetirement()` shows them as `returnChainId` and
      `returnDeployment`. Check both are the Base you expect. A mirror
      whose Base deployment was never set cannot be retired.
   2. Close out each retired era so its value reaches `PendingSurplus`.
      **Nothing does this on a detached chain by itself**: the keeper's
      day-close pass skips chains that are neither canonical nor a mirror,
      so these are manual (all permissionless) calls, in this order:
      `RewardReporterFacet.advanceInterestFrontiers(through)` up to the
      era's last day, then for each day of the era
      `RewardClosureFacet.startDayClosure(day)` and, where it does not
      close at once, `proveDayClosurePage(...)` pages, then
      `RewardEraFacet.finalizeCustodyEra(era)`. An era whose day still has
      a reward entry its owner could claim does not finalize, by design, so
      that value stays on the chain. Read the row with
      `rewardCustodyRow(PendingSurplus)`.
   3. Call `RewardReporterFacet.retireRewardChain()` (ADMIN, one-way).
      After this, both role setters refuse every write
      (`RewardChainIsRetired`), so this step cannot be undone. Do not run
      it on a chain you might re-attach.
   4. Anyone, the operator included, sends the row home with
      `RepatriationFacet.sendRetiredSurplusReturn(amount, refund)`. Pay
      the fee from `VpfiReturnSender.quoteRetiredSurplusReturn(base,
      returnDeployment, amount)`. Send it in parts if the lane's rate limit is lower than
      the row. Base needs a `VpfiReturnReceiver` at wire generation 4 or
      later; an older receiver refuses the message and CCIP keeps it
      re-executable. A Base Diamond other than `returnDeployment` (one
      that replaced it) refuses the message the same way.
   5. On Base, check `getChainRetiredSurplusReturned(<mirror chain id>)`
      against the mirror's sent total (the third value of
      `getRewardChainRetirement()`). Then take the mirror off Base's
      expected-source list with `RewardAggregatorFacet.setExpectedSourceChainIds`,
      in a separate admin write. Retiring does not do that for you.
      **The removal is irreversible for the mirror's unsent days (#2963).**
      Every remit day of that mirror up to and including today is
      abandoned: Base never sends it again, by the ordinary remit or the
      manual-budget path, and the mirror's users lose it. The same write
      releases what Base held for those days (a partly sent day's fresh
      hold and unsent recycled commitment; an armed unsent day's
      commitments) and emits `RemitAbandonedDayReleased` per day with the
      figures. So first make sure every day you still mean to pay that
      mirror is whole (`quoteRemitDayStatuses` reads `Remitted` or
      `NothingOwed`). After the write, read
      `RewardRemittanceLensFacet.getRemitDestinationRelease(<mirror chain id>)`:
      the release is done when `releaseCursor` equals `abandonedBefore`.
      It stops at the first unfinalized day (today, at least), so once
      those days finalize, anyone runs
      `RewardRemitDestinationFacet.continueRemitDestinationRelease(<chain id>, <max days>)`
      until it is done. A day no listed chain ever reported holds the walk
      until you `forceFinalizeDay` it. Putting the chain back on the list
      is refused (`RemitDestinationReleasePending`) until the release is
      done, and it is then paid only from the day after the removal.

7. `ConfigFacet.setMirrorTierMaxAgeSec(<seconds>)` — cache
   staleness threshold (default 60 days; setter floor 30 days).
   Higher = mirror applies stale tiers longer; lower = mirrors
   need fresher per-user pushes.

**Governance changes after launch:**

- `setVpfiDiscountTable` (all four discounts and starts in one call)
  bumps the canonical `tierTableVersion` when the change applies; one
  that lowers a discount or raises a start applies 30 days after it. On each mirror, the FIRST per-user
  new-version push raises the mirror's `currentTierTableVersion` —
  at which point EVERY other user's old-version cached tier on
  that mirror falls back to (0, 0) until each user's own next push
  lands. So a tier-table bump creates a per-mirror cliff. Pre-empt
  by topping up the broadcast budget before announcing changes.
- `setTwaMinStakedDays`, `setTwaWindowDays`, `setTwaRecentDays`,
  `setTwaRecentWeight`, and `setMirrorTierMaxAgeSec` change their
  config slots WITHOUT bumping `tierTableVersion`. The new behaviour
  takes effect on the next on-chain read; no broadcast wave fires.

Full user-facing explanation + operator details in the Advanced
User Guide's "How VPFI Discounts Work" + "Operator runbook —
discount system maintenance" sub-section. Functional spec at
[`docs/DesignsAndPlans/VPFIDiscountSystem.md`](../DesignsAndPlans/VPFIDiscountSystem.md).

### T-090 v1.1 GA — intent-based swap-to-repay bridge activation

The intent-based swap-to-repay surface (`SwapToRepayIntentPanel` on
Loan Details) ships **functionally complete but inactive** until the
operator finishes the post-deploy activation below. While
unactivated, the agent worker's `POST /intent/fusion/post` returns a
queued-ack with a "no Fusion solver discovery happens until the
secret is rotated in" note; the dapp's panel surfaces the
unsupported-chain warning + recommends the atomic swap-to-repay
surface as the reliable repayment path. Borrowers can still attempt
a commit on supported chains — the on-chain commit succeeds and the
cancel-after-deadline path always works, but no resolver fill will
arrive.

Activation requires:
- Enabling the LOP Orderbook scope on the **existing**
  `ONEINCH_API_KEY` secret (the same 1inch developer-portal key
  `apps/agent/src/quoteProxy.ts` already uses for the
  `/quote/1inch` route — no separate `INTENT_FUSION_API_KEY`
  secret is needed).
- Registering ONE new Cloudflare resource: the per-IP rate-limit
  namespace for the new endpoint.
- Re-adding the rate-limit binding to `apps/agent/wrangler.jsonc`
  and redeploying.

Run on each chain whose deploy the operator wants the bridge
active for.

#### Step 1 — Enable the LOP Orderbook scope on the existing 1inch key

Sign in to <https://portal.1inch.dev/>, open the project that owns
the existing `ONEINCH_API_KEY` (the one currently powering the
`/quote/1inch` proxy), and add the **Limit Order Protocol
Orderbook** scope to the same key. **Swap Aggregation** should
already be enabled (it's what `quoteProxy.ts` uses); leave it on.

The key value does not change, so no Cloudflare Secrets-Store
edit is needed — the existing `ONEINCH_API_KEY` binding the
worker already reads will pick up the new scope on the next
upstream request.

If the existing key was provisioned at a tier that doesn't allow
LOP Orderbook access, rotate it to a tier that does and re-run
the standard secret rotation flow (`wrangler secrets-store secret
update <STORE_ID> --name ONEINCH_API_KEY --value <new-key>`); the
quoteProxy and intent-Fusion paths both pick up the rotation on
the next deploy.

#### Step 2 — Register the per-IP rate-limit namespace

Open the Cloudflare dashboard → Workers & Pages → `vaipakam-agent`
→ Settings → Bindings. Add a new **Rate limiting** binding:

| Field | Value |
| --- | --- |
| Variable name | `INTENT_FUSION_POST_RATELIMIT` |
| Type | Rate limiting |
| Namespace ID | choose a fresh integer; capture it for step 3 |
| Simple limit | `30` requests per `60` seconds |

This bounds abuse spend on the shared `ONEINCH_API_KEY` quota. The
agent worker's `handleIntentFusionPost` runs a half-activation
gate (`503 rate-limit-not-configured`) when the API key is bound
but this binding is NOT, so the operator can't accidentally expose
the quota by skipping this step.

#### Step 3 — Re-add the rate-limit binding to wrangler.jsonc and redeploy

Open `apps/agent/wrangler.jsonc` and locate the operator-action
comment block (search for `T-090 v1.1 GA (#430)` under
`unsafe.bindings`). The block contains the exact binding
declaration the file shipped without — paste it back in, replacing
`<chosen-id>` with the namespace id from step 2.

Then redeploy:

```bash
pnpm --filter @vaipakam/agent run deploy
```

Verify the binding landed on the live Worker:

```bash
npx wrangler deployments list --name vaipakam-agent | head -5
# Open the latest deployment in the Cloudflare dashboard and
# confirm `INTENT_FUSION_POST_RATELIMIT` appears under Bindings
# (the existing `ONEINCH_API_KEY` secret binding should already
# be present and unchanged).
```

#### Step 4 — Smoke test the activated bridge

The fastest end-to-end check posts a commit on Base Sepolia (which
the dapp's chain gate allows + the agent's mainnet allow-list
rejects). The expected result: the on-chain commit succeeds, the
agent endpoint returns a `queued` ack with the unsupported-chain
note, and the borrower's panel surfaces it. This validates every
gate up to the upstream submit without spending a 1inch quota
request on the live key.

For a mainnet smoke test (deliberately scoped down to a small loan
value), the expected result is a 2xx from the agent endpoint with
the upstream 1inch orderbook response in the body. Tail the live
Worker logs while the smoke test runs:

```bash
cd apps/agent && npx wrangler tail --format=pretty
```

Look for the matching `[intent/fusion/post]` log line; any
`commit-tx-not-found`, `orderhash-not-in-commit-tx`,
`order-fields-mismatch`, or `commit-no-longer-live` rejection
indicates a misconfiguration that needs investigation before the
borrower-facing surface is announced.

#### Rollback

To disable the bridge, comment out the same two bindings in
`apps/agent/wrangler.jsonc` and redeploy. The agent endpoint
short-circuits back to the queued-ack pre-activation state on the
next request without losing any in-flight commit state — the
on-chain commit + cancel paths remain functional throughout the
binding flip.

#### Quick sanity check from the frontend (added 2026-05-07)

The frontend's diagnostics surface now exposes the same signals
without the operator having to drop to a shell. After connecting
the wallet to the deployed chain:

- **Top-bar status pill** — hover the small ⓘ next to the indexer
  status badge. The popover shows `Last safe block (indexed)`,
  `Last safe block (available)`, and `Blocks to catch up` in
  block-space. Green pill + small gap = healthy. Amber/red pill =
  the same condition the cursor query above would show.
- **Diagnostics drawer (LifeBuoy FAB → expand "Chain & Indexer"
  panel)** — same numbers plus `Live-tail status` (In sync /
  Catching up · ~N blocks remaining / Deep backlog), the indexer
  cursor's `updated_at` timestamp, the indexer endpoint URL, and
  a `Next index fetch in: Ns` countdown to the next D1 read. The
  countdown ticking from 30 → 0 confirms the polling loop is
  alive without needing a `wrangler tail`.

These read directly from the same D1 table + chain RPC the shell
queries hit, so they're not a separate source of truth — they're
the same data, surfaced in the UI for operators who'd rather not
context-switch to a terminal during a deploy verification.

### 1. Per-chain deploy (run 3 times)

Each invocation deploys contracts, runs the post-cut facet-count
assertion (per-lane CCIP rate limits are applied later on the VPFI
TokenPool via `VpfiPoolRateGovernor` during CCIP wiring — the former
mirror-only BuyAdapter rate-limit step is gone with the adapter,
#687-A), exports ABIs + `deployments.json` to **both** frontend and watcher,
and ships frontend + watcher Cloudflare deploys. The `--fresh`
flag wipes prior state so each rehearsal starts from zero.

```bash
bash contracts/script/deploy-chain.sh base-sepolia --fresh
bash contracts/script/deploy-chain.sh arb-sepolia  --fresh
bash contracts/script/deploy-chain.sh op-sepolia   --fresh
```

The post-deploy health check (step `[5d]`) runs on every chain and
its log is persisted to
`deployments/<slug>/.history/health-<unix-ts>.log` for audit.

#### Before a `--fresh` redeploy of a chain that already carries reward state: drain the remittances

A fresh Diamond is a new epoch. The indexer resets the chain's rows
(ProjectDetailsREADME, "Deployment Epochs"), and the keeper serves only the
ACTIVE Diamond of each chain: its cursors and private state are namespaced by
Diamond or reset on the change (#2497). So nothing in the keeper picks up
reward-budget remittance work left on a retired Diamond. That covers a Pending
reservation still waiting for its acknowledgement, and a released one whose
late delivery has not yet been acknowledged, which leaves its stranded
recycled share counted as in transit. The retired Diamond stays
on-chain and its funds stay settleable there, but only by hand.

So drain first, following the rule the #1566 design sets for every transition
(`Vpfi1566CanonicalDeliveredBoundDesign.md`, "The cutover DRAINS AND REJECTS"):

1. Stop new remittances from the canonical chain. Disarm the keeper's
   `REWARD_REMIT_ENABLED`, so no `remitRewardBudget` is sent. Leave
   `REWARD_REMIT_ACK_ENABLED` armed: the acknowledgement pass has its own
   flag (#3100), so it keeps acknowledging the remittances already in flight.
2. On the canonical Diamond, read `getRemitReservationNonce` and every
   reservation below it. Wait until every one is acknowledged (status 2), or
   released (status 3) with its stranded share stamped and resolved. While
   `REWARD_REMIT_ACK_ENABLED` stays armed, the keeper does this on its own.
   Disarm it only after the last reservation has settled, just before the
   redeploy.
3. Only then redeploy. Record any reservation that will not settle, by id,
   in the deploy's release fragment, so the leftover is stated, not implied.

This applies to the canonical chain and, as #2561 explains, to a mirror
redeployed on its own. A chain whose reservation nonce is 0 has nothing to
drain.

**What happens if a mirror is redeployed without the drain** (#2561, on a
canonical Diamond that carries it). Base records, for every remittance, the
remote messenger the message was bound to; `getRemitRoute(remitId)` returns it
beside the remote messenger the lane names now. That adapter is the whole
route: it hands the message to whatever receiver it has registered when the
message executes. So a mirror redeployed behind the SAME messenger, with the
receiver re-registered, still receives messages that had not yet executed. A
mirror redeployed with a NEW messenger, and Base's lane re-pointed at it, never
receives a message bound to the old one, so the new mirror never holds its
receipt. The keeper's ack pass then posts one ops alert per run, "N
remittance(s) still Pending on Base were sent through a remote adapter the lane
no longer names". It lists each remittance with its age, the adapter it was
sent to, the adapter the lane names now (or "no adapter"), the CCIP message id
and the amount, and re-posts each daily while it stays Pending.

The record cannot see one case: a message that executed at the OLD receiver
before it was replaced behind the same messenger, and was not yet
acknowledged. Its receipt is on the old Diamond, and its route reads as
current. That case, and a message waiting on CCIP for manual execution, is
caught by a second alert. A Pending remittance with no receipt on the mirror
the keeper reads more than 8 hours after its send (CCIP's usual
smart-execution window) is reported as "N remittance(s) still Pending on Base
have no receipt on the mirror the keeper reads … The keeper does not know
why", with the same evidence. Check the message on the CCIP explorer first.
A remittance whose receipt the keeper cannot read gets a third alert, "… went
to a chain where this keeper cannot read their receipts", with its route as
Base records it and the cause in its line. Either the keeper has no RPC secret
or deployment entry for that chain (give it both), or that chain's Diamond
answered the receipt read with an error (point the keeper's deployment entry
at the Diamond that holds the receipts). Once it can read them it acknowledges
any it finds. One whose route is a
retired adapter gets the retired-route alert instead, with the missing
configuration named in its line, because configuring the chain cannot reach a
receipt behind the old adapter.

A released remittance that waits for a late acknowledgement gets the
retired-route alert from the late path. That alert names what is still
outstanding: its stranded share, that the share is not yet stamped, or the
compensation gate it holds. The keeper settles none of these. The operator's
options, on the evidence:

1. Pending, and the message waits for manual execution on CCIP: execute it
   there. The receipt then appears and the keeper acknowledges it by itself.
2. Pending, and the message executed behind the old adapter, or at a receiver
   since replaced: acknowledge it by hand from the mirror Diamond that holds
   its receipt. That is the receiver the adapter had registered when the
   message executed, which the destination transaction shows (find it on the
   CCIP explorer by message id). Do not assume it is the pre-redeploy mirror,
   and if the message has not executed, no Diamond can acknowledge it yet. Base only accepts acknowledgements from the lane's current peers, so
   this needs the old remote messenger and channel peer restored on Base's
   `CcipMessenger` for the duration, then the redeploy's values put back (the
   recovery shape in AdminConfigurableKnobsAndSwitches, "Rotating a channel
   peer"). For a receiver replaced behind the same messenger, that means
   registering the old receiver's channel again. While the old adapter is
   restored the retired-route alert clears; the overdue alert stays while the
   receipt is missing.

   **Restoring the old remote messenger also points Base's OUTBOUND traffic
   to that chain at the retired adapter**, because `CcipMessenger` sends every
   message through the same per-chain record it accepts acknowledgements from.
   Any remittance, reward broadcast or other message Base sends to that chain
   while the old values are in place goes to the retired deployment. So, in
   this order: set the keeper's `REWARD_REMIT_ENABLED` and
   `REWARD_REMIT_ACK_ENABLED` to `false` and restart it (this stops the new
   remittances and the keeper's own acknowledgements), and
   hold every other send from Base to that chain, manual remittances
   included; then restore the old values, send the acknowledgement, and put
   the redeploy's values back as soon as it executes on Base; then check
   Base's messenger for any message sent to that chain inside the window, and
   treat each one as sent to the retired adapter (it gets the retired-route
   alert); and only then re-arm both flags and restart. Arming
   flags need the owner's OK as usual. Or, only when the destination receipt shows the
   remittance CONSUMED, finalize it on Base with
   `finalizeRemitReservation(remitId)`. That is the operator's consumption
   attestation: it records a zero received figure, books the reservation's
   recycled share and clears any compensation gate it holds. A quarantined or
   provisional receipt is not that evidence; acknowledge it from its Diamond
   as above, so Base sees its real classification.
3. Pending, and it will never execute: `releaseRemitReservation(remitId)`, no
   sooner than seven days after the send.
4. Released, with its stranded share or compensation gate unresolved: a late
   acknowledgement from the Diamond that holds its receipt (identified as in
   2), or `recordRecoveryCeremony`
   for value a governance ceremony brought back to the Diamond and
   `recordRecoveryTerminalLoss` for governance-evidenced loss of the rest. A
   compensation gate clears once the two cover the remittance's total.

Record whichever was done, by remit id, in the redeploy's release fragment.
Each alert clears on its own once the reservation is settled, its receipt
appears, or its reason no longer holds. A canonical
Diamond deployed before #2561 records no route, so for it the drain above is
the only safeguard. That was the case for Base Sepolia on 2026-10-17: both the retired
Diamond `0xd89fd7…b995` and the new one read nonce 0.

### 2. Cross-chain CCIP wiring (run ONCE per chain after step 1 on all chains, any order)

```bash
bash contracts/script/deploy-testnet.sh base-sepolia --phase ccip-wire
bash contracts/script/deploy-testnet.sh arb-sepolia  --phase ccip-wire
bash contracts/script/deploy-testnet.sh op-sepolia   --phase ccip-wire
```

The pass order across chains is free — every step reads only
`contracts`-phase artifacts. (#1568 C2: the repatriation lane-capacity
bounds resolve registry → active pool → lane membership → limiter
bucket LIVE at issuance/execution; the only repatriation wiring this
phase performs is `setRepatriationTokenAdminRegistry`, so there are no
per-lane ceilings to derive, record, or order, and a CCT pool rotation
auto-tracks.)

Each invocation runs `ConfigureCcip.s.sol`, which reads every chain's
`deployments/<slug>/addresses.json` and registers chain selectors,
remote messengers, channel peers, the per-lane VPFI TokenPool rate
limits (through the bounds-checked `VpfiPoolRateGovernor`), and the
`TokenAdminRegistry` CCT registration. Idempotent — safe to re-run on
partial fail or to add a new chain to an existing topology. Requires
`CCIP_LANE_CHAIN_IDS_<SLUG>` + `CCIP_GUARDIAN` in the committed settings file
(`contracts/deployments/<testnets|mainnets>.settings.env`, #5225). (The LayerZero-era
`deploy-peers.sh` / `setPeer` mesh — including the removed Buy lane —
is gone; the subsection below is kept as the 2026-05 rehearsal record.)

#### Mixed-authority case: when handover already happened on some chains (historical — LayerZero-era `deploy-peers.sh` mechanics)

`deploy-peers.sh` overrides `PRIVATE_KEY → ADMIN_PRIVATE_KEY` because
`DeployVPFI*` / `DeployRewardOAppCreate2` transfer OApp ownership to
`ADMIN_ADDRESS` at end-of-script. After the multi-party Safe acceptance
ceremony, OApps on chains where the ceremony completed are owned by
the **Safe**, and ADMIN-signed `setPeer` from those chains reverts
`OwnableUnauthorizedAccount`.

When the OApp ownership state differs across chains (typical during a
phased handover), the peer-wiring matrix splits across two authority
contexts:

- **ADMIN-signable legs** (source chain still ADMIN-EOA-owned): broadcast
  via `cast send` with `ADMIN_PRIVATE_KEY`, OR via
  `deploy-peers.sh --only-chains <slug>` if the script can complete its
  ≥2-chains preflight.
- **Safe-signable legs** (source chain owned by the multisig): emit a
  Safe Transaction-Builder JSON listing every `setPeer` with decoded
  `_eid` + `_peer` arguments, then execute via `app.safe.global → Apps
  → Transaction Builder`.

Reference batch files for the 2026-05 testnet rehearsal:
[`docs/ops/safe-batches/peer-wiring-base-sepolia.json`](safe-batches/peer-wiring-base-sepolia.json)
(6 tx) and [`peer-wiring-sepolia.json`](safe-batches/peer-wiring-sepolia.json)
(4 tx). The README in [`docs/ops/safe-batches/`](safe-batches/) covers
the per-batch eyeball-check, Safe UI workflow, and the `cast call`
verify-after-execute step.

**Mainnet shape** assumes full Safe handover happened first, so the
entire 14-leg matrix is Safe-signable — emit one batch JSON per chain
and execute. The auth-mismatch case above only occurs during phased
handovers (e.g. when one chain's Safe SDK lands earlier than another's).

### 3. Smoke tests (positive flow and midpoint sweeps)

None of the flow scripts is a post-deploy check for a shared chain, and each
refuses one (#848, #2763): `PositiveFlows.s.sol`, the staged modules under
`script/positive-flows/` (`PositiveFlowsMidpoints` and `PositiveFlowsRefusals` included) all re-point the
Diamond's oracle (and, for some, its sanctions oracle and risk parameters) at
mocks they deploy, which on a live testnet would replace the chain's real price
and sanctions sources. They share one guard (`script/lib/RehearsalChain.sol`):
a local Anvil always runs, a production chain never does, and a known testnet
runs only when `REHEARSAL_ALLOW_CHAIN_ID` names it, for a Diamond deployed for
the rehearsal.

To check that a live deployment behaves as documented, drive it on a local
fork with the `contracts/script/fork-scenarios/` driver instead. Run the flow
scripts on a local Anvil (section 5a), or on a rehearsal Diamond:

```bash
REHEARSAL_ALLOW_CHAIN_ID=84532 RPC_URL=$BASE_SEPOLIA_RPC_URL \
  bash script/positive-flows/run-staged.sh PositiveFlowsMidpoints
```

`PositiveFlowsMidpoints` stands up 14 UI-testable midpoint states, a varied open-offer book among them, and leaves
them in place for checking the app by hand.

### 4. Recovery from a mid-flight failure

If a chain's `deploy-chain.sh` died at any step, re-run with
`--resume`:

```bash
bash contracts/script/deploy-chain.sh arb-sepolia --resume
```

`--resume` reads `.markers/<step>.done` files and skips every step
that already landed, restarting at the step that failed. The
diamond + timelock won't be redeployed; the script picks up at
the actual failure point. Use `--fresh` instead if you want to
discard the partial deploy entirely.

### 5. Mid-rehearsal `forge verify-contract`

Add `--verify-contracts` to any rehearsal run to dry-run the
explorer-verification step that mainnet needs:

```bash
bash contracts/script/deploy-chain.sh base-sepolia --fresh --verify-contracts
```

Requires `ETHERSCAN_API_KEY` (or chain-specific equivalent in
`foundry.toml`'s `[etherscan]` block). Failures don't abort the
deploy — they're logged + summarised so the operator can re-verify
manually for any contract that didn't take.

### The launch list and the daily launch check (#3824)

`contracts/script/launch/launch-list.json` is the one statement of what each
chain is meant to carry at launch. Each row names a feature and its value on
a main network, on a test network and, where it differs, on one chain:
`on`, `off` or `not-installed`. A chain the row gives no value for reads
**unanswered**; a production chain may not be handed over with an unanswered
row, and a test network does not compare it.

The deploy follows the list in three places:

- **Before anything is broadcast**, the wrappers compare `--skip-vpfi` with
  the `platform-token-and-transport` row. A run that would deploy the
  platform token and its transport where the list says `not-installed` is
  refused, and so is a `--skip-vpfi` run where the list expects them, unless
  the chain's artifact already records them (a re-run after the stack
  landed). `deploy-mainnet.sh` takes no flag for this: it reads the row
  itself, once, and every phase follows it. Where the row says
  `not-installed` (every main network at launch), the contracts phase
  deploys no platform token and no cross-chain stack, `ccip-wire` has
  nothing to wire, preflight and configure ask for none of the token's,
  transport's or rewards' settings,
  every `CCIP_*` value and lane list from the settings file is cleared so
  the launch declares no pool or lane, and verify reports the rate-limit
  check as not applicable (and fails if the artifact records a pool). An
  unanswered row refuses the run.
- **`DeployDiamond`** deploys the rate reference only where the
  `rate-reference` row is not `not-installed`; elsewhere the protocol
  registry names none and every market-linked read reports "no reference".
  The reference is born with no series. `proposeSeries` only notes each
  source's borrowing index; the first update at least the series' minimum
  spacing later gives it its first figure, and it can open once it has one
  and the reference's delay has passed. On a testnet
  `ConfigureRateReference.s.sol` proposes in its first run and opens in a
  second one, at least 15 minutes later. The deploy plan
  (`deploy-plan.mjs`) holds that second run after the launches, with its wait,
  and reads every series back; only a deploy without the plan runs it by hand.
  An approved change that nobody applies within 14 days of its delay lapses
  and is proposed again.
  - Before naming a source, check that its reader fits the market: the index
    it reads is the one that market's borrowers owe by, it only grows, and
    the market's second figure confirms it (a proposal is refused with
    `SourceNotConfirmed` otherwise). One market is one source, whichever
    reader asks it.
  - Mute only when the reference should stop. For one bad source, propose a
    series without it.
- **`flash-lending` and `internal-match`** are switches, not installs, and
  both default off in the Diamond. `internal-match` stays `off` on every
  network until its fixes deploy. `flash-lending` is `on` on every network
  (owner decision 2026-12-02): `DeployDiamond` step 5h reads the row and,
  while the deployer still holds `ADMIN_ROLE`, sets the lender fee bounds
  from `contracts/script/launch/launch-settings.json` (5/5 bps at launch)
  and turns the switch on. The
  handover gate and the daily launch check read each from the Diamond's own
  settings getter and report a chain whose switch disagrees with its row.
  Changing a switch's launch state is a decision recorded by changing its
  row first.
- **Where `flash-lending` is on**, the daily launch check also compares the
  flash fee bounds with the governed values in
  `contracts/script/launch/launch-settings.json` (5/5 bps at launch, within a
  100 bps cap) and the platform part of the fee (0 at launch, `getFlashPlatformShare`;
  unknown on a Diamond that does not route it), and runs five probes on its local copy of the chain,
  sending nothing: a loan from a lender with no consent draws nothing, a
  lender can turn consent off while the platform is paused, a sanctioned
  caller is refused, a closing network refuses every caller, and a one-unit
  flash loan from a lender whose consent the chain records (found from
  `FlashConsentSet` since the deploy block), repaid with its fee, leaves the
  treasury's and the Diamond's balance of the asset unchanged. That last
  probe is unknown until some lender has consented and holds the asset.
  On a Diamond still paused before launch, the borrowing probes first lift
  the pause on the local copy through an `UNPAUSER_ROLE` holder they know
  of (otherwise unknown). Its public
  line carries the fee bounds and the probe counts; set
  `LAUNCH_CHECK_DETAIL=true` on an operator's own run for each probe's
  result.
- **`basket-lowest-tier`** (`contracts/script/launch/launch-settings.json`,
  #4829) is the lowest liquidity tier an asset may have to enter a basket.
  `DeployDiamond` step 5i reads the row: a production chain leaves the
  setting unset, which reads 3 (the deepest); a test network gets 1 (the
  thinnest), written while the deployer still holds `ADMIN_ROLE`. The daily
  launch check compares `getBasketLowestTier()` with the row
  (`LAUNCH_CHECK_BASKET_TIER`).
- **`basket-loans-complete`** (launch list, #4537) refuses a main network
  until every step on an open basket loan works: full and partial repayment,
  adding collateral by hand, partial withdrawal, preclose, the lender's
  direct and listed sale, payments from the reserve (interest, and repaying
  on the due date), the public reads for the network, the wallet and the
  position, and a later asset's sale range that does not move with what an
  earlier one raised, with a liquidation's form (a partial, or a close) chosen
  from the preview before anything is sold. It reads one bit for each from the Diamond's
  `basketRoutesCarried()`; a Diamond without that read counts as none. Until
  the row is on, do not turn on `setBasketsEnabled` on any network. The
  testnet desired file writes it as `false`.
- **`vault-lien-increases`** (launch list, #3379) refuses a main network
  until the vault code itself lets a lien grow only with the owner's
  authorization, a draw on one, or a proven move of money already held, and
  only as far as free balance covers it, with auction holds on records of
  their own. It reads `LIEN_INCREASE_RULE()` from the vault's ledger code;
  code that states no rule reads off.
- **`last-resort-hold`** (launch list, #3640) refuses a main network until
  the last resort of a loan whose price source ended waits while a move to a
  new source is announced (#3437). It reads the Diamond's
  `lastResortHoldRule()`; a Diamond without that read states no rule and
  reads off.
- **`grace-sales`** (launch list, #3334) is a switch that starts off. It
  waits for card #3334: until that card closes, do not turn on
  `setGraceSaleEnabled` on any network. The handover gate and the daily
  launch check read `graceSaleEnabled()` and refuse a main network where it
  is on.
- **A feature switched on beside flash lending needs a flash-reach review
  first.** A flash loan reaches every other feature in the same transaction,
  so on a main network every other row that is `on` must name its review in
  a non-empty `flashReach`, or the launch list is refused (the deploy, the
  handover gate and the daily check all stop). A feature that has no row yet
  gets one, with that review, before its switch goes on.
- **Basket loans also wait for the keeper** (#4537), on every network, the
  test networks included. The launch list reads the chain, so it can say that
  the contract steps work but not that anyone runs them. Do not turn on
  `setBasketsEnabled` on a network, in its settings file or by hand, until all
  three hold there:
  1. no basket row in `contracts/permissionless-steps.json` is a `gap`;
  2. the passes those rows name are armed on the keeper machine for that
     network ([`KeeperMachine.md`](KeeperMachine.md) §5);
  3. `/keeper/steps?chainId=<id>` shows each basket step as `running` on that
     network's Diamond, with no named reason beside it. A basket step missing
     from the answer is not running.

  If the keeper later stops servicing baskets on a network, turn the switch
  off there. That stops new basket loans only; the open ones still need the
  passes, so bring those back first.
- **After the last deploy step**, `RecordLaunchList.s.sol` (read-only)
  writes the chain's `notInstalled` declaration into its `addresses.json`:
  every row the list expects `not-installed`, each proved on the chain
  before it is written. A row the chain shows on, half installed or
  unreadable refuses the whole record. Commit the artifact with the
  declaration; `exportFrontendDeployments.sh` carries it into the bundle
  and refuses an id the list does not carry.

`Launch.s.sol`, the handover plan and the handover gate read the same
declaration: a chain that declares the platform token not installed needs no
messenger, pool, rate governor or reward messenger, and its reward role must
read unconfigured. A chain with no reward messenger and no declaration is
refused rather than read as "no rewards".

When the handover gate passes, the deploy writes `handover.json` beside the
chain's `addresses.json`: the principals and the Diamond the gate proved.
Commit it. The daily launch check (`.github/workflows/launch-check.yml`)
replays that record into the gate's own topology check, so it holds the
chain to exactly what the gate proved, and compares every row of the list
with the chain. Its issue names only row ids and states; nothing it read is
published. For the reasons behind a difference, run the read yourself:

```bash
cd contracts
CHAIN_SLUG=<slug> LAUNCH_CHECK_DETAIL=true forge script script/LaunchCheck.s.sol --rpc-url <rpc>
```

The check runs on every chain listed in `deployments/.active-chains`. A
listed chain whose folder records no Diamond, or a list that names no chain,
fails the run and opens its own issue, "Launch check: check not running for
a listed network"; the other chains are still checked. Its RPC URLs come
from the `LAUNCH_CHECK_RPC_URLS` secret in the `main-only` environment, a
JSON object of chain folder name to URL. An unknown read is never a pass,
and an output with a line missing, repeated or not known is refused whole.

A record is only ever read against its own network. `LaunchCheck`,
`HandoverGate`, `Handover` and `Launch` compare the record's `chainId` with
the connected chain before anything else and stop when they differ or the
record has none: "is the record of chain X, but the connected network is
chain Y". The remedy is the RPC URL or the selected folder, never an edit of
the record.

Every run also prints the network's wind-down state (#3858): `open`,
`closing` with the open loans and offers and the earliest day it can be
closed, or `closed`, where a record the chain contradicts fails by name. The
steps are in "Winding down a network" in the governance runbook.

Every run also reads the price guard's secondary sources (#3937). For every
asset the guard's feed registry prices, each source the guard is set to ask
and still counts must agree with the asset's primary price. A counted source
whose read fails, that has no reading, or that is not asked because the
asset has no pair name is a difference, and so is any source that is not
removed and disagrees. A muted source that cannot read is not one: muting is
a governance step with its own event. The public line gives counts only;
the operator's detailed read names the asset and the source. The asset set
comes from the registry's history, back to the registry's construction; a
registry reused from an older deploy needs
`LAUNCH_CHECK_FEED_REGISTRY_FROM_BLOCK` set to a block before it, or the
read is unknown.

It also reads the figures behind the prices again (`LAUNCH_CHECK_PRICE_FIGURES`,
counts only, also in the run's summary). A registered feed whose decimal count
is no longer the register's is a difference, and so is a sequencer feed that
cannot be read; a feed or token that does not answer its count is unknown.
The line also counts the cross-checked assets with no reading in the last
day, which is told and never judged, and says that pinned price versions and
their places left are unknown, because the guard has no read for them.

### 6. Mainnet readiness checklist

Once the testnet rehearsal is green, declare readiness only after
each item is checked:

- [ ] The confidence-tier pass was armed at deploy, and every launch
      asset reads the second tier's size in `getExposure` (see "Warm-up
      before announcing lending" above). Only then do the app and the
      site point at the Diamond.

- [ ] Every chain's `addresses.json` carries the `notInstalled`
      declaration `RecordLaunchList` wrote, every production chain's
      launch list rows are answered, and the daily launch check reads
      `pass` for every chain listed in `.active-chains` (see "The launch
      list and the daily launch check" above).
- [ ] All 3 chains' `deploy-chain.sh` finished with `[5d] health
      check` green, and after the CCIP wiring pass every chain's VPFI
      TokenPool has finite per-lane CCIP rate limits set through the
      bounds-checked `VpfiPoolRateGovernor` (the governor refuses to
      disable a lane's limit; the script's mainnet `--phase verify`
      refuses to ship unless the governor is the pool's
      `rateLimitAdmin` and at least one lane is configured). (The
      former mirror-BuyAdapter rate-limit check is gone with the
      adapter, #687-A.) This item applies only where the launch list
      expects the platform token and its transport installed.
- [ ] `--phase ccip-wire` ran clean on every chain (`ConfigureCcip.s.sol`
      completed: peers, lanes, rate limits, and CCT registration all
      landed with no `⚠` lines).
- [ ] On every chain, the Diamond's repatriation registry is wired
      (#1568 C2 — the live lane-capacity bounds resolve the active pool
      through it; unset = the bounded surfaces are dark):
      `cast call $DIAMOND 'getRepatriationTokenAdminRegistry()(address)'`
      returns that chain's CCIP TokenAdminRegistry, not the zero
      address.
- [ ] `PositiveFlows.s.sol` (a simulation), the staged positive-flow
      modules through `script/positive-flows/run-staged.sh`, including
      `PositiveFlowsMidpoints`, green on every chain.
      On a live chain, `run-staged.sh PositiveFlowsTimed` waits out the
      cancel cooldowns and then stops with exit code 75 before PF-116's
      month-long wait; run it again once the time it prints has passed.
      Capture the broadcast logs in
      `docs/internal/RehearsalReports/<date>/` (a private, git-ignored
      folder, #2764: the logs stay off GitHub). The positive flows run
      only against a Diamond deployed for the rehearsal, with
      `REHEARSAL_ALLOW_CHAIN_ID` set to that chain's id: their
      fixture replaces the Diamond's oracle and sanctions sources with
      mocks, so never point them at a Diamond anything live reads.
- [ ] `deployment_source.json` on every chain points at the same
      monorepo commit + clean working tree (`monorepoCommit` ends
      WITHOUT ` (dirty)`).
- [ ] Block-explorer source verification ran clean on at least one
      mirror chain (catches any bytecode-vs-source drift before
      mainnet).
- [ ] Frontend visibly hydrates analytics + offer book correctly on
      every chain after the rehearsal.
- [ ] Request traces are off on every Worker (dashboard, Worker, Settings,
      Observability). Each `wrangler.jsonc` turns them off by name and
      `check-keep-vars` asserts it, but a switch flipped in the dashboard
      stays until the next deploy.
- [ ] The Cloudflare account is on **Workers Paid**, the read-only RPC
      proxy (`apps/rpc-proxy`, #1724) is deployed with its eight
      dedicated `RPC_PROXY_*` secrets and a bound hostname, and the app
      is built with `VITE_RPC_PROXY_ORIGIN` and no per-chain RPC or WSS
      URL. The app's build refuses a mainnet deployment without the
      proxy, so this cannot be skipped silently; the plan comes first
      because an open app tab sends hundreds of requests an hour, which
      Workers Free's daily allowance would not carry at launch. Steps in
      [`apps/rpc-proxy/README.md`](../../apps/rpc-proxy/README.md).
- [ ] The operations baseline in
      [`MainnetOpsBaseline.md`](MainnetOpsBaseline.md) (#3243) is met and
      recorded: a dedicated, hardened keeper host with no automated session
      on it, a separate key per role, host monitoring, the per-chain private
      submission decision (#3240), production credentials scoped per
      service and kept off machines automated sessions can read, and a
      dated rotation record for every bot token and signing key. Name who
      checked it and when.

---

## Adding support for a new chain

Before you can run a single deploy step on a chain, the codebase must
*know* that chain — the per-chain Diamond address, env-var prefix, LZ
endpoint id, and frontend wagmi record. Adding a new chain is **exactly
four code edits**:

1. **`contracts/script/lib/Deployments.sol#chainSlug()`** — add
   `if (cid == X) return "<slug>";`. The slug becomes the
   `deployments/<slug>/addresses.json` directory name.
2. **`contracts/script/lib/Deployments.sol#envPrefix()`** — add
   `if (cid == X) return "<PREFIX>_";`. This is the binding that turns
   `block.chainid == 97` into `vm.envAddress("BNB_TESTNET_DIAMOND_ADDRESS")`
   when the artifact file is missing. It is also the prefix
   `ConfigureOracle` and `DeployUniV3Adapter` read the
   chain's settings under (#1721), so it must equal the wrappers'
   `CCIP_SLUG` plus `_`.
3. **`contracts/script/lib/Deployments.sol#ccipSelectorForChainId()`** —
   add the chain's CCIP chain-selector row (from Chainlink's published
   Supported Networks directory), the CCIP analogue of what used to be
   an endpoint-id row here. There is no longer an `lzEidForChain()` to
   edit and nothing stamps `addresses.json#lzEid` — the resolver and the
   stamp were both removed once the transport became CCIP-only. Set the
   chain's `CCIP_ROUTER_<SLUG>` / `CCIP_RMN_PROXY_<SLUG>` /
   `CCIP_TOKEN_ADMIN_REGISTRY_<SLUG>` /
   `CCIP_REGISTRY_MODULE_OWNER_CUSTOM_<SLUG>` in the committed settings file alongside it, and
   add the chain id to `CCIP_LANE_CHAIN_IDS` on every chain that should
   route to it.
4. **`apps/app/src/chain/chains.ts`** — add the chain's DISPLAY
   metadata to `CHAIN_META` (name, native gas symbol, and its
   `rpcUrlEnvKey`, the `VITE_*` name its RPC URL is read from).
   Addresses are NOT listed here: the connected app treats a chain as
   supported iff `@vaipakam/contracts/deployments` carries a Diamond
   for it, so `diamondAddress` / `deployBlock` / facet addresses flow
   in from the bundle on the next build and this file never holds one.

   > This step changed shape in #1854. The retired connected app kept a
   > per-chain `ChainConfig` record (see git history before that PR) that
   > spelled out every `VITE_<PREFIX>_*` key it consumed; miss it and
   > the env vars were dead text. `apps/app` derives all of that from
   > the deployments bundle, so only the display metadata and the RPC
   > env-key name are hand-written. (The historical `vpfiBuyAdapter` /
   > `vpfiBuyPaymentToken` keys went with the buy adapter, #687-A.)

The settings file, `.env` and `.env.local` are **just storage** for
the values those four code rows look up. **Without the four code edits,
the env vars are dead text**: setting `BNB_TESTNET_WETH_ADDRESS` in
the settings file does nothing if `Deployments.sol#envPrefix()` doesn't return
`"BNB_TESTNET_"` for chainid 97.

Quick sanity check after the four edits:

```bash
# Solidity side — should not revert and should produce the expected slug
forge script -vv --rpc-url $NEW_CHAIN_RPC_URL \
  --sig 'run()' contracts/script/PrintChainSlug.s.sol  # if you have it,
                                                       # else just attempt
                                                       # any Deploy* in dry-run
                                                       # — chainSlug()/envPrefix()
                                                       # are called in writeChainHeader.

# Frontend side — should compile and the new chainId should appear in the picker
cd apps/app && node_modules/.bin/tsc -b --noEmit && npm run dev
```

After those pass, the per-chain runbook (e.g.
[`BaseSepoliaDeploy.md`](./BaseSepoliaDeploy.md),
[`BNBTestnetDeploy.md`](./BNBTestnetDeploy.md)) is the cookbook for the
actual broadcasts.

---

## #757 — near-real-time indexer ingest (Durable Object + webhook): operator activation

The `apps/indexer` Worker ships with a per-chain ingest **Durable Object**
(`ChainIngestDO`) and an inbound webhook route (`POST /hooks/chain-event`). The
DO path is gated by the `CHAIN_INGEST_VIA_DO` var: while unset/not `"true"` the
cron keeps the legacy round-robin inline scan and the webhook 200-no-ops, so the
CODE defaults off and merely deploying it never re-routes live ingest.

> **Activation state of the checked-in config:** as of the #757 testnet rollout,
> `apps/indexer/wrangler.jsonc` commits `CHAIN_INGEST_VIA_DO: "true"` plus the
> per-chain `ALCHEMY_WEBHOOK_SIGNING_KEY_<chainId>` bindings — i.e. the checked-in
> baseline has DO ingest **ON** for the active testnet chains. An environment
> that uses this config as its baseline switches the cron to DO pings on the
> first deploy; the secrets below must exist first (wrangler validates every
> binding at deploy). To keep a fresh environment off, set the var back to a
> non-`"true"` value (or drop it) and remove the signing-key bindings before
> deploying.

Nothing here is required for correctness; it only lowers staleness (round-robin
minutes → ~1 min from the cron pinging every chain's DO, → seconds once the
provider webhook fires).

**To enable (per environment):**

```bash
# 1. Create ONE Alchemy webhook HMAC signing key PER CHAIN in the SAME Cloudflare
#    Secrets Store the RPC_* secrets live in (store vaipakam-credentials).
#    Alchemy Notify V2 mints a DISTINCT signing key per webhook — there is no
#    team/app-shared key — so the route selects ALCHEMY_WEBHOOK_SIGNING_KEY_<chainId>
#    from the trusted `?chain=` param (falling back to the generic
#    ALCHEMY_WEBHOOK_SIGNING_KEY for a single-chain deploy). The value is the
#    "signing key" Alchemy shows for that chain's webhook (Webhooks dashboard).
#    Pipe the value via stdin (keeps it out of shell history / argv), --scopes
#    workers --remote. One create per active chain (84532 Base Sepolia, 421614
#    Arb Sepolia, 97 BNB Testnet, …):
STORE=1e66429d0fa24aa38a27bc05b7bcf63e
printf '%s' "<base-sepolia signing key>" | wrangler secrets-store secret create "$STORE" \
  --name ALCHEMY_WEBHOOK_SIGNING_KEY_84532  --scopes workers --remote
printf '%s' "<arb-sepolia signing key>"  | wrangler secrets-store secret create "$STORE" \
  --name ALCHEMY_WEBHOOK_SIGNING_KEY_421614 --scopes workers --remote
printf '%s' "<bnb-testnet signing key>"  | wrangler secrets-store secret create "$STORE" \
  --name ALCHEMY_WEBHOOK_SIGNING_KEY_97     --scopes workers --remote
# apps/indexer/wrangler.jsonc binds _84532, _421614 AND _97, and wrangler
# validates EVERY binding at deploy — so create all three (or remove a chain's
# binding) before `wrangler deploy`, else it fails validating the missing one.

# 2. In apps/indexer/wrangler.jsonc, ensure the PER-CHAIN bindings are present
#    (a binding can only be added once its secret exists — wrangler validates at
#    deploy) and the gate var is set:
#      { "binding": "ALCHEMY_WEBHOOK_SIGNING_KEY_84532",  "store_id": "1e66…", "secret_name": "ALCHEMY_WEBHOOK_SIGNING_KEY_84532" }
#      { "binding": "ALCHEMY_WEBHOOK_SIGNING_KEY_421614", "store_id": "1e66…", "secret_name": "ALCHEMY_WEBHOOK_SIGNING_KEY_421614" }
#      "vars": { …, "CHAIN_INGEST_VIA_DO": "true" }
#    (Add a `_<chainId>` binding for every chain you enable a webhook for.)

# 3. Redeploy the indexer Worker — through the package script, which applies
#    pending D1 migrations first and publishes only if they applied (#2214).
#    A bare `wrangler deploy` skips that step; the Worker's schema gate would
#    then hold scheduled ingest until someone applied them.
pnpm --filter @vaipakam/indexer run deploy
```

**Provision the provider webhook (one per chain):** create an Alchemy **Custom
Webhook** watching the Diamond address, target URL
`https://<indexer-host>/hooks/chain-event?chain=<chainId>` — the `?chain=`
param pins the chain (the Custom Webhook payload carries no `network` field). For
the tightest finalize-wait latency, include `block { number }` in the webhook's
GraphQL selection (absent → the DO still scans to the safe head, just without an
upper-bound hint). The route fails closed (401) for any delivery whose HMAC
doesn't verify, so a mis-configured signing key is safe (it just disables the
fast path; the cron still covers ingest).

**Guarantees that make this safe:** the DO is the single serialized writer (the
runtime never runs its `alarm()` concurrently), reads only the chain's `safe`
(finalized) head, and the event handlers are re-scan-idempotent — so a
missed/duplicate/failed webhook delivery only changes latency, never data.

**Rollback:** set `CHAIN_INGEST_VIA_DO` to an explicit non-`"true"` value —
`"false"` — and redeploy.

> **Do NOT roll back by deleting the line.** Since #1995 the indexer's config
> declares `"keep_vars": true`, which stops a deploy deleting vars that are not
> in the file — so removing `CHAIN_INGEST_VIA_DO` leaves the *already-deployed*
> `"true"` live, and the DO path keeps writing while this runbook says it has
> stopped. That is the worst moment to be wrong about it. An explicit `"false"`
> is uploaded like any other declared var and takes effect immediately.
> Removing the value entirely is a dashboard action, not a deploy.

The cron immediately reverts to the legacy inline scan,
the webhook 200-no-ops, and any already-armed DO alarm bails on its next fire
(it re-checks the gate before scanning). No data migration either direction.

**Verify after enabling:** the per-chain `indexer_cursor` should keep advancing
(same check as "Post-deploy verification" above); webhook deliveries land in the
`webhook_deliveries` dedupe table (pruned to a ~6-hour window by the cron).

(Follow-ups tracked separately: #765 routes the marketplace-republish sweep
per-chain through the DO; Phase B adds a WebSocket push fan-out from the same DO.)

---

## Keeper private D1 — one-time cutover (#2450) — DONE, retired in #2560

There is nothing to run here any more. This section stays so a reader who
remembers the procedure can find where it went.

`apps/keeper` owns a private D1, `vaipakam-keeper-db` (id
`f809ca7a-bc4a-4b17-b5bd-f36c3a3e9095`, binding `KEEPER_DB`), for the
operational state nothing outside the keeper reads. Its schema is
`apps/keeper/migrations/`, and the keeper's `pnpm run deploy` is its one
applier.

Five of those tables began in the shared `vaipakam-warm`: `hf_band_state`,
`keeper_commitment_scan`, `keeper_commitment_day`,
`keeper_remit_ack_frontier` and `keeper_remit_ack`. A one-time copy
(`pnpm --filter @vaipakam/keeper run cutover`) moved their rows across on
2026-10-18, with the keeper stopped. It wrote its completion record
(`keeper_cutover`, plus one digest per copied row in `keeper_cutover_row`)
only once every table matched on both sides. Until #2560 the keeper's
deploy and the machine's per-tick gate both refused to run while the shared
copies held a row that record did not account for.

What #2560 changed:

- Indexer migration `0064_retire_shared_keeper_tables.sql` drops the five
  shared copies. It is drop-only, so it is additive in effect: the keeper
  build serving when it lands already read a missing table as retired and
  passed.
- The copy script and its checks are removed. The keeper's deploy now
  applies and verifies the private migrations, then hands over to the
  shared `verify`. The machine's gate checks only that the private
  migrations are applied.
- The cutover record stays in `vaipakam-keeper-db` as history. Nothing reads
  it, and leaving it in place costs nothing.

Rolling back to a keeper that reads the shared copies is no longer possible:
those tables are gone. The one-runner lease (`keeper_runner_lease`, #2503)
is what keeps a second keeper out. The cutover gate only watched for a
legacy keeper writing the old copies, and it could not see one that only
deleted rows.

## How addresses get persisted

Every deploy script writes its outputs to a single per-chain artifact at:

```
contracts/deployments/<chain-slug>/addresses.json
```

`<chain-slug>` is fixed per chainId (`base-sepolia` for 84532, `sepolia` for
11155111, `bnb-testnet` for 97, etc. — see `Deployments.sol#chainSlug`).
Every Configure / Wire / Upgrade / Seed / smoke-test script reads from
this file via `Deployments.readDiamond()` etc.; operators no longer need
chain-prefixed env vars to follow each fresh deploy. The file is
committed and is the canonical post-deploy source of truth for both the
contract layer and the frontend env builder.

The schema each script populates (no manual editing needed since the
26 April 2026 enrichment):

| Key | Written by |
|---|---|
| `chainId`, `chainSlug`, `deployedAt`, `deployBlock` | `DeployDiamond` |
| `lzEid`, `lzEndpoint` | *(historical — LayerZero removed in T-068; no script writes these any more)* |
| `diamond`, `vaultImpl`, `treasury`, `admin` | `DeployDiamond` |
| `facets.<name>` (×30) | `DeployDiamond` |
| `vpfiToken`, `vpfiTokenImpl` | `DeployVPFIToken` (canonical chain). `vpfiOftAdapter` / `vpfiOftAdapterImpl` are LayerZero-era names retained on the `Deployment` type; the CCIP pool is written as `vpfiTokenPool` by `DeployCrosschain` (row below). `isCanonicalVPFI` has a `Deployments.writeIsCanonicalVpfi` helper but **no live script calls it** |
| `vpfiMirror` | `DeployCrosschain` (mirror chains) — the mirror token's proxy. `vpfiMirrorImpl` is typed on `Deployment` but **no script writes it**: `DeployCrosschain` deploys the implementation and records only the proxy, so a fresh artifact has no such key. *(`DeployVPFIMirror` was removed in T-068.)* |
| `ccipMessenger`, `vpfiTokenPool`, `vpfiPoolRateGovernor`, `rewardMessenger`; mirror chains also `vpfiMirror`, `rewardRemittanceReceiver(+Impl)`, `vpfiReturnSender(+Impl)`; canonical also `buybackRemittanceReceiver(+Impl)`, `vpfiReturnReceiver(+Impl)` | `DeployCrosschain` — the T-068 CCIP path; each chain's messenger address is its own (no CREATE2) |
| `vpfiBuyReceiver`, `vpfiBuyReceiverImpl` | `DeployVPFIBuyReceiver` *(historical — buy flow removed, #687-A)* |
| `vpfiBuyAdapter`, `vpfiBuyAdapterImpl`, `vpfiBuyReceiverEid`, `vpfiBuyPaymentToken` | `DeployVPFIBuyAdapter` *(historical — buy flow removed, #687-A)* |
| `rewardOApp`, `rewardOAppBootstrapImpl`, `rewardOAppRealImpl`, `rewardLocalEid`, `rewardBaseEid` | *(historical — `DeployRewardOAppCreate2` and the CREATE2 reward bootstrap were removed in T-068; the reward messenger is `rewardMessenger`, written by `DeployCrosschain` above)* |
| `rewardMessenger`, `rewardBaseChainId`, `rewardGraceSeconds`, `isCanonicalReward`; mirror chains also `baseRewardDeployment` | `ConfigureRewardReporter` (idempotent overwrite; reads `.rewardMessenger` from the artifact, or `REWARD_MESSENGER_PROXY` as an explicit override that must agree with it) |
| `vpfiBuyWeiPerVpfi`, `vpfiBuyGlobalCap`, `vpfiBuyPerWalletCap`, `vpfiBuyEnabled` | *(historical — fixed-rate sale removed, #687-A; no script writes these any more)* |
| `interactionLaunchTimestamp`, `interactionCapVpfiPerEth` | `SetInteractionLaunch` |
| `weth`, `mockChainlinkAggregator`, `mockUniswapV3Factory`, `mockERC20A/B`, `mockUSDC/WBTC/WETHFeed` | `DeployTestnetLiquidityMocks` |
| `keeperAddress` | **MANUAL (operator-set)** — see "Auto-lend keeper address" below |

### Auto-lend keeper address (#625 WI-1) — manual post-deploy step

`keeperAddress` is the **only** `addresses.json` key not written by a
deploy script. It is the production keeper bot's **signing EOA** — the
public address of the `apps/keeper` Worker's `KEEPER_PRIVATE_KEY`
secret (the same key that signs `matchIntent` / `rollIntentLoan` /
`triggerLiquidation`). The dapp's **Auto-lend** card reads it
(`getDeployment(chainId).keeperAddress`) to offer the lender the
auto-roll / signed-fill delegation step (`ProfileFacet.approveKeeper` +
`setKeeperAccess`).

It is a **public address, not a secret** — but it MUST match the address
the keeper actually signs with, or every delegated `rollIntentLoan` /
keeper-gated `matchIntent` reverts `KeeperAccessRequired`. Steps, once a
chain is deployed and the keeper provisioned:

```bash
# 1. Derive the keeper's public address from its signing key (the value
#    you set as the apps/keeper KEEPER_PRIVATE_KEY Cloudflare secret).
cast wallet address --private-key "$KEEPER_PRIVATE_KEY"

# 2. Add it to that chain's addresses.json (the ONLY manual edit here):
#    contracts/deployments/<chain-slug>/addresses.json
#      { ..., "keeperAddress": "0xKEEPER_EOA" }

# 3. Fold it into the consolidated deployments.json the dapp reads:
bash contracts/script/exportFrontendDeployments.sh
pnpm --filter @vaipakam/app exec tsc -b --noEmit   # consumer still typechecks

# 4. Review `git diff packages/contracts/src/deployments.json` and commit
#    alongside the deploy.
```

**Graceful absence (permissionless intents only)**: while `keeperAddress`
is unset for a chain, the Auto-lend card still lets lenders register +
fund **permissionless** intents — **auto-FILL needs no delegation** (the
keeper fills permissionless intents directly) — and only **hides the
auto-ROLL delegation step**. Note the limit: a lender who chooses the
**keeper-gated (signed-fill) mode** is blocked up front (validation
`errKeeperOnlyNoKeeper`), because no solver can hold the `SIGNED_FILL`
grant a keeper-only intent requires. So keeper-only auto-lend is NOT
available on a chain with no published keeper address. This step is
therefore a hard gate only for keeper-gated intents + all auto-roll; for
plain permissionless lending it's optional. (Pre-live today, so nothing
to populate yet.)

The apps and all three Workers (`apps/{keeper,indexer,agent}`) consume
these via a single consolidated `deployments.json` keyed by `chainId`:

- `packages/contracts/src/deployments.json` — read by
  [`packages/contracts/src/deployments.ts`](../../packages/contracts/src/deployments.ts)
  (`getDeployment(chainId)`) and read directly by
  `apps/app/src/chain/chains.ts`, which treats a chain as supported iff
  the bundle carries a Diamond for it.
  The Cloudflare Workers read this same file through
  `@vaipakam/contracts/deployments`; `getChainConfigs(env)` in each
  Worker's `env.ts` consumes it. There is no second copy — the
  pre-Stage-3 duplicate under the old watcher directory is gone.

It is a merge of every per-chain `addresses.json`. Don't hand-edit it;
it is emitted by:

```bash
bash contracts/script/exportFrontendDeployments.sh
```

The script merges every `deployments/<chain>/addresses.json` and
writes the merged JSON + a `_deployments_source.json` provenance
stamp into the single `packages/contracts/src/` target
(auto-detected; override with `CONTRACTS_PKG_DIR=/abs/path` for a
non-standard layout — the only knob the script has). Every consumer
— the React surfaces and all three Workers — imports that one file
through `@vaipakam/contracts/deployments`, so there is no second
target. Idempotent: re-running with no upstream changes leaves the
output byte-identical.

Run it after every contract redeploy *before*:
- `cd apps/app && npm run deploy` (so new addresses inline into
  the JS bundle), AND
- the Worker deploys — `--filter` once per package, since brace
  expansion would hand pnpm `@vaipakam/indexer` as a script name:
  `pnpm --filter @vaipakam/keeper --filter @vaipakam/indexer
  --filter @vaipakam/agent run deploy` — so each reads the new
  addresses on its next cron tick.

**T-041 — chain-indexer D1 migrations.** Whenever a new migration
file lands under `apps/indexer/migrations/` (e.g. `0006_*.sql`),
apply it to the live D1 database before redeploying the Worker:

```bash
cd apps/indexer
pnpm exec wrangler d1 migrations apply vaipakam-warm --remote
pnpm run deploy
```

`apps/indexer` owns the shared `vaipakam-warm` schema — `apps/keeper`
and `apps/agent` deliberately have no migrations directory of their own
(see the D1 schema-discipline section of `CLAUDE.md`). The apply is
idempotent; D1 tracks the applied high-water mark. The migration step is
independent of contract redeploys; you only need it when the indexer's
schema changes. Skipping it leaves the
Worker referencing columns that don't exist and cron ticks fail
with cryptic "no such column" errors in the logs. See the
"D1 — owns the canonical schema" section of
[`apps/indexer/README.md`](../../apps/indexer/README.md)
"Redeploy / migration upgrade path" for the full sequence and
T-041-specific notes on the bootstrap-time backfill behavior.

**T-046 — chain redeploy / mainnet cutover purge.** When you
redeploy the diamond on a chain (testnet iteration), the Worker's
cached offer / loan / activity rows reference the OLD diamond's offer
IDs / loan IDs. **There is no purge step to run: the indexer owns
this (#1491).** A fresh Diamond is a new indexer *epoch*
(`apps/indexer/src/deploymentEpoch.ts`). `indexer_deployment` records
the Diamond each chain's rows were indexed from, and the first pass
that sees a different, newer Diamond in the bundle resets that chain's
rows in one batch. That covers every table with a `chain_id` column,
except the user-owned ones `apps/indexer/src/diamondEpochKeep.json`
names. The cursor is reset with them, so the scan reseeds from the
new deploy block. A `--fresh` redeploy writes the retired Diamond to
`contracts/deployments/archive-manifest.json`, and the indexer's
deploy seeds it from there. That covers the case a pass alone cannot
judge: an indexer with no prior record for the chain adopts whatever
Diamond it first sees and resets nothing, and the seed is what tells
it the old rows belong to a retired Diamond. The keeper's private database follows the
same Diamond: its `keeper_deployment` record clears that chain's
private rows once the indexer has adopted the new Diamond.
`/health/ingest` states the adopted Diamond per chain, which is how to
confirm the reset happened.

The retired `db:purge-chain` / `db:purge-all` scripts are not
replaced, deliberately: per-chain rows reset by themselves, and a
mainnet chain has its own `chain_id`, so testnet rows never mix with
mainnet ones. Do not run a manual `DELETE` against the shared
database for a redeploy. It would race the indexer's own reset, and
it bypasses the user-owned keep list.

What stays operator-side after this consolidation:

- Frontend `.env.local`: per-chain RPC URLs (with API key),
  WalletConnect project ID, default chain ID, log-chunk tuning,
  feature flags, push channel address.
- Watcher `wrangler.jsonc:vars`: `FRONTEND_ORIGIN`,
  `TG_BOT_USERNAME`, `DIAG_*` knobs.
- Watcher Cloudflare secrets (`wrangler secret put …`):
  `RPC_*` URLs (carry API keys), `TG_BOT_TOKEN`,
  `PUSH_CHANNEL_PK`, aggregator API keys, keeper private key.

Caveat for CI: `apps/app/.env.local` is gitignored. The
addresses themselves are NOT in `.env.local` anymore, so a CI
build that doesn't have the operator's local file will still get
correct Diamond / facet addresses from the committed
`packages/contracts/src/deployments.json`. The CI environment
only needs the operator-side values listed above (RPC URLs,
WalletConnect ID, etc.) — set those in the Cloudflare Workers
Builds → Build environment variables panel one-time, then every
push picks them up.

---

## 0. Pre-flight (before broadcasting any tx)

| Check | Command / Source |
|---|---|
| `forge build` passes | `cd contracts && forge build` |
| `forge test` — 100% pass | `cd contracts && forge test` |
| Gas snapshot reviewed (`.gas-snapshot` diff, operator-local) | `forge snapshot --diff` |
| `CLAUDE.md`, `remappings.txt` unchanged since audit | `git status` |
| Release commit tagged | `git tag -s vX.Y.Z && git push --tags` |
| `ADMIN_ADDRESS` env = the address of `ADMIN_PRIVATE_KEY` (the deploy-time admin; the `handover` phase later moves every role to the Timelock and the Safes). Never zero, and on a production chain never the deployer key: `DeployDiamond` refuses all three before deploying anything (#947) | see `AdminKeysAndPause.md` |
| `TREASURY_ADDRESS` env = multisig safe | review on Safe UI |
| `PRIVATE_KEY` deployer is a hot key, revoked post-deploy | see step 6 |
| Target chain RPC matches intended network id | `cast chain-id --rpc-url $RPC` |
| Chainlink feeds for every supported asset are live on target chain | `cast call <feed> "latestRoundData()"` |
| v3-style concentrated-liquidity AMM factory and USDT/USD denominator configured for the chain | see `OracleAdminFacet` setters |

If any check fails → **do not broadcast**.

### 0a. Position NFT pictures (before `configure`, every fresh deploy)

The `configure` phase runs `ConfigureNFTImageURIs.s.sol`, which sets the position NFT pictures from env vars. Without them every token shows no picture. The approved set (Raaj, 2026-12-08) is the 17 PNGs in the project files under `brand/final-2026-12-08/nft/`; its README maps each file to its variable.

1. Pin the 17 PNGs to IPFS (owner step: it needs the pinning account) and note the folder CID.
2. Set these to `ipfs://<cid>/<file>` before `--phase configure`:

| Env var | File |
| --- | --- |
| `NFT_CONTRACT_IMAGE` | `vaipakam-nft-collection-1000.png` |
| `NFT_DEFAULT_IMAGE_LENDER` | `vaipakam-nft-lender-1000.png` |
| `NFT_DEFAULT_IMAGE_BORROWER` | `vaipakam-nft-borrower-1000.png` |
| `NFT_IMAGE_LENDER_OFFER_CREATED` | `vaipakam-nft-lender-offer-1000.png` |
| `NFT_IMAGE_BORROWER_OFFER_CREATED` | `vaipakam-nft-borrower-offer-1000.png` |
| `NFT_IMAGE_LENDER_ACTIVE` | `vaipakam-nft-lender-active-1000.png` |
| `NFT_IMAGE_BORROWER_ACTIVE` | `vaipakam-nft-borrower-active-1000.png` |
| `NFT_IMAGE_LENDER_REPAID` | `vaipakam-nft-lender-repaid-1000.png` |
| `NFT_IMAGE_BORROWER_REPAID` | `vaipakam-nft-borrower-repaid-1000.png` |
| `NFT_IMAGE_LENDER_DEFAULTED` | `vaipakam-nft-lender-defaulted-1000.png` |
| `NFT_IMAGE_BORROWER_DEFAULTED` | `vaipakam-nft-borrower-defaulted-1000.png` |
| `NFT_IMAGE_LENDER_LIQUIDATED` | `vaipakam-nft-lender-liquidated-1000.png` |
| `NFT_IMAGE_BORROWER_LIQUIDATED` | `vaipakam-nft-borrower-liquidated-1000.png` |
| `NFT_IMAGE_LENDER_CLOSED` | `vaipakam-nft-lender-closed-1000.png` |
| `NFT_IMAGE_BORROWER_CLOSED` | `vaipakam-nft-borrower-closed-1000.png` |
| `NFT_IMAGE_LENDER_FALLBACK_PENDING` | `vaipakam-nft-lender-fallback-pending-1000.png` |
| `NFT_IMAGE_BORROWER_FALLBACK_PENDING` | `vaipakam-nft-borrower-fallback-pending-1000.png` |

Set all seventeen; none is left unset.

The pictures show side and status only: no web address, amount or id (Raaj, 2026-12-08). The set is the same on every network and needs no change if the app domain changes. A holder checks a position on the app's public read-only position page, which reads the token on-chain.

---

## 1. Diamond deployment

`DeployDiamond.s.sol` uses simple CREATE — the Diamond address is nonce-dependent, so every chain produces a different address. Cross-chain address parity (if ever required) would need a Singleton-Factory CREATE2 variant, which is not shipped in Phase 1.

1. Put the values in their two places. The committed settings file
   (`contracts/deployments/<testnets|mainnets>.settings.env`, #5225) holds
   `ADMIN_ADDRESS` (the deploy-time admin; it must be the address of
   `ADMIN_PRIVATE_KEY` when that is set, #947) and `TREASURY_ADDRESS` (the
   multisig). `contracts/.env` holds the secrets: the deployer key and the RPC
   addresses.
   Phase-1 2-EOA topology: the deployer EOA owns the Diamond during the cut, then the script hands over ERC-173 ownership + all 7 access-control roles to `ADMIN_ADDRESS` and renounces the deployer's roles. Verify post-deploy that the deployer holds zero roles.
2. Dry-run (simulation only). A dry-run never writes the artifact: without
   `--broadcast` the deploy script skips the writes itself, since the
   addresses are simulated. `DEPLOY_SKIP_ARTIFACTS` is honoured only on the
   local Anvil chain or under `forge test`; a live broadcast that carries it
   is refused before any transaction, so never set it for a real deploy.
   ```bash
   # from contracts/; <CHAIN>_RPC_URL is the network's own name, e.g. BASE_SEPOLIA_RPC_URL
   bash script/with-env.sh --network testnet '
   forge script script/DeployDiamond.s.sol:DeployDiamond \
     --rpc-url "$<CHAIN>_RPC_URL" --sender "$DEPLOYER_ADDRESS"
   '
   ```
3. Broadcast — through a wrapper, never directly. The identity-bearing
   artifact keys (`diamond`, `vpfiToken`, `vpfiMirror`, `chainId`,
   `deployBlock`) are gated in `Deployments.sol` on
   `VAIPAKAM_LIVE_PUBLICATION_TOKEN` matching the in-progress marker in
   `contracts/deployments/archive-manifest.json` for the chain, and a bare
   `forge script … --broadcast` reverts before `addresses.json` changes
   (the local Anvil chain is exempt: its artifact is untracked); the
   wrappers run
   `archive-manifest.mjs live-begin` before the broadcast and `live-end`
   after the last artifact write, so a census cannot publish across the
   window (Codex #2070 r24–r26):
   ```bash
   bash script/deploy-testnet.sh <chain-slug> --phase contracts ...   # or deploy-mainnet.sh / deploy-chain.sh
   ```
4. Record the logged addresses in `deployments/<chain>/addresses.json` (the scripts write them). The frontend + watcher consumer side is one command — `bash contracts/script/exportFrontendDeployments.sh` merges every chain artifact into the single `packages/contracts/src/deployments.json`, plus its provenance stamp. The frontend's `getDeployment(chainId)` and each Worker's `getChainConfigs(env)` both read from that merged JSON. Idempotent.

**Post-step verification:**
- `diamondLoupe.facetAddresses()` returns 30 non-zero facets (DiamondCutFacet + 29 cut in).
- `OwnershipFacet.owner()` == `ADMIN_ADDRESS` (handover complete).
- `AccessControlFacet.hasRole(DEFAULT_ADMIN_ROLE, ADMIN_ADDRESS)` == `true` and the deployer holds zero roles.
- `AdminFacet.getTreasury()` == `TREASURY_ADDRESS`. Since #3569 the deploy enforces this itself: `DeployDiamond` refuses a zero `TREASURY_ADDRESS`, builds the vault code with it, and reverts unless `getTreasury()` (the current vault code's `TREASURY`) reads it back once the beacon is set. There is no treasury setter; this line is a re-read, and moving the treasury later is a vault code change (see [UpgradeSafety.md](UpgradeSafety.md), "Moving the treasury").
- `VaultFactoryFacet.getVaipakamVaultImplementationAddress()` != `0x0`.
- `RewardReporterFacet.getRewardReporterConfig()` returns `rewardMessenger == 0x0` and `baseChainId == 0` — wiring happens in §3b. `localChainId` is **not** zero on a fresh Diamond: it is read from the chain itself (`block.chainid`) and equals the chain you deployed on from the first block. `isCanonicalRewardChain` is `false`, and `rewardGraceSeconds` reports the facet's built-in 4h default rather than zero.

**Authority-state matrix after the deploy + handover sequence.** Different
chains can land in different ownership states depending on whether the
post-deploy multi-party Safe acceptance ceremony has fully completed.
Verify at the start of any post-deploy admin work:

```bash
# Per-chain Diamond owner + ADMIN_ROLE holder
for slug in base-sepolia arb-sepolia sepolia; do
  diamond=$(jq -r .diamond contracts/deployments/$slug/addresses.json)
  rpc_var=$(echo "$slug" | tr a-z- A-Z_)_RPC_URL
  rpc=${!rpc_var}
  cast call $diamond 'owner()(address)' --rpc-url "$rpc"
  cast call $diamond 'hasRole(bytes32,address)(bool)' \
    $(cast keccak ADMIN_ROLE) <admin-eoa-or-timelock> --rpc-url "$rpc"
done
```

Three states to expect, with a different downstream impact on §2-§5:

- **Pre-handover** (deploy just completed, no acceptOwnership yet) —
  `owner()` returns the deployer EOA. Configure scripts run directly
  via `PRIVATE_KEY` / `ADMIN_PRIVATE_KEY` (whichever the deploy script
  intended).
- **Partial handover** (OApp ownership transferred to the long-lived
  admin EOA but Diamond ownership not yet transferred) —
  `OwnershipFacet.owner()` is the deployer EOA, OApp `owner()` is the
  admin EOA. `setPeer` runs as ADMIN; ConfigureOracle runs as deployer.
- **Full handover** (Diamond + OApps transferred to the multisig +
  Timelock) — `OwnershipFacet.owner()` is the Timelock contract;
  `ADMIN_ROLE` is held only by the Timelock. Every Configure-script
  setter must go through Safe → `Timelock.schedule(...)` → wait
  `minDelay` → `Timelock.execute(...)`. Direct broadcasts revert
  `OwnableUnauthorizedAccount` (owner check) or
  `AccessControlUnauthorizedAccount` (role check).

The 2026-05 testnet rehearsal landed in a heterogeneous state: arb-sepolia
pre-handover-for-Diamond (Safe SDK isn't on Arb Sepolia testnet), while
base-sepolia + sepolia were fully handed over. ConfigureOracle ran
directly on arb-sepolia; base-sepolia + sepolia required Safe → Timelock
proposals. Plan the configure phase against the actual on-chain state,
not the intended end-state.

---

## 2. Oracle / asset wiring

Automated: `script/ConfigureOracle.s.sol` writes the per-chain oracle config from env vars. The `--phase configure` step in `deploy-{testnet,mainnet}.sh` actually invokes [`DiamondConfigSpell.s.sol`](../../contracts/script/DiamondConfigSpell.s.sol) which composes the configures into one operator-action: `ConfigureVPFIToken` → `ConfigureOracle` → `ConfigureRewardReporter` → `ConfigureNFTImageURIs`. Single broadcast window, deterministic order, halt-on-first-failure.

**`NFT_EXTERNAL_URL_BASE` (read by `ConfigureNFTImageURIs`).** Set it to the
network's app origin, the one that serves the position deep links: scheme and
host only, no path and no trailing `/` (for example `https://app.vaipakam.com`).
Unset, the metadata carries no `external_url`. `setExternalUrlBase` refuses a
base that is not `https://` followed by printable ASCII without a quote or a
backslash, or that ends in `/`. Every token's description names the position token contract
whatever the base (#4362). Read it back with the token's `tokenURI`.

The VPFI-dependent children are gated by `SKIP_VPFI`, not by a chain-branch. No step prices VPFI: the platform sets no price for it, and the fee discount lowers a fee in the asset the fee is taken in.

**Pre-handover broadcaster requirement.** ConfigureOracle's pre-flight
asserts `vm.addr(ADMIN_PRIVATE_KEY) == OwnershipFacet.owner()` AND
`hasRole(ADMIN_ROLE, broadcaster)`. The script docstring explicitly
labels itself the "pre-handover bootstrap path" — direct broadcasts
work only while the Diamond is owned by an EOA the operator controls
plus that EOA holds `ADMIN_ROLE`. Post-handover, every setter listed
below must be hand-encoded as a `Timelock.schedule(...)` call, batched
into the multisig, executed after `minDelay`. The ConfigureOracle
revert message points operators at this branch when the on-chain
owner doesn't match.

**0x infrastructure on testnets without canonical 0x deployment.** The
`setZeroExProxy` / `setallowanceTarget` setters are strict — they
revert on `address(0)`, so chains where 0x is not deployed (Base
Sepolia + Arb Sepolia at time of writing) need a stand-in. Use the
[`DeployZeroExMock.s.sol`](../../contracts/script/DeployZeroExMock.s.sol)
helper:

```bash
forge script script/DeployZeroExMock.s.sol \
  --rpc-url $BASE_SEPOLIA_RPC_URL --broadcast --slow
# Mock proxy: 0x...                         <-- record this
# Record as BOTH <CHAIN>_ZEROX_PROXY and <CHAIN>_ZEROX_ALLOWANCE_TARGET
```

The mock implements the v1 ExchangeProxy single-contract surface
(allowanceTarget == proxy) so both env vars get the same address. The
script refuses to deploy on production chains (chainId 1/8453/137/10/42161)
via a hardcoded guard — testnet only. For tests to actually execute
swaps against the mock, fund it with output-token balances ahead of
each scenario.

For manual / multisig control, the underlying setters are:

On `OracleAdminFacet`:

1. `setChainlinkRegistry(<feed registry>)` — on every chain, the chain's own `VaipakamFeedRegistry` from `.feedRegistry` (#2880)
2. `setUsdChainlinkDenominator(<USD denominator>)` — the registry's `USD()`
3. `setEthChainlinkDenominator(<ETH denominator>)` — the registry's `ETH()`
4. `setWethContract(<WETH on this chain>)`
5. `setEthUsdFeed(<ETH/USD feed>)`
6. `setStableTokenFeed("USDC" | "USDT" | ..., <feed>)` — once per stable symbol
7. `setSequencerUptimeFeed(<feed>)` — L2s only (Base / Arbitrum / Optimism / Polygon)
8. `setUniswapV3Factory(<v3 factory>)`

T-033 Pyth-as-numeraire-redundancy gate (optional but recommended for Phase 1; zero-config-friendly — gate soft-skips when unset, identical to pre-T-033 behavior). When enabling:

9. `setPythOracle(<Pyth contract address on this chain>)` — published per-chain by Pyth at https://docs.pyth.network/price-feeds/contract-addresses/evm
10. `setPythNumeraireFeedId(<bytes32 feed id>)` — ETH/USD on ETH-native chains; bridged-WETH/USD on BNB / Polygon mainnet. Pyth's price-feed catalog: https://www.pyth.network/developers/price-feed-ids
11. `setPythMaxStalenessSeconds(<seconds>)` — optional; defaults to 300s (5min). Range [60, 3600].
12. `setPythNumeraireMaxDeviationBps(<bps>)` — optional; defaults to 500 (5%). Range [100, 2000] = 1%-20%.
13. `setPythConfidenceMaxBps(<bps>)` — optional; defaults to 100 (1%). Range [50, 500] = 0.5%-5%.

On `AdminFacet`:

14. `setZeroExProxy(<0x ExchangeProxy>)` — legacy backward-compat
    slot. Preserved so any path still calling the original 0x
    `ExchangeProxy` ABI keeps working through the cutover. The
    Phase 7a swap-adapter registry below is the active liquidation
    path on every chain where it's wired.
15. `setallowanceTarget(<0x allowance-target>)` — legacy companion
    to item 14. Same backward-compat lifetime.

### Phase 7a swap-adapter registry — the modern liquidation path

`AdminFacet.addSwapAdapter(...)` registers an `ISwapAdapter` in
the diamond's priority-ordered failover chain. Liquidation
facets walk this chain via `LibSwap.swapWithFailover` and commit
on the first adapter that delivers ≥ `minOutputAmount`.

Recommended seed, leaving out a venue the chain does not have:

| Slot | Adapter | Construction args |
|---|---|---|
| 0 | `ZeroExAggregatorAdapter` | `(allowanceHolder)` — see "Aggregator adapter construction" below |
| 1 | `OneInchAggregatorAdapter` | `(aggregationRouterV6)` |
| 2 | `UniV3Adapter` | `(router, routerKind)` — deploy with `DeployUniV3Adapter.s.sol`; see "Uniswap V3 router per network" below |

Order is ranked by expected fill quality: 0x and 1inch typically
win on liquid pairs, UniV3 on long-tail single-hop. Operators can re-rank later with
`AdminFacet.reorderSwapAdapters(...)`.

### Aggregator adapter construction — one venue, fixed

Each aggregator adapter takes one address: the contract it approves for
the sale's exact input **and** calls. It is immutable, the adapter has no
owner and no list, and a quote that names any other call target is
refused with `SwapTargetNotAllowed`.

- `ZeroExAggregatorAdapter` takes the **AllowanceHolder**
  (`0x0000000000001fF3684f28c67538d4D072C22734` on every Cancun-fork
  chain; a different address on Mantle, passed as the
  `ALLOWANCE_HOLDER_OVERRIDE` variable). Source of truth: the `0x-settler`
  repo README. The keeper asks for allowance-holder quotes, and those
  name the AllowanceHolder as both allowance target and call target. The
  Settler of the day is an argument inside the calldata, so a new Settler
  release needs no action from us.
- `OneInchAggregatorAdapter` takes AggregationRouterV6
  (`0x111111125421cA6dc452d289314280a0f8842A65`, identical on every chain
  we deploy to), which has both roles too.

**Never deploy the 0x adapter with a Settler address.** 0x's docs are
explicit that a Settler must never hold an allowance ("potential loss of
tokens or exposure to security risks").

**Check it against a live quote.** Only a live quote shows that a venue
still names the address an adapter was deployed with. After the adapters
are registered, and again before launch, run from the repo root with
`ZEROEX_API_KEY` and `ONEINCH_API_KEY` in the environment:

```bash
node contracts/script/check-aggregator-targets.mjs --rpc "$RPC" \
  --diamond <diamond> --sell <WETH> --buy <USDC> --amount 1000000000000000000
```

Exit 0 means every registered aggregator adapter agrees with its venue's
quote. Exit 1 means one differs: do not launch; replace it by Governance
Runbook §6.2. Exit 2 means one could not be checked, which is not a pass.
The check is read-only and prints no key.

### Uniswap V3 router per network

Uniswap has two routers whose sale call differs: the first,
`SwapRouter`, takes a deadline (`0x414bf389`); `SwapRouter02` does not
(`0x04e45aaf`). The adapter speaks both, and `DeployUniV3Adapter.s.sol`
reads which one it was given from the router's code and refuses an
address that holds neither or both. Set `<CHAIN>_UNISWAP_V3_ROUTER` to
the network's `SwapRouter02`, the only router Uniswap lists on every
network we plan:

| Network | `SwapRouter02` | Uniswap V3 factory |
|---|---|---|
| Ethereum | `0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45` | `0x1F98431c8aD98523631AE4a59f267346ea31F984` |
| Base | `0x2626664c2603336E57B271c5C0b26F421741e481` | `0x33128a8fC17869897dcE68Ed026d694621f6FDfD` |
| Arbitrum One | `0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45` | `0x1F98431c8aD98523631AE4a59f267346ea31F984` |
| Optimism | `0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45` | `0x1F98431c8aD98523631AE4a59f267346ea31F984` |
| Polygon PoS | `0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45` | `0x1F98431c8aD98523631AE4a59f267346ea31F984` |
| BNB Chain | `0xB971eF87ede563556b2ED4b1C0b0019111Dd85d2` | `0xdB1d10011AD0Ff90774D0C6Bb92e5C5c8b4461F7` |

Copied from Uniswap's deployment pages
(`developers.uniswap.org/docs/protocols/v3/deployments`) on 2026-12-23,
and each router's `factory()` and call shape read from its network the
same day. Check the row against Uniswap's page again before a deploy. The
factory must be the one the chain's oracle uses: the deploy script and
the keeper's quoter check both refuse a router of another factory. BNB
testnet uses PancakeSwap V3's router, which has the first shape.

### Stopping a venue

A swap venue is an outside contract. If one is compromised or misbehaves,
stop it with the Diamond's own switch for that adapter,
`setSwapAdapterDisabled(adapter, true)`: every sale and claim retry skips
it from then on, and no other adapter's place in the list moves. The
adapters themselves have no owner and nothing to change. To put a venue
back under a new address, deploy a new adapter, `addSwapAdapter` it and
leave the old one disabled or remove it.

**How long it takes.** Stopping is the Pauser Safe's own call, so it is
immediate, also after the handover; `contracts/script/stop-sale-venue.sh`
prints it. Starting the venue again goes through the Timelock and waits 48
hours. Read "Stopping a sale venue" in the
[`IncidentRunbook.md`](IncidentRunbook.md) first, above all before the last
venue is stopped.

**Do not skip the swap-adapter registry** on any chain where
HF-based liquidation is enabled — missing adapters force
liquidations to the full-collateral-transfer fallback path.

> **Tunable knobs reference.** Every governance-tunable knob in
> the protocol — including the bounded ranges that even a
> compromised governance multisig cannot push beyond — is
> documented in functional/no-code form at
> [`docs/ops/AdminConfigurableKnobsAndSwitches.md`](AdminConfigurableKnobsAndSwitches.md).
> Auditors should review that doc alongside the runbook.

---

## 3. Reward plumbing (cross-chain)

`RewardReporterFacet` and `RewardAggregatorFacet` are cut in by `DeployDiamond.s.sol` alongside the other 27 facets. The script stops short of wiring the cross-chain config — every field below must be set per chain before the mesh is live.

### 3a. RewardOApp proxy deployment — HISTORICAL, do not run

> **This section is dead.** `DeployRewardOAppCreate2.s.sol` is deleted,
> and every environment variable in the block below (`REWARD_OWNER`,
> `IS_CANONICAL_REWARD`, `BASE_EID`, `LZ_ENDPOINT`, `*_OPTIONS_HEX`) is
> read by nothing. The reward messenger is deployed by
> `DeployCrosschain.s.sol` and wired by `ConfigureCcip.s.sol` per the
> banner at the top of this runbook. Kept only as a record of the
> original bootstrap: `REWARD_VERSION` is gone too, and the
> same-address-on-every-chain property it existed to produce is not a
> property the current deploy has — `DeployCrosschain.s.sol` uses an
> ordinary `new`, and each chain's messenger address is its own.

The RewardOApp proxy must live at the **same address on every chain** so LayerZero peer wiring works with a single bytes32 peer value. Because the real impl's ctor takes the chain-specific LZ endpoint, we use a **bootstrap-proxy pattern**: deploy a chain-agnostic bootstrap impl via CREATE2, deploy an `ERC1967Proxy(bootstrap, "")` via CREATE2, then atomically `upgradeToAndCall` to the real chain-specific impl inside the same broadcast.

Per chain:

```bash
export PRIVATE_KEY=0x...
export REWARD_VERSION=v1            # must match across every chain
export REWARD_OWNER=0x...           # ideally same address on every chain
export DIAMOND_ADDRESS=0x...        # local Vaipakam Diamond (§1)
export IS_CANONICAL_REWARD=true     # "true" on Base, "false" elsewhere
export BASE_EID=0                   # 0 on Base; Base's EID on mirrors
export LZ_ENDPOINT=0x...            # chain-local LZ V2 endpoint
export REPORT_OPTIONS_HEX=0x        # safe to leave empty at init
export BROADCAST_OPTIONS_HEX=0x     # safe to leave empty at init

forge script script/DeployRewardOAppCreate2.s.sol:DeployRewardOAppCreate2 \
  --rpc-url $RPC_URL --broadcast --verify
```

The script prints `RewardOAppProxy (CROSS-CHAIN IDENTICAL)` — the value MUST match byte-for-byte on every chain or `REWARD_VERSION` drifted. The bootstrap impl address also matches everywhere.

> ⚠️ **Never split the bootstrap → upgrade sequence across broadcasts.** The bootstrap's `_authorizeUpgrade` is permissionless — if a proxy is left pointing at the bootstrap impl, any caller can upgrade it to their own code. The script's `upgradeToAndCall` in the same `vm.broadcast` block closes this window atomically.

### 3b. Reward config wiring

Driven by `ConfigureRewardReporter.s.sol`, which runs inside the `configure`
phase (`DiamondConfigSpell`). Chains are keyed by **EVM chain id** — there are
no eids. Every setter is idempotent. Which side a chain is on is decided by the
chain id the script runs on (Base = 8453 / 84532), never by an env var.

On **every** chain, unconditionally:

1. `RewardReporterFacet.setBaseChainId(<BASE_CHAIN_ID>)` — Base's EVM chain id. On a reporter a zero is **refused**: it would put the Diamond into the DETACHED role and stop reward claims.
2. `RewardReporterFacet.setRewardMessenger(<.rewardMessenger from the artifact>)` — `REWARD_MESSENGER_PROXY` may override, and must agree with the artifact
3. `RewardReporterFacet.setRewardGraceSeconds(<REWARD_GRACE_SECONDS>)` — default 14400 (4h)
4. `RewardReporterFacet.setIsCanonicalRewardChain(<true on Base, false elsewhere>)`

On **Base only** (the canonical reward chain), two registrations, **each
driven by its own env var**:

5. `RewardAggregatorFacet.setExpectedSourceChainIds([...])` from `REWARD_EXPECTED_SOURCE_CHAIN_IDS` — comma-separated chain ids, e.g. `8453,42161,10,137`, canonical included.
6. `RewardCommitmentFacet.setMirrorRewardDeployment(<chainId>, <that chain's Diamond>)`, once per expected mirror, with the Diamond that mirror's own record names (#3891). `MIRROR_REWARD_DEPLOYMENTS` (format `chainId:0xaddr,chainId:0xaddr`) is no longer typed by the operator: when set it must name exactly the recorded Diamonds, and on a testnet it is used only for a chain with no record. Until a chain is registered, the compensation-quote (kind-11) ingress is fail-closed for it (`CompQuoteMirrorEraUnset`) and zeroed-day compensation on that lane is unreachable.

And one setting that is **not** optional, because it has defaults (#2909):

7. `RewardCommitmentFacet.setLapseSchedule(<window>, <gap>)` — a zeroed day lapses `REWARD_LAPSE_WINDOW_SECONDS` after it is finalized (default 604800, 7 days; the contract allows 3–30 days), and manual compensation for it must be dispatched at least `REWARD_DISPATCH_CUTOFF_GAP_SECONDS` before that (default 86400, 24 hours; the contract allows 6 hours–7 days, and the window must be at least the gap plus 48 hours). Schedules are append-only versions, so the script skips the call when the version in force already carries these two values, and a rerun with the same values adds nothing. Until a schedule is set, every day finalized carries version 0: it never lapses and its compensation has no dispatch cutoff. Launch readiness refuses a canonical chain without one ("zeroed-day lapse schedule in force"). Read it back with `getCurrentLapseScheduleVersion()` and `getLapseSchedule(<version>)`.

On **every reporter** (non-Base chain), one registration, driven the same way:

5'. `RewardReporterFacet.setBaseRewardDeployment(<Base's recorded Diamond>)` — taken from canonical Base's own record (#3891); a `BASE_REWARD_DEPLOYMENT` value is refused unless it equals that record. Until it is set, the broadcast ingress (kind 10, the one broadcast wire since #1944) is DARK on this reporter: every broadcast is refused (`BroadcastEraUnauthenticated`) and stays a failed, re-executable CCIP message, so no day figures, day clock or arming day install until it is set. When set, the artifact also gains `baseRewardDeployment`.

**What an unset var does depends on which entry point you used — and on
whether the Diamond was configured before.**

- **The script itself, and `deploy-testnet.sh`:** an unset var prints a
  `WARNING`, the call is **skipped**, and the run completes green. On a
  **fresh** Diamond that leaves the ingress in the fail-closed state described
  above. On a **rerun** against an already-configured Diamond it leaves the
  **previous** value in force — a skipped registration neither disables nor
  updates what is stored, so an omitted var is never a way to retire a stale
  source list, mirror registry or base deployment. Rotate or retire those with
  the setter and an explicit value; verify with the readbacks below.
- **`deploy-mainnet.sh`:** the two Diamond registrations come only from the
  records (design ruling 2026-11-22). Every chain's contracts phase runs
  before any chain's configure phase; configure refuses by name when Base's
  record has no Diamond (on a mirror) or when any chain in
  `REWARD_EXPECTED_SOURCE_CHAIN_IDS` other than Base has none (on Base), and
  refuses a set value with no record behind it or naming another
  Diamond. Preflight and configure require `REWARD_EXPECTED_SOURCE_CHAIN_IDS`
  on Base. After the spell, before the configure marker, both deploy scripts
  read the identities back (`ConfigureRewardReporter --sig
  'verifyIdentities()'`): a mirror's base deployment must equal Base's
  record, and Base's registry must equal the record for every expected
  mirror, so a rerun cannot leave an old value in force behind a green
  marker.
- **`deploy-chain.sh`:** does not run the configure phase at all — it prints
  the `DiamondConfigSpell` command for you to run by hand, so what you get is
  the script's own warn-and-skip posture.

Then, once per chain:

7. `InteractionRewardsFacet.setInteractionLaunchTimestamp(<unix ts of launch day 00:00 UTC>)` — `SetInteractionLaunch.s.sol`, same value on every chain
   — **Base first.** Base refuses a mirror's day report while its own clock is unset (#2620), and a refused delivery has to be re-executed by hand in CCIP once Base's clock runs. Base also counts a report's day figures only when the mirror's value equals its own: a mirror launched on another value has every day zeroed on Base, permanently, since the value is one-shot.
   — **Fund Base's reward pool before Base's anchor** (#3253). The 69M interaction pool is an allocation, not a balance. On Base the remittances to the mirrors draw only on what `RewardCustodyFacet.fundRewardPool` (ADMIN, after reward custody is activated) has delivered, so a fresh Base starts with nothing to send: every remittance refuses `DeliveredFreshBoundExceeded(…, 0)` and no day reaches a mirror. `SetInteractionLaunch` refuses Base's anchor while `getDeliveredFreshBound()` reports no headroom, and `--phase verify` fails a launched, unfunded Base ("[6] Reward pool funding"). The amount is the operator's decision; the check asks only that some headroom exists, so read the figures it prints. A mirror is funded by those remittances and needs no step here.

**Post-step verification.** The script sanity-checks the messenger candidate
before it broadcasts, but reads none of the configuration back afterwards, and
a run that skipped a conditional registration exits green — so read the
conditional ones back explicitly, on every chain.

`getRewardReporterConfig()` returns `rewardMessenger, localChainId, baseChainId, isCanonicalRewardChain, rewardGraceSeconds`:
- On every chain: `rewardMessenger != 0x0`, `baseChainId` == Base's chain id, `localChainId` == the chain you are on.
- On Base: `isCanonicalRewardChain == true` (hence `localChainId == baseChainId`); `RewardAggregatorFacet.getExpectedSourceChainIds()` matches intent; `RewardCommitmentFacet.getMirrorRewardDeployment(<chainId>)` returns that chain's Diamond for **every** reporter chain — a zero means step 6 was skipped or missed that chain.
- On every reporter: `isCanonicalRewardChain == false`; `RewardReporterFacet.getBaseRewardDeployment()` == Base's Diamond — a zero means step 5' was skipped and the V3 ingress is dark.
- `getInteractionLaunchTimestamp()` is non-zero on every chain and identical across chains.

---

## 4. VPFI token wiring

1. Canonical chain only: `DeployVPFICanonical.s.sol`
2. All other chains: `DeployVPFIMirror.s.sol`
3. `WireVPFIPeers.s.sol` on every chain (idempotent — can be re-run)
4. Verify `VPFITokenFacet.isCanonicalVPFIChain()` returns the correct boolean on each chain.

---

## 5. Smoke tests (required before announcing)

### 5a. Local Anvil regression sweep (run BEFORE every deploy)

First, validate the build + the unit-test surface with one command:

```bash
# Compile (src + script) then run the WHOLE unit suite (minus invariants) in
# compile-bounded `--match-path` chunks, so the viaIR whole-unit stack ceiling
# is never tripped. `--match-path` (NOT `--match-contract`) is what keeps each
# chunk's COMPILATION sparse; the chunk set is find-derived + exhaustiveness-
# guarded, so a new suite can't be silently skipped. (Wraps run-regression.sh
# with a `forge build --skip test` pre-step.)
bash contracts/script/build-and-regress.sh
```

Then the Anvil sweep exercises every recent feature against a freshly-bootstrapped
diamond on a local Anvil instance. It catches `viaIR` codegen drift, missing
selectors in `DeployDiamond.s.sol`, cross-facet reentrancy bugs, and gate
regressions before any testnet RPC is touched. All three scripts run end-to-end
against the same anvil + bootstrap output and are independently re-runnable.

```bash
# Boot fresh anvil + run the bootstrap diamond deploy:
pkill -f '^anvil'; anvil --chain-id 31337 --host 0.0.0.0 --port 8545 &
sleep 3
ionice -c 2 -n 0 bash contracts/script/anvil-bootstrap.sh

# Common env vars (anvil default keys):
export PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
export ADMIN_PRIVATE_KEY=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d
export ADMIN_ADDRESS=0x70997970C51812dc3A010C7d01b50e0d17dc79C8
export LENDER_PRIVATE_KEY=0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6
export LENDER_ADDRESS=0x90F79bf6EB2c4f870365E785982E1f101E93b906
export BORROWER_PRIVATE_KEY=0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a
export BORROWER_ADDRESS=0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65
export NEW_LENDER_PRIVATE_KEY=0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba
export NEW_LENDER_ADDRESS=0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc
export NEW_BORROWER_PRIVATE_KEY=0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e
export NEW_BORROWER_ADDRESS=0x976EA74026E726554dB657fA54763abd0C3a0aa9

cd contracts

# Positive, simulated — every module under script/positive-flows/ (lifecycle
# backbone, advanced credit, vault + VPFI, keeper authority, operator
# surfaces), each scenario logged under its PF-### flow id, run against the
# chain's real state and sends nothing. A scenario posts terms and then fills
# them, and a fill waits until the terms have stood the minimum age (#3412),
# which one `forge script --broadcast` cannot do; under `--broadcast` this
# stops with `TermsAgeNeedsStagedRun` before sending anything.
# `--disable-block-gas-limit` because a script's whole run is one simulated
# frame; `--skip-simulation` because forge would otherwise replay the recorded
# transactions at the chain's clock, without the scenarios' clock steps, and
# report a failure after every scenario passed (see the script's header):
ionice -c 2 -n 0 forge script script/PositiveFlows.s.sol \
  --rpc-url http://localhost:8545 --disable-block-gas-limit --skip-simulation

# Positive, broadcast in stages — every module, as a rehearsal leaves it on
# chain (#3502, #3574). Each stage is one `forge script --broadcast`; the
# runner steps the Anvil clock past the terms age between stages, then runs
# the read-only finish that prints each scenario's result and removes the
# run's record (contracts/deployments/<chain>/positive-flows-staged-<module>.json).
# A stage runs only on top of a stage that landed whole: if a broadcast stops
# part-way, the next stage refuses and names the record to remove for a fresh
# run. Some steps wait longer than the terms age, and on Anvil the runner
# steps the clock for those too: PositiveFlowsTimed's (the five-minute cancel
# cooldown, a periodic checkpoint a month after its loan opens) and
# PositiveFlowsVaultAndVpfi's PF-250 (the minimum VPFI staking period plus a
# day, read from the Diamond). A withdrawal the vault queues (PF-045, PF-046, PF-072, PF-074,
# PF-250, PF-280) is released in the scenario's next step, after its wait.
# Some scenarios change a setting and hold it across a wait:
# PositiveFlowsTimed's PF-116 (the periodic-interest switch, a swap adapter,
# the finer-cadence threshold), PositiveFlowsSwapToRepay (a swap adapter per
# scenario), PositiveFlowsKeeperAutomation (a keeper approval),
# PositiveFlowsOperatorAdmin (a sanctions flag, the pauses, the initiation
# fee's four settings; a fee changed by somebody else meanwhile is left alone
# and named) and PositiveFlowsVaultAndVpfi (the VPFI discount config and the
# borrower's consent; it never replaces a registered VPFI token, because that
# cannot be undone). The record lists every such setting under
# `restore_`: if a run is abandoned, put back whatever the chain still shows
# changed with
#   forge script script/positive-flows/<module>.s.sol --sig "unwind()" \
#     --rpc-url http://localhost:8545 --broadcast
# before removing the record.
# Each stage's gas limits come from the node's estimate at send time
# (`--skip-simulation`), because a price read needs a fixed gas reserve that
# no multiplier on forge's measured use covers.
# One module at a time, since each checks its actors' nonces:
for m in PositiveFlowsBasicLifecycle PositiveFlowsAdvancedCredit PositiveFlowsVaultAndVpfi \
         PositiveFlowsLenderIntent PositiveFlowsPositionHolder PositiveFlowsKeeperAutomation \
         PositiveFlowsOperatorAdmin PositiveFlowsSwapToRepay PositiveFlowsTimed; do
  bash script/positive-flows/run-staged.sh "$m" || break
done

# Midpoints — 14 UI-testable states left in place for checking the app by
# hand (open offers and a varied offer book, active loans of each kind, a
# repaid loan nobody claimed, a partly filled range offer, a refinance request
# and a listing with no taker, a stray token in a vault). Staged like the modules above; nothing is
# put back, because the states are what the run is for:
bash script/positive-flows/run-staged.sh PositiveFlowsMidpoints

# Refusals — 9 gates the Diamond must enforce, each required by its exact
# error (offer range bounds, the rate ceiling, the creator's consent, a
# self-collateralised offer, a zero duration, the collateral floor, a claim
# on an active loan, a partial repayment the loan did not allow). Probed in
# the simulation only; the two loan probes open their loan one stage after
# its offer:
bash script/positive-flows/run-staged.sh PositiveFlowsRefusals
```

Each script must exit `EXIT=0`. The positive flows log `[PF-###] PASS` per
scenario and a passed/skipped count per module; a `[PF-###] SKIP` line says why
that scenario could not run here, and is a skip, not a pass. The midpoints
and refusal modules log the same way, by id (`[MID-A] PASS`, `[NEG-9] PASS`). The
old negative-flow script logged a `*** PASSED ***` banner, with skipped scenarios and their
unit-test pointers listed at the bottom. A staged run's result is the summary
its finish prints. Paths that need chain time to pass and have no staged run
live in `forge test`, because one `--broadcast` cannot advance chain time
mid-script.

### 5b. Testnet smoke tests (after the Anvil sweep is green)

Run the midpoint module against a rehearsal Diamond on the target testnet
first, then execute on mainnet forks. It leaves open offers and active loans
in place, which is what the reward checks below need. Like the flow suites, it
points the Diamond at its own mocks, so it refuses a shared chain unless
`REHEARSAL_ALLOW_CHAIN_ID` names it (see section 3); the fork-scenarios driver
covers a live deployment. (The `SepoliaActiveLoan` and `SepoliaOpenOffers`
seeders this step used to run are retired; their states are MID-C and MID-G.)

```bash
REHEARSAL_ALLOW_CHAIN_ID=<chain id> RPC_URL=$RPC_URL \
  bash script/positive-flows/run-staged.sh PositiveFlowsMidpoints
```

Manual checks post-smoke:
- At least one `ChainInterestReported` event on Base from the smoke-run chain.
- `RewardAggregatorFacet.isDayReadyToFinalize(day)` progresses through states 2 → 3 → 1 across the grace window.
- One user claim succeeds after `finalizeDay` + `broadcastGlobal` + `onRewardBroadcastV3Received`.

### 5c. Chain-agnostic full-flow wrappers (preferred for any chain)

The Sepolia / Anvil-prefixed scripts above were authored chain-by-chain
as features landed; they're kept exactly as-is for historical traceability.
For any new test run on any chain, prefer these three chain-agnostic
entry points instead — each composes the legacy + new halves and runs
them in append order (no merge of state, just one phase after the other):

```bash
# Full positive flow, simulated — every module under script/positive-flows/
# (a local Anvil, or a rehearsal Diamond named in REHEARSAL_ALLOW_CHAIN_ID):
forge script script/PositiveFlows.s.sol --rpc-url $RPC_URL --disable-block-gas-limit \
  --skip-simulation

# The staged modules, broadcast (same chain rule; on a live chain the runner
# waits for the chain's own clock between stages instead of stepping it):
RPC_URL=$RPC_URL bash script/positive-flows/run-staged.sh PositiveFlowsBasicLifecycle

# The 14 UI-testable midpoint states (same chain rule as the positive flow):
RPC_URL=$RPC_URL bash script/positive-flows/run-staged.sh PositiveFlowsMidpoints

# The 9 refusals (same chain rule):
RPC_URL=$RPC_URL bash script/positive-flows/run-staged.sh PositiveFlowsRefusals
```

`PositiveFlows.s.sol` instantiates each module in the script-runner's own
simulation memory and dispatches through its `external run()`; it emits no
deploy transactions of its own. Every module reads the Diamond from
`Deployments` and the standard actor keys (`PRIVATE_KEY`, `ADMIN_*`,
`LENDER_*`, `BORROWER_*`, `NEW_LENDER_*`, `NEW_BORROWER_*`), so each runs on
any chain the rehearsal rule allows with no further configuration.

When to use which:
- **Full sweep on a new chain** → the `PositiveFlows.s.sol` simulation, then
  every staged module, the midpoint and refusal modules included, through
  `run-staged.sh` (this section).
- **Re-run a specific subset** → invoke one module directly
  (`script/positive-flows/PositiveFlowsAdvancedCredit.s.sol`, etc.), or one
  scenario with `ONLY_SCENARIO=PF-230-floor`. Every module builds its own
  fixture, so it runs alone.
- **Anvil regression sweep** → keep using the per-script form in 5a;
  the Anvil bootstrap leaves the chain in a known state that maps
  one-to-one to each underlying script's expectations.

---

## 6. Key rotation (within 24h of deploy)

1. From timelock: `AccessControlFacet.grantRole(DEFAULT_ADMIN_ROLE, <production multisig>)`
2. `AccessControlFacet.grantRole(ADMIN_ROLE, <timelock>)`
3. `AccessControlFacet.grantRole(PAUSER_ROLE, <pauser multisig — separate from admin multisig>)`
4. From the deployer hot key: `AccessControlFacet.renounceRole(DEFAULT_ADMIN_ROLE, <deployer>)` then every other role the deployer was granted in `initializeAccessControl`.
5. Verify via `hasRole` that the deployer holds **no roles** on the Diamond.

See `AdminKeysAndPause.md` for the full role map and the Timelock + Multisig topology.

---

## 7. Publish

- Tag `vX.Y.Z-deployed-<chain>` on the commit actually deployed.
- Commit `deployments/<chain>/addresses.json`.
- Post the diamond address + facet addresses to the public status page.
- File an entry in `docs/ops/IncidentRunbook.md#deployment-log`.

---

## 7.5. Sync ABIs to dependent repos / bundles

Any contract change in this deploy that touches a public selector or
struct shape needs the dependent ABI bundles regenerated, otherwise
they encode calldata against stale shapes. **Two** consumers, both
sourced via `forge inspect` from the compiled bytecode (single
source of truth — no hand-typed ABI tuples anywhere).

The Cloudflare Workers used to be a third. They are not any more: since
the Stage 3 split, `apps/{keeper,indexer,agent}` import ABIs directly
from the shared `@vaipakam/contracts/abis` bundle the frontend reads, so
there is no Worker-specific export step and no separate Worker ABI
directory to keep in sync. The old Worker ABI export script was deleted
with it.

```bash

# (a) Frontend — full Diamond surface (~27 facets). Run on every
#     facet-touching deploy.
bash contracts/script/exportFrontendAbis.sh
cd apps/app && node_modules/.bin/tsc -b --noEmit && cd ../..
git diff packages/contracts/src/abis/
git commit -am 'Sync frontend ABIs with contracts@<hash>'

# The Workers read the SAME bundle — no separate export. Confirm they
# still typecheck against the new shapes:
pnpm --filter @vaipakam/keeper exec tsc -p . --noEmit
pnpm --filter @vaipakam/indexer exec tsc -p . --noEmit
pnpm --filter @vaipakam/agent exec tsc -p . --noEmit

# (b) Public keeper-bot — narrow surface (Metrics / Risk / Loan).
#     Skip if the deploy didn't touch those selectors.
KEEPER_BOT_DIR=../../vaipakam-keeper-bot \
  bash contracts/script/exportAbis.sh
cd ../../vaipakam-keeper-bot
git diff src/abis/ && npm run typecheck
git commit -am 'Sync ABIs with vaipakam@<hash>' && git push
```

Why all three:

- **Missed frontend sync** surfaces as a generic
  `"exceeds max transaction gas limit"` revert during
  `eth_estimateGas` on Base public RPCs (the calldata is one word
  too long; the RPC strips the real revert reason).
- **Missed watcher sync** silently misaligns the worker's
  positional decoder by N slots. Symptom seen on 2026-05-05: the
  OfferBook rendered offers with `5×10²⁹ ETH` principals,
  `10⁷%` rates, and `5×10¹⁸ days` durations because the worker
  was reading `lendingAsset` from the byte position where a newly-
  added enum field actually lives. Cron-tick auto-refresh in the
  worker heals D1 within 5 minutes of redeploy once the ABI is
  fixed — but only IF you redeploy the worker; the Cloudflare
  build doesn't re-fetch ABIs.
- **Missed keeper sync** ships a public bot with
  `"function selector not found"` failures in production.

`deploy-chain.sh` phase 6 and `deploy-mainnet.sh phase_abi_sync`
both invoke (a), (b), and (c) automatically — manual run is only
needed when re-syncing without a full deploy. Per-chain runbooks
(`BaseSepoliaDeploy.md` §13–14, `BNBTestnetDeploy.md`, etc.)
inherit this step from here — don't duplicate the long form
there, just point back.

**Local anvil playground** — `contracts/script/anvil-bootstrap.sh`
ships with this same sync wired in as its final step (6/6) so a
`bash anvil-bootstrap.sh` lands a fresh diamond, etches Multicall3,
flips Range Orders flags on, seeds offers, AND regenerates
`packages/contracts/src/abis/`,
`packages/contracts/src/deployments.json`, and (when the sibling repo
is present) `vaipakam-keeper-bot/src/abis/` — all in one command. The
keeper-bot export is gated on `../../vaipakam-keeper-bot` existing
so a contributor without that checkout still gets a clean run. For
the production deploy path the sync stays manual on purpose so the
operator can review each diff before committing.

**Token-icon URL template** (`VITE_TOKEN_ICON_URL_TEMPLATE`) — **dead; do
not set it.** Its only reader was the token-icon component of the shared
UI package, and that package was RETIRED in #1963 (orphaned when #1854 deleted its last
consumer). This is no longer "inert pending a consumer" — the code that
read the variable is gone from the tree, so no build can consult it.
Historically it selected the icon source (Trust Wallet CDN by default,
overridable to the GitHub raw repo or a self-hosted registry). If a
token-icon surface is ever rebuilt, restore this step alongside it
rather than assuming the variable still works.

---

## Cloudflare surface topology — hostname → Worker

Every public surface is a Cloudflare **Worker** (Workers Static Assets
for the two Vite sites; plain Workers for the three services). This
table is the operational record of which hostname serves which Worker;
before #1854 that mapping existed only in the Cloudflare dashboard, so
nothing in the repository could tell you what `alpha01.vaipakam.com`
pointed at.

| Hostname | Worker | Source | Notes |
| --- | --- | --- | --- |
| `app.vaipakam.com` | `vaipakam-app` | `apps/app` | The connected app. **BOUND** (verified 2026-09-07: the hostname served the exact `/assets/index-*.js` hash a `pnpm run deploy` had just published). Verify it that way, never by status code — this host and `defi.vaipakam.com` both return an identical 200 SPA shell for *every* path, including ones that do not exist. Since #1959 the marketing site's links resolve HERE — both remaining destinations were ported and `APP_TARGET` was flipped. Still on the legacy host by design: the `/recover` guide links, held by same-origin browser storage rather than by any missing route. See the cutover note below. |
| `vaipakam.com` | `vaipakam-www` | `apps/www` | Marketing + docs, wallet-free. Apex, not `www`. Deployed by `pnpm run deploy`, which prerenders every route with Chromium before publishing. The Workers Builds image has no Chromium system libraries, so the prerender step fetches the missing ones with the host's apt into `~/.cache/vaipakam-prerender-libs` (no root) and says so in the build log (#2903). A library it cannot place fails the deploy and names the library. |
| `agent.vaipakam.com` | `vaipakam-agent` | `apps/agent` | Origin-gated API. A bare `GET /` answering **403 `Forbidden` is correct, not an outage** — `apps/agent/src/index.ts:258` rejects any request whose `Origin` is not in `FRONTEND_ORIGIN`, and a curl sends none. **To actually health-check it, send an allowed Origin**: `curl -H 'origin: https://vaipakam.com' https://agent.vaipakam.com/nope` should return **404**, the Worker's own fallback. 403 with an allowed Origin means that origin is missing from `FRONTEND_ORIGIN`; 403 *without* one proves nothing. (#1971 — filed on the belief this was an outage, closed as designed behaviour.) |
| `indexer.vaipakam.com` | `vaipakam-indexer` | `apps/indexer` | |
| `rpc.vaipakam.com` | `vaipakam-rpc-proxy` | `apps/rpc-proxy` | The read-only RPC proxy (#1724). **On for the testnets since 2026-11-04**: it holds the three testnet `RPC_PROXY_*` keys, and the connected app's build reads through it (`VITE_RPC_PROXY_ORIGIN`). The hostname is declared in its `wrangler.jsonc`. Auto-deploys on merge to `main` via its Workers Build (paths `apps/rpc-proxy/*`, `packages/lib/*`). Still on Workers Free; mainnet needs Workers Paid and the mainnet keys (see the readiness checklist). Like the agent, a request without an allowed `Origin` answers 403, which is correct. To health-check it, send `origin: https://app.vaipakam.com` with an `eth_blockNumber` call to `/rpc/84532`. |
| — (no hostname) | `vaipakam-keeper` | `apps/keeper` | Deliberately unbound, and runs **no keeper passes**: since #2504 the keeper runs on the always-on machine ([`KeeperMachine.md`](KeeperMachine.md)), and from #2569 this Worker's `scheduled` handler declines every invocation. It stays deployed only as the private database's migration applier. Its metrics say nothing about keeper health; read `journalctl -u vaipakam-keeper` on the machine. |
| — (no hostname) | `vaipakam-offchain-data-warm` | `ops/offchain-data-warm` | The scheduled nightly backup Worker. Its predecessor, `vaipakam-offchain-data-archive`, was deleted on 2026-10-28 and that Worker's bucket on 2026-11-29 (#1977). |
| `defi.vaipakam.com` | `vaipakam-defi` | *(source deleted #1854)* | Retire per the cutover note below. |
| `alpha02.vaipakam.com` | `vaipakam-alpha02` | *(source deleted #1854)* | Retire per the cutover note below. |
| `alpha.vaipakam.com` | `vaipakam-alpha` | *(source deleted #1854)* | Prototype — safe to delete outright. |
| `alpha01.vaipakam.com` | `vaipakam-alpha01` | *(source deleted #1854)* | Prototype — safe to delete outright. |

### How a hostname gets bound

**For every surface in the table above except the indexer, the binding
is NOT in `wrangler.jsonc`.** Those apps declare no `routes` key, so
`wrangler deploy` publishes the script and nothing else — the hostname
is attached out-of-band as a Workers **Custom Domain**, which
provisions the DNS record and certificate for you. Prefer a Custom
Domain over a Route: a Route needs a pre-existing proxied DNS record
and only pattern-matches an existing zone setup.

`apps/indexer` is the exception, and the only one in the tree: it
declares `routes` with `custom_domain: true`, so `wrangler deploy`
creates and maintains `indexer.vaipakam.com` itself. Do not hand-bind
that one — you would be creating by API what its config already owns.
Check for a `routes` key before reaching for the `curl` below; this
paragraph said "no app declares one" until that was checked against
the configs rather than assumed.

Binding is idempotent, so re-running is safe:

```bash
curl -s -X PUT \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  -H "Content-Type: application/json" \
  "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/domains" \
  --data '{"environment":"production","hostname":"<host>","service":"<worker>","zone_id":"<zone>"}'
```

List what is currently bound with `GET .../workers/domains`. Note that
an account-scoped Workers token can create a Custom Domain — and so
create its DNS record — while still being denied a direct read of
`zones/<id>/dns_records`. Do not read that denial as "no DNS access"
and go hunting for a broader token.

### Deploying a static-assets surface

```bash
cd apps/app && pnpm run deploy
```

**Use `pnpm run deploy`. Do not hand-run `pnpm run build && wrangler
deploy`.** The `deploy` script sets `REQUIRE_INDEXER_ORIGIN=1`, which
turns the missing-`VITE_INDEXER_ORIGIN` check in
`apps/app/vite.config.ts` from a warning into a hard failure. A bare
`build` only warns — by design, so CI and preview builds without
operator env still pass — so the build-then-deploy form will happily
publish a production app with no offer-book feed, no push rail and no
config snapshot. This is not hypothetical: it is how #1958 briefly put
a config-empty build on the production hostname.

Populate `apps/app/.env.local` first. A build with none of the nineteen
`VITE_*` operator variables is a preview build, not a deployable one.
There is a twentieth setting, `VITE_APP_PUBLIC_ORIGIN`, which selects
the origin in the generated sitemap and robots.txt. It is read through
Vite's own `loadEnv`, so `.env.local` works for it exactly like every
other variable here — an earlier version of this paragraph said it
could only come from the shell, which was true of the previous prebuild
and is not true now. Leave it unset for the production deploy; set it
for any deployment served from another origin.

There is a twenty-first, `VITE_ADMIN_DASHBOARD_PUBLIC`, and it is the
only one that must be set the SAME WAY IN TWO APPS. Unset — or anything
other than `false` — means the read-only protocol console is public,
which is the retail posture and what the marketing site links to. Set it
to `false` only for a pre-launch or fork deployment that should not
publish live governance values, and set it for `apps/www` as well as
`apps/app`: `apps/app` gates the page and its documentation link, while
`apps/www` gates the marketing links and the sitemap entry. Setting it
in one app alone produces the two worst outcomes available — a marketing
link advertising a page the app withholds, or a live console nothing
points at. It is read at BUILD time, so it must be in place before
`pnpm run deploy`; changing it later needs a rebuild of both Workers.
Be precise about what that costs, because the failure is partial:
chain reads still work — every chain in `apps/app/src/chain/chains.ts`
carries a public `rpcUrlDefault` and `rpcUrlFor` falls back to it
whenever the operator variable is empty — so what is missing is the
KEYED RPC endpoints, not RPC connectivity. Public endpoints are rate
limited and unsuitable for production traffic. The absent
WalletConnect project ID is the harder loss: it removes WalletConnect
pairing outright, while injected and Coinbase connectors keep working.
So wallet connection is narrowed and reads are throttled, on top of
the indexer-backed features being gone.

`deploy` runs the build itself, and the build must happen before
wrangler regardless: `assets.directory` points at `./dist`, and
wrangler fails on a clean checkout without it. The Worker is created on
first deploy from the `name` in `wrangler.jsonc` — there is no separate
"create the Worker" step in the dashboard.

The scripted equivalents differ by script, and the two forms are not
interchangeable:

```bash
# Phased scripts — cf-app is a named phase:
bash contracts/script/deploy-testnet.sh <chain-slug> --phase cf-app
bash contracts/script/deploy-mainnet.sh <chain-slug> --phase cf-app

# One-shot script — runs end to end; it has no --phase and rejects it
# as an unknown flag. Use the skip flags to narrow it instead:
bash contracts/script/deploy-chain.sh <chain-slug>
bash contracts/script/deploy-chain.sh <chain-slug> --skip-app
```

Deploying is safe to do **before** merging the branch that renames a
surface: a newly created Worker has no hostname pointing at it, so it
can be verified on its `*.workers.dev` URL first, and the domain bound
once it looks right. That ordering avoids a window where `main`
advertises a hostname that nothing answers.

### Retiring a surface — redirect, don't delete

**`defi.vaipakam.com` is now retirable as a link target, with one
condition that is NOT about links.** The blocker recorded here for
months was that `apps/app` defined neither `/analytics` nor
`/protocol-console`, so that host was the only thing serving those two
public tools. #1959 ported both, and `APP_TARGET` was flipped with
them, so the marketing site's links resolve to `app.vaipakam.com` and
every destination they name exists there. (The old NFT verifier was
already fine: it was ported as `/nft`, and is now the public position
lookup at `/lookup`, which `/nft` and `/nft-verifier` redirect
to, #4358.)

What remains is the `/recover` guide links, and they are held for a
different reason than a missing route — porting them is not what
unblocks it. That flow keeps its pending-recovery marker in
**same-origin browser storage**, so somebody mid-recovery who is sent
to the new origin cannot see their own marker and may broadcast a
second recovery. A redirect does not help: it lands on the new origin
too. Those links move once the legacy host's in-flight attempts have
drained, which is a decision about elapsed time and observed traffic,
not about code.

**So: do NOT touch `defi.vaipakam.com` yet — neither delete it NOR
convert it into a redirect.** Both send a recovery user to the new
origin, which is the whole problem; a redirect is not the safe half of
this choice, it is the same failure with a friendlier name. An earlier
version of this very section said a redirect was "safe for every tool
link today", two sentences after stating that a redirect lands on the
new origin too — the correct fact and the opposite conclusion, side by
side. That is worth recording because this hazard has now been reached
by three different routes, and the seductive step each time is the one
that looks partial and reversible.

The host stays as it is until the legacy `/recover` attempts have
drained. Then the guide links move, and only then is the host
retirable — by redirect or otherwise.

See the notes beside `APP_TARGET` in `apps/www/src/lib/appUrl.ts` for
the current state.

For a host that is genuinely superseded — which, per the above,
`defi.vaipakam.com` is NOT yet — converting its Worker into a
redirect beats deleting it: bookmarks and external links keep working
**for the paths the new app still answers** — which is not all of them,
and the difference has to be checked rather than assumed. A
path-preserving redirect only lands people somewhere useful where the
destination host has a route for that path; where it does not, the
visitor reaches the catch-all not-found page, which is a worse outcome
than a dead host only in that it looks like the app is broken rather
than gone. For the retired connected app this has been checked: its
router was enumerated in #2076 and every path it served is routed,
aliased or mapped in `apps/app` (`src/lib/legacyRoutes.ts`), with
`/buy-vpfi` left not-found on purpose (#687-A). For any other host,
treat "bookmarks keep working" as a claim to verify per host, not a
property of redirecting. Per-origin browser storage is lost on an
origin change regardless,
so a redirect at least lands people on a working app instead of a dead
host. `alpha02.vaipakam.com` qualifies today — it was the live
testnet-review target for months and is cited throughout
`docs/FindingsAndFixes/`, so a redirect keeps those write-ups
navigable. Give redirects a bounded life rather than leaving them
forever. Prototype hosts with no audience (`alpha.vaipakam.com`,
`alpha01.vaipakam.com`) can just be deleted.

The Data Rights export/erase controls (#1960) WERE such a capability and
are now built: `apps/app` serves its own `/data-rights` route, verified
rendering on the bound host. The concern was well founded and is spent —
the marketing site's copy could never have substituted, because browser
storage is same-origin and those controls run on the other origin.

That same same-origin property is now the blocker on a DIFFERENT
surface, and it is the one to carry forward: the recovery flow's pending
marker is per-origin browser storage, so the ten user-guide `/recover`
links must NOT be repointed until no legacy attempt can still be in
flight — every pending marker and signed deadline drained and the legacy
flow disabled, or a real cross-origin handoff built. Redirecting the
legacy host does not satisfy this: a redirect lands the user on the new
origin, which still cannot read the old one's storage. See the note
beside the cutover switch in `apps/www/src/lib/appUrl.ts`.

The Terms-of-Service gate (#1961) WAS the other one and is now built:
`apps/app` gates its routed surfaces on the in-force ToS version and
fails closed on a pending or failed read. It is inert while
`currentTosVersion` is 0, so nothing changes for users until governance
installs a version — which is exactly the state the cutover needed,
since without it a configured ToS would have applied to nobody.

Before retiring ANY origin, check what still depends on it. At minimum:
`FRONTEND_ORIGIN` in `apps/agent/wrangler.jsonc` (an origin dropped
from that CSV does not get a clean CORS rejection — `resolveAllowedOrigin`
falls back to the first entry, so the browser blocks the call), and the
link helpers in `apps/www/src/lib/appUrl.ts`.

---

## VPFIBuyAdapter — payment-token mode (per-chain MANDATORY config)

> **Historical (#687-A).** The cross-chain VPFI fixed-rate buy flow —
> `VpfiBuyAdapter` on mirrors / `VpfiBuyReceiver` on Base — was removed
> alongside the on-chain issuer sale, so this section no longer applies
> to any deploy. It is retained as a historical reference only. The
> live cross-chain value-flow guardrail is the VPFI TokenPool's
> per-lane CCIP rate limits, configured via `VpfiPoolRateGovernor`.

The mirror-chain VPFIBuyAdapter pulls the buyer's funds locally and
forwards a BUY_REQUEST via LayerZero to the canonical Base receiver,
which mints + sends VPFI. The receiver quotes a single global
**wei-per-VPFI rate denominated in ETH-equivalent value**. That makes
the adapter's `paymentToken` a per-chain economic gate, not a free
choice:

| Chain (mainnet)        | chainId | Mode                | Required env var                  | Canonical bridged WETH9                       |
|------------------------|--------:|---------------------|-----------------------------------|-----------------------------------------------|
| Ethereum               |       1 | Native-gas (ETH)    | (leave unset)                     | n/a                                           |
| Base                   |    8453 | Canonical receiver  | n/a — buys hit Diamond directly   | n/a                                           |
| Arbitrum One           |   42161 | Native-gas (ETH)    | (leave unset)                     | n/a                                           |
| Optimism               |      10 | Native-gas (ETH)    | (leave unset)                     | n/a                                           |
| Polygon zkEVM          |    1101 | Native-gas (ETH)    | (leave unset)                     | n/a                                           |
| **BNB Smart Chain**    |    **56** | **WETH-pull (REQUIRED)** | `BNB_VPFI_BUY_PAYMENT_TOKEN` | `0x2170Ed0880ac9A755fd29B2688956BD959F933F8` |
| **Polygon PoS**        |   **137** | **WETH-pull (REQUIRED)** | `POLYGON_VPFI_BUY_PAYMENT_TOKEN` | `0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619` |

**Why mainnet BNB / Polygon need WETH-pull mode:** native-gas mode
on these chains would mean the user pays 1 BNB / 1 POL where the
receiver expects 1 ETH worth of value. Every buy mis-prices vs. the
global rate. The bridged WETH9 ERC20 fixes this — buyer holds and
approves WETH; the adapter pulls the ETH-denominated `amountIn`
unchanged.

**Two-layer enforcement (don't disable, don't paper over):**

1. **Deploy-script pre-flight (`DeployVPFIBuyAdapter.s.sol`)** —
   `_chainRequiresWethPaymentToken(chainId)` is `true` for chainIds
   56 and 137. The script reverts before broadcasting if the
   resolved `paymentToken` is zero on those chains, with an error
   message naming the env var the operator should set.
2. **Contract-side validation (`VPFIBuyAdapter.initialize`,
   `setPaymentToken`)** — when `paymentToken != address(0)`, the
   adapter requires `code.length > 0` (real contract, not EOA) AND
   `IERC20Metadata(token).decimals() == 18` (canonical WETH9
   invariant; catches the most common honest-mistake misconfig of
   pasting USDC's 6-dec address). New errors:
   `PaymentTokenNotContract`, `PaymentTokenDecimalsNot18`,
   `PaymentTokenDecimalsCallFailed`.

**What's NOT enforced on-chain — the operational check.** There's
no on-chain registry that says "this is *the canonical* bridged
WETH9 on chain X." A determined operator (or an attacker at deploy
time) could deploy a fake contract returning the right decimals.
Defence is operational: the deploy script logs the configured
token's `name()` / `symbol()` for human-eyeball confirmation
against the addresses in the table above. Always cross-check
against the chain's published bridge contracts list (BscScan +
LayerZero registry for BNB; PolygonScan + Polygon bridge contracts
for Polygon) before pasting.

**Pre-flight checklist before broadcasting `DeployVPFIBuyAdapter`
on BNB / Polygon mainnet:**

- [ ] Set `BNB_VPFI_BUY_PAYMENT_TOKEN` (or
      `POLYGON_VPFI_BUY_PAYMENT_TOKEN`) in `contracts/.env` to the
      canonical bridged WETH9 address from the table above.
- [ ] Visually confirm the address on BscScan / PolygonScan —
      contract verified, deployer is the chain's canonical bridge
      operator, NOT a recently-deployed proxy or a contract from an
      unknown EOA.
- [ ] Confirm `decimals()` returns 18 (block-explorer "Read
      Contract" tab — one click). If it returns anything else, the
      env var points at the wrong contract; do NOT proceed.
- [ ] Run the dry-run (`forge script ... --rpc-url`) without
      `--broadcast` first; the deploy script's logs print the
      resolved `paymentToken` address before it would broadcast.
      Eyeball-compare to the table above one more time.

**Testnet exemption.** BNB Smart Chain Testnet (chainId 97) and
Polygon Amoy (chainId 80002) are intentionally NOT in the strict
WETH-pull list. Their gas tokens have no real value and the
testnet rate is symbolic, so native-gas mode is acceptable for
dev-loop convenience. Mainnet equivalents must use WETH-pull —
the deploy-script pre-flight will refuse to proceed otherwise.

---

## Chain-specific quirks

### BNB Smart Chain Testnet (chainId 97, eid 40102)

- **Broadcast mode: `--slow` through the runner; `--legacy` only for a
  direct `forge script` that hangs.** `deploy-testnet.sh` broadcasts
  every phase with `--slow` and pins `ETH_GAS_PRICE` to 1 gwei on this
  chain (#2548). That posture completed the 2026-10-18 fresh deploy and
  the 2026-10-22 `testnet-mocks` phase. This bullet used to forbid
  `--slow` here: Alchemy's BNB Testnet endpoint once stalled on
  `eth_getTransactionReceipt` polling under it, leaving `forge` hung
  post-broadcast for an hour with the txs already landed. If you invoke
  `forge script` directly against that endpoint and see that hang,
  `--legacy` is the workaround:
  ```bash
  forge script script/<Name>.s.sol:<Name> \
    --rpc-url $BNB_TESTNET_RPC_URL --broadcast --legacy -vv
  ```
  Do not edit the runner's flags for it. A hung phase leaves its marker
  unwritten, so check the broadcast receipts before any re-run: a
  second `testnet-mocks` run deploys a second rig.
- **The Diamond's WETH is a mock stand-in, never WBNB.** BNB Testnet
  has no canonical WETH, and the `weth` the Diamond prices against is
  priced by an ETH/USD feed, so WBNB there would be mispriced. The mock
  rig (`deploy-testnet.sh bnb-testnet --phase testnet-mocks`, i.e.
  `DeployTestnetMocks.s.sol`) requires `BNB_TESTNET_WETH_ADDRESS`, set in
  the committed settings file (its load replaces a shell export), and the live
  Diamond uses the stand-in `0x6D874ff9a55517c61cECE2936B8F457a3ad9102d`.
  This bullet used to say the retired `DeployTestnetLiquidityMocks`
  wired WBNB; that is history (see `BNBTestnetDeploy.md` §2).
- **Buy adapter pays in tBNB**, not tETH. *(Historical — the buy
  adapter was removed with the on-chain issuer sale, #687-A; no
  payment-token mode exists to configure any more.)* At the time, the
  script wrote `vpfiBuyPaymentToken = 0x0` (native-gas mode) as a
  deliberate testnet exemption, with the mainnet equivalent
  (chainId 56) requiring WETH-pull mode — see the (equally
  historical) "VPFIBuyAdapter — payment-token mode" section above.
- **Funding floor**: the §1 Diamond cut + §2 mocks + §3-§6 contract
  deploys cost ~0.13 tBNB at 1 gwei. Have ≥0.3 tBNB on the deployer
  EOA before starting; admin EOA needs ≥0.05 tBNB for handover +
  config + peer-wire txs.

---

## 8. Off-chain alert watcher (one-time, not per-chain)

The HF alert watcher at `apps/keeper/` runs on the keeper's always-on
machine ([`KeeperMachine.md`](KeeperMachine.md)), not as a Cloudflare
Worker. It is shared across every supported chain — it polls each Diamond
on every tick and dispatches per-user threshold notifications via
Telegram + Push Protocol. This section is one-time setup and does
**not** repeat per-chain deploy.

The bot token lives in ONE place, the account-level Secrets Store, which
the agent binds: since #1722 the keeper sends its Telegram alerts through
the agent's keeper routes and holds no bot token. What the keeper needs
instead is the agent's origin (`AGENT_ORIGIN`) and the routes' bearer
(`KEEPER_AGENT_TOKEN`), the same value in the store and in its env file,
`/etc/vaipakam/keeper.env` (KeeperMachine §4). The Push channel key is
still needed in TWO places: the agent binds it from the store, and the
keeper, which does not read the store, takes `PUSH_CHANNEL_PK` from its
env file, which it reads when it starts. The `cf-keeper` phase in
`contracts/script/deploy-{testnet,mainnet}.sh` deploys the keeper
Worker and checks an RPC secret there; its green result says nothing
about the machine.

### 8a. Telegram bot

1. Create the bot via [`@BotFather`](https://t.me/BotFather) with `/newbot`.
   `@VaipakamBot` is the **testnet** bot. Mainnet gets its own bot, with
   its own handle and token; never reuse the testnet one. BotFather hands
   back the bot's API token on creation — this is the only time it appears
   in plaintext.
2. Create the token in the shared Secrets Store — the agent (which owns
   `/tg/webhook`) binds `TG_BOT_TOKEN` from it, so a per-Worker
   `wrangler secret put` would leave the agent unprovisioned. The keeper
   needs no copy (above):
   ```bash
   npx wrangler secrets-store secret create 1e66429d0fa24aa38a27bc05b7bcf63e \
       --name TG_BOT_TOKEN --scopes workers --remote
   # wrangler prompts for the value — paste the BotFather token.
   ```
   `TG_BOT_USERNAME` is committed in `apps/agent/wrangler.jsonc` as a public
   var, today with the testnet handle. It must name the bot the token belongs
   to, without the `@`: a mainnet agent's config names the mainnet bot.
3. Register the webhook so Telegram pushes inbound DMs into the worker,
   **with its secret**. The agent refuses (401) every `/tg/webhook` request
   that does not carry the `X-Telegram-Bot-Api-Secret-Token` header Telegram
   sends when the webhook was registered with a `secret_token` (#2753). The
   secret is derived from the bot token (HMAC-SHA256 keyed by the token over
   a fixed label), so there is no second secret to store; the registration
   script computes it and registers both in one call. It prompts for the
   token with the echo off, so the token reaches neither shell history nor
   the process list:
   ```bash
   cd apps/agent && node scripts/register-telegram-webhook.mjs
   # prints the registered URL and Telegram's last delivery error, if any
   ```
   A bare `setWebhook` without `secret_token` leaves the bot silent: every
   delivery is refused. Run the script again after every token rotation
   (IncidentRunbook, token rotation), since the secret changes with the
   token.

### 8b. Push Protocol channel

> **Push alerts are not offered yet.** Telegram and the in-app inbox carry
> every alert. The switch is `PUSH_ALERTS_OFFERED` in
> `apps/agent/wrangler.jsonc` (`"false"`), and while it is off the agent
> does not bind `PUSH_CHANNEL_PK`, so it publishes whether or not the store
> holds that secret. Skip this section until Push is wanted. To turn it on,
> do the steps below, then in ONE reviewed commit set the switch to `"true"`
> and add the `PUSH_CHANNEL_PK` entry to the agent's
> `secrets_store_secrets`; set `PUSH_ALERTS_OFFERED=true` in the keeper's
> env file too while the keeper sends Push itself. To turn it off again,
> undo that commit.
>
> **Not a launch condition**: no launch or preflight step waits for the
> channel or its key. When Push is turned on, the channel gets a fresh signer
> first ([`MainnetOpsBaseline.md`](MainnetOpsBaseline.md) §2).

1. **One-time channel creation.** Connect a fresh dedicated EOA at
   <https://app.push.org/>, fund it with 50 PUSH (the staking deposit;
   refundable on channel deletion), and create the Vaipakam channel
   with name + description + icon + website.
2. **Production channel address** (do not change without rotating):
   - **`0x6F5847A0CA1F2cB1bbEf944124cE5995988a1D6b`**
   - Public URL: <https://app.push.org/channels/0x6F5847A0CA1F2cB1bbEf944124cE5995988a1D6b>
   - The subscribe deep-link on the Alerts card (`/settings`) goes to
     the channel the AGENT reports from `GET /push/status` (#2251) —
     the channel it actually posts as. There is no app-side setting for
     it any more; `VITE_PUSH_CHANNEL_ADDRESS` is retired.
   - Wherever Push is meant to be sent, set `PUSH_CHANNEL_ADDRESS` to this
     address as a plain var on the agent (#1456): it is also how the agent
     tells a missing signer from Push switched off (both unset = off on
     purpose). Unset, the agent posts as the
     signer's own address, which is this channel only while the signer
     IS the channel owner. Set, the signer may instead be a delegate of
     the channel (Push `addDelegate`), which is what lets a later key
     rotation be a signer swap rather than a channel migration. The
     keeper reads the same setting from its machine's env file (it sends
     through the same shared rail, `packages/push`, since #2248); set it
     there too, or the two senders post as different channels.
3. **Channel signer privkey → worker secret.**
   ```bash
   # Shared Secrets Store, same reasoning as TG_BOT_TOKEN in §8a
   # (the agent binds it; wrangler prompts for the value —
   # paste the 0x-prefixed 64-hex key). The keeper machine takes the
   # same key in its env file instead (see the top of §8):
   npx wrangler secrets-store secret create 1e66429d0fa24aa38a27bc05b7bcf63e \
       --name PUSH_CHANNEL_PK --scopes workers --remote
   ```
   The private key is **never** committed and never appears in
   `wrangler.jsonc`. The channel-owner wallet should hold only the
   staking deposit + ~$50 of native gas — nothing else of value.
4. **Frontend env.** Set on every frontend deploy:
   ```
   VITE_AGENT_ORIGIN=<the agent Worker for THIS environment>
   ```
   (`VITE_PUSH_CHANNEL_ADDRESS` is no longer read, #2251: the Alerts card
   asks the agent whether Push can be sent and which channel to link. A
   leftover value in `.env.local` is harmless.)

   **There is only ONE agent today, and every environment shares it.**
   `apps/agent/wrangler.jsonc` declares a single Worker, `vaipakam-agent`,
   with no environment blocks, and the staging plan deliberately points
   staging at `https://agent.vaipakam.com` for that reason. So use that
   origin — do not go looking for a per-environment agent URL, because
   none exists.

   **Know what that costs, because it is not obvious.** The agent's
   allow-list already accepts staging and legacy frontend origins, so a
   non-production build reaches production state through three surfaces,
   not one:

   - `PUT /thresholds` writes REAL users' alert settings — not a copy —
     to `vaipakam-warm`. **Do not let that database's name reassure
     you.** Both Worker configs label it the STAGING database, and
     `vaipakam-alerts-db` is the production-named one; but
     `vaipakam-alerts-db` belongs to the retired `vaipakam-hf-watcher`,
     and `vaipakam-warm` is what the LIVE agent on
     `agent.vaipakam.com` actually binds. So it holds the records of
     people using the live site, whatever it is called.
   - The Telegram-link endpoints bind real chats.
   - **Support tickets page real operators.** The support client
     (`apps/app/src/data/support.ts`) posts to the same origin, and the
     handler (`apps/agent/src/supportTicket.ts`) writes the shared
     `support_tickets` table and notifies the ops Telegram chat through
     `TG_OPS_BOT_TOKEN` / `TG_OPS_CHAT_ID`. A test ticket typed into a
     preview build is a durable row and a real page.

   **Using a test wallet does not help with that last one** — tickets
   carry no wallet identity, so there is nothing for the test wallet to
   isolate. Treat every one of these as production-affecting from any
   environment; for support specifically, the only real protection is
   not exercising the form outside production.

   Leaving `VITE_AGENT_ORIGIN` unset is a safe choice rather than a
   broken one: `apps/app/src/data/alerts.ts:28-32` fails closed, hiding
   the feature behind an honest "not set up in this build" message and
   firing no request. Per-environment isolation for the agent does not
   exist yet — it is a real gap, not an operator error.
   Without these, the Alerts page falls closed gracefully; with them,
   the "Subscribe on Push →" deep link and the Push rail enable
   button both render correctly.

   This block said `VITE_API_ORIGIN=https://api.vaipakam.com` until
   #1969. **Both halves were dead:** `VITE_API_ORIGIN` is read by no
   source file in any app — it was split into `VITE_INDEXER_ORIGIN` and
   `VITE_AGENT_ORIGIN` at the Stage 3 Worker split — and
   `api.vaipakam.com` was the retired `vaipakam-hf-watcher`'s hostname
   and no longer resolves. An operator following it set a variable
   nothing reads, pointed at a host that does not answer, and got
   exactly the falls-closed Alerts page this step promises to avoid.

### 8c. Smoke test the watcher

The keeper reads its env file only when it starts. If it was already
running when `AGENT_ORIGIN`, `KEEPER_AGENT_TOKEN` (above §8a) and
`PUSH_CHANNEL_PK` (§8b) were put in that file, apply the change first by KeeperMachine §6 ("Apply an
env-file change"), or this test exercises the old or unset values. A
keeper first started after both were written (§5 there) needs nothing.

The keeper must be running on its machine (KeeperMachine §5); the
watcher pass does not check `KEEPER_ENABLED`, so a disarmed keeper
still sends these alerts. A stopped one sends nothing, so do not read a
quiet journal as a pass.

```bash
# On the keeper machine, in another terminal:
journalctl -u vaipakam-keeper -f

# From a test wallet:
#   1. Subscribe to the Push channel at the URL in 8b.2
#   2. /settings (the alerts card) → Save thresholds, Link Telegram,
#      Enable Push rail. There is no /alerts route.
#   3. With all thresholds below the HF of one of the wallet's open
#      loans, wait for a tick: that records the loan as healthy
#   4. RAISE the warn threshold above that HF. A loan enters a band
#      when its HF is at or below the threshold, and the watcher
#      alerts only on a move to a worse band, so lowering a threshold
#      below the HF is a recovery and sends nothing
#   5. Wait for the next tick (the keeper ticks every UTC minute)
# Expect: the Telegram message arriving in the linked chat, and a
# `[push] sent channel=…` line, on that move into the warn band.
```

A Telegram send that succeeds logs nothing on the keeper: it posts the
alert to the agent, which sends it, and the keeper logs only what did not
go out, once per pass, as `[watcher] Telegram unavailable (…)` (no agent
configured) or `[watcher] N Telegram alert(s) not taken by the agent`. So
the message arriving is the Telegram confirmation, and one of those lines
is the evidence against it.

A `[push] send failed …` line means either `PUSH_CHANNEL_PK` is
wrong format or the channel hasn't cleared the post-stake delay
(~10 blocks after channel-create tx on mainnet). Re-stake confirmations
take a few minutes; nothing else to do.

### 8d. Server-side error capture

> **DORMANT — nothing calls this today (#1969).** The endpoint is
> deployed and works, but `apps/app` contains no reference to
> `/diag/record`, `VITE_APP_VERSION` or `VITE_DIAG_DRAWER_ENABLED`; the
> only clients lived in the retired connected app. **Everything below
> describes how capture behaves WHEN a consumer exists.** An operator
> checking whether capture is healthy will find an empty table, and that
> is correct rather than an outage. Porting a consumer is part of
> #1959's unported-surface work.

`POST /diag/record` is served by the AGENT Worker
(`apps/agent/src/index.ts`). The design is fire-and-forget: one POST per
UI failure event, giving support a server-side audit trail whose UUID
cross-references any GitHub-issue prefill back to a real session. It
writes to the shared `vaipakam-warm` D1 that all three Stage 3
Workers bind.

**One-time setup (per environment)**:

1. Apply the migration to the production database. The schema is
   owned by `apps/indexer` (`migrations/0003_diag_errors.sql`) and
   the live database is `vaipakam-warm`:
   ```bash
   cd apps/indexer
   npx wrangler d1 migrations apply vaipakam-warm --remote
   ```
   This creates the `diag_errors` table + indexes. Idempotent
   (uses `CREATE TABLE IF NOT EXISTS`).

2. Deploy the AGENT — `/diag/record` is routed by
   `apps/agent/src/index.ts`, not the keeper:
   ```bash
   pnpm --filter @vaipakam/agent run deploy   # carries --keep-vars
   ```

3. Smoke test the endpoint:
   There is one agent and one shared database behind it, so this test
   necessarily writes a row to `vaipakam-warm` — the database the
   live agent binds — whichever environment prompted the check. (That
   database is labelled STAGING in both Worker configs. The
   production-named `vaipakam-alerts-db` is the retired watcher's and is
   bound by nothing today; see the note in §8b.) That is
   accepted — the row is a marked `smoke-test` record, pruned on the
   same 90-day schedule as any other — but it does mean this smoke test
   verifies the shared agent, not an environment-specific deployment,
   because there is no such thing to verify.

   Two values must be **fresh on every run**, for different reasons.

   The **id**, because `diag_errors.id` is a `TEXT PRIMARY KEY`
   (`apps/indexer/migrations/0003_diag_errors.sql:35`) and
   `apps/agent/src/diagRecord.ts:384` does a plain `INSERT` with no
   conflict handling — a fixed UUID succeeds once per database and then
   fails with a constraint error on every later run.

   The **fingerprint**, because a fresh id is not enough. `diagRecord.ts`
   dedups on a hash of `area|flow|step|errorType|errorName|errorSelector`
   and suppresses the write when the **last five rows in the whole table**
   share it (`exceedsConsecutiveCap`, lines 224-241). That check is
   global, not per-user, and this endpoint has no shipping consumer to
   interleave anything else — so on a quiet environment the sixth
   consecutive smoke test with constant `area`/`flow` answers
   `{"recorded":false,"reason":"streak_cap"}` and the verification query
   comes back empty. That is the dedup working, not a broken deploy.
   Varying `step` per run keeps each smoke test its own fingerprint.

   ```bash
   # One agent serves every environment (see the note above), so this is
   # the same URL whichever environment you are verifying. Angle-bracket
   # placeholders are deliberately absent: the shell reads `<env>` as a
   # file redirect, so a line carrying one fails on paste.
   AGENT=https://agent.vaipakam.com
   ORIGIN=https://vaipakam.com   # any origin in that agent's FRONTEND_ORIGIN
   # Node is already required for pnpm and wrangler; uuidgen is NOT
   # always installed (it ships in uuid-runtime, absent on minimal hosts).
   ID=$(node -e 'console.log(crypto.randomUUID())')
   [ -n "$ID" ] || { echo "could not generate a UUID"; exit 1; }

   curl -X POST "$AGENT/diag/record" \
     -H "origin: $ORIGIN" \
     -H 'content-type: application/json' \
     -d '{
       "id":"'"$ID"'",
       "client_at":'"$(date +%s)"',
       "area":"smoke-test",
       "flow":"runbook-8d",
       "step":"'"$ID"'"
     }'
   # Expect: {"recorded":true,"id":"<the same $ID>"}
   ```

   **Two healthy responses are NOT `recorded:true`, and both look like a
   failure.** Check `DIAG_SAMPLE_RATE` before concluding anything:

   | Response | Meaning |
   |---|---|
   | `{"recorded":false,"reason":"sampled_out"}` | Sampling dropped it (`diagRecord.ts:303-313`). At the documented `0.1` this happens ~90% of the time, and at `0` it can never pass. Set the rate to `1` for the duration of the check, or retry. |
   | `{"recorded":false,"reason":"streak_cap"}` | The dedup described above. Vary `step`, which the payload already does. |

   Then verify **that** row landed — matching on the id you just sent,
   not on "the most recent row", which can be someone else's:
   ```bash
   cd apps/indexer   # owner of the shared vaipakam-warm database
   npx wrangler d1 execute vaipakam-warm --remote \
     --command "SELECT id, area, flow, recorded_at FROM diag_errors WHERE id = '$ID'"
   ```

**Tunable knobs** (all in `apps/agent/wrangler.jsonc` — the agent
serves `/diag/record`,
override per-environment via `wrangler vars` or the dashboard):

| Var | Default | What it does |
|---|---|---|
| `DIAG_SAMPLE_RATE` | `1.0` | Random write sampling. Drop to `0.1` to write 10% when error volume spikes. |
| `DIAG_RETENTION_DAYS` | `90` | Cron-driven prune deletes rows older than this, except rows under a legal hold (`diag_legal_holds`), which no delete path removes (#2758). Bumped on every 5-min tick. |
| `DIAG_RECORD_RATELIMIT.simple.limit` / `period` | `60 / 60` | Per-IP rate limit. Tune in the `unsafe.bindings` block. |

**Frontend coupling** — **none today, and that is the important part.**

`/diag/record` has **no consumer in `apps/app`**: its only clients lived
in the retired connected app, so no shipping surface posts to it
(`apps/agent/README.md:107-110`). Nothing below will fire until a
consumer is built.

This paragraph previously said the frontend reads `VITE_API_ORIGIN` and
that it was "already set". Both halves were wrong: that variable is read
by no source file in any app — it was split into `VITE_INDEXER_ORIGIN`
and `VITE_AGENT_ORIGIN` at the Stage 3 Worker split — and it pointed at
`api.vaipakam.com`, which no longer resolves (#1969). The endpoint's own
origin, when a consumer exists, is `VITE_AGENT_ORIGIN`, set per
environment.

The optional `VITE_APP_VERSION` (CI-injected commit hash) gets stamped on
each captured row for release-correlation.

`VITE_DIAG_DRAWER_ENABLED` used to be documented here as a way to hide
the Diagnostics drawer and FAB once server capture looked healthy.
**Do not try it — the variable does nothing.** `apps/app` contains no
reference to it, and `AppShell.tsx` mounts `DiagnosticsDrawer`
unconditionally, so setting it changes nothing today and would not hide
the drawer even after a `/diag/record` consumer is ported. Hiding the
drawer would need the gate to be implemented first.

**GitHub-issue cross-reference workflow** (support team):

When a user files a GitHub issue using the prefill, the body
contains `**Report ID:** \`<UUID>\``. Look it up:

```bash
cd apps/indexer
npx wrangler d1 execute vaipakam-warm --remote \
  --command "SELECT * FROM diag_errors WHERE id = '<UUID>'"
```

**A row is not proof that a report is genuine.** `POST /diag/record`
accepts a record from any caller that passes its origin check and rate
limit, under an id the caller chooses, and the server issues nothing that
could later show a row came from a real app session (#2758). So a row with
a matching error fingerprint says only that someone recorded that error
under that id; a missing row says the id was never recorded (or was
pruned). Use a row as context for the report, never as evidence of who
sent it or that it happened, and never as grounds to act on a user's
funds or account.

**Privacy note**: the `diag_errors` table stores only what
the existing GitHub-issue prefill already publishes (redacted
wallet `0x…abcd`, error metadata, locale, viewport). No
user-agent, no full address, no localStorage / cookies / free-form
text. The Privacy Policy on the website carries one paragraph
describing this; keep them in sync if you change the schema.

---

## 9. LayerZero security watcher — RETIRED (#1440)

> **This section is historical. Do NOT follow it.**
>
> The `vaipakam-lz-watcher` Worker was **deleted on 2026-07-28**. After the
> T-068 migration to Chainlink CCIP it was polling a decommissioned stack
> every five minutes, including the `OAPP_VPFI_BUY_*` surface the #687-A
> securities excision removed.
>
> Following the steps below would **create `vaipakam-lz-alerts-db`** — a
> database the operator is in the middle of deleting — and, more to the
> point, would DEPLOY the retired Worker, which is what consumes a cron
> trigger. (Creating a D1 database consumes none.) `ops/mesh-watcher` is
> the occupant of the trigger this one freed (deployed 2026-11-04) — see
> that Worker's README for its setup, and
> [`CloudflareCronSlots.md`](CloudflareCronSlots.md) for the current count.
>
> **The source tree is GONE** — the lz-watcher directory was removed in #1440.
> Review established that no config edit can make a source tree
> undeployable (the positional `wrangler deploy src/index.ts --triggers
> ...` form bypasses `main` entirely, and `wrangler secret put` can create
> a draft Worker by name), so deleting it was the only way to make the
> claim true. Recover from git history if ever needed.
>
> The cross-chain surface it used to watch is CCIP now; ops alerting for
> that is separately tracked and does not reuse any of this.

<details>
<summary>Historical procedure (retained for reference only)</summary>

The lz-watcher Cloudflare Worker is **separate from** the
hf-watcher in §8. It is internal-only — it has no public HTTP
surface, no fetch handler, no user-facing notification rails.
Its single job is detection + alert into a private ops Telegram
channel for three LayerZero security drift conditions:

- **DVN-set drift** (every `(chain × OApp × peer eid × send/receive)`
  pair must keep `requiredDVNCount=3`, `optionalDVNCount=2`,
  `optionalDVNThreshold=1`).
- **OFT mint/burn imbalance** (Base-locked VPFI must equal sum
  of mirror supplies — exact, by construction).
- **Oversized single-tx VPFI flow** (any `Transfer` event with
  `value > FLOW_THRESHOLD_VPFI`, default 100,000 VPFI).

The split from hf-watcher is deliberate: hf-watcher doubles as
a competitive autonomous keeper that any operator can clone via
the sibling `vaipakam-keeper-bot` repo (Phase 9.A) and run from
their own infrastructure. Co-locating internal security ops on
that same Worker would conflate two adversarial postures and
risk leaking incident state to the public surface. lz-watcher's
incident-response procedures live in `IncidentRunbook.md` §5.

### 9a. D1 database

```bash
cd ops/lz-watcher
npm install
npx wrangler d1 create vaipakam-lz-alerts-db
```

Wrangler prints the new database id. Paste it into
`wrangler.jsonc`'s `d1_databases[0].database_id` (replacing the
`REPLACE_AFTER_d1_create` placeholder).

Apply the schema migration (creates `lz_alert_state`,
`scan_cursor`, `oft_balance_history`):

```bash
npm run db:migrate
```

### 9b. Per-chain RPC keys

Use Alchemy / QuickNode / Infura — public RPCs (publicnode,
sepolia.base.org, polygon-rpc) rate-limit `eth_getLogs`
aggressively and the flow scanner will silently throttle into
uselessness. One key per chain in scope:

```bash
npx wrangler secret put RPC_BASE
npx wrangler secret put RPC_ETH
npx wrangler secret put RPC_ARB
npx wrangler secret put RPC_OP
npx wrangler secret put RPC_ZKEVM
npx wrangler secret put RPC_BNB
```

Skip any chain that's not yet live — the watcher silently
skips chains with empty RPC and the corresponding alerts are
not generated for that chain.

### 9c. Telegram bot — reuse vs. fresh

The Telegram bot token can be **reused** from hf-watcher
(`@VaipakamBot`) — chat IDs alone don't grant posting access
without the token, so a single bot serving two chats is fine.
What MUST be different is the destination chat: the ops
channel for lz-watcher is internal-only and must not be the
same chat as the user-facing alert handle.

```bash
npx wrangler secret put TG_BOT_TOKEN   # paste @VaipakamBot's token (same as hf-watcher)
```

Then add `@VaipakamBot` to the internal ops Telegram channel,
send any message in the channel, and read the chat id via:

```bash
curl "https://api.telegram.org/bot<TG_BOT_TOKEN>/getUpdates" | jq '.result[].message.chat.id'
```

The chat id is a negative integer for channels and groups. Set
it as a public var in `wrangler.jsonc`'s `vars` block:

```jsonc
"TG_OPS_CHAT_ID": "-1001234567890"
```

Not a secret — chat ids alone don't authorize posting.

If the security team prefers a separate bot identity for ops
channels (so a future hf-watcher token compromise can't post to
ops, and vice versa), create a fresh bot via @BotFather and
keep the two `TG_BOT_TOKEN` secrets distinct between Workers.

### 9d. LZ inventory (vars)

Edit the lz-watcher's `wrangler.jsonc` `vars` block — paste, per
chain, the LZ V2 endpoint address, the ULN302 send + receive
library addresses, and every Vaipakam OApp deployed on that
chain. Optional vars: `VPFI_TOKEN_BASE` (only needed for the
OFT-imbalance check), `FLOW_THRESHOLD_VPFI` (default 100,000
VPFI in base units = `100000000000000000000000`).

Empty values are OK — the watcher silently skips chains /
OApps with empty addresses, useful while bringing the mesh up
incrementally.

### 9e. Deploy

```bash
npm run deploy
```

The cron `*/5 * * * *` is wired in `wrangler.jsonc`. First tick
fires within 5 minutes.

### 9f. Smoke test

```bash
npx wrangler tail   # in another terminal
```

Empty cron ticks log `[lz-watcher] tick clean — no alerts`. To
verify the alert path end-to-end without engineering a real
drift, drop the threshold for the flow detector to a value
below current daily VPFI volume:

```bash
# In wrangler.jsonc temporarily:
"FLOW_THRESHOLD_VPFI": "1"
```

Redeploy. Within 5 minutes a Telegram alert should land in the
ops channel for any recent VPFI Transfer event. Restore the
production threshold and redeploy.

To verify the dedup path: keep the bad threshold in place
across two cron ticks. Only the first tick should produce a
fresh alert; subsequent ticks should log without delivering.

### 9g. Free-tier sizing

| Limit | Free tier | This Worker |
|---|---|---|
| Requests / day | 100,000 | 1,440 (5-min cron) — 1.4 % |
| CPU time / invocation | 10 ms | idle ≈ 2 ms; per-alert ≈ 3 ms |
| Subrequests / invocation | 50 | 18-25 steady state, more on backfill ticks |
| D1 storage / writes | 5 GB / 50K writes/day | ~10 writes/day |

If volume grows past those budgets (Phase 2 traffic, sub-minute
polling needs), upgrade to Workers Standard ($5/mo) for 1000
subrequests + 30 s CPU. No per-cron-tick code changes needed.

### 9h. When to redeploy

This Worker only redeploys when:
- New chain comes online → new RPC secret + new `vars` block.
- New OApp deployed → new `vars` entry.
- Threshold tuning (`FLOW_THRESHOLD_VPFI`).
- Incident-driven changes to the alert surface.

It does **not** need a redeploy when contract code changes —
the ABIs it uses are LZ V2 standard surface (`endpoint.getConfig`,
`oapp.peers`, ERC20 `Transfer` / `balanceOf` / `totalSupply`),
not Vaipakam Diamond selectors.


---

</details>

## Appendix: 2026-05-10 testnet rehearsal record (F1 / F2 / F3)

The deploy-script modernization was validated by three end-to-end
rehearsals on three chains with three distinct topologies. Each
rehearsal caught real bugs the static analysis hadn't surfaced;
those fixes are described in chronological order in
[ReleaseNotes-2026-05-10.md](../ReleaseNotes/ReleaseNotes-2026-05-10.md).

### F1 — base-sepolia (canonical)

| Item | Value |
|---|---|
| Diamond | `0x804Bc3E9625548e50c1B589b25111783A632D964` |
| Timelock | `0xcdDA70ebd44b4B44635847e2f1cAD232f7aB3216` |
| vpfiToken | `0x75e60702fe3dD4F107596d1da28e89B88982E82a` |
| vpfiOftAdapter (canonical) | `0xdF7e6DA4a4e93e3646810C364d3E03150E1e6755` |
| vpfiBuyReceiver (canonical) | `0x61c817e24Ad6614C1FAaeC60d81354ED3d76036D` |
| rewardOApp | `0xB112C8b7832Ca3b3A8f1D586188424d72B79bDf9` |
| REWARD_VERSION | `v3-rehearsal-2026-05-10` |
| Phases landed | preflight, contracts (`--fresh`), handover, abi-sync, verify |
| Multi-sig ceremony | 3 OApps `acceptOwnership()` ✓ |
| Exit gate | `DeployerZeroRolesTest` 10/10 ✓ (Base Sepolia fork) |

### F2 — arb-sepolia (mirror, no Safe support yet)

| Item | Value |
|---|---|
| Diamond | `0x17Fe0D808F8971D7A14994a1205ee6AFd949Be91` |
| Timelock | `0x4805D6EbdCc98201e781Dd8e61d6D2e97c107633` |
| vpfiToken / vpfiMirror (mirror) | `0x2f4E10F00bB7f8A5fEDB0b1EB171bb6dfEAF1246` |
| vpfiBuyAdapter (mirror) | `0x90De6FF19aCe6833fE7EB57111DE149Ec55abc93` |
| rewardOApp | `0xB112C8b7832Ca3b3A8f1D586188424d72B79bDf9` |
| REWARD_VERSION | `v3-rehearsal-2026-05-10` |
| Phases landed | preflight, contracts (`--fresh`), mocks, abi-sync, verify, **handover deliberately skipped** |
| Flow tests | PositiveFlows (33 scenarios, 351 txs) + PartialFlows (13 midpoints, 143 txs) — same broadcast volume as Anvil + base-sepolia |
| Handover gap | Safe singletons not deployed at the deterministic CREATE2 addresses on Arb Sepolia (Safe UI doesn't support that testnet). Multisig-bytecode preflight refused; operator must Safe-SDK deploy first. |

### F3 — sepolia (mirror, full pipeline)

| Item | Value |
|---|---|
| Diamond | `0xD2903cbb8Bb0f34fbb688a6E381Dc6c73056DB1c` |
| Timelock | `0xA7b4c9b4083A6E344cb63af017FF0259DEF1cd48` |
| vpfiToken / vpfiMirror (mirror) | `0x1C837b53553D4134B00f474E04C904062CA69341` |
| vpfiBuyAdapter (mirror) | `0x17d34C77f7c93De0514a1904AaDe3A6C5d579f27` |
| rewardOApp | `0xB112C8b7832Ca3b3A8f1D586188424d72B79bDf9` |
| REWARD_VERSION | `v3-rehearsal-2026-05-10` |
| Phases landed | preflight, contracts (`--fresh`), mocks, handover, abi-sync, verify |
| Multi-sig ceremony | 3 OApps `acceptOwnership()` ✓ |
| Exit gate | `DeployerZeroRolesTest` 10/10 ✓ (Sepolia fork) |

### Cross-chain CREATE2 parity — confirmed

> *LayerZero-era rehearsal record.* The property below no longer holds and is
> not meant to: since T-068 the reward messenger is deployed with an ordinary
> `new` and each chain's address is its own. Kept as what the rehearsal saw.

The Reward OApp landed at the **same address**
`0xB112C8b7832Ca3b3A8f1D586188424d72B79bDf9` on all three
rehearsal chains. This is the property `LibCreate2Deploy.protocolSalt(version, "RewardOAppProxy")`
is supposed to deliver: the proxy bytecode hash + salt
combination is identical across chains, so the deterministic
CREATE2 address is too. Cross-chain `setPeer` wiring (via
`WireVPFIPeers.s.sol`) will key on this common address.

### Bugs caught by the rehearsals

1. **F1 caught**: `vaipakamReward` vs `rewardOApp` addresses.json
   key drift (4 sites); `Handover.s.sol` broadcasting as ADMIN
   while OApps are owned by VPFI_OWNER + REWARD_OWNER;
   BASE_EID=0 missing on canonical chain in tiered scripts;
   Reward OApp proxy CREATE2 idempotency guard missing; need
   for `--fresh` + auto-archive + detect-and-refuse on
   `phase_contracts`.

2. **F2 caught**: `DeployTestnetLiquidityMocks` missing
   chain support for arb-sepolia + op-sepolia; Range Orders
   master flags don't auto-flip on `deploy-testnet.sh`;
   VPFIBuyAdapter rate limits not auto-set on mirror branch;
   Safe support gap on Arb Sepolia → multisig-bytecode
   preflight gate added.

3. **F3**: clean pass. The cumulative hardenings from F1 + F2
   meant no new bugs surfaced.


---

## T-086 OpenSea prepay-listing surface — operator env requirements

T-086 added a borrower-driven OpenSea prepay-listing + atomic
match-rotation surface to the Diamond. It introduces operator
configuration on the **off-chain side** that's not part of the
Diamond deploy itself — set these on every chain that should
serve the OpenSea panel on the frontend.

### Required: `OPENSEA_API_KEY` (Cloudflare Secrets Store binding)

Two Workers proxy surfaces that need a live OpenSea API key:

- **agent** — `/opensea/offers/...` (Loan Details offers panel) +
  `/opensea/signed-offer/...` (Round-6 atomic match-rotation
  click-time fetch of SignedZone `extraData` for fee-enforced
  collections, `CriteriaResolver[]` for criteria offers, and
  `units_to_fill` for ERC1155 multi-unit lots).
- **indexer** — opportunistic enrichment for indexed offer rows.

Since T-078 the Workers bind their secrets from the **account-
level Cloudflare Secrets Store** (store: `vaipakam-credentials`,
id `1e66429d0fa24aa38a27bc05b7bcf63e`), NOT per-Worker `wrangler
secret put` env blocks. The binding declarations live in
`apps/agent/wrangler.jsonc` and `apps/indexer/wrangler.jsonc`
under their `secrets_store_secrets` arrays (search for
`"binding": "OPENSEA_API_KEY"` in each file).

Set the value once at the account level:

```bash
# Account-level Secrets Store (store: vaipakam-credentials).
# Both agent and indexer bindings resolve from this single value.
# Positional store id + --name + --scopes workers. `--scopes` is REQUIRED
# (SecretsStoreMigration.md §9, verified against the live API 2026-05-17);
# the earlier `--store-id` flag form here would have failed.
# No pipe and no --value: wrangler PROMPTS for the value, so it never
# enters the command line and cannot be recovered from shell history.
# (An earlier revision piped the key in with printf while the sentence
# below still claimed wrangler would prompt — the pipe SUPPRESSES the
# prompt, so the text was both insecure and self-contradictory.)
wrangler secrets-store secret create \
  1e66429d0fa24aa38a27bc05b7bcf63e \
  --name OPENSEA_API_KEY --scopes workers --remote
```

(Wrangler prompts for the value; redeploy each Worker afterwards
so the bindings re-resolve.)

Get a key from <https://docs.opensea.io/reference/api-keys>. The
key is chain-agnostic — the same value powers every chain in the
deploy set. Missing key → the offers panel silently fails fetch
and the dapp falls back to a "no offers" state with no banner;
the click-time fulfillment-data fetch gate aborts the
`matchOpenSeaOffer` call before any signature prompt fires.

For local `wrangler dev`, create the same secret WITHOUT the
`--remote` flag so the local dev runtime can resolve it.

### Required: `VITE_AGENT_ORIGIN` (apps/app env)

The dapp (`apps/app`) needs to know where the agent Worker
lives. Set it per environment in the dapp's `.env.production` /
`.env.staging`:

```
VITE_AGENT_ORIGIN=https://agent.vaipakam.com
```

**One agent serves every environment** — `apps/agent/wrangler.jsonc`
declares a single Worker with no environment blocks, and the staging
plan points staging at this same origin. This section previously showed
a per-environment `agent-production.<account>.workers.dev` form; no such
deployment exists, so an operator following it configured a hostname
that answers nothing. See the shared-origin warning in §8b for what
using one agent everywhere costs.

Missing var → the offers panel and the click-time fulfillment-data fetch
both noop; the dapp behaves as if no OpenSea offers exist on any
prepay-listing.

### Indexer D1 migrations (auto-applied)

The T-086 ship introduced several indexer-side D1 migrations
covering the `consumed_by_sale` offer status (PR #370 added
`0021_backfill_consumed_by_sale_creator.sql`). Apply them with
the indexer Worker's wrangler:

```bash
cd apps/indexer
wrangler d1 migrations apply vaipakam-warm --remote
```

The `deploy-chain.sh` / `deploy-testnet.sh` `cf-indexer` phase
auto-applies these on deploy; manual application above is only
needed if you're deploying the indexer Worker out-of-band from
the orchestrated deploy.

### Multi-marketplace expansion (#281 — DEFERRED)

T-086 v1 deliberately scoped to OpenSea (Seaport) only. The
Backlog card #281 tracks multi-marketplace expansion to Blur /
LooksRare / X2Y2 / Magic Eden. No operator env config is needed
until that card lands — Vaipakam's contract-side surface is
marketplace-agnostic (Seaport-compatible), so the work is in
the dapp + agent + indexer rather than the Diamond.

---

## T-090 Swap-to-Repay slippage knob — operator note

T-090 added a borrower-initiated `Swap collateral to repay` surface
to the Diamond. It introduces **one** operator-tunable knob and **no
new env vars / secrets / RPC keys**.

### `cfgMaxSwapToRepaySlippageBps` — admin-tunable, sensible default

The knob caps the realized slippage a borrower swap-to-repay
transaction is allowed to absorb. Default is **300 bps (3%)** — tighter
than the existing HF-liquidation slippage cap (`cfgMaxLiquidationSlippageBps`,
default 600 bps / 6%) because the borrower picks the moment and is
not on an adversarial clock. Both knobs share the same protocol-wide
**25% (`MAX_SLIPPAGE_BPS`)** ceiling at the setter.

**No post-deploy operator action is required.** The Diamond's
storage-zero-fallback returns the 300 bps default until governance
explicitly tunes it via `ConfigFacet.setMaxSwapToRepaySlippageBps`.

If a future market environment warrants raising or lowering the cap,
the setter is `ADMIN_ROLE`-gated (pre-handover) and
`TimelockController`-gated post-handover, same as every other
`ConfigFacet` knob. The bound at the setter is checked against the
existing `MAX_SLIPPAGE_BPS` constant — there's no separate ceiling
to remember.

### Swap-adapter set — no new operator action

The borrower swap-to-repay surface reuses the existing
swap-failover adapter registry (`AdminFacet.addSwapAdapter` /
`removeSwapAdapter`). No new adapter slot, no new aggregator account,
no new API key. The same adapters that power HF-liquidation and the
auto-liquidate-on-period-shortfall path power swap-to-repay.

### Multi-marketplace / intent-based variant (DEFERRED)

The v1.1 intent-based settlement variant (1inch Fusion or CoWSwap
solver-based execution for best-price at the cost of a 1-2 minute
solver window) is tracked under Backlog card #389. No operator env
config needed until that card lands — the operator-side change there
will be one new aggregator API key, documented as part of that card
when it ships.
