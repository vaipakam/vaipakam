// src/libraries/LibCloseoutFreeze.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLenderSide} from "./LibLenderSide.sol";
import {LibFacet} from "./LibFacet.sol";
import {IClaimPartsHost} from "../interfaces/IClaimPartsHost.sol";
import {LibVaultOutflow} from "./LibVaultOutflow.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibSanctionedLock} from "./LibSanctionedLock.sol";
import {LibEncumbrance} from "./LibEncumbrance.sol";
import {LibTierRecord} from "./LibTierRecord.sol";

/**
 * @title  LibCloseoutFreeze
 * @author Vaipakam Developer Team
 * @notice #954 (Codex #981/#986) — the shared Tier-2 close-out freeze logic for
 *         the swap-to-repay-FULL family (`SwapToRepayFacet.swapToRepayFull` and
 *         the Fusion intent settlement `LibSwapToRepayIntentSettlement`). Both
 *         terminals MUST complete regardless of either party's sanctions status
 *         (so the honest counterparty is made whole) while a flagged party's
 *         proceeds are FROZEN behind the claim-side sanctions gate rather than
 *         the tx reverting.
 *
 * @dev    Factoring the lender-leg freeze and the borrower-surplus freeze-or-pay
 *         into ONE place keeps the two terminals in lockstep, so neither can
 *         drift on the encumber-all-ERC20 (§1.1/§2.1) rule. The frozen-VPFI
 *         tier exclusion (§2.2) used to live here too; #2342 moved it to
 *         `LibTierExclusion`, which derives it from the reservations these
 *         helpers make, for every close-out. `internal` functions — they inline into
 *         each calling facet (no delegatecall), so the shared logic is a single
 *         source of truth without a runtime hop. `address(this)` inside these
 *         helpers is the Diamond (internal-lib calls run in the caller's
 *         context), so `LibPositionNFT.ownerOf(...)` reads the position
 *         NFT held on the Diamond.
 *
 *         See docs/DesignsAndPlans/SanctionsCloseoutSweepAndSaleVehicleFixes.md.
 */
library LibCloseoutFreeze {
    /**
     * @notice Whether a loan in `status` is one the LENDER may claim on:
     *         Repaid, Defaulted, FallbackPending (the lender's claim runs the
     *         one-shot retry) or InternalMatched (#585).
     * @dev    #941 — the ONE status rule for a lender claim, read by
     *         `ClaimFacet.claimAsLender` (which refuses any other status) and by
     *         the dashboard's claimables view, so the view never lists a claim
     *         the claim call would refuse.
     */
    function lenderClaimableStatus(LibVaipakam.LoanStatus status) internal pure returns (bool) {
        return status == LibVaipakam.LoanStatus.Repaid ||
            status == LibVaipakam.LoanStatus.Defaulted ||
            status == LibVaipakam.LoanStatus.FallbackPending ||
            status == LibVaipakam.LoanStatus.InternalMatched;
    }

    /// @notice Whether the lender claim of a loan in `status` can no longer
    ///         change: a lender-claimable end other than FallbackPending (whose
    ///         claim-time retry can still rewrite the row), or Settled.
    function lenderClaimFinal(LibVaipakam.LoanStatus status) internal pure returns (bool) {
        return status == LibVaipakam.LoanStatus.Settled
            || (status != LibVaipakam.LoanStatus.FallbackPending && lenderClaimableStatus(status));
    }

    /**
     * @notice Whether a loan in `status` is one the BORROWER may claim on:
     *         Repaid, Defaulted or InternalMatched (#577). FallbackPending is
     *         not: the lender's claim resolves the fallback first.
     * @dev    #941 — the ONE status rule for a borrower claim, read by
     *         `ClaimFacet.claimAsBorrower` and by the dashboard's claimables view.
     */
    function borrowerClaimableStatus(LibVaipakam.LoanStatus status) internal pure returns (bool) {
        return status == LibVaipakam.LoanStatus.Repaid ||
            status == LibVaipakam.LoanStatus.Defaulted ||
            status == LibVaipakam.LoanStatus.InternalMatched;
    }

    /**
     * @notice Whether the lender side of `loanId` still has a claim to run: a
     *         claim a close-out recorded (keyed on its asset, so a forced
     *         close-out that received nothing still leaves one), funds held for
     *         the lender, an NFT rental to return, or an NFT collateral claim.
     * @dev    #2440 — the lender's claim refuses with `NothingToClaim` when this
     *         is false, and the borrower's claim settles the loan only once it
     *         is false or the lender has claimed, so both sides read one rule
     *         and a lender whose close-out received nothing can still close the
     *         position. It does not look at `claimed` or at the loan's status:
     *         {lenderClaimPending} adds both. (Moved here from `ClaimFacet` in
     *         #941 so the dashboard reads the same rule.)
     */
    function lenderSideOpen(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan
    ) internal view returns (bool) {
        LibVaipakam.ClaimInfo storage claim = s.lenderClaims[loanId];
        return claim.asset != address(0) ||
            claim.amount > 0 ||
            s.heldForLender[loanId] > 0 ||
            loan.assetType != LibVaipakam.AssetType.ERC20 ||
            claim.assetType != LibVaipakam.AssetType.ERC20;
    }

    /**
     * @notice Whether the lender side of `loanId` is finished: every part of
     *         its claim is out, or there was nothing for it to claim. After
     *         the claim's row is paid, what an open loan held for the side, a
     *         payment still parked with its payer, a rental's NFT and a
     *         basket's slices each keep it open until they are.
     * @dev    The counterpart of {borrowerSideOpen}, read by both claims
     *         (which settle the loan on it) and by the retirement of
     *         the lender position once the borrower's has closed.
     */
    function lenderSideDone(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan
    ) internal view returns (bool) {
        if (s.parkedHeldCount[loanId] != 0 || basketSlicesOpen(s, loanId)) return false;
        if (!s.lenderClaims[loanId].claimed) return !lenderSideOpen(s, loanId, loan);
        return s.heldForLender[loanId] == 0
            && (loan.assetType == LibVaipakam.AssetType.ERC20 || s.rentalAssetReturned[loanId]);
    }

    /**
     * @notice Whether `claimAsLender` would find something to pay on `loanId`
     *         right now: a lender-claimable status and a lender side that is
     *         not finished ({lenderSideDone}).
     * @dev    #941 — what the dashboard's claimables view lists. It does not
     *         check who holds the lender position or any sanctions state; the
     *         claim call does.
     */
    function lenderClaimPending(
        LibVaipakam.Storage storage s,
        uint256 loanId
    ) internal view returns (bool) {
        LibVaipakam.Loan storage loan = s.loans[loanId];
        return lenderClaimableStatus(loan.status) && !lenderSideDone(s, loanId, loan);
    }

    /**
     * @notice Whether `claimAsBorrower` would find something to pay on `loanId`
     *         right now: a borrower-claimable status and an open borrower side
     *         (collateral row or surplus row).
     * @dev    #941 — what the dashboard's claimables view lists; an NFT
     *         collateral return counts although its row carries amount 0.
     */
    function borrowerClaimPending(
        LibVaipakam.Storage storage s,
        uint256 loanId
    ) internal view returns (bool) {
        return borrowerClaimableStatus(s.loans[loanId].status) &&
            borrowerSideOpen(s, loanId);
    }

    /**
     * @notice Whether the borrower side of `loanId` still has something to
     *         claim: an unclaimed collateral row that names an amount or an
     *         NFT, an unclaimed surplus row with an amount, money that waits
     *         for it in another vault, or a basket
     *         borrower rest held at an in-kind close-out. (A third lane,
     *         the borrower LIF rebate, was removed with the peg-custody path
     *         in #1980.)
     * @dev    #2795 — the ONE rule for "the borrower side is done", read by
     *         `ClaimFacet.claimAsBorrower` (which refuses only when it is
     *         false) and by every lender-side path that settles the loan once
     *         it is false (`claimAsLender`, the lender
     *         intent's auto-claim). Each lane counts on its OWN flag: a
     *         terminal that wrote the collateral row claimed (nothing left of
     *         the collateral) never hides a surplus row held earlier in the
     *         loan, such as a periodic forced sale's extra.
     */
    function borrowerSideOpen(
        LibVaipakam.Storage storage s,
        uint256 loanId
    ) internal view returns (bool) {
        if (collateralLaneOpen(s.borrowerClaims[loanId])) return true;
        LibVaipakam.ClaimInfo storage surplus = s.borrowerSurplusClaims[loanId];
        if (!surplus.claimed && surplus.amount > 0) return true;
        if (s.borrowerSharesElsewhere[loanId].length != 0) return true;
        return basketRestHeldOpen(s, loanId);
    }

    /**
     * @notice Whether basket loan `loanId` still holds a borrower rest from
     *         its in-kind close-out (a leg's rest kept for a flagged borrower
     *         position holder, `Storage.basketRestHeld`).
     * @dev    #4537 C4 (Codex #4824 r4) - the third borrower lane: a held rest
     *         keeps the borrower side open, so a lender claim never settles
     *         the loan over it and `ClaimFacet.claimAsBorrower` stays the one
     *         collection route (it releases the rest before the token
     *         retires). A single-asset loan never writes the row, so it reads false.
     */
    function basketRestHeldOpen(
        LibVaipakam.Storage storage s,
        uint256 loanId
    ) internal view returns (bool) {
        // The basket's three leg slots, read without the leg record: a slot
        // past the basket's own legs is never written, so it reads zero. No
        // read of the loan or leg record keeps the rule small in every facet
        // that inlines it, and leg records stay read only through
        // LibLoanCollateral.
        mapping(uint256 => uint256) storage held = s.basketRestHeld[loanId];
        return (held[0] | held[1] | held[2]) != 0;
    }

    /**
     * @notice Whether basket loan `loanId` still records a lender slice from
     *         an in-kind close-out: its lien is split and not ended, and some
     *         leg's liened amount is above the rest held there for the
     *         borrower's side. The lender's side of a basket stays open while
     *         one is recorded (`BasketInKindFacet.claimBasketSlices` moves it).
     * @dev    #4537 C4 (Codex #4861 r1) - the lender-side twin of
     *         {basketRestHeldOpen}: neither claim settles the loan over a
     *         recorded slice, so a loan reads Settled only once nothing is
     *         owed to either side. A single-asset loan never splits a basket
     *         lien, so it reads false.
     */
    function basketSlicesOpen(
        LibVaipakam.Storage storage s,
        uint256 loanId
    ) internal view returns (bool) {
        LibVaipakam.BasketLien storage b = s.loanBasketLien[loanId];
        if (!b.split || b.released) return false;
        mapping(uint256 => uint256) storage h = s.basketRestHeld[loanId];
        return b.amounts[0] > h[0] || b.amounts[1] > h[1] || b.amounts[2] > h[2];
    }

    /**
     * @notice Whether a borrower collateral row still has something to pay:
     *         unclaimed, and naming an amount or an NFT.
     * @dev    #2795 — an unwritten row (a close-out that wrote only the
     *         lender's claim) and a row written at zero are both empty: the
     *         claim pays nothing from them, so it never withdraws an unset
     *         asset while paying another lane.
     */
    function collateralLaneOpen(
        LibVaipakam.ClaimInfo storage claim
    ) internal view returns (bool) {
        return !claim.claimed &&
            (claim.amount > 0 || claim.assetType != LibVaipakam.AssetType.ERC20);
    }

    /**
     * @notice Add `amount` of `asset` to the loan's borrower surplus row — the
     *         ONE held row `ClaimFacet.claimAsBorrower` pays as its second lane.
     * @dev    #2795 — a running total, not a single write. A periodic forced
     *         sale on an open loan can hold an extra for the borrower several
     *         times over the loan's life (when the position holder is flagged
     *         or a wallet payment cannot complete), and a terminal surplus can
     *         follow on the same loan, so every writer ADDS. The row is always
     *         in the loan's principal asset, so it never mixes assets. Nothing
     *         writes it after the claim: the claim runs on a terminal loan and
     *         marks the row claimed in the same call.
     *
     *         The row's writer is also its sanctions register: every addition
     *         records `holder` (the current borrower-position holder it is
     *         owed to) through {LibSanctionedLock.recordFrozenClaimant}, which
     *         marks the claim fail-closed when `holder` is flagged (or was
     *         confirmed flagged and the oracle is down) and self-heals a stale
     *         marker when `holder` reads clean. So no caller can grow the row
     *         without the register.
     * @param holder The current borrower-position holder the addition is owed to.
     */
    function addBorrowerSurplus(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        address holder,
        address asset,
        uint256 amount
    ) internal {
        if (amount == 0) return;
        LibSanctionedLock.recordFrozenClaimant(s, loanId, false, holder);
        LibVaipakam.ClaimInfo storage row = s.borrowerSurplusClaims[loanId];
        assert(!row.claimed);
        if (row.amount == 0) {
            row.asset = asset;
            row.assetType = LibVaipakam.AssetType.ERC20;
        } else {
            assert(row.asset == asset);
        }
        row.amount += amount;
    }

    /**
     * @notice The money held for `loanId`'s borrower position and not yet
     *         paid, wherever it waits: the row in the stored borrower's vault
     *         and what waits in another vault.
     */
    function borrowerHeld(LibVaipakam.Storage storage s, uint256 loanId)
        internal
        view
        returns (address asset, uint256 amount)
    {
        LibVaipakam.ClaimInfo storage row = s.borrowerSurplusClaims[loanId];
        if (!row.claimed && row.amount != 0) (asset, amount) = (row.asset, row.amount);
        LibVaipakam.HeldShare[] storage rows = s.borrowerSharesElsewhere[loanId];
        for (uint256 i; i < rows.length; ++i) {
            asset = rows[i].asset;
            amount += rows[i].amount;
        }
    }

    /**
     * @notice Hold `amount` of `asset`, which the Diamond holds, for
     *         `loanId`'s borrower position: what a sale, a collateral
     *         repayment or a fallback's retried sale leaves over what it had
     *         to cover. No loan step pays a borrower's wallet (#3629), so this
     *         is the one route for it. It waits in the stored borrower's
     *         vault, or in the stored lender's when the token refuses that one
     *         (`ClaimPartsFacet`), for `ClaimFacet.claimHeldForBorrower` while
     *         the loan is open and `ClaimFacet.claimAsBorrower` after.
     * @param exact Refuse a delivery that lands short: a step its caller chose
     *              to make. A forced one acts on what arrived.
     * @return credited What the holding vault received.
     */
    function holdBorrowerShare(uint256 loanId, address asset, uint256 amount, bool exact)
        internal
        returns (uint256 credited)
    {
        if (amount == 0) return 0;
        return abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(IClaimPartsHost.holdBorrowerShare, (loanId, asset, amount, exact)), bytes4(0)
            ),
            (uint256)
        );
    }

    /// @notice #3629 — a payment on an open loan was held for the lender
    ///         position: `amount` (what arrived) now sits in `custody`'s vault
    ///         (the stored lender), reserved, for the position holder's claim.
    ///         The sellers' part of the same payment, if any, is stated by
    ///         `SellerInterestPaid`.
    /// @param loanId  The loan the payment was made on.
    /// @param custody The stored lender whose vault holds it.
    /// @param asset   The asset held.
    /// @param amount  What the vault received.
    /// @custom:event-category informational/settlement
    event LenderPaymentHeld(
        uint256 indexed loanId,
        address indexed custody,
        address asset,
        uint256 amount
    );

    /// @notice #2795 — a borrower extra held on an open loan was paid out
    ///         before the loan ended, because the borrower position was handed
    ///         over to a replacement borrower.
    /// @param loanId The loan whose held extra was paid.
    /// @param to The exiting borrower-position holder it was paid to.
    /// @param asset The asset paid (the loan's principal asset).
    /// @param amount What `to` received.
    /// @custom:event-category informational/settlement
    event BorrowerHeldExtraPaid(
        uint256 indexed loanId,
        address indexed to,
        address asset,
        uint256 amount
    );

    // ─── #3629 — every open-loan lender payment is held for the position ───
    //
    // A payment made while the loan stays open (a partial repayment, a rental
    // day, a periodic forced sale, a partial liquidation) is never paid to a
    // wallet. Open seller claims are paid first, as before; the rest is
    // deposited into the STORED `loan.lender`'s always-existing vault (never the
    // current holder's, which a holder who is not the stored lender may not
    // have), credited to `heldForLender[loanId]`, and reserved against the
    // stored lender's spending. The position holder takes it with
    // `ClaimFacet.claimHeldForLender` while the loan is open, or with the final
    // lender claim, which folds what is still held. So every lender payout
    // leaves through the vault outflow policy, where a protected account's
    // delay applies (owner decision 2026-11-15, LenderPayoutsThroughClaimDesign.md).
    //
    // Before #3629 these helpers paid a clean holder's wallet directly and held
    // only a sanctions-frozen holder's share. The deposit is the sanctions-lock
    // deposit for every holder: it differs from an ordinary vault deposit only
    // by pinning the receive-side exemption while the stored lender's EXISTING
    // vault is resolved, so a flagged stored lender never blocks a borrower or
    // renter from servicing the loan, and it leaves the same balance and
    // tracked-holding record either way.

    /// @dev #3396 — the deposits moved to `SettlementLegFacet`, which parks a
    ///      share the token refuses; this is the bookkeeping it runs once the
    ///      share is in the stored lender's vault, on delivery or on release.
    /// @dev Shared post-deposit bookkeeping for a held open-loan lender share:
    ///      the funds already sit in `loan.lender`'s vault. Credits the held
    ///      ledger, records the fail-closed frozen-claimant marker for the
    ///      current position holder (a no-op for a clean holder, and a
    ///      self-heal of a stale marker), and reserves the amount through the
    ///      dedicated active-held ledger.
    /// @dev The active-held ledger, not the final claim's: that one holds one
    ///      amount in one asset, and the held payment asset can differ from
    ///      the asset a later in-kind default pays the lender in. The held
    ///      ledger moves with the balance on consolidation and sale.
    ///      No VPFI fee-tier exclusion while the loan is open (the position
    ///      can move before the claim); once the loan is terminal,
    ///      `LibTierExclusion` excludes this reservation like any other (#2342).
    function holdActiveLenderShare(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        address asset,
        uint256 amount
    ) internal returns (uint256 kept) {
        if (amount == 0) return 0;
        // #3760 — the one order of payment: an open advance on the position
        // takes its part first (set aside under its own lien); the held store
        // and its reservation carry the holder's part.
        kept = LibLenderSide.addHeld(s, loanId, asset, amount);
        if (kept == 0) return 0;
        LibSanctionedLock.recordFrozenClaimant(s, loanId, true, LibPositionNFT.ownerOf(loan.lenderTokenId));
        emit LenderPaymentHeld(loanId, loan.lender, asset, kept);
    }

    /**
     * @notice Release a LEGACY (pre-#2342) per-loan lender-leg frozen-VPFI tier
     *         exclusion when the lender claim is paid, decrementing the owner
     *         aggregate by EXACTLY what this loan bumped (§2.2). Idempotent
     *         no-op for loans that never bumped, and for every loan frozen
     *         after #2342 (nothing writes the legacy record any more;
     *         `LibTierExclusion.sync` folds any it finds).
     * @dev    Floored decrement guards the aggregate against any accounting
     *         drift — it can never underflow.
     */
    function releaseLenderFrozenVpfi(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        address lender
    ) internal {
        uint256 bumped = s.frozenVpfiOwedLenderLeg[loanId];
        if (bumped == 0) return;
        uint256 cur = s.frozenVpfiOwedByVault[lender];
        s.frozenVpfiOwedByVault[lender] = cur > bumped ? cur - bumped : 0;
        s.frozenVpfiOwedLenderLeg[loanId] = 0;
        LibTierRecord.refresh(lender);
    }

    /**
     * @notice Release a LEGACY (pre-#2342) per-loan borrower-surplus
     *         frozen-VPFI tier exclusion when the surplus claim is paid (§2.2).
     *         Idempotent no-op for loans that never bumped, and for every loan
     *         frozen after #2342.
     */
    function releaseBorrowerFrozenVpfi(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        address borrower
    ) internal {
        uint256 bumped = s.frozenVpfiOwedBorrowerSurplus[loanId];
        if (bumped == 0) return;
        uint256 cur = s.frozenVpfiOwedByVault[borrower];
        s.frozenVpfiOwedByVault[borrower] = cur > bumped ? cur - bumped : 0;
        s.frozenVpfiOwedBorrowerSurplus[loanId] = 0;
        LibTierRecord.refresh(borrower);
    }
}
