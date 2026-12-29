// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibAdvance} from "./LibAdvance.sol";
import {LibFacet} from "./LibFacet.sol";
import {LibLoanClock} from "./LibLoanClock.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibProtectedAccount} from "./LibProtectedAccount.sol";
import {LibRefinanceRequest} from "./LibRefinanceRequest.sol";
import {LibTerms} from "./LibTerms.sol";
import {LibLiveOrder} from "./LibLiveOrder.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title  LibLoanTerms
 * @author Vaipakam Developer Team
 * @notice #4192 — the figures an open loan's change of terms is described by:
 *         what the step that decided the change hands to the one host that
 *         carries it out (`LoanTermsFacet.changeTerms`), and what the host
 *         charged for it. And what every change asks of the loan and of its
 *         two holders, whoever consents to it and however
 *         ({requireChangeable}, {requireHolders}): an extension within each
 *         side's limits and a change both sides agreed ask the same.
 */
library LibLoanTerms {
    /// @notice The change to carry out.
    /// @param loanId          The loan.
    /// @param caller          Who runs the step, named by the event.
    /// @param borrowerHolder  The borrower position's holder, whose vault pays.
    /// @param lenderHolder    The lender position's holder, paid after any
    ///                        open claim of an earlier seller.
    /// @param rateBps         The rate from now on.
    /// @param durationDays    The loan's term, counted from its start.
    /// @param startsNow       True: the term restarts at this moment (an
    ///                        extension by limits). False: the loan keeps its
    ///                        start, and with it the time credited for a pause.
    /// @param maxExtensionFee The most the opening fee for the days added may
    ///                        be.
    /// @param byAgreement     True when both holders agreed to these terms,
    ///                        false when each side's limits allowed them.
    struct Change {
        uint256 loanId;
        address caller;
        address borrowerHolder;
        address lenderHolder;
        uint256 rateBps;
        uint256 durationDays;
        bool startsNow;
        uint256 maxExtensionFee;
        bool byAgreement;
    }

    /// @notice What the borrower's side paid for the change.
    /// @param interest     Interest to the moment of the change, gross of the
    ///                     treasury's share.
    /// @param lateFee      The late fee to that moment, 0 when not late.
    /// @param extensionFee The opening fee for the days added.
    struct Charged {
        uint256 interest;
        uint256 lateFee;
        uint256 extensionFee;
    }

    /// @notice The loan pays its interest on a schedule: its start and rate
    ///         cannot move under a period still to be settled.
    error PeriodicCadenceMustSettleFirst();
    /// @notice The loan is a rental: only an ERC-20 loan's terms change in
    ///         place.
    error UnsupportedAssetTypeForExtend();
    /// @notice The loan's grace period is over: its default is what resolves
    ///         it now.
    error ExtensionGraceExpired();
    /// @notice The loan would still be late after the change: a change adds
    ///         enough days that its new due date lies ahead.
    /// @param newDueDate The due date the change would give, with the time
    ///                   credited for a pause.
    /// @param moreDays   How many whole days the change is short.
    error TermsLeaveLoanLate(uint256 loanId, uint256 newDueDate, uint256 moreDays);

    /// @notice Refuse a loan of a kind that is never extended in place: a
    ///         basket, a rental, or a loan that pays its interest on a
    ///         schedule. None of the three changes while a loan is open, so
    ///         a setting to extend one could never run.
    ///         {isExtendableKind} answers the same question.
    function requireExtendableKind(LibVaipakam.Loan storage loan) internal view {
        if (LibLoanCollateral.isBasket(loan)) {
            revert LibLoanCollateral.BasketNotSupported(msg.sig);
        }
        requireChangeableKind(loan);
    }

    /// @notice Whether {requireExtendableKind} would pass.
    function isExtendableKind(LibVaipakam.Loan storage loan) internal view returns (bool) {
        return !LibLoanCollateral.isBasket(loan) && loan.assetType == LibVaipakam.AssetType.ERC20
            && loan.periodicInterestCadence == LibVaipakam.PeriodicInterestCadence.None;
    }

    /// @notice Refuse a loan of a kind whose terms never change in place.
    function requireChangeableKind(LibVaipakam.Loan storage loan) internal view {
        if (loan.assetType != LibVaipakam.AssetType.ERC20) revert UnsupportedAssetTypeForExtend();
        if (loan.periodicInterestCadence != LibVaipakam.PeriodicInterestCadence.None) {
            revert PeriodicCadenceMustSettleFirst();
        }
    }

    /// @notice Refuse a change of `loanId`'s terms the loan itself does not
    ///         allow: it is not open, is a rental, has a paused asset, pays
    ///         interest on a schedule, or has a standing collateral sale order
    ///         or refinance request. An order that gives way to `step` by
    ///         `by` is taken down where the terms change
    ///         (`LoanTermsFacet.changeTerms`).
    function requireChangeable(
        LibVaipakam.Loan storage loan,
        uint256 loanId,
        LibLiveOrder.OrderEnd step,
        address by
    ) internal view {
        // `startTime == 0` is a loan id never opened: its zero status reads
        // as Active.
        if (loan.startTime == 0 || loan.status != LibVaipakam.LoanStatus.Active) {
            revert IVaipakamErrors.LoanNotActive();
        }
        requireChangeableKind(loan);
        // #3887 — a change opens a new term, so it is refused while either of
        // the loan's assets is paused; the loan runs to its end and the usual
        // close-out paths apply.
        LibFacet.requireLoanAssetsNotPaused(loan);
        LibLiveOrder.requireWay(loanId, step, by);
        // #2407 — refused while a live refinance request targets the loan.
        LibRefinanceRequest.assertNone(loanId);
    }

    /// @notice An offset the borrower posted on the loan can still be taken:
    ///         taking it closes the loan on its present terms, so the loan is
    ///         not extended under it. Cancel the offset first, or wait for
    ///         `takeableUntil` (zero: no last date).
    error ExtensionBlockedByOffset(uint256 loanId, uint256 offsetOfferId, uint64 takeableUntil);

    /// @notice Refuse an extension while the borrower's offset on `loanId`
    ///         can still be taken. An offset past its last date holds nothing.
    function requireNoTakeableOffset(LibVaipakam.Storage storage s, uint256 loanId) internal view {
        uint256 offerId = s.loanToOffsetOfferId[loanId];
        if (offerId == 0) return;
        LibVaipakam.Offer storage offer = s.offers[offerId];
        if (LibVaipakam.isOfferExpired(offer)) return;
        revert ExtensionBlockedByOffset(loanId, offerId, offer.expiresAt);
    }

    /// @notice Refuse a change once the loan's grace period is over.
    function requireInGrace(LibVaipakam.Loan storage loan) internal view {
        if (block.timestamp > LibLoanClock.graceEnd(loan)) revert ExtensionGraceExpired();
    }

    /// @notice Refuse new terms that leave the loan late. A change takes the
    ///         whole late fee to its moment, and that fee always counts from
    ///         the due date, so whoever pays it gets a loan that is on time
    ///         again.
    /// @param newDueDate The loan's due date under the new terms.
    function requireOnTimeAt(uint256 loanId, uint256 newDueDate) internal view {
        if (newDueDate > block.timestamp) return;
        revert TermsLeaveLoanLate(loanId, newDueDate, (block.timestamp - newDueDate) / LibVaipakam.ONE_DAY + 1);
    }

    /// @notice Refuse a change `caller` runs on `loanId` while `caller` or one
    ///         of the two holders is flagged, the network is closing, a side
    ///         has not accepted the Terms in force (#3734 / #3864: a change
    ///         starts a new term), or an advance is open on the lender's
    ///         position (#3760).
    /// @return borrowerHolder The borrower position's holder.
    /// @return lenderHolder   The lender position's holder.
    function requireHolders(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        uint256 loanId,
        address caller
    ) internal view returns (address borrowerHolder, address lenderHolder) {
        borrowerHolder = LibPositionNFT.ownerOf(loan.borrowerTokenId);
        lenderHolder = LibPositionNFT.ownerOf(loan.lenderTokenId);
        LibVaipakam.assertMayOpenScreen(caller);
        LibVaipakam.assertMayOpenScreen(borrowerHolder);
        LibVaipakam.assertMayOpenScreen(lenderHolder);
        LibTerms.requireMayOpen(LibProtectedAccount.manager(borrowerHolder));
        LibTerms.requireMayOpen(LibProtectedAccount.manager(lenderHolder));
        LibAdvance.requireNoOpenAdvance(s, loanId);
    }
}
