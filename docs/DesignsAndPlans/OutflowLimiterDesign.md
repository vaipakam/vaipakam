# Outflow limiter, large-withdrawal delay and outflow brake (#3206)

Status: **design for owner review**. The owner's decisions of 2026-11-06
(§1) are requirements. Choices they left open are marked **Default**, and the
open questions are in §11. This design builds on #3204
([central vault code](VaultCentralImplementationDesign.md)), #3205
([one vault outflow policy](VaultOutflowPolicyDesign.md)) and #3268's plan
(the lender is always paid into the lender's own vault), and ships after them.

## 1. Decisions (owner, 2026-11-06)

1. Per-asset rolling outflow caps, plus a delay on large wallet withdrawals.
   The liquidation swap limit stays at 6%.
2. The delay is measured **on the outflow**: a vault's wallet outflows of
   liquid assets passing $1000 in a rolling 24 hours (platform numeraire,
   illiquid valued at 0) wait the delay, for every account. The threshold is
   governance-set, default $1000. Nothing is measured on vault value or price
   moves. Repay, settlement, claims and liquidation proceeds are protocol
   destinations and are unaffected.
3. The caps live in **each vault's own storage**, enforced by the vault (the
   independent second line); the Diamond's check is the first line.
4. A **protocol-wide brake** per asset per window, over outflows from vaults
   and the Diamond. **Changed by the owner on 2026-12-02 (#4189):** an outflow
   past the line **waits first**. It is held in the queue and released as the
   room returns, and the brake itself calls no pause. A pause follows only if
   the pressure persists, as one of the pause watcher's signals (#4190). The
   decision of 2026-11-06 had the brake call the auto-pause at once; that let
   one large withdrawal stop everyone.

## 2. What exists today

**Vault outflows.** The vault's `withdrawERC20/721/1155` accept any recipient
the Diamond passes (`VaipakamVaultImplementation.sol:221`, `:255`, `:298`),
through `VaultFactoryFacet.vaultWithdrawERC20/721/1155` (`VaultFactoryFacet.sol:821`,
`:989`, `:1071`; lien guard `:96`); the owner starts at
`VaultDepositoryFacet.withdrawFromVault` (`:208`). #3205 replaces them with one
vault function, `transferOut`, reached only through `LibVaultOutflow`, which
emits one `VaultOutflow` event per movement. **Diamond outflows** leave through
`LibDelivery.pushMeasured` / `pushOut` (`LibDelivery.sol:198`, `:247`),
`LibFacet.transferToTreasury` (`LibFacet.sol:63`), the keeper bonus
(`LibKeeperReward.sol:227`), reward custody (`LibRewardCustody.sol:912`) and
repatriation (`RepatriationFacet.sol:1042`).

**Auto-pause.** `AdminFacet.autoPause` (WATCHER_ROLE, `AdminFacet.sol:894`)
calls `LibPausable.autoPause` (`LibPausable.sol:362`): a 30-minute window by
default, bounded 5 minutes to 2 hours (`LibVaipakam.sol:494-496`), a no-op while
a window is open, and a revert `AutoPauseCoolingDown` within 24 hours of the
last window (`LibPausable.sol:117-122`, #2744). **Rate limits.**
`VpfiPoolRateGovernor` sets token buckets (capacity plus refill) with
compile-time MIN/MAX bounds (`VpfiPoolRateGovernor.sol:74-82`) and never
disables a limit (`:196-206`). **Protected mode** (`LibProtectedAccount`): a
2 to 5 day delay (`:52-54`), at most 16 open rows (`:64`), a gate that holds a
payout rather than refusing it (`:366`), an earmark per queued row (`:395`)
credited back on cancel (`:431`), release by anyone once due
(`VaultPayoutFacet.sol:126`), and a lock that cancels every row
(`ProtectedAccountFacet.sol:615`, `:625`).

**Valuation.** `NumeraireValueFacet.getLiquidNumeraireValue`
(`NumeraireValueFacet.sol:64`) values a non-Liquid asset at 0 and prices the
rest through `OracleFacet.getAssetPrice` (`OracleFacet.sol:604`), already in the
numeraire; `NumeraireConfigFacet.setNumeraire` (`:132`) rotates it. All of this
is read through the Diamond. #3272 moves pricing into a standalone price guard
that the vaults read too.

## 3. Which outflows count

What decides is the #3205 **destination class**, never the route.

| Class | Delay meter + vault cap | Brake | Why |
| --- | --- | --- | --- |
| Owner: the owner's wallet or an allowlisted address | yes | yes | The wallet outflow the decision means: withdrawals, payout releases, escape withdrawals, surplus collateral to a wallet, a released lien leaving later |
| Counterparty, position holder, seller claim, Diamond transient, listing-locker, backstop | no | no | Protocol destinations inside the system, each bound to a lien. Under #3268 the lender is paid vault to vault |
| Swap adapter, order taker, conduit | no | no (**Default**, Q4) | The value returns in the same transaction, under the 6% floor. Counting it would let a wave of liquidations trip the pause |
| Treasury, incentive | no | counted, never held | These leave the system but must stay unblockable (#3178) |
| Clawback to the recovery address (#3246) | **exempt** | **exempt** | It is the defence against a thief, so it never waits, is never held and never trips a pause. It still emits `VaultOutflow` |
| A Diamond push to a wallet or the treasury | n/a | yes | Goes through the single Diamond outflow entry (§7) |

A claim is therefore unaffected: it lands in the claimant's vault, and only the
later withdrawal to a wallet is metered. A route that paid a claim straight to
a wallet would be metered as owner-class, because otherwise it would bypass the
delay (Q2).

## 4. Where the configuration lives

**Default: a small `OutflowLimitConfig` contract owned by the Timelock**, whose
address is an immutable of the vault implementation; pointing vaults elsewhere
needs a new vault version through the #3204 beacon and its delay. It holds the
threshold with the numeraire it is denominated in, the delay length, the
per-vault buckets (one per ERC-20, one NFT count bucket) and the per-asset
brake buckets.

**Both lines read this one config; each keeps its own state.** No Diamond
storage copies it and no facet can write it: a change needs the Timelock, and a
loosening also waits the contract's own delay (§9). A second copy of the
numbers would only add a sync rule. What must be independent is enforcement and
meter state: the vault keeps its buckets, meter and queue in its own storage;
the Diamond keeps its buckets in `LibOutflowLimiter`'s namespace. The #3205
registry holds addresses, not delayed parameters, and the #3204 beacon is
deliberately minimal and not upgradeable, so neither is the Default (Q1).

## 5. Bucket algorithms

**Caps and the brake are token buckets, as in the CCIP pools.** Each keeps
`tokens`, `lastUpdated`, `capacity` and `rate`; it refills by `rate × elapsed`
up to `capacity`; a movement passes only if its amount is at most `tokens`, and
is debited. The vault and the Diamond each keep, independently, one bucket per
vault per ERC-20 and one NFT count bucket per vault (one unit per token id). The
brake keeps one bucket per asset protocol-wide, in the Diamond only.

**An ERC-20 bucket is kept in the unit of account (design ruling 2026-12-02;
see section 9).** `tokens`, `capacity` and `rate` are values, not token
amounts. A movement is valued once, with the price guard's Ok price at that
moment, rounded up; that one value is checked against the delay meter and
against each bucket, and is what each bucket is debited. For a queued row at
release the bucket debit is the value at release, while the meter entry stays
the larger of the recorded value and the value at release, as stated below; a
part released takes the same share of the recorded value as of the row's
amount, rounded up, and the row keeps the rest of both. For a release in
parts, the room left in the tightest bucket is converted back to a token amount
at the same price, rounded down, and the row keeps the rest. A price not
answered Ok makes the movement wait, as the meter already requires; the escape
withdrawal, which may run without a price, empties the buckets it touches as it
saturates the meter. A treasury or incentive movement, which is counted but
never held (section 3), is never made to wait for a price either: without an
Ok price it completes and empties the platform bucket for that asset, so the
line stays conservative and the payment stays unblockable. An ERC-20 with no price has no value bucket. Where
governance sets the optional unit entry for an asset, that is one more bucket
in the asset's base units, which needs no price and binds beside the value
buckets. The NFT bucket counts ids and needs no price.

**The delay meter is a strict rolling 24 hours, not a bucket.** A $1000 bucket
can pass up to twice that within some 24-hour span, against the owner's wording.
The vault keeps 25 hourly sums in whole numeraire units, rounded up, in
saturating 32-bit fields, eight per slot: four slots plus an hour index, about
five reads per outflow. The window is the current hour plus the **24** before
it, so the oldest hour, which still partly overlaps the trailing 24 hours, is
always retained. An outflow therefore stays counted for at least 24 hours and
at most 25. A slot is zeroed only when its hour is reused, 25 hours later.
Rounding and hourly steps only err toward delaying: a $1,000 outflow at 00:59
is still counted at 00:58 the next day.

An outflow is **delayed whole**, never split, when the window sum, plus the
pending reservation, plus its own value would exceed the threshold. Two figures
feed that rule, kept apart because they answer different questions:

- **The meter counts actual payments, at payment time.** A pay-now outflow is
  added when it pays, and a queued outflow is added **when it is released**,
  however long it waited. So a $10,000 withdrawal released after 26 hours still
  delays a $1,000 request made right after it. The released value is the larger
  of the value recorded at request and its value at release. **A priced row is
  released only while the guard answers Ok**, so a release never counts a stale
  figure; it waits otherwise. The one exception is a release under the #3173
  escape rule, which may proceed without a price: it then saturates the current
  hour's sum, so every later valued owner outflow is delayed until that hour
  leaves the window.
- **The pending reservation counts queued rows not yet released**: one running
  sum of their recorded values, in the same units. A large queued withdrawal
  therefore delays small ones while it waits. Release moves its value from the
  reservation into the meter; cancel removes it from the reservation, since
  nothing left the vault.

## 6. Pricing an outflow without trusting the Diamond

The vault reads the #3272 price guard at the Timelock pointer's address, never
from Diamond storage, values the outflow with `LibNumeraireValue`'s arithmetic
(rounded up) and reads the token's decimals itself. The platform's liquid label
is the Diamond's depth probe (`OracleFacet.checkLiquidity`), which a faulty
Diamond could flip, so the vault uses a fact it can check: **an asset is valued
if the guard has a feed for it.** No feed counts as 0 (the illiquid-at-0 rule);
NFTs count 0 and are bounded by their count bucket; a feed with a thin pool is
counted, stricter than the platform label (Q3).

**Fail closed:** a feed whose answer is not Ok (stale, distrusted, sequencer
down) delays the outflow, never values it at 0. If the guard's numeraire
differs from the config's, every valued outflow is delayed until re-anchored
(Q6).

**A numeraire rotation does not carry the old sums over.** Sums in one
currency cannot be compared with a threshold in another, and converting them
would need a cross-rate the vault has no trusted source for. So the meter and
the pending reservation each exist **per currency tag**:

- At rotation the old-tag meter and old-tag reservation are frozen: they take
  no new entries. A new-tag meter and reservation start empty and accumulate
  normally from that moment, releases included.
- **The hold.** Every valued owner outflow is delayed (queued, not refused)
  while the old tag still matters: until 25 hours after the rotation took
  effect, so the last old-currency hour has left the window, **and** until no
  queued row recorded in the old currency is still pending.
- Old rows keep their old-currency recorded values. On release they are
  re-valued in the new currency, and they wait if the guard does not answer
  Ok. A released old row leaves the old reservation and enters the **new**
  meter at its new-currency value; a cancelled one only leaves the old
  reservation.
- When the hold ends, only the old-tag meter and reservation are discarded.
  The new-tag meter keeps every entry it gathered during the hold, so a
  release made just before the hold ended still counts.

**The value buckets start empty under the new tag.** A bucket's room is a
value, so it cannot be carried across a rotation either. At rotation every
value bucket, the vault's, the Diamond's per-vault ones and the platform line's,
is reset to zero room under the new tag and refills at its rate from that
moment: the conservative choice, which can only hold more, never pass more.
Capacities and rates are settings, so the rotation's own delayed change states
them in the new currency. The optional unit entries and the NFT count are not
values and are untouched.

Both lines apply the same rule, each against its own tags, so a withdrawal
made just before the rotation cannot be paired with an undercounted one just
after it.

The first line runs the same rule against the same guard in the same
transaction, so honest paths never disagree. This build waits for #3272: a vault
calling `NumeraireValueFacet` would be the Diamond checking itself.

## 7. The two lines and the brake

**First line: `LibOutflowLimiter` in the Diamond.** `LibVaultOutflow` calls it
for every vault movement, and one Diamond outflow entry wrapping `LibDelivery`
and `transferToTreasury` calls it for the Diamond's own pushes; the #3205 AST
test is extended so no other Diamond code sends tokens out. For an owner-class
outflow it routes to queue or pay by the delay rule, debits its own per-vault
bucket and measures the brake. **Second line: in `transferOut`, on the vault's
own state.** It re-runs the delay rule on its own meter and refuses a pay-now
owner outflow that should wait, and debits its own bucket, refusing when short.

So a **Diamond flaw** cannot skip the vault's delay or cap: after a forged
release on one of #3205's listed exceptions, collateral reaches the borrower's
wallet only at the cap's rate, and above the threshold only after the delay. A
**vault-code flaw** reached through the Diamond is still bounded by the
Diamond's buckets.

**The brake holds, it does not pause (owner decision 2026-12-02, #4189).**
When an outflow would take a brake bucket below zero, `LibOutflowLimiter`
calls no pause and does not revert:
- an owner outflow is **held, not refused**: it becomes a queued vault row,
  as protected mode holds payouts today, and can be released once the bucket
  has refilled enough to cover it, under the release rules of section 8.
  No wallet can release it early: an override would be a key that waves value
  past the line;
- a Diamond push to a wallet is credited to the recipient's vault (the existing
  `creditIfProtected` path), and a treasury push is accrued at the Diamond;
- treasury and incentive classes complete.

A drained bucket keeps holding owner outflows until it refills. The brake emits
an event each time it holds an outflow. Sustained holding on one asset is a
signal the pause watcher reads (#4190), and the bounded auto-pause is the
watcher's step, not the brake's. Repayments, settlements, claims into a vault
and liquidation proceeds are never held, at any volume.

## 8. The large-withdrawal delay: queue, cancel by lock, release

**One queue, in the vault.** Protected mode's rows (`pendingPayouts`, Diamond
storage today) move into the vault beside the allowlist #3205 moves there. A
row's `releaseAt` is the later of the protected delay (if on) and the outflow
delay (if the rule applies). It records asset, token id, amount, recipient,
`releaseAt` and reason (protected, delay or brake). The 16-row bound stays; a
full queue refuses only the owner's own new withdrawal, never a counterparty.

**Cancel.** The owner or a recorded secondary key, by a signature the vault
verifies, or the Diamond (a cancel only reduces what leaves); the amount stays
free in the vault. **A lock cancels every row, for every account**: protected
accounts as today, unprotected ones by the owner wallet or keeper
(`lockVaultFor`). The vault also accepts a signed lock directly, so a faulty
Diamond cannot refuse one. **Default:** an unprotected unlock takes effect only
after the outflow delay, so a thief with the key cannot unlock and drain inside
the guardian's window.

**Release.** Anyone, after `releaseAt`, while live or under the #3173 escape
rule (as `VaultPayoutFacet.sol:126` does today). Both lines re-check that the
recipient is still allowed and that the per-vault buckets and the brake have
room. **A release pays in parts when a bucket is short**: it pays what the
buckets and the brake allow now, and the row keeps the remainder with its
original `releaseAt`, so the delay already served is never lost. A row larger
than a bucket's whole capacity, which a later tightening can cause, therefore
drains over several refills instead of reverting forever. Each part is counted
in the meter when it pays and leaves the reservation by the same amount.

## 9. Setters, bounds and defaults

All setters are on `OutflowLimitConfig`. **Loosening** (raising the threshold,
a capacity or a rate; shortening the delay; changing the numeraire) waits a
contract-held `MIN_CONFIG_DELAY` of 3 days on top of the Timelock's 48 hours, as
#3204 does for vault code: the Timelock proposes, anyone executes, the Pauser
Safe can cancel. **Tightening** applies when the Timelock executes. As in the
VPFI governor, every value has compile-time MIN and MAX constants, and zero or
a disabled limit is refused.

| Parameter | Default | Bounds |
| --- | --- | --- |
| Delay threshold (numeraire, rolling 24 h) | $1,000 (owner) | $100 – $50,000 |
| Delay length | 24 h (owner, 2026-12-02) | 12 h – 72 h |
| Meter window | trailing 24 h, kept as 25 hourly sums (at least 24 h, at most 25 h) | constant (decided) |
| Per-vault cap per ERC-20 | $250k, refills in 24 h (owner, 2026-12-02) | above the threshold; full refill no faster than 1 h |
| Per-vault NFT count | 20 ids, refills in 24 h (owner, 2026-12-02) | 5 – 500 |
| Brake per asset | $2M, refills in 24 h; $500k at mainnet launch, raised as balances grow (owner, 2026-12-02) | at least 2× the per-vault cap |

**The brake's floor.** The earlier bound of ten times the per-vault cap cannot
hold with the approved figures ($250k per vault against a $500k launch line).
The floor is two times: one vault can never use the whole of an asset's line,
and both approved lines sit above it.

**Units (design ruling 2026-12-02, replacing the unit figure fixed at
listing).** The platform lists no assets, so no cap is tied to a listing.
Every cap and the brake are stated in the unit of account and measured with
the price guard's value at the withdrawal, the same value the delay's meter
uses. Any ERC-20 the guard prices is therefore covered with no entry. A unit
entry for one asset is an optional tightening. A price not answered Ok delays
the withdrawal. An ERC-20 with no price, and an NFT, count 0 toward the
threshold and the caps; the NFT count binds NFTs.

## 10. Transparency: events and views

**Vault events:** `OutflowMetered(asset, amount, value, windowTotal)`,
`OutflowQueued(id, asset, tokenId, amount, to, reason, releaseAt)`,
`OutflowReleased(id, delivered)`, `OutflowCancelled(id, by)`, `VaultLocked`,
`VaultUnlockScheduled(at)`, `CapBucketDebited(asset, amount, remaining)`.
**Diamond events:** `OutflowHeldByBrake(owner, asset, amount, rowId)` (the brake sets no pause,
so there is no tripped event with pause fields), and the #3205
`VaultOutflow`. **Config events:** `LimitChangeProposed(param, asset, value,
executableAt)`, `LimitChangeExecuted`, `LimitChangeCancelled(by)`.

**Views:** on the vault, `windowTotal`, `roomBeforeDelay`, `wouldDelay(asset,
amount)` (with its reason, including "price unavailable"), `capRoom(asset)` and
`queuedRows`; on the Diamond, `brakeState(asset)`; on the config, every live and
pending value with its time. Before signing, the withdraw screen shows every
account the threshold, its 24-hour total, the delay and its cap room, and says
that a release waits during a pause and that an oracle fault delays rather than
values at 0. `docs/FunctionalSpecs/VaultOperations.md` states every parameter
and every §12 residual.

## 11. Questions for the owner

- **Q1. Config home:** a separate Timelock-owned contract (recommended), the
  #3205 registry, or the #3204 beacon?
- **Q2. Claims:** confirm that "claims are unaffected" means the claim lands in
  the claimant's vault and the later wallet withdrawal is metered; otherwise a
  claim route paying a wallet bypasses the delay.
- **Q3. Liquid in the vault:** "has a feed in the guard" (recommended, the vault
  can check it), stricter than the depth label the vault cannot verify?
- **Q4. Brake scope:** exclude adapter and conduit legs, and count treasury and
  incentives without holding them (recommended), or count everything?
- **Q5. Numbers:** delay length, per-vault caps, NFT count, brake capacities;
  the §9 figures are proposals, not derived from data.
- **Q6. Numeraire rotation:** move it into the guard together with the
  threshold's re-anchoring, or accept "delay all valued outflows until
  re-anchored"? Either way the old sums are not carried over: §6 delays
  valued outflows for 25 hours after a rotation.
- **Q7. Unbound legs and unlisted assets:** give incentive and
  Diamond-transient legs a per-vault cap too (tighter against a Diamond flaw,
  but it could stall a large liquidation, #3178)? And should an ERC-20 with no
  cap entry get a default unit cap, or none (Default: none, stated)?

## 12. Residual risks

- **Wide, small drains.** Up to $1,000 per vault per 24 hours leaves undelayed;
  many keys stolen at once are caught only by the per-asset brake.
- **Brake griefing.** Since 2026-12-02 the brake pauses nothing, so a large
  honest withdrawal can no longer stop the platform. It can use up an asset's
  room, which makes later withdrawals of that asset wait until the room
  refills. A pause comes only from the watcher's reading of sustained holding
  (#4190).
- **The holding transaction.** Treasury and incentive outflows complete past
  the brake, bounded by their liens and budgets (#3205).
- **A vault flaw reachable without the Diamond** is not bounded by the
  Diamond's buckets (#3204's audit scope).
- **Governance compromise** loosens limits only after 48 hours plus 3 days;
  noticing in time depends on #3237.
- **A numeraire rotation** delays every valued owner outflow for 25 hours,
  and longer while an old-currency queued row is still pending.
  This is deliberate, it is announced by the governance delay, and rotations
  should be rare.
- **No-feed assets and NFTs** are not delayed (illiquid-at-0); liens and the
  count bucket bind them.
- **Hourly steps** keep an outflow counted for at most one hour longer than an exact window would, never shorter.
- **An oracle outage** delays every valued wallet outflow: stated friction.

## 13. Tests

- **Meter:** exactly $1,000 pays; crossing it queues the whole outflow; a slot
  clears only when its hour is reused 25 hours later; an outflow at 00:59 still
  counts at 00:58 the next day; a saturated slot still delays; no-feed assets and
  NFTs count 0; a stale or distrusted price, or a numeraire mismatch, delays.
- **Releases and the reservation:** a $10,000 row released after 26 hours is
  counted at release, so a $1,000 request right after it queues; a pending row
  delays a small request; a cancel removes the row from the reservation; a
  release counts the larger of the recorded and the current Ok value; a
  priced release waits while the guard is not Ok; an escape release without a
  price saturates the hour and delays the next valued outflow; a 200,000 row
  under a cap tightened to 100,000 releases in two parts, keeping its
  `releaseAt`.
- **Rotation:** after an undelayed $1,000 outflow, a rotation to a new
  numeraire delays a just-under-threshold outflow in the new currency, in both
  lines; 25 hours after the rotation the meter is empty under the new tag and
  that outflow pays; a $1,000 row still pending from before the rotation keeps
  the delay on past 25 hours until it is released or cancelled; a row released
  24 hours after the rotation still counts in the new meter after the hold
  ends, so a threshold-sized outflow an hour later queues; every value bucket
  reads zero room at the rotation and refills at its rate under the new tag,
  while a unit entry and the NFT count keep their room.
- **Second line,** with a test facet calling `transferOut` directly: an
  unqueued over-threshold owner outflow reverts; an outflow beyond the vault
  bucket reverts; a facet writing arbitrary Diamond storage cannot change the
  vault's meter, queue or config.
- **First line:** a test vault version that skips its own checks is still
  refused by the Diamond's buckets.
- **Buckets and setters:** refill, and the boundary at exactly `tokens`; every
  MIN and MAX, and zero refused; a loosening applies only after
  `MIN_CONFIG_DELAY` and the Pauser Safe can cancel it; a tightening is
  immediate.
- **Brake:** crossing it holds the owner outflow as a row in the same
  successful transaction and sets **no** pause, whether or not an auto-pause
  cooldown is running; the held row releases once the bucket has refilled; a
  Diamond push to a wallet is credited to the recipient's vault; a liquidation
  and a repay complete while it holds; adapter legs do not count; the watcher's
  pause on sustained holding is tested with the watcher (#4190), not here; a clawback
  is never counted, held or delayed.
- **Queue:** an early release reverts; a release while paused reverts except
  under escape; a release short of bucket room reverts and the row survives;
  the owner's signature, a secondary's signature and a lock (all rows) each
  cancel; an unprotected unlock waits; a protected `releaseAt` is the later of
  the two delays.
- **Exempt classes:** repay, preclose, refinance, a claim into a vault and
  liquidation proceeds are not metered; withdrawing the claimed amount to a
  wallet is.
- **Deploy-sanity:** the AST entry test, and the size of the vault
  implementation and every touched facet.
