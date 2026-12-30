# Incident Runbook

Covers the three classes of incident that require a human decision:

1. **Delayed / missing cross-chain reward messages** (interaction-reward finalization stalls)
2. **Partial finalization** (one chain got zeroed — users on that chain have no reward for a day)
3. **Emergency pause** (contract bug, oracle anomaly, suspected exploit)

Every section follows the same shape: **Symptom → Detect → Diagnose → Decide → Execute → Communicate → Post-mortem**.

---

## 0. Reward mesh risk summary (why this runbook exists)

Before the interaction-reward mesh, every chain's daily accounting was self-contained: a bug or outage on chain X affected only chain X. The mesh changes that — Base's reward finalization has a **daily liveness dependency** on every reporter chain, and each mirror's user-facing claim math depends on a **cross-chain consistency invariant**. That is a categorically different risk profile from the rest of the protocol and is the reason §1 and §2 exist as first-class procedures rather than footnotes.

### New failure modes introduced by the mesh

| Risk | What it looks like | Where it's handled |
|---|---|---|
| **Daily liveness** | Any reporter chain misses its `closeDay` / CCIP reward message within grace → Base can't finalize with full coverage. Recurs every 24h, not per-deploy. | §1 (delayed messages), §2 (zeroed chain reconciliation) |
| **Consistency divergence** | A mirror's `knownGlobalInterestUSD18[day]` ≠ Base's `getDailyGlobalInterest(day)`. Users on that mirror compute claims from the wrong denominator. Idempotent-on-match catches replays, but not a bad first-message. | ChainByChainChecks.md §6 — *critical page* rule |
| **Ingress trust compromise** | `rewardMessenger` or the `CcipMessenger` remote-messenger/channel maps are misconfigured → reports or broadcasts can be rejected, misrouted, or attributed to the wrong chain. | AdminKeysAndPause.md + AdminConfigurableKnobsAndSwitches.md — timelocked behind owner/admin paths |
| **CCIP replay / re-execution** | Same message manually re-executed or delivered after an incident. Safe only if `ChainDayAlreadyReported` and "idempotent-on-match" in `onRewardBroadcastV3Received` hold. Any bug = silent double-count. | Covered by reward plumbing tests + daily consistency check |
| **Pause asymmetry** | Diamond pause stops new reward facet writes, while stand-alone `GuardianPausable` cross-chain contracts pause separately. If they are left unpaused, in-flight CCIP messages can still land through `CcipMessenger` into the reward messenger. | §3 — pause response must decide whether to pause the CCIP stack too |
| **Selector-list drift** | Reward facet selectors live in both `DeployDiamond.s.sol` and `HelperTest.sol`. Drift breaks either prod deploys or test harness silently. | UpgradeSafety.md — "both lists MUST stay in sync" |
| **Parameter identicality** | `graceSeconds`, `launchTimestamp`, `expectedSourceEids` must agree across chains. A silent mismatch shifts the reward curve. | ChainByChainChecks.md §5 — identicality check |

### What this means in practice

- Treat §1 as a **recurring pager category**, not a rare incident. Zeroed chains are a normal outcome of a stuck mesh, not an exploit.
- The critical page from ChainByChainChecks.md §6 (mirror `knownGlobal` ≠ Base's global) is **higher severity than a missed finalization** — missed finalization pays users from insurance; divergence corrupts every claim on that mirror until fixed.
- Emergency pause (§3) stops *new* Diamond reward-path writes. Pause `CcipMessenger` / `VaipakamRewardMessenger` separately when the incident response needs CCIP ingress to halt too.

---

## 1. Delayed or missing cross-chain reward messages

### Symptom
- Users see the "Waiting for finalization" banner on the Rewards page past the normal 4h grace window.
- Subgraph alert fires: *"dayId N elapsed + `dailyGlobalFinalized[N] == false` at 8h"*.
- `isDayReadyToFinalize(dayId)` returns `reason == 3` (waiting) long after the grace window should have expired.

### Detect
Query `RewardAggregatorFacet` on Base:
```solidity
getDailyFirstReportAt(dayId)          // first report arrival
getExpectedSourceEids()               // list of expected chains
getChainDailyReportCount(dayId)       // how many have landed, off-list chains included: NOT coverage
isDayReadyToFinalize(dayId)           // (ready, reason) — reason: 1=finalized, 2=no reports, 3=waiting
```

### Diagnose
For each `expectedEid` (coverage is per listed chain; the count above can match while one is missing):
- `isChainReported(dayId, eid)` → which chain hasn't sent?
- Check the Chainlink CCIP explorer for the missing chain's `VaipakamRewardMessenger`: is the outbound message in-flight, failed, manually executable, or never sent?

**Root-cause buckets:**
- **A. Local `closeDay` was never called on the missing chain.**
  Anyone can call it; keeper may be down. Call it manually with native gas for the quoted CCIP fee.
- **B. Local `closeDay` succeeded but the CCIP message is stuck.**
  Use the CCIP explorer/manual execution path after fixing the cause (for example a paused receiver or underfunded execution).
- **C. Reward messenger or CCIP channel misconfigured** (`RewardMessengerNotSet`, missing base chain id, wrong canonical flag, missing selector, remote messenger, channel registration, or channel peer).
  Must be fixed through the owner/admin path — see `AdminKeysAndPause.md` and `AdminConfigurableKnobsAndSwitches.md`.

### Decide
| Time past `dailyFirstReportAt + graceSeconds` | Action |
|---|---|
| `< 0` (still inside grace) | Do **nothing** yet — grace exists to absorb this. |
| 0 – 4h past grace | Anyone can call `finalizeDay(dayId)` — the missing chain contributes 0 for today. Prefer this before escalating. |
| 4 – 24h past grace + missing chain was expected to have material volume | Escalate to admin multisig + Insurance pool owner. Use `forceFinalizeDay(dayId)` only if `finalizeDay` itself is blocked (e.g., grace not elapsed because no reports arrived at all — see reason == 2). |
| `> 24h` past grace, still blocked | Pause the InteractionRewardsFacet claim path by protocol-wide `pause()`; file an incident; investigate before resuming. |

### Execute
**Normal path (zero-out the missing chain):**
```
RewardAggregatorFacet.finalizeDay(dayId)
   → emits ChainContributionZeroed(dayId, eid) per missing chain
   → emits DailyGlobalInterestFinalized(dayId, lenderUSD18, borrowerUSD18)
RewardBroadcastFacet.broadcastGlobal{value: ccipFee}(dayId)
   → landing on every reporter via onRewardBroadcastV3Received (kind 10,
     the one broadcast wire since #1944)
   ↑ NOT RewardAggregatorFacet — the broadcast cluster moved to its own
     facet for EIP-170 headroom (#1569). The SELECTOR is unchanged and still
     routed through the Diamond, so a call built against the Diamond works
     either way; what breaks is encoding it from the named facet's ABI,
     because RewardAggregatorFacet.json no longer carries it.
```

**Force-finalize path (no reports arrived at all):**
```
forceFinalizeDay(dayId, 0, 0)       # emits DayForceFinalized
broadcastGlobal(dayId)               # RewardBroadcastFacet — see above
```

### Communicate
- Status page post: "Day N interaction rewards finalized with chain X zeroed. Users on chain X will be credited via Insurance pool reconciliation — see `PartialFinalizationSOP`."
- Discord + Twitter: link to the status post. Do **not** quote on-chain numbers until the broadcast has landed on every reporter chain.

### Post-mortem
Required within 72h. Template:
- Which chain was zeroed, and why (keeper down / CCIP stuck / config).
- CCIP message id(s) if applicable.
- Total interest on the zeroed chain for that day (from on-chain `getChainReport` if it landed late, or from subgraph snapshot).
- Insurance-pool payout amount and recipients.
- Preventive action committed to (e.g., add a second redundant keeper, monitor CCIP fee estimation).

---

## 2. Partial finalization — reconciling users on a zeroed chain

### Context
Once `finalizeDay` has been called for `dayId`, **a late report's day figures do not count** (#2621): Base applies what the report says about the chain (custody era, recycled and commitment cumulatives), emits `ChainReportArrivedAfterFinalization`, and leaves the day as finalized. A report from a chain on a different reward clock is handled the same way before finalization (`ChainReportClockMismatch`, #2620), so that chain zeroes for the day (a closed day is never re-sent). Users on the zeroed chain have no way to claim that day's share from the contract. Reconciliation happens off-chain via the Insurance pool.

### SOP
1. **Collect the chain's actual interest for `dayId`** from the subgraph (`ChainInterestReported` event for the zeroed chain — it may have been *attempted* but rejected; the reporter facet's local `dailyLenderInterestUSD18[dayId]` is still the truth).
   ```solidity
   RewardReporterFacet.getLocalChainInterestUSD18(dayId)   // on the zeroed chain
   ```
2. **Compute each affected user's share** using the same formula as the on-chain split:
   `reward_user = half_pool * (user_interest_usd18 / chain_total_interest_usd18)`
   …where `half_pool` is `InteractionRewardsFacet.getInteractionHalfPoolForDay(dayId)` on Base, **multiplied by** `chain_total_usd18 / global_total_usd18` — because `finalizeDay` zeroed this chain out of the global denominator, the chain's "fair share" of the pool was never counted. Recompute as if the chain had been included.
3. **Publish the reconciliation table** (user → VPFI amount) in the incident post-mortem. CSV attached, hash pinned on-chain via `AdminFacet` event (see `MiscEvents`).
4. **Multisig executes** Insurance-pool payouts: ERC20 transfer from the Insurance safe. Batch via Gnosis Safe; one tx per chain per incident.
5. **Users self-claim** from the Insurance contract (future work: one-click claim UI on the rewards page). Until shipped, payouts are direct transfers.

### Guard rails
- **Never** try to "un-zero" via a contract upgrade. The storage is append-only by spec and audit scope; late reports go through Insurance only.
- Insurance-pool payout must never exceed `chain_total_interest_usd18 * pool_reward_rate / global_total_usd18` (sanity check to catch arithmetic errors).

---

## 2b. Funding a mirror — reward-budget remittance (#776)

### Context
Finalizing a day and broadcasting its denominator opens the claim gate on every
mirror, but the VPFI that pays those claims is bridged **separately and
on-demand** from Base via `RewardRemittanceFacet.remitRewardBudget`. A mirror
whose gate is open but whose reward-budget has not yet been remitted will have
claims **revert at the token transfer** (funded balance empty). This is normal,
recoverable back-pressure — not a fund-loss event.

### Symptom
- Mirror users report interaction-reward claims failing/reverting while the
  rewards page shows a claimable amount.
- The mirror Diamond's VPFI balance is at or near zero for the days in question.

### Detect
- `quoteRewardBudget(mirrorChainId, dayIds)` on Base returns a non-zero total
  for finalized days that have not been remitted.
- `getRewardBudgetRemitted(mirrorChainId, dayId) == 0` for the affected days.
- On the mirror, `getRewardBudgetReceivedTotal()` lags the claimable demand.

### Execute (fund the mirror)
1. On **Base**, an ADMIN (or the configured `rewardRemittanceKeeper`) calls
   `remitRewardBudget(mirrorChainId, dayIds, perRemittanceCap)` with `msg.value`
   covering the CCIP fee (overpay is refunded). The cap is the size of the
   **part** this send moves (#918): size it at or under the live reward-budget
   CCIP lane bucket (`getRemitLaneBucket(mirrorChainId)` reads it). A day larger
   than the cap is sent in several parts — repeat the call until
   `quoteRemitDayStatuses(mirrorChainId, [day], cap)` stops reading `Partial`
   and the day reads `Remitted`; the mirror opens the day only once every part
   has landed. `quoteRewardBudget` reports what each day still owes, cap-free.
   **A remittance funds at most one day** (`TRANSPORT_DAY_FANOUT_CAP = 1`,
   #2821): the send refuses a list that would fund more with
   `TransportDayFanoutExceeded(funded, 1)`, and so does `quoteRemittanceFee`,
   the strict dry run. Days that only close (fund nothing) may ride along with
   the funded one; they stay on Base, and the payload names only the funded
   day (the d8 wire, #2828), which the mirror lands as soon as the message
   executes. To recover a backlog, send one funded day per transaction.
   `quoteRewardBudget` stays tolerant for discovery — its
   non-zero per-day entries are the days a list would fund, so use it to pick
   the next day. All three read one plan, so a figure the budget quote shows
   for a day is the slice a send of that day would fund.
2. Sends are **idempotent at the source**: if the Base tx itself reverts
   (e.g. it never reached `sendMessage`), the `(chain, day)` marks roll back with
   it, so re-running the batch remits fresh. If some days in the batch were
   already remitted on a **prior successful** Base tx, they are skipped (or the
   whole call reverts `NothingToRemit` if none are left) — retry is always safe.
3. CCIP delivers the VPFI to the mirror's `RewardRemittanceReceiver`, which
   forwards it into the mirror Diamond; claims then succeed from balance. Watch
   the mirror's `RewardBudgetRootReceived` event for confirmation.

### Guard rails / recovery
- **Ordering:** remit a day **before** its broadcast opens the claim gate on the
  mirror, so users never hit the empty-balance revert. Note this is **not
  automatically synchronized**: `broadcastGlobal(dayId)` is a separate
  permissionless call that can fire immediately after `finalizeDay`, whereas the
  keeper (#925) remits on its own cron cadence — so a gap can still open the gate
  before the budget lands. That gap is the recoverable back-pressure this section
  handles; the keeper narrows it on a best-effort basis but does not guarantee
  remit-before-broadcast. If you are manually broadcasting a day, remit it first.
- **Delivery accepted on Base but reverted on the mirror** (e.g. paused
  receiver): the days are **already marked remitted** on Base and the VPFI is in
  the CCIP pipeline — so **do NOT re-run `remitRewardBudget`** (it would skip
  those days / return `NothingToRemit` and send nothing). Recovery is a **CCIP
  manual re-execution** of the parked message (same as the buyback path) once
  the receiver is unpaused; nothing is lost. A fresh `remitRewardBudget` is only
  the right move for days that were never accepted at the source.
- **Over-fund:** if the §4 per-user cap makes a mirror's users claim less than
  the remitted slice, the surplus is a shared, fungible balance that pre-funds
  later days' claims. Any true terminal-wind-down residual is a governance
  action (there is no permissionless Diamond-balance sweep — the mirror VPFI is
  commingled with LIF custody + treasury). Tracked: #917.
- **Lane capacity (#918, "send in parts"):** a day's slice larger than one
  lane transfer is remitted in several **parts**, each no larger than the part
  cap the send carries. Base records each part against the day's locked whole
  (`getRemitDayLedger`), and the mirror opens the day for claims only once the
  landed parts sum to that whole, fresh and recycled separately
  (`getDayDeliveryParts`). While parts are still in flight the day reads as
  partly sent on Base and not yet landed on the mirror — that is expected, not
  an incident. A day stuck with only some parts landed means a later part was
  never sent or never delivered: send the rest (the keeper does each tick) or
  re-execute the parked part. A released part restores exactly that part's
  backing and leaves the day owing it again. The manual-budget path refuses a
  day that already has a part sent (`RemitDayPartlySent`). `ConfigureCcip`
  still refuses a lane capacity below the largest fresh day slice, so on a
  configured lane parts arise from a drained bucket, a lowered
  `REWARD_REMIT_LANE_CAP`, or a day whose recycled component pushes its slice
  past the lane (the recycled component is not bounded by the schedule).

### Automated remittance (keeper, #925)

> **Treat the manual steps above as the only remittance path until you have
> seen this pass actually run and cover every destination.** The keeper runs on
> the always-on machine ([`KeeperMachine.md`](KeeperMachine.md)), not as a
> Worker, so its evidence is the machine's journal (`journalctl -u
> vaipakam-keeper`), not `wrangler tail`. A running keeper is not enough: the
> pass is gated TWICE, on `KEEPER_ENABLED` and `REWARD_REMIT_ENABLED`, and the
> machine starts disarmed (`KEEPER_ENABLED=false` through KeeperMachine §5's
> validation step). Worse, `timedPass` logs `rewardBudgetRemit done in Nms`
> even when the pass returned instantly from its gate, so read the
> accompanying `[keeper] rewardBudgetRemit skipped: …` line, which names the
> blocking setting, rather than the `done` line. Then require this pass's own
> POSITIVE marker — `rewardBudgetRemit coverage: C/A destination(s) completed`
> — with **C equal to A**. **`C == A` means nothing is left owed AT THE SOURCE
> — it does NOT mean the mirrors were funded.** A successful Base receipt only
> means CCIP accepted the message; delivery can still park or revert on the
> mirror (a paused receiver), and per the bullet above those days are already
> marked remitted on Base, so no later keeper tick repairs it — recovery is a
> manual CCIP re-execution. The coverage counter cannot see the mirror and
> does not claim to.
>
> **Reconcile every source-marked day, not just the ones this tick sent.** A
> day parked from an EARLIER tick is already marked remitted, so the pass now
> treats it as non-actionable and a perfectly idle tick reports `A/A` — and
> the success log carries only a batch count, never the day IDs, so the
> undelivered day appears nowhere in the journal you are reading. Watching one
> green tick therefore cannot surface it. Before standing down manual funding,
> reconcile the source-marked remittances against destination-side events or
> pending CCIP messages for the whole window that could still be in flight.
> Do not reuse §3.5's liquidator markers here: this
> pass fails with its own distinct messages (`chain=<id> failed:`,
> `skipped Base-><id>:`, a `REVERTED` warning), none sharing a prefix with the
> liquidator's, so an "absence of errors" check written for one pass says
> nothing about the other. `C < A` means mirrors went unfunded this tick, and
> an opened claim gate with no funding behind it is exactly the user-visible
> revert this section exists to prevent.
>
> **Then resolve any `finalized day(s) still owed and not closeable` warning
> (#2760).** Base reports the send's own verdict for each day
> (`quoteRemitDayStatuses`), so this line lists only days that are still owed,
> each with its reason: awaiting its commitment report, recycled backing short,
> or remit-ineligible (funded by the manual-budget path). A day that gave the
> mirror no slice is not listed. Any listed day keeps that mirror out of the
> `C` count until it closes, so `C = A` now also means no gated obligation is
> left at the source.
>
> On a Diamond deployed before #2760 the pass keeps its earlier line,
> `finalized day(s) neither remitted nor closed`, which cannot tell a gated
> obligation from a zero-budget day. There the rule is per ID: **stand down
> once every warned ID has been checked and found to carry no obligation; any
> ID that is a gated obligation keeps coverage manual until it clears.** A
> zero-budget day is never closed by anything, so on that build its ID keeps
> appearing for as long as it stays in the scan window.
> This matters most in exactly the incident this section is written for:
> if a finalized day is broadcast and you leave a mirror's claim gate open
> expecting the keeper to fund it, nothing will, and users hit the claim
> reverts this section warns about.

The steps above are the **manual** fallback. In normal operation the `apps/keeper`
keeper, running on the always-on machine, drives remittance itself
(`runRewardBudgetRemit`): on each tick it is due, running
against Base, it re-scans a bounded recent-day window per mirror, batches the
finalized-but-un-remitted days under the lane cap, quotes the exact fee, and
remits — keeping mirrors funded on a best-effort tick cadence (it does **not**
synchronize with broadcasts; see the Ordering caveat above). It is **dark by
default**.

> **The arming gate is GovernanceRunbook Step 3, not this list** (#2225).
> Step 3 is the one complete checklist: the keeper's private migrations (3a),
> `KEEPER_ROLE` on every chain (3b), the Base remittance signer (3c), the keeper
> EOA funded on every mirror as well as Base (3d), the lane (3e), the mesh
> watcher (3f) and the flags, last (3g). Check that list before arming. The four
> items below are the remittance-specific ones an operator needs at an
> incident, and they are not the whole gate:

1. `KEEPER_ENABLED=true` (master switch) **and** `REWARD_REMIT_ENABLED=true`
   (dedicated flag). Both are lines in the machine's env file,
   `/etc/vaipakam/keeper.env` ([`KeeperMachine.md`](KeeperMachine.md) §4),
   and take effect only when the keeper restarts. **Do not set them yet** —
   they are the LAST step, not the first; see the arming note after item 4.
   The acknowledgements that finalize each remit on Base are a separate pass
   with its own flag, `REWARD_REMIT_ACK_ENABLED` (#3100); arm it with this
   one, or every remit stays Pending.
2. `KEEPER_PRIVATE_KEY` set (the pass shares the keeper's signing key — without it
   the whole keeper stays disabled) **and** that EOA funded with native Base for
   gas plus each remit's quoted CCIP `msg.value`. An unfunded key arms the pass
   but every remit reverts / fails to submit. It must also be funded on **every
   mirror**: the remit-ack pass sends each acknowledgement from the mirror with
   that chain's quoted CCIP fee, so a key funded only on Base lands the
   remittances and fails every acknowledgement (GovernanceRunbook Step 3d).
3. That signing EOA authorized on-chain — either ADMIN, or granted the
   reward-remittance keeper role via `RewardRemittanceFacet.setRewardRemittanceKeeper(<keeperEOA>)`.
4. The `RewardRemittanceReceiver` deployed + registered on every mirror and the
   `vpfi-reward-budget` CCIP lane provisioned. This wiring is performed by the
   deploy scripts — `DeployCrosschain.s.sol` deploys the receiver (and writes it
   to the deployments artifact), and `ConfigureCcip.s.sol` registers the
   `vpfi-reward-budget` channel + calls the Diamond's `setRewardRemittanceReceiver`
   for each mirror; the lane's rate limits are set per the mainnet-deploy gates in
   CLAUDE.md § "Cross-Chain Security Policy".

**Arm last, and scoped to the keeper.** Items 2-4 are what make a remit
succeed rather than fail on-chain; `runRewardBudgetRemit` checks only the flags
and the key before heading for `writeContract`, so arming while the EOA is
unauthorized, the receiver unregistered or the lane unprovisioned produces
failed or unintended attempts against half-configured infrastructure. Set the
two flags only once 2-4 are verified.

**`KEEPER_ENABLED` is not a remittance switch.** If it is currently `false`,
setting it `true` here restarts every duty that gates on it — the gated passes,
plus at least one write path that is not one of them: the liquidity-confidence
relay's `setKeeperTier` submission, which becomes live again when
`depthTieredLtvEnabled` and `submitGloballyEnabled` are already on. Items 2-4
above validate only the remittance path.

**Do not take the count on trust, including from here.** What this flag
re-enables has been enumerated incorrectly at least three times in this
repository — twice in `apps/keeper/wrangler.jsonc`'s own re-enable note (Codex
#1924 r1/r2) and once in this warning, which named six passes and missed the
tier-write path.

Derive it from source rather than from any prose list, this one included — but
derive it from the **right** entry point, because there are two and the obvious
one is the minority case. `keeperBlockers` (`keeper.ts:891`) is the shared
gate: `isKeeperEnabled` wraps it, and `passIsArmed` calls it directly, which is
how `matcher`, `liquidator`, `autoLifecycle`, `graceDefault`, `periodicSettle`,
`rewardBudgetRemit`, `remitAck` and `commitmentReport` are gated. Only two call
sites reach `isKeeperEnabled` by name (`keeper.ts:268`,
`liquidityConfidence.ts:807`), so grepping for that alone finds two of nine and
looks conclusive. Enumerate `keeperBlockers`
callers, then `passIsArmed` callers.

So do not flip it from this procedure to turn remittance on. Either it is
already `true` — the normal case, remittance being added to a running keeper,
so set only the dedicated flag — or arming the whole keeper is its own
decision with its own prerequisites.

Set them on the machine, in `/etc/vaipakam/keeper.env` (`sudo -e
/etc/vaipakam/keeper.env`), then restart the keeper so it reads them. Arming is
the owner's decision and follows [`KeeperMachine.md`](KeeperMachine.md) §5 step
3 (one per-pass flag at a time, each validated on its own cadence):

```bash
# In /etc/vaipakam/keeper.env — the dedicated flag. This is the one this
# procedure is about:
#   REWARD_REMIT_ENABLED=true
# Only if the keeper as a whole is meant to be armed, and only having
# checked what else that restarts (KeeperMachine.md §5 step 2):
#   KEEPER_ENABLED=true
sudo systemctl try-restart vaipakam-keeper
```

Optional tuning vars: `REWARD_REMIT_LOOKBACK_DAYS` (default 45),
`REWARD_REMIT_LANE_CAP` (wei, default `50000e18`) and `REWARD_REMIT_MIN_PART`
(wei, default `1000e18`). Since #918 the cap is a ceiling on each **part**, not
a filter: every tick the pass sizes its part to the smallest of this cap, the
Base lane bucket's live tokens (`getRemitLaneBucket`) and, since #2960, the
mirror's inbound lane capacity from Base (`getRemitInboundLaneBucket`, read on
the mirror's own RPC), and a day larger than that is sent over several ticks
instead of being skipped. The mirror's end is bounded by its CAPACITY, not its
live tokens: a part above the capacity could never execute there, while its
bucket is drawn only at execution, after any part still in flight. An end the
pass could not read (no mirror RPC configured, a Diamond deployed before #2960)
is named in a warning and does not size the part. A part that would leave its
day owing waits, below `REWARD_REMIT_MIN_PART`, for the bucket to refill; a part
that completes its day is always sent. A tick that sends a part which leaves its
day owing logs `partial:` and does not count the mirror as covered. A drained
bucket logs `lane bucket empty` and sends nothing that tick. Since #2960 a day
still owing parts is continued whatever its age: Base lists every partly sent
day (`getRemitOpenDays`), the pass prepends the ones older than its scan and logs
`continuing N partly sent day(s)`. On a Diamond deployed before #2960 the list
is not routed, the pass warns `open-day list unread` every tick, and a partly
sent day older than `REWARD_REMIT_LOOKBACK_DAYS` must be continued by widening
the window or with the manual §2b procedure, as before.

**To disable in an incident** (e.g. a misconfigured lane, or to hand back to
manual control): set `REWARD_REMIT_ENABLED=false` (leaves the rest of the keeper
running, the acknowledgement pass included; also set
`REWARD_REMIT_ACK_ENABLED=false` to stop the keeper's acks) or `KEEPER_ENABLED=false` (stops the seven GATED passes — **not**
`runDailyOracleSnapshot`, which signs on `KEEPER_PRIVATE_KEY` alone and
keeps broadcasting; owner decision 2026-08-03 leaves it that way, see
#1466). Either is an edit to `/etc/vaipakam/keeper.env` followed by `sudo
systemctl try-restart vaipakam-keeper`; to stop every pass, the snapshot
included, stop the service instead ([`KeeperMachine.md`](KeeperMachine.md)
§6).

**`graceDefault` has its own switch, and it is the one that sells collateral.**
The pass submits `triggerDefault` for loans past their grace period, which
swaps or transfers the borrower's collateral, and it runs whenever both
`KEEPER_ENABLED` and `GRACE_DEFAULT_ENABLED` are `true`. So if that flag was
left `true` while the master switch was off, re-arming `KEEPER_ENABLED`
restarts autonomous defaults too. Check it before re-arming, and to stop only
this pass in an incident (a bad route source, a mispriced oracle) while the
rest of the keeper keeps running:

```bash
# In /etc/vaipakam/keeper.env:  GRACE_DEFAULT_ENABLED=false
sudo systemctl try-restart vaipakam-keeper
```

`triggerDefault` is permissionless, so stopping the pass stops only this
keeper's submissions; the lender's own close-out button and any third party
can still default a past-grace loan. `GRACE_SETTLE_IN_KIND_ENABLED`=false stops only the
pass's settlements in kind, where the lender takes the collateral itself;
sales go on, and one that fails on the way after the chain's opening time can
still settle in kind, so the switch is no guarantee: to rule it out, stop the
pass. The liquidator's own calls don't read that switch.

**`periodicSettle` has its own switch too, and it also sells collateral.**
The pass submits `settlePeriodicInterest` for periodic-interest loans whose
period's grace is over. When the period's interest is short, that sells the
part of the borrower's collateral the contract sizes to the shortfall. It runs
whenever both `KEEPER_ENABLED` and `PERIODIC_SETTLE_ENABLED` are `true`, so
check it before re-arming the master switch too. To stop only this pass:

```bash
# In /etc/vaipakam/keeper.env:  PERIODIC_SETTLE_ENABLED=false
sudo systemctl try-restart vaipakam-keeper
```

`settlePeriodicInterest` is permissionless, so stopping the pass stops only
this keeper's submissions; anyone can still settle an overdue period.

A deploy afterwards applies only the committed `KEEPER_RUNNER_ID` var, which
the config owns, and leaves the dashboard settings in place. No restore step
is needed.

**To stop everything, including the snapshot**, stop the keeper on the
machine: `sudo systemctl stop vaipakam-keeper`, as
[`KeeperMachine.md`](KeeperMachine.md) §6 describes. The Worker needs no
change: its schedule is already empty and its `scheduled` handler declines
every invocation. Two things about the stop are load-bearing in an incident
and neither is obvious:

- the stop is **graceful and has no timeout**: the tick in flight finishes
  first, so a pass that is mid-send completes that send before the process
  exits. **The confirmation is `systemctl is-active vaipakam-keeper`
  printing `inactive`**, not the command returning. A stop that hangs means
  a pass is waiting on a network call; §6 there says what to check before
  killing it; and
- a stop **does not survive a reboot**. To keep the keeper off until you
  decide otherwise, use `sudo systemctl disable --now vaipakam-keeper`.
  A stationary nonce is corroboration only — it is per-chain, and a RUNNING
  keeper has one anyway outside the snapshot window with no
  eligible work. The pass is idempotent and bounds its receipt waits, so stopping it never
strands funds — any in-flight day simply re-evaluates on the next armed tick or
via the manual procedure above.

---

## 3. Emergency pause

### Trigger criteria (pause **immediately**, decide later)
- External exploit evidence (funds leaving user vaults, unexpected `LoanInitiated` events).
- Oracle anomaly: price deviation > 20% vs. centralized reference, or a feed reports `answer == 0` / stale.
- Critical bug report from the audit channel or a private disclosure (`SECURITY.md`).
- Any `DayForceFinalized` that was **not** pre-authorized in ops chat.

### What does **not** require an emergency pause

- **L2 sequencer outage (single chain).** `OracleFacet.sequencerHealthy()` returning false is self-healing: `getAssetPrice` reverts `SequencerDown` / `SequencerGracePeriod`, `checkLiquidity` fail-closes to Illiquid, and both `RiskFacet.triggerLiquidation` and `DefaultedFacet.triggerDefault` revert `SequencerUnhealthy`. New loans with liquid collateral become unmintable until the feed recovers past the 1h grace window; existing loans are frozen in-place. Page the on-call for visibility but **do not pause** — paused state blocks repayment, which is exactly what borrowers need to do while their collateral prices are untrusted. If the outage lasts >4h, follow the §1 escalation path for the reward mesh (chain contribution will zero out naturally).

### Detect
- Tenderly alerts on unexpected transfers from Diamond.
- Subgraph alert on the three reward events (`ChainContributionZeroed`, `DayForceFinalized`, "stalled day").
- PagerDuty on-call page.

### Execute
Pauser multisig signs:
```
AdminFacet.pause()
```
This halts every `whenNotPaused` facet entry. What remains callable while paused (**by design**):
- `AccessControlFacet.grantRole / revokeRole / renounceRole`
- `DiamondCutFacet.diamondCut`
- `OracleAdminFacet.*` (so a bad feed can be swapped without unpause)
- `VaultBeacon.guardianRevokeVersion(id, successorId)` — the Pauser Safe moves every vault off a bad version, onto one registered at least seven days earlier (`versionUsableAt`, #3436); works **only** while paused (#3204)
- Every `whenNotPaused`-less getter

See `PauseGatingTest` for the canonical list.

**Cross-chain contracts pause separately.** `AdminFacet.pause()` only freezes
the Diamond's own facets. The stand-alone `GuardianPausable` cross-chain
contracts — `CcipMessenger`, the buyback receiver, the mirror
`RewardRemittanceReceiver` (#776), the mirror VPFI token and, on Base, the
canonical VPFI token (#937) — are frozen with
`contracts/script/pause-all-chains.sh` (guardian-signed), which enumerates all of them.
Run it alongside the Diamond pause to freeze the Base→mirror reward-budget
ingress too; the receiver can be kept paused while other CCIP channels resume.

**One network, not all of them.** When the trouble is one other network, close
it on every network that is still sound, and leave the rest running
([GovernanceRunbook](GovernanceRunbook.md), "Shutting one network off"). A pause
sent only to the network in trouble may never land.

### Decide (post-pause triage)
1. Is the issue a bad config (oracle/0x proxy/rewardMessenger / CCIP registry)? → Admin fix, unpause.
2. Is the issue a bug in a facet? → Prepare a diamond-cut replacing the facet (see `UpgradeSafety.md`). Unpause **only after** cut lands and tests pass on a fork. A bug that is not yet public is shipped through §10, so the fix does not announce it.
3. Is funds movement required (rescue)? → **Do not** unpause. Use `whenNotPaused`-exempt paths only; rescue logic must go through a diamond-cut.

### Unpause checklist
Queue an unpause that names the pause it lifts, never the plain `unpause()`
([GovernanceRunbook](GovernanceRunbook.md), "Incident response — unpause").
Before it runs:
- Root cause identified and fix deployed.
- Fork test reproduces the incident and shows the fix mitigates it.
- Communication drafted and ready to go out simultaneously with unpause.
- At least one board-of-directors-equivalent signoff logged in ops channel.

### Communicate
- Within 15 min of pause: "Protocol paused — investigating. No action required from users."
- Within 4h: first diagnosis post.
- Within 48h: full post-mortem.

---

## 3.5 Targeted snap-off — flash-loan / discount-path

When a problem is scoped to the liquidator-buys-at-discount path
(`RiskFacet.triggerLiquidationDiscounted` +
`FlashLoanLiquidator`), use a targeted snap-off instead of a full
protocol pause. The atomic-swap path (`triggerLiquidation`,
`triggerLiquidationSplit`) keeps running.

> **Tiers 1 and 2 act only on our own bot, and only while it is running and
> armed.** The keeper runs on the always-on machine
> ([`KeeperMachine.md`](KeeperMachine.md)), not as a Worker. Its settings are
> lines in `/etc/vaipakam/keeper.env`, read only when it starts, so Tier 1 is
> an env-file edit plus a restart. Its log is `journalctl -u vaipakam-keeper`.
> The "legacy still runs" reassurance below holds only while the keeper is
> running and `KEEPER_ENABLED` is `true`: stopped or disarmed, our bot runs
> neither the flash-loan branch **nor** the legacy partial / split / atomic
> branches, and a successful Tier 1 edit must not be read as preserving
> automated liquidation.
>
> **Tier 1 changes nothing on a chain with no FlashLoanLiquidator
> deployed**, which today is every chain: the flash-loan branch needs one
> before it runs at all, whatever `DISCOUNT_PATH_CHAIN_IDS` says. Doing Tier 1
> is harmless and leaves the posture correct, but on such a chain it is not
> the *response*.
>
> **The immediate on-chain stop for external callers post-handover is the §3
> GLOBAL protocol pause — not `pauseAsset`**; see the correction after Tier 3.
> Pre-handover, Tier 3 is a direct ADMIN_ROLE call and acts immediately.
>
> **Liquidation coverage from our side is manual after any start, restart,
> arming or host move, and stays manual longer than a running service
> implies.** `runLiquidator` returns immediately from `passIsArmed` while
> `KEEPER_ENABLED` is false, and the machine's own procedure (KeeperMachine
> §5) deliberately starts disarmed through a validation step that spans a
> full 15-minute cycle and the daily window. Keep manual coverage until
> **all five** hold. Shorter versions of this list have been wrong three
> times, each by letting a tick that did not do the work look like coverage:
>   1. The keeper is running on exactly one machine and holds the lease:
>      `systemctl is-active vaipakam-keeper` prints `active`, and the
>      journal since its latest start (the `journalctl … --since` command
>      in KeeperMachine §6, "Apply an env-file change") shows a tick's
>      `chains resolved` line and no `tick declined` line. A tick prints
>      that line only while it holds the lease. Do not wait for `acquired
>      the one-runner lease`: it appears only when the lease changes
>      hands, and a restart within the lease's 10 minutes renews it
>      silently. One keeper at a time is KeeperMachine §2; the Worker's
>      empty schedule is not evidence of anything here.
>   2. `chains resolved: N — …` naming the chains this deployment is
>      meant to serve. A chain whose RPC secret is missing or failing is
>      dropped silently, and the pass still finishes normally.
>   3. `liquidator done in Nms` with **no** `[keeper] liquidator skipped:`
>      line naming a blocking setting — `timedPass` logs `done` even for
>      a pass that returned instantly from its gate.
>   4. **One `liquidator chain=… scan complete: scanned=… atRisk=…
>      submitted=… noHealthFactor=…` line per chain in (2).** (`scanned`
>      counts the loans whose health factor was read; `noHealthFactor`
>      the illiquid loans and prepay-secured rentals, which have none by
>      design and are closed by the time-based default, #2579.) Count them; the count must
>      match. Do NOT substitute "I saw no error lines" — failures are
>      caught at several depths (`getActiveLoansCount`, a page fetch, a
>      multicall chunk, an HF read, and the per-chain catch), each with
>      its own distinct message, and every one of them still lets the
>      pass finish and log `done`. Three earlier versions of this
>      checklist tried to enumerate the markers *not* to see and were
>      incomplete each time. A missing `scan complete` line for an
>      expected chain means that chain was not scanned.
>   5. **A LATER tick must show `atRisk=0` on every chain — equality on
>      one tick is not enough.** `atRisk == submitted` was the earlier
>      rule here and it is too weak: `submitted` counts BROADCASTS, not
>      confirmations. Every success path in `maybeAutonomousLiquidate`
>      returns as soon as `writeContract` hands back a hash; none waits
>      for a receipt. So a transaction still pending, or one that
>      reverted on a state race, keeps the equality true while the loan
>      is still underwater.
>      `atRisk=0` on a subsequent scan is the observation that settles
>      it, because a liquidated loan leaves the active set — the scan
>      itself is the confirmation. Equality on the first tick tells you
>      only that nothing was skipped in the moment, which is still worth
>      checking: `atRisk > submitted` means loans were left untouched
>      right then, and the causes are a loan with no usable quote, a
>      missing keeper context or account, a caught submission error, or
>      `MAX_LIQUIDATIONS_PER_TICK`. Keep manual coverage until a whole
>      scan comes back with nothing at risk.

Three escalation tiers, least to most disruptive:

**Tier 1 — keeper-side snap-off (local edit, our bot only)**

Remove the chain from the keeper's `DISCOUNT_PATH_CHAIN_IDS` setting on
the machine and restart it:

```bash
sudo -e /etc/vaipakam/keeper.env   # remove <chainId> from DISCOUNT_PATH_CHAIN_IDS, or leave it empty
sudo systemctl try-restart vaipakam-keeper
```

The restart waits for the tick in flight, then the flash-loan
branch skips from the first tick after it → legacy
partial/split/atomic still runs while the keeper is armed. Affects
ONLY our bot; external liquidators are unaffected (use Tier 3 for
that). On a chain with no FlashLoanLiquidator deployed the branch was
not running anyway; see the box above.

**Tier 2 — pull our receiver from the per-chain config**

Edit [`apps/keeper/src/flashLoanProviders.ts`](../../apps/keeper/src/flashLoanProviders.ts),
delete the `liquidator:` line for the affected chain, commit and
merge to `main`. The machine's update timer deploys the merge within
about five minutes and restarts the keeper onto it
([`KeeperMachine.md`](KeeperMachine.md) §1), unless deploys are paused
there. Slower than Tier 1 but needs no shell on the machine. Same
blast radius as Tier 1.

**Tier 3 — flip the on-chain kill-switch (affects EVERYONE)**

```solidity
ConfigFacet.setDiscountPathEnabled(false)
```

Reverts every `triggerLiquidationDiscounted` call regardless of
caller — our bot AND external liquidators AND any keeper that
wrote their own receiver. Use this when the issue is in the
diamond's discount-path code itself (settlement math, sanctions
gate, oracle-fallback) and external liquidators must be stopped
too.

Post-handover this needs a Timelock-scheduled tx with the
standard wait (7 days, or 48h as an urgent fix the Pauser Safe approves by
its id) — **not an emergency lever once handover lands**.
Tier 3 is the "we have time to schedule a permanent fix" path.

**Correction (#1924 r16): `AdminFacet.pauseAsset` is NOT an
immediate lever for this incident**, and an earlier version of
this note listed it as one alongside Tier 1. It blocks NEW
exposure only — creation paths consult `requireAssetNotPaused`
and exit paths deliberately do not, so that existing positions
can always be closed out (see the `assetPaused` note in
`LibVaipakam`). `RiskFacet` never calls it, and
`triggerLiquidationDiscounted` gates on the GLOBAL
`whenNotPaused` alone. Pausing the asset therefore leaves the
discounted path fully callable by external liquidators.

So post-handover the immediate levers are **Tier 1** (our bot
only — and a no-op on a chain with no FlashLoanLiquidator
deployed, per the box above) and the **§3 global protocol pause**
(everyone). If the
defect is in the diamond's discount-path code and external
callers must be stopped now, the global pause is the only
immediate option; Tier 3 follows behind it as the targeted
permanent fix. Pre-handover, Tier 3 is a direct ADMIN_ROLE call
and does act immediately.

Full per-chain rollout sequence + troubleshooting in
[`FlashLoanLiquidatorRollout.md`](FlashLoanLiquidatorRollout.md).

## 3.6 Targeted snap-off — internal-match path (added 2026-05-15)

When a problem is scoped to the internal-liquidation match path
(`RiskFacet.triggerInternalMatchLiquidation` + the priority-window
gate inside `triggerLiquidation`), use a targeted snap-off instead
of a full pause. The atomic-swap path remains the protocol's
default fallback — disabling internal-match returns the system to
exactly today's behaviour (external liquidation across the full
LTV range), so the snap-off is non-disruptive to recovery.

Two escalation tiers, least to most disruptive:

**Tier 1 — bot-side snap-off (keeper-bot operator only)**

Stop the `internalMatcher` detector in
[`vaipakam-keeper-bot/src/detectors/internalMatcher.ts`](https://github.com/vaipakam/vaipakam-keeper-bot/blob/main/src/detectors/internalMatcher.ts)
on this chain. Either:
- Comment out the per-tick invocation, redeploy the bot, **or**
- Add an early-return on `chainId === <affected>` at the top of
  `runInternalMatcherTick`.

Affects ONLY our bot; external operators running their own
matcher detectors are unaffected (use Tier 2 for that). The
on-chain entry point stays callable; only OUR bot stops calling
it.

**Tier 2 — flip the on-chain kill-switch (affects EVERYONE)**

```solidity
ConfigFacet.setInternalMatchEnabled(false)
```

Reverts every `triggerInternalMatchLiquidation` call regardless
of caller AND short-circuits the priority-window gate inside
`triggerLiquidation` (external opens back up across the full
LTV range, exactly as today). Use this when the issue is in the
diamond's internal-match code itself (the cross-vault transfer
logic, the lifecycle transition, the per-leg incentive math)
and every operator's matcher must be stopped.

Post-handover this needs a Timelock-scheduled tx with the
standard wait (7 days, or 48h as an urgent fix the Pauser Safe approves by
its id) — **not an emergency lever once handover lands.**
Tier 2 is for "we want to permanently disable the match path
while we triage."

**Correction (#1924 r16): `AdminFacet.pauseAsset` is NOT the
immediate lever here either**, and an earlier version of this
note said it was "the immediate-effect lever for the affected
asset's loans" — which is precisely backwards. Existing loans
are exactly what an asset pause does not touch: creation paths
consult `requireAssetNotPaused`, exit paths deliberately do not
so positions can always be closed out, and `RiskFacet` never
calls it at all. `triggerInternalMatchLiquidation` gates on the
GLOBAL `whenNotPaused` only. For an immediate stop that binds
every operator's matcher, the §3 global protocol pause is the
lever; Tier 2 follows as the targeted permanent fix.

### What does NOT require flipping the internal-match
kill-switch

- **A single match transaction reverts.** The bot's revert is
  visible in `internalMatcher.submit.failed` log lines but
  doesn't risk protocol funds — the tx rolled back atomically.
  Common causes: lost a race to another matcher, kill-switch
  flipped between simulate + execute, vault balance drifted.
  Investigation only; no action.
- **Spurious bot revenue.** The 1% per-leg incentive is bounded
  by the per-leg matched notional. A spike in `InternalMatchExecuted`
  emissions means the path is working as designed. Validate via
  `getInternalMatchConfigBundle()` returning the expected `(true,
  150, false)` tuple and the per-tier liquidation thresholds via
  `getTierLiquidationLtvBps()`.

### Symptoms that DO warrant a snap-off

- Loans transitioning to `LoanStatus.InternalMatched` while
  having non-zero `principal` — bug in the lifecycle transition.
- Borrower's vault balance + collateralAmount drifting after a
  match — bug in the cross-vault transfer.
- Matcher receiving > the cap'd `internalMatchIncentivePerLegBps`
  in a single match — bug in the incentive math.

---

## 3.7 Targeted snap-off — feature kill switches (#633, added 2026-06-18)

Six on-chain levers that stop one feature each without a full
protocol pause. Four have **PAUSE semantics: default `false` = active; set
`true` to pause** (opposite polarity to the two `cfgAuto*Enabled` flags,
where `false` stops). Setters on `AdminFacet`; full catalogue in
[`AdminConfigurableKnobsAndSwitches.md`](AdminConfigurableKnobsAndSwitches.md)
§"#633 — Feature kill switches". Reach for the narrowest lever that
contains the incident before considering the full `AdminFacet.pause()` (§3).

| Incident scope | Lever | Effect |
| --- | --- | --- |
| A single DEX/aggregator swap venue compromised or illiquid | `AdminFacet.setSwapAdapterDisabled(adapter, true)` | Failover path **skips** the venue; split path **reverts `SwapVenuePaused`**. Other venues + the rest of the protocol keep running. A sale never counts a stopped venue as a failed attempt. Read "Stopping a sale venue" below first. |
| Keeper-key compromise / misbehaving bot fleet | `AdminFacet.setKeepersPaused(true)` | Freezes every keeper authority: delegated third-party keepers (liquidation follow-ups, aggregator keeper path), every `KEEPER_ROLE` entry (liquidity-tier relay, reward commitment report) and the reward remittance keeper (#1638). Owners still act on their own positions; permissionless liquidation and ADMIN's own remittance stay open, and so do the steps open to anyone since #3934: the in-place extension (stop it with `AdminFacet.setAutoExtendEnabled(false)`) and an Auto-lend slot's roll and held-payment re-commit while the slot lends again what comes back. On a key compromise also revoke the key's `KEEPER_ROLE` so the unpause does not hand it back. |
| A Yearn-style external yield aggregator compromised / mispricing | `AdminFacet.setAggregatorAdaptersPaused(true)` | Blocks onboarding a new aggregator AND filling an existing aggregator's standing intent. Ordinary user intents unaffected. |
| Peer-protocol on-chain LTV reads look manipulated | `AdminFacet.setPeerLtvReadsPaused(true)` | Each tier's limit becomes the lower of its set cap and the last reading, so a pause never raises one. The readings are dropped when the pause ends, so an unpause can't re-trust a stale one. |
| Automatic extensions misbehave | `AdminFacet.setAutoExtendEnabled(false)` | No extension by anyone but the borrower-position holder. |
| Automatic refinancing misbehaves | `AdminFacet.setAutoRefinanceEnabled(false)` | The matcher completes no refinance. A lender can still accept a request directly. |

**Who stops, who starts.** The pause wallet stops any of the six at once,
before and after the handover. Only the admin starts one again, which after
the handover is the Timelock. To end a stop, read
`AdminFacet.featureStopState(feature, subject)` and queue
`AdminFacet.restartFeature(feature, subject, stops)` with the count it
returned: that waits 48 hours. If the feature is stopped again meanwhile, the
queued restart fails and changes nothing; queue a new one with the new count.
The setter's own "on" value also starts a feature, with the standard 7 days.
A feature or venue that never ran starts only that way.

**Stopping a sale venue.** Run
`bash contracts/script/stop-sale-venue.sh <network>` to see the venues and
which are on, then again with the adapter's address: it prints how many would
be left, and the call for the pause wallet to sign. For the last venue it
prints the call that stops new loans as well.

- With the best venue off, a large sale may fail on the others and end in
  kind sooner.
- A venue stop gives borrowers no extra time. Only the platform pause does.
- **Never stop the last venue by itself.** With none on, every sale of
  collateral refuses (`NoEnabledSwapRoute`), so falling loans can't be closed
  while new ones still open. Decide the last venue's stop and the platform
  pause (§3) together, as one decision. If the platform must keep running, at
  least stop new loans in the same decision:
  `LegalFacet.setNetworkClosing(true)`, also the pause wallet's call. Nothing
  new opens then, and every open loan can still be repaid and closed.
- An alert comes when one venue is left on a network, and an urgent one when
  none is.

None of them touches user funds or per-user consent. Stopping is immediate
before and after the handover; starting again waits. The immediate lever
for a single asset is the per-asset pause (`AdminFacet.pauseAsset`), and only
for the reasons in §3.8: the asset's own code takes, freezes or blocks
what vaults hold or breaks a close-out, or the platform's own reading of the
asset (a mispricing aggregator, manipulated peer LTV reads) is shown wrong so
new positions would open on false numbers, and then only while that reading
is wrong.

### Confirm afterwards

- The targeted feature is actually stopped (e.g. a `triggerLiquidationSplit`
  through a paused venue reverts `SwapVenuePaused`; a paused keeper path
  reverts `KeeperAccessRequired`, `KeepersPaused` or `KeepersGloballyPaused`).
- Unrelated paths still run (ordinary liquidation, repayment, claims) —
  these are surgical levers, not a global pause.

### Diagnostic — auto-lend delegated rolls / keeper-gated fills not happening

Symptoms when the **published `keeperAddress` doesn't match the keeper's
actual signing key** (so lenders delegated to the wrong address, #625 WI-1)
— with `keepersPaused` **false** (not a deliberate freeze):

- **Auto-roll** broadcasts and **reverts `KeeperAccessRequired`** (the roll
  is a direct on-chain submit), visible in the keeper logs.
- **Keeper-gated (signed-fill) `matchIntent`** does **not** surface as a
  revert log — the keeper calls `previewIntent` first, gets the
  `KeeperUnauthorized` intent code, and **abandons the intent before
  broadcasting**. So this side shows up as fills silently never happening,
  not as an error. Check both.

This is a config issue, not an on-chain incident:

1. Compare the **live published** address — the `getDeployment(chainId).keeperAddress`
   value actually shipped in the dapp (`packages/contracts/src/deployments.json`
   / the deployed frontend bundle), **not just** the source
   `contracts/deployments/<slug>/addresses.json` (a fixed source that wasn't
   re-exported or redeployed still serves the stale address) — against
   `cast wallet address --private-key "$KEEPER_PRIVATE_KEY"` for the
   `apps/keeper` Worker on that chain.
2. If they differ: correct `keeperAddress` in `addresses.json`, re-run
   `bash contracts/script/exportFrontendDeployments.sh`, and **redeploy the
   dapp** (confirm the live bundle now serves the right address). Lenders
   re-run the (idempotent) delegation step in the Auto-lend card against the
   corrected address.
3. **Revoke the mispublished keeper before closing the incident.** Re-delegating
   to the correct address only *adds* the new grant — the old (wrong) EOA keeps
   its `SIGNED_FILL` / `AUTO_ROLL` authority on every lender who already
   approved it, and the on-chain auth accepts *any* approved address with the
   bit. If that address is attacker-controlled or later compromised it can
   still act, so affected lenders must `revokeKeeper(oldAddr)` (the dapp's
   Keeper Settings page) — or keep delegated keepers paused
   (`AdminFacet.setKeepersPaused(true)` — the keeper-pause lever in the table
   above) until they have — before treating it as resolved. (Auto-FILL of
   *permissionless* intents is unaffected — it needs no delegation.)

See the Deployment Runbook "Auto-lend keeper address" section.

---

## 3.8 The per-asset pause — when it may be used (#3880)

`AdminFacet.pauseAsset(asset, ground, notice)` is the one place the platform acts on a
named asset, so its use is bound by a written rule. Read this before
reaching for it. The design is
[`ProjectKitDesign.md`](../DesignsAndPlans/ProjectKitDesign.md) section 8
(guard 3) and section 14.

**What it does.** It stops new positions in the asset, on either leg: a new
offer, an offer change, an acceptance, a match, funding a standing intent, a
standing-intent fill or roll and an instant takeover. A lender's sale of a loan that names the asset (both routes) is
refused too, because a sale opens a position for its buyer. Every close-out
stays open: repaying, claiming, withdrawing, defaulting, liquidating,
cancelling an offer, and taking capital out of a standing intent (or
cancelling it).

The steps that add backing to a loan already open stay open too (#3887):
adding more of the asset as collateral, the collateral reserve's top-up from
a standing instruction, and funding a loan reserve in it.

It is never the lever for stopping a defect in the platform's own code (see
the corrections in §3.5 and §3.6): that is the global pause (§3) or a
targeted kill switch (§3.7).

**When it may be used.** For one of three reasons, each shown, not
suspected. The contract takes the reason as the pause's ground (#3978) and
refuses a pause that names none: reason 1 is `HostileTokenCode`, reason 2
`WrongReading`, reason 3 `PosingAsAnother`.

1. **The asset's own code** is shown to take, freeze or block what vaults
   hold (for example a token whose owner can seize or freeze balances held
   by a vault, or refuse transfers out of one), or to break a close-out (a
   token whose transfer now reverts or delivers less than sent, so a
   repayment, liquidation or claim on it cannot complete).
2. **The platform's own reading of the asset** is shown to be wrong or
   manipulated, so new positions would open on false numbers: its price
   sources, its liquidity reading, or a limit taken from an outside reading.
   The pause lasts only while that reading is wrong; lift it once the
   reading is repaired or replaced.
3. **The token poses as another** (#3978): it presents another token's
   name or symbol and is not that token's contract on this network, shown
   by the two addresses (the token's own, and the contract the other token
   is known by on this network). This reason is new with the grounds list
   and is waiting for Security's reading.

"Shown" means the behaviour is demonstrated: by the asset's code, a
transaction on chain, a reproduction against a fork, or a comparison of the
platform's reading with the market it claims to read. A report or a
suspicion starts the investigation; it is not the reason.

"Shown" in the second reason means that a reading the platform uses
disagrees with something anyone can check. Four cases count: the platform's
price sources disagree with each other past the price guard's own bound; a
feed is stale or halted; a liquidity reading was moved by a trade in the
pool with no matching move in the wider market, named by its transaction; or
a limit taken from an outside reading is shown to be in error. If the
platform's readings agree with independent sources, the second reason does
not apply, however fast or far the price moves.

**When it is never used.** Not because the market price moved (a crash or
thin liquidity on its own is handled by the risk rules and the price guard),
not for the asset's reputation or its issuer's conduct, and never at
anyone's request, the asset's own project included.
The pause does not stop liquidation, default or repayment, so it is never a
tool against a price move.

**Each use is published, in [`AssetPauseLog.md`](AssetPauseLog.md), with
its reason when the pause is placed.** A notice for the second reason names
the reading, the discrepancy, and the block or the transaction that shows
it. The contract refuses a second-reason pause without its notice hash, so
the notice is written before the pause. Checklist, in this order:

1. Write the notice (the log's "Notice" block: the reason and one sentence;
   for the second reason also the reading, what it disagrees with, and the
   block or transaction that shows it). Its hash is the keccak-256 of the
   block's text exactly as it will be committed, as the log's rules state
   (`cast keccak "$(cat notice.txt)"`).
2. Pause (`pauseAsset(asset, ground, noticeHash)`) and confirm the
   `AssetPauseEnabled` event carries the ground and the hash. For the first
   or third reason, if the notice cannot be written yet, pass a zero hash;
   attach it once with `attachAssetPauseNotice(asset, noticeHash)` as soon
   as it is written (the app shows "notice to follow" until then). For the
   first reason only, evidence that would help someone exploit a fault that
   is still open stays out of the notice and is added once safe.
3. Open the log entry straight away, through a commit to `main`, with the
   notice block verbatim, the transaction, and what the pause stops that
   day.
4. Correct anything later with a new line under the entry; never rewrite
   one (the notice block itself is never edited: its hash is on chain).

A second pause of a paused asset is accepted: it records its own ground and
its own notice (write one for it, and add it to the entry), moves the asset's
pause count, and leaves the time the asset was first paused as it is. A lift
that waits in the Timelock naming the earlier count can then no longer run.
A pause with no entry is a defect in the response, and the daily launch check
reports it, as it does a second-reason entry with no stated discrepancy.

**Lifting it.** After handover, a lift needs `ADMIN_ROLE` or
`UNPAUSER_ROLE`, both held by the Timelock. Use
`unpauseAssetIfPauseCount(asset, count, liftNoticeHash)` with the count from
`assetPauseState(asset)`: it lifts that one pause and waits the restart
delay (48h). Read the count last, just before queuing: a further pause and a
watcher's window (below) each move it. The plain `unpauseAsset` waits the standard delay. The Pauser
Safe can cancel either; the Pauser Safe cannot lift its own
pause. Before handover the admin lifts it directly; say so in the lift line
when that happens. Record the lift as a lift line under the entry, with what
changed in the asset's code or in the platform's reading. A lift names no
ground: it carries the hash of its own notice block, written first
(`unpauseAsset(asset, liftNoticeHash)`), and its event repeats the ground
in force and the pause time. A lift of an asset not paused is refused, so
a Timelock batch that lifts several assets fails whole if any one of them
is already lifted: before queuing, check each asset's state with
`getAssetPause(asset)` and leave out any asset no longer paused.

**Who.** The Pauser Safe (`PAUSER_ROLE`) or the admin.

**The watcher's timed pause of one asset (#4498).** The watcher
(`WATCHER_ROLE`) may open a timed pause of one asset with
`autoPauseAsset(asset, signal, reason)`. It stops what the pause above stops
and ends by itself after the auto-pause duration (30 minutes by default). It
is not one of the three grounds and takes none: it states a signal from its
own list, `PricesDisagree` (the asset's price sources disagree) or
`WithdrawalsTooFast` (withdrawals of it run at the speed limit), its figures
and its end, in `AssetAutoPaused`. `getAssetPause(asset)` shows it beside the
standing pause.

- The watcher can neither lift a pause nor place a standing one. A repeated
  signal inside an open window changes nothing.
- Three windows at most open per cooldown period (`setAssetAutoPauseCeiling`,
  1 to 10), and one asset's next window waits a full cooldown after its last
  one's stated end, a lift included.
- The last place of a period is kept for `PricesDisagree`: a
  `WithdrawalsTooFast` window opens only while fewer than the ceiling less one
  have opened, and with a ceiling of 1 never. Past that, use the pause wallet.
- Under a standing pause of the asset, or a manual pause of the platform, a
  window is recorded and moves the count, but takes no place in the ceiling
  and starts no cooldown.
- **When one opens:** read the figures in the event. If they show one of the
  three grounds, place the standing pause with its notice before the window
  ends. If they are a false alarm, let it end; a lift through the Timelock
  takes longer than the window. No entry in `AssetPauseLog.md` is owed for a
  window alone.
- A lift ends both, so one queued before the window opened names an older
  count and no longer runs. Queue a new one if the standing pause should
  still be lifted.

---

## 4. Off-chain alert-rail key compromise

The alert senders hold two long-lived secrets — `TG_BOT_TOKEN` (Telegram
bot, the agent only since #1722) and `PUSH_CHANNEL_PK` (Vaipakam Push
channel signer). Neither
controls on-chain authority, so neither requires an emergency
on-chain pause. Both **do** allow brand-impersonation (sending
arbitrary notifications to our subscriber base under the Vaipakam
identity), so rotation is time-sensitive.

### Vaipakam Push channel reference

- **Channel address:** `0x6F5847A0CA1F2cB1bbEf944124cE5995988a1D6b`
- **Public URL:** <https://app.push.org/channels/0x6F5847A0CA1F2cB1bbEf944124cE5995988a1D6b>
- **Signer secret:** `PUSH_CHANNEL_PK`, held in two places: the agent
  Worker's account-level Secrets Store entry, and the keeper machine's env
  file (`/etc/vaipakam/keeper.env`, [`KeeperMachine.md`](KeeperMachine.md)
  §4). Both sign as this channel, so both are sources to search and both
  must be rotated.
- **Channel setting:** `PUSH_CHANNEL_ADDRESS` (#1456): a plain var on the
  agent, and a line in the keeper machine's env file. Both send through the
  shared rail (`packages/push`, #2248), so both honour it the same way: unset,
  each posts as its own signer's address. Set it in BOTH places, or the two
  senders post as different channels. Compare the two settings by hand:
  `GET /push/status` answers for the agent's rail only, so a difference on
  the keeper machine does not show there.
- **Frontend:** nothing to set since #2251. The Alerts card links to the
  channel the agent reports from `GET /push/status`.

### Symptom
- Subscribers report Vaipakam notifications they did not opt into,
  containing phishing copy, off-protocol links, or messages that
  contradict known protocol state.
- Successful `Push API` sends that none of our schedules initiated, in
  either sender's log: `wrangler tail` for the agent, `journalctl -u
  vaipakam-keeper` on the keeper machine.
- Telegram inbound webhook traffic looks scripted (high-frequency
  `/start <code>` posts from new chat IDs). Since #2753 a post that did not
  come from Telegram is refused (401) before it is read, so a burst of 401s
  on `/tg/webhook` is someone probing the route; scripted traffic that
  PASSES the check came through Telegram itself, which a 24-symbol link code
  keeps from guessing its way to a link.

### Detect
- Search BOTH senders' logs: the agent's (`wrangler tail`, or its Workers
  logs in the dashboard) and the keeper's (`journalctl -u vaipakam-keeper`
  on the keeper machine, which runs the HF-band watcher and sends Push and
  Telegram alerts with the same two secrets). Searching one leaves the
  other sender unexamined. In each, look for unexpected
  **`[push] sent`** lines outside its schedule — that is the success line, and it is the one that matters
  here. `[push] send` does NOT match it: the only line containing that exact
  string is `[push] send failed`, so the documented term used to return every
  failure and not one unexpected send, which is precisely inverted for this
  investigation. Failures are still worth a look, so search both:
  `[push] sent` for deliveries and `[push] send failed` for attempts that
  did not land.
- Cross-reference the channel's recent broadcast history at
  <https://app.push.org/channels/0x6F5847A0CA1F2cB1bbEf944124cE5995988a1D6b>
  against our own send log.

### Execute — Telegram bot rotation

**There is no overlap window to engineer.** A Telegram bot has exactly
one token, and `@BotFather`'s `/revoke` invalidates the old one and
issues the replacement in the same reply — you cannot hold a working
new token before the old one dies. (`/token` only *displays* the
current token; it does not mint one.) So the outage is unavoidable and
the only thing under your control is its LENGTH. Every step that does
not need the new token is therefore pre-staged, and exactly one command
runs after revocation.

1. **Pre-stage, while the old token still works.** Resolve the store id
   and the existing secret's id. `TG_BOT_TOKEN` ALREADY EXISTS in the
   account-level Secrets Store, so the rotation is an UPDATE and needs
   that id — `secret create` fails on a duplicate name, and discovering
   that *after* `/revoke` is what leaves both sides with no working
   credential.

   ```bash
   STORE=<the vaipakam-credentials store id>
   # --per-page: the default is 10 and the store holds ~22 secrets, so
   # the flag is required or TG_BOT_TOKEN may simply not be on the page.
   wrangler secrets-store secret list "$STORE" --remote --per-page 100
   SECRET_ID=<TG_BOT_TOKEN's id from that listing>
   ```

   Rotation is in the **account-level Secrets Store**, NOT per Worker.
   The pre-split `hf-watcher` Worker was removed by the Stage 3 split; the live consumers
   is `apps/agent` alone. It resolves `TG_BOT_TOKEN` from the shared
   store, and a per-Worker `wrangler secret put` would not rotate it. **The
   keeper holds no copy** (#1722): it sends its Telegram alerts through the
   agent's keeper routes with its own `KEEPER_AGENT_TOKEN`, so a bot
   rotation needs no write on the keeper machine. (That route token is
   rotated on its own: one fresh value written to the store and to
   `/etc/vaipakam/keeper.env` together, then the agent redeployed and the
   keeper restarted.)
2. From `@BotFather`: `/revoke`. The old token dies within seconds and
   BotFather's reply contains the NEW token. The outage starts here.
3. Write the new token with the id resolved in step 1 — a single
   command, no lookups:

   ```bash
   # No --value and no pipe: wrangler prompts for the secret and it never
   # enters the command line, so it cannot be recovered from shell history
   # afterwards. Wrangler's own help calls --value "Only for testing. Not
   # secure as this will leave secret value in plain-text in terminal
   # history". A credential minted to evict an attacker is the last one that
   # should be left lying on the workstation.
   wrangler secrets-store secret update "$STORE" \
     --secret-id "$SECRET_ID" --remote
   ```
4. Re-register the webhook with the secret derived from the NEW token. The
   agent derives the secret it checks from whichever token it holds, so
   until this step runs every delivery is refused (401) and the bot is
   silent — a rotation that skips it fails closed, not open. The token must
   not be typed into a command: that would undo step 3's prompted upload by
   writing the freshly minted credential into shell history, and into the
   process list where any other user on the box can read it from `ps`. The
   registration script prompts for it with the echo off and sends it only
   inside its own process:

   ```bash
   cd apps/agent && node scripts/register-telegram-webhook.mjs
   ```

   It calls `setWebhook` with the URL and the derived `secret_token`, then
   `getWebhookInfo`, and prints what Telegram reports. A plain `setWebhook`
   without `secret_token` is NOT a substitute: the bot would stay silent.
   Between this step and step 5 an agent isolate still holding the old token
   computes the old secret and refuses deliveries; Telegram keeps undelivered
   updates and retries them, so a link code sent in that window lands once
   the redeploy is done (or expires, after ten minutes, and the user asks
   for a new one).

   `agent.vaipakam.com`, NOT `api.vaipakam.com` — the latter belonged to
   the removed hf-watcher and no current Worker binds it; `/tg/webhook`
   exists only in `apps/agent`. Telegram accepts `setWebhook` against a
   dead host without complaint, so getting this wrong fails SILENTLY: the
   bot simply stops receiving updates.
5. Redeploy the agent to flush in-memory clients tied to the old token:

   ```bash
   pnpm --filter @vaipakam/agent run deploy
   # `run deploy` carries --keep-vars. It is REQUIRED for the agent, not
   # merely harmless: RECIPIENT_VALIDATING_TOKENS and OPENSEA_OFFERS_MAX_PAGES
   # are dashboard-managed and absent from its config, so a bare deploy
   # switches recipient-token validation off.
   ```

   Nothing changes on the keeper machine: the keeper holds no bot token
   (#1722). Until the agent's redeploy, the keeper's Telegram alerts that
   the agent could not send come back as not delivered, and the keeper's
   run lines say so; they should stop after it.

No subscriber action required — the bot's @-handle stays
`@VaipakamBot`, only the API token rotates.

### Execute — Push channel signer rotation

**Since #1456 there is ONE signer-swap path, and it has preconditions.**
The agent posts as the channel named by `PUSH_CHANNEL_ADDRESS`, so a new key
can post as a DELEGATE of the existing channel: the channel owner calls
`PushCommV2.addDelegate(<new signer>)` (and `removeDelegate` for the old one),
you write the new key over `PUSH_CHANNEL_PK`, and subscribers keep receiving.
That works only if (a) `PUSH_CHANNEL_ADDRESS` is set to the channel, and (b)
the channel OWNER key is not the compromised one — a compromised owner can add
delegates too. It is why the owner key should be held cold and the Workers
should sign as a delegate. The keeper takes the same path (it sends through
the same shared rail since #2248), provided its env file sets
`PUSH_CHANNEL_ADDRESS` too. If either precondition fails, read on.

**Otherwise: there is no signer rotation, and there is no ownership
transfer.** With `PUSH_CHANNEL_ADDRESS` unset, both senders derive the
channel identity from the signing key
(`channelCaip = eip155:1:<wallet(PUSH_CHANNEL_PK).address>`), so changing the
key changes *which channel the platform posts as*. And Push does not
implement channel-ownership transfer at all — `PushCoreV2` declares a
`ChannelOwnershipTransfer` event that is never emitted, and the primitive
with that shape is `PushCommV2.addDelegate`, which grants delegated SENDING
rights while the channel stays with its creator. Earlier versions of this
runbook told the operator to transfer ownership; do not go looking for it.

So rotating this key is a **channel migration**, and subscribers do not come
with it. Budget for that before you start.

**Failure mode to know before you act:** a send to a channel Push does not
know does not throw anything user-visible. `sendPush` catches and logs
`[push] send failed subscriber=… err=…` and moves on — fail-soft and
UNALERTED. Nothing pages, nothing appears in the app. The only place it shows
is the log: `wrangler tail` for the agent, `journalctl -u vaipakam-keeper` on
the keeper's machine. Verify there rather than assuming success.

1. From a clean EOA you control, **create a new Push channel** —
   `createChannelWithPUSH`, which requires a **50 PUSH stake**. This is not
   optional and not avoidable: the new key must be a channel Push recognises
   or every send is rejected. Acquiring PUSH mid-incident is not a fast path,
   so treat the stake as a standing prerequisite for being able to rotate.
2. Write that EOA's private key over `PUSH_CHANNEL_PK` in the **account-level
   Secrets Store** — `apps/agent` binds it from there, so a per-Worker
   `wrangler secret put` would not rotate it. **The keeper does not read the
   store:** it runs on the always-on machine and reads `PUSH_CHANNEL_PK` from
   `/etc/vaipakam/keeper.env` ([`KeeperMachine.md`](KeeperMachine.md) §4), so
   step 3 writes it there separately:

   ```bash
   STORE=<the vaipakam-credentials store id>
   # --per-page 100: the default page size is 10 against ~22 secrets, so the
   # flag is required or PUSH_CHANNEL_PK may simply be absent from the page.
   wrangler secrets-store secret list "$STORE" --remote --per-page 100
   # No --value and no pipe — wrangler prompts, so the key never enters
   # shell history (see the Telegram step above for why that matters).
   wrangler secrets-store secret update "$STORE" \
     --secret-id <PUSH_CHANNEL_PK's id> --remote
   ```
3. Redeploy the agent, and restart the keeper with the new key, so both
   drop their cached PushAPI clients:

   ```bash
   pnpm --filter @vaipakam/agent run deploy
   # Same as the Telegram rotation: `run deploy` carries --keep-vars, which
   # the agent REQUIRES (RECIPIENT_VALIDATING_TOKENS,
   # OPENSEA_OFFERS_MAX_PAGES).

   # On the keeper machine: write the new key over PUSH_CHANNEL_PK in the
   # env file, then restart so the keeper reads it.
   sudo -e /etc/vaipakam/keeper.env
   sudo systemctl try-restart vaipakam-keeper
   ```
4. **Point both senders at the new channel.** Set `PUSH_CHANNEL_ADDRESS` to
   the new channel (or clear it, when the new key IS the new channel's owner)
   on the agent's vars AND in the keeper machine's env file, then restart the
   keeper. No app redeploy is needed since #2251:
   the Alerts card links to whatever channel the agent reports from
   `GET /push/status`, so the link moves with the agent. Confirm it: open
   `/settings` and check that "Open the Push channel" points at the new
   channel. A link still on the old address means the agent's var is stale,
   and it sends every user to subscribe to a channel the platform no longer
   posts to — a subscribe that succeeds, so nothing signals the mistake.

   (Before #2251 this step set `VITE_PUSH_CHANNEL_ADDRESS` and redeployed
   the app. That variable is no longer read.)
5. Update the **Vaipakam Push channel reference** block at the top of this
   section, so the next incident does not cross-reference a dead channel.
6. Verify on both consumers that a send actually SUCCEEDS: `wrangler tail`
   for the agent, and `journalctl -u vaipakam-keeper` on the keeper's machine.
   Look for `[push] sent channel=…` carrying the new channel
   address. (The line deliberately does not name the subscriber: it fires on
   every notification, so carrying the wallet would leave a routine
   wallet-to-event trail in observability. The channel is the field a
   rotation changes, and it is all this check needs.) Two quiet logs are NOT
   confirmation: sends only happen
   when an eligible subscriber event occurs, so silence means "nothing has
   been attempted yet" and "every attempt is failing" equally. Wait for a
   real send, or trigger one, before calling the migration done. Check both:
   an incompatible signer on either one stays undetected until that one
   sends, and a keeper still posting with the old channel address means its
   env file was not updated or it was not restarted.
7. Tell subscribers to re-subscribe (see **Communicate**). They are subscribed
   to the OLD channel and nothing migrates them.

**The old channel stays with the compromised key.** There is no way to take
it back, so assume the attacker can keep posting to the original subscriber
set until Push acts on an abuse report. That is the strongest argument for
announcing the migration loudly and quickly, and for the guard rail below
about never reusing this wallet.

**What #1456 changes.** It makes the channel id a configured value rather
than something derived from the key. Once it lands, the compromised key can
be replaced by `addDelegate`-ing a fresh sending EOA from the channel owner
and pointing `PUSH_CHANNEL_PK` at it — the channel id, the stake and every
subscriber stay put, and this whole section collapses to a two-line secret
swap. Until then, plan for migration. If a rotation is foreseeable rather
than an emergency, landing #1456 first is strictly better.

### How the keeper's arming flags are actually held

**On the machine, which is where the keeper runs now, they are lines in
`/etc/vaipakam/keeper.env`**, read when the keeper starts
([`KeeperMachine.md`](KeeperMachine.md) §4–§5). No Worker deploy touches them,
and the rotation steps above no longer deploy the keeper Worker. What follows
is the record of how they were held on the Worker. The confirmation that carries over unchanged is the log:
each gated pass prints `[keeper] <pass> start` or a `skipped:` line naming the
setting that held it, on every tick it is due.

**An earlier version of this section had this backwards, and its advice
would have created the very hazard it warned about.** It is corrected here
rather than quietly deleted, because the reasoning is the useful part.

The claim was: a bare `wrangler deploy` of `apps/keeper` deletes
`KEEPER_ENABLED` and silently disarms the keeper, so always pass
`--keep-vars` — and better still, commit the flags into `wrangler.jsonc`'s
`vars`.

The `--help` text quoted in support of it is real and says what it was said
to say: *"When not used (or set to false), Wrangler will delete all vars
before setting those found in the Wrangler configuration."* The error was
in the premise, not the citation. **That sentence governs plain `vars`, and
`KEEPER_ENABLED` is not one.** Verified against the live deployment
(2026-07-30): on `vaipakam-keeper` it is a **`secret_text`** binding,
`KEEPER_PRIVATE_KEY` is a `secrets_store_secret`, and `TG_BOT_USERNAME` is
the only genuine `plain_text` var. Secrets are not rebuilt from the
committed config and a bare deploy does not touch them.

So: a bare keeper deploy does **not** disarm the keeper, `--keep-vars` is
not what protects it, and the recommendation to move the flags into `vars`
would have converted a binding that is currently safe into one that a later
bare deploy really would delete. It was the one change that could have made
the documented failure possible.

What the source of the confusion was, and it is worth knowing:
`apps/keeper/wrangler.jsonc` described all three flags as
"operator-managed vars (non-secret config — plain `vars`)" while the
deployment held them as secrets. **The comment was wrong, not the
deployment** — #2223 fixed it (closing #1465), so the config now agrees with
this section rather than contradicting it.

`--keep-vars` is left on the agent's rotation deploys above. It is harmless,
and a deploy flag that preserves state is not worth removing under incident
pressure — but it was never the thing keeping the keeper armed.

The readback below still matters, for a different reason than originally
given: not because a deploy may have deleted a flag, but because a rotation
may have set one wrong.

After **any** change to the keeper's env file, confirm the flags by the log
lines above rather than by the file alone: the running keeper holds what it
read at its last start. `OffChainRestore.md` §7a step 4 describes the
case-sensitivity trap between the two guards.


### Communicate
- Within 30 min of detection: post on official channels (X, Discord)
  that any unsolicited notifications since `<timestamp>` are not
  from Vaipakam, point at the genuine channel URL above, and
  describe the rotation in progress.
- Within 24h: post-mortem with root cause (worker secret leak vs.
  Push.org account takeover vs. transit interception) and
  preventive controls.

### Guard rails
- Never reuse the channel-owner wallet for any treasury or
  governance role.
- Audit `PUSH_CHANNEL_PK` access annually — Cloudflare lists every
  member of the account who can read secrets.
- Keep the channel-owner wallet's native-gas balance bounded
  (~$50 on each supported chain). An attacker who steals the privkey
  cannot drain serious value, only spam the brand.

---

## 5. LayerZero security alerts (lz-watcher) — RETIRED (#1440)

> **DO NOT FOLLOW THIS SECTION DURING AN INCIDENT.** The
> `vaipakam-lz-watcher` Worker was deleted on 2026-07-28 and its source
> tree removed; it emits no alerts, so nothing below can fire. The
> LayerZero transport it watched was retired by the T-068 CCIP migration
> and the contracts these SOPs tell you to pause are decommissioned —
> following them would send a responder down an obsolete path while the
> real incident continues.
>
> **Cross-chain ops alerting for the CCIP TRANSPORT does not exist yet** —
> that gap is tracked on #250 Phase 1 (Tenderly presets). Do not read that
> as "nothing watches the mesh": since #1222 M3 B4-c the recycling mesh's
> per-chain reward ledgers ARE watched, and the watcher pages. See
> **§5b** below — that is the live cross-chain alert rail, and an ops
> Telegram page about the mesh is answered there, not here. What is still
> missing is transport-level security alerting (message forge, unexpected
> mint), which §5b does not cover.
>
> For a suspected cross-chain problem today, the authoritative enumeration
> of the live pausable
> cross-chain set is **`contracts/script/pause-all-chains.sh`** — it names
> `ccipMessenger`, `buybackRemittanceReceiver`,
> `rewardRemittanceReceiver` and the #1568 C2 vpfi-return channel
> endpoints (`vpfiReturnSender` / `vpfiReturnReceiver`) alongside the
> mirror token and, on Base, the canonical `vpfiToken` (#937). Freezing
> the canonical token stops every VPFI movement on Base, the Diamond's own
> VPFI flows included; only the Timelock can lift it.
>
> `contracts/RUNBOOK.md` §10 describes the pause MECHANICS, but its list is
> itself stale: it names the removed `VpfiBuyAdapter` / `VpfiBuyReceiver`
> and omits both remittance receivers, which are live and expose
> `whenNotPaused` CCIP ingress. Take the *how* from §10 and the *what* from
> the script, or a forged buyback or reward message stays executable.
>
> Deliberately NOT `AdminKeysAndPause.md`: that document describes the
> Diamond's `AdminFacet.pause()` and states explicitly that **CCIP ingress
> is not blocked by it** — so during a suspected message forge or
> unexpected mint it is the wrong lever, and reaching for it would leave
> the ingress path open (#1450 r4).
>
> Retained below as historical record of what was monitored and why.

<details>
<summary>Historical SOPs (retired — reference only)</summary>

The lz-watcher Cloudflare Worker (separate from the
pre-split `hf-watcher`) fired
three alert kinds into the internal ops Telegram channel. Each
has its own SOP. All three are **detection-only** — there is no
automated response wired up. The watcher pages humans; humans
decide.

Alerts are deduped in the `lz_alert_state` D1 table: first fire
on transition to bad state, re-fire only when the offending
value changes or 1 hour has elapsed with the same value,
recovery clears the row + sends a one-time recovery ping. So a
persistent bad state at most pages once per hour, not once per
5-minute tick.

### 5.1 — `dvn_count` drift

#### Symptom
Telegram: `[lz-watcher] NEW dvn_count drift` (or `ESCALATED` /
`PERSISTENT` / `RECOVERED`) with chain name, OApp role + address,
peer eid, and `send` or `receive` side.

Body shows `Found: req=N opt=M th=K` vs. `Expected: req=3 opt=2
th=1`.

#### Detect
The watcher already detected it. Don't wait for the next tick —
treat the alert as authoritative and start verifying.

#### Diagnose
Pull the on-chain config directly:

```bash
cast call $LZ_ENDPOINT \
  "getConfig(address,address,uint32,uint32)(bytes)" \
  $OAPP $LIB $PEER_EID 2 \
  --rpc-url $RPC
```

Decode the returned bytes with `cast --abi-decode '(uint64,uint8,uint8,uint8,address[],address[])'`.
Compare to the policy in the retired `ConfigureLZConfig.s.sol` script's
`_policyForChain` (gone from the tree; recover it from git history).

**Root-cause buckets:**
- **A. Accidental misconfiguration.** Someone ran `setConfig`
  manually (e.g. via a gov tx) without going through
  `ConfigureLZConfig.s.sol`. The DVN set is wrong but probably
  benign. Verify by checking who holds the OApp's delegate key
  on this chain — should be the timelock / multisig only.
- **B. Stale post-deploy state.** A new (OApp, eid) pair was
  added but `ConfigureLZConfig.s.sol` wasn't re-run for the new
  peer. Should never reach mainnet (the deploy runbook gates on
  it) but possible during testnet bring-up.
- **C. Delegate-key compromise.** The OApp delegate key signed a
  weakened config. **Treat as critical.** Pause every LZ-facing
  contract immediately (§3 emergency pause), then investigate.

#### Decide
| Bucket | Action |
|---|---|
| A or B (no compromise evidence) | Re-run `ConfigureLZConfig.s.sol` for the affected (OApp, eid) pair. Confirm watcher fires `RECOVERED` on next tick. |
| C (compromise evidence) | Pause the affected OApp via its `pause()` lever (callable by guardian or owner). Rotate the delegate key. Re-run `ConfigureLZConfig.s.sol` from a fresh delegate. Only unpause after `LZConfig.t.sol`-equivalent on-chain readback confirms policy + watcher fires `RECOVERED`. |

#### Execute
For bucket A/B:
```bash
export PRIVATE_KEY=...   # OApp delegate (timelock / multisig)
export OAPP=...          # affected OApp
export SEND_LIB=...
export RECV_LIB=...
export REMOTE_EIDS=$PEER_EID
export DVN_REQUIRED_1=...
# ... (full DVN env per the script docstring)
forge script script/ConfigureLZConfig.s.sol:ConfigureLZConfig \
  --rpc-url $RPC --broadcast
```

For bucket C, the pause lever sequence — from the guardian or
owner key on **each** affected LZ-facing contract:
```bash
cast send $OAPP "pause()" --rpc-url $RPC --private-key $PAUSER_KEY
```

#### Communicate
- Bucket A/B: post in the ops channel with the diagnosis +
  remediation tx hash. No public statement needed.
- Bucket C: status page within 30 min; full incident-response
  protocol kicks in (treat as a §3 emergency pause scenario).

#### Post-mortem
Within 72 h. Required even for bucket A/B — the watcher firing
means our `ConfigureLZConfig.s.sol`-as-single-source-of-truth
discipline has slipped. Document who ran the manual `setConfig`
and why the script wasn't used.

---

### 5.2 — `oft_imbalance` (CRITICAL)

This is the highest-severity alert in the whole system.
`VPFI.balanceOf(VPFIOFTAdapter)` on Base equalling
`sum(VPFIMirror.totalSupply())` across every mirror chain is an
exact invariant by construction — every legitimate cross-chain
transfer locks-and-mints or burns-and-unlocks an exactly equal
amount. **Any non-zero drift, even 1 wei, means cross-chain
messaging integrity has failed.**

#### Symptom
Telegram: `[lz-watcher] NEW oft_imbalance — CRITICAL`. Body
contains the Base-locked amount, sum of mirror supplies, signed
drift, and the per-chain mirror supply breakdown.

#### Detect
Already detected. Treat the alert as authoritative.

#### Decide (immediately)
**Pause every LZ-facing contract on every chain.** Do not pause
the user-facing Diamond — repayments and claims still need to
work. Pause:
- `VPFIOFTAdapter` on Base
- Every `VPFIMirror`
- `VPFIBuyAdapter` on every non-Base chain
- `VPFIBuyReceiver` on Base
- `VaipakamRewardOApp` on every chain

Each contract's `pause()` is callable by guardian or owner.

#### Execute
```bash
# In parallel, from the ops hot-key multisig — one tx per
# (chain, contract). Pre-batched in the ops Gnosis Safe template.
for chain in base eth arb op zkevm bnb; do
  cast send $CONTRACT "pause()" --rpc-url $RPC_$chain --private-key $PAUSER
done
```

#### Diagnose (after pause has landed)
Decide which side has the wrong number:
- Pull every `OFTSent` and `OFTReceived` event from every OFT
  contract for the past 24 h via subgraph or `eth_getLogs`.
- Reconcile sum-locked-on-Base against the mirror events. The
  side that doesn't match is the side that took the unauthorized
  mint or unlock.
- The watcher's own `oft_balance_history` D1 table holds 30 days
  of snapshots — useful to identify when drift first appeared.

Most likely root cause: a forged inbound LZ message that landed
on a mirror's `VPFIMirror._credit` (mint without a corresponding
Base lock) or on the canonical `VPFIOFTAdapter._credit` (unlock
without a corresponding mirror burn). Both paths are gated by
DVN verification + peer auth, so a successful forge implies
either DVN compromise or a peer-table compromise.

#### Communicate
- Status page within 30 min: "Cross-chain VPFI integrity check
  failed. All cross-chain transfers paused. User funds on Base
  are unaffected. Investigation in progress."
- Discord + Twitter links to the status post.
- Do **not** publish drift amount or affected chains until
  forensics is complete.

#### Post-mortem
Required within 72 h. Must include: forensics timeline (when
drift first observed, when the responsible event landed),
exact reconciliation amount, attacker addresses if applicable,
funding source for any user remediation, the DVN / peer / signer
hardening change committed to before unpause.

---

### 5.3 — `oversized_flow`

A single ERC20 `Transfer` event on a VPFI / VPFIMirror contract
moved more than the configured threshold (default 100,000 VPFI).
This is a **noisy** detector by design — legitimate large
transfers do happen, especially at protocol launch / when
governance moves treasury slugs. The right response is fast
verification, not automatic pause.

#### Symptom
Telegram: `[lz-watcher] NEW oversized_flow` with chain, contract,
tx hash, block number, from / to, value, threshold.

#### Detect
Already detected.

#### Diagnose
Pull the tx and its event log:
```bash
cast tx $TX_HASH --rpc-url $RPC
cast receipt $TX_HASH --rpc-url $RPC
```

Cross-reference:
- Does the same tx contain an `OFTSent` (mirror chain) or
  `OFTReceived` (Base) event from our adapter / mirror? If yes,
  this is a legitimate cross-chain transfer.
- Does the `from` address correspond to our treasury / governance
  multisig / a known operator wallet? If yes, treasury movement.
- Is the tx initiated by an unknown EOA, with no matching OFT
  event, moving to another unknown EOA? **Suspicious — escalate.**

#### Decide
| Pattern | Action |
|---|---|
| Legitimate cross-chain transfer (matching OFT event) | No action. Optionally raise the `FLOW_THRESHOLD_VPFI` env var if Phase 2 traffic produces frequent benign large transfers. |
| Treasury / governance movement | No action. Verify the tx sender is the documented multisig. |
| Suspicious — no matching OFT event, unknown counterparty | Escalate to the on-call security lead. Consider pausing the affected mirror / adapter while investigating. Cross-check with the `oft_imbalance` watcher's last reading — a true forge would also trip that detector within 5 minutes. |

#### Execute
No standard execute step. If escalating to pause, follow §5.2's
pause sequence for the affected chain only.

#### Communicate
Internal only unless §5.2 has also fired. The threshold is set
low enough that we expect periodic benign hits — do not
publicly comment on each one.

</details>

---

## 5b. Recycling-mesh ledger alerts (mesh-watcher) (added 2026-08-12; #1222 M3 B4-c, #1444/#1446, #1445, #1567)

### Context

The recycling mesh's per-chain books are the one part of the design
**no single-chain test can verify.** Base decides how much recycled
reward budget a mirror may fund from its own bucket, using Base's
*model* of that mirror's availability; the mirror then reserves against
its *actual* bucket. Those two numbers live on different chains, are
written by different transactions, and reconcile only through periodic
day-close reports. A test proves each side correct in isolation. Only
an observer reading both at once proves they still agree.

`ops/mesh-watcher` is that observer. It is the successor rail to the
retired lz-watcher of §5 and is **detection-only** — it pages humans,
it moves nothing, and no automated response is wired to it.

Three properties of the rail matter during an incident:

- **It is trust-isolated on purpose.** Its own D1
  (`vaipakam-mesh-alerts-db`, NOT the shared `vaipakam-warm`) and its
  own Telegram identity (`TG_OPS_BOT_TOKEN` → `TG_OPS_CHAT_ID`, the
  ops-internal bot, never the user-facing one). A compromise of the
  user-alert bot cannot spoof these pages, and vice versa.
- **The chain set comes from the contract, not from config** — every
  tick reads `getExpectedSourceChainIds()`. A chain the watcher is not
  configured for therefore surfaces as a finding rather than a silence.
- **Reads are pinned to one block per chain**, and cross-chain
  comparisons are freshness-gated. A stale RPC head is not reported as
  a ledger fault.

The full per-check catalogue, with the reasoning for each relation and
its tolerances, lives in
[`ops/mesh-watcher/README.md`](../../ops/mesh-watcher/README.md). This
section is the response procedure, not a duplicate of it — read the
README for *why a check exists*, read here for *what to do when it
fires*.

### Alert classes

**CRITICAL — these page.** Each is a relation maintained by
construction in the contracts, so a violation is a bug, a spoofed
report, or storage corruption; it is never ordinary operation:
`commit-identity`, `clamp-chain`, `attribution-ceiling`,
`availability-formula`, `base-self-inert`, `base-ahead-of-chain`,
`consumed-cap`, `bucket-coverage`, `bucket-composition`,
`role-consistency`. Plus
`watcher-state-unavailable`, the one CRITICAL that is not a ledger
relation — see below.

**ADVISORY — necessary, not sufficient.** `stuck-settlement`,
`report-lag`, `coverage-gap`. These are windowed signals; they
accumulate over ticks rather than firing on one reading, and a single
ADVISORY is a prompt to look, not to act.

### Triage — do this before reaching for a lever

1. **Confirm the finding is a ledger fault and not a read fault.** The
   watcher already pins per-chain blocks, so a genuine violation
   reproduces. Re-run one tick through the authenticated `POST /run`
   endpoint and check the finding repeats. A finding that does not
   reproduce at a fresh pinned block was a read artefact.
2. **Check whether `watcher-state-unavailable` is also firing.** When
   the watcher's own storage is degraded, ledger findings are still
   delivered (they are computed from chain reads and do not depend on
   storage) — but **repeat-suppression is bypassed**, so expect
   duplicates, and the windowed advisories cannot accumulate, so
   `stuck-settlement` / `report-lag` will not fire at all until it
   clears. Do not read their absence as health during a storage
   outage.
3. **Check `role-consistency` first if it is in the batch.** It means
   the mesh config and a chain's own canonical flag disagree, which is
   a split-brain mesh: that chain can close its own days *and* release
   remittances while Base still expects reports from it. Every other
   figure in the same tick was read from a topology that is not the one
   the contracts are acting on, so reconcile the role before drawing
   conclusions from the rest.
4. **Treat `coverage-gap` as a config reconciliation, not a fault.** A
   chain in `getExpectedSourceChainIds()` that the watcher could not
   read is a blind spot in the *observer*, and the mesh may be
   perfectly healthy behind it. Fix the watcher's chain configuration,
   then re-run.

### Response — the levers that actually exist

**There is no automated response and no "mesh pause".** Containment is
assembled from two existing levers, in this order:

1. **Stop the keeper's reward passes.** The instructions that grow the
   per-chain ledgers are issued by the keeper's remittance,
   acknowledgement and commitment-report passes, each gated by a
   per-Worker secret (`REWARD_REMIT_ENABLED`, `REWARD_COMMIT_ENABLED`,
   and `KEEPER_ENABLED` above them). Turning these off halts new
   cross-chain reward instructions without touching lending,
   liquidation or user claims. This is the proportionate first move for
   a ledger-relation breach: it stops the books being written to while
   the discrepancy is understood.
   > Remember §3's scope note on `KEEPER_ENABLED`: it stops seven jobs
   > and leaves four running, **including the watchers that message
   > users.** If the incident is one where users should not be hearing
   > from the system, stopping the keeper's schedule is the lever, not
   > the switch.
2. **Pause the cross-chain ingress**, if the finding suggests a spoofed
   or replayed report rather than an accounting bug —
   `base-ahead-of-chain` is the canonical shape of that, since Base
   accepting a cumulative *higher* than the chain's own is impossible
   without a bad message. The authoritative enumeration of the pausable
   cross-chain set is `contracts/script/pause-all-chains.sh`; take the
   pause mechanics from `contracts/RUNBOOK.md` §10 and the *what* from
   the script, per §5's note.
   > **Do NOT reach for `AdminFacet.pause()` here.** It does not block
   > CCIP ingress, so it would leave exactly the path you are trying to
   > close open. See `AdminKeysAndPause.md`.

**What not to do:** do not "correct" a ledger by writing a knob. None
of the recycling knobs
([`AdminConfigurableKnobsAndSwitches.md`](AdminConfigurableKnobsAndSwitches.md))
repairs an inconsistent book — `setExpectedSourceChainIds` changes the
denominator of a day already in progress, and
`setGovernorCommitArmedFromDay` is one-shot and future-only. A
mis-aimed knob write during an incident is unrecoverable in a way the
incident itself may not be.

### A flagged surplus is not an incident

The per-chain **surplus flag** (#1567) is not part of this rail and does
not page. It is a Diamond read reporting that a mirror is sitting on
more recycled VPFI than its trailing 30-day budget uses, it is off by
default, it applies to mirrors only, and **it moves nothing**.
Disposition of a flagged surplus is deliberate, planned repatriation
work (#1568) — never an incident response.

---

## 6. An aggregator route that refuses every quote

### Context

The 0x and 1inch adapters each approve and call one fixed contract. A
quote that names another is refused with `SwapTargetNotAllowed(<target>)`,
and `LibSwap.swapWithFailover` tries the next adapter in the caller's
list. A new 0x Settler release does not cause this: quotes name the
AllowanceHolder whichever Settler they use.

### Severity

Not an emergency-pause incident. Sales go on through the other adapters;
the risk is one route fewer, and so possibly a worse price or, if the
others fail too, `FallbackPending` (then follow §3).

### Symptom

- The keeper's logs show aggregator quotes dropped as
  `target-not-allowed`, or `SwapTargetNotAllowed` in a failed attempt.
- That venue's share of liquidations falls to zero while its API answers.

### Diagnose

Run `contracts/script/check-aggregator-targets.mjs` against the chain
(Deployment Runbook, "Aggregator adapter construction"). Exit 1 names the
address the live quote asks for. Then:

- the venue's own documentation publishes that address: the venue moved.
  Replace the adapter by Governance Runbook §6.2.
- it does not: treat the API answer as wrong or hostile. The adapter has
  refused it, as intended. Do **not** deploy an adapter for it. Contact
  the venue, and rotate our API key if it may be at fault.

### Post-mortem

None for a venue's own announced move. One is due if a loan went
`FallbackPending` because of it, or if the address was never confirmed.

---

## 7. Sanctioned loan party — close-out behaviour (added 2026-06-29; #821-resolved 2026-06-30)

### Status — RESOLVED for repay / default / liquidation (#821)

The wind-down close-outs (`repayLoan` full, `triggerDefault`, HF-based and split
liquidation, the internal-match settlement) **no longer brick** when a loan party
is sanctions-flagged. They now complete via a vault-lock: the flagged party's
share is parked in their **own** per-user vault (frozen behind the live-claimant
screen), so the unflagged counterparty is made whole and a
`SanctionedProceedsLocked` event records each park. A flagged wallet's **position
NFT is frozen in place** — `VaipakamNFTFacet.transferFrom`/`safeTransferFrom`
reject a flagged `from`/`to` — so it can't be laundered to a clean wallet, while a
position transferred *before* a later flag (a legitimate buyer) is unaffected.

### Still expected to revert (by design)

- **`cancelOffer` for a flagged creator** — the refund returns the creator's OWN
  escrowed funds, so with no counterparty to make whole the revert IS the freeze.
  Recovery waits on the flag clearing. Not an incident.
- **A flagged wallet that holds its own live position** trying to `claim*` or
  `transfer` the NFT — frozen by design until delisted. Not an incident.

### Residual open work

The **completion** paths where a buyer is already committed
(`EarlyWithdrawalFacet.completeLoanSale` / `PrecloseFacet.completeOffset`) are the
one remaining deferred case — tracked as a `_CodeVsDocsAudit.md` finding (#831),
not a live operator concern. The full per-action matrix is in
[`docs/DesignsAndPlans/SanctionsAndTermsGateMatrix.md`](../DesignsAndPlans/SanctionsAndTermsGateMatrix.md).

### Diagnose / Decide

If a close-out unexpectedly reverts `SanctionedAddress(who)` post-#821, confirm
with `ProfileFacet.isSanctionedAddress(<party>)` for each party. A genuine stuck
case is now limited to `cancelOffer` (intentional) or the completion paths above —
recovery waits on the flag clearing, **not** an operator lever. This is a
**liveness** matter (funds parked, not lost/mis-routed); it does **not** warrant
an emergency pause. Do **not** route around the screen.

## 8. Cloned site or counterfeit position NFT (added 2026-10-25; #745)

### Why this is an operations job

A copied web page can show any verdict it likes. Anyone can copy the position
NFT's name and picture onto a token of their own. Two losses follow, and nothing
on-chain can reverse either one, because neither passes through the Diamond:

- **A counterfeit token.** A copy of a position NFT is listed on a marketplace,
  and its link leads to a cloned verifier that calls it genuine. The buyer pays
  for a token with no claim on any Vaipakam loan. The loss is the price paid.
- **A wallet drain.** A cloned verifier or app adds a "connect your wallet" or
  "sign to confirm" step. What the visitor signs is an approval or a transfer.
  The loss can be the whole wallet.

The pages themselves already give readers what a page can give. The verifier
says on every visit that checking a token never needs a wallet, signature or
approval. It names the full contract address it checked, with an explorer link,
and links each verdict to the same token on the block explorer. Help lists the
contract address for every network and explains how to spot a fake (#2698). The
script policy keeps an injected script from running on the real pages (#43).
None of that reaches a visitor who is on a different site. That part is the
response below.

### What a notice may and may not promise

Write every notice from these. Do not improvise around them.

- **May say:** the position lookup only reads the blockchain and never asks a visitor
  to connect a wallet, sign a message or approve a transfer, so a page that does
  is not Vaipakam's.
- **May say:** a position is genuine only at the contract addresses listed in
  the app's Help for that network. A name or a picture proves nothing.
- **May say:** open Vaipakam by typing its address or from your own bookmark.
  The addresses are `app.vaipakam.com` for the app (the read-only position
  lookup, which needs no wallet, is at `/lookup`; the old `/nft`
  redirects there) and `vaipakam.com` for the site.
- **Must NOT say "Vaipakam never sends links".** It does. The keeper's and the
  agent's Telegram and Push alerts carry a link to the loan in the app. Tell
  readers to check where a link points, not that no genuine link exists.

### Detect

None of this is automated today. A check that does not run catches nothing, so
whoever runs operations owns each item explicitly.

- **Certificate transparency.** Search crt.sh for certificates naming
  `vaipakam`, and for lookalike spellings, at least weekly. A lookalike domain
  usually gets a certificate before it serves a page.
- **Lookalike domains.** Run a permutation scan such as `dnstwist --registered
  vaipakam.com` and compare the result with the last run.
- **Marketplaces.** Search for collections named like the position NFT whose
  contract is not one of the addresses in Help.
- **Reports.** Treat a user report of a strange verifier, an unexpected "connect
  to verify" step or a cheap Vaipakam position as a lead, and log it as one.

### Triage

1. Open the page in an isolated browser profile with **no wallet installed**.
   Never connect a wallet to a suspected clone, not even an empty one.
2. Record the URL, the time first seen, a screenshot, and any contract address
   the page or listing shows. Read the hosting provider and the registrar from
   DNS and RDAP.
3. Decide which case it is: a copied page, a counterfeit token, or both. Note
   whether it asks for a wallet. If it does, it is a drain, and it is urgent.

### Respond

Report to each of these, and record what was filed and when:

- **MetaMask's phishing list**, through the `MetaMask/eth-phishing-detect`
  repository on GitHub. Every MetaMask user then gets a warning on the domain.
- **Google Safe Browsing**, at
  <https://safebrowsing.google.com/safebrowsing/report_phish/>. Chrome and other
  browsers that use the list then warn as well.
- **Chainabuse**, at <https://www.chainabuse.com/report>, with any wallet
  address the drain sends to.
- **The host and the registrar**, at the abuse contacts their RDAP record names.
  For a site behind Cloudflare, use <https://abuse.cloudflare.com/>.
- **The marketplace**, through its own report function, for a counterfeit
  collection or listing.
- **Wallet security vendors** (for example Blockaid and Wallet Guard), through
  their published reporting channels, when the page asks for signatures.

Then post a notice on the project's own channels. Name the clone's domain and
use only the wording above.

### Prevention still open

These are deliberate decisions, not code changes in this repository. Each one
is open until someone records it as done:

- **Marketplace collection verification**, so a copied collection reads as
  unverified next to the real one. This is an account action with each
  marketplace.
- **A content-addressed mirror of the verifier** (IPFS, named through ENS),
  whose bytes a reader can check. This is not decided. If it is adopted, the
  name's controller belongs under the same multisig as the Diamond's owner, so
  one key cannot repoint it.
- **Domain hygiene**: registrar lock, DNSSEC, CAA records and HSTS preload on
  the two canonical domains. Measured 2026-11-06: `vaipakam.com` has no DS
  record at `.com` (DNSSEC off), no CAA records, and `app.vaipakam.com` sends
  no `Strict-Transport-Security` header. Registrar lock was not checked. The
  decision and the work are tracked on #3236.
- **The position NFT's `external_url`.** The metadata carries a link only when
  an admin sets a base URL (`VaipakamNFTMetadataFacet.setExternalUrlBase`; the
  configuration script reads `NFT_EXTERNAL_URL_BASE` and leaves it unset by
  default). A link inside an NFT teaches buyers to follow links found in NFTs,
  which is how a counterfeit sends them to a clone. Point it only at the
  canonical app origin (no path). The description of every token names the
  position token contract whatever the base (#4362), so a copy that reuses the name and
  pictures still cannot carry that address, and the setter refuses a base that
  is not plain `https://` ASCII.

### Decision recorded (#745)

The verifier stays, and it is NOT replaced by a pointer to a block explorer. An
explorer cannot say "this is the real Vaipakam contract": a counterfeit's own
contract page shows a valid owner too. An explorer cannot decode a position
into terms a buyer can read. And replacing the verifier would leave the drain
case untouched. The verifier's explorer links are a cross-check beside it, not a
replacement for it.

## 9. Our own app or domain is compromised (added 2026-11-07; #3236)

### Why this differs from a clone

Section 8 covers a copy of the app on someone else's domain. This section
covers the worse case: `app.vaipakam.com` or `vaipakam.com` itself serves code
we did not ship. That can come from a malicious merge (every app deploys
automatically on merge to `main`), a stolen Cloudflare or GitHub credential,
or a hijacked DNS record. Visitors then see the genuine address and the
genuine look, so nothing tells them to be careful. What they sign is what
the bad build asks them to sign.

The contracts still enforce their own rules, so a bad build cannot move funds
by itself. The loss comes from what users sign: token approvals to an
attacker, a Permit2 signature, or a transfer.

### Detect

- **The served-build check fails** (`.github/workflows/served-build.yml`,
  every six hours, alert issue "Served build differs from its commit"). It
  rebuilds the commit each site's live deployment is stamped with, using the
  public build variables recorded in `.github/served-build.json`, and compares
  every served file and the root security headers with that build, on the
  custom domain and on `workers.dev`. Its keys say what it found:
  `mismatch` (a file or header differs), `off-main` (the deployed commit was
  never merged), `unverifiable` (no stamp, a dirty build, or traffic split
  across versions), `unbuildable`, and, once deploy approval is on (see
  Prevent below), `unapproved` (a live version that no approval run put
  there). A `mismatch` has two possible causes,
  and the issue names both: someone changed a site's build variables in the
  Workers Build settings without the same change to `.github/served-build.json`,
  or what is served was altered. Treat it as altered, and start Contain below,
  until the Workers Build settings are shown to hold exactly the new values
  and the change was intended. Then record them in that file in a reviewed
  commit. For www it compares only the bundled code (`/assets/`): its deploy
  fetches live data while it builds (the protocol configuration the indexer
  publishes, read by `scripts/generate-llms.mjs` and by the pages that
  `scripts/prerender.mjs` renders into HTML), so its HTML and `llms` files
  change whenever that data does. The check cannot see a file the build does
  not write, nor a script injected only into a page it does not compare.
  To run it by hand: `CLOUDFLARE_ACCOUNT_ID=… CLOUDFLARE_DEPLOY_READ_TOKEN=…
  node .github/scripts/check-served-build.mjs [--site vaipakam-app]`.
- A changed or missing `Content-Security-Policy` header, or a script host in
  it that `public/_headers.base` does not name.
- A Worker deployment whose commit stamp is not on `main`, or that has no
  stamp (`.github/workflows/deploy-lag.yml` shows each Worker's live
  deployment).
- DNS records for the canonical domains that nobody changed on purpose.
- User reports of an unexpected approval, signature or "connect to verify"
  step on the real address.

### Contain, in this order

1. **Stop the bad build.** In the Cloudflare dashboard, open the Worker
   (`vaipakam-app`, `vaipakam-www` or `vaipakam-alpha05`), go to Deployments,
   and roll back to the last version whose commit stamp is a known-good
   commit on `main`. From a checkout, `wrangler rollback <version-id>` in the
   app's folder does the same. If no version can be trusted, remove the
   custom domain from the Worker so the address serves nothing.
2. **Stop it coming back.** Revert the bad commit on `main`, or Workers Builds
   will deploy it again on the next merge. If the cause was a credential,
   revoke it before the revert lands: the Cloudflare API tokens, the GitHub
   token or app installation, and any session on the account.
3. **If DNS itself was changed**, restore the records from the Cloudflare
   audit log, confirm the registrar still lists Cloudflare's name servers, and
   turn on the registrar lock.

### Remove what the bad build left in browsers

A bad build may have registered a service worker, which keeps running in a
visitor's browser after the build is gone. The genuine app removes every
service-worker registration that is not its own `/sw.js` each time it loads
(`apps/app/src/lib/registerServiceWorker.ts`). That only helps once the
genuine page loads. A foreign worker that answers page loads itself keeps the
genuine page from ever running, so also send the emergency header:

- Add `Clear-Site-Data: "cache", "storage"` under the `/*` rule of EVERY
  affected host's header file, and merge it. Each host is its own Worker with
  its own file, so editing one does nothing for the others:

  | Host | Worker | Header file |
  | --- | --- | --- |
  | `app.vaipakam.com` | `vaipakam-app` | `apps/app/public/_headers.base` |
  | `vaipakam.com` | `vaipakam-www` | `apps/www/public/_headers` |
  | `alpha05.vaipakam.com` | `vaipakam-alpha05` | `apps/alpha05/public/_headers` |

  Adding a header to an existing rule does not count against the 100-rule
  limit. It has to be `/*`, not only the page and `/sw.js`: a worker's update
  check fetches the script URL IT was registered with, which for a foreign
  worker is whatever path the bad build chose (`/evil.js`, say). The host
  answers that path with its page or not-found fallback, and `/*` is meant to
  put the header on that answer too. The browser makes the update fetch from
  the network whatever the worker does, so this is the one response an
  intercepting worker cannot hide. Two things are untested here and need a
  check in a scratch browser profile with the bad worker registered: that the
  host's fallback answer carries the header, and that the browser honours it
  on the update fetch. Say in the user notice that clearing the site's data by
  hand (the browser's site settings) removes it for certain.
- The price is high while it is up. On `/*` the header comes back with every
  response, so every page load wipes the app's local settings and
  wallet-connection sessions, and the genuine app's own service worker and
  cache with them: visitors reconnect their wallet on every visit, and the app
  loads without its offline shell. Say so in the user notice.
- Keep it for at least 30 days, because a visitor who comes back later still
  carries the old worker, and weigh a longer window against that cost. Then
  remove it in a reviewed commit.

### Tell users

Post on every project channel at once. The site itself may not be
trustworthy yet, so do not rely on a banner there alone. Say:

- the time window in which the bad build was served (first and last time
  seen, in UTC);
- that anyone who signed a request on the app in that window should check
  their wallet's token approvals and revoke any to a spender they do not
  recognise. The Vaipakam Diamond's address for each network is listed in the
  app's Help. Name a revoke tool only when you have checked it is genuine;
- that a signature they did not expect (an approval, a Permit2 permit, a
  "sign to verify") should be treated as given to the attacker;
- that a position NFT can be taken too: an approval for the position NFT
  contract (one token, or "all" of them) or a transfer of one hands the
  position, and whatever it can claim, to the attacker. Anyone who signed one
  should revoke it at once;
- that the contracts' own rules stayed in force throughout.

Do NOT say that funds in positions were safe or were not moved. Whether any
position changed hands, or any claim was paid to someone else, is unknown
until the on-chain review below has looked, and saying otherwise would stop
the people most at risk from revoking.

### Confirm the clean build is back

- The deployed version is the known-good one you rolled back to (its commit
  stamp is the trusted commit), and the custom domain and the `workers.dev`
  URL both serve that version's `/assets/index-*.js` name and its `/sw.js`.
  Compare with that version's own files first; a rebuild needs the build's
  own variables (see Detect).
- The `Content-Security-Policy` header matches the one that version served
  before the incident.
- The live drives in `apps/app/e2e/live/` pass against the restored deploy.

### Prevent: a person approves each site deploy (built; off until mainnet)

Every merge to `main` deploys the three sites by itself today. At mainnet a
person approves each one first (owner decision 2026-11-07: build it now,
rehearse it on testnet, switch it on at mainnet). It is
`.github/workflows/promote-site.yml`. While it is off, a push does nothing
and the sites deploy as before.

With it on, a site's Workers Build only uploads the new version, stamped with
its commit and reachable on its own preview address, and it takes no
traffic. The workflow waits for that version, rebuilds the commit and
compares it with what the preview address serves (the served-build check),
and only then asks for approval. On approval it makes that version take all
traffic, writes the approving run's address into the deployment's message,
and records `promoted <worker> <version>` as a notice on its own GitHub job.
It refuses a version older than what is live, and it refuses when the live
deployment's commit cannot be established (traffic split across versions,
no clean stamp), so approving a stale run can never roll a site back; in
that case put a stamped version back by hand first (Contain, step 1).

The six-hourly served-build check then reads GitHub's record, not
Cloudflare's. The deployment's message only points it at a run. That run
must be a promote-site run on `main` whose promote job recorded this exact
version and commit, and no run on `main` may have approved a newer commit
for the site. Approvals are ordered by commit, not by when a run started or
was approved, because promotion only ever moves a site forward. A Cloudflare token
can write any deployment message, so the message alone proves nothing; the
GitHub record is out of that token's reach. Anything else is `unapproved`,
including an older approved version put back by hand.

To switch it on (all steps, in this order):

1. In GitHub, create the environment `site-production`: required reviewer a
   person's account that no agent, bot or automation signs in as; "Prevent
   self-review" on; deployment branches limited to `main`. With self-review
   prevented, the account that merged a change cannot approve its deploy, so
   the reviewer account must not be the one merges are made with. Add to it the
   secret `CLOUDFLARE_PROMOTE_TOKEN`, a Cloudflare API token with Account ·
   Workers Scripts · Edit and nothing else. No other job can read it.
2. In Cloudflare, add the build variable `VAIPAKAM_DEPLOY_MODE=upload` to the
   Workers Build of `vaipakam-app`, `vaipakam-alpha05` and `vaipakam-www`
   ONLY. The indexer, keeper and agent use the same deploy script and must
   not get it. Any value other than `upload` or `live` fails the build.
3. Set the repository variable `SITE_DEPLOY_APPROVAL=on`.
4. Merge a small site change and approve it end to end. Confirm the served
   build check runs clean afterwards.

To switch it off, undo step 3 and then step 2; the next merge deploys
directly again.

What it does not do. A preview address is public, so an unapproved version
can be opened by anyone who knows its address (nobody is sent there). A
rollback by hand during an incident (Contain, step 1) is itself unapproved:
the check reports `unapproved` until the next approved deploy, which is
expected. Anyone who can edit the Workers Build settings or holds a
Cloudflare token with Workers Scripts Edit can still deploy directly; the
gate makes that visible within six hours rather than impossible, so keep
those credentials few.

To rehearse while it is off: upload a version by hand from a clean checkout
of a commit on `main` (`VAIPAKAM_DEPLOY_MODE=upload pnpm run deploy` in the
site's folder, with that site's build variables from
`.github/served-build.json` in the environment, or the compare will fail),
then run the workflow by hand for that site and commit. Until step 1 exists
the promote job fails for want of its token, and nothing moves.

### Afterwards

Review on-chain approvals and transfers from users who signed during the
window, including position-NFT approvals and transfers and any claim paid to a
new holder, rotate every credential that could reach the deploy path, and record
the timeline in the deployment log below. DNSSEC, CAA records and HSTS are on
for the domain (checked 2026-11-07). The automatic served-build check is in
place (see Detect), and the deploy approval is built and waits for mainnet
(see Prevent).

---

## 10. Shipping a security fix without revealing the bug (added 2026-11-11; #3409)

### Why this needs its own procedure

The repository is public, every Diamond upgrade waits the Timelock's 7-day standard wait
(a permanent floor, see `GovernanceRunbook.md`; 48h only as an urgent fix
the Pauser Safe approves by its id), and new vault code reaches
vaults only through a VaultBeacon proposal that waits the beacon's minimum
code delay from the moment it is proposed (`VaultBeacon.MIN_CODE_DELAY`:
7 days, #3421). An ordinary fix PR, a queued
diamond-cut, a newly registered vault version or a beacon proposal
therefore tells anyone watching what changed, days before the fix is live.
There is no faster path, and none should be added: the delays are what
protect users from a compromised governance key.

So the rule is: **stop the bug first, then let the fix be seen.** A fix that
lands while the vulnerable path is already closed reveals nothing anyone can
still use.

### Steps

1. **Keep it private from the first minute.** Work in the private channel and
   the private security notes. No public issue, PR, commit message, release
   note or chat message names the bug. Build the fix in a GitHub private
   security advisory's temporary private fork (`SECURITY.md` names the
   advisory channel), not in a branch of the public repository.
2. **Close the path if it is exploitable now, on every deployment that runs
   the affected code.** First list every chain whose Diamond, vault code or
   standalone contract runs the vulnerable code, whether or not the bug
   involves cross-chain messages: the code is the same on every chain, so the
   fix becomes public for all of them at once. The Pauser Safe pauses each
   listed Diamond (§3); `contracts/script/pause-all-chains.sh` does all of
   them in one run. Do not deploy, register or queue anything for the fix
   until containment is confirmed on every listed chain. On chains with a
   public mempool (Ethereum, Polygon, BNB) send the pause through the
   private route of #3408 so it cannot be raced, using the pre-signed pause
   transactions kept for this. Then check that the pause actually stops the bug's path: #3235 lists
   the vault value paths a system-wide pause does not stop. For those, use the
   targeted levers in §3.5-§3.7, and for a vault-code bug the beacon's
   `guardianRevokeVersion` (works only while the Diamond is paused, takes
   effect at once, and moves vaults only onto a version registered at least
   seven days earlier, #3436).
   Record, per chain, what closed the path and when it was checked.
3. **Build and review the fix outside the public repository.** Reproduce the
   bug in a fork test, fix the root cause, run the targeted tests and the full
   regression, and do the merge-time security review (`CLAUDE.md`, "Own
   security review before EVERY merge") on the private fork. The review
   tooling that comments on public PRs is not used until step 6.
4. **Ship through the normal delays, with the path still closed.**
   - Facet fix: deploy the new facet, then the Governance Safe schedules the
     diamond-cut on the Timelock. `diamondCut` is callable while paused, so
     the Diamond stays paused for the whole wait: 7 days, or 48h when the
     Pauser Safe approves the cut's operation id as urgent before it is
     queued (the expected route for a disclosed vulnerability). The new facet's bytecode is
     public from the moment it is deployed; that is acceptable only because
     step 2 closed the path.
   - Vault-code fix, as the beacon works today: `registerVersion(patch)`
     (no clock starts). The beacon holds one pending proposal at a time, and
     every proposal waits `MIN_CODE_DELAY` from the moment it is made, then
     applies for fourteen days and lapses. Read `patchesInto(affected)` before
     naming a patch: a pin is followed through at most thirty-two, and past
     that its vault runs the current version.
     - If the affected version is the current one, one
       `proposeRevoke(affected, patch)` does it: after the delay,
       `executeRevoke()` revokes the affected version and makes the patch
       current.
     - If the affected version is an older one that some vaults pin,
       `proposeRevoke(affected, 0)` and, after the delay, `executeRevoke()`:
       revoking a pinned version moves its vaults onto the current version.
       If the current version carries the bug too, first make the patch
       current (`proposeCurrentVersion(patch)`, then
       `executeCurrentVersion()` after the delay) and only then propose the
       revocation, so pinned vaults leave the bug only after two delays.
     - While the Diamond is paused, the guardian can instead revoke at once:
       `guardianRevokeVersion(affected, patch)` when the affected version is
       the current one (the registered patch becomes current), or
       `guardianRevokeVersion(affected, 0)` when it is an older pinned
       version (its vaults move to the current version, so this helps only
       if the current version does not carry the bug). The patch's code is
       public from registration, so register it only once step 2's
       containment holds.
     - The patch-successor flow (a patch registered against the version it
       fixes, delivered to vaults pinned to that version, with the delay
       counted from registration) exists only once #3421 and #3202 land.
       Until then, do not rely on it.
   - During a long manual pause, vault owners can still leave on their own
     once the escape period has passed (`VaultPayoutFacet.escapeWithdraw`:
     7 days by default, never less than the vault code delay, #3441). Say so
     in the pause notice. Register a vault code fix on the pause's first
     day, so its 7-day window ends no later than the escape opens.
5. **Who decides.** The owner decides whether to pause, what ships and when
   to disclose. The Pauser Safe signers execute the pause and may cancel a
   queued operation; the Governance Safe proposes the cut. Record each
   decision and its time in the private security notes.
6. **Publish after the fix is live.** Once the cut has executed (and the
   Diamond is unpaused per the §3 checklist), merge the fix into the public
   repository with its source, verify the contracts on the explorers, and add
   the release-note fragment and the Functional Spec update the change needs.
7. **Disclose.** Follow §3's communication timeline: the unpause message, then
   the post-mortem within 48h. Name the reporter only with their consent.
   There is no bug bounty (`SECURITY.md`).

### What this procedure cannot do

- While a fix waits out its delay, anyone can read the deployed bytecode and
  the queued call. If the pause does not close the bug's path (step 2), the
  fix itself is a signal; prepare everything before scheduling so the window
  is only the delay itself.
- A bug in the pause, the Timelock or the beacon's own rules cannot be
  closed this way; those contracts are kept small and are the formal
  verification target (#3436).

---

## Deployment log

Append here on every mainnet deploy / upgrade. Format: `YYYY-MM-DD  chain  tag  diamond-address  summary`.

| Date | Chain | Tag | Diamond | Notes |
|------|-------|-----|---------|-------|
|      |       |     |         |       |
