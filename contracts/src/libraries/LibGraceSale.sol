// src/libraries/LibGraceSale.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibCollateralSettlement} from "./LibCollateralSettlement.sol";
import {LibFacet} from "./LibFacet.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/// @dev The one entry {LibGraceSale.clearAtFloorOrRequireNoIntent} reaches:
///      `GraceSaleFacet.clearGraceSaleAtFloor`, declared here so the repay and
///      cure facets that inline this library do not import the facet.
interface IGraceSaleClear {
    function clearGraceSaleAtFloor(uint256 loanId) external;
}

/**
 * @title LibGraceSale
 * @author Vaipakam Developer Team
 * @notice The price rule of a grace-period sale order (#3334): the live floor
 *         and the price now. The floor is what the lender and the treasury are
 *         owed at this moment (the full repayment's split, late fee included,
 *         `LibCollateralSettlement.liveFloor`) times one plus the listing
 *         buffer (`cfgPrepayListingBufferBps`, the NFT listing's own buffer),
 *         rounded up. The holder's order falls in a straight line from its
 *         start price at its start to its minimum at its end, and never
 *         answers below the floor; the at-floor order answers the floor. No
 *         price source is read.
 */
library LibGraceSale {
    /// @notice Whether loan `loanId`'s live intent order is a grace-period
    ///         sale order.
    function isGraceSale(uint256 loanId) internal view returns (bool) {
        return LibVaipakam.storageSlot().graceSaleOrders[loanId].endTime != 0;
    }

    /// @notice The live floor of loan `loanId` now: owed to the lender and
    ///         the treasury, times one plus the listing buffer, rounded up.
    function floorNow(uint256 loanId) internal view returns (uint256) {
        uint256 owed = LibCollateralSettlement.liveFloor(loanId, block.timestamp);
        uint256 scaled = owed * (LibVaipakam.BASIS_POINTS + LibVaipakam.storageSlot().cfgPrepayListingBufferBps);
        return (scaled + LibVaipakam.BASIS_POINTS - 1) / LibVaipakam.BASIS_POINTS;
    }

    /// @notice What the order asks now for its whole lot: the holder's falling
    ///         price, never below {floorNow}; the at-floor order's is the
    ///         floor.
    /// @param  loanId The loan whose grace-sale order is live.
    /// @return price  Principal units for the whole lot.
    /// @return floor  {floorNow}, returned so callers read it once.
    function priceNow(uint256 loanId) internal view returns (uint256 price, uint256 floor) {
        LibVaipakam.GraceSaleOrder storage o = LibVaipakam.storageSlot().graceSaleOrders[loanId];
        floor = floorNow(loanId);
        if (o.atFloor) return (floor, floor);
        uint256 start = o.startTime;
        uint256 end = o.endTime;
        if (block.timestamp <= start) {
            price = o.startPrice;
        } else if (block.timestamp >= end) {
            price = o.minPrice;
        } else {
            uint256 drop = o.startPrice - o.minPrice;
            price = o.startPrice - (drop * (block.timestamp - start)) / (end - start);
        }
        if (price < floor) price = floor;
    }

    /**
     * @notice The live-intent rule of every voluntary repayment and cure
     *         (repay in full or in part, the periodic interest payment, adding
     *         collateral): an at-floor grace-sale order, which anyone may post
     *         in grace for the lender's protection, is torn down at once by the
     *         step that pays or cures the loan; any other live intent order
     *         refuses the step (`IntentPending`), as before, and its holder
     *         cancels it first.
     * @dev    The teardown runs on `GraceSaleFacet` through one self-call, so
     *         the facets that inline this library carry no teardown code.
     */
    function clearAtFloorOrRequireNoIntent(uint256 loanId) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (s.intentCommits[loanId].orderHash == bytes32(0)) return;
        if (!s.graceSaleOrders[loanId].atFloor) revert IVaipakamErrors.IntentPending(loanId);
        LibFacet.crossFacetCall(abi.encodeCall(IGraceSaleClear.clearGraceSaleAtFloor, (loanId)), bytes4(0));
    }
}
