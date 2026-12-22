// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibCarried} from "../libraries/LibCarried.sol";
import {LibIntegrator} from "../libraries/LibIntegrator.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibTxOpened} from "../libraries/LibTxOpened.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LoanFacet} from "./LoanFacet.sol";
import {RateLinkFacet} from "./RateLinkFacet.sol";

/**
 * @title  LoanOpenRecordFacet
 * @notice The record a new loan opens with (#3851): the {LoanFacet.LoanInitiated}
 *         and {LoanFacet.LoanInitiatedDetails} events, the rate warnings the
 *         loan opened with, the integrator's record and the health factor at
 *         opening, as the opening gate computed it.
 * @dev    Split off `LoanFacet` along its "open the loan / state what was
 *         opened" seam, because `LoanFacet` had 17 bytes of EIP-170 room and
 *         same-call loan creation adds to it. The body moved unchanged from
 *         `LoanFacet._emitLoanInitiatedDetails` and the `LoanInitiated` emit
 *         beside it. The two events stay declared on `LoanFacet` and are
 *         emitted here by name, so their topic hashes and `LoanFacetABI` are
 *         unchanged and every log still comes from the Diamond.
 *
 *         One entry, callable only by the Diamond itself:
 *         `LoanFacet.initiateLoan` self-calls it once per loan it announces
 *         (never for a lender-sale vehicle, which announces nothing).
 *
 *         **Refreshed together with LoanFacet**: a `LoanFacet` refreshed
 *         without this host reverts `FunctionDoesNotExist` on every loan it
 *         opens (a hard revert, never an unannounced loan).
 */
contract LoanOpenRecordFacet is IVaipakamErrors {
    /// @notice State the loan `loanId` just opened.
    /// @param loanId The loan `LoanFacet.initiateLoan` just wrote.
    /// @param r The figures loan creation hands over ({LibCarried.OpenRecord}):
    ///        what the accept's initiation-fee charge settled (the loan id its
    ///        settlement events named, zero when no fee was charged, and the
    ///        integrator named on the accept, zero when none) and the health
    ///        factor the opening gate computed. A charge that named another
    ///        loan id is refused ({LoanFacet.AcceptChargeLoanMismatch}).
    /// @dev   Records and emits only: no guard of its own (every caller
    ///        already holds the Diamond guard), no value moves and no loan
    ///        term is written.
    function recordLoanOpened(uint256 loanId, LibCarried.OpenRecord calldata r) external {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        address borrowerHolder = LibPositionNFT.ownerOf(loan.borrowerTokenId);
        // #4786 (VLT-169): the loans this transaction opened, per borrower
        // position holder, for `BorrowingFacet.groupOpenedLoans`.
        LibTxOpened.noteLoan(borrowerHolder, loanId);

        emit LoanFacet.LoanInitiated(
            loanId,
            loan.offerId,
            loan.lender,
            loan.borrower,
            loan.principal,
            loan.collateralAmount,
            LibPositionNFT.ownerOf(loan.lenderTokenId),
            borrowerHolder
        );

        // §3.6 — companion event with the full loan row.
        _emitLoanInitiatedDetails(loanId, r);
    }

    /// @dev Emits the {LoanFacet.LoanInitiatedDetails} companion. The
    ///      22-field payload travels as a single memory-allocated struct,
    ///      populated field-by-field: the `LoanInitDetails({...})`
    ///      constructor form pushes every field onto the stack at once and
    ///      trips viaIR's stack-too-deep at this depth.
    function _emitLoanInitiatedDetails(uint256 loanId, LibCarried.OpenRecord calldata r) private {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];

        LoanFacet.LoanInitDetails memory d;
        d.principalAsset = loan.principalAsset;
        d.interestRateBps = loan.interestRateBps;
        d.durationDays = loan.durationDays;
        // At origination there is no pause credit yet, so this is also the
        // effective due date. A later pause moves the effective one only;
        // read it from {getLoanDeadlines} (#668 / #935).
        d.dueTimestamp = uint64(LibLoanClock.originalMaturity(loan));
        d.assetType = loan.assetType;
        d.collateralAssetType = loan.collateralAssetType;
        d.tokenId = loan.tokenId;
        d.quantity = loan.quantity;
        d.collateralAsset = loan.collateralAsset;
        d.collateralAmount = loan.collateralAmount;
        d.collateralTokenId = loan.collateralTokenId;
        d.collateralQuantity = loan.collateralQuantity;
        d.prepayAsset = loan.prepayAsset;
        d.prepayAmount = loan.prepayAmount;
        d.bufferAmount = loan.bufferAmount;
        d.riskAndTermsConsentFromBoth = loan.riskAndTermsConsentFromBoth;
        d.allowsPartialRepay = loan.allowsPartialRepay;
        // T-086 step 4 — surface the lender's prepay-listing consent
        // (snapshotted from Offer) on the companion event so cache-merge
        // consumers don't need a follow-up `getLoanDetails` view-call.
        d.allowsPrepayListing = loan.allowsPrepayListing;
        d.periodicInterestCadence = loan.periodicInterestCadence;
        d.matcher = loan.matcher;
        // Position-NFT ids — set by `LoanFacet._finalizeLoanCreation` (which
        // runs before this record): the creator's NFT was flipped to
        // LoanInitiated or freshly minted, the acceptor's NFT freshly
        // minted, both ids written onto the loan struct.
        d.lenderTokenId = loan.lenderTokenId;
        d.borrowerTokenId = loan.borrowerTokenId;
        // #3851 — where the loan came from, as the step that built the fill
        // named it.
        d.sourceKind = r.sourceKind;
        d.sourceRef = r.sourceRef;
        // #957 (#921 item 6) — the frozen fee bps, so log-only consumers get
        // the loan's real economics without a `getLoanDetails` read-back.
        d.treasuryFeeBpsAtInit = loan.treasuryFeeBpsAtInit;
        d.loanInitiationFeeBpsAtInit = loan.loanInitiationFeeBpsAtInit;
        // #3682 / #3719 — the integrator named on this accept, handed over by
        // the acceptance charge as an argument (#3851): recorded on the loan
        // (a registered entry's public count rises once).
        {
            // #3722 — the charge's settlement events (the integrator's and
            // the referral's) named the next loan id; it must be this loan,
            // whatever the route.
            if (r.chargeLoanId != 0 && r.chargeLoanId != loanId) {
                revert LoanFacet.AcceptChargeLoanMismatch(r.chargeLoanId, loanId);
            }
            // #3719 / #3713 — the warnings the loan opened with, from the
            // rate-link host, before the integrator record so a warned loan
            // counts on the integrator's public record.
            d.warnings = RateLinkFacet(address(this)).loanRateWarnings(loanId);
            d.rateFromLink = loan.rateFromLink;
            if (r.integrator != address(0)) {
                LibIntegrator.recordLoan(loanId, r.integrator, d.warnings != 0);
                d.integrator = r.integrator;
            }
        }

        // The health factor the opening gate computed (zero when the gate
        // does not apply: a leg is not liquid). Handed over, never priced
        // again here, so the event states the figure the loan was admitted on.
        d.healthFactorAtInit = r.healthFactorAtInit;

        emit LoanFacet.LoanInitiatedDetails(loanId, loan.lender, loan.borrower, d);
    }
}
