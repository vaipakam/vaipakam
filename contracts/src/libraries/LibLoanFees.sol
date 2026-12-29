// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibFeeLevels} from "./LibFeeLevels.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibVaipakam} from "./LibVaipakam.sol";

/**
 * @title  LibLoanFees
 * @author Vaipakam Developer Team
 * @notice The fees a loan carries (owner decisions 2026-12-24, PLT-133 to
 *         PLT-135). They are recorded when the loan opens, from the figures in
 *         force ({LibFeeLevels}), and every settlement reads the loan's own
 *         record, so no later change of a fee touches an open loan.
 *
 *         **One step may change them afterwards: a sale of the loan**, and only
 *         downwards. The record then becomes the lower of its own figure and
 *         the one in force at the sale, for the platform's share of interest,
 *         its handling fee on a forced sale and the caller's reward. From then
 *         on it holds for everything not yet paid, interest the seller earned
 *         included. What the borrower owes does not change; the platform and
 *         the caller get less, nobody else.
 *
 *         A plain transfer of the position, a consolidation and an extension
 *         change nothing. The split of a close-out in kind is not lowered,
 *         because the lender's extra in it is the borrower's cost.
 * @dev    Two writers, held by `check-loan-fees-writer.mjs`: the opening
 *         ({recordAtOpening} and {limitByLeg}) and the sale ({lowerAtSale},
 *         called once, by `LibLoan.migrateLenderPosition`). A swap of the
 *         collateral asset writes only that asset's own limit
 *         ({replaceAssetLimit}).
 */
library LibLoanFees {
    /// @notice The figures of a loan a sale may lower, in basis points.
    /// @param interestShareBps  The platform's share of interest.
    /// @param handlingFeeBps    The platform's fee on a forced sale.
    /// @param rewardBaseBps     The caller's reward: the base the realized
    ///                          slippage is taken from.
    /// @param rewardMostBps     The most of the caller's reward.
    /// @param rewardAssetCapBps The collateral asset's own limit on it, the
    ///                          lowest of a basket's; 0 means none.
    struct Figures {
        uint16 interestShareBps;
        uint16 handlingFeeBps;
        uint16 rewardBaseBps;
        uint16 rewardMostBps;
        uint16 rewardAssetCapBps;
    }

    /// @notice A sale of loan `loanId` lowered fees it carries. Emitted only
    ///         when a figure changed; an unchanged one is the same in both.
    /// @custom:event-category state-change/loan-mutation
    event LoanFeesLoweredAtSale(uint256 indexed loanId, Figures oldFigures, Figures newFigures);

    /// @notice A loan would open with no share of interest recorded. The share
    ///         in force is never zero, so nothing reaches this; it holds the
    ///         rule every settlement relies on.
    error LoanFeesNotRecorded(uint256 loanId);

    // ── The opening ─────────────────────────────────────────────────────

    /// @notice Record the fees in force on a loan that opens. A basket's
    ///         assets follow, one by one ({limitByLeg}).
    function recordAtOpening(LibVaipakam.Loan storage loan) internal {
        uint256 share = LibFeeLevels.interestShareBps();
        if (share == 0) revert LoanFeesNotRecorded(loan.id);
        (uint256 base, uint256 most) = LibFeeLevels.callerReward();
        loan.treasuryFeeBps = uint16(share);
        loan.liquidationHandlingFeeBps = uint16(LibFeeLevels.handlingFeeBps());
        loan.rewardBaseBps = uint16(base);
        loan.rewardMostBps = uint16(most);
        loan.matchFeeBpsPlusOne = uint16(LibFeeLevels.matchFeeBps() + 1);
        // The split of a close-out in kind, which both parties agreed to by
        // opening the loan; a sale does not lower it.
        (uint256 extra, uint256 platform) = LibFeeLevels.fallbackSplit();
        loan.fallbackLenderBonusBpsAtInit = uint16(extra);
        loan.fallbackTreasuryBpsAtInit = uint16(platform);
        // A basket's record of its assets comes after this step, so here its one
        // collateral asset reads as none.
        address asset = LibLoanCollateral.asset(loan);
        if (asset != address(0)) loan.rewardAssetCapBps = uint16(LibFeeLevels.assetRewardCapBps(asset));
    }

    /// @notice Count a basket asset's own limit on the caller's reward as the
    ///         loan opens: the lowest of all assets is kept.
    function limitByLeg(LibVaipakam.Loan storage loan, address asset) internal {
        uint16 cap = loan.rewardAssetCapBps;
        uint16 next = _lowerLimit(cap, uint16(LibFeeLevels.assetRewardCapBps(asset)));
        if (next != cap) loan.rewardAssetCapBps = next;
    }

    /// @notice The borrower replaced the loan's one collateral asset: the
    ///         limit is the new asset's own, in force now.
    function replaceAssetLimit(LibVaipakam.Loan storage loan, address newAsset) internal {
        loan.rewardAssetCapBps = uint16(LibFeeLevels.assetRewardCapBps(newAsset));
    }

    // ── The sale ────────────────────────────────────────────────────────

    /**
     * @notice Lower `loan`'s fees to the figures a sale at this moment gives
     *         it, and say so when one changed.
     * @dev    After {LibInterestLedger.recordSale}, which settles interest
     *         already paid at the figures it was charged. Nothing can rise:
     *         {_lower} takes the smaller of two figures.
     */
    function lowerAtSale(LibVaipakam.Loan storage loan) internal {
        Figures memory own = figuresOf(loan);
        Figures memory next = _lower(own, _inForce(loan));
        assert(
            next.interestShareBps <= own.interestShareBps && next.handlingFeeBps <= own.handlingFeeBps
                && next.rewardBaseBps <= own.rewardBaseBps && next.rewardMostBps <= own.rewardMostBps
                && (own.rewardAssetCapBps == 0 || (next.rewardAssetCapBps != 0 && next.rewardAssetCapBps <= own.rewardAssetCapBps))
        );
        if (
            next.interestShareBps == own.interestShareBps && next.handlingFeeBps == own.handlingFeeBps
                && next.rewardBaseBps == own.rewardBaseBps && next.rewardMostBps == own.rewardMostBps
                && next.rewardAssetCapBps == own.rewardAssetCapBps
        ) return;
        loan.treasuryFeeBps = next.interestShareBps;
        loan.liquidationHandlingFeeBps = next.handlingFeeBps;
        loan.rewardBaseBps = next.rewardBaseBps;
        loan.rewardMostBps = next.rewardMostBps;
        loan.rewardAssetCapBps = next.rewardAssetCapBps;
        emit LoanFeesLoweredAtSale(loan.id, own, next);
    }

    /// @notice What a buyer of `loan` would carry: the figures a sale now
    ///         leaves on it, the same rule {lowerAtSale} writes. `mostShareBps`
    ///         is the most the share of interest can be if the sale happens
    ///         later: more than now only while a rise is announced, and never
    ///         more than the loan's own.
    function atSale(LibVaipakam.Loan storage loan) internal view returns (Figures memory next, uint256 mostShareBps) {
        next = _lower(figuresOf(loan), _inForce(loan));
        mostShareBps = next.interestShareBps;
        (, uint256 waiting, uint64 at,) = LibFeeLevels.view_(LibFeeLevels.Fee.InterestShare, address(0));
        if (at != 0) {
            uint256 later = waiting < loan.treasuryFeeBps ? waiting : loan.treasuryFeeBps;
            if (later > mostShareBps) mostShareBps = later;
        }
    }

    // ── Reads of the record ─────────────────────────────────────────────

    /// @notice The loan's recorded figures.
    function figuresOf(LibVaipakam.Loan storage loan) internal view returns (Figures memory f) {
        f.interestShareBps = loan.treasuryFeeBps;
        f.handlingFeeBps = loan.liquidationHandlingFeeBps;
        f.rewardBaseBps = loan.rewardBaseBps;
        f.rewardMostBps = loan.rewardMostBps;
        f.rewardAssetCapBps = loan.rewardAssetCapBps;
    }

    /// @notice The most a forced sale of `loan` pays its caller, in basis
    ///         points: the loan's most, lowered by its collateral's own limit.
    function rewardCapBps(LibVaipakam.Loan storage loan) internal view returns (uint256) {
        return _lowerLimit(loan.rewardMostBps, loan.rewardAssetCapBps);
    }

    /// @notice The caller's reward on `loan` for a sale that raised `proceeds`
    ///         of the `expected` the guarded prices gave: the base less the
    ///         realized slippage, at most {rewardCapBps}. The one curve every
    ///         forced sale uses, one asset or a basket.
    function rewardBps(LibVaipakam.Loan storage loan, uint256 proceeds, uint256 expected)
        internal
        view
        returns (uint256 bps)
    {
        bps = loan.rewardBaseBps;
        if (proceeds < expected) {
            uint256 slippage = ((expected - proceeds) * LibVaipakam.BASIS_POINTS) / expected;
            bps = slippage >= bps ? 0 : bps - slippage;
        }
        uint256 cap = rewardCapBps(loan);
        if (bps > cap) bps = cap;
    }

    /// @notice The fee `loan` pays on an internal match of its collateral, as
    ///         recorded when it opened.
    function matchFeeBps(LibVaipakam.Loan storage loan) internal view returns (uint256) {
        uint256 stored = loan.matchFeeBpsPlusOne;
        return stored == 0 ? 0 : stored - 1;
    }

    // ── Working ─────────────────────────────────────────────────────────

    /// @dev What a loan with `loan`'s collateral would record now.
    function _inForce(LibVaipakam.Loan storage loan) private view returns (Figures memory f) {
        f.interestShareBps = uint16(LibFeeLevels.interestShareBps());
        f.handlingFeeBps = uint16(LibFeeLevels.handlingFeeBps());
        (uint256 base, uint256 most) = LibFeeLevels.callerReward();
        f.rewardBaseBps = uint16(base);
        f.rewardMostBps = uint16(most);
        address[] memory assets = LibLoanCollateral.assets(loan);
        for (uint256 i; i < assets.length; ++i) {
            f.rewardAssetCapBps = _lowerLimit(f.rewardAssetCapBps, uint16(LibFeeLevels.assetRewardCapBps(assets[i])));
        }
    }

    /// @dev Figure by figure, the smaller of the two.
    function _lower(Figures memory a, Figures memory b) private pure returns (Figures memory f) {
        f.interestShareBps = _min(a.interestShareBps, b.interestShareBps);
        f.handlingFeeBps = _min(a.handlingFeeBps, b.handlingFeeBps);
        f.rewardBaseBps = _min(a.rewardBaseBps, b.rewardBaseBps);
        f.rewardMostBps = _min(a.rewardMostBps, b.rewardMostBps);
        f.rewardAssetCapBps = _lowerLimit(a.rewardAssetCapBps, b.rewardAssetCapBps);
    }

    function _min(uint16 a, uint16 b) private pure returns (uint16) {
        return a < b ? a : b;
    }

    /// @dev The smaller of two limits, where 0 means there is none.
    function _lowerLimit(uint16 a, uint16 b) private pure returns (uint16) {
        if (a == 0) return b;
        return b == 0 || a < b ? a : b;
    }
}
