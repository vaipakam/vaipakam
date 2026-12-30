# Basket loans: two or three collateral assets in one loan

**Status:** design for the builders, from card #4537. The owner decided on 2026-12-14: baskets are built before the tag (15:01 UTC), with an admin switch (15:02), all of it finished on one branch before it goes up (15:21), and each part reviewed on that branch (15:23). The owner approved the statement text in section 13, the weakest-leg share W and the one read rule on 2026-12-14 at 16:15 UTC; the canonical folder carries the statements from the same pull request as this design. Built in part: wave 9 carries the parts marked "built" in 3.9, with the switch off on every network. The rest is the front of wave 10.
**Related:** `CollateralConcentrationDesign.md` (the pledged total and the cap at High), `ForcedSaleSizingDesign.md` (selling to need), `FallbackDatedEndDesign.md` (the in-kind close-out), `InstantMarketDesign.md` (slots), `BorrowingDesign.md` (a borrowing and its reserves), `CollateralLienLifecycle.md`.
**Base:** read on main at `c9e9ab403f`.

## 1. What a basket is

A basket loan is one loan, with one lender, one rate and one due date, whose collateral is two or three assets. Each asset in it is a leg. Each leg is valued on its own, at its own price and its own limits. A basket is never valued at one price for the whole, and one leg is never read as the whole.

The borrow flow offers it as one of two shapes, shown as facts, the borrower choosing:

1. One loan per collateral asset. Each is its own pair, so it can fill from the whole market: offers, slots, classes and the instant market. Each loan has its own health. One asset's fall never closes out another loan.
2. One basket loan. A surplus in one leg holds up the others. It fills only from lenders who named that basket.

## 2. What the scout found

- A loan holds one collateral: `collateralAsset`, `collateralAmount`, `collateralAssetType` and `collateralTokenId` on `LibVaipakam.Loan`. About 460 reads of those fields on a loan sit in 74 files under `contracts/src`, and about 136 reads of the same fields on an offer.
- `LibLoanCollateral` is already the one writer of a loan's collateral amount and asset after opening, held by `check-loan-collateral-writer.mjs` (predeploy step 1d2). Nothing holds the reads.
- Every market structure keys on one pair: offers, Auto-lend slots (`lenderIntent[owner][lendingAsset][collateralAsset][slot]`, up to 8 a pair), classes (#4163), the instant market, the rate reference, the market ledger and the Rate Desk ladder.
- The vault keeps its lien figures per asset (`LibVaultLedgerStorage`: `tracked`, `liened`, `held`, each keyed by asset and token id). A lien that names several assets needs no new figure: each asset's amount sits in its own `liened` row.
- Tier caps at opening (defaults): thinnest 50%, middle 60%, deepest 65%. Liquidation lines 80%, 85% and 90%. The cap at opening is read only from `CollateralConcentrationFacet.newLoanInitLtvCapBps`.
- The sale floor is one rule, `SaleFloorFacet.saleFloorBps`, by the collateral's tier and whether the pair is calm.

## 3. The rules

**3.1 What a basket may hold**

- Two or three legs, each a liquid ERC-20 the price guard vouches for at opening. No NFT, no asset without a price, no asset whose own pause is on.
- No two legs of the same asset. No leg may be the lending asset.
- The legs are set at opening. A leg's amount may grow (add collateral) or shrink (a partial withdrawal, a sale). No leg is dropped while the loan is open. A leg sold to nothing stays a leg with nothing in it.
- No leg below the lowest tier allowed in a basket (#4829, VLT-179, PRM-133): `setBasketLowestTier`, from 1 (thinnest) to 3 (deepest), 3 while unset. The main networks start at the deepest tier, the test networks at the thinnest. ADMIN widens it through the timelock. ADMIN or the pause guardian narrows it at once. It is asked when an offer or a slot names assets, at every fill and when a leg is added. It never changes an open loan, and a leg whose tier falls later stays.
- One more leg may be added later, up to three, only by the borrower's side's holder and only of an asset the lender's side accepts for adding. A loan opened with one collateral asset becomes a basket that way. Section 14 (amended 2026-12-15).

**3.2 Value and limits**

- Each leg's opening cap is the lower of its tier's cap in force (through `CollateralConcentrationFacet`, concentration included) and the lender's own cap for that asset.
- Borrowing power is the sum, over the legs, of each leg's guarded value times its own opening cap, with one limit applied tier by tier, from the deepest tier present down: each tier's legs count at most W / (1 − W) times what the tiers above it count, where W is the weakest-leg share. With legs in two tiers, let S be the deeper tier's part and T the other's: borrowing power is S + min(T, W / (1 − W) × S). With legs in three tiers, the middle tier counts at most W / (1 − W) times the deepest tier's part, and the thinnest at most W / (1 − W) times the sum counted for the two above it. So a leg in a lower tier never lifts the limit on a deeper one, and a leg added below every other adds at most its own capped value. The other side of the rule: a small leg in the deepest tier holds the deeper-tier limit for the others, so it can lower the basket's borrowing power; the app shows that figure before the borrower signs. Where every leg is in one tier, the limit does not bind.
- W: **50%**, a bounded setting (25% to 75%, ADMIN through the timelock). The owner approved it on 2026-12-14 at 16:15 UTC, with the limit in its two-tier form. The tier-by-tier form for three tiers replaced the first draft after review the same day, and the owner approved it on 2026-12-15 at 01:43 UTC; it changes no two-tier figure.
- Borrowing power is read at opening and at every partial withdrawal.
- The health factor is the sum, over the legs, of each leg's guarded value times its own tier's liquidation line, divided by the debt. The weakest-leg limit does not apply to it: the health factor measures what the collateral can cover now.
- Each leg counts in its own asset's pledged total, as a single-asset loan does, so concentration and the exposure limit read the same figures.

**3.3 Prices**

- Every leg is priced when the loan opens, and the loan stays a priced loan for life (PRC-018), as a single-asset loan does. So a later failure to read a leg's price never turns that leg into one without a price. No source named for the asset and a decimal count that cannot be read are both a price the guard does not vouch for.
- While the price of any leg with an amount left is not vouched for, the loan takes no new borrowing, no partial withdrawal and no close-out step. The step refuses, names the asset and the reason, moves nothing, and can be sent again once the price reads (#5020). Adding collateral and repaying stay open.
- A leg already sold in full needs no price and no tier (#5023).
- In an announced silence of the cross-check, a basket's close-out may go ahead on the close-out price, on the same terms as a single-asset loan's (PRC-113, #5023).
- A leg is never read as worth zero.
- An asset whose price source has ended for good is the one exception to "priced for life". It has its own rule, the last resort of #3640, the same for a basket and a single-asset loan.

**3.4 Selling a basket**

This covers liquidation, the time-based default, the periodic interest sale, swap-to-repay and the exit instruction.

- A basket has one liquidation entry, and the chain decides its form, never the caller. It opens while the health factor (3.2) is below 1. Below the closing line (**0.90**, a bounded setting from 0.80 to 0.95, ADMIN through the timelock; the owner approved the number on 2026-12-15 at 01:43 UTC), the step closes the loan. Above it, the chain previews a partial one, up to the partial-liquidation close factor in force, and decides the form before anything is sold. Once the loan's grace has ended, or with a close factor of 100%, the step always closes. The preview reads every leg at its floor. It names a close when a leg sale would lower the health factor, when the health factor would still be below 1 after the partial, or when the most the sale may sell could retire the whole principal; otherwise it names the partial. The step runs the form named, so the form does not depend on what a route pays or how much is quoted. The same checks run again on the measured sale, as a net: a partial that cannot be left standing after all (an asset that arrived short) goes on to close in the same call. So a basket at 0.95 whose deepest leg cannot sell within its floor, and whose thinner leg cannot raise its health, closes from the start. A partial that brings the health factor back to 1 also ends the loan's failed-sale record, as on a single-asset loan, so a later fall starts a new one. Every single-asset liquidation entry refuses a basket by name. The time-based default always closes the loan. A full swap-to-repay and the exit instruction's close are the borrower-side holder's own choices.
- The chain sets the order of sale, never the caller: the deepest tier first, ties to the larger value. The tier is the one after the confidence limits, the same one that leg's sale floor uses (PRC-522). A leg already sold in full has no place in the order.
- Each leg is sold under its own sale floor (`SaleFloorFacet`, by that leg's tier and that leg's pair with the lending asset). The tier is the one the leg had at opening, which a later tier change may only tighten (#4422).
- Each leg is sold to need: the sale stops once what the step needs is covered. The next leg is touched only for what is left. The least a leg may sell is the amount whose floor covers what is still unraised after what the earlier legs actually raised. The most is judged over the whole call, as a one-asset sale is judged: everything the call sells, each amount at its own floor, is worth at most the need plus 2%, never more than is pledged. So the most does not move with how well an earlier leg sold, a quote built from the preview still stands when the call runs, and the 2% is counted once however many legs are sold, a partial that goes on to close included. The surplus is the borrower side's.
- What a step raises beyond the need goes to the borrower's side: held for the borrower position's holder on a liquidation or default that closes the loan and on the periodic interest sale, more principal repaid on a partial liquidation, and more of the debt repaid or the holder's surplus on the holder's own steps. On a step that closes the loan the handling fee is on the debt, so it does not grow with the amount sold. The reward is on the debt too, but its rate follows the average quality of the whole sale, so a well-sold extra can lift it slightly, never past the largest reward already set aside.
- Where the step leaves the loan open (the partial part of a liquidation, the periodic interest sale, a partial swap-to-repay and the exit instruction's reduce), the health factor is read again after each leg is sold, and a leg sale that would lower it is refused, as a partial step on a single-asset loan is. A step that closes the loan (a liquidation that closes it, the time-based default, a full swap-to-repay and the exit instruction's close) sells each leg to need under its own floor without that check: no loan is left whose health factor could fall, and on a loan worth less than its debt any sale at a fair price lowers it.
- On a step that closes the loan, once the need is covered the selling stops, and what is left of every leg returns in kind to the borrower position holder's vault, released from the lien. Nothing more is sold than the range above allows.
- The caller's reward is reckoned on each leg's proceeds and capped once, over the whole close-out, as today: at most 3% of the smaller of the proceeds and the debt.
- A leg whose every sale route fails is never passed over for a thinner one, on any step. On a liquidation or the time-based default, the basket close follows the same fallback gate as a single-asset sale (`FallbackEntryGateDesign.md`): a leg with no route closes the loan in kind only when an earlier failed sale of the loan is at least ten minutes old. Before that the whole step is undone, the earlier legs' sales included, the failure is recorded and the loan stays open. A leg whose price is not vouched for never reaches the gate, because the step has already refused (3.3). Once the gate is open, the selling stops there and the whole loan goes to the in-kind close-out (3.5): what the legs already sold in that call raised stands, and the split covers what is still owed over what is left of every leg. On any other step (the periodic interest sale, a swap-to-repay, the exit instruction), the step is refused, naming the leg, and nothing is sold. The periodic interest sale is a forced step, not the holder's own: when it is refused this way, the keeper does not retry it every block but leaves the loan to its default, and no later leg is sold instead.
- One event per leg sold or returned, at the transfer: the loan, the leg's asset, the amount, where it went and why.

**3.5 The in-kind close-out**

- The split records, for each leg, the lender's side's slice, the treasury's share and the rest, by the single-asset rule applied leg by leg.
- The lender's slice is taken from every leg that has an amount left, in proportion to its value. The split is recorded only while each of those legs has a price the guard vouches for, or the close-out price of 3.3.
- The treasury's share on each leg follows the part of the slice that leg gave.
- Each leg's price is read once, when the split is recorded, and not again at the hand-over.

**3.6 Offers**

- A lender's offer names its accepted assets, two or three, with its own cap for each. It fills a basket of any two of them or of all three.
- A borrower's offer names its legs and their amounts.
- A loan opens only where every leg is an asset the lender's offer or slot names.
- Signed offers carry the same fields.

**3.7 A lender's slot for baskets**

- A basket slot is its own slot, kept apart from the pair slots: keyed by owner, lending asset and slot number, up to 8. It names two or three accepted assets, each with its own cap, and carries every ordinary slot term: rate floor or market link, longest term, lend-until time, exposure cap, least fill, interest mode and keeper filling.
- Creating it is the lender's consent to baskets. A pair slot never fills a basket loan, so no lender's existing slot takes on a basket it did not name.
- The market ledger counts basket slots per lending asset, in a row of their own beside the pairs.

**3.8 The switch**

- `setBasketsEnabled(bool)`. On: ADMIN, behind the timelock (governance later). Off: ADMIN or the pause guardian, at once (`onlyAdminOrPauser`). Back on only through the timelock.
- Off stops only new basket offers, new basket slots and new basket loans. An open basket offer or slot is refused at fill, never cancelled.
- Every step of an open basket loan stays open while it is off: repay, add collateral, partial withdrawal, the standing top-up, every sale, default, the in-kind close-out, claims and the lender's sale routes the first version carries.
- `BasketsEnabledSet(enabled, by)` names who changed it and to what. The app and the keeper read it from the chain. The keeper's basket passes check it before any step that opens a loan.
- **Off on every network, the test networks included, until every carried step in 3.9 that the switch waits for is built.** The Diamond states what it carries (`basketRoutesCarried()`, one bit per step), and a bit is set only by the change that builds its step, with a test that takes a basket loan through that step to the end. The launch check refuses a main network until all of them are set, and the testnet settings file keeps the switch off until then.
- **And off on each network until the keeper services basket loans there**, the test networks included. The Diamond's read turns on when the contract steps work. It cannot show whether anyone runs them. So before `setBasketsEnabled(true)` on a network: every basket row in `contracts/permissionless-steps.json` names its pass, with no recorded gap left; those passes are armed on that network; and the keeper's public step report (`/keeper/steps`) shows each one running on that network's Diamond. That report lists named steps only, so the change that builds a pass adds its basket step to it, with a staleness limit that fits the pass's own interval. The deployment runbook carries the same line.
- **And off until the sale range is judged over the whole step** (3.4). Until then a forced sale's quote for a later leg can be refused after an ordinary move on the first one. The change that builds it sets its own bit in `basketRoutesCarried()`, which the launch check then requires with the others.
- **And off until every basket close-out reads its prices and tiers as 3.3 and 3.4 say** (#5020, #5023).
- The keeper condition's ledger part is held by a check, not by memory (to build with the passes): a `gap` row names the switch it holds, and the ledger check refuses a network settings file that turns that switch on.
- A pass that services an open basket loan never asks the switch. Only a pass that opens one does.
- After that: on for the test networks. Mainnet at the fresh deploy: **recommended off**, turned on through the timelock once the above holds there and the first week of single-asset loans has run clean.

**3.9 What the first version carries**

Corrected 2026-12-22. The first form of this section was two lists written from memory. The reviews of the parts looked for steps that were unsafe. A step that only refuses is safe, so seven missing steps reached the wave review unseen. The tables below come from the code: `packages/contracts/src/errorRaisers.json` lists every entry that can raise `BasketNotSupported`, and each open step and read on it is carried, refused or does not apply. The builder's comments on #4537 hold the state of each part.

The tables group the steps. The register named at the end of this section holds one line for each of the 239 open entries on that list in wave 9. The switch waits for the bits of 3.8, each set with its own test, and never for these tables alone.

Carried. "Built" means in wave 9; the numbered parts are the front of wave 10.

| Step | Who | Built by |
| --- | --- | --- |
| Open by offer accept, match, signed offer and basket slot fill | either side | built (A3) |
| Cancel a basket offer or a basket slot | its owner | built (A3) |
| Repay in full, from the wallet or the vault | anyone not on the lender's side from their wallet, the borrower's side's holder from their vault | part 1 |
| Repay in part, from the wallet or the vault | the same | part 1 |
| Pay interest by hand | anyone not on the lender's side | built |
| Pay interest and repay on the due date from the payment reserve | the borrower's standing instruction | part 1 |
| Preclose | the borrower's side's holder | part 1 |
| Add collateral to a named leg, by hand | the borrower's side's holder | part 2 |
| Withdraw from a named leg, the whole loan read again, with a preview | the borrower's side's holder | part 2 |
| Gather basket loans that borrow the same asset into one borrowing | the borrower's side's holder | built (C) |
| Standing top-up: the borrowing then holds this loan alone, and its collateral reserve names one of its legs' assets | the borrower's standing instruction | built (A4) |
| Swap-to-repay in full and in part, in the chain's order | the borrower's side's holder | built (C) |
| Exit instruction, close and reduce, in the chain's order | the borrower's standing instruction | built (C) |
| Periodic interest sale, liquidation, time-based default | anyone | built (C) |
| In-kind close-out and claims | anyone, then each holder | built (C) |
| Consolidation: when a position has changed hands, every leg and its lien move to the current holder's vault. Other steps run it first. It does not join loans | any step on the loan, or the holder | built (B) |
| The lender's direct sale into a buy offer that names the basket's assets | the lender's side's holder | part 3 |
| The lender's sale by listing, and its cancel | the lender's side's holder | part 3 |
| A former lender's interest on a basket loan they sold: collecting it, the reads of what waits for them, and their part of an in-kind close-out | each former lender | part 3 |
| The reads: network figures, the list of loan assets with no deep market (`getIlliquidAssets`), wallet summary, the position token's picture and summary, the position's worth | anyone | part 1a |
| Add a new leg, of an asset the lender's side accepts for adding (section 14, on its own switch) | the borrower's side's holder | part 4 |

The basket switch waits for parts 1a, 1, 2 and 3, and for the keeper's passes below. Part 4 has its own switch and does not hold it.

**A former lender's part of an in-kind close-out.** A sale leaves the seller a claim for the interest they earned and were not paid. On a loan with one collateral asset that claim is ranked over the one lender claim row. On a basket the lender's side recovers that row and a slice of each leg. So part 3 works the sellers' part out once, over the row and every slice together, at the prices recorded with the split (3.5): the holder's principal first, then the sellers' claims in the order they were made. A seller's part is taken from the row and from each slice in the same proportion, so neither side is left with the harder asset, and it goes into the seller's own vault. The reads of a seller's share give one amount per asset. Until this is built, the lender's sale stays refused on a basket loan, so no such claim can exist. The sale's bit is set only with a test that sells a basket loan, closes it in kind and collects for the seller and the holder.

**Who runs the steps anyone may call.** Without a caller such a step waits, and on a basket loan the waiting step is the one that protects the lender. Each has a keeper pass behind it (the ledger is `contracts/permissionless-steps.json`). "To build" is the keeper's part of wave 10.

| Step anyone may call | Keeper pass | State |
| --- | --- | --- |
| Match two basket offers, fill a basket offer from a slot | the matcher | built |
| Liquidation (`triggerBasketLiquidation`) | the liquidator, on `basketHealthFactor` | to build |
| Default after grace (`triggerBasketDefault`) | the grace default pass | to build |
| Periodic interest sale (`settleBasketPeriodicInterest`) | the periodic settlement pass | to build |
| Exit instruction, close and reduce (`runBasketExit`, `runBasketReduce`) | the exit runner | to build |
| Standing top-up (`runCollateralTopUp`) | the standing instructions pass | built |
| Interest and due-date repayment from the reserve (`runPayments`) | the standing instructions pass | the pass is built; the step refuses a basket until part 1 |
| Collecting a repaid loan's side for a holder who allowed it (`runClaim`) | the protocol upkeep pass | the pass is built; walked on a basket with part 1 |
| Claims after an in-kind close-out | none: each holder's own claim, and nobody else waits on it | n/a |

**The passes that walk every loan** handle a basket or skip it by name. In wave 9 they do neither:

| Pass | On a basket loan today | Needed |
| --- | --- | --- |
| Health factor scan, and the alerts to holders that come from it | `calculateHealthFactor` refuses a basket, so each one counts as a failed read, no alert is sent, and the scan never reports itself complete | read `basketHealthFactor` for a basket |
| Hourly price checkpoints, and the liquidity confidence readings | they read the one collateral field, which a basket leaves empty, so a leg's asset is read only if another loan, offer or Auto-lend slot names it | take every leg's asset (`getLoanCollateral`) |
| Grace default, periodic settlement, exit runner | they quote or preview the single-asset step, which refuses | read the loan's kind first, then take the basket step |

Refused in the first version, each by name (`BasketNotSupported(route)`) and stated in the app. Each can follow after launch on demand.

| Step | Why |
| --- | --- |
| The instant market, classes (#4163), the rate reference series, the rate auction, collection offers | each prices or fills one pair, or lends against one token |
| The advance (#3760), the takeover and new takeover offers, the sale to a buying slot, the lender's sale instruction | the slot on the other side names one collateral asset |
| Internal match, offset, obligation handover, refinance and its automatic limits, the in-place extension and both sides' automatic limits | each carries one collateral asset from one loan or term to the next |
| The shared top-up and refill between loans (#4534). One borrowing for a basket loan and a loan with one collateral asset | a reserve holds one asset, and the two do not share one |
| The collateral swap (#4191), repayment by selling a vault token (#4210) | later, on demand |
| Changing a posted basket offer, and the price-move guard on one | the offer is cancelled and posted again; the guard measures one pair |
| On a basket slot: renewing a loan or lending a returned amount again by itself, its place in the order, its integrator name, and turning its calm check off | the slot is filled again by its owner's own step; the calm check is always on for each leg |
| The signed limit-order form of swap-to-repay | it sells one asset for one order |
| The single-asset entries for liquidation, default, the exit instruction, swap-to-repay and the periodic sale | the basket has its own entry for each |
| The single-asset risk reads: loan-to-value, health factor and the collapsed-value test | `basketHealthFactor` and `basketValueOf` answer for a basket |

Does not apply: rentals and NFT collateral steps (a leg is an ERC-20), and the grace-period sale (every leg is priced and liquid when the loan opens, and the loan stays priced, 3.3).

Three rules hold the tables:

- **A setting that can never run is refused when it is set**, not when it would act.
- **A read over many loans never fails on one basket.** It adds up each leg (`LibLoanCollateral.legs`), or its row states the kind and the assets are read from `getLoanCollateral`. A total that cannot count a loan says so. A read that answers whether a step is open (`cashOptions`, `saleExitVerdict`) gives the refusal as its answer.
- **No step is left out in silence.** One committed register names each open entry on the raisers list as carried (with the test that walks it), its own basket entry, refused with its reason, or does not apply. A predeploy check compares the two, so a new step that refuses a basket fails until someone decides what it should do.

## 4. The root of it: one read rule

About 460 places read a loan's collateral as one asset. A basket must never be read there as one asset, and a route nobody updated must refuse rather than misvalue. Changing each route by hand and listing the refusals by hand would leave the next route to be written wrong. So the rule is structural:

- **The basket record.** `Loan` gains a collateral kind at the tail of its struct (single or basket). For a basket the four single fields stay empty, and the legs live in their own record keyed by loan id (asset, amount, opening cap, and the lender's cap). Offers get the same: a kind and a leg record keyed by offer id.
- **One reader.** Every read of a loan's or an offer's collateral goes through `LibLoanCollateral` (it already owns the writes). `single(loan, route)` returns the one collateral, or reverts `BasketNotSupported(route)` for a basket. `legs(loan)` returns every leg, one for a single loan. A basket-aware route calls `legs`. A route that was never made basket-aware keeps calling `single`, so it refuses a basket by construction: the first version's refusals are exactly the routes still on `single`.
- **A check that holds it.** A new predeploy check (beside `check-loan-collateral-writer.mjs`, on the same AST walk) refuses a read of the collateral fields of any expression whose type is `LibVaipakam.Loan` or `LibVaipakam.Offer`, storage or memory, outside the library. It keys on the struct type and the member, never on a variable's name.
- **The writer check grows** to cover the leg amounts, so every leg change marks the loan's position tokens as today.
- **One read for the apps.** `getLoanCollateral(loanId)` and `getOfferCollateral(offerId)` return the kind and the legs, one leg for a single loan, so the app, keeper and indexer read one shape for both.

Moving about 460 reads is a large but mechanical change in facets that sit near EIP-170. A1 checks every facet's size as it moves them and splits on a seam where one would pass the limit.

## 5. The vault

- A basket's collateral lien is one lien that names each leg's asset with its own amount and its own loan-to-value limit. Each asset's amount sits in that asset's `liened` row, as now.
- A part release of any leg is judged on the whole lien: what stays must still cover the principal owed at each asset's own limit, summed, by the vault's own read of the price guard. While any leg has no price or a price the guard does not vouch for, no part release is made.
- A full release, once nothing is owed, releases every leg.
- The lien's assets are set at opening. An asset is added to it only as section 14 and VLT-165 allow, by the holder's own call the vault verifies; any other attempt to add a new asset is refused.
- This is a change to the vault code, and so to the vault template. It reaches a network by fresh deploy.

## 6. Fund movement

- One event per leg moved, at the transfer: the loan, the leg's asset, the amount, from, to, and the reason (opening, add, withdrawal, sale, in-kind split, claim). The existing collateral events are emitted once per leg moved; where one has no asset field today it gains one.
- `LoanInitiated` keeps its shape. For a basket its collateral amount reads zero, and `BasketLegsOpened(loanId, assets, amounts, caps)` is emitted in the same step.
- Every sale states each leg's measured proceeds.
- Views: each leg's amount, guarded value, cap, liquidation line, its part of the borrowing power and whether its price is vouched for; the basket's borrowing power and health factor; the switch.

## 7. Keeper (part D)

- The health factor pass reads `getLoanCollateral` and the basket health view, and runs the basket close-out with each leg's quote from its preview.
- The default and periodic sale passes do the same. A periodic sale refused on a leg whose routes all fail is not retried every block: the pass records it and leaves the loan to the default pass.
- The standing top-up names the leg's asset.
- Every pass that opens a loan reads the switch first. New passes ship disarmed, each behind its own flag.

## 8. Indexer and lib (part E)

- A table of legs per loan and per offer, from the events in section 6. Its migration takes the next free shared number at build time.
- The valuation in `packages/lib` follows section 3.2 exactly, with tests on the same figures as the contract's.
- Every surface that shows a loan's collateral reads the legs.

## 9. App (part F)

- The borrow wizard's two shapes (section 1), one decision a step, nothing pre-filled, review then sign.
- The lender's basket offer and basket slot.
- The loan view per leg: amount, value, cap, liquidation line, whether its price is vouched for, and the basket's health factor.
- Each refused route says it does not carry baskets yet.
- The guides follow at the guides revision (#4516). Until then a change that makes a live guide sentence untrue fixes it in the same change.

## 10. How it is built and reviewed

The owner's rule: the whole feature is finished on one basket branch, and nothing goes to `main` or into a wave until every part is done. Each part is a draft pull request into the basket branch, and Codex reviews it there to convergence. The finished branch then gets one Codex round on the whole and the security review, and joins a wave as one piece.

| Part | What | Builder |
| --- | --- | --- |
| A1 | Basket record, collateral kind, the read rule and its check, the switch, the branch | `thread:auto-lend` |
| A2 | Value per leg, borrowing power, the weakest-leg limit, health factor, concentration per leg, the price rules, the views | `thread:rate-reference` |
| A3 | Offers and signed offers, accept, match, the basket slot | `thread:auto-lend` |
| B | The vault's basket lien and its release rule; the vault template | `thread:secured-vault` |
| C | Sale order and floors, every forced sale, swap-to-repay, the exit instruction, the in-kind split, claims, preclose, the lender's sale routes | `thread:cash-out` |
| D | Keeper passes | `thread:keeper` |
| E | Indexer and lib | `thread:indexer-agent-app` |
| F | App | `thread:alpha05` |
| G | This document and the statements | `thread:design` |

A1 goes first; the others branch from it. A2, A3, B and C run side by side. D, E and F start once A1's views and events are on the branch.

**Gas to measure** on the target networks with the pinned gas suite: a three-leg opening, a three-leg liquidation, a three-leg default.

**Size** (estimate from the code reads, not a measurement): contract about 5,000 to 8,000 lines plus about 15,000 test lines; about 200 off-chain files; 10 to 14 builder-weeks over five areas. The tag moves from about February to about March or April 2027, and the audit from about mid-June to about mid-July to mid-August 2027.

## 11. Alternatives considered

- **Leg 0 in the single fields and the other legs beside them.** Fewer changed reads, but every route nobody updated would read the first leg as the whole collateral: a plausible wrong figure where the chosen design refuses. Refused.
- **The caller picks a full or a partial liquidation**, as on a single-asset loan. A caller could pick the closing form to skip the leg check and take its reward on more proceeds. Refused for baskets.
- **Closing on the health-factor line alone, with no partial first.** It closes loans a partial sale would have restored. Refused.
- **No close above the line.** A basket between the line and 1 whose partial cannot raise its health would stay unhealthy until it fell below the line. Refused: the chain closes it when its own preview shows the partial cannot help.
- **The periodic sale passing a failed leg over, or the keeper retrying it every block.** The first sells a thinner leg in place of a deeper one; the second spends the keeper's funds on a sale that cannot run. Refused: the refused sale leaves the loan to its default.
- **A later leg's most worked out from what is left, plus 2% of that or 2% of the whole need.** Both move with what the first leg's sale brings in, after the quote is fixed, so an ordinary move on that leg refuses the whole step. Several quotes per leg, or a quote below the least, were refused too: the first goes stale together, the second could leave the lender short.
- **A leg whose routes fail passed over for the next one** (the first draft of 3.4). A caller could fail a deeper leg's routes on purpose to force the sale of a thinner one. Refused.
- **The limit on the lowest tier present only, against all the others** (the first draft of 3.2). With three tiers, a small leg in the thinnest tier made a middle-tier leg count in full, so adding one dust leg lifted the limit. Refused.
- **One lien per leg.** Each leg's lien alone does not cover the principal, so each release would need the others' figures and every lien statement would need a basket clause. One lien naming several assets keeps the lien statements as they are and changes two of them.
- **Basket fills from the owner's pair slots.** One loan would be funded from one slot but bound by several, whose exposure, term and rate rules would have to agree. Refused for its own slot.
- **The caller picks the leg to sell.** Lets a caller sell the leg that pays it most. Refused for the chain's order.
- **One price for the whole basket.** Hides a weak leg behind a strong one. Refused.
- **Same depth tier only, or same tier first.** A tier measures depth, not how two prices move together; tiers change after opening, so the per-leg rules are needed anyway. Refused.
- **One loan per collateral asset, grouped in the app.** No netting between assets. Kept as the first shape of the borrow flow.

## 12. Recommendation

Approve this design and the statement text in section 13. Build parts A to G on the basket branch as section 10 states. Confirm the weakest-leg share W at 50% within 25% to 75%. Keep the switch off at the mainnet deploy until the keeper's basket passes are armed.

## 13. Statements (approved by the owner, 2026-12-14 16:15 UTC)

**Canonical (vault), as approved.** VLT-120 and VLT-124 change, and VLT-164 is new; `docs/CanonicalSpec/vault.md` carries them, with their record rows.

VLT-120, the body becomes:

```
A position lien is the vault's record of what it holds for one side of one position:
an open offer, a loan's collateral, or a rental's prepayment.
It names the position, the asset, its token id and the amount (for a basket, each of its assets
with its amount, VLT-164); this side's position token and, once there is one, the other side's;
and the budgets of VLT-019.
A collateral lien also records, from the terms its owner committed: the principal still owed,
the loan-to-value limit it opened under (for a basket, one for each asset), what VLT-016 needs,
and the earliest time the collateral may be taken for a missed due date.
```

VLT-124, the body becomes:

```
The fill moves principal only within the amount set aside and the slot's exposure cap, in
the asset set aside, before the slot's end date, for a loan whose collateral is under a lien
in a genuine vault, in the slot's collateral asset, or for a basket slot in assets it names.
The collateral must cover the principal at the slot's own loan-to-value limit (for a basket,
each asset at the slot's limit for it, VLT-164), by the vault's own read of the price guard.
A pair slot never fills a basket. A fill never touches free balance outside the amount set aside.
It pays no one but the borrower's side and the payees of its budgets (VLT-019).
```

VLT-164, new, in section 2.3:

```
### VLT-164 · rule

**Who:** the vault that holds a loan's collateral.
**When:** the loan's collateral is a basket of two or three assets.

A basket's collateral lien names each asset with its own amount and loan-to-value limit.
Its assets are fixed when the loan opens: an amount may rise or fall, and no asset is added
or dropped while the loan is open.
What it covers is the sum, over its assets, of each one's value by the price guard times that
asset's own limit. It is never valued at one price for the whole.
A part release (VLT-128) of any asset is judged on that sum, and none is made while any of its
assets has no price or a price the guard does not vouch for.
A close-out in kind (VLT-143) records its split for each asset (FCL owed: the share of each).

- **Tests owed:** the defaults for a rule, with a part release at the edge of the sum, with each
  asset in turn unpriced and not vouched for, and with a fourth asset refused.
```

The lien model gains two refusals: "Add to it" is refused for a new asset on a basket's lien (VLT-164), and "Release in part" is refused for a basket while any of its assets has no price or one the guard does not vouch for (VLT-164). The glossary gains "basket": a loan's collateral of two or three assets under one lien (VLT-164).

VLT-128, VLT-129, VLT-130 and VLT-142 stay as they are: a basket has one lien, so "its own lien" in each reads the same.

**Not yet canonical (offers, close-out, loans).** Sections 3.1 to 3.9 are the intended behaviour for those domains. They go on the owner's list of specification lines and enter the canonical folder when those domains are drafted.

## 14. Amended 2026-12-15: adding an asset to a live loan

The owner approved on 2026-12-15 (01:51 UTC) that a borrower may back a loan with collateral released from another of their own loans, in an asset that loan's lender accepts, without selling it, and may split it over several loans. The security review answered at 01:58 UTC, and the owner approved the statement text at 02:00 UTC. It is a later part of the basket branch, built after the core basket passes the security review.

**14.1 The lender's acceptance**

- A list of assets, each with the lender's own limit (1 to 10,000 basis points, never zero), named "accept these added assets later". Off by default and never preset.
- Kept in its own records, one per lender offer, one per slot (pair and basket) and one per loan, never in the offer or slot structs. Set by a lender offer's creator while it is open, by the slot's owner, and by the loan's lender-side holder. A borrower's offer never carries a list: its creator is the borrower, so a loan opened from one starts with the acceptance off, and only the lender-side holder may turn it on. At opening the loan's record is copied from the lender's offer or slot; a change to a slot's list reaches only later fills.
- It is the lender's standing permission, not a term the borrower relies on: it is not bound into the borrower's accept terms. Signed offers do not carry it in the first version; the lender-side holder may set it on the loan.
- It may be withdrawn at any time, and it lapses on any change of the lender-side holder and on any lock of that holder's account. A leg already added stays. Every change emits an event naming who.

**14.2 Adding a leg**

- One entry, the borrower-side holder's own call, by hand. No keeper pass, standing instruction or shared top-up ever reaches it. A flagged holder is refused.
- The source is the holder's own free vault balance (the Ready rule; a lock refuses), or the holder's wallet by one exact single-use signed pull, never a standing allowance. In practice it is collateral released from another of the holder's loans within that loan's own limits (VLT-128), so one released amount may be split over several loans, each part under one loan's lien. One unit never backs two loans (VLT-129, VLT-130).
- The add reads the loan's list again at its own call. It is refused unless: the switch is on; the asset is on the list; the loan holds fewer than three legs; the asset is not already a leg and not the lending asset; it is an ERC-20 the price guard vouches for, with its own pause off, and not a position token; every existing leg's price is vouched for; and the new asset's pair with the lending asset is calm (PRC-641).
- Its limit is the lower of its tier's limit in force, concentration included, and the lender's listed limit. Its tier is recorded at the add and may only tighten later (#4422). It counts in its asset's pledged total.
- The vault adds the asset to the loan's one collateral lien, on the holder's own call that the vault verifies, never on a figure the platform asserts. The most the loan can owe (VLT-016) does not rise. Per asset, what is under liens never exceeds the vault's balance.
- After an add, no partial withdrawal of any leg is made until the added asset's pair with the lending asset is calm (PRC-641) on two hourly checkpoints both written after the add. Calm means the full calm test at the release: the guarded price now against both later checkpoints, on the added asset's pair and on the pair of the leg being released, as every release already requires. It covers every leg added in the last two checkpoint hours, and each add starts the count again for the whole loan. Releases are sized at the lower of the guarded price and the last checkpoint. So a leg added at a moved price cannot release a sound one, and a price that moves after an add delays releases only until two calm checkpoints follow.
- The health factor can only rise. Borrowing power can fall, where a small leg in a deeper tier holds the weakest-leg limit (3.2).
- One event at the transfer: the loan, the asset, the amount, where it came from, its limit, its tier and who added it.

**14.3 A loan with one collateral asset becomes a basket**

- The add moves the loan's single collateral into its leg record and sets its kind to basket, through `LibLoanCollateral`, the one writer. The first leg keeps its opening limit and tier. The loan's legs are stated once, as `BasketLegsOpened` does at opening.
- From then every route the first version refuses for a basket (3.9) is refused for this loan too, for both sides.
- The add is refused while anything is open on the loan that a basket refuses or that reads the single shape. The rule is one positive list in `LibLoanCollateral` of the open items a basket carries (the payment reserve, a collateral reserve naming a leg, the exit instruction), and a predeploy check that every per-loan record is declared basket-safe or blocking. An undeclared record blocks the add, and the list is checked again at execution, so an earlier step in the same multicall that opens a blocking item stops the add. A floating, class, NFT, rental or no-price loan never converts.

**14.4 The switch, and what each side sees**

- Its own switch, shaped like the basket switch: on only through the timelock, off at once by ADMIN or the pause guardian, off stopping new adds only. Off at the mainnet fresh deploy; on after a testnet rehearsal.
- The borrower's preview lists every route the conversion closes, with the health factor and the borrowing power before and after.
- The lender's loan view shows the acceptance and each asset added; the lender's sale screen says the acceptance lapses on a sale; the position's worth shows each leg with its tier and limit.

**14.5 Downstream and size**

- Keeper: no new pass; a loan's kind can now change while it is open, so every pass reads the kind each run. Indexer: the acceptance's events, the leg added, the loan become a basket, `collateral_legs` updated while the loan is open, one migration. App: the offer and slot toggle (off, facts only), the lender's views, and "add as a new leg" with its preview on the move screen (#4533).
- About 900 to 1,350 contract lines, 2,800 to 3,800 test lines, 750 to 1,300 lines in the keeper, indexer, lib and app; about three weeks on the basket branch across four builders.

**14.6 Alternatives considered**

- Adding a third leg only to a loan that opened as a basket: smaller, with no conversion, but it misses the case the owner asked about, since most loans open with one asset.
- The lender signing each add: refused, as a slot's lender is not present; the standing acceptance can be withdrawn at any time instead.
- Binding the list into the borrower's accept terms: refused, as the lender may withdraw it anyway, so it would give the borrower nothing lasting and change the accept terms' typed data.
- Selling the spare into the other loan's asset: stays a later step after launch.
- Judging health across a borrower's loans together: refused (VLT-129, VLT-130).

**14.7 Recommendation and statements**

Build it as one later part of the basket branch after the core passes the security review, with the conversion of a single-asset loan, its own switch off at mainnet, and the acceptance off by default and never preset.

Statements: VLT-164 (lines 2 and 3) and VLT-120 (one line) changed, VLT-165 new, approved by the owner on 2026-12-15 at 02:00 UTC; `docs/CanonicalSpec/vault.md` carries them, with their record rows. The lien model's "Add to it" and "Release in part" cite VLT-165. VLT-121, VLT-129, VLT-130 and VLT-142 are unchanged. Section 13 above is the text as first approved on 2026-12-14.
