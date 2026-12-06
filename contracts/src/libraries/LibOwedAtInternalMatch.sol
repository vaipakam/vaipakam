// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";

/**
 * @title  LibOwedAtInternalMatch
 * @notice #2427 — records what internal matching charged an ERC-20 loan it
 *         closed, so the lender-position holder can be shown the payout
 *         against a figure the protocol itself substantiates.
 * @dev    WHY NOT {LibOwedAtDefault}. That record is taken inside
 *         `EncumbranceMutateFacet.terminalize*`, where loan state is untouched
 *         up to the status write. A match decrements `loan.principal` BEFORE
 *         it terminalizes, so by then the principal is zero and the debt is
 *         gone. The figure exists only at the match steps themselves.
 *
 *         WHAT (#3819). A match can clear a loan in several steps while it
 *         stays `Active`. Each step pays the loan's lender interest first,
 *         then the late fee, then principal, and adds what it charged: the
 *         interest, the late fee and the principal it cleared, what the
 *         lender side received for them (`lenderProceeds`: the principal plus
 *         the interest and late fee less the treasury's ordinary share), and
 *         the matcher's fee, which is paid on top out of the other loan's
 *         collateral and never out of the lender's side. Repayments between
 *         steps are not steps and add nothing.
 *
 *         A step that leaves the loan with debt and no collateral closes it
 *         (`RiskMatchLiquidationFacet._closeExhausted`); the principal it
 *         leaves unpaid is stated as `principalUnpaid`, zero on an ordinary
 *         full match, so a reader tells the two closes apart.
 *
 *         WHEN IT IS REPORTED. The sum is stamped (`recordedAt`) only when a
 *         step closes the loan from `Active`, and only when it is the whole
 *         of what matching charged. It is flagged `incomplete` and never
 *         stamped when (a) any step ran while the loan was `FallbackPending`
 *         — that step settles on the fallback's own basis, which the loan's
 *         {LibOwedAtDefault} entry figure describes; or (b) the lender
 *         already held proceeds (`heldForLender`) when the first recorded step
 *         ran — a preclose or offset that paid the lender in part, so the
 *         lender's total payout would not be the whole of it.
 *         `ClaimViewFacet.getOwedAtInternalMatch` reports a stamped record
 *         only while the loan stands `InternalMatched`. Nothing is cleared: a
 *         loan that steps and is then repaid or defaults never reaches
 *         `InternalMatched` from `Active`, and `InternalMatched` is terminal,
 *         so a stale sum is never read.
 *
 *         NOT RECORDED: NFT rentals (they never internal-match).
 */
library LibOwedAtInternalMatch {
    /// @notice What internal matching charged `loanId`, in `asset`, when a
    ///         step closed it from `Active`.
    /// @dev    `principal + interest + lateFee` is the debt the steps cleared;
    ///         the lender side received `lenderProceeds` (the treasury's share
    ///         of the interest and late fee aside); `matcherFee` was paid on
    ///         top; `principalUnpaid` is the principal a close with no
    ///         collateral left wrote off (zero on a full match).
    /// @custom:event-category informational/settlement
    event OwedAtInternalMatchRecorded(
        uint256 indexed loanId,
        address indexed asset,
        uint256 principal,
        uint256 interest,
        uint256 lateFee,
        uint256 lenderProceeds,
        uint256 matcherFee,
        uint256 principalUnpaid
    );

    /// @notice #3819 — a match closed `loanId` out of `FallbackPending` with
    ///         its custody row used up and part of what the loan owes its
    ///         lender unpaid. The record above does not cover a loan matched
    ///         under the fallback, so the shortfall is stated here, in `asset`.
    /// @dev    `lenderDueUnpaid` is what a cure would still have charged:
    ///         the principal left, the interest unpaid on the loan's clock and
    ///         any late fee on that principal; `principalUnpaid` is the
    ///         principal alone. No fallback bonus: a match leg pays none and
    ///         a close by match owes none (design ruling 2026-12-01).
    /// @custom:event-category informational/settlement
    event FallbackShortfallAtInternalMatch(
        uint256 indexed loanId,
        address indexed asset,
        uint256 lenderDueUnpaid,
        uint256 principalUnpaid
    );

    /// @notice Add one match step to `loan`'s record. Called by
    ///         `RiskMatchLiquidationFacet` while `loan.status` is still the
    ///         status the step ran in.
    /// @param heldBefore     `heldForLender` before this step moved anything.
    /// @param principal      Principal the step cleared.
    /// @param interest       Interest the step charged.
    /// @param lateFee        Late fee the step charged.
    /// @param lenderProceeds What the lender side received for them.
    /// @param matcherFee     The matcher's fee, paid on top.
    function onStep(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        uint256 heldBefore,
        uint256 principal,
        uint256 interest,
        uint256 lateFee,
        uint256 lenderProceeds,
        uint256 matcherFee
    ) internal {
        if (loan.assetType != LibVaipakam.AssetType.ERC20) return;
        LibVaipakam.OwedAtInternalMatch storage r = s.owedAtInternalMatch[loan.id];
        // A step under the fallback follows an episode the record does not
        // cover (its shortfall is stated apart); and
        // lender proceeds already held when the FIRST recorded step runs mean
        // the lender was paid in part before the match saw the loan, so the
        // sum here could not be the whole of it.
        bool first = r.principal == 0 && r.interest == 0 && r.lateFee == 0;
        if (loan.status != LibVaipakam.LoanStatus.Active || (first && heldBefore != 0)) {
            r.incomplete = true;
            return;
        }
        if (r.incomplete) return;
        r.principal += principal;
        r.interest += interest;
        r.lateFee += lateFee;
        r.lenderProceeds += lenderProceeds;
        r.matcherFee += matcherFee;
    }

    /// @notice Stamp `loan`'s record when a step has closed it from `Active`.
    ///         An `incomplete` record is left unstamped.
    /// @param principalUnpaid Principal the close wrote off: zero on a full
    ///        match, the remaining principal on a close with no collateral.
    function onClose(LibVaipakam.Storage storage s, LibVaipakam.Loan storage loan, uint256 principalUnpaid)
        internal
    {
        if (loan.assetType != LibVaipakam.AssetType.ERC20) return;
        LibVaipakam.OwedAtInternalMatch storage r = s.owedAtInternalMatch[loan.id];
        if (r.incomplete) return;
        r.principalUnpaid = principalUnpaid;
        r.recordedAt = uint64(block.timestamp);
        emit OwedAtInternalMatchRecorded(
            loan.id,
            loan.principalAsset,
            r.principal,
            r.interest,
            r.lateFee,
            r.lenderProceeds,
            r.matcherFee,
            principalUnpaid
        );
    }

    /// @notice State what a match's close out of `FallbackPending` left unpaid
    ///         ({FallbackShortfallAtInternalMatch}).
    function onFallbackShortfall(LibVaipakam.Loan storage loan, uint256 lenderDueUnpaid, uint256 principalUnpaid)
        internal
    {
        emit FallbackShortfallAtInternalMatch(loan.id, loan.principalAsset, lenderDueUnpaid, principalUnpaid);
    }
}
