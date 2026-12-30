// src/facets/GraceSaleQuoteFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibGraceSale} from "../libraries/LibGraceSale.sol";
import {LibDefaultRoute} from "../libraries/LibDefaultRoute.sol";
import {LibFallback} from "../libraries/LibFallback.sol";
import {LibSaleSizing} from "../libraries/LibSaleSizing.sol";
import {LibEntitlement} from "../libraries/LibEntitlement.sol";
import {LibPairCalm} from "../libraries/LibPairCalm.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibNumeraireValue} from "../libraries/LibNumeraireValue.sol";
import {SaleFloorFacet} from "./SaleFloorFacet.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IOrderMixin} from "@1inch/limit-order-protocol/contracts/interfaces/IOrderMixin.sol";
import {IAmountGetter} from "@1inch/limit-order-protocol/contracts/interfaces/IAmountGetter.sol";

/**
 * @title GraceSaleQuoteFacet
 * @author Vaipakam Developer Team
 * @notice The reads of the grace-period sale (#3334): the Diamond's answer to
 *         a grace-sale order's amounts (the order's extension names the
 *         Diamond as its amount getter), the price now, the default route
 *         an order by anyone follows, and how such an order is sized. All
 *         views; it holds and moves nothing. `GraceSaleFacet` self-calls
 *         {planGraceSaleByAnyone} when an order by anyone is posted and
 *         {graceSaleRouteNow} / {graceSalePriceNow} at every grace-sale fill,
 *         so the order and its fill read one rule.
 * @dev    Split off `GraceSaleFacet` along its read / write seam: the price
 *         and route reads (the default route, the price guard, the
 *         forced-sale floor and the pair's calm) would put that facet over
 *         EIP-170. Refreshed together with `GraceSaleFacet`: a posting or a
 *         fill on a Diamond that does not route these reads reverts
 *         `FunctionDoesNotExist`.
 */
contract GraceSaleQuoteFacet is IAmountGetter {
    /// @notice What {getGraceSale} reports for a loan's live grace-sale order.
    struct GraceSaleView {
        bool live;
        bool byAnyone;
        bytes32 orderHash;
        uint256 lot;
        uint64 startTime;
        uint64 endTime;
        uint256 startPrice;
        uint256 minPrice;
        uint256 floorNow;
        uint256 priceNow;
        /// @dev For an order by anyone, the lot's guarded value less the
        ///      tier's forced-sale floor now (0 on a loan agreed without a
        ///      price): the order never answers below it.
        uint256 guardedBound;
        /// @dev The default route read at posting (`LibDefaultRoute.Route`),
        ///      or `LibGraceSale.ROUTE_NOT_READ` for the holder's own order.
        uint8 route;
        /// @dev How the lot was sized (`LibGraceSale.LotSizing`).
        uint8 sizing;
        address namedTaker;
        /// @dev True when the named buyer now reads flagged (or the list
        ///      cannot be read): the order cannot fill, and the holder should
        ///      cancel it.
        bool namedTakerRefused;
        /// @dev True for an order by anyone while the price it needs is not
        ///      vouched for: it can't fill now, `priceNow` and `guardedBound`
        ///      are 0 (not known), and it can fill again once the price reads.
        bool priceWaits;
    }


    /// @notice The lot, start price, route and sizing of an order by anyone.
    struct AnyonePlan {
        uint256 lot;
        uint256 startPrice;
        uint8 route;
        uint8 sizing;
    }

    /**
     * @notice The lot, start price, route and sizing an order by anyone for
     *         loan `loanId` ending at `endTime` would carry if posted now
     *         (`GraceSaleFacet.postGraceSaleByAnyone` posts exactly this).
     *         Reverts by name where no such order may be posted: a default
     *         that would be refused, a price the guard does not vouch for, or
     *         a priced pair that is not calm.
     */
    function planGraceSaleByAnyone(uint256 loanId, uint64 endTime) external view returns (AnyonePlan memory plan) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        // The borrower's recovery time after a sequencer outage is theirs: no
        // order by anyone is posted inside it (the fill refuses it too).
        if (LibLoanClock.outageOrUnread()) revert GraceSaleSequencerRecovering(loanId);
        uint256 pledged = LibLoanCollateral.amount(loan);
        if (pledged == 0) revert GraceSaleNothingToSell(loanId, 0);
        LibGraceSale.PriceReading memory p = LibGraceSale.readPrice(loan);
        LibGraceSale.requireAnswer(loanId, p);
        LibDefaultRoute.Route route = LibDefaultRoute.erc20Route(loan);
        if (route == LibDefaultRoute.Route.Refused) revert GraceSaleDefaultRefused(loanId);
        plan.route = uint8(route);
        plan.lot = pledged;
        if (p.answer == LibGraceSale.PriceAnswer.UnpricedByAgreement) {
            plan.sizing = uint8(LibGraceSale.LotSizing.WholeLotAtFloor);
            return plan;
        }
        (uint256 cAt, uint256 pAt) = _requireCalm(loanId, loan);
        if (route == LibDefaultRoute.Route.Sale) {
            uint256 debt = LibEntitlement.currentBorrowBalance(loan) + LibVaipakam.calculateLateFee(loanId);
            uint256 bps = SaleFloorFacet(address(this)).saleFloorBps(loanId, debt).bps;
            (bool covers, uint256 sell,) =
                LibSaleSizing.sizeSaleAtRate(p.rate, LibGraceSale.floorAt(loanId, endTime), pledged, bps);
            if (covers) plan.lot = sell;
            plan.sizing = uint8(LibGraceSale.LotSizing.SizedToNeed);
            return plan;
        }
        plan.sizing = uint8(LibGraceSale.LotSizing.WholeLotFalling);
        plan.startPrice = Math.max(LibFallback.toPrincipal(p.rate, pledged), _checkpointValue(loan, pledged, cAt, pAt));
        if (plan.startPrice == 0) revert GraceSaleNothingToSell(loanId, pledged);
    }

    /// @dev Refuses a pair that is not calm against the last two hourly
    ///      checkpoints (`LibPairCalm`, the forced-sale floor's own bound) and
    ///      returns the last checkpoint's prices (1e18).
    function _requireCalm(uint256 loanId, LibVaipakam.Loan storage loan)
        private
        view
        returns (uint256 cAt, uint256 pAt)
    {
        address cAsset = LibLoanCollateral.asset(loan);
        (, uint256 cNow) = LibPairCalm.price1e18(cAsset);
        (, uint256 pNow) = LibPairCalm.price1e18(loan.principalAsset);
        LibPairCalm.Calm calm = (cNow == 0 || pNow == 0)
            ? LibPairCalm.Calm.NoCheckpoint
            : LibPairCalm.calmNow(
                cAsset, loan.principalAsset, cNow, pNow, LibVaipakam.cfgSaleFloor().calmMoveBps
            );
        if (calm != LibPairCalm.Calm.Calm) revert GraceSalePairNotCalm(loanId, uint8(calm));
        uint256 hour = block.timestamp / 1 hours - 1;
        cAt = LibPairCalm.checkpoint(cAsset, hour).price1e18;
        pAt = LibPairCalm.checkpoint(loan.principalAsset, hour).price1e18;
    }

    /// @dev `lot` of collateral in principal units at the last hourly
    ///      checkpoint's prices (`cAt`, `pAt`, 1e18 per whole token).
    function _checkpointValue(LibVaipakam.Loan storage loan, uint256 lot, uint256 cAt, uint256 pAt)
        private
        view
        returns (uint256)
    {
        uint8 dC = LibNumeraireValue.tokenDecimals(LibLoanCollateral.asset(loan));
        uint8 dP = LibNumeraireValue.tokenDecimals(loan.principalAsset);
        // One division, after the decimal scaling, so the rounding happens in
        // principal base units (a low-decimal collateral loses nothing).
        return Math.mulDiv(lot, cAt * 10 ** dP, pAt * 10 ** dC);
    }

    /// @dev The loan has no live grace-sale order.
    error GraceSaleNotLive(uint256 loanId);
    /// @dev The amount asked for is not the order's whole lot.
    error GraceSaleWholeLotOnly(uint256 asked, uint256 lot);
    /// @dev A time-based default of this loan would be refused, so no order
    ///      by anyone may be posted (the holder may still post their own).
    error GraceSaleDefaultRefused(uint256 loanId);
    /// @dev The pair is not calm against the last two hourly checkpoints
    ///      (`calm` is `LibPairCalm.Calm`: 1 no checkpoint, 2 moving), so no
    ///      priced order by anyone may be posted.
    error GraceSalePairNotCalm(uint256 loanId, uint8 calm);
    /// @dev The loan's collateral (`collateral` units left) is all sold or
    ///      worth nothing at the guard's price, so there is no lot to post.
    ///      The default closes the loan in kind.
    error GraceSaleNothingToSell(uint256 loanId, uint256 collateral);
    /// @dev The network is inside a sequencer outage or its recovery window,
    ///      so no order by anyone may be posted until it ends.
    error GraceSaleSequencerRecovering(uint256 loanId);


    // ══════════════════════════════════════════════════════════════
    //  The order's amounts
    // ══════════════════════════════════════════════════════════════

    /// @inheritdoc IAmountGetter
    /// @dev The order's taking amount: the price now for the whole lot. Any
    ///      other making amount is refused (one fill, the whole lot).
    function getTakingAmount(
        IOrderMixin.Order calldata,
        bytes calldata,
        bytes32 orderHash,
        address,
        uint256 makingAmount,
        uint256,
        bytes calldata
    ) external view returns (uint256) {
        (uint256 loanId, uint256 lot) = _liveLot(orderHash);
        if (makingAmount != lot) revert GraceSaleWholeLotOnly(makingAmount, lot);
        // Refused by name while the order's price waits, as the fill is.
        (uint256 price,,) = LibGraceSale.priceNow(loanId);
        return price;
    }

    /// @inheritdoc IAmountGetter
    /// @dev The whole lot when `takingAmount` is at least the price now, else
    ///      zero, which the protocol refuses as a zero-amount fill.
    function getMakingAmount(
        IOrderMixin.Order calldata,
        bytes calldata,
        bytes32 orderHash,
        address,
        uint256 takingAmount,
        uint256,
        bytes calldata
    ) external view returns (uint256) {
        (uint256 loanId, uint256 lot) = _liveLot(orderHash);
        (uint256 price,,) = LibGraceSale.priceNow(loanId);
        return takingAmount >= price ? lot : 0;
    }

    // ══════════════════════════════════════════════════════════════
    //  Reads
    // ══════════════════════════════════════════════════════════════

    /// @notice Loan `loanId`'s live grace-sale order, with its floor and
    ///         price now (`live` false and the rest zero when none).
    function getGraceSale(uint256 loanId) external view returns (GraceSaleView memory v) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.GraceSaleOrder storage o = s.graceSaleOrders[loanId];
        if (o.endTime == 0) return v;
        LibVaipakam.SwapToRepayIntentCommit storage c = s.intentCommits[loanId];
        v.live = true;
        v.byAnyone = o.byAnyone;
        v.orderHash = c.orderHash;
        v.lot = c.makerAmount;
        v.startTime = o.startTime;
        v.endTime = o.endTime;
        v.startPrice = o.startPrice;
        v.minPrice = o.minPrice;
        LibGraceSale.PriceReading memory p;
        (p, v.priceNow, v.floorNow, v.guardedBound) = LibGraceSale.tryPriceNow(loanId);
        v.priceWaits = p.answer == LibGraceSale.PriceAnswer.Refused;
        v.route = o.route;
        v.sizing = o.sizing;
        v.namedTaker = o.namedTaker;
        if (o.namedTaker != address(0)) {
            v.namedTakerRefused = LibVaipakam.openingScreenRefusal(o.namedTaker).length != 0;
        }
    }

    /**
     * @notice The live grace-sale order's price now for its whole lot, the
     *         live floor, and (for an order by anyone) the lot's guarded value
     *         less the tier's forced-sale floor (0 on a loan agreed without a
     *         price). Refused by name (`LibGraceSale.GraceSalePriceDistrusted`)
     *         while an order by anyone waits for its price.
     */
    function graceSalePriceNow(uint256 loanId) external view returns (uint256 price, uint256 floor, uint256 bound) {
        return LibGraceSale.priceNow(loanId);
    }

    /**
     * @notice The route a time-based default of loan `loanId` would take now
     *         (`LibDefaultRoute.Route`, as a number), or `readable = false`
     *         when a leg's price is distrusted. Never reverts on a distrusted
     *         price.
     */
    function graceSaleRouteNow(uint256 loanId) external view returns (bool readable, uint8 route) {
        LibDefaultRoute.Route r;
        (readable, r) = LibGraceSale.routeNow(LibVaipakam.storageSlot().loans[loanId]);
        route = uint8(r);
    }

    // ══════════════════════════════════════════════════════════════
    //  Internal
    // ══════════════════════════════════════════════════════════════

    /// @dev The loan and lot of the live grace-sale order `orderHash`.
    function _liveLot(bytes32 orderHash) private view returns (uint256 loanId, uint256 lot) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        loanId = s.orderHashToLoanId[orderHash];
        if (loanId == 0 || s.graceSaleOrders[loanId].endTime == 0) revert GraceSaleNotLive(loanId);
        lot = s.intentCommits[loanId].makerAmount;
    }
}
