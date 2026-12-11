# Shortfall reserve — design

**Status:** direction approved by the owner, 2026-11-15. Card #3641. Built before mainnet (amended 2026-11-19: the owner's rule that features touching the loan and vault paths are built now and audited in phases replaces "after the external audit and the mainnet deploy"). Each asset stays inactive until governance activates it (section 8), the round-close and payout passes ship disarmed, and the legal review of section 11 still comes before any activation. The fee split sends the reserve's part to the reserve's own contract from the first loan. The owner settled the fee split, the wording, the share, the round slice and the two-stage activation on 2026-11-15 (section 11); the fee levels that feed it are in `FeeLevelsDesign.md`.
**Related:** the treasury-seeded backstop (roles A and B, functional spec), `ForcedSaleSizingDesign.md` (sell to need, lender first), #3640 (missing-price fallback wait), #3629 (every loan payout goes through the position claim).

## 1. What this is, and what it is not

A reserve, filled from a fixed share of the fees the platform already collects, that pays **part of a lender's measured loss** on a small, defined set of close-outs, by published rules, automatically, while funds last.

It is **not insurance**. Nobody pays a premium for it, nothing is promised, no claim can be made or argued, and no person decides who is paid. The words insurance, insured, cover, guarantee and protected are never used for it, in the app, the docs, the site or the contracts (section 9). Whether a rule-based reserve of this kind raises a licensing question anywhere is on the private legal-review list and is answered before it is switched on.

## 2. Why a reserve fits this platform

Every loan here is between one lender's vault and one borrower's vault. There is no pool, so a loss is never shared: when a forced close recovers less than the principal, one lender carries all of it. Pooled lenders spread that loss across every depositor, or absorb it from pool reserves. A reserve is the only way a single-lender design can soften the same event without pooling anyone's funds.

## 3. How this is commonly handled elsewhere

Stated generically; no platform is named in the repository.

| Approach | Who pays for a loss | Decided how |
| --- | --- | --- |
| A share of interest accrues to protocol reserves | The reserves, if governance votes to use them | Discretionary vote |
| A surplus buffer from fees, then new governance tokens are sold | The buffer, then token holders | Automatic auction |
| Users stake assets as first-loss capital and are paid for the risk | The stakers, cut automatically when a measured deficit passes a threshold | Automatic, on-chain |
| Isolated markets with no reserve | That market's lenders, at once and in proportion | Automatic |
| A pool that buys liquidated collateral at a discount | Pool depositors, who receive the collateral | Automatic |
| An exchange fund fed by liquidation fees, then forced position reduction | The fund, then profitable traders | Automatic |
| A separate mutual that sells cover | Its members, after a member vote on each claim | Discretionary, legally wrapped |

What carries over: nobody sound promises payment; the automatic designs pay only what the chain itself can measure; reserves are fed from fees; and a payout rule that can be front-run or drained in one event is the usual failure. What does not carry over: paying users to stake first-loss capital (a return for taking risk, which the tokenomics rules exclude) and member-voted claims (discretion, and a legal wrapper).

## 4. What the reserve pays, and what it does not

### 4.1 Paid automatically (measured by the protocol itself)

1. **A forced sale that recovered less than the principal.** A health-factor liquidation, a time-based default or a periodic-interest sale that sold everything and still left principal unpaid.
2. **A priced in-kind fallback where the lender took all the collateral and it was worth less than the principal**, measured as the principal left unpaid at the lender's terminal claim.

In both, the measured loss is **principal only**: unpaid interest, late fees and the fallback charge are not counted.

### 4.2 Already handled another way

- **A liquidation that cannot sell** (no route, abnormal market) while the collateral is still worth the debt: the backstop's cash exit (role B) pays the lender in cash and warehouses the collateral. That is a liquidity service, not a loss, and it stays as it is.
- **A borrow request nobody fills:** the backstop's role A.

### 4.3 Not paid by rule, and why

| Event | Why not automatic |
| --- | --- |
| Missing-price fallback (lender takes all, #3640) | No price, so no measured loss. |
| NFT and unpriced collateral | Never priced; both parties consented to in-kind transfer. |
| The lending asset loses its peg | The loan was repaid in the asset agreed; there is no shortfall under its terms. |
| A token issuer freezes or blocks an address | Not a market loss; the held-in-vault route (#3396) already keeps the due intact. |
| A borrower liquidated at a poor price within the slippage floor | Bounded by the sale floor; no measured wrong. |
| A wrong price, a faulty facet, a platform-wide attack | Cannot be measured by a rule. See 4.4. |

### 4.4 Extraordinary distribution

For an event outside 4.1 (a platform fault or attack), governance may propose a distribution from the reserve. It waits the Timelock delay like any other treasury action, must name an on-chain-computable set of recipients and a proportional formula, and is published before it executes. It is never promised in advance, and the app never refers to it as something a user can rely on.

## 5. Eligibility for an automatic payout

All must hold; each is read from stored loan data, never supplied by a caller.

- The lending asset and the collateral asset were both in the platform's top class when the loan's term opened. The top class is the one the risk-access gate already uses: an asset of the quote basket (the wrapped native asset or a configured quote asset), or an asset whose effective liquidity tier, the lower of its measured depth tier and its keeper tier, is 3, the deepest. A basket asset is what depth is measured against, so it is not asked for a measured tier of its own. (Amended 2026-11-19; the first wording said only "the top liquidity tier", which read literally would have shut out the basket assets.) One flag records the result on the loan. It is written by the three steps that write a loan's start and term: origination on every route, the in-place extension and the obligation handover. A tier that cannot be read leaves the loan not eligible.
- The collateral's concentration at opening was normal: a loan opened at the Caution or the High level (`CollateralConcentrationFacet`, #3685) is not eligible.
- The loan had been open at least 7 days when the close-out began, counted from the loan's **opening time**: the moment the loan was first recorded. It is written once and nothing moves it afterwards: not an in-place extension, a handover to a new borrower, a takeover or sale of the lender's side, or a transfer of either position token. It is not the start the loan clock holds. That start is written again with each new term, so counting from it would leave a 7-day loan that renews every week never eligible, although its lender's money has been out the whole time (amended 2026-11-19). A refinance opens a new loan record with a new lender, and so a new opening time. The integrator's early-default window (#3682) already keeps such a time, for the loans an integrator brought; the build makes it one field on every loan, which both rules read.
- The loan opened at or above the minimum health factor (true of every loan today; stated so a later change cannot widen eligibility silently).
- The lender is not the backstop, and lender and borrower are not the same address.
- The loss is final: the forced sale has settled, or the fallback's lender has made the terminal claim within the round's finalisation window.

## 6. How a payout is computed and paid

Per lending asset, in weekly rounds.

1. **The round is fixed by the close-out event.** A loss belongs to the week in which its close-out happened: the forced sale's settlement, or the entry into the priced fallback. That time is already stored on the loan, cannot be chosen afterwards, and is the only thing that decides the round.
2. **Only a final loss is recorded.** A record is written once, when the loss can no longer change, and counts in its round's running total from that moment:
   - *Forced sale:* at the sale's settlement. The loan is closed and the unpaid principal is final. A sale that leaves the loan open (the periodic-interest sale, a partial liquidation) writes no record, because nothing is final yet: what it left unpaid shows in the principal at the loan's terminal close, where the one record is written. Unpaid interest is never recorded (amended 2026-11-19).
   - *Priced fallback:* at the lender's terminal claim, which every recovery route ends in (a cure, a retry sale, a full or partial internal match, proceeds held for the lender). The record is the principal actually left unpaid then, with collateral the lender received valued at the **higher** of its price in the fallback's stored entry snapshot and its price at the claim, so waiting for a dip in the price before claiming cannot enlarge the record. **When no trusted price can be read at the claim** (missing or distrusted, on either asset) the claim is never held up: the collateral is valued at the higher of the entry price and the pair's price at the most recent hour, within the last 24, in which both assets have an hourly price checkpoint, and with no such hour at the entry price alone. The entry-measured loss is therefore the most any record can be, and the record states which price was used (amended 2026-11-19). The entry price is stored when a fallback is entered with a price; one entered without a price stores none and never produces a record (4.3). A fallback that was cured or rescued in full never produces a record, and nothing has to be undone because nothing was recorded.
   - *A lender position that carried an advance* (`LenderCashOutDesign.md` section 6): the record counts the holder's own part only. Its base is the loan's unpaid principal less everything the advance was left unpaid, its principal and its interest together, and never below zero. By the one order of payment the lender side's receipts pay the advance's interest, then the advance, then the holder. Against a loan repaid in full, the advance therefore bore that much of the shortfall and the holder bore the rest, so the base is the holder's own loss and does not jump as the receipt falls. The advance itself stays outside the reserve. The record is still written once, at the first of the two moments above at which the loan has no open advance. In the usual forced sale the advance is closed earlier in the same settlement, so the record is written there. Where the lender side's proceeds are held, or a fallback is waiting on its retry, the advance is still open at the settlement: nothing is written then, an event says why, and the record is written at the holder's terminal claim, inside the close-out's own round and its finalisation window. An advance still open at that claim writes no record. A record is never rewritten or raised afterwards: if a booked final amount falls later, the holder takes the drop first, so the record is never above the holder's loss (added 2026-11-20).
   The record states the loan, the asset, the round and the eligible amount: `unpaid principal × share` (for a position that carried an advance, the holder's part of the unpaid principal, as above), where the share is **the round's share**: the asset's share setting in force when the round's week began (25% from activation, 50% once the reserve is stronger, section 8; governance-bounded 25 to 75%). Every record in a round therefore uses one share, whenever it was written, and a change to the setting applies only to rounds whose week starts after it executes. Activation follows the same rule: an asset's first round is the first week that starts after its activation executes, and a close-out in the activation week writes no record, with the reason stated by an event (amended 2026-11-19). A lender who delays the terminal claim past a change gains nothing, capped per loan and, through a running total, per lender-position holder per round, by per-asset caps. No caller can add a record.
3. **A bounded window to finalise.** A round stays open for records for 14 days after its week ends (bounded 7 to 30). A fallback whose lender has not made the terminal claim by then gets no record: the lender chose to keep waiting, and a closed round is never reopened. So a lender can neither pick a round nor join a later one; the only choice is to finalise in time or not.
4. **Close the round.** A round is closed by a transaction anyone may send once its finalisation window has ended (keeper-backed), and rounds close strictly in order. Closing is one fixed-cost step: it computes the budget as 10% (bounded 5 to 20%) of the asset's **uncommitted** balance, which is the reserve balance minus everything earmarked for earlier rounds not yet paid, earmarks the lesser of that budget and the round's eligible total, and stores the round's **payout ratio** (earmark divided by eligible total, at most one). Being first gains nothing, and one bad week cannot empty the reserve.
5. **Delay.** A round's payouts open 7 days after it closes. Until a record is paid the guardian may **cancel** it (its share of the earmark returns to the uncommitted balance, an event states the reason; other records' ratio is unchanged). The guardian can never add a record, raise an amount or name a payee.
6. **Pay, one record at a time.** After the delay anyone may pay any single record (keeper-backed, ships disarmed): `eligible amount × the round's ratio`, marked paid so it cannot be paid twice. No step ever loops over a round's records, so a round with any number of records stays payable. The payment goes to the address that made the loan's terminal lender claim, into its own vault as free balance, in the lending asset, from that asset's reserve balance only. The reserve never names the payee: it approves the Diamond for the exact amount and calls one Diamond entry that only the reserve may call; the Diamond finds the payee in its own record of the terminal claim and pulls the amount from the reserve straight into that vault, through the delivery every close-out uses, so nothing rests in the Diamond (amended 2026-11-19). For a forced sale whose lender has not yet claimed, the amount waits, earmarked, and is paid when they do. A flagged payee's amount is held for them under the existing close-out freeze rule, not redirected.

Each payout rounds down to the asset's smallest unit. A closed round keeps two counters, the records not yet paid or cancelled and the earmark not yet spent or released; when the last record is resolved, whatever earmark is left (rounding residue) returns to the uncommitted balance in that same step. No record's payout changes.

Because every closed round holds its own earmark, a late close or a late settlement changes nothing: no later round is sized against funds an earlier one was allotted, and rounds may be settled in any order. A cancelled record releases its part of the earmark back to the uncommitted balance. Conversions (section 8) and an extraordinary distribution (4.4) may spend the uncommitted balance only.

A shortfall is paid once, from one round. Nothing carries forward to a later round: an underpaid round stays underpaid, which is what makes the reserve impossible to drain by repetition.

## 7. Why this cannot be gamed

- **Lender and borrower acting together.** Two wallets can open a loan and let it fail, but the loss they share is real and the reserve returns at most half of it (the share), so the pair always ends worse off. They also cannot cause the loss: both assets are top tier, priced by the multi-source guard and sold to need on the open market.
- **Inflating a thin token.** Excluded by the tier rule on both assets, at origination.
- **Opening loans into a crash.** The 7-day age rule; and partial payment keeps the lender's own money at risk. A renewal with the same lender is not a new opening: the principal and the collateral are the ones already out, so the age runs on from the loan's opening time (section 5).
- **Racing or draining.** Proportional rounds, a fixed slice per round, no carry-forward.
- **Fabricated claims.** There are no claims. Records are written only by the settlement, from the figures it has just booked.
- **Buying a failing position to collect.** The buyer pays for the position and takes the loss; the reserve pays at most half of a loss the buyer really bears.
- **Insider discretion.** The guardian can only cancel; governance can only change bounded settings behind the delay, and a change never applies to a round already closed.
- **Careless lending because a reserve exists.** Partial payment, top-tier assets only, principal only, per-loan caps.

## 8. Funding and custody

> **Amended by #4226 (owner decision 2026-12-02).** The first three bullets below and the floor half rule describe the initiation fee as it was. Now the opening fee is counted per day (a first-period rate by the day up
> to a first period, then a yearly rate added by the day past it; defaults
> 0.2%, 30 days, 0.8%), and it is divided in fixed slices of the fee the
> borrower is charged (after the holder's discount and the invited
> reduction): the matcher 20% when a third party made the fill, a named
> integrator 20%, the inviter 10% during the referral period, and the
> remainder, never under half of the fee charged, half to the treasury and
> half to the reserve (the treasury's part bounded 25% to 75%). An invited
> borrower is charged 10% less (bounded 0 to 30%). Each slice is bounded 0
> to 30% and the three together at most 50%, checked by every setter; no
> slice depends on another, and a slice with no payee, refused or
> undelivered stays in the remainder. Nothing goes to a party to the loan
> or to a flagged wallet, so a direct accept pays no matcher slice. An
> extension's added fee carries no slices and is split like a remainder.
> The 0.1% principal floor on the opening fee, the part above it, the
> per-loan ceiling and the order of reduction are removed. The treasury's
> floor on the interest share is unchanged.
> So on the opening fee the reserve receives half of the remainder (by default), at least a quarter of the fee charged with every payee present, and half the whole fee with none; the treasury's part rounds up. The added fee of an extension is split the same way, so a term reached in one step or in several gives the treasury and the reserve the same totals. The interest share keeps its floor and the half rule as written.

- **Source (owner decision 2026-11-15): the treasury keeps its floor first, and the reserve receives only what arrives above it.** Two fees feed the reserve: the loan initiation fee and the treasury share of interest. Each has a treasury floor: 0.1% of the loan's principal for the initiation fee, and 1% of the interest for the interest share. When a fee is collected, the treasury receives the amount up to the floor and the reserve receives the rest, in the asset it was paid in. A fee discount therefore comes out of the reserve's part first and never out of the treasury's floor; a fee that arrives at or below the floor sends nothing to the reserve. The floors are what the platform needs to operate, so they do not shrink as discounts grow. The initiation fee's floor is taken **once per loan, at acceptance**. The added fee an extension pays (`FeeLevelsDesign.md`) carries no floor and goes to the reserve whole, so the amounts the treasury and the reserve receive from a loan do not depend on whether its term was reached in one step or in many. Every other fee goes to the treasury whole.
- **What comes out of the above-floor part before the reserve (added 2026-11-17).** On the initiation fee only, the above-floor part first carries the matcher's share, a registered integrator's share and, for a referred new user, their cut and the inviter's share (`IntegratorFeeShareDesign.md`, `ReferralFeeShareDesign.md`). One per-loan ceiling keeps these together to a set part of the above-floor amount (default 60%, bounded 40 to 70%), so the reserve receives at least the remainder on every loan, and the treasury's floor is never touched. The interest share carries none of them.
- With the fee levels in `FeeLevelsDesign.md` (an initiation fee that starts at 0.2% and grows to 1% for each year of term, and 10% of interest, as raised on 2026-11-17) and the largest holding discount of 24%, the reserve receives between about a third of a fee (a discounted initiation fee on a loan of up to 30 days) and about nine tenths (the interest share, and the initiation fee from one year), before the amounts of the bullet above. Where a loan carries them at the ceiling, the reserve's part of that loan's initiation fee is the remaining 40% of its above-floor amount by default.
- The floors are bounded settings; a change waits the Timelock delay and never touches fees already collected. **A floor may never exceed half of the rate it is taken from** (settled 2026-11-17): the initiation floor is at most half the initiation fee's base rate, and the interest floor at most half the interest share. The rule is checked when a floor is set and when either rate is set, so the settings can never be moved to leave the reserve less than half of an undiscounted fee on a new loan of any length. **The same limit is applied again when a fee is collected**, because a loan keeps the interest share it opened with: the treasury's floor part of an interest fee is the lesser of the floor in force and half of the share that loan was opened with, before any discount. So a loan opened at a low interest share is not closed out of the reserve when the share and the floor are later raised together. The initiation fee needs no second check: it is charged once, at acceptance, under the settings in force at that moment. Outer limits are 0.2% of principal and 5% of interest. At the defaults the initiation floor (0.1%) sits exactly at half the base rate (0.2%), so it can rise only after the base rate does. A floor rounds up to the asset's smallest unit and never takes more than the fee that arrived.
- **A rental funds nothing here (settled 2026-11-17).** The platform's share of an NFT rental fee is one of the "other fees" and goes to the treasury whole. A rental pays no interest and no initiation fee, and the reserve never pays on a rental, so a rental does not fund it.
- **One place.** The split happens once, inside the fee host, so every fee path inherits it and none can skip it. Events state the amount to treasury and the amount to reserve. Each part is sent where it belongs when the fee is collected: the treasury's part to the treasury first, the reserve's part to the reserve's contract, as a plain token transfer that runs no reserve code, so the reserve can never hold up a fee or a close-out. A fee paid from a vault uses an outflow class of its own, whose payee is the reserve the vault's own code names. The reserve reads its own token balance; nothing has to notify it (amended 2026-11-19).
- **Custody.** The reserve is its own contract with its own vault, holding treasury-origin funds only, never user deposits and never inside the Diamond. It is upgradeable and owned by the Timelock directly, not by the Diamond, so no facet can upgrade it or move its funds: the Diamond can only write a record and deliver a payout the reserve itself started. Its address is fixed in the vault code, beside the treasury's, and read from nowhere else, so there is no second copy that could disagree: a deployment refuses vault code that names no reserve, or a different reserve than the code it replaces, and every deployment has one from its first loan; the interim in which the treasury held the reserve's part, and the count kept for it, are removed (amended 2026-11-19). The guardian may pause payouts and cancel a record, nothing else. Per-asset balances; a shortfall in an asset is paid only from that asset's balance, so no price is needed to pay.
- **Conversions.** Moving reserve funds between assets uses the existing treasury conversion route behind the Timelock delay.
- **Activation in two stages (owner decision 2026-11-15).** Records start to be written for an asset once governance activates it, which requires the asset's reserve to be at least 2% of that asset's open principal at the moment the change executes (bounded 1 to 10%). From then the share is 25%. The share setting may be raised above 25%, up to 50%, only by a delayed change that finds the reserve at 5% or more of open principal when it executes (bounded 3 to 15%). Both checks are made on-chain by the setting change itself; no round reads a live ratio, and a round's share is the setting from the start of its week (section 6), so nothing a user does around a round's close or a claim can move the share. A reserve that later falls below a level keeps its setting: weekly proportional rounds already limit what a weaker reserve pays. The owner's first figure, half of active loans, cannot be reached from fees: the reserve earns very roughly 1.6% to 2.1% of open principal a year at the fee levels as raised on 2026-11-17 (0.8% to 1.6% at the first levels), so 2% takes about a year at a steady size and 5% about two and a half to three, longer while lending grows and where discounts apply. Those figures are before matcher, integrator and referral amounts, which lower the initiation fee's contribution on the loans that carry them.
- **No return is paid on reserve funds to anyone,** and the reserve is not tied to the platform token.
- **Transparency.** Views report, per asset: balance, open principal, the current round's recorded shortfalls and budget, and every past round's totals. The app shows them on a public page.

## 9. Wording rules (part of the release gate)

- Name: "shortfall reserve" (app label may be "Reserve"). Never insurance, insured, cover, coverage, guarantee, protected, safe or risk-free.
- Describe it as: a reserve funded from platform fees that pays part of some measured lender losses on top-tier assets, by published rules, while funds last; no payment is promised.
- Never shown as a benefit when a user decides to lend: not on the lend form, not on an offer, not beside a rate. It appears on its own page, in the risk disclosure (as a statement that nothing is promised) and on a closed loan that has a record.
- **Nothing is sent to a lender before the reserve has paid (owner decision 2026-11-19).** No alert, no message and no amount. A record's eligible amount can still be scaled down by the round's ratio or cancelled, so stating it early reads as a promise.
- Before payment, a closed loan's page shows only what is certain: the shortfall the close-out measured, that a reserve record exists for it, its round, and the date that round settles. It shows no eligible amount and no expected payout.
- After payment, the lender is told once, and the loan's page shows: the amount received, the asset, the round, the round's total recorded shortfall, the amount the round paid in all, and the ratio applied to every record in it. A record that was cancelled or paid nothing says so, with the reason the event states.
- The reserve's rules and its balances stay on its public page at all times (section 8). The fees that fund it are visible on chain, and saying where they go is not a promise to pay.

## 10. Contract and off-chain changes

| Where | Change |
| --- | --- |
| Treasury fee host | Send the reserve's part to the reserve at collection, on every leg; events. The per-asset count of what the treasury held for a reserve is removed. |
| Vault outflow policy | A class for a fee's reserve part, payee fixed in the vault code. |
| Reserve contract (new, outside the Diamond) | Per-asset balances, rounds, records, settle, guardian cancel, bounded settings behind the delay, views. |
| Reserve host facet (new) | The one shared step that writes a record, self-called by the forced-sale booking and the terminal claim, and the delivery of a payout, callable by the reserve only. A refusal by the reserve never holds up a close-out and is stated by an event; a call that ran short of gas reverts instead, so a caller's gas limit cannot drop a record. |
| Forced-sale settlement | Write the final shortfall record through the one shared step, when eligible. |
| Lender-side advance record | Read by the one shared step: whether an advance is open, and what a closed one was left unpaid. Nothing is written there by the reserve. |
| Terminal lender claim | For a priced fallback, write the final record through the same shared step if the entry round is still open; for any record, name the payee. |
| Loan record | One flag: both assets in the top class when the term opened (section 5). The loan's opening time, written once at origination and moved by nothing (section 5); the integrator's early-default window reads it too, in place of its own copy. Also the wallet that made the terminal lender claim, and a priced fallback's entry price. |
| Vault code | The reserve's address, fixed beside the treasury's; the Diamond reads it through the current vault code. No registry entry. |
| Keeper | Round settlement pass, disarmed; ops alert on a cancelled record and on a round paid in proportion. |
| Indexer and app | Reserve page, record state on closed loans, wording per section 9. |
| Permissionless-steps ledger | Rows for closing a round and for paying a record. |

Tests: eligibility each way; a 7-day loan renewed in place four times and closed out two days after its last renewal is eligible by age, and a loan closed out six days after it was first opened is not, whatever happened to it in between; principal-only measurement; share, caps and proportional rounds; no carry-forward; a lender who delays their claim stays in the round of the close-out and gains nothing; a round with thousands of records closes in one fixed-cost step and every record is payable singly, once; a fallback cured or fully rescued before its round closes leaves no record and does not dilute the round; a retry sale or a partial internal match is reflected in the amount recorded at the terminal claim; a fallback claimed at a price below its entry snapshot is recorded at the entry price; a fallback claimed after its round's window gets no record and cannot enter a later round; many rounds closed late and settled out of order each pay out of their own earmark, never more, with the rounding residue released when the round's last record is resolved and the earmarks never exceed the balance; a conversion or extraordinary distribution cannot touch earmarked funds; delay and guardian cancel (the record's earmark share is released, other records' ratio unchanged); a flagged payee is held; the fee split on every fee path; no record can be written by a caller; settings changes do not reach a closed round; a share raised during a round's week or its finalisation window leaves every record of that round on the earlier share, whenever the lender claims; a pair acting together always nets a loss; reserve never pays an asset from another asset's balance; a position that carried an advance: the record's base with the lender side's receipt above, at and below the advance's interest, never below zero; the record deferred to the terminal claim when the lender side's proceeds are held or a fallback awaits its retry, with the event; no record while an advance is still open at the claim; a holder with nothing left to receive still makes the terminal claim; no step raises or rewrites a record after it is written.

## 11. Owner decisions

Settled 2026-11-15:

- **How discounts meet the split:** the reserve receives only the part of a fee above the treasury floor (section 8). The alternative, half of each fee as received, was rejected because it could cut the treasury below what operations need.
- **Wording:** "reserve" only, nothing promised (section 9). Describing it as a fund for future development was considered and rejected: the reserve's rules pay lender shortfalls, and a description that says otherwise is a misstatement about funds. Until the payout contract exists, the collected amount is described as a protocol reserve set aside from fees, which is all it is.
- **Share and round slice:** a 50% share and 10% of the reserve per round.
- **Eligibility:** top-tier assets on both sides only (section 5).
- **Activation:** two stages (section 8): a 25% share from 2% of open principal, 50% from 5%. A single switch at 2% (the full share on a thin reserve) and a single switch at 5% (nothing paid for years) were the alternatives.

Still open:

1. **Legal review** of the reserve and its wording before activation (private list).

## 12. Alternatives considered

1. **Sell insurance or promise cover.** Rejected: a regulated activity in most places, against the near-zero legal posture.
2. **Users stake first-loss capital and earn for it.** Rejected: a return for taking risk, which the token and rewards rules exclude.
3. **Governance decides each payout.** Rejected for ordinary losses: discretion invites lobbying, insiders and delay. Kept only as the extraordinary route in 4.4.
4. **Pay shortfalls in full.** Rejected: removes the lender's own risk and makes two-wallet schemes break even.
5. **First come, first served.** Rejected: a race, and one event drains the reserve.
6. **One reserve in one asset, paid by price.** Rejected: adds a price dependency and a conversion at the worst moment.
7. **Grow the backstop instead.** The backstop buys positions at fair value and is refused below it by design; paying a real loss is a different rule and gets its own contract, so the backstop's "never below par" guard stays simple.
8. **Leave it to outside cover providers.** Users may always buy that themselves; it needs nothing from the platform and does not replace a reserve for the single-lender loss in section 2.
9. **Count a loan's age from the start of its current term.** Rejected (2026-11-19): an in-place extension writes that start again, so a short loan that renews would never reach 7 days, and the loans the instant market is built on would be shut out. The age is counted from an opening time that is written once.
10. **For a position that carried an advance, record something other than the holder's part, or write it at another moment.** Rejected (2026-11-20), each for its own reason. Subtracting only the advance's unpaid principal over-records when the receipt is below the advance's interest. A cash basis reads receipts, where every other record reads the loan's unpaid principal. Rewriting or topping up a record after a later fall would be a step that raises a record, and no step may. Always writing at the terminal claim puts a deadline on a claim that is often of nothing. An estimated shortfall at the settlement records a figure that is not final. Writing no record on any loan that carried an advance drops the holder's real loss. Paying the reserve's amount through the advance's order of payment would put the advance inside the reserve.
