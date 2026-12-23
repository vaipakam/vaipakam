# The lender kit: lending at size without a manager

**Status:** design for the builders. The owner approved the proposal on 2026-11-30. Design first, no code yet. Parts 1 to 3 change no contract. Part 4 is one contract item for the second wave.
**Related:** `LendingBalanceDesign.md` (one lending balance, #3811), `InstantMarketDesign.md` (slots, consents, takeover), `DefaultPathsDesign.md` (the Lend form's pre-selected choices), `TermAverageAndLinkGuardsDesign.md`, `RateReferenceDesign.md`, `KeeperApprovalsReviewDesign.md`, `ProjectKitDesign.md` (the same shape for token projects).
**Base:** read on main at `369e6ae7fd`. Section 5 items 1, 3, 5 and 9, section 9.3 and the rows added to sections 12 to 16 were added on 2026-12-13, read on main at `0a7940b1bb`; the owner approved them that day.

## 1. Why

A lender who brings a large amount reads the platform through the habits of other lending products: one place to put money, one rate, money back at any moment. Vaipakam works differently, and a lender who expects the other shape either misreads what they hold or gives up at the eighth transaction of setup. The platform already has every part such a lender needs. What is missing is one page that states the parts as facts, one screen that sets them up in one confirmation, and one statement of what each loan paid. The statement serves every user, borrowers as well as lenders.

The owner's ruling on the shape: no managed vault for seed lenders, no allocator, and not documentation alone.

## 2. What the scout found

**Slots**

- A lender's standing instruction is a slot, keyed by owner, lending asset, collateral asset and a slot number. A pair has up to 8 slots (`MAX_INTENT_SLOTS`). Each slot has its own largest exposure, lowest rate, loan-to-value limit, longest term, smallest fill, optional lend-until time, interest mode and optional market link (`LibVaipakam.LenderIntent`).
- `LenderIntentFacet.setLenderIntent` sets one slot. It asks the opening rule (network open, Terms current), the flagged-wallet screen and the protected-account rule. New terms wait the minimum terms age before a fill.
- On main today each slot is funded separately (`fundLenderIntent`). The November batch replaces that with one lending balance per lender and lending asset, in the lender's own vault under one lien (#3811). A slot then holds terms and no money. A lender may have at most 16 active slots on one lending asset, closing on at most 4 different days.
- A slot is filled only when a borrower's request fits its limits. A matching service fills it, or a borrower's own instant borrow does where the owner gave that consent.

**The price check on slots**

- An offer's price-move guard (#3358) has two parts: the rate has not moved past the maker's limit since the guard was set, and the pair is calm against the last two hourly checkpoints.
- A slot carries the second part, on by default: `LibIntentFill.admitFill` self-calls `OfferPriceGuardFacet.requireIntentPairCalm`, on every route that draws a slot (a match, an instant borrow, a takeover). A fill is refused while the pair has moved past the calm bound, while a checkpoint is missing, or while a price cannot be read. Only the owner can switch it off (`setIntentCalmCheck`), and cancelling the slot switches it back on.
- A slot does not carry the first part, and does not need it: a slot states a loan-to-value limit, which is measured at the fill's own prices, where an offer states fixed amounts.

**The roll and the keeper's permission**

- `rollIntentLoan` returns a cleanly repaid loan's money to the lender's slot (to the lending balance after #3811). The owner may call it, or a keeper the owner approved for the roll action alone (`KEEPER_ACTION_AUTO_ROLL`).
- That action can do one thing: put the lender's own repaid money back behind the lender's own instruction, in the lender's own vault. It cannot withdraw, cannot change a slot's terms, cannot move money to anyone, and cannot lend outside the slot's limits. It is refused for a loan that was sold, for a loan that did not end by a clean repayment, on a closing network, and where the platform token is the lending asset.

**Leaving early**

- A sale of the lender position: listed (`createLoanSaleOffer`) or direct into a standing lender offer (`sellLoanViaBuyOffer`). The one verdict for whether a sale is open is `SaleExitVerdictFacet.saleExitVerdict`.
- A takeover at face value (`InstantTakeoverFacet.takeoverInstant`): an instant-market loan with interest by time moves to another lender's slot that gave the takeover consent and admits the loan as if it were opened now. The incoming lender pays exactly the principal outstanding. The outgoing lender's earned interest becomes a seller claim.
- Neither is a promise. Each needs another lender who is ready on those terms.

**One confirmation**

- `MulticallFacet.multicall` runs up to 30 steps in one transaction and keeps the signer as the caller of every step. With `allowFailure` false every step lands or none does. The app already sets up one slot this way (`shared/autolend/autoLend.ts`, `shared/tx/batch.ts`), with the instant-market consents and the keeper's roll action as further steps of the same batch (`shared/autolend/preset.ts`).

**Facts the index already has**

- The rate curve by term and its history (`shared/rates/curve.ts`), stated as "not enough loans" where the sample is thin.
- A slot's own past (`GET /loans/slot-history`): the share of a period its money was out on loans, and the range of rates comparable loans were agreed at.
- Every event of the Diamond with its decoded values, block time and transaction (`chain_event_log`), and the loan rows.
- There is no aggregate yet for "slots like this one" across lenders, and no per-loan statement.

**The site**

- The site publishes Markdown copies of its documents and an index for AI tools (`apps/www/scripts/generate-llms.mjs`). Live figures on a page come from the index's published configuration through one shared rule (`liveValueMarkdown.ts`).
- The site's word check and claim ledger (#3886) are carded and not on main yet.

## 3. Rules that bind every part

1. **No manager.** Nothing here gathers lenders' money, lends on a lender's behalf by a rule the lender did not set, or splits an amount for the lender. Each lender's money stays in that lender's own vault until a loan of theirs takes it.
2. **Facts, never guidance.** A figure shown beside a field is a record of past loans with its period and its sample. The screen never suggests a split, a rate, a limit or a collateral, and never orders collaterals by merit.
3. **No promise of exit or return.** A page never says money can be had back at any moment once lent, and never states a rate a lender will earn.
4. **Words.** The instant market is never called a "pool". Adding money to the lending balance is never called a "deposit". No exit is described as "on demand". The site wording rules and the rewards wording rules apply as everywhere.
5. **The same guards for every lender.** Size gives no power an ordinary lender lacks. Every step is the lender's own call through the existing entries.
6. **Unknowns are stated.** A missing figure reads as unavailable with its reason, never as zero.

# Part I. Functional design

## 4. The page: "Lending at size"

A public page on the site, in the documents' own format, with these sections in this order.

1. **Where the money is.** One lending balance per asset, in the lender's own vault. Only the lender's own slots may lend it. Money not lent can be withdrawn by the owner at any time, subject to the account's own protection settings.
2. **A slot per collateral.** For each collateral the lender accepts: the largest exposure, the loan-to-value limit, the longest term and the lowest rate. Slots of one lender do not reserve parts of the balance against each other; the first borrower whose request fits is served.
3. **What fills a slot.** A borrower's request that fits, never a rate the platform sets. The calm-price check and what it refuses. The wait after new terms.
4. **When a loan is repaid.** The money returns to the lender's vault. The roll puts it back behind the lender's instruction. Who may run the roll, and the exact list of what that permission can and cannot do (section 2).
5. **Leaving before the due date.** The sale and the takeover at face value, each with what it needs: another lender who is ready. What happens where none is: the loan runs to its due date.
6. **What can go wrong.** A late repayment, a default and its sale, a sale that fails and leaves collateral for the lender, a paused network, a price that cannot be read. One line each, with a link to the user guide's section.
7. **Fees.** The opening fee and the yield fee, read from the published configuration.
8. **What is live on each network.** A table read from the index's published configuration for each network: Auto-lend fills, the instant market, takeover, the roll's keeper pass. A row the index cannot read says so.

Each claim on the page has a row in the claim ledger (#3886). A section whose row is waiting is not published: on the day this is written, sections 1 and 2 wait for #3811 to reach a network.

**The machine-readable copy.** One JSON file published beside the page, built from the same source as the page by the site's generator: an ordered list of the page's statements, each with an id, the plain sentence, the feature it rests on and its claim ledger state, plus the live table of section 8 with the block of its reading. The site's AI index (`llms.txt`) lists it. A statement whose ledger row is waiting is left out of the file as it is left out of the page.

## 5. The screen: "Set up lending"

Reached from the Lend page, beside the single-pair Auto-lend form, which stays as it is.

1. **Pick the lending asset and the balance to reach.** The screen states the lending balance as a difference, in three figures: what the balance holds now, what this setup adds, and the balance after. For example: "You have 6,000. Adding 4,000 to reach 10,000." The lender types either the amount to add or the balance to reach, and the screen shows the other. Free balance already in the vault is taken first, as #3811 specifies, and the rest comes from the wallet; the screen names both parts. Money already out on loans that this wallet's slots on the asset made is shown on its own line, "Lent now", and is never counted in the balance or in the figure to reach. A balance to reach at or below the balance now adds nothing, says so, and sends no addition step (9.1); the slots are still set. Taking money out is the lending balance's own Withdraw, never a step of this screen.
2. **One row per collateral.** The lender adds a collateral and types four figures: largest exposure, loan-to-value limit, longest term, lowest rate. Under Advanced: smallest fill, lend-until date, the instant-market consents, the calm-price check. No row is pre-filled with an amount, and no "split evenly" control exists. The pre-selected switches are the ones `DefaultPathsDesign.md` already sets for a single slot.
3. **A route check on each row.** As soon as a collateral is chosen, the row states which ways of lending the pair can use on this network, each as yes or no with its reason, read from the chain (section 9.3):
   - **Auto-lend:** whether the slot can be set, and whether a slot on the pair could fill now. A refusal is named in words, for example that the platform reads no price for the collateral, or that the smallest fill is below the network's floor.
   - **The instant market:** whether the market is on here, and whether it serves the pair. It serves only pairs whose two assets are both blue-chip as the chain reads it.
   Beside the answers, the asset facts that explain them (price status, tier, the asset's own pause, access category), shown through the shared facts library and panel of #3881, so this screen and the check page cannot differ. The check states facts about the pair and never rates the asset. A route the row says no to offers no control: an instant-market consent on a pair the market does not serve is shown off with its reason and sends no step, because the protocol would refuse it and the whole setup would not land. A row whose slot cannot be set cannot be confirmed, and says why.
4. **Facts beside each field**, each with its period and sample:
   - beside the rate: the range and the half-amount rate of loans on that pair at that term over the last period, from the rate curve;
   - beside the term and the rate together: the share of the last 30 days that slots on that pair, in the same band of rates and the same band of longest terms as the typed row, were lent (section 9.2);
   - beside the loan-to-value limit: the network's cap for that collateral's tier now, read from the chain.
   A thin sample reads "too few loans to compare". No field shows a suggested value.
5. **How the rows share the balance.** Once there are two or more rows, one plain line under them, built from the lender's own figures: "If 7,000 is lent against [first collateral] first, up to 3,000 remains for [second collateral]. A pair's largest exposure limits what it can lend; it does not reserve money for it." The first figure is the lesser of the room the first row has left (its largest exposure less what its slot already has out on loans, where it changes an existing slot) and the balance after; the second is what is left of the balance after. Where nothing is left, the line says nothing remains for the second until money comes back. The line takes the rows in the order typed and says "if": it states the rule of `LendingBalanceDesign.md` 3.1, not the order in which borrowers will come.
6. **Re-lend repayments for me.** One switch for the keeper's roll action, with the list of what it can and cannot do under it. The rules of `preset.ts` apply unchanged, including the confirmation where the wallet had switched keeper access off.
7. **The review.** Every step of the batch in order, in words: the addition to the balance, each slot with its four figures, each consent, the keeper's action. The wait before the first fill. The balance as a difference (now, added, after), with "Lent now" on its own line, the sum of the largest exposures beside the balance after, and the line of item 5. Refusals found by the dry run are shown per row, by name.
8. **One setup confirmation.** Every step of the setup lands or none does. Where the amount taken from the wallet is more than the token allowance the wallet already gave, a token approval for exactly that amount comes first, as its own wallet confirmation (two for a token that needs its allowance reset to zero first). The review counts the confirmations before the first is asked for, so "one confirmation" is only ever said of the setup itself.
9. **After setup: one card per lending asset.** The card heads with the lending balance and "Lent now", with Add and Withdraw. Under it, one row per pair the lender has a slot on, or had one on while its loans are still open:
   - **Lent:** the principal the pair's slots have out on open loans.
   - **Can lend now:** the most the pair's slots that may fill now could lend from the balance, each fill at least its slot's smallest fill (9.3), with the largest single loan beside it. Labelled as shared with the lender's other pairs, and never added up across pairs.
   - **Why it cannot fill:** when "can lend now" is zero, or a slot of the pair is held back, the first reason that applies, in the order of section 9.3, each from its read. Where none applies, the row says: "Waiting for a borrower's request that fits these terms. Each fill is checked again when it happens." The screen never says that nothing stops a fill, because its reasons are the ones it can read, not every check a fill passes.
   - **Stop new fills:** one confirmation that switches off every active slot of the pair. Before it is asked for, the screen states: loans already open on this pair continue to their due date on their own terms; what they repay is held in your vault for your lender position, as on any loan, and is yours to use once you claim it; these slots no longer lend it again; the lending balance stays and serves your other pairs; the slots' terms and consents end with them, and setting the pair again starts new terms with the usual wait. The control is open whenever the wallet can send a transaction, including while the platform is paused.
   The per-slot Manage view the app already has stays one tap away from each pair row.

A row whose pair already has a slot from this wallet opens as a change of that slot, and the review says the change replaces its terms and clears its instant-market consents, as the protocol does.

## 6. The activity statement

Widened on 2026-11-30 at the owner's request: a statement for every user, lender or borrower, with a CSV download in the app as its main route.

**One row per money event** of the wallet, in a period in UTC, on one network:

| Kind of row | Direction for the wallet |
| --- | --- |
| Principal lent | out |
| Principal returned to the lender | in |
| Principal received by the borrower | in |
| Principal repaid by the borrower | out |
| Interest received (each payment, with the treasury's share as the row's fee) | in |
| Interest paid | out |
| Late fee received or paid | in or out |
| Opening fee paid | out |
| Proceeds of a liquidation or a default received by the lender, or collateral received instead | in, with the loan's asset as counter-asset where collateral came in its place |
| Collateral sold or handed over on the borrower's side, and any extra returned | out, and in |
| A sale or takeover of a lender position: the price paid or received, and a seller's earned interest when it is paid | out or in |
| A reward that landed in the vault | in |

**Columns**, chosen so common accounting tools import the file without rework: date and time (UTC), network, kind, direction, asset, amount, counter-asset, counter-amount, fee, fee asset, value in the unit of account, the unit, loan, the wallet's side of the loan (lender or borrower), transaction hash, place in the block, and a link to the transaction. Amounts are in the asset's own units as decimals. The kind is a plain description of the event and nothing more.

**The value column.** Each row carries the amount's value in the platform's unit of account at the block of the event, where the price guard gave a price for the asset at that block. Where it gave none, the cell is empty and a reason column says why (no price for this asset, price not trusted at that block, not recorded for events before this build). It is never estimated and never filled from a later price.

**Interest that is re-lent** is shown as received on the day it was repaid. The roll moves nothing in or out of the wallet's holdings, so it is not a row.

**Moves between the wallet and its own vault** are not rows: nothing changed hands.

**Filters:** the period, the asset, the loan. The app's view shows the rows and totals per asset and direction, and offers the CSV and a JSON copy of the same rows.

**A per-loan view** groups the same rows by loan under the loan's terms and dates (opened, due, ended and how). It adds, as of the period's end and rebuilt from events up to that moment, amounts earned and not yet paid. It never reads those from the chain on the day of the download, so one period gives one statement whenever it is asked for. A period that ends today may add the chain's reading now as a separately marked line with its block.

**Which rows appear.** Every money event whose payer or recipient is the wallet, by what the event names, never by who held a position token at the time. A wallet that sold a loan before the period and was paid its earned interest inside it sees that payment.

**Words.** The feature is the "statement" or the "activity export". No row, column or page calls an amount income, gain or loss, names a country, or says how a row is treated for any filing. The statement classifies nothing.

**Unknowns.** Where a row cannot be built (an event the index cannot decode, a gap in its record for the period), the statement says which events are missing and why, and the totals are marked as not covering them.

**Who can read it.** The first cut is an app read for the connected wallet, with the downloads as the way the rows leave the app. The read is not part of the public data feed, and no route lists, ranks or searches addresses. Naming the same rows a public read by address is a later step, taken only by a design that names it, when outside tools ask for it.

## 7. Second wave: a lowest rate that rises with the term

**Today.** A slot has one lowest rate for every term up to its longest. A lender who wants more for a longer loan sets several slots on the pair, each with its own longest term and floor. That works, as steps, and it spends slots: three steps on five collaterals is 15 of the 16 a lender may have on one asset.

**The item.** A slot states two floors: the floor for loans of 30 days or less, and the floor at its longest term. Between them the floor is a straight line in the term:

- term of 30 days or less: the short floor;
- term equal to the longest term: the long floor;
- between: short floor + (long floor − short floor) × (term − 30) / (longest term − 30), rounded up to a whole basis point.

Rules:

1. The long floor is never below the short floor.
2. A slot whose longest term is 30 days or less has no long floor.
3. A slot with no long floor behaves as today.
4. With a market link, the slot's floor at a term is the higher of this figure and the linked rate at that term, as today.
5. The acknowledgement for a rate far from the average is asked for each floor.
6. An instant-market loan has a base term of 7 or 30 days, so it reads the short floor. A renewal reads the floor at the renewed term. A takeover reads the floor at the term the admission uses.

# Part II. Technical design

## 8. The page and its machine copy (site)

- Content: one Markdown document under the site's content folder, English first; other languages follow the site's translation rule.
- The network table is rendered through the shared live-value rule, from the index's `GET /config/{chainId}`. The builder lists which published fields answer each row and raises any row the configuration cannot answer (section 13).
- `generate-llms.mjs` gains the JSON output and its line in the index. The page and the file are built from one statements source, so they cannot disagree.
- The claim ledger rows and the word-check entries for this page land with #3886 or in the same change. The page is not published before those checks exist.

## 9. The screen and its facts (app and index)

### 9.1 The batch

In order, every step with `allowFailure` false:

1. the keeper steps (`presetSteps`), where the switch is on;
2. one addition to the lending balance (#3811's entry), only where the amount to add is above zero: `addLendingBalance` refuses zero, so a lender whose balance already reaches the figure sets slots with no addition step;
3. per row: `setLenderIntent`, then `setInstantSlot` where a consent is on, then `setIntentCalmCheck` wherever the chosen state differs from the state recorded on the chain for that slot, in either direction. Setting a slot's terms again keeps its recorded calm-check state (only cancelling resets it), so a row for an existing slot whose check is off sends the step that switches it on unless the owner chose off again in this screen. The review states the check's state for every row.

**The token approval is outside the batch.** The batch entry calls only the Diamond, so it cannot carry the wallet's approval of the token. The screen uses the approval flow the single-pair setup already has (`approvalFlow` in `AutoLendSetup.tsx`): read the allowance, approve exactly the part of the addition that comes from the wallet, simulate and send the batch, and if the batch is stopped or fails, put the allowance back to what it was. Nothing is approved where the vault's free balance covers the addition or the allowance already does. The dry run of the batch before any approval is made with the allowance stated as an override, so a first-time lender's rows are checked before they sign anything.

The batch has at most 30 steps. With two keeper steps and one addition, 13 rows fit when each carries a consent step and 27 when none does; the screen counts steps and refuses a row that would not fit, saying why. The lender limit of 16 slots per asset and 4 closing days is checked before signing, from the chain. The dry run is the whole batch, simulated as the signer.

The screen is built on the lending balance. On a network that still funds per slot it is not offered, and the single-pair form remains.

The builder measures the gas of a full batch on a fork and reports it before the screen ships; if 13 rows with consents do not fit a block comfortably, the row limit is lowered and stated.

**Stop new fills** is its own batch: one `cancelLenderIntent` per active slot of the pair, every step with `allowFailure` false. Neither the batch entry nor `cancelLenderIntent` is held by the platform's pause. Nothing else is in that batch.

### 9.2 The "slots like this one" fact

*Changed on 2026-12-23, before the build. The first text compared the typed row with every slot at or below its floor and left the asking wallet's own slots out. Two such answers can be subtracted from each other, which shows one lender's figure. The fact stays; the questions that can be asked are now fixed.*

A new read on the index: for a pair, over the last 30 days up to 00:00 UTC.

**Fixed groups.** Each slot belongs to one group only: its pair, its band of lowest rates and its band of longest terms. The edges of the bands are set in the code. At the start a rate band is 2 percentage points wide, and the term bands end at 30, 90, 180 and 365 days, with one for longer terms. The screen sends the typed rate and term, and the answer names the band it is about. Groups never overlap, and no route gives a total across them. New edges start only after a full period without an answer.

**The answer.** The share of the period that the group's money was lent, weighted by money and time and rounded to the nearest 5 percentage points; the number of slots and of lenders as "5 or more", "10 or more" or "25 or more"; the period; and the basis.

- **All lenders are counted, the reader's own slots too.** The question carries no wallet, so the answer is the same for everybody, and the screen says so.
- **A lender is a managing wallet.** Accounts that one wallet manages count as one lender.
- **The weight is a slot's money: what it has out on loans, plus what it could still lend** by the contract's own rule. It is not the slot's largest exposure. The share is the part of that money that was out on loans, so a slot that was fully lent counts in full. What is out belongs to its own slot. What waits is one balance behind all slots of a lender, so a group counts that balance once at any moment, however many of the lender's slots are in it.
- **Left out, and said so:** slots linked to the market rate, and baskets.

**When it is not shown.** Fewer than 5 slots or 5 lenders in the group, or one lender with more than half of its weight (the same weight as above). Both have one refusal with one text: "Not shown: too few lenders in this range, or one of them has most of the money." It is true in both cases and does not say which one it was. A technical reason, such as a record that can't be read, keeps its own name.

**One answer a day.** The day's answer is stored and served again as it was, also after the index is rebuilt. Neither the typed rate and term nor the asker's address is logged.

What stays possible: the answers of two days can differ because one lender came or went. The rounding and the rule on one large lender leave at most a rough hint, and every slot's own record is a public chain fact in any case.

### 9.3 The figures and checks of section 5

Every figure is read at one block and shown with it. One that cannot be read says "not known now" with its reason, never zero.

| Figure or check | Read |
| --- | --- |
| Balance now | `LendingBalanceFacet.getLendingBalance(owner, asset)` |
| The part of the addition taken from the vault | the free-balance read the single-pair setup already uses; the rest is the wallet's part that 9.1's approval covers |
| Lent now, per asset and per pair | each slot's live principal: `getOwnerAssetSlots(owner, asset)` for active slots, and `getLenderIntentLivePrincipal` for a switched-off slot that the index's slot rows show still has loans open |
| Can lend now, per pair | from `getOwnerAssetSlots`, over the pair's slots whose `couldFill` is above zero and which no reason below holds back: the most any set of those slots could lend together, where a set qualifies only if the balance covers the sum of their smallest fills, and lends the lesser of the balance and the sum of their room left (largest exposure less live principal). A pair has at most 8 slots, so every set is checked. The largest single loan is the highest `couldFill` among them |
| Auto-lend: the slot can be set | the row's own `setLenderIntent` step, simulated alone as the signer, after `isLenderIntentEnabled()`; a refusal is named from the error catalogue |
| The instant market | `InstantMarketFacet.instantPairEligible(lending, collateral)`, which returns whether the market is on and whether the pair is served. Never the app's own market-rank "blue chip" figure (`shared/offers/trust.ts`), which is a different, off-chain measure |
| Asset facts beside a row | the facts library of #3881 (`assetFacts`): price status, tiers, the asset's own pause, access category |

**Why a pair cannot fill**, in this order, the first that applies:

0. Stopped: the pair has no active slot (new fills were stopped, or every slot was switched off). Nothing below is read for it.
1. The network: Auto-lend switched off (`isLenderIntentEnabled`), the platform paused, or the network closing (`LegalFacet.openingBlocker`).
2. The wallet: not current on the Terms (`openingBlocker`), or the account's own lock.
3. The assets: either asset paused for new positions (#3881's pause row).
4. The slot (`getLenderIntent`): new terms still in their wait (`termsSetAt` plus `getMinTermsAgeSec`, with the time it ends); the fill window closed, meaning less than the shortest loan (one day, `LibIntentTerms.windowOpen`) is left before the lend-until time; the room left (largest exposure less live principal) below the slot's smallest fill, including none left; or the balance below the slot's smallest fill.
5. The pair's prices: `OracleFacet.getAssetPriceStatus` for each of the two assets, read whether or not the slot's calm-price check is on, because every fill values the loan with both prices and fails without them. Anything but a usable price is named, for that asset, as no price now or prices that disagree.
6. The slot's market link, where it has one (`getLenderIntent`'s link kind and margin): `RateLinkFacet.rateLinkBound(lending, term, kind, margin, true)`, read at one day, the shortest loan. A refusal there holds the pair back, named as the rate reference not readable now or not usable now, because no loan can open. It is read again at the slot's longest term, because what the reference can serve depends on the term (a longer term reads a longer average, and a term over 30 days also waits while the reference is unusual); a refusal there only is a note that loans as long as that wait now while shorter ones may still fill, and holds nothing back.
7. The pair's calm-price check, where the slot has it on: `OfferPriceGuardFacet.requireIntentPairCalm(owner, lending, collateral, slot)` refusing, named as the pair having moved past the calm bound or no hourly checkpoint.

A route check for a new row reads the same list for the slot it would set.

This list is what the screen can read from the lender's side; it is not every check a fill passes. A fill is also checked against the borrower's request (its term and repayment terms against the slot, loan-to-value, health factor) and against the platform (the asset's room, the opening rule) when it happens. So "can lend now" counts what the slots, the balance and the reads above allow, never a promise that a fill will open, and the card says so beside the figure. No row ever says that nothing stops a fill; where no reason above applies, the row shows the waiting line of section 5 item 9. Where the figure is zero and no reason above names why, the row says the figure is zero and that the reason could not be named.

## 10. The statement (index and app)

- **One source.** A read on the index, `GET /statements/{address}?chainId=&from=&to=&asset=&loan=&format=json|csv`, returns the rows. The app's view, the CSV and the JSON all come from it.
- **Rows are derived** from `chain_event_log` and the loan rows through one mapping table in the index: event name, the fields read, the row kind, who pays and who receives. One test per mapping row, and a test that fails when a contract event tagged as a loan mutation, or an event that moves a reward, feeds no row and is not listed as deliberately left out. No rows table in the first cut; if a long period measures too slow the builder proposes a derived table with the three last-event columns the index's derived rows carry.
- **The price at the event.** A new table keyed by network, block and asset holds the price guard's answer (price, or the refusal's name) in the unit of account, with the unit. At ingest, for each block that holds a mapped money event, the index reads the price guard at that block for each distinct asset in those events, in one batched call. The read is made close to the head as the block is ingested, so it needs no archive node. Cost: one extra call per block that holds a money event, and one small row per asset in it. Events ingested before this build have no stored price and their cells read "not recorded"; the builder may backfill them on a network whose node serves old state, and says which networks were backfilled.
- **The unit of account** is stored on each price row, so a later change of the unit leaves old rows stated in the unit they were valued in.
- **The treasury's share** of an interest payment comes from the settlement breakdown events. Where a payment's event states only the gross, the fee cell is empty with the reason.
- **Selection** is by the payer or recipient the event names. For the per-loan view, a loan is included when it has a row in the period, or the wallet held its position at some time in the period, or a claim of the wallet's on it was open at the period's end. Amounts not yet paid are computed from events up to the period's last block.
- **Limits.** Paged; a period longer than one year is refused by name; the CSV is streamed.
- **Scope of the read.** It is an app read and is left out of the public feed's catalogue. It takes one address and returns that address's rows; nothing lists addresses.
- **Rewards** rows come from the reward claim and delivery events, with the reward's asset and amount. Their value cell follows the same rule: a price where the price guard has one, otherwise empty with the reason.

## 11. The term floor (contracts, second wave)

- `LenderIntent` gains `minRateAtMaxTermBps` at the tail of the struct (0 means none). `setLenderIntent` carries it in `IntentRateTerms`, refuses a long floor below the short floor, and refuses one on a slot whose longest term is 30 days or less.
- The rule lives once, in `LibIntentFill.slotFloor`, which already takes the term. Two places read the slot's typed floor directly today and both change to read `slotFloor` at the loan's term: the executed match (`OfferMatchIntentFacet.matchIntent`, which passes `intent.minRateBps` to `LibIntentFill.drawAndMaterialize` as the slice's rate) and the preview's synthetic lender offer (`LibOfferMatch`). The builder greps for every read of the slot's `minRateBps` and lists each in the pull request as changed or as not a fill price, so the preview and the executed fill cannot price differently.
- The slot's set event states both floors. The slot views, `previewIntent`, the keeper feed's reader, the matcher, the index's slot rows and nearest-slot read, and the app's slot forms and the "Set up lending" screen (a fifth figure per row, under the rate) change in the same pull request.
- Storage: a mapping value struct grows at its tail; pre-live, fresh deploy, nothing migrated. The storage-layout golden file is rewritten with the change.
- Tests: the three regions of the line and both ends; rounding up; a long floor below the short floor refused; a slot of 30 days or less with a long floor refused; no long floor equals today's behaviour on every route (match, instant fill, renewal, takeover); a linked slot takes the higher figure; the preview and the fill agree at every term; a matched fill of a term between 30 days and the longest term at a borrower rate between the short floor and the floor on the line is refused by the executed match, not only by the preview.
- Statements for this rule go to the owner with the build, for the domain that covers Auto-lend slots.

## 12. Tests for parts 1 to 3

1. The page: the build fails on a claim whose ledger row is false and on a refused word; the JSON holds exactly the published statements.
2. The screen: the balance as a difference with no balance, a balance below the figure to reach, and a balance at or above it (nothing added); the vault and wallet parts of an addition; "Lent now" shown apart and never counted in the balance; the shared-balance line absent with one row, built from the first two rows' own figures, and saying nothing remains where the first takes it all; the route check per row, with an instant-market consent shown off and no step sent on a pair `instantPairEligible` refuses, and the app's off-chain tier never read for it; a row whose slot cannot be set refused by name; on the asset card, "can lend now" per pair never added up across pairs, each reason of 9.3 from its read, no row ever saying that nothing stops a fill, and the waiting line only where no reason applies; a slot with less than one day left before its lend-until time, and one whose room left is above zero but below its smallest fill, each naming its reason; a slot with the calm-price check off whose pair has no usable price, naming the asset and lending zero; a market-linked slot whose reference refuses at one day, held back by name, and one whose reference serves one day but refuses at the slot's longest term (a short average known, a long one not), shown as a note and not held back; stop new fills sending one cancel per active slot of that pair in one confirmation, working while the platform is paused, its statement that open loans continue and that their repayments are held for the lender position until claimed and not lent again, and the pair then reading "stopped"; a setup whose balance already reaches the figure sending no addition step; the shared-balance line on a changed slot that already has loans out; "can lend now" where the balance left after one slot's smallest fill is below the other's; the batch's steps and order for each combination of switches; the step count refusal; the slot and closing-day limits; a row for an existing slot becomes a change; an existing slot with the calm-price check off gets the switch-on step unless off is chosen again; no control pre-fills or splits an amount; a thin sample reads as too few loans; all steps or none; the confirmations counted on the review for a wallet with no allowance, with enough allowance and with free vault balance covering the addition; the allowance put back when the batch is stopped.
3. The fact read: each threshold, and one lender with just over half of the weight; both give the same refusal; every slot in one group only, and all answers a caller can get for one day are for groups that don't overlap; two accounts of one managing wallet count as one lender; one balance behind three slots counted once; five lenders whose money was all out for the whole period give 100%; the day's answer the same after a rebuild of the index.
4. The statement: one test per mapping row; a lender and a borrower of the same loan see mirror rows; a loan bought mid-life; a loan sold mid-life; a loan sold before the period and paid as a seller inside it; a default with collateral received; interest re-lent still shown as received; a reward row; a price stored at ingest appears and a refused price leaves the cell empty with its reason; an event before the build reads "not recorded"; a seller claim open at the period's end and settled before the download still reads as open in that period's per-loan view; an undecodable event marks the statement and the totals; CSV and JSON agree; the filters; no row kind or column uses a refused word.
5. A live review on the testnet site after deploy, per the standing rule.

## 13. What is built, by whom, and in what order

| Part | Card | Depends on |
| --- | --- | --- |
| The page and its machine copy | #4101 | #3886 (word check, claim ledger); #3811 on a network for sections 1 and 2 |
| The "Set up lending" screen and the fact read | #4102 | #3811 on a network; the facts library of #3881 for the route check |
| The activity statement | #4103 | nothing |
| The term floor | #4104 | second wave, after the fresh deploy |

The statement can start now. The screen and the page follow the batch's fresh deploy.

## 14. Alternatives considered

- **A managed seed vault or an allocator** that takes a lender's money and spreads it by a rule. Refused by the owner: it gathers funds, it decides for the lender, and it adds a legal question the platform avoids.
- **Documentation alone.** The misreading it answers would remain at the moment of setup, and setup would still be one transaction per slot.
- **A suggested split or preset portfolios on the screen.** That is guidance. The screen shows records and the lender types every figure.
- **A suggested starting exposure or a cautious loan-to-value limit.** Also guidance, refused (owner, 2026-12-13). Facts sit beside the fields; no field carries a suggested value.
- **An amount kept for each pair.** It needs a different funding rule, one that reserves part of the balance. Each pair's largest exposure already limits what it can take, and `LendingBalanceDesign.md` 3.1 says how to keep room for one pair. Refused (owner, 2026-12-13).
- **A separate kit for token projects.** The platform does not list, review or promote a project's token. A project uses this screen like any lender, with the project kit's check page, links and guide (#3881, #3883, #3884). Refused (owner, 2026-12-13).
- **Stop new fills by lowering a slot's largest exposure to what it has lent.** The slot stays active, so the roll lends its repayments again and room comes back as loans end. That does not stop; switching the slots off does.
- **The route check from the asset's off-chain market rank.** The app's own "blue chip" tier and the chain's test differ, and the chain's test is the one that refuses a consent.
- **A new contract entry that sets several slots.** The batch entry already does it with the signer as the caller of every step, so a new entry would add surface and no ability.
- **The statement computed in the browser from the chain.** It needs an archive node and a scan per loan, and it would differ between devices. The index already stores every event.
- **Reports by country, or rows sorted into classes for a filing.** Not built: the platform states what happened and classifies nothing.
- **A price looked up when the statement is asked for.** Needs old chain state for every row and can differ between askings. The price is stored once, as the event is ingested.
- **An estimate where no price exists.** A figure the platform cannot back; the cell stays empty with its reason.
- **A public read by address from the first day.** Left for a design that names it, under the public feed's rule for reads that take an address.
- **A statement table filled as events arrive.** Kept as the fallback if the derived read is too slow; not the first cut, because a derived read cannot drift from the events.
- **For the term floor: more slots per lender.** Raises the bound every owner step and view walks, to buy steps where a line is wanted.
- **For the term floor: a table of rate points per slot.** More storage and more to review for the lender; two figures cover the stated need.
- **For the term floor: a platform curve the slot follows.** That is a market link, which exists; it is a different thing from the lender's own floor.

## 15. Recommendation

Build the statement first, then the screen and the page when the lending balance reaches a network, and the term floor in the second wave. Keep every figure on the screen a record with its sample, and publish no section of the page before its claim is true.

## 16. Open items for the builders to raise, not decide silently

1. Which published configuration fields answer each row of the page's network table, and any row that needs a new published field.
2. The measured gas of a full setup batch, and the row limit that follows.
3. Whether any interest payment event lacks the treasury share, which events the statement lists as deliberately left out, and the measured cost of the price read at ingest.
4. The edges of the bands of the "slots like this one" read (section 9.2), once there are enough slots to see which ones say something.
5. For the term floor: the term a takeover's admission reads the floor at (the remaining term or the base term), confirmed against the takeover's code before the rule is written.
6. For "Lent" and "Lent now": whether a slot's live principal still counts a loan whose lender position was sold. If it does, the card reads the wallet's own held positions for those figures instead, and says which it reads.

## 17. Recorded after the index build (2026-11-30)

The statement's build found money movements that no event states in full: the treasury's share on some interest payments, the lender's take in several terminal events, the opening fee per loan, the price of a direct or listed sale, the principal returned by a full swap-to-repay, and the payer and recipient on many settlement events. Ruling: these are closed in the refactor's event pass (#4107). Until then the statement leaves the cell empty with its reason and computes nothing. One stated divergence from section 6 follows from it: where an event names only the loan, the index derives the party from the position record at that event. Each such row is marked as derived, and a tie inside one block is marked as a tie and not resolved by a guess.

## 18. Lend now: lending to waiting requests by hand (owner, 2026-12-13)

The owner asked for a way to lend at once to borrowers who are already waiting, beside the Auto-lend slot that waits for them. Approved 2026-12-13: a screen in the app, no contract change, facts only, every fill its own loan through a route that exists today. Card #4436. It sits beside "Set up lending" (#4102) and reuses its facts.

### 18.1 What the scout found (main 94aef3bab2)

- **The Lend page already funds one request.** It lists the borrow requests open for one pair (`MatchingOffers`, role lender) and funds one whole through the shared accept flow (`AcceptOffer`, `acceptOffer` with the lender's signed accept terms). Lend now widens that to every pair of a lending asset and to several requests.
- **The direct accept takes the principal from the lender's wallet.** On a borrower's request the accept moves the amount from the acceptor's wallet into the acceptor's vault in the same transaction (`vaultDepositERC20`), then out to the borrower. It does not draw the lending balance (#3811). Money already in the lending balance lends through the lender's own Auto-lend slot: `matchIntent` fills a posted request from a slot, and anyone may call it, the slot's owner included. Both routes exist; neither needs a change.
- **Each fill is a whole loan opening**, so one transaction carries one or two fills at most. Lending to several requests is several transactions; the screen never says it is one.

### 18.2 The screen

Reached from the Lend page and from the asset card of "Set up lending".

1. **Pick the lending asset.** The screen states two amounts the lender may lend from, each read at one block: the wallet's balance of the asset, and the lending balance (`getLendingBalance`), with "Lent now" on its own line as in section 5. Neither is added to the other.
2. **The waiting requests.** Every open borrow request in that asset that a lender may fill now, across every collateral, each as one row of facts: amount, rate, term, collateral and its amount, the loan-to-value at the current prices with the network's cap for that collateral beside it, the health factor at opening, the repayment schedule (interest by time or for the whole term, periodic interest, whether part repayment is allowed), and the time it has waited. A request that carries an existing loan over (a refinance request) says so. A request whose collateral the platform reads no price for says that filling it needs the lender's explicit consent, which is never pre-given.
3. **Filters the lender types.** Collateral, highest loan-to-value, longest term, lowest rate, amount from and to. Nothing is pre-filled; one tap fills them from one of the lender's own slots on that pair, which is the lender's own choice, not a suggestion. The order is the lender's choice of column; it opens by time waited, longest first, and says so. The screen never ranks requests by merit and never marks one as recommended.
4. **Where each row can be funded from.** For each row, the screen states which of the two sources can fund it now:
   - **From your wallet:** where the wallet holds the amount. The direct accept.
   - **From your lending balance, through your slot:** where one of the lender's active slots on that pair admits the request now, by the slot's own checks (`previewIntent` for that slot and request, as the signer). The slot's terms, its wait after new terms and its room decide; the screen names the first refusal of each slot it read.
   A row neither source can fund says why (the wallet short by a stated amount, no slot that admits it, and the slot's reason).
5. **Pick one or more.** Nothing is selected when the screen opens. The lender ticks rows and chooses the source for each where both are open. The running total per source is shown against that source's amount, and a pick that would pass it is refused before signing, with the figure.
6. **The review.** Each pick in words: the borrower's request, the source, the amount that leaves the wallet or the balance, the rate and term, what the borrower receives (the amount less the opening fee the borrower pays; for a refinance request, that the amount less the opening fee goes to the lender of the borrower's existing loan to pay it off, the borrower receives none of it, and the fill goes through only while the borrower's payoff permit covers the rest of that loan's due, read with `getRefinancePayoff`), and what the loan pays the lender if it is repaid on its due date, before the platform's yield fee, with the fee's rate read from the configuration. A line under it: a loan can be repaid late, defaulted or liquidated, with the link to the user guide's section. The number of confirmations is counted before the first is asked for: one token approval for the wallet part where the allowance does not already cover it (two for a token that needs its allowance reset to zero first, as in section 5 item 8, counted by the shared approval flow), then, for each wallet-funded pick, one signature of the accept terms (a signature, not a transaction; the shared accept flow's `promptCount` counts it) and one transaction per fill (two fills in one where the builder's measure allows it, stated). A pick from the lending balance through the slot needs no signature. The review names signatures and transactions apart.
7. **Sending.** Each request is read again from the chain and the fill simulated as the signer just before it is signed. The fills go one after another. A fill that is refused (another lender took the request, the borrower cancelled it, a price moved, a check refused) is reported by name from the error catalogue, and the others still go. Nothing is retried without the lender. Where the lender stops part way, the fills already sent stand and the rest are not sent; the allowance left over is put back as in 9.1.
8. **After.** The result of every pick, each with its loan, and one line: "Keep lending when new requests come: set an Auto-lend slot", which opens "Set up lending" on the pairs just lent, with every figure left for the lender to type.

### 18.3 The reads

| Fact | Read |
| --- | --- |
| Open requests | the index's open offers (`/offers/active`), each re-read on the chain before signing; with the index down, the chain book of #4427 (capped, and marked as partial) |
| Time waited | the request's creation block time |
| Loan-to-value, health factor, the cap | the previews the accept already uses (`previewAccept` for the wallet source, `previewIntent` for the slot source), and the cap from `CollateralConcentrationFacet.newLoanInitLtvCapBps` |
| A refinance request's payoff | `RefinancePayoffFacet.getRefinancePayoff` (the wallet share the borrower's permit must cover) |
| Wallet amount and allowance | the token's own reads |
| Lending balance, Lent now, the slots | section 9.3's reads |
| Network state | `isLenderIntentEnabled`, the matching switch and `openingBlocker`, each stated where it stops a source |

Every figure is shown with its block, and one that cannot be read says so with its reason, never zero.

### 18.4 What is not built

- **One transaction that lends to many requests.** Each fill is a whole loan opening; one or two fit in a transaction. A new contract entry would only bundle fills that already exist, at the same gas. Many fills over time are what a slot is for.
- **A direct accept funded from the lending balance.** It would be a contract change to the accept route. The slot source covers money in the balance today, under the slot's own checks.
- **Ordering by a score, a "best" request, or a pre-selected pick.** Guidance, refused by section 3 rule 2.
- **Automatic retry of a refused fill.** The lender chose a request at one moment; a different moment is a new choice.

### 18.5 Tests

The two sources each funding and each refusing with its reason; the running total refused above a source before signing; the slot source reading the slot's own refusal; no row pre-selected and no filter pre-filled; the slot-terms tap filling the filters from that slot; the order stated; a request taken between the list and the signing reported by name while the other picks still go; stopping part way; the allowance put back; the confirmation count on the review for a wallet with no allowance, with enough, with a non-zero allowance too small for a token that needs a reset to zero first, and with the slot source only, each wallet-funded pick counting its accept-terms signature apart from its transaction; a refinance request stated with its payoff (nothing to the borrower, the payoff permit read) and a request needing price consent stated; the index down, the chain book used and marked partial; the opening fee and the yield fee read from the configuration; the after-step opening "Set up lending" with nothing typed.

### 18.6 Alternatives considered

- **A single "lend to many" transaction.** Refused above (18.4).
- **Wallet only, the approved first reading.** Simpler, but a lender whose money is in the lending balance would have to withdraw it to the wallet and lend it back, a step that waits on a protected account. The slot source avoids it with no contract change, so it is included.
- **Slot only.** A lender with no slot, or one in its wait after new terms, could not lend now, which is the case the screen is for.

### 18.7 Recommendation

Build the screen on the existing Lend page's request list and accept flow, with both sources, after "Set up lending", since it reuses that screen's reads.
