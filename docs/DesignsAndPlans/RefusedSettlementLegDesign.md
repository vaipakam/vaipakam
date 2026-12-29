# A settlement leg the token refuses (#3669)

Status: decided (owner, 2026-11-15: "lien in place, close the loan"). Builds
the blacklistable row of
[`WeirdErc20HardeningSweepDesign.md`](WeirdErc20HardeningSweepDesign.md):
the other party's settlement and the loan's terminal state complete even when
a token refuses to move one leg.

## 1. Why

Some tokens let their issuer freeze an address, or pause every transfer. A
settlement step that moves a leg into a vault the token has frozen reverts,
and today the whole step reverts with it. Two cases came out of the #1220
matrix (`contracts/test/WeirdErc20MatrixTest.t.sol`):

- **Repay.** The borrower's repayment goes from the borrower's wallet into the
  lender's vault. If the lending asset freezes the lender's vault, the
  borrower cannot repay, so the loan runs past grace and defaults on the
  borrower's collateral, through no act or fault of the borrower.
- **In-kind default.** The collateral goes from the borrower's vault to the
  lender's vault. If the collateral asset freezes the borrower's vault, the
  default reverts and the loan never reaches a terminal state.

The rest of the matrix held. A frozen wallet only holds up its own
withdrawal, a paused token holds up every step until it resumes, a
false-return token is refused, and a rebase down fails visibly.

## 2. The rule

When a forced or terminal settlement step cannot move a leg to its payee,
the leg stays in the payer's own vault, under a lien for the payee, and the
step completes. The loan reaches its terminal state. The payee's claim
releases the leg from the payer's vault when the token allows the move.

Nothing waits in the Diamond. Users' funds stay out of the Diamond, and the
same rule already governs the fallback custody since #1566 S2b.

What parks, and what does not:

| Step | Leg | On refusal |
| --- | --- | --- |
| Full repay | borrower wallet to lender vault | parks in the borrower's vault for the lender side; the claim releases it |
| Partial repay, periodic interest from the payer | payer wallet to lender vault | parks in the payer's vault as a held record for the lender position (#3396) |
| Interest paid from a wallet (anyone) or from the holder's payment reserve | Diamond to lender vault | parks where the money came from: the paying wallet's owner's vault (created if it has none), or the reserve holder's vault, as a held record (#3396, second ruling) |
| Internal match interest | the paying loan's borrower vault to lender vault | parks in the paying loan's borrower's vault as a held record (#3396) |
| Periodic forced sale, partial liquidation, swap-to-repay partial settlement | sale proceeds on the Diamond to lender vault | parks in the stored borrower's vault as a held record (#3396) |
| Rental servicing from the borrower's vault | borrower vault to lender vault | stays in the borrower's vault as a held record (#3396) |
| Preclose direct | borrower wallet to lender vault | parks in the borrower's vault for the lender side (#3396) |
| Obligation handover, offset completion | payer to lender vault | parks in the payer's vault as a held record (#3396) |
| Rental preclose | borrower vault to lender vault | stays in the borrower's vault for the lender side; the treasury share parks for the treasury (#3396) |
| Swap-to-repay full, collateral sale, filled swap intent | sale proceeds on the Diamond to lender vault | parks in the stored borrower's vault for the lender side, reserved until the claim (#3396) |
| Refinance payoff | new lender's net principal and the borrower's top-up to the old lender's vault | the opening payment is delivered into the borrower's vault and the payoff stays there under the old loan's lien; the old loan is Repaid (#3396). If the borrower's vault refuses too, the refinance reverts |
| In-kind default (ERC-20, ERC-721, ERC-1155) | borrower vault to lender vault | stays in the borrower's vault for the lender side |
| Treasury share of any of the above, and of the discounted liquidation, the extension charge and the advance | payer to treasury | parks for the treasury where the money came from: the payer's vault, the stored borrower's for sale proceeds, the liquidator's for the discounted liquidation |
| Lender exits (direct sale, listing, takeover, sale to a slot, advance) | buyer to seller | refuses the whole step (VLT-073: such a payment is never held) |
| Loan origination, offer posting, claims, withdrawals | any | refuses, as today: nothing is open yet, or only the frozen party's own leg waits |

A leg parks only after the attempt to move it fails **and** the payer's vault
or wallet holds the whole leg. A vault that holds less than its tracked
amount (a rebase down) still fails visibly, as the sweep's rebase row
requires: a parked leg must always be paid in full later.

## 3. One host

Every parking leg goes through one self-call on a new host facet,
`SettlementLegFacet`, the way fees go through `TreasuryFeeFacet` (#2440):

- `deliverOrPark(...)`: attempts the move as a nested self-call with a fixed
  gas budget. The host requires enough gas for that budget before the
  attempt, so a caller cannot starve the move to make it park (the
  `ProtocolBroadcastFacet` rule). On failure it moves the leg into the payer's
  own vault if it is not already there, places it under the loan's lien for
  the payee side, writes the parked row and emits `SettlementLegParked`.
- `releaseParked(loanId, side)`: `address(this)`-gated. The claim of that side
  calls it first. It moves the parked leg from the payer's vault to the vault
  of that side's stored party (the `ClaimCustody` class, where a settlement
  parks a side's share today), clears the row and emits
  `SettlementLegReleased`. The claim then pays as it always does. While the
  token still refuses, the claim reverts and the row stays, so the payee
  retries later.
- `getParkedLeg(loanId, side)`: the row, for the app and the indexer.

The calling facets each gain one self-call in place of a direct move, so the
change costs a few bytes in facets that sit close to EIP-170. The rule, the
gas budget and the lien bookkeeping exist once.

A treasury leg parks under a treasury row, released by a permissionless
`releaseParkedTreasury(loanId)` (keeper-backed, shipped disarmed) to the
treasury the payer's vault code names.

## 4. What the parties see

- The loan is Repaid or Defaulted, with the usual claim rows. A parked side's
  claim amount is unchanged; `getParkedLeg` says where it is and why.
- The borrower's vault shows the parked leg as liened, not as the borrower's
  free balance.
- `SettlementLegParked(loanId, payer, asset, assetType, tokenId, amount)` and
  `SettlementLegReleased(loanId, payer, arrived)` are state-change events.
  The loan's own status events still carry its lifecycle, so the indexer
  allowlists both for now; surfacing the parked row there is a follow-up.

## 5. Alternatives considered

- **Accept it as listing risk** and state it in the trust-tier copy. Freezable
  stablecoins are the most common lending assets, so this leaves an
  issuer-assisted grief against every borrower of one. Rejected (owner).
- **Park in the Diamond.** Simpler bookkeeping, but it puts user funds in the
  Diamond, which the platform rules out.
- **Try/catch inside each facet.** Repeats the rule in about eight facets, most
  near EIP-170, and each copy could drift on the gas guard or the rebase check.

## 6. Recommendation

Build the host and route the paths in section 2 through it, starting with full
repay and in-kind default, which the matrix proved. Extend the matrix with a
cell per row of the table.

## 7. What is built (first phase)

`SettlementLegFacet` hosts the rule for the lender side:

- `deliverLenderDueOrPark` carries full repay's lender leg. A refused
  delivery is moved from the payer's wallet into the payer's own vault and
  liened there.
- `moveInKindCollateralOrPark` carries the in-kind default's collateral move
  (ERC-20, ERC-721 and ERC-1155). A refused move leaves the collateral where
  it is, under the loan's existing collateral lien.
- `releaseParkedLeg` runs first in the lender claim. It moves the leg into
  the stored lender's vault through the claim-custody outflow class and sets
  the claim to what arrived.

- `depositLenderShareOrPark` carries a forced sale's lender share (the
  liquid default and the Health-Factor liquidations, which all book through
  `ForcedSaleFacet.sellToNeed`). The Diamond holds the share from the sale;
  a refused deposit into the lender's vault goes into the stored borrower's
  vault instead, since the collateral sold was theirs, and is liened there.

## 8. What does not park, and why

The first phase kept partial repay, preclose, swap-to-repay and periodic
interest refusing, reading each as the borrower's own choice on an open
loan. That reading does not hold for every route, and #3396 widens the
rule to every lender leg (design ruling 2026-12-06,
`/mnt/project-files/designs/notes/2026-12-06-3396-3268-park-every-lender-leg-ruling.md`):

- A refused partial liquidation leaves only the full one, which takes more of
  the borrower's collateral.
- A collateral sale, a filled swap intent, an offset completion and an
  obligation handover are a third party's step; a refusal reverted it.
- A periodic forced sale and a partial liquidation are not the borrower's
  choice at all.

So every lender leg now leaves through `SettlementLegFacet` (section 10).
What still refuses:

- **Lender exits.** A sale of the lender's side, a takeover, a sale to a
  slot and an advance refuse the whole step when the seller's leg cannot be
  delivered. VLT-073 states it: such a payment is never held.
- **The lender legs of a consented extension and of an advance.** A lender
  whose own vault refuses simply has their own loan not extended, or their
  own advance not opened; repayment of the loan still parks. Their treasury
  shares park (section 9).
- **Origination, offer posting, claims and withdrawals**, as before.

## 9. The treasury share

`SettlementLegFacet.treasuryShareOrPark(source, owner, asset, amount)`
attempts the move through `TreasuryFeeFacet` (from `owner`'s wallet, from
`owner`'s vault, or from proceeds of `owner`'s the Diamond holds). When the
token refuses it, the share goes into, or stays in, `owner`'s vault under a
lien for the treasury, added to one row per owner and asset. The forced and
terminal sites call it through `LibFacet.treasuryShareOrPark`: full repay
(wallet and rental), the time-based default's rental buffer and fee, the
forced sale's terminal share, the prepay sale's settlement and the
fallback retry's distribution. Since the two treasury-legs rulings of
2026-12-06 (`/mnt/project-files/designs/notes/2026-12-06-3396-treasury-legs-ruling.md`
and `...-ruling-2.md`) every other settlement and payment site calls it
too: partial repayment (wallet and rental), preclose direct, the obligation
handover (interest and rental), the offset completion, the daily rental
deduction, the periodic forced sale's fee, the partial liquidation
(handling fee and interest share), the partial and full swap-to-repay, the
filled swap intent's settlement, the discounted liquidation, the extension
charge (interest share and fee) and the advance (opening fee and the cut on
each payment). Each parks where the money came from: the payer's wallet or
vault, the stored borrower's vault for sale proceeds, the liquidator's vault
for the discounted liquidation's share (it comes out of the liquidator's
payment), the holder's vault for the extension charge drawn from it. The
interest booking parks both its legs by source: the paying wallet's owner,
the reserve's holder, the paying loan's borrower for an internal match, or
the stored borrower for a forced sale. The plain helpers stay only for the
treasury's own operations.

`releaseParkedTreasury(owner, asset)` is open to anyone: it sends the whole
row to the treasury the vault code names and accrues what arrived. Its
keeper pass is a recorded gap (#3669) and ships disarmed.

One limit is known: parked VPFI still counts toward its holder's fee tier
until it is released.

## 10. Every lender leg (#3396)

The five lender-side entries `EncumbranceMutateFacet` carried
(`freezeLenderProceeds`, `parkLenderPayoffAndFreeze`, the three
`holdActiveLender...` entries) and `settleRentalPrecloseShares` are gone.
Their callers self-call `SettlementLegFacet` instead:

- `payLenderPayoffOrPark` (preclose direct, handover, offset completion),
  `holdLenderFromPayerOrPark` (partial repay, a payer's periodic payment),
  `holdLenderResidentOrPark` (proceeds on the Diamond: periodic forced sale,
  partial liquidation, partial swap-to-repay, and every interest booking;
  its caller names the vault a refused leg parks in, where the money came
  from),
  `holdLenderFromVaultOrPark` (rental servicing),
  `settleRentalPrecloseSharesOrPark`, `freezeLenderProceedsOrPark` (full
  swap-to-repay, collateral sale, filled swap intent) and
  `refinancePayoffOrPark`.
- Each keeps the guards of section 3: the fixed gas allowance for the
  attempt, and a park only when the payer holds the whole leg.
- `SettlementLegFacet` moves legs; it books nothing on the lender side
  itself. An open-loan payment's two bookings live on `LenderSideFacet`, the
  held store's own host: `paySellersFirstOpen` (open seller claims first, the
  interest ledger's seam) and `bookHeldArrival` (the held store and the
  holder's interest record). A delivered payment and a released held record
  book through the same entry, so there is one booking rule. The split also
  keeps `SettlementLegFacet` under the contract size limit; the two facets are
  refreshed together.

**Two kinds of record.** A terminal step parks one record per loan, as
before (`getParkedLenderLeg`), released by the lender claim. An open-loan
payment parks a *held* record keyed by loan and payer vault
(`getParkedHeldLeg(loanId, payer)`): a second park by the same payer in the
same asset adds to it, and a different payer gets its own record, so a later
holder of the borrower side is never refused because an earlier payer's leg
is waiting. Each held record is released by its own permissionless call,
`releaseParkedHeldLeg(loanId, payer)`, into the stored lender's vault, where
it joins the held store as a delivered payment would have (with its interest
split recorded at the park). There is no walk over payers. The lender side's
terminal claim, the intent roll and the seller split wait while any held
record is open (`HeldLenderLegsParked`), because the claim pays the sum of
every arrival. A held record follows the position: released after a sale of
the lender side, it books for the current holder, as a held payment does.

**The refinance payoff** (ruling Q3). On refusal, the new lender's net
principal goes into the borrower's vault (the opening payment, delivered),
together with the borrower's top-up, and the payoff stays there under the old
loan's lien for the old lender's position. The old loan is Repaid and the
refinance completes; the old lender's claim releases the payoff. The treasury
share parks with the borrower as owner. If the borrower's vault refuses as
well, the refinance reverts.

The curated refreshes refuse a Diamond from before this change
(`PredatesHeldLegPark`): the crossing is a fresh deploy or the all-facets
refresh. The keeper pass for `releaseParkedHeldLeg` is a recorded gap and
ships disarmed.

**The position while a payment waits.** What waits belongs to the lender position's holder. So while `parkedHeldCount` is above zero the position can't be sold, listed, taken over or lent against: the exit verdict, the advance and the one step where a lender position changes hands ask one read (`LibLenderSide.waitingRefusal` / `requireNothingWaiting`) and refuse with `HeldLenderLegsParked`. Anyone releases the payment, the holder claims it, and the routes are open again.

## 11. Every leg carries its terms (#3268, seam first)

Ruling of 2026-12-07 (design note
`2026-12-07-3268-receipt-exception-routes-ruling`): before the receipt work
(part 3 of the secured vault), every route that pays the lender side's due
goes through `SettlementLegFacet`, and every entry takes its final shape now,
so part 3 adds proofs without reshaping the seam.

**One argument, `LegTerms`.** Each lender entry takes
`LegTerms(loanId, positionTokenId, purpose, asset, amount, principalPart)`.
`purpose` is one of `Opening`, `Repayment`, `Purchase` (today every lender
leg is a `Repayment`; `None` is refused). `principalPart` is the part of
`amount` that repays principal, computed by the caller from its own plan
(the payoff plan's principal, the partial amount, the liquidation's principal
repaid, `min(principal, lender share)` for a forced sale or a retry, zero for
an interest or rental payment). The host refuses terms that name another
position token than the loan's lender token, carry no purpose, or claim more
principal than the amount (`LegTermsRefused`, internal: the platform builds
the terms itself).

**One event.** Every leg emits `LenderLegPaid(loanId, positionTokenId, payer,
purpose, asset, amount, principalPart, parked)`. When less arrives than was
sent, the principal part is the smaller of the stated part and what arrived:
principal is paid first.

**The record keeps the terms.** A parked record (`ParkedLeg`) now carries
`purpose` and `principalPart`. A terminal record is one per loan, as before.
A held record takes only parks of the same asset and purpose, and adds the
principal parts. Each park record still maps one to one to a held or terminal
record; the release carries the terms with it.

**The routes moved onto the seam.**

- The discounted liquidation's lender share: `depositLenderShareOrPark`,
  parked in the liquidator's vault, where the money came from; the
  liquidator's VPFI reservation applies only when it was not parked.
- The fallback retry's lender share: `depositLenderShareOrPark`, parked in
  the borrower's vault (the retry sold the borrower's collateral). The lender
  claim now moves a parked leg after the claim-time fallback resolution, so a
  share the retry parked inside the same claim is moved before the payout.
- An internal match's principal leg: `payMatchedLeg`, vault to vault, with no
  park. A match is optional; a token that refuses the leg reverts the match
  and the loans stay where they were for the ordinary close-out, which has
  its own park.
- `deliverLenderDueOrPark`, which no route called, is gone.

- The auto-extension's interest to the lender side: `payExtensionInterest`,
  with no park, like the match legs. The extension is optional; a token that
  refuses the holder's share reverts the extension and the loan keeps its
  date. Open seller claims are paid first, the way the repayment seam pays
  them, and the seam returns the holder's share and the sellers' gross so the
  extension's charge books the held store and the interest record itself (the
  seam moves, the caller books). The treasury share stays on
  `treasuryShareOrPark`.

**What stays outside, and why.** The in-kind default's collateral move
(`moveInKindCollateralOrPark`), the fallback's collateral slices
(`moveFallbackSliceOrPark`) and the fallback match's dust row hand the lender
collateral, not a payment: they are the `IN_KIND` and `TAKEN` ends of the
collateral lien that part 3 names, not lender legs. A refused collateral move
or fallback slice parks with `inKind` set on its record, purpose `None` and
no principal part, so part 3 maps it to the in-kind hand-over and never to a
held payment or to principal repaid. The dust row records its amount on the
lender's claim row and in `FallbackCustodyMoved`, which is the figure the
`TAKEN` measure reads.
