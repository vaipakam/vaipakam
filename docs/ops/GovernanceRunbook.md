# Governance Runbook — Safe + Timelock + Guardian handover

This is the operational playbook for moving Vaipakam's privileged surface
off the deployer EOA and onto the Safe + Timelock + Guardian model.
Run it once per chain, per deployment. The code-side pieces are already
merged; the steps here are the on-chain ceremony the signers walk through.

## Model recap

Owner decision D1 (2026-10-16, #934) puts the role root on the Timelock.
Each authority has a different response budget:

| Authority | Held by | Path | Delay | Can do |
|---|---|---|---|---|
| Diamond owner + role root (`DEFAULT_ADMIN_ROLE`) + the delayed admin roles | Timelock | Governance Safe proposes, anyone executes after the delay | 7 days (the standard wait); 48h only for a restart or an approved urgent fix, see "Which wait" below | `diamondCut`, every grant and rotation of a role, `transferAdmin`, risk / oracle / vault config, UUPS upgrades of the cross-chain contracts, `setGuardian`, `unpause` |
| Proposer | Governance Safe (e.g. 4/7) | schedules on the Timelock | n/a | queue an operation; cancel one |
| Emergency revoker (`EMERGENCY_REVOKER_ROLE`) | Governance Safe | direct | 0 | `emergencyRevokeRole` only: strip a role from a compromised hot key. Never grants, never touches the role root, never touches anything the Diamond owner holds |
| Guardian / Pauser (`PAUSER_ROLE`) and the Timelock's independent canceller | Pauser Safe (e.g. 2/3) | direct | 0 | `pause()` on the Diamond and every `GuardianPausable` cross-chain contract; cancel a queued Timelock operation (#938). Cannot unpause, cannot propose |

The Guardian exists to close the detect-to-freeze window that a delayed
timelock would otherwise introduce — the April 2026 cross-chain bridge
incident showed a 46-minute pause blocked ~$200M of follow-up drain,
which under a pure timelock would have been impossible. Unpause is
deliberately Timelock-only so a compromised Guardian cannot race the
incident team to re-enable a live contract.

The Governance Safe has no zero-delay path to authority. Before D1 it held
the role root directly, so it could re-grant any Timelock-held role to a hot
key in one transaction and the delay was advisory. Giving a role to a
new key after handover is now a Timelock operation and waits out the delay;
taking a role away from a compromised key stays immediate through the
emergency revoker.

### Which wait an operation needs (#3828)

The Timelock has two waits, and it refuses to queue an operation with less
than the one that operation needs:

- **The standard wait (7 days on a production chain)** applies to every
  operation by default: every grant, revoke, upgrade, parameter change,
  ownership acceptance and administrator acceptance in this runbook.
- **The restart wait (48h)** applies only when every call in the operation
  is on the restart list: the Diamond's `unpauseIfPauseEpoch(uint64)` or
  `unpauseAssetIfPauseCount(address,uint64,bytes32)`, with no value attached, naming
  the pause that is in force when the operation is queued. Each such call
  lifts that one pause and reverts if another has taken its place, so an
  unpause decided for one incident never clears the next one's pause.
  The plain `unpause()` and `unpauseAsset(address,bytes32)` name no pause and wait
  the standard wait.
- **An urgent fix** may also use the restart wait, but only once the
  urgent route is on (it is off at launch: the Timelock has no urgent
  approver, see AdminKeysAndPause.md) and only when the Pauser
  Safe has first approved that exact operation with `approveUrgent(target,
  value, data, predecessor, salt)` or `approveUrgentBatch(...)`. The Timelock
  works out the operation id from the calls, so the approval names what is
  approved and its events show every call.
  The approval counts for 3 days, only while the approver still holds
  `URGENT_APPROVER_ROLE` under the same grant, and is spent when the
  operation is queued.

Before queuing, read `timelock.requiredDelay(id, targets, values, payloads)`
and pass at least that value as the delay (30 days at most: the Timelock
refuses to queue a longer wait).

**Every queued operation lapses 14 days after its wait ends.** After that it
can't run, whoever calls it, and an operation that names it as its
predecessor can't run either. `lapsesAt(id)` gives the moment and
`hasLapsed(id)` the answer. A lapsed operation reads as not queued: if it is
still wanted, queue the same operation again, with a full wait and no cancel
first. If it is not, cancel it, which takes it off `getPendingProposals`.
The registry's pointers and sets, the outflow limits, the sanctions
delistings and the vault code follow the same rule: 14 days to apply a
change once its wait is over, then it reads as none and is asked for again.
In the steps below, "the required
wait" means that value; a bare "48h" appears only where the step is a
restart.

## Pre-flight — one-time setup

1. **Deploy the Governance Safe.** Recommended 4/7 with signers from
   separate legal entities and geographies. It is the Timelock proposer
   (`TIMELOCK_PROPOSER`) and the emergency revoker
   (`EMERGENCY_REVOKER_ADDRESS`).
2. **Deploy the Pauser Safe.** 2/3 is reasonable; signers should be
   the on-call rotation. Record it as `PAUSER_ADDRESS`. It holds
   `PAUSER_ROLE` and is the Timelock's independent canceller, so it must
   differ from the Governance Safe.

Both Safes must be replicated on every chain Vaipakam is deployed on, at
the same address (via Safe's CreateCall / deterministic-deploy path).
Each chain's Timelock is independent.

## Per-chain sequence

Target chains (Phase 1): Ethereum, Base, Polygon, Arbitrum, Optimism —
mainnet and testnet each. `deploy-mainnet.sh` / `deploy-testnet.sh` run
these steps as phases; the commands below are what those phases execute.

### 1. Deploy the Timelock

`TIMELOCK_PROPOSER` and `PAUSER_ADDRESS` (the two Safes) come from the network
set's committed settings file, and the key from `contracts/.env`.
`with-env.sh --network` reads both as data. From `contracts/`, with the
network's own RPC name:

```bash
bash script/with-env.sh --network mainnet '
forge script script/DeployTimelock.s.sol \
  --rpc-url "$BASE_RPC_URL" --broadcast
'
```

The script records the address in `deployments/<chain>/addresses.json`
under `.timelock`. It deploys `VaipakamTimelock`, which:

- administers itself (no external admin);
- gives `PROPOSER_ROLE` (and, through OpenZeppelin, `CANCELLER_ROLE`) to
  the Governance Safe;
- gives `CANCELLER_ROLE` to `PAUSER_ADDRESS`, the Pauser Safe. There is no
  separate canceller variable: the same address names the Pauser Safe here
  and in the handover, and `TIMELOCK_CANCELLER` is refused. On a Phase-1
  mainnet the script requires `PAUSER_ADDRESS` and `TIMELOCK_PROPOSER` to
  be deployed contracts and to differ, and on every chain it refuses a
  `TIMELOCK_PROPOSER` that differs from `EMERGENCY_REVOKER_ADDRESS` (one
  Governance Safe);
- opens execution to anyone by default (`TIMELOCK_EXECUTOR` unset);
- defaults to a 48h restart wait and a 7-day standard wait
  (`TIMELOCK_MIN_DELAY`, `TIMELOCK_STANDARD_DELAY`), each also its
  permanent floor: either can be raised later through the Timelock but
  never lowered below its deploy-time value, and the standard wait never
  above 30 days. Every chain that is not a known testnet (the Phase-1
  mainnets and BNB Chain alike) refuses a restart wait under 48h, and a
  production chain refuses a standard wait under 7 days.

### 2–4. Hand the Diamond and the cross-chain contracts to governance

Steps 2 to 4 are one script, `Handover.s.sol`. (#936 retired the older
`GrantOpsRoles` + `TransferAdminToTimelock` pair that used to be steps 2
and 3: they split the roles differently and did not know the D1 topology.)

`ADMIN_ADDRESS`, `EMERGENCY_REVOKER_ADDRESS` (the Governance Safe) and
`PAUSER_ADDRESS` (the Pauser Safe) come from the settings file, and
`ADMIN_PRIVATE_KEY` from `contracts/.env`. `CCIP_TOKEN_ADMIN_REGISTRY` is
optional and rotates the VPFI CCT admin.

```bash
bash script/with-env.sh --network mainnet '
CHAIN_SLUG=<chain-slug> CCIP_TOKEN_ADMIN_REGISTRY=<registry> \
forge script script/Handover.s.sol \
  --rpc-url "$BASE_RPC_URL" --broadcast
'
```

Before broadcasting, the script refuses a stale `DEFAULT_ADMIN_ADDRESS`,
requires the two Safes, the admin EOA and the Timelock to be distinct,
and requires the Timelock to grant `CANCELLER_ROLE` to `PAUSER_ADDRESS` and
`PROPOSER_ROLE` to `EMERGENCY_REVOKER_ADDRESS` (otherwise the Timelock was
deployed under different settings). Then, as
the admin EOA:

1. Grants `DEFAULT_ADMIN_ROLE` to the Timelock (first, so a later failure
   leaves the admin able to recover).
2. Grants `EMERGENCY_REVOKER_ROLE` to the Governance Safe. Nothing else
   holds it: it is never granted at init.
3. Grants `ADMIN_ROLE`, `UNPAUSER_ROLE`, `KYC_ADMIN_ROLE`,
   `RISK_ADMIN_ROLE` and `VAULT_ADMIN_ROLE` to the
   Timelock.
4. Grants `PAUSER_ROLE` to the Pauser Safe.
4b. Grants `KEEPER_ROLE` and `WATCHER_ROLE` to the bot keys named by
   `KEEPER_ADDRESS` and `WATCHER_ADDRESS` (#669). Both variables are
   required; the zero address leaves that role unheld on purpose, to be
   granted later by a Timelock proposal. `NOTIF_BILLER_ROLE` is left
   unheld, because nothing bills a notification: leave
   `NOTIF_BILLER_ADDRESS` unset or zero. To start billing, set
   `HandoverPlan.NOTIFICATIONS_BILLED` to true in a reviewed change; on a
   network already handed over, grant the role by a Timelock proposal
   too. A bot key may not be the admin, either Safe,
   the Timelock or the Diamond.
5. Transfers ERC-173 Diamond ownership to the Timelock. Ownership can
   only move to an address that already holds the role root (#906), which
   step 1 arranged.
6. Renounces the three bot roles, `PAUSER_ROLE`, the six delayed roles
   and, last, `DEFAULT_ADMIN_ROLE` from the admin EOA. The admin key ends
   the run holding **no** Diamond role. Before #669 the three bot roles
   stayed on it "until the per-bot keys are set up", a step nothing ever
   ran, so the deploy key kept the keeper and billing powers for good.
7. Proposes the Timelock as owner (`transferOwnership`, the first leg of
   Ownable2Step) on every cross-chain contract recorded for the chain:
   `ccipMessenger`, `vpfiTokenPool`, `vpfiPoolRateGovernor`,
   `rewardMessenger`, `vpfiMirror`, `buybackRemittanceReceiver`,
   `rewardRemittanceReceiver`, `vpfiReturnSender`, `vpfiReturnReceiver`.
   Missing keys are skipped, so the same script runs on canonical and
   mirror chains. With `CCIP_TOKEN_ADMIN_REGISTRY` set it also proposes
   the Timelock as the VPFI CCT administrator.

The cross-chain contracts' guardian (the Pauser Safe) is set earlier, by
`ConfigureCcip`, while the admin EOA still owns them. Since #937 that
includes the canonical `vpfiToken` on Base; if the admin no longer owns a
reused token, `ConfigureCcip` says so and the token's owner sets it.

After this the Diamond is fully Timelock-controlled. Any further admin
action is Governance-Safe-proposed, waits the required wait (7 days for
anything but a restart), and can be cancelled by either Safe during it.

The Diamond's `diamondCut` function is not in its public list of functions,
and no change can replace or remove it. That is on purpose: whatever a later
change of code gets wrong, the way to repair it stays. A repaired cut
function is added under a new name. To read where it points, ask
`facetAddress` for its selector.

### 5. Safe-schedule `acceptOwnership()` on each 2-step contract

After steps 2–4, each cross-chain Ownable2Step contract (and `VPFIToken` on canonical) has the Timelock
listed as *pending* owner. Ownership doesn't transfer until the new
owner calls `acceptOwnership()`. Since the Timelock IS the new owner,
someone must schedule that call through the Timelock.

For each 2-step target, from the Governance Safe UI:

1. Compose a Safe tx calling `TimelockController.schedule(target,
   value=0, data=acceptOwnership(), predecessor=0, salt=<unique>,
   delay=<the required wait>)`. `acceptOwnership()` is not a restart, so
   this is the standard wait (7 days) unless the Pauser Safe approved the
   operation as urgent.
2. Confirm + execute (the Safe threshold). This queues the call.
3. Wait out that delay.
4. Compose a second Safe tx calling `TimelockController.execute(target,
   value=0, data=acceptOwnership(), predecessor=0, salt=<same>)`.
5. Confirm + execute. The Timelock now calls `acceptOwnership()` and
   becomes the sole owner.

Repeat for every 2-step target on the chain. These can be batched into
a single Safe multi-send to avoid N separate signing ceremonies.

**And the CCT administrator, which is NOT an `acceptOwnership()` call.** Where
`CCIP_TOKEN_ADMIN_REGISTRY` is configured, `Handover.s.sol` also runs
`transferAdminRole` on the CCIP `TokenAdminRegistry` for VPFI — a two-step
transfer on a different contract, with a different accept function. Schedule and
execute it the same way, with the registry as the target:

```
TimelockController.schedule(
  target = <CCIP TokenAdminRegistry>,
  data   = acceptAdminRole(<vpfiToken>),
  ... same predecessor / salt / required wait (the standard wait) as above)
```

Miss this and step 6's administrator readback fails with no step in this runbook
able to fix it — the deployer stays administrator and can still call `setPool` on
the live VPFI token. It batches into the same multi-send as the ownership
acceptances.

**But read the handover's own output first — this leg is CONDITIONAL.**
`_transferCctAdmin` returns false and SKIPS when the signing EOA is not the
token's current administrator, which is a supported path (CCT registration may
have been done by a separate token owner). It prints `SKIP CCT admin transfer`
with the current administrator and the signing key. In that case there is no
pending transfer to accept and scheduling `acceptAdminRole` REVERTS — so confirm
`getTokenConfig(vpfiToken).pendingAdministrator == timelock` before scheduling.
If it is not pending, the CURRENT administrator must run `transferAdminRole`
first; that is a step outside this ceremony and it blocks step 6 until it is
done. Do not read the skip as "not applicable" — the administrator is still an
EOA either way.

**The ORDINARY ownership legs are conditional the same way — the round-6 warning
above was scoped only to the CCT admin leg, and it is not the only skip.**
`_transferCrossChainOwnership` follows the identical supported skip path:
when the signing EOA is not a target's current `owner()` it prints
`SKIP ownership transfer` and creates NO pending transfer (`Handover.s.sol`, the
`currentOwner != signer` branch). Step 5 then instructs the operator to schedule
`acceptOwnership()` for every target; on any skipped target that call REVERTS,
and — worse than the CCT case, which only stalls step 6 — a target still owned by
another key is left OUTSIDE governance with no recovery step documented here. So
before scheduling each ownership acceptance, require the LIVE readback —
`Ownable2Step(target).pendingOwner() == timelock`, or for the pool, whose pending
owner is private, `OwnershipTransferRequested(_, timelock)` outstanding under the
same log rule as step 6. The handover script's output is corroborating evidence
and **not** a substitute: both OpenZeppelin's and Chainlink's `transferOwnership`
REPLACE an outstanding proposal rather than rejecting it, so a successful run
recorded an hour ago says nothing about who is pending now. A stale "yes" here
schedules a Timelock action that reverts after its delay and stalls the
handover. Where it is not
pending, the current owner must run `transferOwnership` first, exactly as for the
CCT leg. Schedule an acceptance only for targets that are actually pending to the
timelock.

### 6. Readback verification

Per chain, confirm:

```solidity
// Diamond
IERC173(diamond).owner()                        == timelock
ac.hasRole(DEFAULT_ADMIN_ROLE, timelock)        == true
ac.hasRole(DEFAULT_ADMIN_ROLE, deployerEOA)     == false
ac.hasRole(PAUSER_ROLE, pauserSafe)             == true
ac.hasRole(PAUSER_ROLE, deployerEOA)            == false
ac.hasRole(EMERGENCY_REVOKER_ROLE, governanceSafe) == true
ac.hasRole(DEFAULT_ADMIN_ROLE, governanceSafe)  == false   // D1: the Safe holds no root
ac.hasRole(EMERGENCY_REVOKER_ROLE, deployerEOA) == false

// Timelock (#938)
timelock.hasRole(CANCELLER_ROLE, pauserSafe)    == true    // independent veto
timelock.hasRole(DEFAULT_ADMIN_ROLE, deployerEOA) == false  // self-administered
timelock.MIN_DELAY_FLOOR()                      >= 172800  // any non-testnet chain
timelock.STANDARD_DELAY_FLOOR()                 >= 604800  // production: every non-restart op
timelock.standardDelay()                        >= 604800
timelock.hasRole(URGENT_APPROVER_ROLE, pauserSafe) == false // at launch (TIMELOCK_URGENT_APPROVER off); true only after a Timelock grant

// VPFIToken (canonical only)
Ownable2Step(vpfiToken).owner()                 == timelock
Ownable2Step(vpfiToken).pendingOwner()          == address(0)
GuardianPausable(vpfiToken).guardian()          == pauserSafe   // #937

// EVERY cross-chain target `Handover.s.sol` transfers — not only the
// GuardianPausable ones. `_transferCrossChainOwnership` covers: ccipMessenger,
// vpfiTokenPool, vpfiPoolRateGovernor, rewardMessenger, vpfiMirror,
// buybackRemittanceReceiver, rewardRemittanceReceiver, vpfiReturnSender,
// vpfiReturnReceiver.
Ownable2Step(target).owner()                    == timelock
Ownable2Step(target).pendingOwner()             == address(0)

// EXCEPT vpfiTokenPool. Eight of the nine are OpenZeppelin
// `Ownable2StepUpgradeable` and expose `pendingOwner()`. The pool is
// CHAINLINK's `Ownable2Step` (via `Ownable2StepMsgSender`), where
// `s_pendingOwner` is PRIVATE and the only external surface is `owner()`,
// `transferOwnership()` and `acceptOwnership()` — so the call above REVERTS
// on it, and an operator who hits that revert either stalls or skips the
// pending-takeover check entirely. Establish it from the log instead:
//   the LAST OwnershipTransferRequested(from, to) on the pool
//   must be followed by OwnershipTransferred(from, to) with the SAME `to`
//   and no later Requested event outstanding.
// Both events are emitted by that base, so this is decidable from the chain.
//
// ONE terminal exception: `to == address(0)` is how an outstanding pool
// handover is CANCELLED. Chainlink's `_transferOwnership` rejects only
// `to == msg.sender`, so zero is stored and a Requested event is emitted —
// and no Transferred can ever follow it, because address(0) cannot call
// `acceptOwnership()`. A last Requested naming zero, together with
// `owner() == timelock`, is therefore a SAFE cleared state, not an
// unfinished one. Requiring a matching Transferred for every request would
// make a correctly cancelled transfer unpassable.

// guardian() on every one of them except `vpfiTokenPool`, which has none.
// `VpfiPoolRateGovernor` has a guardian but no pause: the guardian may close
// one token lane at once, and only the owner may open it or set its limits.
GuardianRole(target).guardian()                 == guardian

// The CCT ADMINISTRATOR, where CCIP_TOKEN_ADMIN_REGISTRY is configured. This is
// a SEPARATE two-step transfer from any of the above — `transferAdminRole` is
// leg one and the Timelock `acceptAdminRole`s later — and no Ownable readback
// touches it. Skip the accept and the deployer can still call `setPool`; leave a
// stale pending and that address can accept afterwards and replace the live VPFI
// pool, including after `D*`.
registry.getTokenConfig(vpfiToken).administrator        == timelock
registry.getTokenConfig(vpfiToken).pendingAdministrator == address(0)
```

**The `pendingOwner()` lines are not decoration.** `Ownable2Step` completes a
transfer in two steps and only the second clears the pending address, so
`owner() == timelock` holds perfectly well while some other key is still able to
call `acceptOwnership()`. Checking the owner alone accepts a handover that has
not finished.

**Run the live gate rather than reading these one by one** (#944):

```bash
bash contracts/script/deploy-mainnet.sh <chain-slug> --phase handover-gate
# testnets: deploy-testnet.sh, same phase
```

`script/HandoverGate.s.sol` is read-only (no key, no broadcast) and checks
every line above against the chain, plus what a list of `hasRole` reads
cannot see. The Diamond's access control is not enumerable, so asking "does
the admin still hold X?" never finds a THIRD key holding it. The gate
instead rebuilds the complete holder set of every role, on the Diamond and
on the Timelock, from the `RoleGranted` / `RoleRevoked` events since the
artifact's `deployBlock`, confirms each holder with `hasRole`, and fails on
any holder the plan does not name. It refuses an incomplete log range: the
range must contain each contract's construction (the Diamond's owner set
from the zero address, the Timelock's delay set from zero), because a first
root grant alone proves nothing (the handover's own grant to the Timelock is
one), and every (role, account) pair the events name must agree with
`hasRole` in both directions. It also checks every role's admin is the
root, the Chainlink pool's pending owner by the log rule above, a readable
`guardian()` equal to the Pauser Safe on every `GuardianPausable` target,
and the CCT administrator. A contract the chain must carry but
`addresses.json` lacks, an unset `CCIP_TOKEN_ADMIN_REGISTRY`, or a missing
VPFI token fails on production chains and is reported as not checked on
testnets. The plan it checks against is
`script/lib/HandoverPlan.sol`, the same file `Handover.s.sol` reads, so the
ceremony and the gate cannot drift apart.

It replaces `DeployerZeroRolesTest` as the exit gate. That test builds its
own throwaway Diamond and never reads the chain, so it passed whatever the
chain held; it stays as a unit check of the model, not as evidence about a
deployment.

### 6.1 Phase 7 oracle + DEX redundancy bring-up (added 2026-04-25)

After the per-chain handover lands but BEFORE the first user loan
settles, the deployer (under the Timelock + Safe path) must wire
the Phase 7 admin surface. Skipping any of these leaves either
liquidations (Phase 7a) or oracle pricing (Phase 7b) operating in a
degraded single-source / single-venue posture.

**Phase 7a — swap-adapter chain** (`AdminFacet`):

```solidity
// Register all three production swap adapters in priority order.
// A diamond with zero adapters reverts every triggerLiquidation /
// triggerDefault call, so this MUST land before any loan settles.
diamond.addSwapAdapter(zeroExAdapter);    // slot 0
diamond.addSwapAdapter(oneInchAdapter);   // slot 1
diamond.addSwapAdapter(uniV3Adapter);     // slot 2
```

**Phase 7b.1 — multi-venue liquidity** (`AdminFacet`):

```solidity
// In addition to the existing setUniswapV3Factory call, register
// V3-fork DEX V3 and V3-fork DEX V3 factories per the chain matrix
// in OraclePolicy.md. Setting any to zero disables that leg.
diamond.setPancakeswapV3Factory(panV3FactoryThisChain);
diamond.setSushiswapV3Factory(sushiV3FactoryThisChain);
```

**Phase 7b.2 — secondary price-oracle quorum** (`OracleAdminFacet`):

```solidity
// Wire at least 2 of the 3 secondary oracles so the Soft 2-of-N
// quorum delivers actual cross-provider redundancy. With < 2
// configured the check degrades gracefully to Chainlink-only.
diamond.setTellorOracle(tellorOnThisChain);
diamond.setApi3ServerV1(api3ServerOnThisChain);
diamond.setDIAOracleV2(diaOnThisChain);
// Defaults are 5% deviation and 1h staleness; tighten if desired.
diamond.setSecondaryOracleMaxDeviationBps(500);
diamond.setSecondaryOracleMaxStaleness(3600);
```

**Readback verification (per chain):**

```solidity
AdminFacet(diamond).getSwapAdapters().length            >= 1
AdminFacet(diamond).getPancakeswapV3Factory()           // non-zero where deployed
AdminFacet(diamond).getSushiswapV3Factory()             // non-zero where deployed
OracleAdminFacet(diamond).getTellorOracle()             // expected address
OracleAdminFacet(diamond).getApi3ServerV1()             // expected address
OracleAdminFacet(diamond).getDIAOracleV2()              // expected address
OracleAdminFacet(diamond).getSecondaryOracleMaxDeviationBps() // 500 default
OracleAdminFacet(diamond).getSecondaryOracleMaxStaleness()    // 3600 default
```

A future `test/OraclePolicyReadback.t.sol` should encode all of these
as fork-CI gates. Until then, use the deploy script's verification
log as the artifact.

### 6.2 Replacing an aggregator adapter

`ZeroExAggregatorAdapter` and `OneInchAggregatorAdapter` each approve and
call one fixed contract (Deployment Runbook, "Aggregator adapter
construction"). They have no owner, no settings and nothing to rotate. A
new 0x Settler release needs no action: the AllowanceHolder the adapter
calls passes each sale on to the Settler its quote names.

**When it is needed.** Only when a venue moves the contract itself: 0x
moves its AllowanceHolder, or 1inch ships a new router. Then every quote
names a target the adapter refuses, each attempt on that route reverts
`SwapTargetNotAllowed(<target>)`, and `LibSwap.swapWithFailover` sells
through the next adapter. Nothing is lost and nothing needs a pause; the
route is dead until it is replaced.

1. **Confirm.** Run `contracts/script/check-aggregator-targets.mjs`. It
   names the address the live quote asks for. Confirm that address in the
   venue's own published documentation before anything else: this contract
   will be approved for sale proceeds' input, so a quote alone is not
   enough.
2. **Deploy** a new adapter with the confirmed address. Anyone may deploy
   it; it does nothing until the Diamond registers it.
3. **Schedule** on the Diamond, through the Timelock,
   `AdminFacet.addSwapAdapter(<new>)` and
   `AdminFacet.removeSwapAdapter(<old>)`, then wait the required wait and
   execute. This is the same wait the old per-adapter list needed.
   To take the old route out of use sooner, disable it with
   `AdminFacet.setSwapAdapterDisabled(<old>, true)`.
4. **Verify.** Run the check again: exit 0.

### 6.3 Internal-liquidation match path bring-up (added 2026-05-15)

The internal-match path (B.2 from
`docs/internal/PendingTasks-2026-05-14.md`) ships dormant on
every fresh deploy. To enable per chain after audit sign-off:

| Step | Action | Why |
|---|---|---|
| 1 | Confirm `getInternalMatchConfigBundle()` returns `(false, 150, false)` post-deploy — defaults landed. | Sanity check that the new selectors are cut into the diamond and the storage slots zero-resolve to library defaults. |
| 2 | Confirm `getTierLiquidationLtvBps()` returns `(7500, 8000, 8500)` post-deploy. | Per-tier liquidation thresholds replaced the retired per-asset `liqThresholdBps` in PR2; verify the defaults stuck. |
| 3 | Ensure keeper-bot deploy (`vaipakam-keeper-bot`) is live on this chain with the `internalMatcher` detector running. | The kill-switch alone enables the path; without a bot, no matches fire. |
| 4 | Governance Safe schedules `timelock.schedule(diamond, 0, setInternalMatchEnabled(true), 0, salt, <the standard wait>)`. | Same delayed flow as every other tunable post-handover. |
| 5 | Once that wait has passed: Safe executes. `InternalMatchEnabledSet(true)` event emits. | Bots' next tick picks it up and starts matching eligible pairs. `apps/keeper`'s own matcher picks it up only while that keeper is running on its machine and armed (`KEEPER_ENABLED`; see [`KeeperMachine.md`](KeeperMachine.md) §5). The separate `vaipakam-keeper-bot` deployment from step 3 does not depend on it; if neither is running, enablement produces no matches at all and step 6 will read as a failed rollout rather than a stopped bot. |
| 6 | Monitor `InternalMatchExecuted` event volume + matcher wallet balances for one week. | Validate the match rate is non-zero. |
| 7 | Optional follow-up: tune the incentive via `timelock.schedule(setInternalMatchConfig(incentive))`. | Only after a week of baseline data. Stay inside the `[0,300]` incentive cap. |

**What stays the same after enablement**: a match happens only when somebody
names the loans in `triggerInternalMatchLiquidation`. Liquidation, default and
claim keep their own routes and never look for a match; a matcher bot tries the
match first and then the loan's normal route.

**Tunable knobs added in PR2 + PR3** (all ADMIN_ROLE, timelock-gated post-handover):

| Setter | Range | Default |
|---|---|---|
| `setTierLiquidationLtvBps(t1, t2, t3)` | `[6500, 8000]` / `[7500, 8500]` / `[8000, 8800]`; `t1 ≤ t2 ≤ t3` enforced | 7500 / 8000 / 8500 |
| `setInternalMatchEnabled(bool)` | — | `false` |
| `setInternalMatchConfig(incentiveBps)` | `[0, 300]` | 150 |

## Day-to-day operations after handover

### Routine admin action (e.g. tweak a risk param)

1. Governance Safe proposes `timelock.schedule(target=diamond, ...,
   data=encoded call, delay=<the required wait>)` (the standard wait for
   any parameter change).
2. Threshold signs + executes. Tx is now queued.
3. The wait elapses (off-chain monitoring emits alerts on all queued txs).
4. Governance Safe proposes `timelock.execute(target=diamond, ...)`.
5. Threshold signs + executes. The Diamond call fires.

Users observe every queued admin action via the `CallScheduled` and
`CallExecuted` events on the Timelock contract. A public subgraph /
dashboard surfacing these is recommended but not strictly required.

#### Fee changes: rises wait, and no open loan is re-priced (#957, #4525)

The rule, the setters and their bounds are in
`AdminConfigurableKnobsAndSwitches.md`, "When a fee change applies".
Operationally:

- A rise is announced when the Timelock executes the call and applies 30
  days later by itself. Nothing has to be sent on the date.
- A cut applies when the call executes. Send it the ordinary way, never
  by the urgent route.
- To withdraw an announced rise, set the figure that is in force again,
  or any lower one.
- Every loan records its fees when it opens. A change affects only loans
  opened after it applies, so do not expect settlement revenue on open
  loans to move. A sale of the lender's side can lower a loan's figures
  to the ones in force; nothing raises them.
- There is no migration or sweep to bring a new rate to open loans, and
  none should be attempted.
- What counts is when the *accept transaction executes*, not when the
  offer was signed. A signed offer carries the most the opening fee may
  be, so a rise can make a standing signed offer unfillable.

### Changing the sequencer feed (Base, Arbitrum, OP Mainnet)

The price guard's `SequencerFeed` setting changes by `proposeChange`, then
`executeChange` once the delay is over. It may be changed at any time, also
during an outage or its recovery hour: the change first takes the outgoing
feed's rounds into the platform's own outage record, so an outage that feed
knows of keeps its place in late fees, in ends of grace and in the wait
before prices are used.

1. Just before `executeChange`, call `record()` on the guard's
   `SEQUENCER_RECORD()` until it returns `changed = false`. Anyone may call it.
2. Call `executeChange`, within 14 days of the end of the delay; later the
   change has lapsed and has to be proposed again. It is refused with `FeedRoundsNotRecorded` while
   rounds of the outgoing feed are still not taken in; call `record()` again,
   then retry. A feed that cannot be read holds nothing up.

### Contract change → public keeper-bot sync (Phase 9.A)

Whenever a contract change touches a selector the public reference
keeper bot reads (`MetricsFacet.getActiveLoansCount /
getActiveLoansPaginated`, `RiskFacet.calculateHealthFactor /
triggerLiquidation`, `LoanFacet.getLoanDetails`), the
`vaipakam-keeper-bot` sibling repo's checked-in ABIs need to be
regenerated to match. **This is part of the same PR as the
contract change** — shipping a contract update without the
corresponding bot ABI sync leaves the public keeper bot reverting
in production with opaque "function selector not found" failures.

```bash
# In this monorepo, after `forge build` is clean:
KEEPER_BOT_DIR=../../vaipakam-keeper-bot \
  bash contracts/script/exportAbis.sh

# In the keeper-bot repo:
cd ../../vaipakam-keeper-bot
git diff src/abis/      # review the change
npm run typecheck       # confirm bot still builds
git commit -am 'Sync ABIs with vaipakam@<commit>'
git push
```

The script writes `src/abis/_source.json` with the monorepo's
commit hash + UTC timestamp at export, so an auditor reviewing a
released bot version can correlate it to a specific contracts
state. CI in the keeper-bot repo runs the `abi-shape` job on
every PR; well-formed JSONs land green, hand-edited / pretty-
table outputs fail loud.

Full protocol behind this surface is documented in
[`CLAUDE.md`](../../CLAUDE.md) → "Keeper-bot ABI sync" and
`docs/ReleaseNotes/ReleaseNotes-2026-04-25.md` → Phase 9.A "Sync mechanism".

### Incident response — pause

Guardian Safe directly calls `pause()` on the relevant contract:

- `AdminFacet.pause()` on the Diamond — halts every `whenNotPaused`
  Diamond entry point.
- `CcipMessenger.pause()` / `VaipakamRewardMessenger.pause()` /
  `RewardRemittanceReceiver.pause()` / `BuybackRemittanceReceiver.pause()` /
  `VpfiReturnSender.pause()` / `VpfiReturnReceiver.pause()` /
  `VPFIMirrorToken.pause()` — halts send and receive legs on every
  cross-chain contract carrying `GuardianPausable`.

When only one network or one purpose is the problem, close just that:
"Shutting one network off" below.

No schedule / delay — the call lands inside one block. Pause event
emitted on-chain; off-chain alerting should trigger a broader
incident-response runbook.

### Launch — the first unpause (#945)

A production Diamond is born paused and the deploy leaves it paused. Its
first unpause is a Timelock operation like any later one (owner decision
2026-10-23): the hot admin key never runs a live production Diamond, not
even for the gap between the deploy and the handover.

1. Finish the deploy phases, then `handover` and `handover-gate`. The
   `contracts` phase has already deployed the LaunchGate, a stateless
   contract at a deterministic address that the launch operation calls.
   The gate creates two companions in the same deployment:
   `LaunchCrossChainChecks` reads the VPFI pool and CCIP lane checks, and
   `LaunchPriceChecks` reads the price feed, swap route, WETH quote route,
   feed registry and confidence read reach checks (the gate alone would
   exceed the contract size limit, #2975, #4451). Their addresses are
   `crossChainChecks()` and `priceChecks()` on the gate, and the gate's
   address commits to both companions' code too.
   `handover-gate` also prints the Diamond's **role epoch**, a count of
   every change to its role table, and the Timelock's **executed-call
   count**, both read in the state where it proved every role's holders;
   the wrapper records the two together (`handover-gate.proof`) for the
   launch phase and the verify report.
2. Run `deploy-mainnet.sh <slug> --phase launch`. It reads the launch
   requirements off the chain and refuses unless every one is met, the
   Timelock holds `UNPAUSER_ROLE` and owns the Diamond, the admin key holds
   no Diamond role at all, and the role epoch and the Timelock's call count
   are still the ones `handover-gate` proved (if any role changed hands, or
   the Timelock executed any call, since, re-run `handover-gate`). It
   broadcasts nothing. The requirements:
   - a treasury (`getTreasury()`, the current vault code's `TREASURY`, non-zero);
   - a sanctions oracle that answers `isSanctioned` and `listedByOwnList`;
   - the declared WETH, an 18-decimal token contract, which the Diamond's
     own oracle prices from the ETH reference feed right now;
   - two enabled swap adapters that answer `adapterName()`, at least one of
     which sells without a quote from an outside service
     (`IOnChainVenue.sellsWithoutOutsideQuote`), so one venue can be stopped
     and sales still run; a testnet needs one enabled adapter of any kind;
   - VPFI routed through the declared pool, governed by the Diamond's
     owner: the chain's CCIP `TokenAdminRegistry`
     (`CCIP_TOKEN_ADMIN_REGISTRY`) must map the VPFI token the Diamond
     records to the artifact's `vpfiTokenPool`; the registry's VPFI
     administrator (with no transfer pending), the pool's owner and the
     rate governor's owner (with no transfer pending) must all be the
     Diamond's owner, the Timelock; and the pool's rate-limit admin must be
     the artifact's `vpfiPoolRateGovernor`, which administers that pool.
     The gate re-reads all of this at execution, so an operation queued in
     the same delay cannot re-point the route's authority and still launch.
     A CCIP pool keeps its pending owner private, so a pool transfer started
     and not yet accepted is not visible to the gate; the handover gate
     reads it from the pool's events;
   - exactly the declared CCIP lanes on that pool (`CCIP_LANE_CHAIN_IDS`,
     resolved per chain as the ccip-wire phase does): none missing and
     none extra, each with inbound and outbound rate limits enabled and
     inside the `VpfiPoolRateGovernor` bounds, and each reaching exactly
     its declared peer: the remote chain's VPFI token (`vpfiToken` on Base,
     `vpfiMirror` on a mirror) and that chain's `vpfiTokenPool` as the one
     and only remote pool. A supported selector says nothing about where its
     messages go: a lane whose remote pool was removed fails every inbound
     transfer, and one pointing at the wrong token sends the wrong asset.
     The peers come from each remote chain's artifact, through the same
     helper the ccip-wire phase wires them with. On a mirror chain the VPFI
     token's own mint and burn authority (`tokenPool()`) must be that same
     routed pool, and the token must be owned by the Diamond's owner with no
     transfer pending: whoever that slot names can mint mirror VPFI;
   - a quote-asset (PAA) list naming an asset besides WETH that the
     Diamond prices now (#2747). The
     liquidity-tier search never quotes WETH against itself, so without
     another quote WETH resolves to tier 0 whatever its depth: the most
     conservative liquidation threshold on every WETH-collateral loan, no
     discounted liquidation, and no new WETH-collateral loan once
     depth-tiered LTV is on. The `configure` phase writes the list from
     `<CHAIN>_PAA_QUOTE_ASSETS` (the chain's canonical stablecoin), and the
     setter never accepts a list without such a quote. The tier search
     skips a quote it cannot price, so the check asks the Diamond's own
     quote test (`isLiquidityQuoteUsable`): a stablecoin with a peg
     reference but no asset price feed is NOT MET. Whether that pool is
     deep enough for a higher tier is measured per loan, not here;
   - the Diamond pricing through the declared feed registry (#2880): the
     artifact's `feedRegistry`, the chain's `VaipakamFeedRegistry`, whose
     owner and veto the handover gate proved. The registry must file a quote
     under both keys the oracle asks it under (the primary denominator and
     the ETH one), or every lookup under that key misses. How many feeds it
     holds is printed, not required: WETH prices without it, and the feed
     service fills it under the registry's own delay;
   - on the canonical reward chain AND on every reward mirror, the
     fee-linked reward cap armed before any loan can open (#3360):
     `setGovernorCommitArmedFromDay` has set the first armed reward day,
     `setInteractionLaunchTimestamp` has started the reward clock, and today
     is that day or later. Without it the first loans earn under the older
     per-ETH cap, which self-loans between one person's wallets can profit
     from. The setter takes only a future day, so arm it on Base at least one
     reward day before the launch. A mirror does not call the setter: it
     takes the day from the first Base broadcast that carries it, so a
     mirror launches only after that broadcast has landed (#3360 part B).
     An Unconfigured or Detached Diamond runs no reward days and reads as
     not applicable.

   The launch checks the chain against these DECLARED values rather than
   against itself: a check that only read the configuration back would
   pass a lane set missing a destination, a stale pool, or any address
   stored as WETH. A deployment with no VPFI token and no declared pool or
   lane (`--skip-vpfi`, testnets) has both CCIP checks met as not
   applicable, and the step says so.

   **Not among the checks: per-asset risk parameters.** They are optional
   tightenings (#2696): an asset with none set still backs liquid loans,
   bounded by the health-factor floor and, with depth-tiered LTV on, by its
   tier cap. There is no declared asset list for a check to read intended
   values against, so a Diamond can pass every check with no per-asset
   ceiling set anywhere. The step prints this as `[NOT A CHECK]`. Where
   governance wants an asset tighter than that, it sets the ceiling through
   a Timelock proposal (`updateRiskParams` works while the Diamond is
   paused) before scheduling the launch.
3. It prints the Timelock `scheduleBatch(...)` call. The operation is ONE
   call, `diamond.launch(epoch, gate, gateCall)`, where `gateCall` is
   `LaunchGate.assertReady(diamond, declared, handover)`. The governance
   Safe proposes it. `declared` carries the registry, the VPFI pool, its
   rate governor, each lane with its remote pool and token, and the WETH;
   `handover` carries the admin key, the Diamond owner (the Timelock), the
   proven role epoch and the number of calls the Timelock had executed
   when `handover-gate` proved the topology (the proposal refuses to be
   printed once that number has moved).
   The step prints each one. Before signing, check that the gate address
   printed is the one the launch phase reports, that the registry is the
   chain's CCIP `TokenAdminRegistry`, that the lanes are the full
   production topology for this chain, that the WETH is the chain's
   bridged WETH9 according to its official bridge registry (never the
   wrapped native token where the gas coin is not ETH; the step declares the
   reviewed `wrappedEth` of `contracts/deployments/network-gas.json`, and
   nothing on-chain records which token it is, so this look stays), that the admin key is the
   deploy-time admin address, and that the role epoch is the one
   `handover-gate` printed. The gate refuses any value other than the ones
   signed. The salt is fixed per chain and Diamond, so a re-run finds the
   same operation and prints its state (not scheduled, pending, ready,
   done).
4. After the delay, anyone sends the printed `executeBatch(...)` call. The
   Diamond itself calls the gate, which reads all seven requirements again
   inside that transaction, then checks that the Diamond's owner is still
   the one signed, that the admin key still holds no Diamond role, that
   the role epoch has not moved, and that the Timelock has executed no other
   call since `handover-gate` proved the topology. The Diamond unpauses only when the gate
   returns, and refuses a gate call that is not `assertReady` for itself.
   If a requirement stopped holding during the delay (an adapter was
   removed, the oracle was cleared), the execution reverts with
   `LaunchNotReady(label, state, detail)`; if ownership moved, with
   `OwnerMoved(expected, live)`; if the admin key was given a role back,
   with `DeployKeyHoldsRole(key, role)`; if any role was granted, revoked
   or renounced (for example an operation queued in the same delay that
   gives an administrator role to a new account), with
   `RoleEpochMoved(expected, live)`; if the Timelock executed any other call
   in between, with `TimelockActedDuringDelay(expected, live)`. Every case
   leaves the Diamond paused.
   Fix a readiness or ownership failure and execute the same operation
   again. A moved role epoch cannot come back: re-run `handover-gate` to
   prove the new holders, then the launch phase for a fresh proposal.
   **The launch must be the Timelock's next call.** Everything the launch
   depends on is governed by the Timelock: the Diamond's configuration,
   roles and facets, and (the checks require it) the VPFI pool, its rate
   governor, the registry's VPFI administration and a mirror's token. Not
   every effect of a governance call can be read back at execution (a CCIP
   pool's pending owner is private, an upgraded rate governor keeps its old
   getters' answers), so instead of re-reading each one, the launch refuses
   if the Timelock completed any other call after `handover-gate` proved
   the topology, even a harmless one. The count is the one the gate
   proved, not one read when the proposal is printed: a call executed in
   between (a pool `transferOwnership` queued before the gate ran, say) is
   one the gate's event scan never saw, so the proposal refuses until the
   gate runs again. Execute every other queued operation first, or cancel
   it, then run `handover-gate` and the launch phase; if one executes
   during the delay, do both again for a fresh proposal. The count only
   moves when a call completes, so the Timelock also refuses to start a
   call while another of its calls is still executing (`NestedExecution`):
   an operation whose effect runs the ready launch from inside itself (a
   rate-governor upgrade whose initializer calls `executeBatch`, say) is
   refused whole, rather than launching before its own call is counted. What changes
   without the Timelock is bound separately: the pause by the epoch below,
   and the role table (a holder renouncing, the emergency revoker) by the
   role epoch.
   The role epoch covers the Diamond's roles. The Timelock's own role set
   is not in it, because no change to that set removes the delay: the
   delay can only be changed by a Timelock operation, and never below its
   floor.
5. The epoch in the call is the pause library's transition count
   when the proposal was printed. Every pause, auto-pause and unpause moves
   it. If the Guardian pauses or the watcher auto-pauses during the delay,
   the execution reverts with `PauseEpochMoved(expected, live)`, so a launch
   decided before an incident never clears the incident's pause. That
   operation can never execute; once the incident is closed, re-run the
   launch phase for a fresh proposal at the new epoch.
6. Re-run the launch phase. It reads the launch from the Diamond itself:
   the pause library records who first lifted the birth pause, and when,
   once and never again, and which launch gate the first unpause went
   through (none for a plain `unpause`). On production that must be the
   Timelock, through a launch gate; if anyone else first unpaused it, or the
   Timelock ran an operation that only unpauses, no readiness check vouched
   for the Diamond going live, so the phase refuses, and that is an incident
   to investigate, not a launch. The recorded gate must also be this
   checkout's LaunchGate (its deterministic address): any contract can answer
   `assertReady` (a permissive fallback does), so a gate this run did not
   build vouches for nothing it can verify, and production refuses it, naming
   the recorded address. Verify that gate's code, or re-run from the checkout
   that built it. A testnet names a foreign gate instead of refusing. After
   the launch the phase still reads every readiness check: one that is
   `NOT MET` now is reported beside the launch record (restore it through
   governance) rather than hidden, and a testnet Diamond first unpaused
   outside a launch gate counts as launched only while every answered check
   is met, paused now or not. Later pauses never move the record, so they
   cannot make a launched Diamond look unlaunched.
7. The launch step reads that record before anything else, paused or not.
   Once it exists, a re-run during a later incident pause reports "first
   unpaused by <Timelock>, and PAUSED now" and prints no proposal: the
   launch step never offers a second unpause. The deploy scripts repeat
   that line, so a launched Diamond under an incident pause is never
   reported as live. Lift an incident pause through "Incident response —
   unpause" below.

The Pauser Safe can cancel the queued launch like any other operation.

### Incident response — unpause

Print the operation with `POST_HANDOVER=1 bash
contracts/script/pause-all-chains.sh --unpause-calldata` (each chain's RPC
must be set). It reads the pause in force on every contract and writes one
operation that names them all, with the wait the Timelock asks for: the
restart wait (48h) when only the Diamond is paused, the standard wait when a
cross-chain contract is in it, unless the Pauser Safe approves the operation
as urgent first. It writes nothing when a pause can't be read.

Queue it once the pause is in place. If any of those contracts is unpaused
and paused again before it runs, it reverts (`PauseEpochMoved`,
`PauseCountMoved`): cancel it and print a new one. The Diamond's unpause is
also refused while the platform has never been launched (`NotLaunched`; the
named test networks excepted), so the first unpause is always the launch
step's.

Recovery cannot race the incident team. A surgical fix (facet upgrade,
parameter change) waits the standard wait, or 48h once the Pauser Safe
has approved that exact operation as urgent; then unpause.

### Shutting one network off

Use this when one network can't be trusted: its nodes, its sequencer or our
contracts on it. A call sent to that network may never land, and what it sends
is what can't be believed, so **the network is closed on every other network**,
with two calls on each. Both are the Pauser Safe's, with no wait:

| Call | What it stops |
| --- | --- |
| `CcipMessenger.closeLane(<chain id>)` | every message and token to and from that network |
| `VpfiPoolRateGovernor.closeLane(<ccip selector>)` | VPFI moved to and from it by the token pool, which does not pass through the messenger |

Everything else on those networks goes on, with one exception to handle by
hand: **the daily reward figures.** Base sends them to every network in one
call (`RewardBroadcastFacet.broadcastGlobal`), and that call is refused while
one of its networks is closed. Send the day to each other network on its own
(`broadcastGlobalTo`, open to anyone who pays the message fee) until the lane
is open again. Nothing is lost meanwhile. A send to a closed network is
refused by name before a token or a fee is taken. A delivery from it is kept
by CCIP as failed, and anyone can run it again once the lane is open.

1. Print the calls: `bash contracts/script/close-network.sh <slug>`. It lists
   both calls for every other network of the same kind (main or test) and
   sends nothing. Sign them, one Safe per network.
2. Confirm: `bash contracts/script/close-network.sh <slug> --check`. It fails
   while one is still open or could not be read, and prints the count of each
   closing. Keep those counts. A mirror's pool has a lane to Base only, so for
   another mirror there is no token lane there to close; the check says so.
3. If the network can still be reached, pause it as well
   (`pause-all-chains.sh`). That comes second, because it may not work.

**One purpose on every network** is closed with
`CcipMessenger.closeChannel(<channel id>)`, also the Pauser Safe's: reward
reports, reward budget, buyback or VPFI returns, each on its own. Close it on
each network where it must stop.

**Opening is the Timelock's**, with the standard wait, and each call names the
closing it ends:

- `CcipMessenger.openLane(<chain id>, <count>)`
- `VpfiPoolRateGovernor.openLane(<selector>, <count>, <outbound limit>, <inbound limit>)`
- `CcipMessenger.openChannel(<channel id>, <count>)`

If the Pauser Safe closes it once more while the opening waits, the opening
reverts (`ClosingCountMoved`): cancel it and queue a new one with the new
count. Closing something already closed is therefore a way to say "not yet".
Settings (selector, messenger, peer, handler) don't open a closed lane, nor
does running the wiring step again, and the governor refuses new limits for a
closed token lane (`TokenLaneClosed`). Two things about the token lane when the
pool itself changes: a lane taken out of the pool can't be opened; take its
closing off the list with
`VpfiPoolRateGovernor.dropLane(<selector>, <count>)`. And a lane added to the
pool again (`applyChainUpdates`, the Timelock's) starts with the limits named
in that call, not through the governor: if it must stay shut, close it again
right after. After the opening, run the failed
deliveries again in CCIP. Include the failed tier messages: the contract counts
those lanes as served and does not send them again, so without this step that
network keeps the old fee tiers.

The launch check reads a closed token lane as a difference, so a network with
one is not reported as ready.

### Rotating a Safe signer

Handled by the Safe's internal Modules / Owners page. No Vaipakam-side
ceremony needed — the Safe retains its address; only its signer set
changes.

### Rotating the Guardian

1. Governance Safe schedules `timelock.schedule(target=diamond, ...,
   data=grantRole(PAUSER_ROLE, newGuardian))`.
2. Wait the required wait (the standard wait). Execute. New Guardian now
   holds `PAUSER_ROLE`.
3. For each cross-chain contract: schedule `timelock.schedule(target=contract,
   ..., data=setGuardian(newGuardian))`. Wait the standard wait. Execute.
4. Hand over the Timelock veto and the urgent approval: schedule
   `timelock.schedule(target=timelock, ..., data=grantRole(CANCELLER_ROLE,
   newGuardian))` and `timelock.schedule(target=timelock, ...,
   data=grantRole(URGENT_APPROVER_ROLE, newGuardian))` (the second only
   when the urgent route is on, i.e. the old Guardian holds the role; at
   launch it does not). The Timelock
   administers itself, so these too wait the standard wait.
5. Before revoking, the old Guardian withdraws any approval it left
   unused (`withdrawUrgentApproval(id)`), so none is outstanding. Then the
   Governance Safe schedules `timelock.schedule(target=diamond, ...,
   data=revokeRole(PAUSER_ROLE, oldGuardian))`,
   `timelock.schedule(target=timelock, ..., data=revokeRole(URGENT_APPROVER_ROLE,
   oldGuardian))` and `timelock.schedule(target=timelock, ...,
   data=revokeRole(CANCELLER_ROLE, oldGuardian))`. Wait the standard wait.
   Execute. Revoking `URGENT_APPROVER_ROLE` voids every approval the old
   Guardian gave, and granting it back later does not revive them. Queue the `CANCELLER_ROLE` revoke as
   its own single-call `schedule`, never inside a `scheduleBatch`: only the
   single-call form is protected from being cancelled by the canceller it
   removes.

Order matters — install the new Guardian before revoking the old, so
the pause surface and the veto are never unmanned. If the old Guardian is
compromised, strip its `PAUSER_ROLE` at once with `emergencyRevokeRole`
from the Governance Safe instead of waiting for step 5; its Timelock
`CANCELLER_ROLE` and `URGENT_APPROVER_ROLE` can only be removed through
the Timelock, so queue both revokes at once; until the urgent-approver
revoke runs, any approval it gives still lets a proposer queue that one
operation at 48h, which the veto can cancel. Queue
`revokeRole(CANCELLER_ROLE, oldGuardian)` as a single-call `schedule` at once:
the Timelock refuses to let the canceller being removed cancel that operation
(a proposer or another canceller still can), so the compromised canceller
cannot block its own removal. In the meantime the worst
it can do is cancel other queued operations, which are queued again once the
removal has run.

Then, after the pause role is revoked and the canceller role's removal has
run, queue one operation that lifts every pause that has no entry meeting
the rule ([`IncidentRunbook.md`](IncidentRunbook.md) §3.8, recorded in
[`AssetPauseLog.md`](AssetPauseLog.md)). The canceller removal is its own
single-call `schedule`, and the lift waits behind it, so a pause the
compromised key placed can last two delays. Two conditions make that hold:

- The canceller removal is queued alone, as the exact 68-byte single call
  `revokeRole(CANCELLER_ROLE, key)`. The Timelock refuses to let the
  canceller being removed cancel only that exact call
  (`CancellerRemovalNotCancellable`); a batch, or the same call encoded
  with padding, stays cancellable by the thief.
- The compromised key holds no `PROPOSER_ROLE`. A proposer is a canceller
  in its own right and could cancel its own removal as proposer. The
  handover gate refuses a Pauser Safe that is also the governance Safe, and
  its holder check names any proposer other than the governance Safe.

The same rule cuts the other way, and it is a deliberate trade. If the
Governance Safe (the proposer) is the one compromised, the canceller cannot
veto a queued removal of itself. It keeps its veto over everything else until
that removal executes, so an operation the attacker queues alongside the
removal (even one chained behind it as a predecessor) is still cancellable
during the first delay. Only an operation queued after the removal has run is
beyond the veto, and that one waits a full second delay (at least the
standard wait again, unless it is a restart or an urgent fix). The Pauser Safe must therefore actually cancel whatever the
attacker queues in the first window; if it does nothing, those operations run
after one delay, exactly as they would with no canceller at all. Treat
any queued `revokeRole(CANCELLER_ROLE, …)` the incident team did not plan as an
incident.

### Changing the governance wallet (planned)

What the old wallet still has waiting ends with its role: an operation
counts only under the grant of `PROPOSER_ROLE` it was queued under. Also a
change waiting in the registry, the withdrawal limit settings, the vault code
beacon or the position tokens ends when THEIR owner changes; the owner is the
Timelock, so a change of the wallet in front of it leaves those alone. Order:

1. Queue and run `grantRole(PROPOSER_ROLE, <new>)` and
   `grantRole(CANCELLER_ROLE, <new>)` on the Timelock from the old wallet.
2. From the new wallet, queue again everything that is still wanted, with a
   new salt (the old id stays used until it is cancelled).
3. Cancel from the old wallet what the new one queued again, and what is not
   wanted any more.
4. Queue and run `revokeRole(PROPOSER_ROLE, <old>)` and the revoke of its
   `CANCELLER_ROLE`. Anything it left is void from then on, also if it is
   granted the role again; `getPendingProposals` marks such an entry and
   anyone may remove it from the list with `clearVoid(id)`.

The Timelock refuses to lose its last proposer (`LastRoleHolder`), so step 4
can't come before step 1.

If the wallet is compromised, the order is different. The Pauser Safe vetoes
every operation the wallet queues that the team did not plan, each one before
its wait ends. The replacement is granted `PROPOSER_ROLE` and
`CANCELLER_ROLE`, and the old wallet loses both, in ONE `scheduleBatch`, so
there is no moment with both or with neither. A proposer can cancel any
waiting operation, its own removal included; until the removal runs, the veto
is what keeps every other operation from running. So a network never has only
one key with a veto.

### Native coin sent with `execute`

Send exactly the value the operation names. The Timelock keeps anything above
it, and only a queued operation can take it out again.

### Bumping the Terms of Service

The Terms rule lives in `LegalFacet` (#3734). Each network keeps a
LATEST version (with its content hash) and a MINIMUM version. A wallet
may take on a new position when it accepted a version that came into
force, numbered from the minimum to the latest; anything that reduces
or ends a position is never asked. A fresh network has no version in
force, which leaves every wallet current. Whenever the canonical ToS
text changes (`docs/Terms/TermsOfService.md` is the source of truth;
since #1998 `apps/www` RENDERS the text from a frozen byte-copy of it
and serves every published version at a pinned route `/terms/v<N>` —
there is no hand-mirrored transcription to keep in sync), governance
publishes it on-chain as one of two kinds of change:

- **Small change** — `publishTos(version, hash)`. The new version is
  the latest at once; the minimum does not move, so nobody loses
  standing and the app shows only an optional notice. The latest may
  sit at most `MAX_TOS_WINDOW` (16) versions above the minimum; past
  that `publishTos` reverts `TosVersionWindowTooWide`, and the minimum
  must be raised first with `announceTosMinimum`.
- **Material change** — `announceTos(version, hash, effectiveAt)`, or
  `announceTosMinimum(effectiveAt)` to raise the minimum to the version
  that is already latest. The notice is at least `MIN_TOS_NOTICE`
  (seven days; the first version on a network may take effect at once).
  Until `effectiveAt` standing is unchanged and the app shows each
  wallet the date; a wallet may accept the announced version early to
  carry over with no gap. `withdrawTosAnnouncement()` cancels it before
  then (a withdrawn new version's number stays spent).

Only one announcement is open at a time, and every new version number
must exceed every number used before.

1. Edit the canonical text in `docs/Terms/TermsOfService.md`, then
   publish it as the NEW version in `apps/www`: copy the file
   byte-for-byte to `apps/www/src/pages/terms/v<N>.md` (N = the new
   version number) and add the matching entry — version, effective
   date, keccak256 of those bytes — to
   `apps/www/src/pages/terms/versions.ts`. **Never edit a published
   `v<M>.md` or its registry entry** — old versions stay frozen at
   their pinned routes because acceptances were recorded against
   them. The page picks the new file up automatically. Two separate
   guards enforce this, and they catch DIFFERENT things: the
   `check-terms-canonical-hash` guard (in `apps/www`'s typecheck,
   which CI runs for `docs/Terms/` changes too) fails the build when
   the frozen copy, the registry hash, and the canonical document do
   not all agree *within one tree* — but an edit that rewrites a
   published archive AND its registered hash together still agrees
   with itself, so cross-commit immutability is enforced by the
   "Published Terms archives are unchanged from the base" step
   inside CI's REQUIRED `workspaces` job, which diffs the PR against
   its base and rejects any change to a `v<M>.md` that exists there.
   A local typecheck alone therefore CANNOT confirm an archive edit
   is legal; only the base diff can, and it will refuse it.
2. The content hash for `publishTos` / `announceTos` is the same value the site
   publishes: each `/terms/v<N>` page displays its "canonical source
   fingerprint" — keccak256 over the exact bytes of the version's
   frozen Markdown, which are the bytes the page renders — and the
   guard script recomputes it on every typecheck. Adopt that
   derivation in the proposal (record it there so the hash can be
   independently re-derived from the text it covers); with it, users
   and auditors can compare the fingerprint the site publishes
   against the hash the acceptance gate shows from chain. Note the
   gate itself only ECHOES the on-chain hash (`useTosAcceptance`
   reads and re-submits it; it derives nothing) — the cross-check
   from text to hash lives in the guard script and in anyone
   re-deriving the fingerprint, not in the app.
3. **Deploy the updated `apps/www` FIRST** and verify `/terms/v<N>`
   serves the new text (and that its displayed fingerprint equals
   the hash the proposal will commit). Order matters because the
   frontend only echoes the on-chain hash, so activating the hash
   before the text is live would open a window where users record
   acceptance of terms the public site does not yet show — with
   versioned hosting that window fails SAFE rather than silently: the
   acceptance gate links the version-pinned route for the version it
   read from chain, so a not-yet-published version renders an honest
   "not published here" explainer telling the user not to accept
   text they cannot read, instead of someone else's text. The
   reverse interval (page live, the change not yet executed) is
   also harmless now: `/terms` already shows the new text, but the
   gate's pinned link still resolves to the exact old version its
   hash pins — the user reads what they record.
4. Governance Safe schedules the change through the timelock:
   `timelock.schedule(target=diamond, data=publishTos(newVersion,
   newHash), delay=<the required wait>)` (the standard wait) for a small change, or
   `data=announceTos(newVersion, newHash, effectiveAt)` for a material
   one. Pick `effectiveAt` so it is still at least seven days after
   the timelock EXECUTES, not after it is scheduled, or the call
   reverts `TosNoticeTooShort`. (The wait also gives step 3's
   deploy time to be verified live before the hash goes on-chain.)
5. Wait out the delay. Execute. A small change emits `TosPublished(version,
   hash, minVersion, at)`; a material one emits `TosAnnounced(version,
   hash, effectiveAt, minVersion, newVersion)` and later
   `TosVersionInForce(...)` when its time comes (the first transaction
   that reads the Terms after `effectiveAt` settles it). Wallets may
   accept the announced version from the moment it is announced.
6. Existing positions are never closed by a Terms change. From the
   minimum's move, a wallet that has not accepted the new minimum
   takes on no new position (its offers and automatic lending stop
   filling); repaying, claiming and withdrawing stay open.

On a fresh network step 1 ships with no on-chain action until the
first version is published; that first `publishTos` or `announceTos`
is the moment the rule starts asking wallets on that network.

**At a fresh deploy (Terms start again at version 1).** A fresh Diamond starts with no
Terms in force, and its first version is version 1, published in the fresh-deploy window
while the Diamond is still paused. The order is fixed:

1. Deploy `apps/www` from the commit whose registry publishes version 1 (through the
   package `deploy` script, never a bare `wrangler deploy`). Then open `/terms/v1` on
   the live site and confirm two things: it serves the version 1 text, and its
   displayed fingerprint equals the hash `apps/www/src/pages/terms/versions.ts`
   records for version 1. Do not go on while either one differs.
2. Only then run the plan's Terms step (guide 5.3): `publishTos(1, <that hash>)`
   from the admin key, before the governance handover.
3. Read it back. `getCurrentTos()` must return exactly `1` and the same hash. The
   plan's read-back line refuses anything else. A mismatch means the chain records a
   hash the site does not show, so stop and treat it as a failed deploy step. Do not
   launch until it is fixed.

`deploy-plan.mjs` refuses a `terms.version` the registry does not publish, so the
desired file and the site cannot name different versions. The order above ensures
the site serves the version before the chain asks anyone to accept it.

### Enabling progressive risk access (#671)

The progressive-risk gate (per-vault tiers + per-pair illiquid consent +
optional strict mode) ships **off** behind `riskAccessGateEnabled`
(`ConfigFacet`), default `false` — a fresh deployment behaves exactly as
before. It is NOT part of the retail launch; this section applies only
when a deployment deliberately turns it on. Two anchors back it:
`currentRiskTermsVersion` (a numeric counter, the freshness anchor for
contract-written tier/consent stamps) and `currentRiskTermsHash` (an
**unguessable secret**, the anchor every signed grant binds — see
[`AcceptAckFreshnessAnchorDesign.md`](../DesignsAndPlans/AcceptAckFreshnessAnchorDesign.md)).
Both start at zero.

**Hard precondition — reveal a real anchor BEFORE enabling the gate.**
While `currentRiskTermsHash == 0`, the acceptance-ack anchor would bind
the guessable zero value. Enabling the gate before the first reveal
therefore ships no freshness guarantee. Always run the commit–reveal first.
(The relayed `*BySig` grants this note also used to cover were removed
in #3238; every risk-access change is now a direct call by the vault.)

The anchor is published via a two-step commit–reveal split across two
roles ON PURPOSE: the hiding commit goes through the slow/timelock
authority so its queued calldata never exposes the future secret, and the
reveal-and-activate runs through the **off-timelock** `PAUSER_ROLE` (which
`Handover.s.sol` deliberately does NOT move to the Timelock) so the secret is
never parked in a public timelock queue. Steps:

1. **Mint a fresh random secret** `termsAnchor` (32 bytes) per
   diamond/chain — NEVER the public ToS / risk-terms document hash (a
   published hash is pre-stampable), and NEVER reuse one secret across
   chains (revealing on chain A leaks it for a still-pending chain B; the
   ledger is single-use per diamond). Keep it secret until step 4.
2. **Schedule op A via the Timelock (`ADMIN_ROLE`): BATCH
   `setRiskAccessUnlockCooldown(seconds)` + `commitRiskTermsBump(
   keccak256(abi.encode(termsAnchor)))` into one operation.** Batching makes
   the cooldown go live the instant the commit executes — before any reveal —
   so the first opt-ups can't arm at cooldown 0 (the direct opt-up setters
   stamp each `unlockAt` from whatever cooldown is current and never pick up a
   later value). Set the cooldown **≥ the Timelock delay** (see step 5). The
   commitment is the only call tied to the future anchor and reveals nothing.
   Skip the cooldown call only if you want immediate opt-ups AND accept the
   step-5 window. **If you supersede this commit** (the anchor leaked or was
   wrong), explicitly `cancel` the old Timelock operation — the facet
   overwrites `pendingRiskTermsCommitment` only when the NEW commit executes,
   so an un-cancelled old one can execute later and clobber it (stalling the
   reveal, or letting the `PAUSER` reveal an obsolete anchor).
3. Wait out the required wait (the standard wait), then **execute op A.** Verify on-chain BEFORE revealing:
   `getRiskAccessUnlockCooldown()` == your value, AND
   `getPendingRiskTermsCommitment() == keccak256(abi.encode(termsAnchor))`
   (the live pending commitment is yours, not a superseded one).
4. **Reveal.** The `PAUSER_ROLE` guardian calls
   `revealRiskTermsBump(termsAnchor)` directly (no Timelock delay — the reveal
   IS the activation, atomic). It bumps `currentRiskTermsVersion` to 1 and
   sets `currentRiskTermsHash`. The secret is exposed only in this tx's brief
   mempool window. **Verify `currentRiskTermsHash != 0`** before proceeding.
5. **Only AFTER the reveal is confirmed on-chain, schedule and (after its required wait)
   execute op B: `setRiskAccessGateEnabled(true)`.** Scheduling the gate flip
   *after* the reveal is deliberate: a flip pre-scheduled alongside op A
   carries **no on-chain dependency on the reveal**, so once its delay elapses
   it can be executed first (especially with a permissionless Timelock
   executor) — turning the gate on while `currentRiskTermsHash` is still 0,
   which binds the accept ack to the guessable zero. The cost of scheduling-after is the gate's own
   delay (the standard wait) following the reveal: during it the anchor is public and users
   can arm opt-ups, which is exactly why step 2 sets the cooldown **≥ this
   delay** — any window-armed opt-up stays locked until the gate is live.
   (Advanced optimisation: to remove the window you MAY pre-schedule op B with
   op A, but ONLY if your Timelock executor is trusted / non-permissionless,
   so you can guarantee op B is executed after step 4 and never before.)

**Changing the risk terms later** repeats op A's `commitRiskTermsBump` + the
`revealRiskTermsBump` (steps 2–4; the cooldown and gate flip are one-time
enablement steps you skip) with a fresh secret:
each reveal bumps the version, and every held tier / per-pair consent /
mid-tier ack whose anchor is now stale **re-locks at read time** with zero
per-user writes — users re-affirm against the new terms to regain access.
Each anchor is single-use for the protocol's lifetime, so rolling A→B→A
can never revive a stale grant. Publish the human-readable terms document
+ its (separate, public) hash off-chain for users to review.

**Disabling** is `setRiskAccessGateEnabled(false)` — a ratchet-down that
makes the gate a no-op again without touching any per-vault state.

### Rotating the Timelock itself

Deploy a fresh Timelock with `DeployTimelock.s.sol` (Governance Safe as
proposer, `PAUSER_ADDRESS` as canceller). From the current Governance Safe:

1. Schedule `diamond.transferAdmin(newTimelock)` through the old
   Timelock. It grants every role in `grantableRoles()` to the new
   Timelock (the role root first), moves ERC-173 ownership, and then
   revokes those roles from the old Timelock, in one transaction. Do NOT
   hand-assemble this as separate `transferOwnership` / `revokeRole`
   calls: ownership can only move to a holder of the role root, and the
   owner's root can never be revoked (#906), so the order is fixed and
   `transferAdmin` is the one call that gets it right.
   `transferAdmin` revokes only from the caller, so the Pauser Safe, the
   bot keys and the Governance Safe's emergency revoker keep what they
   hold. It does also GRANT the new Timelock `PAUSER_ROLE`,
   `WATCHER_ROLE`, `NOTIF_BILLER_ROLE` and `KEEPER_ROLE`, which the old
   one never held; once it has executed, schedule `revokeRole` of those
   four through the NEW Timelock so it holds only the delayed roles.
2. For each Ownable2Step target (VPFIToken + every cross-chain contract):
   schedule `transferOwnership(newTimelock)` through the old Timelock.
3. Wait the standard wait. Execute all.
4. From the Safe, schedule `newTimelock.schedule(acceptOwnership())`
   against every 2-step contract. Wait the new Timelock's standard wait.
   Execute.
5. Update `.timelock` in `deployments/<chain>/addresses.json`.

## Winding down a network (#3858)

The design is
[`NetworkWindDownDesign.md`](../DesignsAndPlans/NetworkWindDownDesign.md);
this section is its order of steps with the signer and the readback for each.
A network is **Open**, **Closing** or **Closed**. Closing is the chain's own
fact (the closing switch). Closed is recorded in the network's
`addresses.json` as `"networkState": "closed"` and reaches every consumer
through the deployment bundle.

**Two rules hold throughout.** A main network that has opened to users is
never taken off `contracts/deployments/.active-chains`: removing it would
hide the network from the app while owners still hold balances there.
And nothing is moved, ended early or swept on a user's behalf; withdrawing,
claiming, cancelling an offer and taking capital out of a slot stay available
with no end date.

> **The closing switch is `LegalFacet.setNetworkClosing`** (#3864); the check
> reads `getNetworkClosing`. A Diamond deployed before the switch does not
> route it: the daily launch check reports such a network as
> `open: closing switch not routed`, steps 2 to 4 cannot be run on it, and a
> record set to closed fails the check by name.

### Step 1: decision and announcement

- **Who:** the owner, recorded in the decision log.
- **What:** the network, the reason, the switch date, and the notice. A
  planned wind-down gives at least 30 days' notice; the owner confirms the
  period. An incident has no notice: the switch is the notice.
- **Readback:** the announcement names the date new positions stop. It
  states facts and dates only, never that a balance is at risk, and never
  points a user to another network or product.

### Step 2: the switch

- **Who:** governance, through the timelock (`setNetworkClosing(true)`), on the announced day (the
  routine admin action above). In an incident, the Pauser Safe.
- **Also at the switch:** nothing to disarm. While the switch is on, the
  keeper passes that open positions (the matcher and the
  auto-extension) stand down by themselves on that network, because every
  opening step refuses `NetworkClosing`; the passes that back a close-out
  step keep running. The app stops offering transfers of the platform token
  into the network.
- **Taking it back:** read `getNetworkClosingCount()` and queue
  `reopenNetworkIfClosingCount(<count>)` through the timelock (the standard
  wait). It reopens the network only if nobody has switched it to Closing
  since. A plain `setNetworkClosing(false)` names no closing, so it would
  also undo a later one; use it only when that is what is meant.
- **Readback:** the closing view reads on, and the next launch check prints
  `LAUNCH_CHECK_NETWORK=closing: open loans N, open offers M, earliest closed
  <day>|ok`. The earliest day is the latest grace end among the open loans,
  read through the loan clock. Publish it as an earliest day, never a
  promise; it reads `unknown` while any loan has no dated end (a loan in the
  fallback state has none).

### Step 3: Closing runs

Nothing a close-out reads is retired while a loan is open: price feeds and
the price guard's settings, swap adapters, the sanctions list, the keeper
passes behind each permissionless close-out step, the indexer, alerts and
the app. The daily check's summary carries the counts and the earliest day.
If a feed or a route will disappear for reasons outside the platform,
announce its date as soon as it is known.

### Step 4: the Closed test

Read from the chain, all three must hold:

1. the closing switch is on;
2. no loan is Active or in the fallback state (`getActiveLoansCount()` is 0;
   it counts both);
3. no close-out step is waiting on a price or a swap.

Open offers and Auto-lend capital left behind do **not** block Closed. A
single unclaimed fallback does, and has no dated end; the fallback's own
design decides that case.

### Step 5: rewards and the token lane

1. The reward budget for the last day with activity is delivered to the
   network and can be claimed there.
2. Governance removes the network from the expected sources at a day
   boundary, on the canonical network
   (`RewardAggregatorFacet.setExpectedSourceChainIds`); the removal runs its
   own release steps (#2963).
3. Only then does the token lane close inbound. Transfers out stay open for
   as long as the lane exists.

### Step 6: the platform's own balances

The treasury balance and the keeper wallet are returned
to the treasury wallet. The reserve is returned only after the last loan it
could have paid toward has ended and its claim has been paid or has lapsed
under the reserve's own rules. Each return is a governance transaction with
its amount stated in the proposal.

### Step 7: the closed record

- **Who:** a reviewed commit to `main`, made only after step 4 passes.
- **What:** add `"networkState": "closed"` to the network's
  `contracts/deployments/<slug>/addresses.json`, run
  `bash contracts/script/exportFrontendDeployments.sh` and the typechecks,
  and commit the record and the bundle together. The merge redeploys the
  indexer, keeper, agent and app; the indexer stops reading the chain and
  keeps its rows, the keeper drops the network from its set (it skips every
  network whose record reads `closed`), and the app serves the
  closed view from chain reads.
- **Readback:** the next launch check prints
  `LAUNCH_CHECK_NETWORK=closed: switch on, no open loans, exits routed|ok`.
  It fails by name if the switch is off, a loan is open, any of the
  withdraw, claim, cancel-offer or slot-withdraw paths is no longer routed,
  or the handover record does not prove ownership unchanged. Any of those is
  an alarm: positions would be open with no keeper behind them.

### Step 8: the list stays

The network's line stays on `.active-chains`. The launch check keeps running
the closed check every day.

### Reopening

Reverse order: set the record back to open first (a reviewed commit, so the
indexer and keeper run again), then governance switches closing off. The
notice rule of step 1 applies to a planned reopening.

## VPFI recycling — activation ceremony (M7)

One-time, cross-chain, and **partly irreversible**. Read the gates before
scheduling anything: the arming call cannot be undone, cannot be repeated, and
cannot be postponed once the day it names arrives.

Sourced from `docs/DesignsAndPlans/VpfiRecyclingCompletionPlan.md` §M7 and
verified against the contracts. Where the two disagreed, the contracts won.

**Order matters, and it is not the order the plan reads in.** Every keeper-side
prerequisite comes BEFORE the arming call. Arming is a one-shot write that names
a future day; if a role grant, a balance, or a lane limit turns out to be wrong
afterwards, governance cannot move `D*` and the affected mirrors' claims stay
halted until the setup is repaired. Nothing below the arm is recoverable by
re-arming, so nothing that can fail belongs after it.

### Gate A — backing separation (code complete; assert it per Diamond before arming)

Reward payouts must be bounded by funding **delivered for rewards**, not by the
Diamond's un-earmarked VPFI **balance**. Two of that balance's other claimants
are user collateral — a live swap-to-repay intent's `custodialCollateral`, and
liquidation `fallbackSnapshot` custody — so a payout drawing on the balance can
spend a borrower's collateral. This is a fund-safety gate, not an accounting one.

- **#1460 is closed and fixed.** `RewardClaimFacet` reverts
  `InteractionRewardBackingShort(payableFresh, backingRoom)` when a claim's fresh
  components will not fit the un-earmarked balance. It **reverts rather than
  truncating** on purpose: `backingRoom` rises when a remit lands, so truncating
  would delete value that was about to become payable.
- **The fund-safety half is #1566. Its code is complete on `main`.** The
  build-first programme landed it in three PRs: #2459, #2489 and #2521 (the
  last, vault-held fallback custody and swap-to-repay lots, merged
  2026-10-16). The grandfathered-custody census was retired on 2026-10-20,
  because every Diamond the programme runs on is a fresh deploy (O1 = A). The
  "RETIRED" note at the head of the census in
  `docs/DesignsAndPlans/Vpfi1566CanonicalDeliveredBoundDesign.md` gives the
  reasoning. **Do not arm a Diamond until the fix is DEPLOYED on it.** Issue
  closure is not an on-chain safeguard: the arming setter checks authorization,
  canonical role, one-shot state and the future day, and nothing about which
  implementation is routed. A merged fix on an un-refreshed Diamond leaves the
  vulnerable claim path live. Assert the deployment, per chain, the same way the
  other code-slice gates in this section are asserted.

  **Deployed code is necessary, not sufficient: the custody cutover must also
  have run on every chain whose reward role is active.** On a fresh Diamond,
  `rewardCustodyActivated()` reads **false** until the per-chain ceremony
  (`contracts/script/ActivateRewardCustody.s.sol`, design §5d) calls
  `activateRewardCustody`. The deploy only stamps the cutover record. Until
  activation, `fundRewardPool` reverts `RewardCustodyNotActivated`. Once the
  reward role is `Canonical` or `Mirror`, the delivered bound reads zero, so
  every fresh claim is unfundable. Arming such a chain makes the
  irreversible `D*` cutover over a pool nobody can fund.

  Before arming, read back on each chain whose role is `Canonical` or `Mirror`:
  - `getRewardRole()`;
  - `rewardCustodyActivated()` = true, with the ceremony record that
    activation leaves;
  - that the holder is bound: `rewardCustodyHolder()` returns a non-zero
    address with code, that address's `DIAMOND()` is this Diamond, and
    `rewardCustodyHolderConstructed(<that address>)` = true. The last view
    takes the holder as its argument. Called with no argument it reverts
    with no matching selector, which is not evidence that the holder is
    unbound.

  An `Unconfigured` single-chain deployment never runs the ceremony. Its column
  stays at Diamond custody by design.

  **And on the ACTIVE-MIRROR branch, deployment is not the gate — the per-day
  funding property is.** Step 5 forbids propagation while any reachable mirror
  lacks that property, and a mirror learns `D*` only through propagation. So
  arming on "the fix is deployed" can leave an operator armed, with `D*`
  immutable, and the ceremony's own prohibition blocking the only route to
  completing the cutover. Before arming an active-mirror mesh, establish the
  property — a claim against a day whose budget has not arrived cannot consume
  value belonging to anything else — not merely that #1566's implementation is
  routed. On the dark branch this does not apply: arming Base IS the cutover and
  there is nothing to propagate.

> **#1498 is not the card to check.** It reads `closed / completed` and was the
> original number for this work; #1555's `Closes #1498` fired when only the
> de-duplication half landed, and the fund-safety half was re-filed as #1566.
> The completion plan and `LibVpfiRecycle`'s natspec both name #1566 now. If you
> arrive at #1498 from an older document, its green label is an artifact of that
> mis-scoped close, not evidence.

### Gate B — arming preconditions

M1b live (absorption has a live feed) **AND** one of:

- reward claims are Base-only / dark on every mirror, **or**
- M3 (Phase B′) complete **AND** #1434 has made mirror settlement reachable.

The dark-mirror branch does not require #1434. Only the M3 branch carries the
settlement-reachability condition. Gate A constrains **both** branches.

### Step 1 — enable the fee entitlement (chain-side, before the scan)

**Prove two code slices are live on THIS Diamond first.** The setter does not
enforce them and will enable happily without them: the loan-side reward cap
(PR-5c) and the settlement sweep that honours the lender Full stamp (PR-6).

**PR-6 IS discharged (#1947 closed 2026-08-26, verified against the API
2026-09-01) — but no deploy assertion bears on whether THIS Diamond runs the
fixed bytecode.** That distinction is the whole of this step, and an earlier
revision collapsed it into "PR-6 is NOT discharged", which halts enablement
indefinitely over work that has landed.
The only deploy assertion touching this flag pins it OFF on a fresh deploy
(`DeployDiamondIntegrationTest.t.sol`); it observes no settlement path at all,
and the setter checks only the chain role. Treat the whole of this step as a
MANUAL readback. The test corpus does cover the source behaviour of the swept
paths (`VPFIDiscountFacetTest`, `SwapToRepayFacetTest`), but no test can show
that THIS Diamond routes that bytecode, and none covers the recovery paths or
refinance at all — so a green suite is not evidence for this step. The RECOVERY paths — time-based
default, liquidation, discounted liquidation, split and partial (FIVE, not the
six an earlier revision of this step named — the periodic-interest
auto-liquidation leg deducts a handling fee on swap PROCEEDS and charges no
lender yield fee at all, so there is nothing there for the bump to reduce) —
USED to take the ordinary cut from recovered lender interest without
consulting the stamp, and refinance USED to resolve the stamp against the
stored lender rather than the current holder. **Both are fixed** (#1947,
closed 2026-08-26, re-verified in the tree 2026-09-01): recovery resolves
through `LibLenderYieldFeeHost.resolve(..., ownerOf(lenderTokenId), ...)`
and `RefinanceFacet` resolves `settlingLender` from `ownerOf`.

**Partial liquidation is gone.** A liquidation that leaves the loan open is a
part sale the contract itself decides on; it holds the lender's part for the
lender position's holder.

**What this step still requires is unchanged, and it is not the card:**
confirm the DEPLOYED bytecode on THIS Diamond carries those fixes. A closed
card is evidence about the repository, never about a deployment. (The collateral prepay-SALE terminals were named here
in an earlier revision and are REMOVED: their treasury leg is an ADDITIVE
consideration item funded from the sale price — the lender receives principal
plus interest GROSS and the BORROWER's residual bears the fee — so there is no
lender discount to deliver and applying the bump would subsidise the borrower.) Frozen §F2
is "at every lender-yield settlement", and the recovery and refinance paths now
meet it — so the divergence that made this a hard precondition is CLOSED, not
merely narrowed. Enabling while it stood would have collected `C*` for a
discount a lender could lose depending on how their loan ended; that is the
historical reason this step exists, and it is why the readback above survives
the card's closure.
The frozen rule is `### F2 — Lender yield fee (frozen — rev 8)` in
`docs/DesignsAndPlans/VpfiAbsorptionDistributionFormulaRedesign.md` (read its two
IN-PLACE SUPERSESSION notes before acting on it: the F2 pseudocode keys the
discount on `loan.lender` and must be read as the current position-NFT holder,
and its C1 gate names PR-5c alone and must be read as also requiring #1947) — NOT
`TokenomicsTechSpec`, which has no §F2 of its own. **#1947 is CLOSED
(2026-08-26)** and #1383 was the repayment/early-close family; neither is an
open card, and an operator sent looking for open implementation work here will
not find any. What remains is the bytecode readback, which is a question about
this deployment. See also `TokenomicsTechSpec`'s lender-settlement section for the
discharge criterion.
Without the cap, a Full loan enters the uncapped reward path; without the sweep,
a user can pay `C*` for a discount settlement then ignores. This bites on partial
or stacked upgrades, where a Diamond can have M1b live and still be missing
either.

**Do NOT "read back the deploy assertions" for these** — an earlier revision of
this step said to, and there is nothing to read: the only deploy assertion
touching this flag pins it OFF on a fresh deploy and observes no settlement path.
Establish both by hand on the TARGET Diamond before scheduling anything:

- **PR-5c (loan-side reward cap) — this is NOT one facet.** The per-loan cap is
  STAMPED by `FeeEntitlementFacet` and ENFORCED through `LibInteractionRewards`,
  which is a library and is therefore inlined into **every** reward-counting
  facet — `RewardClaimFacet` and `RewardHorizonSweepFacet` among them. An old
  stamping facet leaves new loans unstamped; an old payout or sweep facet ignores
  the cap. Resolving one selector and reading the haircut knob proves neither.
  On a partial or stacked target, verify that the whole set was refreshed
  together (this is what `RefreshAllFacetsInPlace` exists for) rather than
  spot-checking a facet, and read the cap knob as well.
  Both refresh scripts run on a local fork only; a live network gets a fresh
  deploy, which installs the whole set (UpgradeSafety.md). There,
  `RefreshChangedFacetsInPlace` (#2576) satisfies the same check:
  it refreshes every facet whose executable code differs from the build, which
  is every facet the inlined library reached, and then verifies that every
  routed selector runs this tree's code.
- **PR-6, the ALREADY-LANDED family** — an upgrade that installs the #1947 fix
  says nothing about whether THIS Diamond ever received #1354/#1383. Loupe-resolve
  and compare `RepayFacet`, `RepayPeriodicFacet`, `PrecloseFacet`,
  `SwapToRepayFacet`, `SwapToRepayIntentFacet`, `IntentDispatchFacet`,
  `AutoLifecycleFacet`, `RefinanceFacet`, and the shared resolver host
  `VPFIDiscountFacet`. Skip this and Full can be enabled on a Diamond whose
  ordinary repayment and early-close settlements still ignore the purchased bump
  — the failure this step exists to prevent, on the paths it already calls done.
- **PR-6 / #1947, the family that was reopened and CLOSED again on
  2026-08-26** — confirm the DEPLOYED bytecode of
  `DefaultedFacet`, `RiskFacet`, `RiskSplitLiquidationFacet` and `RefinanceFacet`
  is the fixed version, the same way.

**ONE branch now, not two.** This step used to fork on whether #1947 was open:
with no fixed build for that family the readback could not pass, and the
escape was an explicit **superseding decision** against the frozen §F2. #1947
CLOSED on 2026-08-26, so a fixed build exists and neither the halt nor the
supersession applies — an operator reaching for the supersession route today
would be seeking a policy exception for work that is already done.

What remains is the readback itself, which was always the substantive half:
confirm the DEPLOYED bytecode of the named facets is the fixed version on THIS
Diamond. A closed card is evidence about the repository, never about a
particular deployment.

```
ConfigFacet.setFeeEntitlementEnabled(true)      # ADMIN_ROLE
```

Post-handover this is a Timelock action: Safe schedules, wait the delay, execute.

Before #3360, plain canonical originations skipped the stamp while this was
off, so enabling first was what kept new loans out of the unstamped class. Since
#3360 every token-loan origination stamps itself, on Base and (since #3360 part B) on mirrors, whether or not the
switch is on, so enabling is now only the decision to offer the Full tariff; it
no longer affects Step 2's scan.

### Step 2 — zero the unstamped reward-eligible canonical loans

On armed days the legacy cap retires and the loan-side cap deliberately skips an
**unstamped** loan, so any reward-eligible canonical loan still open and unstamped
at `D*` earns **uncapped**. Enumerate open reward-eligible canonical loans with
`openDays == 0`, resolve each, and read back **zero unresolved**.

**Since #3360 every token-loan origination stamps itself** (mirrors too since #3360 part B),
whatever the fee-entitlement switch says and whether or not anyone opted into
Full: the stamp is the loan-side cap's base, and a party that did not opt in is
charged nothing. Before #3360 a plain accept skipped the stamp while the switch
was off, which is why this step used to depend on enabling first (Step 1). So
the unstamped class on a canonical chain is now only loans opened under code
older than #3360. A fresh deploy has none. A refreshed Diamond can still carry
some, and the readback is still the gate.

**There is no backfill surface.** Stamping runs only at origination —
`chargeFullTariff` is `address(this)`-gated with `OfferAcceptFacet` its only
caller — and no admin or migration path stamps an existing loan. Existing
unstamped loans are resolved by **waiting for close**, or a voluntary close and
re-open. A true backfill needs a migration card that does not yet exist.

**Risk access wait (#3717, #3266).** The launch check "risk access wait set"
refuses a mainnet whose `getRiskAccessUnlockCooldown()` is under 48 hours
(`LibLaunchReadiness.MIN_LAUNCH_RISK_ACCESS_WAIT`), not only zero. `DeployDiamond` sets
48 hours on a mainnet (`RISK_ACCESS_UNLOCK_COOLDOWN_SEC` may only raise it),
ten minutes on a public testnet and none on a local chain; the setter refuses
a mainnet value under one hour.

**Mainnet arms before launch (#3360, owner decision 2026-11-10).** The
canonical chain's launch check ("the fee-linked reward cap is armed before any
loan") refuses the first unpause until `D*` is set, the reward clock runs, and
today is `D*` or later. `D*` can only name a future day, so start the reward
clock (`SetInteractionLaunch.s.sol`) and arm at least one full reward day
before the launch, and launch on day `D*`. Every prerequisite in this section
therefore lands before the launch, not after it. Mirror chains are held by the
same check (#3360 part B, owner decision 2026-11-11), because a mirror loan
carries the same loan-side cap: a mirror learns `D*` from Base's broadcast,
which needs Base unpaused, so Base launches first and each mirror launches
once that broadcast has landed on it and `D*` has arrived.

**Where a capped mirror reward goes.** A mirror claim draws from its day's
delivered batch only what it pays, so the part the loan-side cap or the
per-wallet daily cap trims stays in the batch with whatever nobody claimed.
Once the day's closure proof completes, a keeper returns the whole leftover
to the Base that sent it (`RepatriationFacet.returnClosedDayRemainder`,
`KEEPER_ROLE`, refused under the keeper pause; the keeper pays the transport
fee), and Base credits what arrives to its recycle bucket. No operator step is
needed for that return; the operator's acknowledged route
(`sendUntypedRemainderReturn`) stays available. The keeper pass that makes
this call ships disarmed, so until an owner arms it the leftover waits on the
mirror, held and accounted, not lost.

### Step 3 — complete EVERY keeper prerequisite (still before the arm)

**This step is the one arming checklist for the keeper's reward passes** (#2225).
Other documents name only the prerequisites their own reader needs:
IncidentRunbook §2b the remittance-specific ones, which it marks as not the
whole gate, and the keeper README's flag table each flag's own. Check this list,
not theirs, before setting any reward flag. When a prerequisite changes, change
it here.

**Which of these apply depends on which Gate B branch you took, and the split is
not cosmetic — items that do not apply must be SKIPPED, not performed anyway.** On the
**M3 / active-mirror** branch, all of it applies. On the **Base-only /
dark-mirror** branch, the commitment-report and recycled-ledger surfaces need not
exist on those chains at all — so 3a, 3b's mirror half, 3b-i, 3e and 3f are M3
items and are not preconditions there. Do not treat them as blocking on the dark
branch: requiring a clean commitment-report tail or a mesh-watcher tick over
ledgers that were never deployed makes the ceremony unreachable on a branch Gate
B explicitly permits. What still applies on the dark branch: `KEEPER_ROLE` on Base (3b's canonical
half) **and on every dark mirror the Worker still resolves** — `KEEPER_ENABLED`
runs the liquidity-confidence pass on each of them and submits the role-gated
`holdTier` (and records the permissionless confidence readings), so a dark mirror without the role has its tier holds
reverting; Base funding (3d) **and native gas on every dark mirror the Worker resolves**,
since the liquidity-confidence pass signs `holdTier`, `recordReading` and `callStep` there and an unfunded
signer leaves those writes failing; the RL-4 readback (3f-bis); and
`KEEPER_ENABLED` with its tail confirmation. **NOT 3c** — there is no Base→mirror
remittance to authorize — and **not** `REWARD_COMMIT_ENABLED` or
`REWARD_REMIT_ENABLED`, whose passes have no mirrors to serve.

**3a. Apply the keeper's private D1 migrations** — from the repo root:

```
pnpm --filter @vaipakam/keeper run migrate
```

The commitment-scan and remit-ack tables the reward passes read
(`keeper_commitment_scan`, `keeper_commitment_day`, `keeper_remit_ack_frontier`,
`keeper_remit_ack`) live in the keeper's private database, `vaipakam-keeper-db`,
since #2450. Its schema is `apps/keeper/migrations/`, and the keeper's own
`run deploy` is its one applier (`run migrate` applies it alone). Shared
migrations `0043` and `0044` first created these tables in `vaipakam-warm`;
indexer migration `0064` dropped those copies, so applying the shared schema
does not satisfy this step. The shared schema still has to be current, but the
indexer's deploy applies it.

The keeper checks this itself: every tick verifies that the private database
records every keeper migration its build carries, and declines, naming the
missing ones, until it does ([`KeeperMachine.md`](KeeperMachine.md) §4a). So
the readback needs positive evidence, not the absence of one error: one journal
cycle that reaches `[keeper] chains resolved: …`, with no `tick declined` line of
any kind before it. The host prints `chains resolved` only after both schema
checks have passed. A cycle that declines for any reason has not checked the
schema: an unreadable private database, a missing binding or a lease decline
each stop the tick before that line.

**3b. Grant `KEEPER_ROLE` to the keeper EOA on EVERY chain — every mirror AND
canonical Base.** `submitCommitmentBatch` is mirror-only (`_assertMirror`) and
role-gated, so granting on Base alone, or missing one mirror, leaves that
mirror's commitment pass reverting forever: its report never completes and the
remit gate stalls that chain's funding.

Base is not optional even though the commitment batch never runs there. Step 5
turns on the Worker-wide `KEEPER_ENABLED`, and the liquidity-confidence pass
iterates **every configured chain** and submits the `KEEPER_ROLE`-gated
`ConfigFacet.setKeeperTier`. Without the role on Base those risk-tier updates
revert, and loan-init LTV confidence can go stale during a degradation — a
failure with nothing to do with recycling, triggered by this ceremony.

**3b-i. Read back that the keeper can SEE every reward chain.** The Worker
builds its chain list from whatever RPC secrets and deployment artifacts
resolve, and **silently skips a chain whose RPC secret or deployment entry is
missing** — no error, no warning. A mirror absent from that list never submits
its armed-day commitment report, Base's remit gate waits on a report that will
never arrive, and that chain's claims stay unfunded with nothing anywhere
reporting a fault. Compare the keeper's resolved chain IDs against the **live on-chain
topology, not against your own inventory**. An "intended set" written down by
whoever maintains the deployment artifacts can be missing the same chain the
keeper is missing, and then the preflight passes while Base waits for a report
from a chain nobody has noticed is absent.

**Check CONTAINMENT, not equality, and check it in one direction only.** The
defect is a chain the keeper cannot see; an extra chain it can see is harmless.
Equality fails on correct configurations for two independent reasons — the two
getters cover different sets (`getExpectedSourceChainIds()` is the full
reward-chain list, the messenger's `getBroadcastDestinations()` holds **mirrors
only**, canonical filtered out), and the Worker binds both mainnet and testnet
RPC families, so a correctly configured keeper legitimately resolves chains
outside this Diamond's mesh.

So, against **this** Diamond's mesh:

- every id in `getExpectedSourceChainIds()` must be **present** in the keeper's
  resolved set;
- every id in `getBroadcastDestinations()` must be **present** there too;
- and each of those resolved endpoints must return a matching `eth_chainId`.

**Check that canonical Base is IN the expected-source list**, explicitly. Every
containment test above validates only ids already present, and the mirror-set
comparison looks at the mirror subset — so a list that OMITS Base passes all of
them while the mesh has no canonical member.

**Check every rotated mirror's clock requirement HERE, not in Step 5.** A mirror
with `rewardEraRotated == true` rejects the legacy V2 wire, so a clockless
propagation day cannot reach it — and Step 5 is after the one-shot arm has
already executed. If any destination has rotated, confirm now that a
clock-bearing pre-`D*` day exists for it.

**Check every mirror's Base-era binding here, not only at promotion.** If an
active mirror's `baseRewardDeployment` is unset or names an earlier Base Diamond,
the V3 ingress rejects the clock-bearing propagation broadcast with
`BroadcastEraUnauthenticated` — and on the initial ceremony that rejection
surfaces only AFTER Base has executed its one-shot arm. Read the binding back on
every mirror before the arm, not when a promotion goes wrong.

**And check both ends of every reward channel.** Matching chain ids, Diamond
addresses and lane limiter states all pass with a missing or stale messenger
peer: `setBroadcastDestinations` validates neither `remoteMessengerOf` nor the
channel peer. Read both directions of each pairing before the arm — a broadcast
that cannot authenticate is a `D*` that never lands.

**And compare the two getters to EACH OTHER, not only to the keeper.** A mirror
present in `getExpectedSourceChainIds()` but absent from
`getBroadcastDestinations()` passes both checks above as long as the keeper
resolves it — and then never receives `D*`, because `broadcastGlobal` enumerates
only the messenger's destination list. Base waits for a chain that was never
told. Require the expected-source mirrors and the broadcast destinations to
describe the same set before the arm.

A missing chain is the defect. **An extra one is not automatically harmless,
though — and that is a consequence of step 3g.** Both the remit and the
commitment-report passes iterate the FULL `getChainConfigs(env)` result, so
turning the Worker-wide flags on for THIS ceremony also starts fund-moving and
reporting passes against every other resolved mesh, testnet included. Either
scope the Worker to one mesh for the ceremony, or run the same role, remitter,
balance, migration and lane checks against every mesh the flags will reach. Do
not read "extra chains are fine" as "extra chains can be ignored".

**And the chain ID is not enough to identify the right Diamond.** A deployment
artifact pointing at an OBSOLETE Diamond on the correct chain passes every check
above: the id is in both live lists, the keeper reports it, and the RPC agrees.
The keeper then reads the old Diamond, whose `armedFromDay` stays zero, and
submits nothing while Base waits for the live mirror. Compare the artifact's
Diamond ADDRESS per chain against the address governance actually administers.

All of this BEFORE the arm.

**3c. Authorize the Base remittance signer — a SEPARATE authorization, and easy
to miss.** *(M3 / active-mirror branch ONLY — on the dark branch skip 3c
entirely, and see 3g for which flags apply there: the reward passes perform
Base→mirror remittance, mirror commitment reporting and acknowledgements, none of
which exist on the dark branch.)* `remitRewardBudget` is `onlyCanonical onlyRemitter`, and
`_checkRemitter` admits only an `ADMIN_ROLE` holder or the address stored as
`rewardRemittanceKeeper`. A least-privilege keeper EOA is neither by default, and
the mirror-side `KEEPER_ROLE` grants of 3b do **not** cover it:

```
RewardRemittanceFacet.setRewardRemittanceKeeper(<keeper EOA>)   # ADMIN_ROLE, on Base
```

Read the value back before proceeding. Skip this and commitment reports complete
normally while **every** Base→mirror remit reverts `NotRewardRemitter`, so mirror
claims stay unfunded — a failure that looks like a funding problem and is a
permissions one.

**3d. Fund the keeper EOA on every mirror AND on Base.** Mirrors need gas for
`submitCommitmentBatch` plus the quoted native CCIP fee for
`sendCommitmentReport` / `sendRemitAck`. **Base needs gas and the CCIP
`msg.value` fee for every Base→mirror `remitRewardBudget` send** — the remit is
submitted from the canonical chain, so an unfunded Base EOA lets commitment
reports complete while every reward-budget send fails. Read balances back per
chain, **including Base**.

**3e. Size the lane, and know what happens when a day does not fit it.**
Since #918 (owner decision 2026-10-27, "send in parts") a day larger than one
lane transfer is no longer excluded: it is sent in **parts**. Each tick the
keeper sizes its part to the smaller of `REWARD_REMIT_LANE_CAP` and the Base
lane bucket's live tokens (`RewardRemittanceLensFacet.getRemitLaneBucket`), so
a part never asks the pool for more than it can release, and the mirror opens
the day only once every part has landed. Two checks still guard the lane
itself: `ConfigureCcip.s.sol` **refuses** to configure a lane whose capacity is
below the largest fresh day slice the schedule can owe (both halves of day 1,
about 20,164 VPFI), and the launch-readiness lane check states in its detail
when the smallest lane capacity is below that figure (an advisory; it does not
fail the check). Read back each destination's bucket capacity; a lane below the
largest slice is supported but makes every such day take several sends, and
each send pays its own CCIP fee.

**Capacity alone is not the check.** A lane has SEPARATE outbound and inbound
rate-limiter states, each with its own `capacity`, `rate`, `isEnabled` and
current `tokens`. A configured capacity that looks adequate can still fail
delivery — because the two directions are configured differently, or
because a bucket is currently DEPLETED and has not refilled.
A Base send can consume the outbound side and then be rejected or delayed by the
mirror's inbound limiter, and Step 5 is waiting on `RewardBudgetRootReceived` against
an immutable `D*`. Read both states, both directions, per lane, and check present
`tokens` as well as configured capacity.

**And check the BATCH, not only the largest day.** The keeper greedily combines
several individually-valid days into one send, so a lane cap above either enabled
bucket lets a batch of legal days exceed the bucket that only per-day checking
said was fine. Bound the keeper's cap by the live bucket capacities, not by the
largest single-day slice.

**Verify the WIRING, not the components — as one pass, because they fail the
same way.** **M3 / ACTIVE-MIRROR BRANCH ONLY**, like the rest of 3e. On the
Base-only / dark-mirror branch the reward transport this pass inspects — each
mirror's `VaipakamRewardMessenger` and `RewardRemittanceReceiver`, the reward and
reward-budget channels, the mirror pools — need not exist at all, and requiring
them makes the ceremony unreachable on a branch Gate B explicitly permits (see
the branch split at the head of Step 3). What survives on the dark branch is
Base's own side: Base is not a mirror, has no remittance receiver, and sends
nothing, so nothing here applies to it either. Skip the whole block; do not
perform it "just in case". Every check above inspects a component you believe is in use. The
protocol dispatches through what is actually STORED and REGISTERED, and a
`ConfigureCcip` or `ConfigureRewardReporter` that stopped partway leaves those
disagreeing while each component reads back healthy on its own. Before the arm,
read back on every chain:

- **each Diamond's reward-chain ROLE** — `isCanonicalRewardChain`, and
  `baseChainId` non-zero and correct on every mirror. A partial reporter config
  can leave a mirror flagged canonical, or pointed at the wrong Base id, and the
  topology checks above still pass because they validate RPC and artifact
  identity rather than the Diamond's own belief about what it is;
- **the Diamond's OWN stored messenger addresses** — Base's cross-chain
  messenger and each mirror's reward messenger. `remitRewardBudget` dispatches
  through the stored value, so a stale or zero one reverts or takes an
  uninspected lane after the arm;
- **and Base's OWN stored reward messenger** — `getRewardReporterConfig()
  .rewardMessenger` on the canonical Diamond, which is a different address from
  the cross-chain messenger above and is missed by checking that one. Both
  `broadcastGlobal` and Base's authenticated reward-report ingress dispatch
  through it, so a `ConfigureRewardReporter` that stopped partway, or a
  redeployed messenger, leaves the remittance lane reading back perfectly while
  commitment reports and the post-arm `D*` broadcast both fail. Require it to
  equal the live `VaipakamRewardMessenger` whose peers you inspected;
- **the remittance RECEIVER wiring on each mirror** — a redeployed
  `RewardRemittanceReceiver`, or a config that stopped before the reward-budget
  wiring, leaves an inbound delivery with nowhere to land while every outbound
  check passes;
- **the LOCAL channel-handler bindings, in both directions** — `channelOf` for
  each handler and `handlerOf` for each channel id, on every participating
  chain, for the reward channel and the reward-budget channel alike. A Diamond,
  reward messenger or remittance receiver rotated without completing
  `registerChannel` passes every stored-address, peer, receiver, registry and
  pause check above while the local `CcipMessenger` still binds the channel to
  the OLD handler. Outbound then reverts at `channelOf[msg.sender]` with
  `CallerNotHandler`, and inbound resolves the stale `handlerOf[channelId]` — so
  the first remit or `D*` broadcast fails after the one-shot arm. The peer
  checks look outward and cannot see this; it is local to each chain;
- **each live pool through the CCIP token registry** — `getPool` for the token,
  not the pool address you configured. If CCT registration was skipped because
  the configuring account did not own the token, or a pool was redeployed, you
  will have inspected a healthy pool that is not the one CCIP will use;
- **and that the whole path is UNPAUSED — the participating DIAMONDS included,
  not only the non-Diamond cross-chain contracts.** Every cross-chain contract
  carries a guardian pause, the remit is `whenNotPaused`, and the arming setter
  checks none of it — so an emergency pause left on after a partial recovery
  passes every wiring readback and then stops the propagation the arm depends on.
  The remit itself lives on the Diamond: Base's `remitRewardBudget` is
  `whenNotPaused`, so a Base Diamond left paused after an incident stops every
  remit even when every cross-chain contract is unpaused and every wiring
  readback is clean. A paused MIRROR Diamond fails differently, and the
  difference is easy to miss. Its budget ingress, `onRewardBudgetReceivedD7`, is
  deliberately NOT `whenNotPaused` (migration mode, design §5c), so a delivery
  still lands on a paused mirror. Only the transport stops it, at the edge: the
  destination `CcipMessenger` and the `RewardRemittanceReceiver` each carry their
  own guardian pause, set independently, and either one paused refuses the
  delivery. When a budget is stuck, read both. What the mirror's pause does stop is the
  mirror's own side of the loop: `closeDay`, which sends the report Base's
  coverage waits on, and every claim. So a paused mirror looks healthy on the
  funding path while Base either waits for its report or grace-finalizes the day
  without it. Require `AdminFacet.paused() == false` on Base AND every
  participating mirror, not just on the transport contracts.

**If ANY of this was rotated, matching readbacks are not enough — the lane has
to be DRAINED first.** `CcipMessenger` resolves the destination handler at
DELIVERY time and the envelope names no intended handler, so a message sent while
the old handler was live — with any tokens it carries — is forwarded to the
REPLACEMENT if it lands after the re-registration. In the other direction,
installing a new channel peer makes `_ccipReceive` reject a delayed message that
the old peer had already sent, because the originator on the wire is the old one.
Both states pass every readback in this pass.

The contract says so itself and points here: the drain "is the control, and it is
documented in the admin runbook rather than enforced here". So it belongs in this
ceremony, not in a comment. For every binding changed by a rotation: quiesce the
channel, then RECONCILE rather than wait — "let in-flight deliveries land" is not
a condition an operator can observe, and a delayed or already-failed delivery
leaves the lane in exactly the state that forwards tokens to the replacement.
Take every outbound message id sent on that channel since the last known-good
point, and require each one to have **EXECUTED successfully at its
destination**. That is the only terminal state, and the round-4 wording here was
wrong to offer "abandoned with the reason recorded" as an alternative: a FAILED
CCIP message stays manually re-executable indefinitely, and `CcipMessenger` has
no cancellation and no per-message-id tombstone — so a re-execution after the
rotation resolves `handlerOf[channelId]` to the REPLACEMENT and hands it the old
message and its tokens. That is the precise hazard this drain exists to prevent,
and an operator note does not close it. Re-execute a failed message to success
before rotating, or do not rotate. Only then clear and re-register.

A pending id is a blocker, not a delay — CCIP will deliver it eventually, and
eventually is after the rotation. The peer rejection is recoverable (clear the new peer, re-install
the old, manually re-execute the stranded message, then repeat the rotation), but
running that recovery re-points a live lane's trust anchor backwards, which is a
worse thing to be doing than waiting was — and worse still with `D*` immutable.

**Read every mutable pointer FROM THE CONTRACT THAT HOLDS IT — the list above
walks outward from the Diamond, and each hop's far side is settable too.** Every
bullet above reads what the Diamond, or the local `CcipMessenger`, believes. The
reward messenger and the remittance receiver each hold their OWN owner-settable
addresses and flags, and a rotation that updated one side leaves the other naming
what was replaced — with every check so far passing. There is no need to guess
which ones; each contract's settable state is short enough to enumerate, so
enumerate it and read all of it back:

| Contract | Read back | Already covered above? |
| --- | --- | --- |
| `VaipakamRewardMessenger` | `messenger()` | **no — read it** |
| | `diamond()` | **no — read it** |
| | `isCanonical()` | **no — read it** |
| | `baseChainId()` | **no — read it** |
| | `getBroadcastDestinations()` | yes, in the topology pass |
| | `destGasLimit()` | yes, below |
| `RewardRemittanceReceiver` | `messenger()` | **no — read it** |
| | `diamond()` | **no — read it** |
| | `vpfiToken()` | **no — read it** |
| `CcipMessenger` | `remoteMessengerOf` | yes, in the topology pass |
| | `chainSelectorOf` / `chainIdOf` (both directions) | **no — read them** |
| | reward-channel peers | yes, in the topology pass |
| | reward-BUDGET channel peers | **no — read them** |
| | `channelOf` / `handlerOf` | yes, above |
| | `channelOfPeer` (the REVERSE index) | **no — read it** |
| | `laneClosing(chainId)` / `channelClosing(channelId)`: neither closed | **no — read them** |
| `vpfiTokenPool` | `getRateLimitAdmin()` | **no — read it** |
| | `isSupportedChain(selector)` per lane | **no — read it, and see below** |
| | `getRemotePools(selector)` both ends | **no — read it, and see below** |
| | `getRouter()` (the POOL's own router) | **no — read it, and see below** |
| | `getRmnProxy()` | **no — read it, and see below** |
| | `getAllowListEnabled()` | **no — read it, and see below** |
| | `getRemoteToken(selector)` both ends | **no — read it, and see below** |
| | its own `owner()` + event-log rule | **no — see the pair note below** |
| `VpfiPoolRateGovernor` (cont.) | `owner()`, `pendingOwner()`, implementation | **no — see the pair note below** |
| `VpfiPoolRateGovernor` | `pool()` | **no — read it, and see below** |
| | `laneClosing(selector)` per lane: not closed | **no — read it** |
| `CcipMessenger` (cont.) | `getRouter()` (the ADAPTER's) | **no — read it, and see below** |
| *all three* | `owner()`, `pendingOwner()` | **no — read them** |
| | `guardian()` | **no — read it** |
| | the proxy's implementation | **no — read it** |

**And re-apply the PRINCIPAL checks to the live pool and its governor as a
pair.** The reciprocal `getRateLimitAdmin()` / `pool()` readbacks prove the two
point at each other; they say nothing about who controls either. If the
registry-selected pool or the governor was replaced after step 6, both pointers
agree while the replacement is still deployer-controlled or carries a pending
takeover — and the pool's owner can rewrite its router, its remote pools, its
allowlist and its limiters with none of the governor's bounds, while the
governor's owner can repoint it and authorise a UUPS upgrade. The `all three`
principal rows below cover the handlers, and the mirror-token paragraph covers
the token; neither reaches this pair. Apply the pool's owner + event-log rule and
the governor's owner / zero-pending-owner / implementation checks to the exact
live addresses this pass resolved.

The table above is the settable STATE. It is not the whole answer, and saying it
enumerated everything was too strong: the last three rows are the PRINCIPALS who
can rewrite that state after you have read it. All three contracts are
`Ownable2Step` + `GuardianPausable`, so an owner can rewrite every field above
and authorise a UUPS upgrade, and a guardian can pause the transport — after this
preflight and after the irreversible arm. The handover check earlier in this
runbook establishes ownership of the Diamond, the token and the timelock targets;
it says nothing about a cross-chain contract REPLACED since, which is precisely
the case this section exists for. Two EXACT values, not one comparison: `owner() ==
the governance address` **and `pendingOwner() == address(0)`**. A completed
transfer clears the pending owner, so a non-zero one means a handover is still
open and that address can call `acceptOwnership()` whenever it likes — including
after `D*`, at which point it holds every setter above and the UUPS upgrade
authority. "Owned by the timelock" is true of that state too, which is why the
pending value has to be named rather than folded into the owner check. Then
`guardian()` against the current guardian key, and each proxy's implementation
against the one you intend to be running.

What each of the newly-required ones costs if it is wrong:

- **`messenger()` and `diamond()` on both handlers** are the reciprocal of the
  channel bindings above. Those maps can correctly name the new handler while the
  handler still names the old adapter or the old Diamond: inbound then reverts
  inside the handler, outbound reward sends go through the stale adapter, and
  `onlyDiamond` rejects the live Diamond. Match both against the exact adapter
  and Diamond inspected in this pass.
- **`isCanonical()` and `baseChainId()` on the messenger** are a SEPARATE
  topology from the Diamond's role fields in the first bullet, and a replacement
  messenger can disagree with the Diamond it serves. Wrong `isCanonical` and Base
  rejects commitment reports with `ReportOnMirror`, or a mirror rejects the `D*`
  broadcast with `BroadcastOnCanonical`; a stale `baseChainId` sends that
  mirror's reports and acknowledgements to the wrong chain.
- **`vpfiToken()` on each receiver** must equal the mirror token whose registry
  entry and minting pool you just checked. After a token rotation the channel,
  registry and pool all read healthy while every delivery reverts `TokenMismatch`
  inside the receiver, and the pre-`D*` receipt gate simply never completes.
- **both selector mappings, in both directions.** Outbound resolution reads
  `chainSelectorOf[destinationChainId]` and inbound authentication derives the
  source identity from `chainIdOf[sourceChainSelector]` — and nothing else in
  this ceremony reads either. The `eth_chainId`, peer, router and lane checks all
  pass with a missing or stale selector binding, and the first send after the arm
  then resolves to no lane or to the wrong one. Require
  `chainSelectorOf[chainId] == expectedSelector` AND
  `chainIdOf[expectedSelector] == chainId` for every live lane. This row was
  marked covered by the topology pass in the first version of this table and it
  was not: `grep` the ceremony for either name and it appears nowhere else.
- **the reward-BUDGET channel's peer on each mirror**, separately from the reward
  channel's. The pairing check earlier in Step 3 is about the reward messenger
  that broadcasts carry; the remittance arrives on its own channel, and
  `_ccipReceive` rejects the Base Diamond as an unauthorized peer if that entry
  is missing or stale — with every receiver, handler, token, router and ownership
  readback above still passing. Require each mirror's
  `channelPeerOf[<reward-budget channel>][baseChainId]` to equal the live Base
  Diamond. "Channel peers" as a single line covered one channel and read as
  covering both.
- **`channelOfPeer[remoteChainId][peer]` for every forward peer**, and not just
  the forward `channelPeerOf` entries the topology pass already compared.
  `setChannelPeer` writes both together, so they should always agree; the read
  proves it. The contract can't list its own pairs: derive the pair list from
  this proxy's `ChannelPeerSet` event log, not from memory, and confirm
  `channelOfPeer[remoteChainId][peer] == channelId` for each.
- **`getRateLimitAdmin()` on the live registry-selected pool**, against the
  verified `VpfiPoolRateGovernor`. `setChainRateLimiterConfig(s)` authorises
  `s_rateLimitAdmin` **or** the owner, and `ConfigureCcip` deliberately points
  that principal at the governor because the governor is the bounds-checked path
  — it refuses to disable a lane and range-bounds every value. A pool left with a
  deployer or stale EOA there passes every registry, bucket and ownership
  readback in this pass, and that address can rewrite both limiter
  configurations directly, immediately before or after the arm, with none of the
  governor's bounds applied. The ownership rows above do not cover it: this is a
  second principal on the same contract.
- **`getRouter()` on every adapter**, and this one is not proxy storage at all —
  the router is a CONSTRUCTOR immutable baked into the implementation, so an
  implementation upgrade can change it while every storage readback in this pass
  is unchanged. `sendMessage` quotes and dispatches through `getRouter()`, so
  confirm it equals the live router the selectors, lanes and token registry
  belong to. Nothing else here can see this one.
- **`getRemotePools(expectedSelector)` on the pool at BOTH ends of every lane.**
  The registry, supported-chain, rate-limit, ownership and messenger checks can
  all pass on a lane whose peer pool was redeployed while the local lane still
  lists only the OLD peer address. The first delivery from the replacement is
  then rejected inside `_validateReleaseOrMint`, because `isRemotePool` does not
  recognise its `sourcePoolAddress`. Require the live peer pool to appear in
  `getRemotePools(expectedSelector)` on both ends — do NOT require the old entry
  to be removed, since it may still cover an in-flight message — before the
  irreversible arm.
- **`getRouter()` on the POOL, not only on the adapter.** The pool carries its
  OWN independently-mutable router (`TokenPool.setRouter`), separate from the
  `CcipMessenger` router the previous bullet reads. A pool left on a stale router
  authenticates the live on-ramp and off-ramp against that stale router in
  `_onlyOnRamp` / `_onlyOffRamp` and rejects the first remittance, while every
  lane check above still reads healthy. Confirm `vpfiTokenPool.getRouter()` equals
  the live router the lane belongs to, alongside the adapter readback.
- **`getRmnProxy()` on the live pool**, against the published RMN proxy for that
  chain. It is a CONSTRUCTOR immutable consulted in both `_validateLockOrBurn`
  and `_validateReleaseOrMint`, so a redeployment carrying a stale
  `CCIP_RMN_PROXY` passes every router, remote-pool, lane, limit and ownership
  readback above. A stale permissive proxy lets transfers through a lane the live
  RMN has CURSED; an invalid one halts every transfer. Neither is visible from
  storage.
- **`getAllowListEnabled() == false` on each live pool.** `i_allowlistEnabled` is
  set from `allowlist.length > 0` in the constructor, and `DeployCrosschain`
  builds both pools with `new address[](0)` — "empty allowlist => permissionless
  pool". A replacement constructed with a non-empty list reads back healthy
  everywhere in this table while ordinary VPFI sends revert `SenderNotAllowed`
  for any `originalSender` not on it. If permissioning is ever introduced
  deliberately, verify the complete required sender set instead.
- **`getRemoteToken(expectedSelector)` on both ends of every lane**, decoded and
  compared against the live peer token. `lockOrBurn` returns it as the
  destination token, and `ConfigureCcip` stores it SEPARATELY from
  `remotePoolAddresses` — so a rotated mirror token with the lane's
  `remoteTokenAddress` left behind passes the registry, live-token, remote-pool,
  router and limiter checks, and then targets the retired token or fails at the
  destination where the receiver expects the new one.
- **`VpfiPoolRateGovernor.pool()`, the reciprocal of `getRateLimitAdmin()`.**
  Setting the pool's `rateLimitAdmin` to the governor is only half the pairing:
  the governor stores the pool it drives, and after a pool rotation a
  freshly-registered pool can point AT the governor while the governor still
  points at the RETIRED pool. Every bounds-checked `setLaneRateLimits` call is
  then dispatched through `VpfiPoolRateGovernor.pool` to the old pool, so
  governance cannot repair or tune the live lane after arming. Require
  `VpfiPoolRateGovernor.pool() == registry.getPool(vpfiToken)` so the governor
  and the live pool name each other.

**And verify the mirror token's live minting pool.** Messenger peers and rate
limiters can all read back correctly against the intended pool while the mirror
token still points at a redeployed or unset one — `setTokenPool` is a separate
step that `ConfigureCcip` may not have completed. Read the token's pool back on
each mirror and confirm it is the pool whose limits you just checked.

**And read back the mirror TOKEN's own principals — not only its pool pointer.**
`VPFIMirrorToken` is `Ownable2StepUpgradeable` + `GuardianPausable` + UUPS, so
confirming only `tokenPool()` lets a deployer-owned replacement token pass this
preflight: its owner can immediately repoint `tokenPool` via `setTokenPool`
— handing an arbitrary address the SOLE mint/burn authority — and can authorise a
UUPS upgrade, while its guardian can pause every mint and transfer, all after the
irreversible arm. The Step-6 handover readback covers the mirror token that was
handed over; it says nothing about one REPLACED since, which is the case this
section exists for. Apply the SAME four readbacks the table's last rows require of
the other proxies to the live mirror-token proxy on each mirror: `owner() ==
timelock`, `pendingOwner() == address(0)`, `guardian()` == the current guardian
key, and the proxy implementation == the one you intend to be running.

**And read back every live messenger's `destGasLimit`.** Commitment reports and
the `D*` broadcast both size their CCIP callback from it, and `setDestGasLimit`
accepts any value without validation — so a zero or stale limit left by an
upgrade passes every wiring, capacity, peer and pause check here and then makes
each delivery run out of gas on arrival, repeatedly, with `D*` already immutable.
Read it back against the supported callback budget on each messenger, or prove it
with an end-to-end delivery rehearsal, before the arm.

**A DISABLED limiter is not a failure — it is unlimited. But establish the lane
EXISTS before applying that rule.** A missing lane and a validly disabled one are
indistinguishable through the limiter getters: both return the mapping's
zero-initialised bucket — `isEnabled == false`, zero capacity, zero rate. So
"disabled is unlimited" reads a pool that was registered before its lane was
added as a healthy no-limit lane, the arm proceeds, and the first transfer then
reverts `ChainNotAllowed` because `_onlyOnRamp` checks `isSupportedChain` as a
SEPARATE condition the buckets know nothing about. Require
`isSupportedChain(expectedSelector) == true` first; only then does the rest
apply. The rate limiter returns immediately when the bucket is disabled, and the
config validator requires a disabled bucket to be fully zeroed — so on a lane that
exists, `isEnabled == false` with zero capacity is a correctly configured no-limit
lane, not a blocked one, and treating it as blocked would stall a ceremony over a
healthy configuration.

**3f. Deploy `ops/mesh-watcher` AND verify it runs clean.** It reads every
reward chain's recycled ledger and alerts on the commitment invariants. It was
first deployed on 2026-11-04 against the testnet mesh; its README's
"Deploying" section carries the steps for a new account or chain set. Do this
before arming, not after: arming is when the invariants it watches start moving.

**Deploying is not verifying.** A Worker deploys successfully with a wrong RPC, a
missing deployment stanza or a bad alert credential, and a cron that has not
fired yet looks exactly like one that is broken. Trigger the authenticated
`POST /run?chain=<id>` once for every chain in the response's `rotation` (each
run observes one chain, like a cron tick) and require a clean health result on
every one of them — delivery succeeded, no coverage gaps — before Step 4. Arming behind a watcher that has never completed a tick is
arming with no invariant coverage at all, which is the state this step exists to
prevent.

**3f-bis. Read back the RL-4 allocation weights** — the dormant posture is
`[keeper 0, reserve 10000]`, the register is consulted from the FIRST armed-day
finalization, and a rehearsed Diamond can carry a stale non-zero
`recycleRegisterKeeperBps` that silently earmarks user-reward runway. Step 6
describes the posture; this is where it gets checked, because Step 6 may be
deferred past `D*`.

**3g. Set and CONFIRM the master flags NOW, before the arm — they are not a
step 5 item.**

> **Where these flags live.** The keeper runs on the always-on machine
> ([`KeeperMachine.md`](KeeperMachine.md)), not as a Worker, so the flags
> below are lines in `/etc/vaipakam/keeper.env`, which the keeper reads only
> when it starts: set them there, then `sudo systemctl try-restart
> vaipakam-keeper` (KeeperMachine §6, "Apply an env-file change", which
> leaves a stopped keeper stopped and says how to confirm the change took). The confirming cycle is read from `journalctl -u
> vaipakam-keeper`. How to start, stop and arm the keeper is KeeperMachine §5
> and §6, and this step does not restate it.
>
> - **`REWARD_COMMIT_ENABLED` / `REWARD_REMIT_ENABLED`** — set and record them
>   as this step describes, one at a time, each validated on its own cadence
>   (KeeperMachine §5 step 3).
> - **`KEEPER_ENABLED`** — if it is not already `true`, do **not** set it
>   here. It is not a reward flag and the ceremony must not be what arms it.
>   Arming it is the owner's decision under KeeperMachine §5 step 2, after the
>   disarmed validation in §5 step 1. While it stays off, the reward flags can
>   still be confirmed: each gated pass prints ONE `skipped:` line listing
>   every blocker, so a line naming only `KEEPER_ENABLED` shows the reward
>   flag itself resolved as set.
> - Record in the ceremony log which confirmations came from a pass that ran
>   and which from a skip line, so `D*` is not treated as confirmed on
>   evidence it does not carry.
>
**`KEEPER_ENABLED` is not a reward flag**: turning it on resumes
the matcher, the liquidator, the liquidity-confidence pass and the rest of the
keeper's jobs on every resolved chain. If it is currently off — on a fresh
deployment, or because of an incident — validate ALL of those passes before
flipping it, not only the reward ones. This ceremony must not be the thing that
silently restarts an unrelated subsystem. `KEEPER_ENABLED`, `REWARD_COMMIT_ENABLED`, `REWARD_REMIT_ENABLED`.
The env file is **not** proof of what the keeper holds: the running process
holds what it read at its last start, and an unset, mis-cased or malformed
value looks fine to a reader of the file until a pass actually resolves it.
One journal cycle is the confirmation: watch each gated pass log
`[keeper] <pass> start`, or a `skipped:` line naming exactly the blocker you
expect. Discovering a bad flag after the arm means discovering it when `D*` can
no longer be moved.

**Do NOT switch off flags that are already running.** If this deployment is on
Gate B's active-mirror branch, `REWARD_REMIT_ENABLED` and `KEEPER_ENABLED` may
already be funding ordinary pre-`D*` mirror claims — the reward-budget remit pass
processes finalized days whether or not the program is armed. This ceremony spans
Timelock delays and a propagation window, so turning them off "until step 5"
starves live mirror claims for days over a cutover that has not happened yet.
On such a deployment 3g confirms what is already on and adds only what is
missing; it is never an instruction to disable a running one.

### Step 4 — arm, sized from EXECUTION time

```
RewardAggregatorFacet.setGovernorCommitArmedFromDay(D*)   # ADMIN_ROLE, canonical only
```

**⛔ On the M3 / ACTIVE-MIRROR branch, do not execute this call until every
reachable mirror ENFORCES THE PER-DAY FUNDING PROPERTY** — a claim against a day
whose budget has not arrived cannot consume value belonging to anything else.
Not "#1566 is deployed": see the warning in Step 5, and Gate A above.

This is an arming gate and not merely a propagation one, because the two are the
same gate. Step 5 forbids propagation while any reachable mirror lacks the
property, and **a mirror learns `D*` only through propagation** — so arming
without it leaves the cutover impossible to complete, with `D*` immutable and no
second one to schedule. On the dark branch this does not apply: arming Base IS
the cutover and there is nothing to propagate.

**Read back that the D1 share-of-pool cap (M2 PR-2) is live on every Diamond
this arm will actually reach.** On the **M3 / active-mirror** branch that is Base
AND every mirror, not only the one you are calling: arming propagates, each
mirror installs `D*` from the broadcast and switches to ShareOfPool on its own
schedule, so a partially upgraded mirror makes that switch without the
`(user, side, day)` concentration bound even though Base is fine.

On the **dark-mirror** branch it is **Base only**. Nothing propagates there, so a
dark mirror may legitimately lack PR-2 under Gate B and requiring it would block
a cutover the gate permits. The same scoping applies to the per-chain clock
readback below. The setter checks authorization, canonical role, one-shot state and a
future day — and nothing else. At `D*` the reward path switches to ShareOfPool,
and on a partial or stacked Diamond that has the PR-3c setter but not PR-2, that
switch happens with the required `(user, side, day)` cap absent. The joint
cutover gate is PR-2 **and** PR-5c; step 1 covers PR-5c and PR-6, this covers
PR-2.

This single Base call **is** the `D*` cutover. It is:

- **one-shot** — a second call reverts `GovernorAlreadyArmed`;
- **future-day-only** — `dayId <= today` reverts `GovernorArmingDayNotFuture`;
- **canonical-only** — there is no per-chain `D*` administration, and a call on a
  mirror reverts.

**First confirm the reward clock is actually RUNNING.** On a fresh Diamond
`interactionLaunchTimestamp` is zero and the current day reads zero too, so a
"the clocks agree" check passes vacuously — every chain agreeing at zero — and
the setter then accepts any non-zero `D*` because the current day is zero as
well. A check that cannot fail on the state you are guarding against is not a
check.

Require a **NON-ZERO launch timestamp** and an **ACTIVE clock** on every chain
before comparing them — *not* a non-zero current day. `currentDayOrZero()`
returns a `(day, active)` pair: `(0, false)` when the launch is unset or still in
the future, and `((now − launch) / 1 days, true)` once it has passed. So during
the first 24 hours of a valid launch it returns `(0, true)` — day zero is the
first ACTIVE reward day, not an idle clock. Requiring a non-zero day would block
the documented genesis activation, which the setter accepts perfectly well since
it only demands `D* > 0` and `D* > today`. The `active` flag is what separates
"not started" from "started, on day zero"; the day number cannot.

**Then confirm every target mirror is still UNARMED.** Both ingress paths
install the incoming `armedFromDay` only while the local value is zero
(`armedFromDay != 0 && s.governorCommitArmedFromDay == 0`), so a mirror carrying
a non-zero value from a rehearsal, a previous Base deployment or a partial
cutover **silently keeps its old `D*`** and ignores the new one. Nothing reverts,
nothing warns, and the Base setter is one-shot. Read
`getGovernorCommitState().armedFromDay` on every target mirror and require zero
before calling it.

**Then confirm every chain shares a reward-day clock.** The day index derives
from each Diamond's own `interactionLaunchTimestamp`, and the mirror ingress
stores `armedFromDay` **directly** — it does not repeat the future-day check the
setter applies against BASE's local day. So if launch timestamps differ, one
numeric `D*` is not one instant: an earlier mirror can cut over the moment the
broadcast lands, while a later one cannot yet report the Base armed day and
stalls its remittance. Read `interactionLaunchTimestamp` and the current reward
day back on every chain and confirm they agree before choosing `D*`.

**`D*` must be measured from when the call EXECUTES, not from when you schedule
it.** Post-handover this is an `ADMIN_ROLE` action and therefore goes through the
Timelock: Safe schedules, the delay elapses, then someone executes. The contract
evaluates `dayId <= today` **at execution**. So a `D*` chosen a few broadcast
cycles from the scheduling moment either reverts on execution because the day has
already arrived, or lands with most of its propagation buffer already spent.

Pick `D*` several broadcast cycles beyond the **expected execution time**, and
schedule/wait/execute as for any other Timelock action.

**Re-run the volatile preflights immediately before EXECUTING, not only before
scheduling — and that includes Steps 1 and 2.** `setFeeEntitlementEnabled(false)`
executing after Step 2's scan lets subsequent canonical originations skip
stamping again, so the clean scan goes stale and those loans enter `D*`
uncapped. Re-read the entitlement flag and re-run the unstamped scan at
execution, not only the balances and endpoints. The delay is long enough for the state Step 3 checked to move:
keeper balances drain, an RPC or deployment artifact can be re-pointed, lane
buckets deplete, the watcher can start failing, and a Worker flag can be changed
by anyone with secret access. Balances, endpoint-and-Diamond identity, both
rate-limiter states, watcher health and the three flags are all point-in-time
readings — take them again at execution, because the call they gate cannot be
undone.

**Re-check `D*` itself, not only the preflights.** The day is encoded when the
action is scheduled, so an execution later than planned can leave a `D*` that is
merely `today + 1` — the setter still succeeds, and the several-cycle propagation
buffer the choice existed to provide is simply gone. If the buffer has eroded,
cancel and re-schedule with a later `D*` rather than executing.

The setter writes Base storage and emits `GovernorCommitArmed`. **It sends
nothing itself.** A mirror learns `D*` in-band, when a finalized day's
broadcast reaches it after arming.

**A replay of an ALREADY-APPLIED day now installs it too** (#1944). This
paragraph said the opposite until 2026-09-01, and the change was deliberate:
the old behaviour let any third party burn a mirror's propagation days by
applying them first, leaving that mirror unarmable through this path
entirely. The replay branch installs `D*` when the mirror has none — never
re-choosing one already set. (A V3 clock-backfill branch did too, until #1944
retired it with the older wires; a retired era's broadcast never applies, since
the one remaining wire authenticates its era.)

### Step 5 — DRIVE the propagation and verify it (M3 / active-mirror branch only)

**⛔ FIRST, the prohibition that governs everything in this step.** The broadcast
entry points are PERMISSIONLESS with respect to the caller, and on a mesh where
ANY REACHABLE mirror lacks the per-day funding property (a claim against a day whose budget has not arrived cannot consume value belonging to anything else — **not** merely "#1566 deployed") an early broadcast pays a claimant out
of borrower collateral rather than reverting.

**Reachable** = a LIVE OUTBOUND LANE **and** any one of:

1. current membership of `getBroadcastDestinations()`;
2. current membership of `getExpectedSourceChainIds()`;
3. a historical standing day that can pass the V3 lapse-clock gate —
   **applied or not** (#1944). "Unapplied" was part of this definition until
   2026-09-01 and is now WRONG in the unsafe direction: a replay installs
   `D*` on a mirror that has none, so an applied day still makes a mirror
   armable and therefore reachable.

   **Being ALREADY ARMED is not an exclusion** — a correction to the first
   version of this rewrite (Codex #2031 r13). `D*` being one-shot stops a
   second arming; it does not stop `broadcastGlobalTo`. A fresh apply of an
   unapplied standing day passes `_assertDayStanding` and opens that day's
   claim gate whether or not `armedFromDay` was already set, so an armed
   mirror lacking the per-day funding property is still an exposure.

   A removed mirror drops out of reachability only when it is absent from
   the expected-source list AND every gate-opening path is exhausted — its
   era rotated away and its lane gone, so no wire reaches it at all.

   "Every qualifying standing day applied" was offered here as an
   alternative and is NOT sufficient on its own: an authenticated replay
   installs `D*` on a mirror that has none, so an applied day is still a
   usable arming path. What matters is whether any wire can still open a
   claim gate on that mirror, not whether a particular day is spent.

**This is the one definition. Everything else in this runbook refers to it
rather than restating it** — the two places that restated it drifted apart three
times, which is most of what the review of this section found.

Three disjuncts because three things make a mirror targetable. `broadcastGlobal`
fans out to the CURRENT destination list and calls no standing assertion, so
(1) suffices with no history at all. `broadcastGlobalTo` calls
`_assertDayStanding`, so (3) is what makes a REMOVED mirror targetable. And (2)
is PROSPECTIVE: `_finalizeAndWrite` sets `s.chainDailyIncluded[dayId][chainId] =
true` for every participating chain, so a mirror still on the expected-source
list acquires standing on its next accepted report and becomes targetable
through `broadcastGlobalTo` afterwards — being absent from the destination list
and having no history today does not make it safe tomorrow.

(The historical disjunct used to need a qualifier: `broadcastGlobalTo` refused a
day finalized before the V3 lapse-clock upgrade with `DayHasNoLapseClock`. #1944
retired that refusal with the older broadcast wires: every chain reaches kind 10
by fresh deploy, and finalization writes every day's clock, so every standing day
is sendable.)

**SUPERSEDED — an APPLIED day is no longer spent for arming (#1944 / #1569,
2026-09-01).** This paragraph used to say that a removed mirror whose every
V3-clock standing day had already been applied could not be reopened, because
`_applyBroadcastV2Core` took the idempotent replay branch *before* installing
`armedFromDay`. That premise was removed on purpose: the replay branch now
installs `D*` when the mirror has none, because the old behaviour left a mirror
permanently unarmable once a third party had applied its days first.

The consequence for THIS gate is the dangerous direction. A permissionless
`broadcastGlobalTo` of an ALREADY-APPLIED day still passes historical standing
and can now arm that mirror, so "its finite history is spent" no longer
follows from "every standing day is applied". Following the old reachability
test would permit unpausing the mesh while an unsafe mirror is still
targetable.

**Treat an authenticated V3 replay as an arming path.** A removed mirror is
excluded from the gate only if it is absent from the expected-source list AND
**every gate-opening path is exhausted** — its era rotated away and its lane
gone, so no wire can reach it at all.

Neither "already armed" nor "every standing day applied" is sufficient, and
both appeared in earlier revisions of this paragraph. Armed does not exclude:
`D*` being one-shot stops a second ARMING, not `broadcastGlobalTo`, and a
fresh apply of an unapplied standing day opens that day's claim gate whatever
`armedFromDay` holds. All-applied does not exclude either: an authenticated
replay installs `D*` on a mirror that has none. **The exposure is a claim
gate being opened on a mirror that does not enforce the per-day funding
property — arming is one way to reach that, not the only one.** **Do not run the cycle
below, and do not unpause the reward messenger, while that is true of any such
mirror** — see "the one safe branch" and the dead-end list further down, which
record five procedures that were each tried against this and refuted. The cycle
below is for a mesh where every reachable mirror enforces the PER-DAY FUNDING PROPERTY (a claim against a day whose budget has not arrived cannot consume value belonging to anything else — **not** merely "#1566 deployed", see the warning in the propagation section).

**Everything in this step — the promotion gate below, the propagation cycle, the
pause discussion — sits under that prohibition.** An earlier revision placed it
eighty lines down, after the promotion instructions, which is the same as not
having it: the promotion preflight requires #1566 only on the promoted chain, so
following it can have an operator reopen the global sender while another mirror
is still targetable through `broadcastGlobalTo`.

**Promoting a dark mirror later needs its own gate, and this runbook does not
otherwise provide one.** Once Base is armed, EVERY subsequent broadcast carries
its stored `armedFromDay`, and a mirror sitting at zero installs it on first
application — so a mirror brought up after M3 lands cuts over the moment it
receives any broadcast, at a `D*` that may be long past. **Check the mirror's Base-era binding FIRST — a wrong one makes propagation
impossible, not merely slow.** If `baseRewardDeployment` is unset or still names
an earlier Base Diamond, the clock-bearing broadcast is rejected outright
(`BroadcastEraUnauthenticated`) and `D*` cannot install by any route. And if the
mirror previously followed a Base rotation, `rewardEraRotated` stays permanently
true, which closes the clockless V2 fallback too — so a rotated mirror needs BOTH
a correct era binding and a clock-bearing day, and the clockless bootstrap below
does not apply to it.

**Promotion is a full Step 3 for that chain, not a short checklist.** Run the
whole active-mirror preflight against it — `KEEPER_ROLE`, keeper funding, the
deployment artifact's Diamond address, both lane rate-limiter states, watcher
coverage — plus PR-2, PR-5c, PR-6 and the PER-DAY FUNDING PROPERTY (a claim against a day whose budget has not arrived cannot consume value belonging to anything else — **not** merely "#1566 deployed", see the warning in the propagation section) enforced on it — the #1566 fix being *live* is not the same test, its clock
agreeing with Base, and its `armedFromDay` reading zero. A mirror bootstrapped
without those arms into a mesh that cannot report, fund or observe it; then expect it to arm on its first
broadcast rather than on a day you choose. There is no second cutover to
schedule.

**And it cannot be bootstrapped with an ordinary current-day broadcast** — the
same deadlock as the original propagation, arriving by a different door. The
keeper's report returns while the mirror's `armedFromDay` is zero, while
`_planDay` declines an armed-day remit until that report completes; and after
`D*` has passed, every current day IS an armed day. Bootstrapping it is harder than Step 5's case and may not be possible with a
remit at all: a mirror that was genuinely dark until after M3 has **no report in
any historical finalization**, so it is not an included chain for any pre-`D*`
day and `_planDay` produces no budget for it — the remit reverts
`NothingToRemit`. Use a pre-`D*` day the mirror has not applied and broadcast it
WITHOUT a remit; the day carries no budget for that mirror, so there is nothing
to strand, and the mirror installs `D*` and can report from then on.

**Check what the FAN-OUT does to the OTHER mirrors first.** The dark mirror has
no day standing, so `broadcastGlobalTo` cannot target it and the fan-out form is
forced — which delivers that day to every destination. Any active mirror that has
not already applied it, and has a non-zero slice for it, gets its claim gate
opened unfunded. Choose a day every other destination has already applied, or
remit their slices before the fan-out.

**And the promoted mirror is not exempt from that either.** If it has accrued
local pre-`D*` entries, it prices the day from `halfPoolForDay` — its own local
pool — not from the zero slice it was allotted, so the no-remit bootstrap opens
it against a day it was never funded for. Where the mirror holds local entries,
fund it before the broadcast rather than relying on the absent slice.

**If the promoted mirror holds local pre-`D*` entries, there is no safe day to
bootstrap it with, and you must fund it first.** It was excluded from every
historical finalization, so no pre-`D*` day carries a slice for it, and a
zero-slice destination cannot be remitted at all — the plan returns before
setting a close and the remit reverts. Credit the mirror's local pool by the
normal funding route BEFORE broadcasting the bootstrap day, or promote it only
after its local entries have settled. Broadcasting first is the case this whole
section exists to prevent.

Confirm the day predates `D*` and has fully ELAPSED. **A lapse clock is NOT required here, UNLESS a destination has
followed a Base rotation** — a rotated mirror rejects the legacy V2 wire the
clockless fan-out falls back to, so for those the propagation day must carry a
clock, and that applies to initially-active rotated mirrors on the FIRST ceremony
too, not only to promotions. Otherwise: on a deployment armed before the V3 upgrade every pre-`D*` day
may have `finalizedAt == 0`, and demanding one would leave no eligible day and no
way to promote the mirror at all. The fan-out falls back to the clockless wire —
it is the per-destination form that needs the clock, and this case uses the
fan-out anyway.

**On the Base-only / dark-mirror branch, skip this step entirely.** There is no
mirror to propagate `D*` to, and the remit, receipt and broadcast surfaces this
step drives are the M3 surfaces Step 3 already established need not exist on that
branch. Arming Base is the cutover there; go to Step 6.

(For the RL-3 horizon knob that completes M7, see Step 6 — it is deliberately
separate and separately gated.)

**Arming sends nothing, and nothing sends it for you.** The setter writes Base
storage and emits its event; mirrors learn `D*` only from a day broadcast. On the
documented operating path there is **no deployed daemon that finalizes a day and
broadcasts it** — that cycle is operator-driven, and the testnet finalization
script does not broadcast either. So an operator who arms and then waits for
mirrors to show `D*` can wait until the cutover day arrives with every mirror
still unarmed.

**The day delivery gate (#1944 consequence 1) — what changes on a mirror.**
The gate binds on every mirror by its reward role, from the mirror's first day.
There is no arming step and no setting to read (owner decision 2026-10-26,
"Retire all three"; the one-shot `setDayDeliveryGateFromDay` latch is removed).
Only a day a broadcast applied there can be held: a chain moved from canonical
to mirror never holds the days it funded itself, and a broadcast for one of
them fails `DayFundedLocally(dayId)` (a re-executable message that should
stay failed; Base never meant to fund that day there).
A mirror holds any day that owes it fresh funding until a budget delivery
naming that day has landed there (every part of it, #918), whichever of the broadcast and the
delivery arrives first. While a day is held, the chain's reward cursor stops before
it and every claim, sweep, staging, domain-preparation and preview path defers,
moving no value; a claim with nothing else to pay reverts
`InteractionDayAwaitingDelivery(dayId)`. A day the canonical chain sends that chain
nothing for never waits: an excluded destination, a side with zero local interest
that day, an armed side whose reported liability is zero, a recycled-only side.

- **There is no proof step since #2828.** A budget delivery names its one
  funded day inline (the d8 wire), and the mirror lands that day in the same
  transaction the delivery executes in: it stamps the day on the packet,
  counts the part toward the day's delivery record and, on an activated
  custody, admits the epoch and indexes it under the day. Nothing is left for
  anyone to index or prove afterwards, so a day waits only on its own parts
  arriving. The keeper's delivery-proof pass is retired in the same change,
  with its `REWARD_DELIVERY_PROOF_ENABLED` flag: a host env file that still
  sets the flag is harmless (nothing reads it), and the line can be dropped
  at the fresh deploy. "Verified" on a mirror now means: every delivery Base
  sent for the day executed there (CCIP shows it executed, and
  `getDayDeliveryParts(dayId)` counts its part), and `getDayDeliveryState`
  reads `landed`. Read `gateBinds` back from `getDayDeliveryState` (true on a
  mirror, false on Base and on an unconfigured or detached chain).
- **A delivery that fails at the mirror stays a failed CCIP message.** The
  ingress refuses, by name, a split that is not whole, a packet it already
  recorded, and an epoch whose place in its day's order would need a walk of
  more than 128 older epochs to find (`TransportIndexWalkExceeded(batchId,
  dayId)`). That last refusal needs many epochs landing for one day out of
  arrival order, which only same-second ties produce in practice. Re-execute
  the message manually once the cause is cleared; nothing is lost.
- **Refresh the #1944 facet set in ONE cut, on every chain.**
  `RewardSweepWalkFacet`, `RewardStagingFacet`, `RewardClaimWalkFacet`,
  `RewardEpochViewFacet`, `RewardForfeitWalkFacet`, `RewardClaimFacet`,
  `InteractionRewardsLensFacet`, `RewardEpochFacet`, `RewardRemittanceLensFacet`,
  `RewardRemittanceFacet` — and, since the #1566 sanctions rule,
  `RewardStagingDomainFacet`, `RewardStagingSettleFacet`,
  `RewardHorizonSweepFacet` and `RewardCustodyFacet` (the set-apart / release
  seams, the observation and day-forfeit hosts, and the legacy-slice settle whose
  entry changed shape), plus `InteractionRewardsFacet` (every loan close
  self-calls its `reanchorRewardEntriesInternal`, and every position
  consolidation its `repointRewardEntryInternal` — the hosts of the rule that
  keeps or splits an entry under sanctions history; an unrouted host fails
  every close and every consolidation CLOSED; and, Codex #2489 r16/r17, its
  `compactRewardEntryIndex` (the permissionless retirement of settled entries
  from a wallet's reward-entry index) with the lens's
  `getUserSoonestRewardExpiry` are NEW selectors the complete refresh ADDS —
  the Claim Center countdown reads the view and shows an error, not a dark
  state, where it is unrouted) — carry one behaviour across
  inlined library code and several self-call seams. A fresh deploy is the vehicle on a live
  network, and `RefreshAllFacetsInPlace` on a local fork (UpgradeSafety.md): it
  refreshes all of them and removes retired selectors from the loupe. The expiry sweep reaches its transfer test by staticcall to
  `InteractionRewardsLensFacet.claimTransferable` on EVERY chain, mirror or
  not, so a sweep host refreshed without that selector routed reverts every
  expiry sweep (bubbled `FunctionDoesNotExist`). On any mirror an unrouted
  `RewardRemittanceLensFacet.dayAwaitsFreshDelivery` does the same to every
  claim, sweep and staging call. `RefreshAllFacetsInPlace` refreshes them
  together; never refresh a subset.
- **A reward-role change on a mirror is safe for the gate** since the custody-era
  revision: the change bumps the custody era, Base stamps later remittances with
  the era the mirror reports, and a delivery still in flight for the retired era
  opens its epoch in that era and lands its days through the epoch route.
- **Days in parts (#918).** A day may arrive in several parts, one packet
  each. Every packet adds its declared fresh and recycled part to the day's
  landed sums at the moment it executes (`getDayDeliveryParts(dayId)` — the
  whole each part declared, the sums so far, the part count, the first packet,
  and `wholeConflict` if two parts declared different wholes); a replayed
  packet counts nothing. The day is landed only when both sums reach the
  whole, so a day waits until EVERY part has executed. A day whose parts
  disagree on the whole before it opened does not open and needs investigation
  on Base (`getRemitDayLedger(dst, dayId)`). Nothing on either chain repairs
  it: Base re-sends the same locked whole and the conflict flag is permanent.
  It holds every LATER day on that side of the mirror too, because the cursor cannot pass it.
  **Skip it (#2961).** One day after the first conflicting part
  (`conflictAt` in `getDayDeliveryParts`), anyone may call
  `RewardEpochFacet.skipConflictedDay(dayId)`, and the keeper does. The day
  closes UNPAID on that mirror: its funding record's four halves are zeroed
  (the figures given up are in `DayDeliveryConflictSkipped`), and the recycled
  commitment the broadcast reserved for it is released
  (`RewardCommitmentReleased`, source `DeliveryConflictSkipped`). Every later
  day resumes. Then `recycleSkippedDayValue(dayId)`, repeated until it returns
  zero (anyone, and the keeper), moves what the day's epochs still hold into
  the mirror's recycle bucket (`DayDeliveryConflictValueRecycled`, then the
  bucket credit under `DeliveryConflictSkipped`). A pre-activation mirror
  holds no epochs, so nothing moves there. The skip refuses, by name: a day
  that opened before the conflict (`DayDeliveryAlreadyOpen`, it pays
  normally), a day the broadcast has not stamped yet
  (`DayDeliverySkipAwaitsBroadcast`, wait for it), and a day where a side the
  gate does NOT hold carries recycled funding (`DayDeliverySkipSideNotHeld`).
  That last case stays held: its other side may already have paid from the
  day. Treat it as an incident, find the fault on Base, and consider retiring
  the mirror (#917).
- **The funded day of a remittance is read from the IMMUTABLE bitmap.**
  `getRemitReservation(remitId)` returns `dayIds`, every day the remit ACTED on
  (sent a part of, or closed), and `fundedDayBits`, a bitmap over that array
  written at the send and never rewritten: bit `i` (word `i >> 8`, bit
  `i & 255`) set means `dayIds[i]` was the day the wire FUNDED. Since #2821 at
  most one bit is set, and since #2828 that day is the `dayId` the d8 payload
  carries. Do NOT read it from `getRewardBudgetRemitted(dstChainId, d)`: that
  map is live state, which `releaseRemitReservation` deletes and a replacement
  remit rewrites (Codex #2489 r12). `RewardBudgetRemitted` carries only the
  funded-day count.
- **Readbacks.** `RewardRemittanceLensFacet.getDayDeliveryState(dayId)` returns
  `(gateArmed, stamped, freshStamped, landed, firstPart, epochCount, reported,
  reportSent, awaitsLender, awaitsBorrower)` (`firstPart` is the first packet
  that carried a part of the day; #918 renamed it from `provedBy`, same
  position): not `stamped` = not applied yet;
  an `awaits*` flag on an armed day with `reportSent == false` = waiting on the
  commitment report; an `awaits*` flag otherwise = waiting on delivery (on a
  day sent in parts, on its remaining parts — compare `getDayDeliveryParts`'
  landed sums with the whole); `landed` = every part delivered.
  `getIngressPacket(packetHash)` shows the day a delivery named (`dayId`,
  `dayNamed`) and its batch / classification / disposal state. **Landed is not
  drawable**: an epoch still needs to be whole and
  attested before value moves from it; the delivered bound governs that.
- **Repair rule — there is no admin release on the mirror, by design.** A day
  whose delivery can never execute is repaired on BASE:
  `releaseRemitReservation(remitId)` (`ADMIN_ROLE`, at least seven days after the
  send, reservation still pending) re-opens its days, then `remitRewardBudget`
  sends them again, one funded day per send (#2821). If the original message executes after the release,
  `RemitAckAfterRelease` surfaces the double landing — reconcile it as that
  event's notes describe.
- **Liveness.** With `fromDay = 1`, every included pre-`D*` day also waits for its
  remit to execute, and armed days additionally wait for the chain's
  commitment report (Base itself waits for that report before remitting an armed
  day). A stalled keeper produces named deferrals, not loss.
- **Not behind the gate: pricing from the stamp.** A mirror on the refreshed
  reward facets prices EVERY day Base stamped from that stamp, armed or not —
  the schedule for an included day, zero for a destination excluded from the day,
  the reduced floor for a day stamped while the fresh allocation ran short. Until
  #1944 an unarmed day was priced from the schedule, which paid excluded and
  exhausted days against funding they never received.

On a mirror the propagation cycle is therefore: finalize the day, remit
it to every destination (each delivery lands its day on execution, #2828), confirm
`getDayDeliveryState(d).landed` on each mirror, and broadcast in any order — a
mirror holds the day until both the stamp and every part of its delivery have
landed. The
ordering paragraphs that follow are the PRE-GATE procedure: they govern only a
mirror whose facets predate the gate, which no fresh deploy is (every chain that
runs this build is deployed fresh), and each is marked where the gate supersedes
it.

**On a mesh where every reachable mirror enforces the per-day funding property**
(not merely "has #1566" — see the warning further down), drive the cycle
explicitly after arming: finalize a day that has
not yet been applied on the mirrors, **remit that day to every destination and
wait for each mirror to CONFIRM receipt**, and only then call the payable
`broadcastGlobal` (or `broadcastGlobalTo` per destination) and pay the transport
fee.

*(Superseded on every mirror carrying the gate, #1944 consequence 1: there the
mirror itself holds the day until its delivery lands, so an early broadcast
opens nothing. This paragraph governs only a mirror whose facets predate the gate.)*

**Your ordering is not enforced.** Anyone willing to pay the CCIP fee can
broadcast a newly finalized day between your remit submission and its arrival,
opening the mirror's claim gate early. Shortening the window by finalizing and
remitting close together helps and does not close it — and an earlier revision of
this paragraph presented shortening as the whole remedy, which is only tolerable
on a mesh that enforces the per-day funding property, where the residue is an
empty balance. A mesh that merely carries #1566 may not: see the warning below.

**The propagation day must have fully ELAPSED, not merely be numerically below
`D*`.** The force-finalization path does not check the reward clock, so "a day
before `D*`" admits today or a future day; finalizing one of those publishes a
day whose activity is still accruing. Require `day < currentRewardDay` as well as
`day < D*`.

**The per-destination form is not always available.** If the chosen pre-`D*` day
was grace- or force-finalized without a particular mirror's daily report, that
mirror has no day standing for it — and being pre-cutover, it has no armed-day
zeroed marker either — so `broadcastGlobalTo` reverts
`DestinationHasNoDayStanding`. Use the fan-out form for such a day, or pick a day for
which every destination has a NON-ZERO remittable slice — inclusion alone is not
enough, since a destination that submitted a ZERO-VALUED report is included and
still budgets to zero, which exits the plan without a close and reverts the remit
exactly as exclusion does.

**That first propagation day must be strictly BEFORE `D*`, or the ceremony
deadlocks — after the irreversible arm.** An armed-day remit is refused until
that mirror's commitment report is complete; the keeper's report returns early
while the mirror's `armedFromDay` is still zero; and the mirror learns `D*` only
from the broadcast this step performs after remitting. Remit waits on the
report, the report waits on `D*`, `D*` waits on the broadcast, the broadcast
waits on the remit. Choosing a pre-`D*` day breaks the cycle, because a pre-`D*`
remit does not need the report. **Confirm such a day will still be available
when you execute** — this is another reason `D*` needs a real buffer beyond
execution.

*(This paragraph and the two after it — through "whichever side of the arm that
falls on" — are superseded on a gate-ARMED mirror, #1944 consequence 1: the
mirror holds the day until both messages have landed, so delivery order is a
liveness matter there, not a safety one. They still govern a mirror whose gate is
dark.)*

**Source order is not delivery order.** The messenger sets
`allowOutOfOrderExecution: true`, so sending the remit first does not guarantee
it ARRIVES first — and it is the arrival that funds the mirror, while the
broadcast opens its claim gate. Wait for each mirror's `RewardBudgetRootReceived`
before broadcasting to it, rather than treating the send order as sufficient.

**And that wait is a convention you keep, not an order you enforce — the
broadcast is PERMISSIONLESS.** `broadcastGlobal` and `broadcastGlobalTo` are
`onlyCanonical`, and that modifier checks `isCanonicalRewardChain` — a property
of the CHAIN, not of the caller. Any account on Base willing to pay the CCIP fee
can broadcast a finalized day. So between finalizing the day and the last
`RewardBudgetRootReceived` landing, a third party can open every mirror's claim gate
against a budget that has not arrived, and no amount of operator discipline
prevents it. **While #1566 is undeployed on that mirror this is a fund-loss path,
not an empty-balance revert** — see the containment note below; an earlier
revision of this sentence said the opposite and it survived one round of the
correction because only the paragraph below was rewritten.

**This window cannot be closed by ordering, and an earlier revision of this
paragraph was wrong to say it could.** Moving the remit and its receipts ahead of
the arm does not help: `broadcastGlobal`'s only day-state prerequisite is
`dailyGlobalFinalized[dayId]`, so a third party can broadcast the day the moment
it is finalized, whichever side of the arm that falls on.

**A pre-arm application NO LONGER spends the day** (#1944, 2026-09-01). This
paragraph said it did, and the whole "exhaust the day set" worry below follows
from that premise. If the day is applied on a mirror while Base is still
unarmed, that mirror records `broadcastV2Applied[dayId]` — and
`_applyBroadcastV2Core`'s replay branch now INSTALLS `armedFromDay` when the
mirror has none, so rebroadcasting *that same day* after arming works.

Any other eligible day also still works, as it always did:
`_assembleDayV2` stamps the CURRENT `s.governorCommitArmedFromDay` into every
newly assembled payload, so a fresh apply installs the same `D*`. What a replay
never does is RE-choose a `D*` already set, or install one from a retired era's
legacy wire.

The paragraph below is retained because its reasoning still holds for the cases
that DO exhaust — a rotated-away era, or a lane that is genuinely gone.
Permanent failure requires EXHAUSTING
the eligible alternatives, not losing one. (An earlier revision of this paragraph
said the mirror could not be armed at all; that was wrong and would have had an
operator treat a recoverable cutover as irreparable.)

**On a mirror that does NOT enforce the per-day funding property, do not run a propagation procedure at
all.** Keep the reward messenger paused and leave that mirror out of the cutover
until that property or a day-scoped protocol gate lands there (#1944 — that gate
has now landed as a dark, one-shot switch, and ARMING it is what gives a mirror
the property; see "The day delivery gate" above). Everything below
about pausing and unpausing applies ONLY to a mirror that already carries the
property, where an early broadcast costs a user an empty balance until funding
arrives rather than paying them out of borrower collateral. Read the dead-end
list before reaching for any of it.

**⚠ "#1566 deployed" is NOT the same as the property this scoping needs.** What
makes an early broadcast survivable is a per-day funding property: *a claim
against a day whose budget has not arrived cannot consume value belonging to
anything else.* #1566 does not specify that.
`Vpfi1566CanonicalDeliveredBoundDesign.md` leaves options B–E open, and only some
deliver it — Option C, for instance, closes the gap by earmarking the USER-OWNED
custody classes, which protects borrower collateral while still letting such a
claim consume another day's reward funding, payroll custody, escrowed value or
newly minted supply. Before treating any mirror as out of the block, confirm the
DEPLOYED fix enforces the per-day property; where it only protects a subset of
owners, containment stays for cross-day funding corruption even though borrower
collateral is safe.

**The day delivery gate (#1944 consequence 1) IS that property** for every day
Base stamped on a mirror, from the mirror's first day: such a day cannot be priced
there for a side Base priced fresh funding for until a delivery naming it
has landed. It has no stated residual left. Three stood here until #1944 closed
them: a day applied only by the kind-2 broadcast, which no longer exists; a late
Base-side inclusion backfill, which was removed (finalization is now the only
writer of a day's inclusion); and days before an admin-set first gated day, which
went with the arming step (the gate binds by role). Only a mirror whose facets
predate the gate lacks the property, and no fresh deploy is such a mirror.

**Sequence the pause AFTER report coverage, or the ceremony stalls.**
`VaipakamRewardMessenger.onCrossChainMessage` is itself `whenNotPaused`, so
pausing the canonical reward messenger REJECTS inbound mirror reports — they
become failed, manually re-executable deliveries. `finalizeDay` then either stays
below coverage or eventually grace-finalizes WITHOUT that destination, and the
day is then excluded for it, which collides with this runbook's own requirement
that every destination have a non-zero remittable slice. Confirm complete report
coverage for the candidate day and read it back BEFORE pausing, then pause
immediately before finalization. Otherwise the post-arm ceremony can run out of
usable days against an immutable `D*`.

**That ordering is best-effort and does not make the pause a gate for the
candidate day.** The moment the last listed chain's report lands (coverage is
judged chain by chain over the expected-source list, #2613; the raw report
count also counts off-list chains and proves nothing), `finalizeDay` becomes
permissionless — so between that block and the
guardian's separate pause transaction being mined, anyone can finalize and
broadcast, both from one helper contract. On a property-enforcing mesh the cost
is a claim outage and a spent day rather than a loss, but the window is real and
cannot be closed here: report completion and the pause are two transactions and
nothing makes them atomic. A day-scoped protocol gate is what would (#1944) — and
on a gate-ARMED mirror it does: an early broadcast holds the day there until its
delivery lands, so the cost is a wait, not a spent day.

**Where that property IS enforced, the messenger pause is a usable gate.**
`VaipakamRewardMessenger` is `GuardianPausable` — `pause()` is guardian-or-owner
— and every V2/V3 broadcast sender on it is `whenNotPaused`, while reward-budget
remittance and receipt run over the SEPARATE `crossChainMessenger` /
`RewardRemittanceReceiver` path. So:

1. pause the reward messenger;
2. finalize the candidate day, remit to every destination, confirm every
   `RewardBudgetRootReceived` — all while it stays paused, and none of it blocked by
   the pause;
3. unpause, then broadcast.

**That closes the finalize→receipt window for the CANDIDATE day and nothing
more** — on an unfixed mirror the residue is a fund-loss path, which is why the
scoping above is not a formality. Five successive attempts to make this sequence
safe on an UNFIXED mirror were each refuted, and they are recorded here as a
DEAD-END LIST so the next person does not re-derive them under time pressure:

| Attempted procedure | Why it does not hold |
| --- | --- |
| Remit + receipts BEFORE arming | `broadcastGlobal`'s only day-state gate is `dailyGlobalFinalized`; arming is irrelevant to it. A pre-arm application used to spend that day for propagation; since #1944 it does not — `_applyBroadcastV2Core`'s replay installs `armedFromDay` on a mirror that has none — so this row's remaining force is the first sentence, not the day cost. |
| Pause, fund the candidate, unpause, broadcast | `broadcastGlobal` accepts ANY finalized day, so unpausing re-opens every other unfunded finalized day at once. |
| Reconcile every broadcastable day first | An applied-but-unfunded day is ALREADY open and pausing Base cannot close it; and `finalizeDay` is permissionless, so new broadcastable days can appear after the inventory. |
| Contain the destination's claim path meanwhile | `AdminFacet.pause()` on the mirror stops `claimInteractionRewards` and does NOT stop funding: `onRewardBudgetReceivedD7` is deliberately not `whenNotPaused` (migration mode, design §5c), and neither is the broadcast apply, so the days already in flight can be funded while claims are stopped. The procedure fails at the unpause instead. Unpausing is never atomic with the check that every applied day is funded: `finalizeDay` is permissionless, so a day finalized and broadcast after that check is applied but unfunded when claims reopen. That is row 3's inventory gap, moved to the mirror, and holding broadcasts back with a messenger pause only moves it to that unpause (row 2). The pause is also the Diamond's single global flag, so for as long as it is held it halts every other `whenNotPaused` path on that chain, lending and the mirror's own `closeDay` reports included. |
| Safe-only executor + fresh reconciliation before execution | Restricting the executor controls only WHO unpauses. It does not make reconciliation and unpause atomic, and `finalizeDay` — permissionless and not routed through the paused messenger — lets a new unfunded day be created after the inventory, including by front-running the Safe's own unpause. |

*(Scope, #1944 consequence 1: every row above, and the one safe branch below,
concern a mirror WITHOUT the day delivery gate — one on facets that predate it,
which no fresh deploy is. A mirror carrying the gate closes the race the rows try
to close by holding the day itself and needs no paused-mesh branch of its own; but
the branch is MESH-WIDE, so any other reachable mirror without the gate still holds
the whole mesh to it.)*

**So there is ONE safe branch, and it is MESH-WIDE rather than per-mirror: while
ANY REACHABLE mirror lacks the per-day funding property below, keep the reward
messenger PAUSED for the whole mesh, reconcile every outstanding broadcast
message to a SAFE state — not delivered and provably not re-executable, or
delivered and its day FUNDED (or that destination secured) — and run no post-arm
propagation at all.**

Three parts, and each was added because leaving it out was tried:

- **REACHABLE** is the definition given at the head of this step — a live
  outbound lane and any of destination-list membership, expected-source
  membership, or a V3-clock standing day (applied or not, per #1944).
  Deliberately NOT restated
  here: the two copies of it drifted apart three times during review, so this
  bullet points at the one statement instead of paraphrasing it.
- **Reconciliation of outstanding broadcasts is part of the branch, not a
  footnote — and "terminal" is not the test.** The pause does not reach a
  broadcast already dispatched, and pausing the destination's ingress leaves it
  failed and manually re-executable rather than cancelled. But a SUCCESSFUL
  delivery is terminal too, and it is the one that opens that day's claim gate:
  an applied-but-unfunded day keeps paying from unrelated custody while the Base
  sender sits paused. So each outstanding message must end in one of two states —
  **not delivered and provably not re-executable**, or **delivered and its day
  FUNDED** (or that destination's claim path secured / the per-day property
  enforced there). An earlier revision required only a terminal state, which
  labels the continuing loss as safe.
- **The condition is a PROPERTY, not "#1566 is closed".** See below.

It cannot be scoped to the unfixed mirror, and an earlier revision implied it
could. The sender's pause is GLOBAL — unpausing it to serve the fixed mirrors
re-enables every broadcast entry point at once. And `broadcastGlobalTo` does not
consult `getBroadcastDestinations()`: it takes `destChainId` as a parameter,
asserts only that the day has standing there, and sends. So dropping an unfixed
mirror from the destination list does not protect it — anyone can target it
directly for any day with historical standing.**

**Teardown exemption — an unfixed mirror whose LANE is gone is not reachable and
must not block the mesh.** `broadcastDayV3Single` dispatches through
`CcipMessenger.quoteMessageFee` / `sendMessage`, and `_resolveDestination`
reverts before any send when the lane has been decommissioned:
`UnconfiguredChain` on a cleared `chainSelectorOf`, `NoRemoteMessenger` on a
cleared `remoteMessengerOf`, or `UnsupportedByRouter` when the router no longer
supports the selector. So a mirror can be taken out of the block by a
genuine teardown — but the exemption must be keyed to what GOVERNANCE controls.

Require, for that chain: **EITHER** protocol-owned lane field cleared —
`chainSelectorOf[chainId] == 0` **or** `remoteMessengerOf[chainId] ==
address(0)`, since `_resolveDestination` reverts on either alone
(`UnconfiguredChain` / `NoRemoteMessenger`) and both setters clear
independently, so demanding both would hold the mesh over an already-dead lane —
**and** the chain absent from `getBroadcastDestinations()` (which closes the
fan-out path the standing check never guards) **and absent from
`getExpectedSourceChainIds()`** (which stops it acquiring new standing from its
next accepted report). The exemption must negate every disjunct of the
definition, not the one being discussed — and each condition should be no
stronger than what actually makes the path unreachable. Either cleared mapping already
makes `_resolveDestination` revert before the router is consulted.

**Do NOT require `isChainSupported` to be false.** That is the CCIP router's
state, not ours: it reflects whether the router has an on-ramp for the selector,
and governance cannot clear it. Requiring it would make the exemption
unsatisfiable whenever Chainlink still supports the destination — holding the
mesh paused over a lane we have completely decommissioned. Router non-support is
an additional blocker where it happens to hold; it is never a condition of the
exemption. An earlier revision said "read all three back as cleared", which had
that defect. That is
expensive — it stops all reward messaging on that messenger and leaves the mirror
unarmed — and it is the only option in the list above that does not fail to an
argument already written down. Prefer arming a mesh whose mirrors carry the
property; where that is not yet true, the mirror waits.

Two mechanical facts that survive whatever branch is taken:

- **The pause does not reach a broadcast already IN FLIGHT.** It blocks future
  sends on that messenger instance; a CCIP message dispatched a moment earlier
  still reaches the mirror and applies the day. Pausing the mirror's ingress
  does not cancel it either — the delivery is left FAILED and manually
  re-executable, so it stays hazardous rather than being resolved.
- **A queued unpause on an open-executor Timelock is public.**
  `DeployTimelock.s.sol` defaults `TIMELOCK_EXECUTOR` to `address(0)`, so anyone
  may execute once the delay expires. Scheduling late and watching for trouble
  is not a mitigation: cancellation cannot outrun an attacker who executes the
  ready operation themselves. An unpause that names its
  pause (`unpauseIfPauseCount(uint64)`) stops working only once that pause has
  been lifted and a new one placed, so it is no mitigation here either.

Whether or not the pause is used:

- **Pick a propagation day and confirm its state per mirror immediately before
  broadcasting.** Call `RewardReporterFacet.getBroadcastV2Applied(dayId)` on
  each mirror.

  **`true` NO LONGER means the day is spent for arming** (#1944, 2026-09-01).
  It once did, and this line said so; the replay branch now installs `D*` on a
  mirror that has none, precisely so a third party applying a day first cannot
  render that mirror unarmable. An applied day is therefore still a usable
  propagation day over an authenticated V3 wire. The readback remains worth
  doing — it tells you whether the broadcast will take the fresh path or the
  replay path, which is what you are reconciling afterwards — but it is no
  longer a go/no-go on arming. Do this as a readback in
  the same sitting as the broadcast, not from notes taken earlier: any third
  party can apply a finalized day in between.

  **Check the getter is routed on that Diamond first** (`cast call` it, or
  `DiamondLoupeFacet.facetAddress` on its selector). It was added by **#1944**
  and reaches a deployment only through a facet refresh, so a Diamond that
  predates the refresh reverts `FunctionDoesNotExist`. On such a Diamond the
  only source is the mirror's LOGS — a `RewardBroadcastV2Applied(dayId, …)`
  event for that `dayId` means the day has been APPLIED. Since #1944 that no
  longer means it is spent for arming: a replay installs `D*` on a mirror
  that has none. The readback still tells you which branch a broadcast will
  take, which is what you reconcile afterwards.

  **Prefer the readback wherever it is available, and treat a log scan as the
  degraded path.** A scan that silently misses a page — provider retention,
  block-range caps, a truncated response — reports "not applied", which is the
  one wrong answer that burns the candidate day. The readback has no such
  failure mode. Note the stakes are lower than they were: a missed page
  reports "not applied" for a day that IS applied, and since #1944 an applied
  day is still usable, so the wrong answer costs a reconciliation step rather
  than the candidate.
- **Have alternates ready.** Identify several eligible pre-`D*` days before
  arming, not one. They no longer have to be unapplied.
- **Keep the finalize→broadcast interval short**, since finalization is what
  makes a day broadcastable by anyone.
- **All days applied is NO LONGER an exhaustion case** (#1944). A replay of
  an applied day installs `D*` on a mirror that has none, so rebroadcast one
  of them. Genuine exhaustion is narrower: a rotated-away era whose legacy
  wire cannot arm, or a lane that is gone. Those remain protocol questions
  rather than runbook steps.

**⛔ On a mirror that does not run #1566's fix, an early broadcast is a
FUND-LOSS exposure, not a UX one — and an earlier revision of this paragraph asserted the opposite.** The
claim gate opening ahead of its funding does not simply revert on an empty
balance: `LibVpfiRecycle.backingPosition` derives `unearmarked` from
`balanceOf(address(this))` less the bucket, the stranded-recovery reservation and
the recovery position — and NOT less the other owners of that same balance, which
its own enumeration says include a live swap-to-repay intent's
`custodialCollateral` and liquidation `fallbackSnapshot` custody. So a claimant
reaching an early-opened gate on an unfixed mirror can be paid out of borrower
collateral. Since broadcasting is independent of arming, this is reachable before
the ceremony's deploy-before-arm check is ever performed. Treat a finalized,
unapplied day on an active mirror that does not enforce the per-day funding property as an exposure to
contain now, not a hazard scheduled for the ceremony.

**One exception, and without it the wait never ends.** If the chosen day
allocates zero budget to a destination, `remitRewardBudget` closes it locally,
emits `RewardBudgetRemitted` with a zero message id and returns **without sending
a CCIP payload** — so that mirror will never emit `RewardBudgetRootReceived`. Waiting
for one there burns the propagation window and can run past an immutable `D*`.
A THIRD case sits between those two, and the fan-out advice above does not
reach it: if the chosen pre-`D*` day was grace- or force-finalized without a
mirror's report, `_planDay` sees no included-chain budget, returns no close at
all, and `remitRewardBudget` reverts `NothingToRemit` — so there is neither a
receipt nor a zero-message close to observe. **Do not read that revert as permission to broadcast.** `NothingToRemit` means
the day carries no budget FOR THAT DESTINATION — not that opening its gate is
harmless. On a mirror whose reward facets predate #1944, a pre-`D*` day is priced
from the fixed schedule rather than from the per-destination slice, so an active
mirror holding local entries will pay against a day it was never funded for.
Since #1944 a mirror on the refreshed reward facets prices every stamped day from
Base's stamp, armed or not — zero for a destination excluded from the day, the
reduced floor for a day stamped while the fresh allocation ran short — so there
such a day prices to zero; that fix is not behind the delivery gate. **Choose a
day every destination was included in** regardless. That is the only safe
resolution for a mirror on older facets, and it also avoids the
`broadcastGlobalTo` restriction below.

**A pre-`D*` day cannot produce a zero-total close at all** — the plan returns
before setting one and the remit reverts, so there is nothing to observe and
nothing to treat as satisfied. That is why the propagation day must give every
destination a NON-ZERO remittable slice: there is no benign zero case here to
fall back on. The zero-close exception below applies to ARMED days only: its
stamped payable budget is zero, so opening its gate funds nothing and strands
nobody. Confirm the zero-total close in the emitted event rather than assuming
it.

*(On every mirror carrying the gate, #1944 consequence 1, the remit-first order IS
enforced by the mirror — a day broadcast first is held until its delivery
lands — and it becomes a liveness preference. The paragraph below governs only a
mirror whose facets predate the gate.)*

The remit-first order is not a preference. The broadcast **opens the mirror's
claim gate**, and it does so independently of the keeper's remittance cron — so a
day broadcast before its budget lands opens claims against funding that has not
arrived. **On a mirror that does not enforce the per-day funding property that is a fund-loss path, not a
revert**: the payout is measured against a balance whose other owners include
borrower collateral (see the containment note in the propagation section). Where
that property IS enforced, the harm reduces to users hitting an empty balance until
funding arrives. The keeper narrows that gap on a best-effort basis
and does not close it, which is exactly why a MANUAL broadcast has to remit
first. A replay of an already-applied day **does** install `D*` on a mirror
that has none (#1944), so the day you broadcast no longer has to be one the
mirrors have not seen — this sentence said it did until 2026-09-01. Choosing
an unseen day is still the cleaner operation, because a fresh apply
reconciles in one step, but it is a preference now rather than a
precondition.

Then read `D*` back on every mirror, with days to spare:

```
RewardAggregatorFacet.getGovernorCommitState()   # → (armedFromDay, outstandingFresh, outstandingRecycled, paidOutRecycled)
```

`armedFromDay` is `0` while unarmed. Governance **cannot postpone `D*`**, so have
the contingency written down before you arm: a mirror that misses the day keeps
its claims halted until CCIP delivery recovery or manual re-execution restores
the broadcast.

The flags were set and tail-confirmed in step 3g, deliberately: a chain running
without all three leaves reports and acks inert and stalls multi-chain funding,
and that is not something to discover once `D*` is immutable. Re-check the tail
here only to confirm the armed-day passes are running against the new state.


### Step 6 — the RL-3 horizon knob (M7.2), separately gated

```
ConfigFacet.setRewardClaimHorizonDays(<days>)      # ADMIN_ROLE
```

**It defaults to zero, and zero means the expiry/sweep path is dark.** A
ceremony that stops at Step 5 leaves it that way — which is a coherent state,
but an operator who marks recycling "activated" without noticing will believe
RL-3 is live when nothing sweeps.

**Precondition — the keeper's horizon heartbeat (#2517) must be deployed and
verified on the chain first.** An entry's executable-time accumulator advances
only when something touches it (`sweepExpiredInteractionRewards`,
permissionless), and the spec assigns that heartbeat to the platform keeper.
Armed without it, nothing expires, no final notice is filed and the knob reads
as live while the path is dark (Codex #2489 r14).

The heartbeat is the keeper pass `rewardHorizonHeartbeat`, armed by
`REWARD_HORIZON_HEARTBEAT_ENABLED` (on top of `KEEPER_ENABLED`). It runs
hourly at :44 and touches every live reward entry about every 12 hours. While
the knob is dark it only discovers entries (and touches those whose removal has
begun), so arm it BEFORE this step and let it run. "Verified" means, on that
chain, from the keeper machine's journal:

1. a `rewardHorizonHeartbeat chain=<id> horizonDays=0 discovered=…` line every
   hour carrying `discovery=caught-up`, with `due` and `read` equal and no
   `failed` line — discovery has reached the end of the reward sequence and the
   queue is being read in full. `discovery=behind (next id N)` means a long
   history is still being caught up (about 1,000 ids an hour): wait for
   `caught-up`, since entries not yet discovered are in no queue and no alert;
2. after arming the knob, the next due run shows `touch=N landed=N` with no
   `reverted`, and the indexer files `RewardEntryHorizonStamped` for the
   claimable entries it touched;
3. no `horizon-overdue` or `horizon-refused` ops alert open for the chain.
   `horizon-overdue` names entries not reached for 24 hours, whether their
   touches are not landing or the chain has more live entries than the pass
   reaches (about 3,600 per 12-hour heartbeat; the alert states the figure).

A `horizon-paused` alert after arming is not by itself a fault: it names
entries whose clock did not advance across two landed touches, which is what an
owner who cannot currently claim (a drought, the pool cap, a sanctions bar)
looks like. Read it against the claim posture before treating it as one.

**Read back the RL-4 allocation weights — and do it BEFORE Step 4, not here.**
The register is consulted during armed-day finalization independently of the
horizon knob, so on a deployment that defers Step 6 this check never runs before
`D*` and a stale non-zero split quietly earmarks user-reward runway from the
first armed day. It is described here because it belongs to M7.2's posture; it
must be PERFORMED alongside the other pre-arm readbacks in Step 3.

The requirement: The required dormant posture is
`[keeper 0, reserve 10000]`. On a Diamond that was upgraded or rehearsed,
`recycleRegisterKeeperBps` may already be non-zero, and nothing in this ceremony
restores it — once armed-day finalizations run, the register earmarks part of the
realized margin into the keeper budget, removing it from fundable user rewards
while the operator believes the default allocation is in force. Read it back, and
ratify explicitly if it is not zero.

It is separate from Steps 1-5 on purpose: it carries **its own** preconditions,
and setting it ad hoc later is how those get skipped. Every one of them is
checked before the setter is scheduled. The two UX safeguards in the first
bullet are proven on Anvil before arming and re-verified live right after,
because neither can appear on a chain before the knob is set. The other
preconditions must be verified live first:

- **both** ratified RL-3 UX safeguards — the free-channel pre-expiry notice in
  the in-app notification centre **and** the claim-centre countdown surface.
  Notice alone does not satisfy the ratified safeguard: a user has to be able to
  see when claimable rewards become terminally sweepable.

  **Neither can be seen live before arming.** While the knob is zero no entry has
  a clock, so the countdown has no date to show, and no sweep can emit the
  final-notice event the inbox row comes from. Requiring them "live first" asks
  for something that cannot exist yet. They are therefore checked twice, in
  this order:

  1. **Before arming, on Anvil.** The connected app's e2e spec
     `apps/app/e2e/tests/54-reward-claim-horizon.spec.ts` (#3207) must be green
     in CI on the commit the deployed app was built from. It sets a 180-day
     horizon on the repository's own contracts and drives a real reward entry
     through both safeguards. The Claim Center shows the `getRewardEntryExpiry`
     estimate as its countdown. Then the bell shows the final-notice row, which
     the indexer's own planner derives from the real `RewardEntryExpiryArmed`
     log, and later the removal row from `RewardEntryExpiryBegun`. A red or
     skipped run blocks this step.
  2. **Right after arming, live, in the SAME ceremony.** Once the setter has
     executed and `getRewardClaimHorizonDays` reads back, wait for the first
     heartbeat that stamps entries (item 2 of the heartbeat check above). Pick
     the first entry it touched and open the deployed Claim Center as that
     entry's owner, or read the same views the page reads. Confirm the
     countdown states that entry's `getRewardEntryExpiry` date.

     The notice cannot be seen yet: a freshly stamped entry reaches its final
     notice only after a full horizon of executable time. Confirm the
     indexer's side of it instead. The indexer must run the release that maps
     `RewardEntryExpiryArmed` and `RewardEntryExpiryBegun` to owner rows
     (`/notifications/<owner>` answers on that release). Record a follow-up for
     the ceremony's owner to open the bell when the first entry's
     `RewardEntryExpiryArmed` lands. If either check fails, schedule
     `setRewardClaimHorizonDays(0)` through the Timelock on every chain where
     the knob was set (zero is the dark reset). Then treat the step as not
     done.

  **Why checking after arming is safe.** A removal comes only after the full
  90-day notice period has also accrued on top of the horizon. So from the
  first stamp, nothing can be removed for at least the horizon plus 90 days of
  executable time. That is the window in which a failed live check is found
  and the knob is reset to zero before any entitlement is affected. The same
  holds for the deferred bell check. When the first final notice lands, that
  entry still has its whole 90-day notice ahead of it. The bell is checked in
  that time, and a failure is fixed or the knob reset before the entry can be
  removed.
- the **same mesh gate as arming** — rewards Base-only / dark on mirrors, OR M3
  complete. Mirror expiry credits land in local buckets Base can neither count
  nor consume until B′, so activating across an incomplete mesh strands them;
- **#1499 CLOSED, and its fix deployed on every reward chain** — not merely
  "the shared definition exists". While the expiry predicate and the claim gate
  measure different quantities, executable time accrues for claims that currently
  revert, so restored funding lets the next sweep expire entitlements on stale
  elapsed time. Assert the deployed code slice per chain, as Steps 1 and 4 do;
- **#1566 CLOSED and its fix deployed ON EVERY REWARD CHAIN** — per chain, the
  same way the #1499 bullet above is worded and for the same reason: this setter
  is a LOCAL write scheduled on each chain (see the closing note of this step),
  so a mirror can receive the horizon while running its own expiry sweep against
  its own balance-based backing. A Base-only verification does not satisfy this.
  It is also the same gate Step 4 carries, and it
  belongs here TOO rather than only there. Step 4's version (Gate A) reads *"Do
  not arm a Diamond until the fix is DEPLOYED on it"*, which binds arming. This step is deliberately separate and can be performed later,
  ad hoc — which is precisely the route by which a precondition gets skipped, and
  the reason this list exists. While payouts are bounded by un-earmarked BALANCE
  rather than by funding delivered for rewards, the bucket's backing shares one
  fungible balance with claimants that include **user collateral**
  (`LibVpfiRecycle`'s custody enumeration lists a live swap-to-repay intent's
  `custodialCollateral` and liquidation `fallbackSnapshot` custody, and says
  outright that a payout drawing on them spends a BORROWER's collateral).
  Turning on the sweep moves more value through that shared balance, so enabling
  RL-3 ahead of #1566 widens the exposure the arming gate was written to hold
  shut. Deferring Step 6 does not defer this.

The setter range-checks a non-zero value against the configured minimum, so a
too-short horizon reverts rather than silently truncating a user's window.

**It is a LOCAL write with no broadcast.** Unlike `D*`, nothing propagates this:
the setter writes the calling Diamond's storage and emits. Setting it on Base
alone leaves every mirror at the zero/dark default, so mirror entries never
accrue toward expiry and never sweep — while the ceremony looks complete.
Schedule it through the Timelock **on every reward chain**, and read
`getRewardClaimHorizonDays` back on each.

## Testnet rehearsal

Before mainnet:

- Deploy all three Safes on Sepolia / Base Sepolia / Arb Sepolia /
  OP Sepolia / BNB Testnet / Polygon zkEVM Cardona at the same address
  as the intended mainnet ones (via CreateCall).
- Walk the **per-chain handover** steps 1–6 above (Deploy the Timelock →
  Readback verification) end-to-end against each testnet Diamond with
  `TIMELOCK_MIN_DELAY=3600` and `TIMELOCK_STANDARD_DELAY=3600` (1h) to compress the rehearsal.
- Confirm `GovernanceHandover.t.sol` passes against each testnet fork
  before re-deploying with the mainnet waits (48h restart, 7 days standard).

## Known trade-offs

- **48h on unpause is long.** The alternative (a Guardian unpause
  surface) lets a compromised Guardian re-open an incident mid-
  response. We accept 48h as the cost of a single trust assumption.
- **7 days on every other change is long.** An urgent fix can run at 48h,
  but only with both Safes: the Governance Safe proposes and the Pauser
  Safe approves that exact operation. That makes the two Safes a known
  two-party trust, which holds only while their signers are independent.
- **Timelock can't block a Safe-signer compromise.** If N-of-M Safe
  signers are compromised the attacker can schedule any call. Mitigation
  is social / operational: off-chain alerts on `CallScheduled` events
  give the full wait (7 days for anything but a restart or an urgent fix the
  Pauser Safe approved) for white-hat cancellation via the Safe's CANCELLER_ROLE
  (held by the Safe itself).
- **Open execution vs Safe-only execution. The DEPLOYED default is OPEN, not
  Safe-only** — `DeployTimelock.s.sol` reads
  `vm.envOr("TIMELOCK_EXECUTOR", address(0))` and sets `executors[0] = executor`,
  so omitting the variable grants `EXECUTOR_ROLE` to `address(0)`. An earlier
  revision of this bullet said the default was Safe-only; an operator who
  believed it would leave every scheduled operation publicly executable at delay
  expiry, which the reward-messenger unpause procedure depends on NOT being the
  case. Open execution (executor
  = `address(0)`) means anyone can execute after delay; useful if the
  Safe is unavailable, but removes a cancellation checkpoint. **Set
  `TIMELOCK_EXECUTOR` to the Safe explicitly if you want Safe-only execution —
  it is not what you get by default.** An earlier revision of this bullet ended
  by saying the current default was Safe-only, contradicting its own opening two
  sentences after they were corrected.

---

## Treasury and founder distribution policy

This section captures the protocol's chosen approach to treasury
management and how founders / the operating company capture
protocol value. Decisions here have outsized securities / tax /
operational implications, so the reasoning is recorded rather than
the design just being a code reference.

### TL;DR

| Question | Answer |
|---|---|
| Where do operating fees accumulate? | Diamond as treasury (since #3569: the current vault code's `TREASURY` names the Diamond); per-token in `treasuryBalances[asset]`, counting only fees that actually reached the Diamond. Mainnet's planned topology is an external multisig instead. |
| When are accumulated fees converted? | Aggregated, threshold-or-time-triggered. NOT per-tx. |
| What do they convert to? | A fully governance-configurable target-allocation list of `(asset, %)` entries (`s.treasuryConvertTargets`) — no hardcoded reserve set. |
| Does any cut auto-route to a "founder address"? | **No.** This is the load-bearing design choice. |
| How do founders capture value? | (1) Genesis VPFI grant, vested 4 yr / 1 yr cliff via a `VaipakamVestingWallet`. (2) A founder **salary stream** (`PayrollFacet`) — a fixed governance-budgeted wage paid continuously from the treasury. (3) Discretionary governance-approved operating budget for ongoing team work. |

### The pattern we're NOT adopting (and why)

The original T-056 sketch was: convert treasury tokens to a target
mix, and on every conversion send a hardcoded founder's-cut
percentage to a `.env`-configured address. Reviewing this against
the major-protocol pattern surfaced four converging reasons to drop
it:

1. **Securities exposure.** Auto-routing protocol-fee revenue to a
   hardcoded insider address strengthens the SEC's "efforts of
   others" prong of the Howey test. Discretionary, governance-
   approved distributions are dramatically safer. Multiple 2023-2024
   SEC actions (Coinbase staking, Kraken staking, BlockFi) cited
   automated revenue-distribution-from-user-activity as a key
   factor.

2. **Tax fragility.** Every fee accrual = a separate realization
   event for the founder. Hundreds-to-thousands of taxable receipts
   per year in many tokens creates a reporting nightmare. Aggregated
   periodic distributions = one event per cycle, clean treatment.

3. **Operational fragility.** V3-fork DEX's 2020 "Chef Nomi" episode
   is the textbook cautionary tale: the protocol had a hardcoded
   `developerFund` that auto-collected 10% of SUSHI emissions. The
   pseudonymous founder withdrew ~$14M to a personal address three
   weeks after launch. Community uproar; founder eventually
   returned it; V3-fork DEX restructured to multisig / DAO control. The
   pattern itself is fragile even with good actors.

4. **Sanctions surface.** A hardcoded founder address creates a
   permanent target. Erroneous flagging (which happens — see the
   2022 Tornado Cash dust attack on hundreds of unrelated wallets)
   would freeze protocol revenue or worse. Multisig + governance =
   recoverable.

### Industry survey (2026)

A scan of protocol allocations and fee-routing across major DeFi
venues found unanimity on two points: founders get **upfront
genesis allocations vested over 3-5 years**, and operating fees
**never auto-route to a founder address**.

| Protocol | Genesis founder/team allocation | Vesting | Per-tx auto-route to founders? |
|---|---|---|---|
| Uniswap | 21.5% team + 17.8% investors | 4 years | No |
| a major DeFi protocol | Team allocation upfront | 4 years | No (fees → Ecosystem Collector → governance) |
| a major DeFi protocol | Founders received governance token at genesis | Multi-year | No (Foundation dissolved 2021) |
| Curve | 30% shareholders + 3% employees + 2% early users | 2-5 years | No |
| a major DeFi protocol | 24% founders + 22.25% investors | 4 years | No |
| Synthetix | Team / advisors at genesis | Vested | No (SCCP-approved budget) |
| a yield aggregator | 0% founder originally; later 6,666 YFI for treasury+team via gov vote | n/a / multi-year | No |
| dYdX | Employees + investors + community | Multi-year | No (v4 fees → validators / stakers) |
| 1inch | 18% team + 21% investors | 4 years | No |
| a liquid-staking protocol | Team + investors at genesis | Multi-year | No (10% fee → operators+DAO, never founders) |
| Balancer | Founders + devs + investors + advisors | Multi-year | No |
| Convex | 3.3% team + 9.7% investors | 1-3 years | No |
| GMX | 30% founders & team | Vested | No (fees → GMX stakers + GLP LPs) |
| a yield protocol | 16% team + 7% advisors | Vested | No |
| a stablecoin protocol | Founders at genesis | Vested | No |

What protocols **do** auto-route per-tx — but only to **token
holders** (which includes founders proportional to their
holdings, not as a special insider class):

- **Curve**: 50% of swap fees auto-distributed to veCRV stakers.
- **GMX**: 30% of trading fees to GMX stakers, 70% to GLP LPs.
- **V3-fork DEX xSUSHI**: 0.05% of every swap to xSUSHI stakers.
- **a liquid-staking protocol**: 10% of staking yield, half to node operators, half
  to DAO treasury.
- **Maker**: surplus → governance token burn (deflationary; benefits all
  holders).

The legal distinction is meaningful: distributing to **token
holders** = "protocol mechanics benefiting all participants
proportional to their stake." Distributing to a **hardcoded
founder address** = "ongoing payment from user activity to an
insider." The first is treated like a coupon-paying instrument;
the second looks like an ongoing unregistered securities offering.

### Vaipakam's chosen approach

**Founder value capture (genesis):**

- VPFI allocation determined at TGE per the tokenomics document.
- Vested via a Sablier / Hedgey / custom linear-vester contract;
  recommended shape: 4-year linear unlock with a 1-year cliff.
- Funded ONCE at TGE from the protocol token reserve.
  Decoupled from operating revenue mechanics.
- Founders capture protocol success identically to any other
  VPFI holder — their tokens benefit from buyback-and-burn /
  staking-pool distributions / treasury-funded growth.

**Operating budget (post-launch):**

- Founding team's ongoing work funded via per-quarter or
  per-milestone discretionary governance grants from the
  converted treasury.
- Modeled on a major DeFi protocol Companies / a yield aggregator yTeam / BGD Labs. Each grant
  proposal lists scope, deliverables, and budget; governance
  votes; payout flows from treasury.
- This is the only ongoing revenue-coupled compensation route.
  It is discretionary, transparent, and controllable.

**Treasury accumulation + conversion (T-056):**

- Diamond is the treasury. Fees accrue per-token in
  `treasuryBalances[asset]` as today.
- Conversion to ETH / WBTC / VPFI per admin-configured mix
  fires when EITHER the accumulated USD-value crosses
  `treasuryConvertUsdThreshold` for any input token, OR
  `treasuryConvertMaxIntervalDays` has passed since the last
  conversion (whichever first). Aggregated, NOT per-tx.
- Routing through 1inch / 0x aggregators (reuse the liquidation
  swap router). Slippage-bounded via per-token `minOut` arg.
- Phase 1: admin role triggers manually.
  Phase 2: timelock-gated.
  Phase 3: governance-proposal-triggered.

**Token-holder distribution from converted treasury:**

- Per-cycle, governance proposes how the converted ETH / WBTC /
  VPFI is split between:
  - Operating budget for the team
  - VPFI buyback-and-burn (deflationary; benefits all holders)
  - Staker rewards (boost the existing 5% APR pool)
  - Treasury runway / strategic reserves
- This split is the lever governance uses to balance ongoing
  team compensation against VPFI-holder returns.

### Pre-TGE prerequisites

Before any of this goes live, the following need a securities
lawyer's sign-off:

1. **Genesis allocation distribution** (founder %, employee %,
   investor %, community %).
2. **Vesting schedule contract** — SAFE-T, Sablier, Hedgey, or
   custom — chosen, audited, deployed.
3. **The treasury convert function's eligibility for
   non-securities treatment** — the function operates on
   protocol-collected fees only, with no path to a hardcoded
   insider address; this should be straightforward but document
   the design rationale formally.
4. **The discretionary-governance-budget mechanism** for ongoing
   founder team compensation — documented in a charter that makes
   clear governance retains discretion (no automatic payouts).

### Why this isn't future-flexible-only

Some protocols try to keep options open by deferring this design.
Vaipakam should NOT do that. The "we'll figure out founder
distribution post-launch" path tends to result in either (a) bolted-
on hardcoded routes that look like insider-deals, or (b) governance
inertia where the team can't easily get paid, leading to attrition.
Specifying upfront — genesis vest + governance budget — is the
clean path.

### As-built (T-600 — shipped 2026-05-16)

The contract layer landed under T-600 (PR #25, branch
`feat/t600-treasury-founder-comp`). Where the as-built differs from
the plan-stage prose above, this subsection governs. Full detail:
[`../DesignsAndPlans/TreasuryFunctionalSpec.md`](../DesignsAndPlans/TreasuryFunctionalSpec.md)
(auditor) and `TreasuryExplainer.md` (plain-language).

**Conversion — `TreasuryFacet.convertTreasuryAsset(tokenIn, perTargetCalls, minOuts)`.**
One input asset per call (a keeper loops off-chain). The target
allocation is the governance-configurable `s.treasuryConvertTargets`
list — set atomically by `TreasuryFacet.setTreasuryConvertTargets`,
which is the single lever for **add / remove / reweight** a reserve
asset and validates `Σ bps == 10000` on every write (1–8 entries, no
zero address, no duplicates). Eligibility (USD-value OR max-interval)
is unchanged; thresholds via `setTreasuryConvertThresholds`. Requires
Diamond-as-treasury mode (the CURRENT vault code's treasury is the
Diamond, #3569). **Governance op:** to change the reserve
mix, submit the complete new `(asset, bps)` list to
`setTreasuryConvertTargets`.

**Conversion price protection (#3414).** Each swapped leg is held to a
minimum output the Diamond derives on-chain: the oracle value of the
leg less `SaleFloorFacet.swapFloorBps` (the forced-sale market rule:
the depth-tier figure when the pair is deep and calm, otherwise the
full liquidation slippage cap). `minOuts[i]` can only raise that
minimum, so pass 0 unless you want a tighter fill. A leg with no
current price reverts `TreasuryConvertUnpriced`; a distrusted price
reverts with the oracle's divergence error. Each leg emits
`TreasuryConvertLeg` with the floor it was held to.
**Governance op:** for a large balance, set a per-token tranche cap
with `TreasuryFacet.setTreasuryConvertMaxTranche(token, cap)` (raw
units; 0 = whole balance) so each call sells at most `cap`.

**Treasury multisig procedure (owner decision 2026-11-09).** Where the
treasury is an external multisig (the planned mainnet topology), the
Diamond holds no convertible balance and the multisig converts its own
holdings. It converts ONLY through batch or intent auctions (solvers
compete to fill, so there is nothing to sandwich) or a time-weighted
schedule, in tranches, from the Safe — never a plain public-mempool
swap.

**Founder salary — `PayrollFacet` (the new Layer 2).** The plan above
listed only genesis-vest + discretionary budget; the as-built adds a
**continuous salary stream**. `createPayrollStream` / `fundPayrollStream`
/ `setPayrollRate` / `setPayrollStreamPaused` are ADMIN_ROLE → Timelock;
`withdrawSalary` is beneficiary-only. A stream pays out only what
governance has explicitly funded (`withdrawable = min(accrued, funded)
− withdrawn`) — it is a salary, structurally NOT an automatic
revenue share. **Governance op:** each budget period, call
`fundPayrollStream(streamId, amount)` to top the stream up.

**Vesting — `VaipakamVestingWallet`.** One per grantee; cliff +
linear. Funded once at TGE via `TreasuryFacet.mintVPFI`. The genesis
funding actions remain gated on the pre-TGE securities-lawyer
sign-off (see "Pre-TGE prerequisites" above); `DeployFounderVesting.s.sol`
enforces the gate (`CONFIRM_TGE_FUNDING=YES`).
The script keeps one wallet per beneficiary in
`contracts/deployments/<chain>/vesting-wallets.json`: the funding run mints
into the wallet recorded there and refuses to create a second one, a grant
or schedule other than the recorded one, and a wallet that already has its
grant. Commit that file after the run that creates the wallet.

### Cross-references

- T-600 / T-056 in [`../ToDo.md`](../ToDo.md); card #4 on `@vaipakam-labs` is the live tracker.
- [`../DesignsAndPlans/TreasuryFunctionalSpec.md`](../DesignsAndPlans/TreasuryFunctionalSpec.md) — auditor functional spec.
- [`../DesignsAndPlans/TreasuryAndFounderDistribution.md`](../DesignsAndPlans/TreasuryAndFounderDistribution.md) §12 — as-built design record.
- [`../internal/Tokenomics.md`](../internal/Tokenomics.md) for
  the genesis VPFI allocation breakdown (when it lands).
- The treasury is the `TREASURY` endpoint of the vault code (#3569;
  the old `s.treasury` field and `AdminFacet.setTreasury` are gone).
  Diamond-as-treasury means the current vault code names the Diamond.
  Moving it is a vault code change on the `VaultBeacon`, owned by the
  Timelock — see [UpgradeSafety.md](UpgradeSafety.md), "Moving the
  treasury (#3569)".
- T-051's `protocolTrackedVaultBalance` counter (per-user) +
  `treasuryBalances` (per-token treasury accrual) are the two
  ledgers that keep operating-fee accounting separate from
  unsolicited dust at the Diamond level.
