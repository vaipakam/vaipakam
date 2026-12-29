// src/libraries/LibSlotAsNew.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanClock} from "./LibLoanClock.sol";
import {LibIntentTerms} from "./LibIntentTerms.sol";
import {LibIntentFill} from "./LibIntentFill.sol";

/**
 * @title  LibSlotAsNew
 * @author Vaipakam Developer Team
 * @notice The ONE rule for whether an OPEN loan meets an Auto-lend slot's
 *         terms as if it were opened now: the slot's lifecycle choice, its
 *         smallest loan, its longest term and lend-until on the loan's
 *         maturity, and its effective rate floor for the term the loan has
 *         left.
 * @dev    Read by the takeover and the sale to a slot
 *         ({InstantTakeoverFacet}), where the slot takes the loan on, and by
 *         the collateral swap ({CollateralSwapFacet}, #4191), where the slot's
 *         owner already holds the loan and agrees to its new collateral. Each
 *         route raises its own named refusal from the facts returned here, so
 *         the rule is one and the errors stay the route's.
 */
library LibSlotAsNew {
    /// @notice Revert unless the slot's lifecycle choice admits the loan.
    function requireLifecycle(LibVaipakam.LenderIntent memory intent, LibVaipakam.Loan storage loan)
        internal
        view
    {
        LibIntentTerms.Lifecycle verdict =
            LibIntentTerms.lifecycleVerdict(intent.acceptsProRata, loan.useFullTermInterest, loan.allowsPartialRepay);
        if (verdict == LibIntentTerms.Lifecycle.FullTermRequired) revert LibIntentFill.LenderIntentFullTermRequired();
        if (verdict == LibIntentTerms.Lifecycle.PartialRepayNotAllowed) {
            revert LibIntentFill.LenderIntentPartialRepayNotAllowed();
        }
    }

    /// @notice Revert unless the loan's outstanding principal reaches the
    ///         slot's smallest loan (`minFillAmount`), the floor every fill
    ///         of the slot applies ({LibIntentFill.admitFill}).
    function requireMinAmount(LibVaipakam.LenderIntent memory intent, LibVaipakam.Loan storage loan)
        internal
        view
    {
        if (loan.principal < intent.minFillAmount) revert LibIntentFill.LenderIntentFillBelowMin();
    }

    /// @notice The latest due date a loan the slot opened now could have: its
    ///         longest term from now, or its lend-until when that is earlier.
    function latestDue(LibVaipakam.LenderIntent memory intent) internal view returns (uint256 due) {
        due = block.timestamp + uint256(intent.maxDurationDays) * 1 days;
        if (intent.lendUntil != 0 && intent.lendUntil < due) due = intent.lendUntil;
    }

    /// @notice The loan's maturity, whether it fits the slot's longest term
    ///         and lend-until counted from now, and the slot's effective rate
    ///         floor for the whole days the loan has left (#3635 A: a linked
    ///         slot reads its linked rate, and refuses by name while the link
    ///         cannot be used). The floor is 0 when the term does not fit.
    function termAndFloor(LibVaipakam.LenderIntent memory intent, LibVaipakam.Loan storage loan)
        internal
        view
        returns (bool termFits, uint256 maturity, uint256 floorBps)
    {
        maturity = LibLoanClock.maturity(loan);
        termFits = maturity <= latestDue(intent);
        // A term that does not fit is refused first, so the floor (which may
        // refuse by name for an unusable link) is read only for one that does.
        if (!termFits) return (false, maturity, 0);
        uint256 left = maturity > block.timestamp ? maturity - block.timestamp : 0;
        floorBps = LibIntentFill.slotFloor(intent, loan.principalAsset, (left + 1 days - 1) / 1 days);
    }
}
