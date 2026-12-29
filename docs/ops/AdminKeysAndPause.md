# Admin Keys and Pause Process

Defines, for mainnet:
- Which keys hold which role on the Diamond.
- Required topology (multisig, timelock).
- Who can pause, and what a pause does.
- Key-rotation procedure.

Non-mainnet deployments may simplify to a single EOA for speed, but **must** keep the same role separation (ADMIN ≠ PAUSER ≠ EMERGENCY_REVOKER at minimum).

---

## Role map

Roles defined in `LibAccessControl.sol`:

| Role | Constant | Grants on init | Guards (selected) |
|---|---|---|---|
| `DEFAULT_ADMIN_ROLE` | `0x00` | Deployer on init, then rotated to the admin timelock (D1, #934) | Can grant/revoke every other role, `transferAdmin` |
| `ADMIN_ROLE` | `keccak256("ADMIN_ROLE")` | Deployer on init | `AdminFacet.setZeroExProxy/setallowanceTarget/setKYCEnforcement/addSwapAdapter/removeSwapAdapter/reorderSwapAdapters/setPancakeswapV3Factory/setSushiswapV3Factory`, `RewardReporterFacet.set*`, `RewardAggregatorFacet.setExpectedSourceEids`. (No treasury setter since #3569: the treasury is fixed in the vault code and moves only through the `VaultBeacon`, whose owner is the Timelock.) |
| `PAUSER_ROLE` | `keccak256("PAUSER_ROLE")` | Deployer on init | `AdminFacet.pause / unpause`, `AdminFacet.pauseAsset / unpauseAsset` (the per-asset pause, bound by the rule in [IncidentRunbook §3.8](IncidentRunbook.md) — either `ADMIN_ROLE` or `PAUSER_ROLE` accepted to pause) |
| `KYC_ADMIN_ROLE` | `keccak256("KYC_ADMIN_ROLE")` | Deployer on init | `ProfileFacet.updateKYCStatus/updateKYCTier/updateKYCThresholds/setKeeperAccess/setLoanKeeperAccess` |
| `RISK_ADMIN_ROLE` | `keccak256("RISK_ADMIN_ROLE")` | Deployer on init | `RiskFacet.updateRiskParams` |
| `VAULT_ADMIN_ROLE` | `keccak256("VAULT_ADMIN_ROLE")` | Deployer on init | `VaultFactoryFacet.initializeVaultBeacon` (one-shot, at deploy), the aggregator-adapter admin. Vault code itself is no longer a role power: it changes only at the Timelock-owned `VaultBeacon` (#3204) |
| `EMERGENCY_REVOKER_ROLE` | `keccak256("EMERGENCY_REVOKER_ROLE")` | Never granted at init; `Handover.s.sol` grants it to the governance multisig | `AccessControlFacet.emergencyRevokeRole` only — removes a role immediately; never `DEFAULT_ADMIN_ROLE`, never from the Diamond owner |

No role covers the price settings: they live on the standalone price guard and
change only through its own delayed changes by its owner, the Timelock. The few
functions left on `OracleAdminFacet` belong to the ERC-173 owner. (An
oracle-admin role that gated nothing was removed in #5058.)

`DEFAULT_ADMIN_ROLE` is the admin of every other role (see `LibAccessControl.initializeAccessControl`).

Two rules keep the ERC-173 owner and the role root together (#906): ownership
moves only to a non-zero address that already holds `DEFAULT_ADMIN_ROLE`, and
`DEFAULT_ADMIN_ROLE` cannot be revoked from or renounced by the current owner.
So the order is always: grant the root, move ownership, then the old owner
gives up the root.

---

## Mainnet topology

### Required

| Entity | Purpose | Signer threshold |
|---|---|---|
| **Governance multisig** | The timelock's proposer. On the Diamond it holds **only** `EMERGENCY_REVOKER_ROLE` (D1, #934) — it cannot grant a role, move ownership or upgrade anything directly; every such action is a timelock operation. | 2-of-3 at launch. The launch signers are related to each other, so an outside signer will be added; see [Launch signers](#launch-signers-and-the-urgent-route) |
| **Admin timelock** (`VaipakamTimelock`) | ERC-173 Diamond owner and `DEFAULT_ADMIN_ROLE`, plus `ADMIN_ROLE`, `UNPAUSER_ROLE`, `KYC_ADMIN_ROLE`, `RISK_ADMIN_ROLE`, `VAULT_ADMIN_ROLE`. Queues every admin-impacting change with a delay. Self-administered (no external admin). | Proposer: governance multisig. Executor: open (after delay). Independent canceller: the pauser multisig. |
| **Pauser multisig** | Holds `PAUSER_ROLE` (pause, per-asset pause, and the stop of one of the six features, a sale venue included; it can start or lift none of them), and is the timelock's independent canceller. At launch it holds nothing else: it can pause, stop and cancel, and nothing more. Once the two Safes' signers are independent, the timelock may grant it `URGENT_APPROVER_ROLE` (approves one named urgent fix so it may run at the restart wait; it can never propose). | Fast-response on-call signers ([MainnetMultisigSetup A.2](MainnetMultisigSetup.md)) |
| **Deployer hot key** | Used for initial deploy + role transfer. **Revoked** within 24h. | 1 EOA, rotated per deploy |

### Timelock delay

- Two waits. **Standard: 7 days** for every operation (`standardDelay`, floor `STANDARD_DELAY_FLOOR`); `DeployTimelock` and the handover refuse less on a production chain. **Restart: 48 hours** (`getMinDelay`, floor `MIN_DELAY_FLOOR`) only for a fixed list of calls matched exactly: `unpauseIfPauseEpoch(uint64)`, `unpauseAssetIfPauseCount(address,uint64,bytes32)` and `restartFeature(uint8,address,uint64)`, each with no value and naming the pause or stop in force when it is queued. Each lifts only that one. `restartFeature` starts one of the six stopped features again, a sale venue included, and only one that ran before: a first start waits the standard wait. The plain `unpause()` and `unpauseAsset(address,bytes32)` wait the standard wait; a batch qualifies only if every call does.
- Urgent fix (**off at launch**, see below): an operation the urgent approver approved call by call (`approveUrgent`, or `approveUrgentBatch` for a batch; the timelock works out the id) before it was queued may use the restart wait. The approval is spent when that operation is scheduled and shortens nothing else; it can be withdrawn while unspent, and an already-queued operation cannot be approved. It counts only while the account that gave it still holds `URGENT_APPROVER_ROLE` and for `URGENT_APPROVAL_WINDOW` (3 days) after it was given, so revoking a rotated or compromised approver voids every approval it left. Granting the role back to the same account does not revive them: an approval belongs to the grant it was given under. Still, before rotating the approver, withdraw its open approvals (`withdrawUrgentApproval`) so the record shows none outstanding. The proposer and the urgent approver can never be the same account.
- Ceiling: the standard wait can never exceed `MAX_STANDARD_DELAY` (30 days), so no queued change can raise it to a value that makes scheduling impossible.
- **Known two-party trust.** Once the Pauser Safe holds both the veto (canceller) and the urgent approval, the Pauser Safe and the governance Safe acting together can run a change after 48 hours, and no third party can stop it. That is the design: one Safe alone never gets the short wait. It holds only while the two Safes' signers are independent of each other, which no contract can check. That is why the urgent route is off at launch.
- Floors: neither wait can be lowered below its deploy-time value (#938), and the restart wait can never rise above the standard one. Raising either is an ordinary queued operation. A lower wait needs a new timelock and a governed handover to it.
- Expiry: a queued operation can run for 14 days after its wait ends (`OPERATION_LIFETIME`), then lapses for good (`lapsesAt`, `hasLapsed`). Until then anyone may run a ready one, so cancel anything that will not be executed. A lapsed operation may be queued again with a full wait and no cancel; until then it stays in `getPendingProposals`, unless it is cancelled. Every contract that holds waiting changes has the same 14 days.
- An operation counts only under the right it was queued under. When a wallet loses `PROPOSER_ROLE`, everything it left waiting is void for good, also after the role is granted to it again; the operation that takes the role away still runs. So on a planned change of the governance wallet, run or cancel what still waits first, or let the new wallet queue it again (with a new salt, since the old id stays used until it lapses or a canceller cancels it). `isOperationVoid(id)` answers for one operation, `getPendingProposals` marks it, and anyone may take it off the list with `clearVoid(id)`. The last proposer can neither be removed nor give the role up.
- Emergency path: pause first through `PAUSER_ROLE` (no delay). At launch a fix then waits the full 7-day standard wait, and the platform stays paused until it lands; only an unpause that names its pause runs at 48 hours. Once the urgent route is on, a fix needs both Safes: the Pauser Safe approves its operation id, the governance Safe queues it at the 48-hour restart wait. Nothing runs faster than 48 hours.

### Launch signers and the urgent route

Owner decision, 2026-12-01. At launch the governance Safe is **2-of-3 with signers who are related to each other**, and the signers of the two Safes are not independent. So:

- **The urgent route is off at launch.** The Timelock goes live with no `URGENT_APPROVER_ROLE` holder. The Pauser Safe can pause and cancel, and nothing else; every fix waits the 7-day standard wait.
- **An outside signer will be added** to the governance Safe. Only after that, and only once the two Safes' signer sets are disjoint, may the urgent route be switched on, and only by a queued Timelock operation (`grantRole(URGENT_APPROVER_ROLE, pauserSafe)` on the Timelock, at the standard wait), so the change is public for 7 days before it takes effect.
- **The deploy scripts follow one setting**, `TIMELOCK_URGENT_APPROVER`. Unset, it is off on a production chain and on elsewhere. Off, `DeployTimelock` builds the Timelock with no urgent approver, `Handover.s.sol` refuses a Timelock that grants the role to the Pauser Safe, and the handover gate fails if anyone holds the role. On, all three require the Pauser Safe to be the one urgent approver. After a later Timelock grant, run the gate and the launch check with the setting on.

### Why pauser is separate

`PAUSER_ROLE` is intentionally a fast path with no timelock. If it shared the governance multisig, a 48h delay would make `pause()` useless in the one scenario it exists for (live exploit). Keeping pauser on a separate on-call multisig preserves speed, and keeping its powers to pause and cancel keeps a leaked pauser key bounded to denial of service.

### What the pauser cannot do

- Grant roles.
- Change treasury, oracles, risk params, reward config.
- Finalize or force-finalize reward days.
- Upgrade facets or vault implementation.

Pausing is a **brake**, not a wrench. Anything structural requires governance → timelock.

### The per-asset pause has a written rule (#3880)

`pauseAsset` stops new positions in one named asset (a lender's sale of a
loan in it is one, since it opens a position for the buyer); every close-out
stays open: repay, claim, withdraw, default, liquidation, offer cancel and
taking capital out of a standing intent. It is used for one of three reasons,
each shown and named by the pause as its ground: the asset's own code takes, freezes or blocks what vaults hold
or breaks a close-out; or the platform's own reading of the asset (its price
sources, liquidity reading, or a limit taken from an outside reading) is
wrong or manipulated, and then only while that reading is wrong; or the token
poses as another token. It is never
used because a market price moved, for reputation or an issuer's conduct, or
at anyone's request. Each use is published with its reason. After handover
lifting it waits the Timelock's delay; before handover the admin lifts it
directly. The watcher may also open a timed pause of one asset
(`autoPauseAsset`, `WATCHER_ROLE`), which names a signal and ends by itself
(#4498). The full rule is in [`IncidentRunbook.md`](IncidentRunbook.md) §3.8.

### Permissionless callers vs. role-gated admins

Not every off-chain actor that interacts with the Diamond holds a role.
The public reference keeper bot in the sibling `vaipakam-keeper-bot`
repo (Phase 9.A) calls `RiskFacet.triggerLiquidation` and
`DefaultedFacet.triggerDefault` permissionlessly — both functions are
designed to be open so that any third party can race for the
liquidation bonus once HF crosses 1.0 or grace expires. **No Diamond
role is granted to keeper-bot operators**, and none should be: a
keeper that needed an admin role would be a structural hazard. The
operator's own keeper Cloudflare Worker
(`apps/keeper/src/liquidator.ts`) follows the same model — it submits
liquidations from a hot key that holds no admin or upgrade authority
(the narrow roles that key CAN hold are itemised in the key table
below).

This means the role-rotation procedure below does **not** need to
touch keeper-bot keys at all. Operators of `vaipakam-keeper-bot` rotate
their own RPC / signer keys on their own schedule; the Diamond is
indifferent.

---

## What pause blocks, and what it doesn't

`AdminFacet.pause()` sets a single boolean consulted by every `whenNotPaused` modifier (see `LibPausable.sol`).

### Blocked while paused (47 call sites across 19 facets)
User flows: `createOffer`, `acceptOffer`, `initiateLoan`, `repayLoan`, `repayPartial`, `triggerLiquidation`, `triggerDefault`, `claimAsLender/Borrower`, `claimStakingRewards`, `claimInteractionRewards`, `addCollateral`, `partialWithdrawCollateral`, every Preclose/Refinance/EarlyWithdrawal/VPFIDiscount entry, `RewardReporterFacet.closeDay`, `RewardAggregatorFacet.finalizeDay`, `RewardBroadcastFacet.broadcastGlobal` (moved out of the aggregator for EIP-170 headroom, #1569; selector unchanged), `TreasuryFacet.*`, etc.

### **Not** blocked by pause (by design)
- `AccessControlFacet.grantRole / revokeRole / renounceRole`
- `DiamondCutFacet.diamondCut`
- `OracleAdminFacet.*`
- `VaultBeacon.guardianRevokeVersion` — the beacon's guardian may revoke a vault version **only while** the Diamond is paused, and only onto registered code (#3204)
- `AdminFacet.pause / unpause / unpauseIfPauseEpoch / paused / pauseState` (an unpause is refused with `NotLaunched` until the launch step has opened the platform once, the named test networks excepted)
- Every pure/view function
- CCIP message ingress to `RewardReporterFacet.onRewardBroadcastV3Received` and `RewardAggregatorFacet.onChainReportReceived` (routed CCIP-router → `CcipMessenger._ccipReceive` → `VaipakamRewardMessenger.onCrossChainMessage` → the diamond) — so in-flight messages don't fail-and-retry forever (they still have their own auth gates + the `GuardianPausable` per-contract pause path).

This is audited and enforced by `PauseGatingTest` — any change to the gated set must update that test.

### Stopping only the collateral listing path (deploy step 4)

The Diamond no longer accepts the zero address as its collateral listing executor, so "unset the executor" is not a stop. Two levers remain:

- **The global pause** above stops the listing entry points with everything else.
- **The narrow stop:** the executor's owner (the Timelock after handover) calls `CollateralListingExecutor.removeApprovedConduit(<the vault code's conduit>)`. New listings are then refused when recorded and open ones refuse at fill (`ConduitNotApproved`), while the rest of the platform keeps running. Restore it with `addApprovedConduit` for the same conduit. The handover gate and the daily launch check report the executor failing while the conduit is revoked, which is the intended signal.

---

## Key rotation procedure (post-deploy)

The rotation is `Handover.s.sol`, run by the deploy pipeline's
`--phase handover` (see `docs/ops/DeploymentRunbook.md`). It is no longer a
hand-typed ceremony. In order, as the admin EOA:

```
# 1. Role root to the timelock FIRST (D1); the admin keeps it until the end
grantRole(DEFAULT_ADMIN_ROLE, TIMELOCK)
# 2. The governance multisig's only Diamond role
grantRole(EMERGENCY_REVOKER_ROLE, GOV_MULTISIG)
# 3. Delayed roles to the timelock
grantRole(ADMIN_ROLE | UNPAUSER_ROLE | KYC_ADMIN_ROLE | RISK_ADMIN_ROLE |
          VAULT_ADMIN_ROLE, TIMELOCK)
# 4. Fast pause lever, direct
grantRole(PAUSER_ROLE, PAUSER_MULTISIG)
# 5. Ownership (only accepted because step 1 made the timelock root admin)
transferOwnership(TIMELOCK)
# 6. Admin renounces, DEFAULT_ADMIN_ROLE last
```

Verify afterwards:

```
owner() == TIMELOCK
hasRole(DEFAULT_ADMIN_ROLE, TIMELOCK) == true
hasRole(EMERGENCY_REVOKER_ROLE, GOV_MULTISIG) == true
hasRole(<any other role>, GOV_MULTISIG) == false
hasRole(PAUSER_ROLE, PAUSER_MULTISIG) == true
hasRole(<any role>, DEPLOYER) == false and hasRole(<any role but the bot roles>, ADMIN) == false
```

### Failure modes during rotation

| Failure | Mitigation |
|---|---|
| Deployer renounces before new multisig is active | **Never skip step 6 verify.** If broken, the Diamond has no admin; only recovery is a fresh deploy + migration. |
| A bad proposal is queued | The governance multisig (proposer) or the independent canceller (pauser multisig) cancels via `cancel(id)` during the delay. |
| A bot or pauser key is compromised | The governance multisig calls `emergencyRevokeRole(role, key, reason)` — immediate, no timelock. It cannot touch `DEFAULT_ADMIN_ROLE` or the timelock's roles. A compromised Pauser Safe (also the Timelock canceller) follows the compromised-Guardian steps in [`GovernanceRunbook.md`](GovernanceRunbook.md), which end by lifting every per-asset pause that has no entry meeting the rule. |
| PAUSER_ROLE granted to a single EOA (not multisig) | Do not ship. A single-EOA pauser is a single point of compromise *and* a single point of delay. |

---

## Per-chain expected config (summary)

| Item | Canonical chain (Base) | Every other chain |
|---|---|---|
| `DEFAULT_ADMIN_ROLE` holder + ERC-173 owner | Admin timelock | Admin timelock on that chain |
| `EMERGENCY_REVOKER_ROLE` holder | Governance multisig | Governance multisig on that chain (separate safes per chain) |
| `ADMIN_ROLE` holder | Admin timelock | Admin timelock |
| `PAUSER_ROLE` holder | Pauser multisig | Pauser multisig |
| `KYC_ADMIN_ROLE` holder | Admin timelock (dormant on retail) | Admin timelock (dormant on retail) |
| `rewardMessenger` | Base reward messenger | Local reward messenger |
| `isCanonicalRewardChain` | **true** | false |
| `baseChainId` | Base chain id (`8453` mainnet / `84532` testnet) | Base chain id |
| `expectedSourceChainIds` | List of **every other chain's** EVM chain id | (unused — only checked on canonical) |

Verify against `ChainByChainChecks.md` after every change.

---

## Off-chain operator keys (alert watchers)

Two Cloudflare Workers hold long-lived secrets. For most of them,
losing or rotating the value affects only the off-chain notification
rails — **with one carve-out: `KEEPER_PRIVATE_KEY` is an on-chain
signer, not just an off-chain credential.** Its EOA can hold
`KEEPER_ROLE` (every chain) and is separately the configured
`rewardRemittanceKeeper` on Base, so a compromise of that row is
**not** closed by rotating the stored value: the stolen EOA keeps
its on-chain authority until both are explicitly revoked —
`revokeRole(KEEPER_ROLE, …)` per chain AND
`setRewardRemittanceKeeper(…)` on Base. `setKeepersPaused(true)`
stops both authorities at once (#1638) and is the fastest first move,
but it is a pause, not a revocation: unpausing hands the stolen EOA its
powers back. The row below carries the
full sequence; an earlier revision of this lead-in classified the
whole section as "never on-chain protocol authority", which is
exactly the assumption that would leave the attacker authorized
(#1450 r29).

### `apps/keeper` + `apps/agent` (public-facing — user HF alerts + autonomous keeper)

> These secrets moved when the Stage 3 split replaced the single
> pre-split `hf-watcher` Worker with `apps/{keeper,agent,indexer}`. The
> user-facing alert and keeper duties are split across `apps/keeper` and
> `apps/agent`, and the shared credentials now live in the **account-level
> Secrets Store** rather than per-Worker — so one write covers both
> consumers, and a per-Worker `wrangler secret put` for a shared value
> rotates neither.
>
> **Every row in this section is store-bound** — `TG_BOT_TOKEN`,
> `KEEPER_AGENT_TOKEN` (the agent's side; the keeper machine holds the same
> value in its env file),
> `KEEPER_PRIVATE_KEY`, `PUSH_CHANNEL_PK` and the whole `RPC_*` set appear
> as `secret_name` entries under `secrets_store_secrets`, never as
> per-Worker values. So no `wrangler secret put` form is correct here. (An
> earlier revision of this banner claimed the `secret put` forms that
> remained were "genuinely per-Worker" without checking each row — they
> were not. `wrangler secret put` still applies elsewhere, e.g. the `ops/*`
> Workers' `TG_OPS_BOT_TOKEN` and the archive Worker's `B2_*` pair, which
> are not store-bound.)
>
> **Store-bound is not the same as bound everywhere**, and a responder
> scoping exposure needs the difference — an earlier revision of this
> banner said every listed key appears in BOTH Workers, which is false in
> three places. The **Consumers** column is authoritative; it is derived
> from the `secrets_store_secrets` blocks of `apps/keeper`, `apps/agent`
> and `apps/indexer`. In particular `KEEPER_PRIVATE_KEY` is bound by
> `apps/keeper` **only**, and the `RPC_*` set is not uniform. The
> `apps/indexer` Worker binds most of the `RPC_*` set too, so despite this
> section's heading it is a consumer of these credentials — it binds no
> signing key, which is why it is not a heading-level subject here.

| Key | Consumers | Purpose | Storage | Compromise blast radius |
|---|---|---|---|---|
| `TG_BOT_TOKEN` | `apps/agent` **only** since #1722 — the keeper sends its Telegram alerts through the agent's keeper routes and holds no bot token | Authenticates the agent as `@VaipakamBot` for Telegram message sends + webhook receives. | Account-level **Secrets Store** (`vaipakam-credentials`) — `wrangler secrets-store secret update`. NOT `wrangler secret put`: that writes a per-Worker value, which every consumer here IGNORES, so it would leave the compromised store credential live while looking like a successful rotation. | Attacker can spam our subscriber base with arbitrary Telegram messages branded as the bot. Rotate via @BotFather → `/revoke` → re-issue → re-set the secret. |
| `KEEPER_AGENT_TOKEN` | `apps/agent` (Secrets Store) + the keeper machine's env file | The bearer of the agent's `/keeper/*` routes (#1722), compared in constant time: the keeper's one way to the Telegram links and LOCK requests the agent holds. | Account-level **Secrets Store** for the agent, and the same value in `/etc/vaipakam/keeper.env`. Rotate by writing one fresh value to both, then redeploying the agent and restarting the keeper. | Bounded by the routes: whoever holds it can post alerts only as the protocol's own typed messages (no free text, no link of their choosing) to chats already linked and by Push to wallets that opted in, read which wallets have an open LOCK request, and report an outcome for a request the agent holds, which sends the owner that outcome's fixed answer. It cannot read a chat id, link or unlink a chat, or sign anything. |
| `PUSH_CHANNEL_PK` | `apps/keeper` + `apps/agent` | Channel signer privkey for the Vaipakam Push channel `0x6F5847A0CA1F2cB1bbEf944124cE5995988a1D6b` (<https://app.push.org/channels/0x6F5847A0CA1F2cB1bbEf944124cE5995988a1D6b>). Used by the shared Push rail (`packages/push`) to sign outbound notifications. | Account-level **Secrets Store** (`vaipakam-credentials`), bound by both `apps/agent` and `apps/keeper` — `wrangler secrets-store secret update`, NOT a per-Worker `wrangler secret put`, which would rotate neither. | Attacker can push arbitrary notifications to every Vaipakam Push subscriber. The channel-owner wallet should hold ONLY the 50 PUSH staking deposit + ~$50 of native gas — never operator funds, never connected to a treasury workflow. Rotation is a channel MIGRATION, not a signer swap: Push implements no channel-ownership transfer (its `ChannelOwnershipTransfer` event is declared but never emitted), and with `PUSH_CHANNEL_ADDRESS` unset both senders derive the channel id from this key — so a new key means a new channel, which must be created and staked (50 PUSH) before it can post. Update the secret in the account-level Secrets Store, redeploy BOTH `apps/agent` and `apps/keeper`, point `PUSH_CHANNEL_ADDRESS` at the new channel on both senders (the agent's var and the keeper machine's env file), and expect to ask subscribers to re-subscribe. Full procedure in `IncidentRunbook.md` §4. Since #1456 both senders post as the channel `PUSH_CHANNEL_ADDRESS` names (the keeper since it moved onto the shared rail, `packages/push`, #2248), so a key that is a DELEGATE of the channel can be swapped without moving it — provided the channel owner key is held separately and is not the one compromised. |
| `KEEPER_PRIVATE_KEY` | `apps/keeper` **only** — `apps/agent` does not bind it | Hot-key signer for `apps/keeper`'s autonomous paths. Submits `triggerLiquidation` permissionlessly, but **does NOT hold zero Diamond authority** — an earlier revision of this row said so and it is wrong. Verified in source: the EOA can hold `KEEPER_ROLE` (gating `ConfidenceTierFacet.holdTier`, deployed on EVERY chain, which can only LOWER the tier feeding loan-init LTV limits; `RewardCommitmentFacet.submitCommitmentBatch`) and is separately the configured `rewardRemittanceKeeper` on Base, which `remitRewardBudget` authorises against via `_checkRemitter` **without consulting `KEEPER_ROLE` at all**. | Account-level **Secrets Store** (`vaipakam-credentials`) — `wrangler secrets-store secret update`. NOT `wrangler secret put`: that writes a per-Worker value, which every consumer here IGNORES, so it would leave the compromised store credential live while looking like a successful rotation. | Attacker who steals the key can submit liquidations with our identity but earns the bonus into the same key — no fund-extraction path against the protocol. They can also drain the keeper EOA's gas balance; bound that balance with a per-chain top-up policy (≤ $200 each). **Rotation is a REVOCATION, and sweeping gas is not one** — a swept EOA keeps every authority it held and can be refunded for pennies. Write a fresh privkey, then: (1) `revokeRole(KEEPER_ROLE, <old EOA>)` then `grantRole(..., <new EOA>)` **on every chain including canonical Base**, not mirrors only; (2) `setRewardRemittanceKeeper(<new EOA>)` on Base — a SEPARATE authority that revoking the role does not touch; (3) redeploy the Worker; (4) read both back per chain; (5) then sweep the old key's gas, as housekeeping. Full procedure in `OffChainRestore.md` §1 step 6, compromise branch. |
| `0x6F5847A0CA1F2cB1bbEf944124cE5995988a1D6b` (public address) | `apps/agent` and `apps/keeper` (`PUSH_CHANNEL_ADDRESS`, plain var, optional, #1456; on the keeper machine a line in its env file) — no frontend setting since #2251 | The Push channel's public side. The agent posts as the channel `PUSH_CHANNEL_ADDRESS` names (unset: its signer's own address) and reports it from `GET /push/status`; the Alerts card on `/settings` renders it as the "Open the Push channel" deep link — the successor app defines no `/alerts` route. `VITE_PUSH_CHANNEL_ADDRESS` is retired (#2251). | Public. Not committed: set as a plain var on the agent. Displayed to every user. | Public info; no compromise model. Changing it requires creating a new Push channel + 50-PUSH stake and pointing the agent's var at it; the app follows the agent with no redeploy. A signer swap no longer has to change it when the new key is a delegate of this channel (#1456), for either sender: the keeper reads the same setting since #2248. Set it on both, or the two post as different channels. |
| `RPC_*` (one per chain) | **On a network with a deployment each service reads an entry of its own**: the indexer `RPC_<NETWORK>`, the agent `RPC_AGENT_<NETWORK>`, the mesh watcher `RPC_MESH_<NETWORK>`, the apps' proxy `RPC_PROXY_<NETWORK>` (the keeper Worker's bindings still name the indexer's entries, but it runs nothing; the keeper reads its machine's env file). The binding names inside the Workers are **not uniform.** All three of `apps/{keeper,agent,indexer}` bind `RPC_ARB`, `RPC_ARB_SEPOLIA`, `RPC_BASE`, `RPC_BASE_SEPOLIA`, `RPC_BNB`, `RPC_BNB_TESTNET`, `RPC_ETH`, `RPC_OP`, `RPC_OP_SEPOLIA`, `RPC_SEPOLIA`. `RPC_POLYGON_AMOY` is `apps/agent` + `apps/indexer`; `RPC_POLYGON` is `apps/agent` alone. `apps/keeper` binds no Polygon endpoint. | Dedicated RPC URLs — Alchemy / QuickNode / Infura. | Account-level **Secrets Store** (`vaipakam-credentials`) — `wrangler secrets-store secret update` per chain. NOT `wrangler secret put` (see the rows above). | Quota theft (attacker exhausts our RPC budget). Limited blast radius. Rotate by re-issuing the upstream key + re-setting the secret; one service's key is replaced without touching the others. |

### The lz-watcher Worker — REMOVED 2026-07-28 (#1440)

> The Worker was **deleted** and its source tree removed; the secrets
> below no longer exist anywhere and nothing rotates them. Retained only
> so an operator who finds a stale reference elsewhere can confirm the
> disposition. `IncidentRunbook.md` §5 is likewise retired — do not
> follow it. The `vaipakam-lz-alerts-db` database deletion is the one
> remaining operator step, gated on a clean nightly backup.
>
> Its successor is `ops/mesh-watcher` (VPFI recycling mesh invariants),
> deployed 2026-11-04 with its own D1. It reads the ops bot token, the ops
> chat id and its RPC URLs from the account Secrets Store
> `vaipakam-credentials`, so rotating `TG_OPS_BOT_TOKEN` there with
> `wrangler secrets-store secret update` reaches it with no redeploy. Its
> one per-Worker secret is `WATCHER_RUN_TOKEN`; see
> `ops/mesh-watcher/README.md`.

> **T-068 status:** The cross-chain layer migrated from LayerZero to
> Chainlink CCIP in PR #46 (2026-05-18). The three checks this
> Worker runs (DVN-count drift, OFT mint/burn imbalance, OApp event
> flow) describe the pre-T-068 surface and are deferred for
> decommission. The post-T-068 monitoring surface lives in
> `contracts/RUNBOOK.md` §9 (RMN curse-event drift, CCT mint/burn
> imbalance on `LockReleaseTokenPool` vs sum of mirror
> `totalSupply()`, lane rate-limit saturation, pause-lever health,
> CCIP-fee funding).
>
> **Past tense, per the REMOVED banner above:** these keys existed only
> while the Worker was deployed. It has been deleted, so they are gone and
> there is nothing left to revoke or rotate — the earlier "once it's torn
> down, the secrets below can be revoked" wording described a teardown that
> has since happened, and reading it as pending contradicted the banner.
> The one remaining operator step is deleting the `vaipakam-lz-alerts-db`
> database, gated on a clean nightly backup.

> **The table below is HISTORICAL.** It records what this Worker held
> while it existed, so an operator meeting a stale reference can confirm
> the disposition. None of its storage or rotation instructions are
> executable — the Worker, its per-Worker secret store and its source
> tree are all gone. Do not follow them; there is nothing to rotate.

| Key | Purpose | Storage | Compromise blast radius |
|---|---|---|---|
| `TG_BOT_TOKEN` | Authenticates the worker as the ops Telegram bot. **MAY** be the same `@VaipakamBot` token used by hf-watcher (chat IDs alone don't grant posting access without the token, so one bot serving two chats is fine), or a separate bot identity. The latter limits cross-Worker contagion if either token leaks. | `wrangler secret put TG_BOT_TOKEN` on the lz-watcher Worker — independent secret store from hf-watcher's despite (potentially) the same value. | Attacker can post arbitrary messages into the ops channel — same blast radius as hf-watcher's `TG_BOT_TOKEN`. Rotate via @BotFather. |
| `RPC_*` (one per chain) | Dedicated RPC URLs for log scans + `endpoint.getConfig` reads + `balanceOf` / `totalSupply` reads. Public RPCs rate-limit `eth_getLogs` aggressively — must use Alchemy / QuickNode / Infura. | `wrangler secret put RPC_BASE` etc. — independent secret store from hf-watcher's. | Quota theft only. Limited blast radius. Rotate by re-issuing the upstream key + re-setting the secret. |
| `TG_OPS_CHAT_ID` | Numeric chat id of the internal ops Telegram channel that receives lz-watcher alerts. Negative integer for channels / groups. | `vars` block in `wrangler.jsonc` — **not** a secret. Chat ids alone don't authorize posting; the bot token does. | None — public info. Changing it just retargets where alerts land. |

### Key independence

Worker secrets are **independent of the Diamond key topology** in the
upper sections. Compromise of any of them does **not** require an
on-chain pause — see `IncidentRunbook.md` §4 for the Push channel and
Telegram rotations. Conversely, rotating Diamond admin roles does not
require touching any Worker secret. (`IncidentRunbook.md` §5 was the
lz-watcher response and is retired with that Worker — #1440.)

### How the Workers share credentials — and what that means for scoping

> **SUPERSEDED.** This section previously argued the opposite: that
> `wrangler secret put` is per-Worker, so two Workers holding the same
> value keep independent encrypted copies, and one Worker's exfiltration
> does not expose the other's. That reasoning described the pre-Stage-3
> `hf-watcher` / `lz-watcher` pair. It is **no longer how these Workers
> are configured**, and a responder who scoped an incident by it would
> under-scope it and would reach for a rotation command that updates
> nothing. Corrected below.

The shared credentials now live in **one account-level Secrets Store**
(`vaipakam-credentials`), bound by `secret_name` from each Worker's
`secrets_store_secrets` block. There is one encrypted copy, not one per
Worker. For an incident that means:

- **Exposure is shared by default.** A compromise of a store-bound value
  exposes it to every Worker that binds it — use the **Consumers** column
  above to enumerate them, since the set is not uniform (`RPC_POLYGON` is
  one Worker; the common `RPC_*` are three).
- **One rotation covers every consumer** — `wrangler secrets-store secret
  update` writes the single copy. The corollary is the trap the banner
  above names: a per-Worker `wrangler secret put` of a store-bound value
  rotates *nothing*, because every consumer reads the store binding and
  ignores the per-Worker value.
- **Account-level access control is still the real protection.** Anyone
  with `Workers Edit` on the account could already read every Worker's
  secrets under the old model too, so 2FA, IP allowlisting and member
  audit were always the boundary that mattered. Audit annually.

Per the **post-T-068** cross-chain security model: a Cloudflare
account compromise drops both Workers, but the cross-chain
transport itself runs on Chainlink CCIP — the committing DON +
executing DON + the independent Risk Management Network re-verify
every message regardless of any off-chain monitoring state. No
single off-chain surface compromise (Cloudflare, Telegram bot,
RPC vendor) can break a Vaipakam cross-chain message; the
defense-in-depth that operators DO own is the per-lane rate-limit
governor (`VpfiPoolRateGovernor`) + the `GuardianPausable` pause
lever on every cross-chain contract with a runtime send/receive
path + closing one network or one channel alone (GovernanceRunbook,
"Shutting one network off"). See ADR-0004 for the full security model.
