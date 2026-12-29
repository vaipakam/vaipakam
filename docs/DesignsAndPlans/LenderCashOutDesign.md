# Cash from a loan you made: one door, and an advance the loan repays (design)

**Status:** owner asked for this design on 2026-11-19; reviewed by the security thread the same day, with the changes recorded in section 13 ("there are so many options for lender to exit loan early together with borrowing against a loan you made, we need to make it simple for user"). Card #3760. Design first, no code yet. Built before the pre-audit refactor and audited in phases. Reaches a chain by fresh deploy.
**Related:** `SecondaryDebtMarketDesign.md` (#3667: the sale to Auto-lend, the price language, `positionWorth`, and section 8, which this design replaces), `LenderPositionPartSaleDesign.md` (#3674), `InstantMarketDesign.md` (#3656: takeover at face value), `LenderPayoutsThroughClaimDesign.md` (#3629), `LenderSaleSellerInterestClaimDesign.md`, `PositionSaleStateGuardDesign.md` (#3710), `PayoutDestinationRuleDesign.md`, the functional spec's lender early-withdrawal section.
**Base:** the code named below was read on the batch branch of #3743 (`claude/project-thread-ijafuu` at `a067c7bae`): the sale-exit verdict (`SaleExitVerdictFacet`), the two sale entries, the takeover (`InstantTakeoverFacet`), the interest ledger and seller claims (`LibInterestLedger`, `SellerClaimFacet`), and the amounts held for a lender position (#3629). The sale to Auto-lend, the part sale and `positionWorth` are approved designs that are not built yet.

> **Note of 2026-11-29: the part sale (#3674) is withdrawn.** Every line below that
> speaks of a part of a position, of a divided lender side, or of "once #3674
> exists" does not apply. A position is sold whole, and `sellNow` and `cashOptions`
> take the whole position. Nothing else in this design changes.

## 1. Why

A lender who wants money back before a loan ends has, built or approved, six ways:

| Way | What it is | State |
| --- | --- | --- |
| Direct sale | Sell into a standing buy offer in one transaction | Built |
| Listing | Post the loan for sale with an expiry and wait | Built |
| Takeover | Hand the loan to an Auto-lend slot at face value | Built on the batch branch |
| Sale to Auto-lend | Sell to a slot at a price at or below face value | Approved (#3667) |
| Part sale | Any of the above for a part of the loan | Withdrawn 2026-11-29 (#3674) |
| Outside transfer | Sell or give the token anywhere | Built |

Each has its own name, screen, price figure and refusals. Borrowing against the loan would be a seventh. A lender should not have to learn seven names to answer one question: **how do I get cash from this loan, and what does it cost me?**

Two changes answer it. The routes stay, as sources behind one action. And borrowing against a loan is given a shape with nothing for the lender to watch.

## 2. What the lender sees

On every loan they hold, one action: **Get cash from this loan**. It asks one thing, the amount wanted (or "all of it"), and answers with at most three choices. "Leave it" is stated first, as the spec requires: the loan keeps paying, and nothing is given up.

| Choice | In plain words | You get now | You give up | You still hold |
| --- | --- | --- | --- | --- |
| **Sell now** | The best price available this minute | The price, less any stated cost | That part of the loan, for good | The rest of the loan, if you sold a part |
| **Sell at my price** | Name a price and wait for a buyer | Nothing until a buyer takes it | That part of the loan, when it sells | The whole loan until then |
| **Borrow against it** | Keep the loan, receive part of its value now | The advance, less the fee | Interest on the advance until the loan repays it | The whole loan |

- Every choice shows the same three figures, from one read (section 3), and its own short list of what else changes.
- A choice that is not open says why and when it can open, as the exit surface already must.
- The names "direct sale", "takeover", "sale to Auto-lend" and "part sale" are never choices. They are the sources "Sell now" draws on.
- An outside transfer is not part of this flow. It stays on the token's own page with the check page of #3667.

## 3. One read for all three

Today's verdict answers for two routes whether a lender may sell now. It grows into the one answer the door needs.

- **`cashOptions(tokenId, caller, amount)`** names the position by its token, never by the loan alone. Once a lender side can be divided (#3674), one wallet may hold several tokens of the same loan, each with its own balances, seller claims and transfer wait, so the loan and the caller do not say which position is meant. The two previews and `sellNow` take the same token. The read returns, for each of the three choices: whether it is open; every refusal as the error the entry itself would raise, with the earliest time it can lift (the verdict's existing shape); and the limits that do not depend on a counterparty (the largest part that may be sold, the largest advance the rules allow).
- **Figures that depend on a counterparty** come from two previews that take the sources the app found: `previewSellNow` (section 4) and `previewAdvance` (section 6). Each returns the exact amounts the entry would move, from the same computation, and the same first refusal.
- The entries keep calling the verdict for their opening checks, so the door cannot show a choice the contract would refuse.
- **One open route per position.** A listing, an offset, a takeover in progress and an advance exclude one another. The read names the one that stands and what ends it.

## 4. Sell now

One entry, **`sellNow`**, does for a seller what the instant borrow does for a borrower.

- **Inputs:** the position's token, the part of it to sell (all, or an amount of outstanding principal once #3674 exists), a list of sources chosen off chain, best first, the least the seller will receive in all, the most held balance that may go with the position, and a deadline. These are the reviewed figures every sale is already bound to.
- **Sources:** an Auto-lend slot that takes over at face value, an Auto-lend slot that buys at a price, and a standing buy offer. The backstop is a source only where its own rules already let it buy.
- **A standing buyer's last day.** Each of these sources takes a loan only when the end of its grace period is no later than that of the longest loan the source's own terms would open now (`InstantMarketDesign.md` section 7). `cashOptions` and the two slot previews state the loan's due date and the last day of its grace period.
- **Each fill runs through the one sale host**, with that route's existing checks, price rule and seller-claim rule. Nothing about any route changes. A source that refuses is skipped and reported with its reason.
- **The call reverts only when the total received would be below the seller's stated least.** At most 8 fills.
- **Before the part sale is built** a position is sold whole: the sources are tried in order until one takes all of it.
- **Before the sale to an Auto-lend slot is built** (#3667 Part B) the entry ships with the two sources that exist, the takeover slot and the standing buy offer. The source kind for a buying slot is defined in the inputs and in `cashOptions` from the start, so nothing changes shape when it lands. Until then a source of that kind is skipped and reported with a named reason, and `cashOptions` lists only the sources that exist on the deployment. (Builder question, settled 2026-11-19.)
- **Best first** is the app's ordering by what the seller receives, from `previewSellNow`. The contract enforces only the seller's least, as the instant borrow enforces only the borrower's.
- A keeper under the holder's mandate may call it at or above the holder's floor, as #3667 already allows for a sale to a slot.

"Sell at my price" is the listing as it is. It is reached from the same door and described by the same three figures.

## 5. Borrowing against a loan: the shape

Section 8 of `SecondaryDebtMarketDesign.md` sketched a pledge: the position as the collateral of a second loan, with a value, a health rule, a freeze on everything the position receives, and a default that hands the token to the new lender. A lender could lose a whole position by missing a date. This design replaces it with an **advance that the loan itself repays**.

1. An Auto-lend slot pays the holder an advance: a part of the loan's outstanding principal, at the slot's own rate.
2. From then on, everything the loan pays to its lender side goes **first** to the advance and its interest. What is left is the holder's.
3. The holder may repay the advance from their own vault at any time.
4. When the advance is repaid, by the loan or by the holder, the position is free again.

That is the whole of it for the holder: no date to meet, no health factor, no liquidation of the holder, and the token never leaves them. The cost is the interest on the advance, which runs until it is repaid.

For the slot's owner it is a loan paid first out of a loan that an Auto-lend slot could have made itself: the borrower's collateral stands behind the whole principal, and the advance is only part of it.

The advance is owed **by the position, not by the person**. There is no claim on the holder beyond what the position receives, as there is none on a borrower beyond their collateral. The position token is still never collateral and never a deposit: the refusal of #3667 Part A stays as it is.

## 6. The advance in detail

### 6.1 Who gives one

An Auto-lend slot whose owner has switched on a new consent, **advances on loans**, with one limit of their own: the largest share of a loan's outstanding principal they advance (default 70%, never above 85%). The slot's other settings apply as they do to a loan: its lowest rate, smallest fill, exposure, and lend-until time. Fixed-rate slots first. Standing offers by hand are a later step.

### 6.2 Which loans

An advance is refused, by name, unless all of these hold:

- the loan is active, not past due and not in a fallback; both its assets are ERC-20 and top tier (the instant market's test); its interest is owed by time;
- the loan passes, at that moment, the health test a new loan must pass;
- its lender side is whole (not divided under #3674) and the caller holds its token;
- nothing is held unclaimed for the position and no payment to it still waits in a payer's vault (`HeldLenderLegsParked`), the token is outside its transfer wait, and no other route is open on it;
- no seller claim of an earlier sale is open on the loan. Such a claim is paid ahead of everything, from principal too at the loan's end, so it would sit in front of the advance without being counted in its limit. The holder waits until it is paid;
- renewal and extension are off for the loan, so its due date is firm;
- the loan's due date and grace period end inside the slot's lend-until time;
- the slot's owner is not the loan's borrower or its holder;
- neither party is flagged, locked or without the Terms, and the feature's switch is on.

### 6.3 How much, and at what cost

- **Amount:** what the holder asks, at least the slot's smallest fill. The advance plus its interest up to the end of the loan's grace period may not exceed the slot's share of the outstanding principal. So the repayment of principal alone covers it.
- **Rate:** the slot's own lowest rate, fixed, by time, on what is still owed. The holder is the taker, as in an instant borrow.
- **Fees:** the ordinary ones. The initiation fee of a loan of that amount for the time to the loan's due date, taken from the advance; the treasury's cut of the advance's interest. An advance with no fee would be a way around the fees on borrowing.
- **One advance per position.** A second needs the first repaid.
- The holder's call states the slot, the amount, the highest rate accepted, the least they must receive and a deadline.

The advance moves from the slot's capital, in its owner's vault, to the holder's vault as free balance.

### 6.4 Repayment from the loan

What a lender side receives rests in two stores. While the loan is open, arrivals are held for the position (interest, a part repayment, an early-close top-up, the proceeds of a matched liquidation). When the loan ends, they are the lender's final claim (the final repayment, a refinance payoff, the proceeds of a default, a liquidation or a fallback). Several steps take from those stores today: the holder's two claims, the Auto-lend roll and re-commit, a keeper pass, the backstop's buyout and absorb, and the fallback's in-kind steps.

- **One order of payment, in one library, for both stores.** While an advance is open, anything taken from either store pays the advance's interest, then the advance, and only then the holder. Every step that takes from either store calls that library. None reads or writes the two stores any other way, and a pre-deploy check refuses code that does, as one already does for the loan's principal and rate.
- No seller claim can stand ahead of the advance: none is open when it is taken (6.2), and none can arise while the position is locked.
- It applies to everything that arrives, whoever starts the step: interest, a part repayment, the final repayment, a refinance payoff, an early close, the proceeds of a liquidation or a default, and what the backstop pays when it buys out or absorbs a position, which the holder does not start and cannot refuse.
- **Interest stops when the money arrives, not when someone moves it.** Every step that adds to either store calls the library in the same transaction. It books the advance's part of the arrival as paid at that moment, so interest stops on that amount then, and sets it aside for the slot owner where neither the holder nor a roll can take it. So an on-time payment by the borrower costs the holder nothing more, whether or not anyone acts afterwards.
- **Setting aside never refuses.** It runs inside the borrower's own routes (a repayment, a default, a liquidation), and an advance must never stand in the way of a borrower repaying. It only writes figures inside the vault that already holds the money. A flagged or replaced slot owner has their part held for them; an arrival smaller than what is owed is booked for what it is. Neither is ever a reason to revert.
- **The pre-deploy check covers both directions:** the steps that add to either store as well as the steps that take from them.
- **The two stores are written only inside the library** (settled with the builder, 2026-11-19). Every step that adds to or takes from either store calls the library, and the pre-deploy check reads the compiler's own record of the code and refuses a write to either store anywhere else, additions and subtractions alike. Reads stay open. The order of payment is written in the library only, and no caller passes an order in. The seller-claim host's own subtraction from the held amounts is one of those takers.
- **An open advance and an open seller claim never exist on one loan.** Admission refuses the first while the second is open (6.2), and the lock stops a sale that would open the second (6.5). A test proves the state cannot be reached. Should the library ever meet both, it keeps the existing order (seller claim, then the advance's interest, then the advance, then the holder) and does not revert inside a borrower's route.
- Moving what was set aside to the slot owner's vault happens in the same step where that step can move it, and otherwise in a step anyone may call, which also runs inside the holder's own claim. A keeper pass backs it. Its timing changes nothing for the holder, and the slot owner's money is already theirs.
- **The payment is its own kind of vault movement.** It goes from the vault that holds the lender side's money to the slot owner's vault, with the payee read from the advance's record. It is not a payout to the holder, so the holder's protection delay does not hold it. Where the money sits in a former holder's vault, the usual consolidation to the current holder runs first.
- **A flagged holder does not stop it.** The step that pays the advance has its own path, which pays the advance and leaves the holder's frozen claim frozen.
- What goes to the advance, from the loan or from the holder, lands in the slot owner's vault as free balance, and the slot's exposure falls by the principal part. It does not re-enter the slot's capital by itself; the owner funds the slot again. (Settled with the builder, 2026-11-19, under the payout rule.)

### 6.5 While the advance is open

The position is locked, by the record itself, where the token stands:

- no transfer, sale, listing, takeover or part sale, and the position is not a source for a takeover or for a purchase by the backstop; the read of section 3 says why and what lifts it;
- renewal and extension stay off;
- **nothing re-lends the position's money ahead of the advance:** the Auto-lend roll and the re-commit of held funds are stopped for this loan, and so is any keeper permission to claim for the holder outside the order of 6.4;
- the holder claims only what is left after the advance;
- a move that follows the person (a recovery clawback, a recovery claim, an account replacement) carries the position with its advance attached.

The advance's record is kept by loan, not by token, because the final claim retires the lender token while the advance may still be owed from it.

The borrower of the loan sees no change and none of their routes is touched: repay, repay in part, close early, refinance, hand over. Each of those pays the lender side, and the advance is paid from it.

### 6.6 How it ends

| Case | What happens |
| --- | --- |
| The loan's payments cover it | The advance closes when the last of it is paid. The lock lifts. |
| The holder repays it | Any amount, at any time, from their vault. Paid in full, the lock lifts. |
| The loan ends and its lender side has received less than is owed | The advance receives all of it and closes with a shortfall, which is stated. Nothing more is owed by the holder. |
| The loan ends in a fallback and the lender side receives collateral in kind | After the one retry of the failed sale. If the retry sells, the cash follows the order of 6.4. If not, the collateral is split at once, at the rate the fallback itself used between lender and borrower: the advance takes collateral worth what it is owed, and the holder the rest. Where the fallback had no price, the advance takes all of it. The holder is given no time to choose, because a choice made after seeing the price would be made at the slot owner's cost. |

An advance is outside the shortfall reserve, earns no usage reward on either side, and counts for no fee discount.

**What the reserve records for the holder (added 2026-11-20).** The holder's own part of a shortfall stays eligible. The advance's record keeps, after it closes, what it was left unpaid (principal and interest together), and the reserve's one record for the loan subtracts that whole figure from the loan's unpaid principal, never below zero (`ShortfallReserveDesign.md` section 6). The record is written once, at the first of the reserve's two moments at which the advance is closed, and no step here raises it afterwards. A holder with nothing left to receive can still make the terminal claim, so the reserve always has a payee to name. No live step reduces a booked final amount after the advance has closed, so writing once is safe on every route.

### 6.7 The advance lender's side

- The advance is a record on the loan, naming the slot. It is not a position token and cannot be transferred or sold in this version.
- It ends no later than the loan's own close-out, which is why the loan's due date and grace must sit inside the slot's lend-until time.
- It counts toward the slot's exposure until repaid.
- A flagged advance lender's payments are held for them as any flagged lender's are. A flagged holder does not stop the advance being paid from the position.

## 7. What cannot be gamed, and what is stated

- **Emptying the position before borrowing:** nothing may be held unclaimed or still wait in a payer's vault, and the token must be outside its transfer wait.
- **Borrowing against a weak loan:** the health test of a new loan, top-tier assets only, and an advance that principal alone covers.
- **Lending to yourself through two wallets and borrowing against it:** it draws on the advance lender less than the collateral that stands behind the loan, at a worse ratio than borrowing directly, and pays every fee. No reward is earned on an advance.
- **Moving the due date after the advance:** renewal and extension stay off. A renewal with another lender (`InstantMarketDesign.md` 6.1, #3763) is not a renewal by this lender: it pays the lender side in full through the order of 6.4, as a repayment does, so the advance is repaid before the loan continues with anyone.
- **Selling the position out from under the advance:** locked.
- **A caller choosing when to pay the advance:** it changes nothing. Interest stops when the money arrives, and the order of payment is fixed.
- **Sell now steering to a poor source:** the seller's least binds the call, and the preview and the fill use one computation.
- **Stated to the holder:** interest on the advance runs until the loan's payments reach the position, so a loan that pays late costs more. If the loan ends short, the advance is paid before them. They cannot sell or move the position until the advance is repaid.
- **Stated to the slot's owner:** the funds return when the loan pays, not on a date of their choosing, and no later than the loan's close-out. If the loan ends short of the advance, the loss is theirs.

## 8. Wording rules

The door is **Get cash from this loan**. The choices are **Sell now**, **Sell at my price** and **Borrow against it**. The thing borrowed is an **advance**, and it costs **interest**. The app never says leverage, margin or pledge, never calls the advance risk-free, and never shows the loan's due date as the date the slot owner's funds return.

## 9. Contract and off-chain changes

| Where | Change |
| --- | --- |
| Sale-exit verdict | Becomes the one read for the three choices (`cashOptions`), keyed by the position's token, with the limits that need no counterparty. A new facet if the present one has no room. |
| New entry `sellNow` and `previewSellNow` | Fills across sources through the existing sale host; reverts under the seller's least. A new facet. |
| New facet for the advance | Take, repay, pay from the held balance, the fallback case, the views and `previewAdvance`. |
| Lender intent | The "advances on loans" consent and its share limit; advances count toward exposure. |
| Lender-side payouts | One library for the order of payment, called by every step that takes from the amounts held for a position or from the lender's final claim; a pre-deploy check that nothing else touches those two stores. Kept beside the seller-claim host, not in it: seller claims draw on interest, the advance on principal too. |
| Vault outflow policy | A new kind of movement for the advance's repayment, with the payee from the advance's record, outside the holder's protection delay. |
| Position record | The advance lock, read by every transfer, every route's opening check, the roll, the re-commit and the keeper claim permissions; carried by a move that follows the person. The advance's record is kept by loan. |
| `positionWorth` and metadata | State an open advance and what is owed on it, ahead of the holder. |
| Events | Advance taken, paid from the position, repaid by the holder, closed (with any shortfall), the fallback case; sell-now's summary with each fill and each skipped source. |
| Keeper | A pass that pays advances from held balances, shipped disarmed; the existing sale pass may call `sellNow`. |
| Permissionless-steps ledger, indexer, app | Rows for the open steps; advances indexed; the one door of section 2 in place of the separate exit screens; wording per section 8. |

Append storage at the tail and run the storage-layout guard's `write`. Check facet sizes with the deploy-sanity suite.

## 10. Tests

1. `cashOptions` reports each choice open or refused exactly as its entry does, for every refusal the verdict classifies, and names the one open route. Two tokens of one loan held by one wallet get their own answers.
2. `sellNow`: fills in list order through each route's own rules; a refusing source is skipped and reported; reverts only under the seller's least; the fill limit; equals the same single-route calls made one by one; before the part sale, sells whole to the first source that takes all.
3. `previewSellNow` and the fill agree to the unit.
4. Advance taken: every refusal of 6.2; the amount rule of 6.3 at its edge; the fee equals a loan's of the same amount and time; funds land in the holder's vault; the slot's exposure rises.
5. Order of payment: advance interest, advance, holder (with the setting aside done by every step that adds to either store), for each kind of arrival (interest, part repayment, final repayment, refinance, early close, liquidation, default, a backstop buyout and absorb) and through every step that takes from either store (the holder's two claims, the roll, the re-commit, the keeper pass). An advance is refused while a seller claim is open.
6. Interest on the advance is by time on what is owed, and stops on each amount at the moment that amount arrives for the position, whenever it is later moved to the slot owner's vault. With no keeper and no claim, the holder's cost after an arrival does not grow.
7. The holder repays in part and in full; the lock lifts only when nothing is owed.
8. While open: transfer, sale, listing, takeover, part sale, renewal, extension, the roll, the re-commit and a keeper's claim for the holder are refused or follow the order; the position is not a source for a takeover or a backstop purchase; the borrower's routes all work; a clawback, a recovery claim and a replacement carry the advance; the advance outlives the retiring of the lender token.
9. The loan ends short: the advance receives everything, closes with the stated shortfall, and the holder owes nothing.
10. The fallback case: nothing is split before the one retry; a retry that sells follows the order of payment; otherwise the split at the fallback's own rate, at once, and the no-price case.
11. Moving what was set aside, by any caller at any time, gives the same amounts as the holder's claim. What is set aside for the slot owner cannot be claimed, rolled or re-committed by the holder.
12. A flagged holder does not stop the advance being paid and stays frozen; a flagged advance lender's payments are held. The repayment is not delayed by the holder's protection delay. No borrower route (repayment, default, liquidation) reverts because of an advance: with a flagged slot owner, a replaced one, or an arrival smaller than what is owed, the route completes and the figures are booked.
13. After any sequence of advance, arrivals, repayments and close, the position's held balance, the advance owed and each vault's balance add up, and nothing rests in the Diamond.
14. With the advance switch off, taking one refuses and an open one still runs to its end.

## 11. Alternatives considered

1. **Keep each route as its own choice and improve the chooser.** The lender still has to understand six routes. Rejected.
2. **Remove routes.** Each serves a real case. Behind one action they cost the user nothing. Rejected.
3. **The position as collateral of a second loan** (the earlier section 8 of the sale design). Rejected: see section 5.
4. **A sale with a right to buy back.** Two moves of the position, the buyer holds the token meanwhile, and the outcome is the same as an advance. Rejected.
5. **Give the holder time to repay before an in-kind split.** The holder would repay when the collateral had risen and walk away when it had fallen. Rejected on the security review.
6. **Let the advance's lender take the token when the loan runs late.** It adds a default to manage and nothing the order of payment does not already give. Rejected.
7. **Advances from standing offers by hand.** Useful, later. Slots are instant and priced by rule.
8. **Several advances on one position.** Needs a rank among them. Later, if wanted.
9. **A transferable advance.** It would need its own token and its own exit rules. Left out of this version.
10. **Leave borrowing out and rely on selling a part.** Covers the need for cash, but the lender gives up the interest on the part sold. The owner asked for it now.

## 12. Recommendation and order of work

1. The one read and the door in the app, over the two routes that exist today.
2. `sellNow`, taking in the takeover and, as they are built, the sale to Auto-lend and the part sale.
3. The advance from Auto-lend slots, top-tier pairs, behind its own switch.
4. Later: advances from standing offers, and a floating rate.

## 13. Settled with the security review (2026-11-19)

The security thread reviewed this design before it merged. All of it is folded in above.

- The lender side's money rests in two stores with several takers, so the order of payment is one library every taker calls, with a pre-deploy check (6.4). It sits beside the seller-claim host.
- Setting the advance's part aside at arrival is sound on two conditions, both in 6.4: it never reverts inside a borrower's route, and the pre-deploy check also covers the steps that add to either store.
- No advance while a seller claim is open (6.2).
- No time for the holder to choose before an in-kind split; the split is at once, at the fallback's own rate, after the one retry (6.6).
- A flagged holder cannot block the advance's payment, which has its own path and its own kind of vault movement, outside the holder's protection delay (6.4).
- The lock also stops the roll, the re-commit, keeper claims for the holder, and the position's use as a source for a takeover or a backstop purchase. The backstop's own buyout and absorb follow the order. The record is kept by loan. Every move that follows the person carries it (6.5).
- With those, neither the holder nor the borrower can reduce what the position receives: every borrower route pays the principal in full, and an early close or a refinance shortens only the interest. What remains is the stated risk that the collateral falls short.

## 14. Open items for the builder to raise, not decide silently

Settled with the builder on 2026-11-19:

1. Every taker and adder is on the one library. The pre-deploy check found two writers the security review had not named, the matched liquidation's rescale of the lender row in a fallback and the seller-claim host's helper, and both now go through it. A keeper's claim for the holder runs inside the order.
2. Nothing is split before the one retry. After a failed retry the split uses the rate stored on the fallback's snapshot, never a price read at the split. With no price the advance takes all, which is also the answer should the in-kind path of an illiquid asset ever be reached.
3. The advance record names the slot owner's address, as a slot does. A payment that lands in a replaced or clawed-back account's vault is reached by that account's later-arrival sweep. A flagged slot owner's part is held aside and never stands in the borrower's way. On the holder's side the rule of 6.4 has no exception: there is no state in which interest runs on money that has arrived, or on a holder willing to pay. An arrival is booked for the advance wherever the lender side's money sits, and a holder's own repayment to a flagged slot owner is held aside for that owner.
4. `cashOptions` and `sellNow` are on their own facet, which asks the exit verdict by self-call and copies none of its checks.

Settled with the builder and the reserve's builder on 2026-11-20:

5. The reserve reads one figure from the advance's record, what a closed advance was left unpaid, and whether an advance is open. This design needs no second figure for it.

The step that pays a set-aside to the slot owner has a keeper pass of its own, shipped disarmed. The lock stops the same-lender renewal and the extension; continuing with another lender (`InstantMarketDesign.md` 6.1) stays open, because it pays the lender side whole through the one order.
