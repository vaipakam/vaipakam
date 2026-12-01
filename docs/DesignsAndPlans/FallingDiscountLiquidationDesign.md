# Falling-price discounted liquidation — design

**Status:** owner asked for it on 2026-12-01 ("Fine, we can build it"), for a later review round, not phase 1. Card #4140.
**Related:** `FlashLoanLiquidationPath.md` (the fixed discounted route), `ForcedSaleSizingDesign.md`, `AuditReadinessDesign.md` section 4, `KeeperAuthorityMatrix.md`.
**Base:** the route was read on main at `8a29a9fad9`: `RiskDiscountedLiquidationFacet.triggerLiquidationDiscounted`, `LibDiscountedLiquidation` (`discountFor`, `seizure`), `LibInternalMatchPriority.requireOutside`.

## 1. Why

The discounted route lets a buyer pay a loan's whole debt and take its collateral at a discount, so a loan can be closed when no swap route works. The discount is fixed per liquidity tier and stamped on the loan when it starts: 7.7%, 6% or 5% by default. The first buyer to call takes that discount in full, even when several buyers would have accepted less. The difference comes out of the borrower's collateral.

A discount that starts small and rises lets buyers compete on time. The first buyer whose own costs are covered takes the loan, and the borrower keeps the rest.

## 2. What is built today

- One entry, `triggerLiquidationDiscounted(loanId, extraData)`. Gates, in order: the buyer is not flagged; the route's switch is on; the loan is active; the sequencer is healthy; the health factor is below 1; the loan is outside the internal match priority window; the loan has a tier (a loan with no tier is refused).
- The discount is `loan.liqDiscountBpsAtInit`, read through `LibDiscountedLiquidation.discountFor`. Nothing after the loan's start moves it.
- Seizure: the collateral worth the debt at the price guard's price, times one plus the discount, capped at the collateral pledged. The rest stays in the borrower's vault as the borrower's claim.
- The lender is paid the whole debt in the lending asset. The treasury takes its ordinary share of the interest. There is no handling fee.
- No state is kept between calls.

## 3. The rule

**The episode.** A loan's falling price runs in an episode. An episode holds five figures: the start time, the start discount, the cap, the duration and the number of steps.

- An episode opens through `openDiscountEpisode(loanId)`, which anyone may call and which settles nothing, or through a buy on a loan with no episode. Either way the call must pass every gate of section 2. The open call is its own transaction step because a buy that refuses reverts and would take the opening with it; without it no episode could outlive a refused first buy, and the keeper could not open one without buying. The cap is the loan's stamped tier discount. The start discount, the duration and the step count are the settings in force at that moment, and they are stamped into the episode, so a later change of a setting never moves an open episode.
- A start discount at or above the cap opens the episode at the cap.

**The discount at a moment.**

```
step size   = (cap - start) / steps, rounded down
steps done  = whole steps of (duration / steps) seconds counted since the start, at most the step count
discount    = start + step size x steps done; at the last step, exactly the cap
```

With the defaults (start 1%, ten steps of 30 seconds) a loan with a 7.7% cap reads 1.00%, 1.67%, 2.34% and so on, and 7.7% from the fifth minute. A loan with a 5% cap moves 0.4% a step.

**The buy.** The buyer calls one entry with the loan, the lowest discount it accepts and the least collateral it accepts. The call refuses, moving nothing, when the discount in force is lower than the first or the seizure is smaller than the second. Otherwise it settles exactly as the fixed route does today, at the discount in force. A buy on a loan with no episode opens one and buys in the same transaction, at the start discount; if that buy refuses, nothing is opened, and the buyer or anyone else opens with `openDiscountEpisode`.

**Counted time.** Time in which no buy could run for a reason outside the loan does not count. Time the platform was paused does not count. Neither does the whole of a sequencer outage window: the time the sequencer was down and the recovery period after it (one hour today), during which the sequencer gate of section 2 still refuses every buy. That recovery period is longer than the longest episode, so counting it would hand the cap to the first buyer after every outage. An episode opened before an outage continues, when buys are allowed again, from the step it had reached. The loan clock already moves due dates past the same window, and the episode reads its time from that one library (`LibLoanClock`), never from its own arithmetic. That library knows the latest outage only, so an episode that spans two outages counts the first one; an episode lasts minutes, and the result is bounded by the cap.

The clock does run in three states where a buy refuses: while a loan asset is paused, while the price guard's price for the pair is stale or distrusted, and while the loan sits in the priority window (section 5). None of these keeps a log the clock could subtract. So a buyer who arrives after such a state may find a higher step than competition would have set, never above the cap. The app and the preview say when a buy would refuse and why.

**The end.** An episode ends when the loan closes by any route. While the loan stays open and may be liquidated, the episode stays, and after its last step the discount is the cap for as long as it takes. Every route that raises the health factor (a repayment, added collateral, a part sale, a cure) ends the episode itself when it leaves the health factor at 1 or above. A price recovery runs no route, so for that case anyone may clear the episode once the health factor is back at 1 or above, and the keeper's pass does. The next fall then starts at the start discount again. What remains: if the price recovers and falls again before anyone clears, the old episode is still open and may stand at the cap, which is today's fixed route. A clear on a loan that may still be liquidated is refused, so nobody can restart the price to stall a sale.

**One entry.** The falling price replaces the fixed entry; it does not sit beside it, because a buyer could always take the fixed discount at once and the falling price would never be used. A switch turns the falling price off, and then the discount is the cap from the first second, which is today's route.

## 4. Step size and duration

| Setting | Default | Bound | Reason |
| --- | --- | --- | --- |
| Start discount | 100 bps | 0 to 300 | Covers a buyer's transaction cost on a large loan; below the lowest tier floor |
| Duration | 300 seconds | 120 to 900 | Long enough for several buyers to see the episode on every launch network; short enough that the lender carries the price for minutes |
| Steps | 10 | 4 to 20 | A step no shorter than a few blocks on the slowest launch network |
| Step length (duration / steps) | 30 seconds | at least 24 seconds | Two blocks on the slowest launch network. The setters refuse a duration and step count that give a shorter step, so the two bounds above cannot combine into a 6-second step |

Steps are counted by time, never by block, because block times differ by network from a quarter of a second to twelve seconds. On a network with twelve-second blocks a 30-second step holds two or three blocks; a shorter step would let one block producer choose the step. What remains: a block producer that holds back other buyers' transactions gains at most one step of discount for each step whose blocks it controls, and never more than the cap.

The settings are admin-set at first and move to governance with the other settings. The cap is not a setting of this feature: it stays the loan's own stamped tier discount.

## 5. The priority window and internal match

- **Priority window.** While a loan's loan-to-value sits in the internal match priority window, no route that sells or seizes its collateral outside the platform may run. The opening of an episode and every buy ask the same one rule (`LibInternalMatchPriority.requireOutside`). So no episode exists while the window holds a loan, and the clock starts only when outside buyers are allowed at all. If the loan falls back into the window during an episode, buys refuse while it is there and the clock keeps running: that state follows the loan's own price, and a clock that stopped on it could be held by moving the price.
- **Internal match.** A match may settle the loan at any time, in or out of an episode, and ends the episode like any close. A match costs the borrower its per-leg fee; the start discount is below that fee and the cap is above it, so neither route is always the cheaper one and neither waits for the other.
- **The ordinary sale, the part sale and the split route** stay open throughout. A part sale that brings the health factor back to 1 makes buys refuse and lets the episode be cleared.

## 6. Buyers waiting each other out

Each buyer gains by waiting for a higher discount and loses the loan if another buys first.

- With two or more independent buyers, each buys at the first step that covers its own cost, because waiting one more step risks losing the whole profit. The price settles near the cheapest buyer's cost.
- With one buyer, or buyers who do not compete, the buyer waits for the cap. The borrower is then where the fixed route leaves them today. The cost of the wait is at most the duration.
- The risk in that wait falls on the lender: the collateral's price can fall during it. Three things bound it. The duration is minutes. Every other route stays open, so a sale can land at any second. And the cap is reached at the end with no further condition.
- The platform's keeper does not wait on a thin loan. Its rule: it opens the episode when a loan may be liquidated, and it runs its own ordinary sale at once when the collateral's value is below the debt times one plus the cap plus a margin (default 3%), or when the episode has reached its cap with no buyer. On a loan with more cover than that, it lets the episode run. The margin is a keeper setting; the keeper never buys at the discount itself. This sale rule is armed together with the episode pass: on a network where the keeper's thin-loan sale is not armed, the falling price stays switched off.

A buyer cannot gain by opening an episode early: opening needs the loan to be liquidatable, and it is public from that block.

## 7. What changes in the code

- `LibDiscountedLiquidation`: `currentDiscount(loanId, loan)` returns the step, the discount and the cap; it is the one rule the entry and the preview read.
- One new storage row per loan, the episode, and three settings with their switch.
- The entry gains the two buyer limits; the fixed signature is retired, with no second entry kept.
- `openDiscountEpisode(loanId)`, permissionless, with the gates of section 2 and the priority window rule; it moves no funds. It refuses when an episode is already open.
- `clearDiscountEpisode(loanId)`, permissionless, refused while the health factor is below 1.
- Events: episode opened (start time, start discount, cap, duration, steps), episode cleared, episode ended by a route, and the settlement event states the step, the discount paid, the cap and the price guard's price the seizure was sized at.
- The preview returns the same figures and the time of the next step.
- Keeper: one pass that opens episodes and clears stale ones, shipped disarmed, with rows in the permissionless-steps ledger for the open and the clear.
- App: the liquidation notice and the loan page state which of three states the loan is in. With the falling price on and no episode: the start discount, the cap and the duration an episode would have, and that none is open. With an episode open: its start, the discount in force, the time of the next step and the cap. With the falling price switched off on this network: that it is off, and that a buyer may take the cap discount at once. No discount in force is shown for a loan with no episode.

Estimate: about 250 lines of contract code, plus the keeper pass and the app surface.

Tests the build carries:

- A block producer that holds buys back for k steps costs the borrower at most k steps of discount.
- A cure and a clear in one transaction.
- A clear refused inside a transaction that also runs a part sale leaving the health factor below 1.
- A pause and a sequencer outage that straddle an episode, each with its recovery.
- An episode left open across a price recovery and a second fall.
- Every route that lowers the health factor still refuses below 1 with an episode open.

## 8. What it does not change

The lender is paid the whole debt at every step. The cap, the tier, the seizure rule, the treasury share, the payout of the borrower's remainder to the borrower's vault, and every gate of section 2 stay as they are.

## 9. Alternatives considered

- **Keep the fixed discount.** Simple, and always the worst case for the borrower.
- **A discount that grows with how far the loan is under water, with no clock.** It needs no state. It pays the buyer most exactly when the borrower has least left, and buyers cannot outbid each other on time, so it does not find a price.
- **Sealed bids.** Two transactions per bidder and a reveal period, longer than the whole episode here, during which the lender carries the price.
- **A longer episode.** More chance of competition, more price risk for the lender.
- **Start at zero.** On a small loan no buyer covers its transaction cost before the second or third step, so the first steps would be dead time.
- **Keep the fixed entry beside the falling one.** The falling price would never be used.

## 10. Recommendation

The stepped five-minute episode of sections 3 to 6, with the fixed discount as its cap. It is built on the refactored structure after the fixed route has been reviewed in phase 1, and reviewed in a later round (owner decision 2026-12-01). The security thread reads this design before the build starts.

## 11. Open points for the security read

1. Whether a block producer can gain by holding a buy until the next step, and whether the lowest step length on each launch network is long enough.
2. The clear call: that it cannot be used to restart a price while the loan may be liquidated, including across a part sale in the same transaction.
3. Counted time across a pause and a sequencer outage, with its recovery period.
4. A price that moves between the opening and the buy: the buyer's two limits and the lender's whole debt.
