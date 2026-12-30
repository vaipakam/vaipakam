// src/libraries/LibLiveOrder.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibFacet} from "./LibFacet.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/// @dev The two entries of the one host of {LibLiveOrder.givesWay}
///      (`GraceSaleFacet`), declared here so the facets that inline this
///      library do not import the facet.
interface ILiveOrderHost {
    function endOrderForStep(uint256 loanId, LibLiveOrder.OrderEnd step, address by) external;
    function orderStopsStep(uint256 loanId, LibLiveOrder.OrderEnd step, address by) external view returns (bool);
}

/**
 * @title LibLiveOrder
 * @author Vaipakam Developer Team
 * @notice The one rule for a live order on a loan's collateral (a
 *         repay-with-collateral order or a grace-period sale order) when
 *         another step on the loan arrives (PLT-040, PLT-041, PLT-051): the
 *         step either takes the order down in its own transaction, or is
 *         refused (`IntentPending`).
 *
 *         | Step                              | Order by anyone | Holder's order | Holder's order, platform paused |
 *         |-----------------------------------|-----------------|----------------|---------------------------------|
 *         | Repayment in full                 | comes down      | refuses        | comes down                      |
 *         | Part repayment, interest, added   | comes down      | refuses        | comes down for the borrower     |
 *         | collateral                        |                 |                | position's holder or its manager |
 *         | Extension, refinance, the exit    | comes down      | refuses        | (closed in a pause)             |
 *         | instruction's sales               |                 |                |                                 |
 *         | The holder's other steps          | refuses         | refuses        | refuses                         |
 *
 *         Once the order's own last moment has passed it can never fill, so
 *         every step, by anyone, takes it down.
 *
 * @dev    The rule and the teardown run on `GraceSaleFacet`, so the facets
 *         that ask carry only the question. The close-outs that protect the
 *         lender ask their own rule
 *         (`SwapToRepayIntentFacet.forceCancelIntentFor`).
 */
library LibLiveOrder {
    /// @notice What ended an order without a fill: the holder's cancel, or
    ///         the step that took it down. The steps stand in the order of the
    ///         table above; {givesWay} reads the groups from that order.
    enum OrderEnd {
        CancelledByHolder,
        RepaidInFull,
        RepaidInPart,
        InterestPaid,
        CollateralAdded,
        Extended,
        Refinanced,
        SoldAndRepaid,
        SoldAndReduced,
        RepaidFromCollateral,
        CollateralWithdrawn,
        CollateralSwapped,
        TermsChanged,
        ClosedEarly,
        OffsetUsed,
        HandedOver
    }

    /// @notice Whether an order gives way to `step` (the table above).
    /// @param step          The step that arrives; never CancelledByHolder.
    /// @param byAnyone      Whether the order was posted by anyone in grace.
    /// @param over          Whether the order's own last moment has passed.
    /// @param paused        Whether the platform is paused.
    /// @param fromHolder    Whether the step comes from the borrower
    ///                      position's holder or its manager.
    function givesWay(OrderEnd step, bool byAnyone, bool over, bool paused, bool fromHolder)
        internal
        pure
        returns (bool)
    {
        if (over) return true;
        if (step > OrderEnd.SoldAndReduced) return false;
        if (byAnyone) return true;
        if (!paused) return false;
        return step == OrderEnd.RepaidInFull || (fromHolder && step <= OrderEnd.CollateralAdded);
    }

    /// @notice Make way for `step`: with no live order nothing happens;
    ///         otherwise the order comes down here, or the step reverts
    ///         `IntentPending`. A step that fails afterwards leaves the order
    ///         as it was. Moves no token: the lot never left the vault.
    /// @param step The step that runs.
    /// @param by   Whose step it is: who pays, adds or asks, not the Diamond
    ///             or a runner acting on a standing instruction.
    function makeWay(uint256 loanId, OrderEnd step, address by) internal {
        if (!live(loanId)) return;
        LibFacet.crossFacetCall(abi.encodeCall(ILiveOrderHost.endOrderForStep, (loanId, step, by)), bytes4(0));
    }

    /// @notice Whether a live order refuses `step` by `by` now: {makeWay}'s
    ///         answer without its effect, for previews and plans.
    function stops(uint256 loanId, OrderEnd step, address by) internal view returns (bool) {
        return live(loanId) && ILiveOrderHost(address(this)).orderStopsStep(loanId, step, by);
    }

    /// @notice {stops} as a refusal.
    function requireWay(uint256 loanId, OrderEnd step, address by) internal view {
        if (stops(loanId, step, by)) revert IVaipakamErrors.IntentPending(loanId);
    }

    /// @notice Whether an order of either kind is live on the loan's
    ///         collateral.
    function live(uint256 loanId) internal view returns (bool) {
        return LibVaipakam.storageSlot().intentCommits[loanId].orderHash != bytes32(0);
    }
}
