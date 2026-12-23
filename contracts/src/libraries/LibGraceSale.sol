// src/libraries/LibGraceSale.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibCollateralSettlement} from "./LibCollateralSettlement.sol";
import {LibFacet} from "./LibFacet.sol";
import {LibFallback} from "./LibFallback.sol";
import {LibSaleSizing} from "./LibSaleSizing.sol";
import {LibEntitlement} from "./LibEntitlement.sol";
import {LibDefaultRoute} from "./LibDefaultRoute.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {OracleFacet} from "../facets/OracleFacet.sol";
import {SaleFloorFacet} from "../facets/SaleFloorFacet.sol";

/// @dev The one entry {LibGraceSale.clearAnyoneOrderOrRequireNoIntent} reaches:
///      `GraceSaleFacet.clearGraceSaleByAnyone`, declared here so the repay and
///      cure facets that inline this library do not import the facet.
interface IGraceSaleClear {
    function clearGraceSaleByAnyone(uint256 loanId) external;
}

/**
 * @title LibGraceSale
 * @author Vaipakam Developer Team
 * @notice The price rule of a grace-period sale order (#3334).
 *
 *         The live floor is what the lender and the treasury are owed at a
 *         moment (the full repayment's split, late fee included,
 *         `LibCollateralSettlement.liveFloor`) times one plus the listing
 *         buffer (`cfgPrepayListingBufferBps`, the NFT listing's own buffer),
 *         rounded up. No order ever answers below it.
 *
 *         - The holder's own order falls in a straight line from its start
 *           price at its start to its minimum at its end. No price source is
 *           read for it.
 *         - The order anyone may post inside grace follows the default the
 *           loan would take (`LibDefaultRoute`, read at posting): sized to
 *           need at the floor when the default would sell; the whole lot
 *           otherwise, falling from the lot's guarded value to the floor by
 *           its end when the price guard vouches a price, at the floor when
 *           there is none. While the guard vouches a price, it never answers
 *           below the lot's value less the forced-sale floor of the loan's
 *           tier (`SaleFloorFacet.saleFloorBps`, #3359); with the price
 *           distrusted or missing, only the live floor applies.
 */
library LibGraceSale {
    /// @notice How an order's lot was sized.
    /// @dev HolderChosen: the holder's own order (their lot, their price).
    ///      SizedToNeed: the default would sell, so the lot is what a forced
    ///      sale would sell to reach the floor at the order's end (the whole
    ///      lot when even that does not cover it). WholeLotFalling: the
    ///      default would move the collateral in kind or by the unpriced
    ///      fallback and the guard vouches a price, so the whole lot falls
    ///      from its guarded value to the floor. WholeLotAtFloor: the same
    ///      routes with no price, so the whole lot sits at the floor.
    enum LotSizing {
        HolderChosen,
        SizedToNeed,
        WholeLotFalling,
        WholeLotAtFloor
    }

    /// @notice The `route` of an order whose posting read no route (the
    ///         holder's own order).
    uint8 internal constant ROUTE_NOT_READ = type(uint8).max;

    function isGraceSale(uint256 loanId) internal view returns (bool) {
        return LibVaipakam.storageSlot().graceSaleOrders[loanId].endTime != 0;
    }

    /// @notice The live floor now.
    function floorNow(uint256 loanId) internal view returns (uint256) {
        return floorAt(loanId, block.timestamp);
    }

    /// @notice The live floor as it will stand at `asOf` (interest and late
    ///         fee accrued to then), with the listing buffer, rounded up.
    function floorAt(uint256 loanId, uint256 asOf) internal view returns (uint256) {
        uint256 owed = LibCollateralSettlement.liveFloor(loanId, asOf);
        uint256 scaled = owed * (LibVaipakam.BASIS_POINTS + LibVaipakam.storageSlot().cfgPrepayListingBufferBps);
        return (scaled + LibVaipakam.BASIS_POINTS - 1) / LibVaipakam.BASIS_POINTS;
    }

    /**
     * @notice The order's price now for its whole lot, and the live floor.
     * @return price The least the order accepts now.
     * @return floor The live floor now.
     * @return bound For an order by anyone, the lot's guarded value less the
     *               tier's forced-sale floor (0 when the guard vouches no
     *               price, and always 0 for the holder's own order).
     */
    function priceNow(uint256 loanId) internal view returns (uint256 price, uint256 floor, uint256 bound) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.GraceSaleOrder storage o = s.graceSaleOrders[loanId];
        floor = floorNow(loanId);
        uint256 start = o.startTime;
        uint256 end = o.endTime;
        if (!o.byAnyone) {
            if (block.timestamp <= start) {
                price = o.startPrice;
            } else if (block.timestamp >= end) {
                price = o.minPrice;
            } else {
                price = o.startPrice - ((o.startPrice - o.minPrice) * (block.timestamp - start)) / (end - start);
            }
            if (price < floor) price = floor;
            return (price, floor, 0);
        }
        price = floor;
        if (o.startPrice > floor && block.timestamp < end) {
            uint256 from = o.startPrice;
            price = block.timestamp <= start
                ? from
                : from - ((from - floor) * (block.timestamp - start)) / (end - start);
        }
        bound = guardedBound(s.loans[loanId], s.intentCommits[loanId].makerAmount);
        if (bound > price) price = bound;
    }

    /**
     * @notice The lot's value at the guard's price now less the forced-sale
     *         floor of the loan's tier, in principal units; 0 when the guard
     *         vouches no price for the pair (missing or distrusted).
     */
    function guardedBound(LibVaipakam.Loan storage loan, uint256 lot) internal view returns (uint256) {
        (bool ok, LibFallback.Rate memory r) = vouchedRate(loan);
        if (!ok) return 0;
        uint256 debt = LibEntitlement.currentBorrowBalance(loan) + LibVaipakam.calculateLateFee(loan.id);
        uint256 bps = SaleFloorFacet(address(this)).saleFloorBps(loan.id, lot, debt).bps;
        return LibSaleSizing.floorAtRate(r, lot, bps);
    }

    /**
     * @notice The pair's rate at the guard's price, or `ok = false` when
     *         either leg has no price or a distrusted one. Never reverts on a
     *         distrusted price.
     */
    function vouchedRate(LibVaipakam.Loan storage loan) internal view returns (bool ok, LibFallback.Rate memory r) {
        if (distrusted(loan)) return (false, r);
        return LibFallback.tryOracleRate(address(this), LibLoanCollateral.asset(loan), loan.principalAsset);
    }

    /**
     * @notice The route a time-based default of the loan would take now, or
     *         `readable = false` when either leg's price is distrusted (the
     *         default itself would refuse then). Never reverts on a
     *         distrusted price.
     */
    function routeNow(LibVaipakam.Loan storage loan)
        internal
        view
        returns (bool readable, LibDefaultRoute.Route route)
    {
        if (distrusted(loan)) return (false, LibDefaultRoute.Route.Refused);
        return (true, LibDefaultRoute.erc20Route(loan));
    }

    /// @notice Whether the guard distrusts either leg's price now.
    function distrusted(LibVaipakam.Loan storage loan) internal view returns (bool) {
        (OracleFacet.PriceStatus c,,) = OracleFacet(address(this)).getAssetPriceStatus(LibLoanCollateral.asset(loan));
        (OracleFacet.PriceStatus p,,) = OracleFacet(address(this)).getAssetPriceStatus(loan.principalAsset);
        return c == OracleFacet.PriceStatus.Divergent || p == OracleFacet.PriceStatus.Divergent;
    }

    /**
     * @notice The live-intent rule of every voluntary repayment and cure
     *         (repay in full or in part, the periodic interest payment, adding
     *         collateral): an order anyone posted in grace for the lender's
     *         protection is torn down at once by the step that pays or cures
     *         the loan; any other live intent order refuses the step
     *         (`IntentPending`), as before, and its holder cancels it first.
     * @dev    The teardown runs on `GraceSaleFacet` through one self-call, so
     *         the facets that inline this library carry no teardown code.
     */
    function clearAnyoneOrderOrRequireNoIntent(uint256 loanId) internal {
        if (LibVaipakam.storageSlot().intentCommits[loanId].orderHash == bytes32(0)) return;
        if (!isForcedOrder(loanId)) revert IVaipakamErrors.IntentPending(loanId);
        LibFacet.crossFacetCall(abi.encodeCall(IGraceSaleClear.clearGraceSaleByAnyone, (loanId)), bytes4(0));
    }

    /**
     * @notice #3334 — whether loan `loanId`'s one live intent commit is a
     *         grace-period order posted by ANYONE: a forced close, not a step
     *         the holder chose. The ONE reading of that fact: the fill's
     *         pre-hook (account-lock gate) and the vault guard's grant check
     *         ask it, so they cannot drift. True only while a commit is live
     *         AND its grace record says by anyone; every path that ends a
     *         commit deletes the record with it ({LibIntentCommit.teardown},
     *         the fill's post-hook) and registration clears any left over.
     */
    function isForcedOrder(uint256 loanId) internal view returns (bool) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return s.intentCommits[loanId].orderHash != bytes32(0) && s.graceSaleOrders[loanId].byAnyone;
    }

    /**
     * @notice #3334 — whether a live intent commit stops a repayment or cure
     *         of loan `loanId` (`IntentPending`): a commit the holder chose
     *         does; an order by anyone does not, since the step takes it down
     *         ({clearAnyoneOrderOrRequireNoIntent}). The previews read this so
     *         they answer as the entries do.
     */
    function intentBlocksRepay(uint256 loanId) internal view returns (bool) {
        return LibVaipakam.storageSlot().intentCommits[loanId].orderHash != bytes32(0) && !isForcedOrder(loanId);
    }
}
