# Basket loans: two or three collateral assets in one loan

**Status:** design for the builders, from card #4537. The owner decided on 2026-12-14: baskets are built before the tag (15:01 UTC), with an admin switch (15:02), all of it finished on one branch before it goes up (15:21), and each part reviewed on that branch (15:23). The owner approved the statement text in section 13, the weakest-leg share W and the one read rule on 2026-12-14 at 16:15 UTC; the canonical folder carries the statements from the same pull request as this design. No code yet.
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
- The legs are fixed at opening. A leg's amount may grow (add collateral) or shrink (a partial withdrawal, a sale). No leg is added or dropped while the loan is open. A leg sold to nothing stays a leg with nothing in it.

**3.2 Value and limits**

- Each leg's opening cap is the lower of its tier's cap in force (through `CollateralConcentrationFacet`, concentration included) and the lender's own cap for that asset.
- Borrowing power is the sum, over the legs, of each leg's guarded value times its own opening cap, with one limit applied tier by tier, from the deepest tier present down: each tier's legs count at most W / (1 − W) times what the tiers above it count, where W is the weakest-leg share. With legs in two tiers, let S be the deeper tier's part and T the other's: borrowing power is S + min(T, W / (1 − W) × S). With legs in three tiers, the middle tier counts at most W / (1 − W) times the deepest tier's part, and the thinnest at most W / (1 − W) times the sum counted for the two above it. So a leg in a lower tier never lifts the limit on a deeper one, and a leg added below every other adds at most its own capped value. The other side of the rule: a small leg in the deepest tier holds the deeper-tier limit for the others, so it can lower the basket's borrowing power; the app shows that figure before the borrower signs. Where every leg is in one tier, the limit does not bind.
- W: **50%**, a bounded setting (25% to 75%, ADMIN through the timelock). The owner approved it on 2026-12-14 at 16:15 UTC, with the limit in its two-tier form. The tier-by-tier form for three tiers replaced the first draft after review the same day, and the owner approved it on 2026-12-15 at 01:43 UTC; it changes no two-tier figure.
- Borrowing power is read at opening and at every partial withdrawal.
- The health factor is the sum, over the legs, of each leg's guarded value times its own tier's liquidation line, divided by the debt. The weakest-leg limit does not apply to it: the health factor measures what the collateral can cover now.
- Each leg counts in its own asset's pledged total, as a single-asset loan does, so concentration and the exposure limit read the same figures.

**3.3 Prices**

- No price and a price the guard does not vouch for are two cases, and a basket treats them as a single-asset loan does, leg by leg.
- While any leg's price is not vouched for, the loan takes no new borrowing, no partial withdrawal and no close-out step, until the price is vouched for again. Adding collateral and repaying stay open.
- A leg is never read as worth zero.
- A leg that has lost its price (its feed retired) is sold last and handed over last: see 3.5.

**3.4 Selling a basket**

This covers liquidation, the time-based default, the periodic interest sale, swap-to-repay and the exit instruction.

- A basket has one liquidation entry, and the chain decides its form, never the caller. It opens while the health factor (3.2) is below 1. Below the closing line (**0.90**, a bounded setting from 0.80 to 0.95, ADMIN through the timelock; the owner approved the number on 2026-12-15 at 01:43 UTC), the step closes the loan. Above it, the chain first previews a partial one, up to the partial-liquidation close factor in force. If the preview finds no leg sale that raises the health factor, or shows the health factor still below 1 after the partial, the step closes the loan at that health factor. Otherwise the partial runs, and if a leg sale in it would lower the health factor after all, the same call goes on as a step that closes the loan. So a basket at 0.95 whose deepest leg cannot sell within its floor, and whose thinner leg cannot raise its health, closes in the same call. Every single-asset liquidation entry refuses a basket by name. The time-based default always closes the loan. A full swap-to-repay and the exit instruction's close are the borrower-side holder's own choices.
- The chain sets the order of sale, never the caller: the deepest tier first, ties to the larger value.
- Each leg is sold under its own sale floor (`SaleFloorFacet`, by that leg's tier and that leg's pair with the lending asset). The tier is the one the leg had at opening, which a later tier change may only tighten (#4422).
- Each leg is sold to need: the sale stops once what the step needs is covered. The next leg is touched only for what is left.
- Where the step leaves the loan open (the partial part of a liquidation, the periodic interest sale, a partial swap-to-repay and the exit instruction's reduce), the health factor is read again after each leg is sold, and a leg sale that would lower it is refused, as a partial step on a single-asset loan is. A step that closes the loan (a liquidation that closes it, the time-based default, a full swap-to-repay and the exit instruction's close) sells each leg to need under its own floor without that check: no loan is left whose health factor could fall, and on a loan worth less than its debt any sale at a fair price lowers it.
- On a step that closes the loan, once the need is covered the selling stops, and what is left of every leg returns in kind to the borrower position holder's vault, released from the lien. Nothing more is sold than the step needs.
- The caller's reward is reckoned on each leg's proceeds and capped once, over the whole close-out, as today: at most 3% of the smaller of the proceeds and the debt.
- A leg whose every sale route fails is never passed over for a thinner one, on any step. On a liquidation or the time-based default, the selling stops there and the whole loan goes to the in-kind close-out (3.5): what the legs already sold in that call raised stands, and the split covers what is still owed over what is left of every leg. On any other step (the periodic interest sale, a swap-to-repay, the exit instruction), the step is refused, naming the leg, and nothing is sold. The periodic interest sale is a forced step, not the holder's own: when it is refused this way, the keeper does not retry it every block but leaves the loan to its default, and no later leg is sold instead.
- One event per leg sold or returned, at the transfer: the loan, the leg's asset, the amount, where it went and why.

**3.5 The in-kind close-out**

- The split records, for each leg, the lender's side's slice, the treasury's share and the rest, by the single-asset rule applied leg by leg.
- The lender's slice is taken from the priced legs in proportion to their value. A leg with no price gives to the slice only what the priced legs could not cover, and then whole, as a single-asset loan with no price does.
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
- Testnets: on. Mainnet at the fresh deploy: **recommended off**, turned on through the timelock once the keeper's basket passes are armed and the first week of single-asset loans has run clean.

**3.9 What the first version carries**

Carried:

- Opening by offer accept, match, signed offer and basket slot fill.
- Full and partial repayment.
- Adding collateral to a leg. Partial withdrawal from a named leg, the whole loan read again.
- The standing top-up: a basket loan is a borrowing of its own, and its collateral reserve names one of its legs' assets.
- The exit instruction and swap-to-repay, in the chain's order.
- The periodic interest sale, liquidation and the time-based default.
- The in-kind close-out and claims.
- Preclose.
- The lender's sale by listing, and by direct sale into a buy offer that names the basket's assets.

Refused in the first version, each by name (`BasketNotSupported(route)`) and stated in the app: the instant market, classes (#4163), the rate reference series, the advance (#3760), the takeover and the sale to a buying slot, the internal match, offset, obligation handover, refinance, the in-place extension, consolidation, the shared top-up between loans (#4534), the collateral swap (#4191) and repayment by selling a vault token (#4210). Each can follow after launch on demand.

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
- The lien's assets are fixed at opening; an attempt to add a new asset to it is refused.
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
