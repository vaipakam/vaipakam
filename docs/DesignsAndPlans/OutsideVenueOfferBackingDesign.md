# A waiting offer's backing held in an outside venue: design

**Status:** owner decision 2026-12-09, 17:25 UTC: the outside-venue holding of `OutsideVenueHoldingDesign.md` is extended to posted offers on both sides, as one design. A lender's open offer may hold its principal in a venue from the published list while it waits, and a borrower's open offer may hold its collateral there while it waits. A fill brings back what it draws in the same transaction, before the loan opens, and a loan's collateral is never placed. It is built in the round after the first venue build (#4168 stays the lending balance only). One choice is open for the owner: how the margin meets an offer's stated figures (4.3). The recommendation is stated there. A security review like the one of 2026-12-02 is owed before the build. Design first, no code yet. Reaches a chain by fresh deploy. Card: #4400 (contracts); the keeper, app and governance parts are listed there and open as cards when the build starts.
**Related:** `OutsideVenueHoldingDesign.md` (the venue list, the adapter, the readings, the haircut, the gas rules, everything this reuses), `LendingBalanceDesign.md`, `InstantMarketDesign.md`, `VaultOutflowPolicyDesign.md`.
**Base:** read on main at `cb05c9f303`.

## 1. The question

The first venue design lets a lender hold the money they set aside to lend in an outside venue, and brings it back at a fill. It left out a posted offer's backing: a lender's posted offer holds its principal in the lender's vault, and a borrower's posted offer holds its collateral in the borrower's vault, each under the offer's own lien, and that money earns nothing while the offer waits.

The owner asked whether a borrower may place their waiting collateral too, and whether it can be brought back inside the step that opens the loan. It can, with the same machinery, and with one line that does not move: nothing that backs an open loan is ever in a venue. A liquidation must never depend on an outside venue paying on time.

## 2. The rule

1. **Waiting only.** The backing of an open offer may be placed while the offer waits for a counterpart. A loan's collateral is never placed, and no step during a loan calls a venue for it.
2. **Two shapes of offer.** An open lender offer for an ERC-20 loan (its principal), and an open borrower offer for an ERC-20 loan with ERC-20 collateral (its collateral). Not a refinance offer, an offset offer, an offer posted to take over an obligation, a lender's sale listing, a collection offer's parent, a signed offer (it has no backing until it fills), or an NFT rental.
3. **The same venues and the same rules.** The venue list, its settings (cap, share of the venue, margin, smallest placement, return gas, rise bound, haircut), the stop, "not counted", the readings, the adapter, the measured movements and the code check are those of the first design (its 4.1, 4.4, 4.8). A borrower's collateral can be placed only where a venue is admitted for that asset.
4. **One venue per offer.** An offer's backing is held in at most one venue at a time, so a fill asks at most one venue per offer.
5. **The owner chooses.** Nothing is chosen for them and nothing is pre-selected. Off until chosen.
6. **What counts is stored, never read from the venue.** It is what was placed less the venue's margin, and it only ever falls until the owner places more. An offer's stated figures never change because of a placement (4.3, the recommended answer).
7. **A fill brings back what it draws, and measures it.** Before any step of the fill that touches the offer's lien or moves its asset, exactly the part of the fill's draw that the vault does not hold is brought back. A loan opens only on what arrived. If less arrives, the fill does not use that offer: a single-source fill is refused by name, and an instant borrow skips that source and reports it. The offer stays open, and nothing of the attempt remains.
8. **No route fills a placed offer from other money.** The one writer of an offer's lien refuses a fill's draw above what the vault holds under that lien. A route that does not bring back is refused by name, so it can never use the owner's free balance in place of the money held outside.
9. **Ending an offer never calls a venue.** A cancel, an expiry, a close as dust or a fill in full leaves what is still held outside as the owner's own holding. It counts for nothing, and the owner brings it back when they choose.
10. **Bringing back is always open to the owner**, as in the first design: paused, asset paused, flagged, venue stopped or removed, closing network, locked account.
11. **A lock ends the placement.** On a lock, every holding of the account's open offers stops counting toward its offer. It counts again only when the owner brings it back into the offer.
12. **The offer's token does not move while a holding is open.** The owner brings the money back first.
13. **The platform takes nothing.** No fee on placing or bringing back, no referral code, no commission.
14. **Its own master switch**, off in the contract.

## 3. What exists today that this builds on

| Part | Where | Used for |
| --- | --- | --- |
| One lien per open offer, over a lender offer's principal or a borrower offer's ERC-20 collateral, in the creator's vault | `LibEncumbrance.createOfferPrincipalLien` and its decrement and release, hosted on `EncumbranceMutateFacet` | The backing that may be placed, and where it returns |
| The fill routes of a posted offer | The direct accept (`OfferAcceptFacet`), the match core (`LibOfferMatchExecute`, which the keeper match, the signed-offer match and the instant borrow's offer fills all run) | Where the return is made |
| The venue list, the holding record, the adapter, the return with its gas check, the readings, the haircut | `OutsideVenueHoldingDesign.md`, built by #4168 | Reused whole |
| The bounds on returns per transaction, and on sources in a transaction that makes a return | The first design, section 5 | Applied to offer returns too |
| The offer token's move check | `VaipakamNFTFacet.checkPositionTransfer` | Rule 12 |
| The lock and what it ends | VLT-421, VLT-422 | Rule 11 |

## 4. Design

### 4.1 Placing an offer's backing

- **Place** moves part of an open offer's backing from the vault into the offer's venue. The vault receives the shares. The offer's lien falls by the amount placed (the money is no longer in the vault), and the offer's holding records what arrived.
- **Who.** The owner of the vault that backs the offer, while they hold the offer's token, or a signer where the account has signers.
- **Asked of a placement**, as in the first design: the opening rule, the sanctions screen for the owner and the caller, the platform's pause, the asset's pause, a lock on the account, the venue's state and limits. Also: the offer is open and of a shape in rule 2, and the offer's backing after the placement still covers its stated figures (4.3).
- **Bring back** moves an amount from the venue into the vault. While the offer is open, what arrives joins the offer's lien. Once the offer has ended, it joins the owner's free balance.
- **Release the shares** takes shares out of the holding and leaves them in the vault as the owner's free balance of the share token, as in the first design. While the offer is open, a release is refused where the offer's backing would fall below its stated figures; the owner lowers or cancels the offer first.
- A placement, a bring back and a release are single movements through the vault's outcome-judged swap and the adapter. No new way out of a vault is added.

### 4.2 The record of an offer's holding

Per offer: the venue, the shares, what was placed, and what counts. The rules of the first design's 4.3 apply unchanged: what counts rises at a placement by the amount less the venue's margin in force, never rises in any other way, falls in proportion when shares leave, and nothing an outsider can do lowers it.

The offer's **backing** is what its lien holds in the vault, plus what its holding counts less the venue's haircut, plus nothing where the venue is marked "not counted" or the holding has stopped counting (rule 11). It is computed from stored figures only. Every reader that sizes a fill of the offer reads it: the previews, the book's figures, the keeper feed, the market ledger.

### 4.3 The margin and the offer's stated figures (the open choice)

A placement counts less than it moved, by the margin (0.5% by default). An offer states a figure the counterpart relies on: a lender offer its principal, a borrower offer its collateral. So after a placement, the backing is below the stated figure by the margin of what was placed, unless something makes it up. There are three ways to meet that.

**(a) The stated figures never change, and the owner adds the margin (recommended).** A placement takes the margin's worth from the owner's free balance into the offer's lien in the same step, and is refused where the free balance is short. The backing then covers the stated figure exactly, every check reads the stated figure as today, and the value floor, the health factor and the loan-to-value of a fill are judged on a figure that what counts fully covers. The extra comes back with the rest of the lien when the offer ends. The counterpart never sees a figure change under them.

**(b) The stated figures shrink to what counts.** A placement lowers the offer's principal or collateral to the backing. Nothing more is set aside, but the counterpart sees a lower figure than the owner typed, a borrower offer close to its limit may stop filling, and an offer's terms would change by a step that is not a change of terms.

**(c) No margin on an offer.** A fill asks the venue for the whole shortfall at the placed figure. A venue that rounds or charges on exit then returns short at the first fill after a placement, and the offer is passed over. It trades a small amount set aside for fills that fail for a reason the owner cannot see.

Under (a), a haircut set by the pauser lowers the backing below the stated figure. The offer then fills only within the backing: a lender offer up to it, a borrower offer only for fills whose collateral it covers. The previews say so before any venue is called, and the owner brings back or adds to restore it.

### 4.4 At a fill

One host makes every offer return: `returnForOfferFill(offerId, draw)`, a self-call only the Diamond may make, beside the lending balance's return of the first design.

1. If the offer's lien covers the draw, nothing happens. An offer with no holding pays one comparison more than today.
2. Otherwise the shortfall is asked of the offer's venue, no more than what the holding counts less the haircut. If the holding cannot cover it from stored figures, the fill does not use the offer, and no venue is called.
3. The gas check of the first design runs first: where less gas remains than the venue's return gas and the cost of finishing, the whole call reverts with a named error and no source is skipped. The transaction's one price read per asset is taken before the first venue call. The code check runs before the call.
4. What arrives is measured. If the shortfall arrived in full, the offer's lien rises by it, and the fill goes on exactly as today: from here every route finds the offer as if nothing had been placed. If it did not, the host refuses by name, naming the offer, the venue and the shortfall, and nothing of the attempt remains.

Each route calls the host before its first step that touches the offer's lien or moves its asset, and treats the refusal as it treats any refusing source:

| Route | The offer | A refused return |
| --- | --- | --- |
| Direct accept | The accepted offer, a lender's or a borrower's | Refused by name; the offer stays open |
| A keeper's match of two posted offers | Each offer, lender side first | Refused by name; both offers stay open |
| A keeper's match of a signed offer against a posted one | The posted offer | Refused by name |
| An instant borrow | Each lender offer among the sources | That source is skipped and reported; the borrow goes on with the others and reverts only below the borrower's stated least |

The direct accept and the match core are the two places the call sits. The signed-offer match and the instant borrow's offer fills run the match core, so they carry it without a call of their own.

### 4.5 No route fills a placed offer from other money

The one writer of an offer's lien gains a form for a fill, which takes the amount the fill draws and refuses a draw above what the lien holds (`OfferBackingHeldOutside`, naming the offer, the lien and the draw). Every fill that today releases an offer's lien in full or lowers it uses that form; a cancel, an expiry and a close as dust keep the plain release.

That is the guard for every route at once, including the routes this design does not carry the return to: a direct sale of a loan into a standing lender offer, an obligation handover into a borrower's offer, and a collection fill. On those routes a placed offer is refused by name, and the owner brings the money back first. Without the guard, such a route would release the lien and draw the fill from whatever the vault holds, which could be money the owner never committed to the offer.

### 4.6 When an offer ends

- A cancel, an expiry, a close as dust and the last fill of an offer never call a venue.
- What is still held outside becomes the owner's own holding with no offer. It counts for nothing toward any fill, and it is not collateral: the loan's collateral is the amount that arrived, under the loan's own lien in the vault.
- The owner brings it back into free balance, or releases the shares, at any time. The app shows it as money still held outside and offers the step.
- The margin set aside under 4.3 (a) returns to free balance with the rest of the offer's lien, by the release as today.

### 4.7 A change to an open offer

- **Raising** an offer's amount takes the new money into the lien as today.
- **Lowering** it releases from the lien only, never calls a venue, and is refused where the lien would fall below what the backing must still cover. The owner brings back first.
- Any change keeps the backing at or above the stated figures.

### 4.8 A lock, a recovery, the offer's token, a flash loan

- **A lock** stops every holding of the account's open offers from counting toward its offer, at once, with no venue call. The offer's fills are refused under the lock anyway (VLT-422). After an unlock, a holding counts again only when the owner brings it back into the offer. A placement set by a suspected key never becomes fillable again by itself.
- **A recovery route** treats an offer's holding as the offer's backing. The recovered account's offers are cancelled, the holdings end with them, and the holding record ends at zero for any shares that leave the vault, as in the first design's 13.
- **The offer's token** does not move while its offer has a holding open. The token's move check refuses it by name, and the owner brings the money back first. Without this, a buyer of the token would own a backing that sits in another person's venue holding.
- **A flash loan** never reaches an offer's backing: an offer's lien is never lent for one transaction, and the flash path never calls a venue.

### 4.9 Conditions

As the first design's 4.9, with one row more: a fill of a placed offer under a lock is refused by VLT-422, and its holding has already stopped counting.

### 4.10 Records and reads

- One event for each movement, as in the first design, naming the offer in place of the amount set aside to lend: placed, brought back, returned for a fill (with the loan), released, stopped counting by a lock.
- Views: an offer's holding and its backing; the owner's holdings with no offer. Every preview that sizes a fill of an offer reads the backing from stored figures, calls no venue, and marks a fill that needs money back from a venue.

## 5. Gas

The figures of the first design's section 5 apply.

- A fill whose offer needs nothing from a venue costs what it costs today, plus one comparison.
- A fill that needs a return adds the platform's part (about 100,000 to 130,000) and the venue's own return, and must hold the full return gas in hand (at most 600,000).
- **A direct accept** makes at most one return. It fits on every network.
- **A match of two placed offers** makes two returns. By the first design's arithmetic it is expected to fit: one source's measured cost (7,047,000), the price read kept in hand (500,000) and two returns at the largest return gas (about 730,000 each) come to about 9.0 million, under the 13,421,772 line of a 16,777,216 limit. The suite measures it before any bound is set. The bound on returns per transaction is set per network from that measurement; on a network where it is still 1, such a match is refused by name and both offers stay open.
- **An instant borrow** follows the first design's bounds unchanged: on the networks with the smallest limit, a borrow that needs money back from a venue is a borrow from one source. A lender offer that needs a return counts as such a source.
- New gas-suite rows: a direct accept with a return on each side's offer, a match with one return, a match with two returns, an instant borrow from one placed lender offer, a refused return.

## 6. What can go wrong, and what is done about it

| Case | Answer |
| --- | --- |
| The venue cannot pay at a fill | The fill does not use the offer, the offer stays open, and the owner keeps it. A loan never opens short |
| A borrower's venue is made to fail at a fill, again and again, so their offer is never filled | The owner sees each refused return, and brings the money back. Nothing is lost; the offer only waits. The keeper alerts on repeated failed returns from one venue, as in the first design |
| A route without the return reaches a placed offer | Refused by the lien's writer (4.5). It never draws other money |
| A venue that has lost value | The pauser's haircut or "not counted" lowers the backing at once; fills are then sized within it, before any venue is called. The loss is the owner's, as stated when they chose |
| Collateral in a venue during a loan | Cannot happen: the fill brings back what the loan draws before the loan opens, and nothing a loan holds is ever placed |
| What remains outside after the last fill | It is the owner's own money, counts for nothing, and is not the loan's collateral. The owner brings it back |
| The offer's token is sold while its backing is outside | Refused by the token's move check (4.8) |
| A suspected key placed the backing and the owner locks the account | The holding stops counting at once and counts again only on the owner's own bring back (4.8) |
| The sender of a fill gives too little gas so that a return fails | The whole call reverts and no source is skipped, as in the first design |

**What stays true**, beside the first design's list: no open loan's collateral is held in a venue; an offer's backing never counts above its stated figures' cover from stored figures; and no fill of an offer draws more from the vault than the offer's lien held after its own return.

## 7. Size, time, who builds, and the switch

- **Size (estimate).** About 600 lines of contract on top of #4168: the offer holding and its host, the fill form of the lien's writer at its call sites, the return at the direct accept and the match core, the previews, the token's move check, the lock, and the end of an offer. No change to the vault's code.
- **Time (estimate).** One and a half to two weeks for the contracts with their tests and review rounds, in the round after #4168. Before the baseline tag.
- **Who builds.** The contracts: the builder of #4168. The keeper's alert on repeated failed offer returns: the keeper builder. The owner's screens, the borrower's choice and the guides: the indexer and app builder. The launch row: governance.
- **The switch.** Its own, off in the contract, beside the first design's. Recommended on at mainnet together with the first, where a venue is admitted for the asset.

## 8. What the app and the guides must say

The first design's section 8 applies to both sides. In addition:

1. **To a borrower who places collateral:** the collateral is brought back in the same step that opens the loan; if the venue does not pay it back then, the offer is not filled and stays open; during the loan the collateral is in the borrower's own vault and nowhere else.
2. **What the choice costs:** the margin set aside (under 4.3 (a)), and that a fill needing money back from a venue uses more gas and, on some networks, is a fill from one source.
3. **After the offer ends:** what is still held outside is shown as the owner's own money held outside, with the step to bring it back.
4. **The borrower guide** gains a line: a borrower who wants their collateral to earn during the loan can choose collateral that earns by itself, such as a liquid staking token or a wrapped, non-rebasing venue share, where it is accepted as collateral under the normal price and depth rules. Such a token carries its own risks, which the guide names, and the platform adds no step for it.

## 9. Statements

Drafted for the owner's approval as text, beside the drafts of the first design. In summary:

- **The platform's rule on outside venues (PLT-010)** gains what backs the owner's open offer as a second source of the holding exception, and says that neither exception places a loan's collateral.
- **The principles page, what P3 does not say**, names the open offer's backing beside the amount set aside to lend.
- **Vault statements owed with the first design's** gain an offer's holding: what may be placed, the return at a fill and the loan opening only on what arrived, the lien's fill form, the end of an offer, the lock, and the token's move.

## 10. Tests

1. A placement of each shape: the vault's asset falls by the amount, the shares arrive, the offer's lien falls by the amount and rises by the margin from free balance (4.3 (a)), and the backing equals the stated figure.
2. A placement refused: an offer of each shape in rule 2's exclusions, a second venue for the same offer, a free balance short of the margin, a lock, and each refusal of the first design.
3. A direct accept of each shape whose lien covers the draw makes no venue call.
4. A direct accept of each shape with a shortfall brings back exactly the shortfall, measured; the loan opens on the stated figure; the loan's collateral is all in the vault under the loan's lien.
5. A venue that reverts, returns short, charges on exit, or uses its full return gas, on each route: refused by name on the direct accept and the match, skipped and reported on the instant borrow; the offer stays open with its figures unchanged; no state of the attempt remains.
6. A fill sent with too little gas for a return reverts with a named error, and no source is skipped.
7. A match of two placed offers: both returns made, measured; on a network whose bound is 1, refused by name with both offers open.
8. Each route that does not carry the return (a direct sale into a lender offer, an obligation handover, a collection fill) refuses a placed offer by name, and never draws the owner's free balance.
9. A cancel, an expiry, a close as dust and a last fill call no venue; what remains outside counts for nothing and is brought back into free balance.
10. A lowering of an offer that would leave the backing short is refused; a raise takes the new money into the lien.
11. A lock: every holding of the account's open offers stops counting; after the unlock, a holding counts only after the owner's bring back.
12. The offer's token does not move while a holding is open, and moves after the bring back.
13. A haircut lowers the backing; a fill outside the backing is refused before any venue call; the previews say so.
14. A recovery route ends each offer's holding at zero for the shares that leave.
15. The first design's balance statement holds after a random sequence of every step of both designs, with the addition that no open loan's collateral is held in a venue.
16. The gas rows of section 5, each within its budget.

## 11. Alternatives considered

1. **Leave posted offers out.** The first design's choice for its first build. Kept for that build; this design is the round after it.
2. **Bring back a borrower's collateral after the loan opens, or keep it in the venue during the loan.** Refused: a liquidation would depend on an outside venue paying on time, and venues are often full or paused when prices fall.
3. **A return in each route, written route by route.** Refused for one host and one guard at the lien's writer: a route added later that forgets the return is refused by name instead of drawing other money.
4. **Bring back the whole holding at a fill.** Refused: it asks more of the venue's liquidity than the loan needs and fails fills that could have opened. The fill asks for exactly what it draws.
5. **Bring back what remains outside when an offer ends.** Refused: a cancel or an expiry by anyone would run a venue's code and its gas. It stays the owner's, and the owner brings it back.
6. **Several venues per offer.** Refused for now: more returns per fill and more gas. One venue per offer is enough for a single commitment.
7. **The stated figures shrink to what counts (4.3 (b)), and no margin on an offer (4.3 (c)).** Set out in 4.3, with the reasons.
8. **Let the offer's token move with its holding.** Refused: the token's buyer would own a backing held in the seller's venue holding, in the seller's vault.

## 12. Recommendation

Build it as designed, in the round after #4168, on the first design's machinery: one venue per offer, a stored figure with a margin, one return host called by the direct accept and the match core, the lien's writer refusing any fill that draws above what the vault holds, nothing during a loan. For the open choice, take 4.3 (a): an offer's stated figures never change, and the owner sets aside the margin, which returns when the offer ends.

## 13. For the security review

The review of 2026-12-02 settled the venue machinery. For this design it is asked to look at: the guard at the lien's writer as the one fail-closed seam (4.5), the order of the return before every lien step on both sides of a match (4.4), the end of an offer with money still outside (4.6), the lock and the token's move (4.8), and repeated failed returns against one borrower's offer (6).
