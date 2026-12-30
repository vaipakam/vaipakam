// src/facets/LoanTermsFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLiveOrder} from "../libraries/LibLiveOrder.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanTerms} from "../libraries/LibLoanTerms.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibAutoExtend} from "../libraries/LibAutoExtend.sol";
import {LibInterestLedger} from "../libraries/LibInterestLedger.sol";
import {LibInteractionRewards} from "../libraries/LibInteractionRewards.sol";
import {LibPrepayCleanup} from "../libraries/LibPrepayCleanup.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {CollateralLienFacet} from "./CollateralLienFacet.sol";
import {AutoExtendChargeFacet} from "./AutoExtendChargeFacet.sol";
import {FeeEntitlementFacet} from "./FeeEntitlementFacet.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title  LoanTermsFacet
 * @author Vaipakam Developer Team
 * @notice #4192 — the ONE step that gives an open loan new terms: a new rate,
 *         a later due date, or both. The principal, the collateral, the loan's
 *         number and both position tokens stay.
 *
 *         Who may change a loan, and to what, is decided before it is called:
 *         `AutoLifecycleFacet.extendLoanInPlace` by the limits each side set,
 *         `LoanChangeFacet` by the two sides' agreement. What a change does is
 *         the same for both, and lives here alone:
 *           1. the borrower's side pays the interest and any late fee to this
 *              moment at the old rate, and the opening fee for the days added
 *              (`AutoExtendChargeFacet.chargeExtension`, which moves every
 *              token of it);
 *           2. a standing listing of the collateral ends;
 *           3. the reward entries close on the old terms;
 *           4. the interest clock restarts, the new rate and term are written,
 *              and both position tokens are marked;
 *           5. the reward entries open again on the new terms, for the days
 *              left;
 *           6. the lender's Full stamp is repriced for the days no tariff was
 *              paid for.
 * @dev    Diamond-internal, without a guard or pause check of its own: every
 *         caller already holds the Diamond's reentrancy guard and passed the
 *         pause check. Refreshed together with its callers and
 *         AutoExtendChargeFacet.
 */
contract LoanTermsFacet is IVaipakamErrors {
    /// @notice An open loan has new terms. The position tokens are untouched;
    ///         only the loan's rate, start and term change.
    /// @param caller          Who ran the step: anyone for an extension within
    ///                        both sides' limits, one of the two sides for a
    ///                        change they agreed.
    /// @param byAgreement     True when both sides agreed to these terms, false
    ///                        for an extension within each side's limits.
    /// @param newStartTime    The old start where the term did not restart.
    /// @param accruedInterest The interest charged to this moment, at the old
    ///                        rate. Each payment has its own event where the
    ///                        money moves.
    /// @custom:event-category state-change/loan-mutation
    event LoanTermsChanged(
        uint256 indexed loanId,
        address indexed caller,
        bool byAgreement,
        uint256 oldRateBps,
        uint256 newRateBps,
        uint64 oldStartTime,
        uint64 newStartTime,
        uint256 oldDurationDays,
        uint256 newDurationDays,
        uint256 accruedInterest
    );

    /// @notice #1384 — the fee-entitlement reprice of the changed loan failed
    ///         (should be unreachable: the target is a Diamond-internal storage
    ///         write).
    error FeeEntitlementRepriceFailed();

    /**
     * @notice Give the loan its new terms. Only the Diamond's own steps, which
     *         have checked who may change it and to what.
     * @param  c       The change ({LibLoanTerms.Change}).
     * @return charged What the borrower's side paid.
     */
    function changeTerms(LibLoanTerms.Change calldata c) external returns (LibLoanTerms.Charged memory charged) {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[c.loanId];
        LibLiveOrder.makeWay(
            c.loanId,
            c.byAgreement ? LibLiveOrder.OrderEnd.TermsChanged : LibLiveOrder.OrderEnd.Extended,
            c.caller
        );
        uint256 oldRateBps = loan.interestRateBps;
        uint64 oldStartTime = loan.startTime;
        uint256 oldDurationDays = loan.durationDays;

        // ── The charge, priced and moved before the row changes ──────
        charged = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(
                    AutoExtendChargeFacet.chargeExtension,
                    (c.loanId, c.borrowerHolder, c.lenderHolder, _feeEnd(loan, c), c.maxExtensionFee)
                ),
                bytes4(0)
            ),
            (LibLoanTerms.Charged)
        );

        // A listing priced for the old terms ends before they change: filled
        // afterwards, it would pay an interest leg that is already settled.
        LibPrepayCleanup.clearActiveListing(loan, c.loanId);

        // ── The new terms ────────────────────────────────────────────
        // #3779 — the interest clock restarts first: the segment it closes is
        // the one the charge above was netted from, on the old rate and start.
        // #1808 — then the rate, through the ledger's one writer, which
        // checkpoints the old one and marks both position tokens (#3710),
        // whatever changed. The start and the term come last: a ledger still
        // unopened opens at the old start.
        LibInterestLedger.restartAccrual(loan, LibAutoExtend.grossAt(loan, block.timestamp));
        LibInterestLedger.setRate(LibVaipakam.storageSlot(), loan, c.rateBps);
        if (c.startsNow) loan.startTime = uint64(block.timestamp);
        loan.durationDays = c.durationDays;
        // The late fee was paid above, so the loan is on time again.
        LibLoanTerms.requireOnTimeAt(c.loanId, LibLoanClock.maturity(loan));
        // The borrower's vault records the loan its collateral is pledged
        // for: it learns the new terms on the standing lien, once the charge
        // above has settled the interest and the new term is written.
        LibFacet.crossFacetCall(
            abi.encodeCall(CollateralLienFacet.restateCollateralTerms, (c.loanId)), bytes4(0)
        );

        // ── The reward entries follow the term ───────────────────────
        // The change starts a new term: both sides keep what the old one
        // earned, late in grace too, as at a late repayment, and the new one
        // earns from today. The late days earn nothing.
        uint256 rewardResumeDay = LibInteractionRewards.closeLoanForContinuation(c.loanId, true);
        LibInteractionRewards.registerLoanFrom(
            c.loanId,
            c.lenderHolder,
            c.borrowerHolder,
            loan.principalAsset,
            loan.principal,
            c.rateBps,
            LibLoanClock.remainingTermDays(loan),
            rewardResumeDay
        );

        // #1384 — no Full tariff is paid for the terms that start here, so a
        // lender's Full stamp ends, late or not. The loan's reward limit and
        // the borrower's stamp stay.
        LibFacet.crossFacetCall(
            abi.encodeCall(FeeEntitlementFacet.repriceFeeEntitlementOnExtension, (c.loanId)),
            FeeEntitlementRepriceFailed.selector
        );

        emit LoanTermsChanged(
            c.loanId,
            c.caller,
            c.byAgreement,
            oldRateBps,
            c.rateBps,
            oldStartTime,
            loan.startTime,
            oldDurationDays,
            c.durationDays,
            charged.interest
        );
    }

    /// @dev The end the opening fee is priced to: the new due date, or 0 where
    ///      no day is added, for which nothing is charged.
    function _feeEnd(LibVaipakam.Loan storage loan, LibLoanTerms.Change calldata c) private view returns (uint256) {
        if (c.startsNow) return block.timestamp + c.durationDays * LibVaipakam.ONE_DAY;
        uint256 oldDays = loan.durationDays;
        if (c.durationDays == oldDays) return 0;
        return LibLoanClock.maturity(loan) + (c.durationDays - oldDays) * LibVaipakam.ONE_DAY;
    }
}
