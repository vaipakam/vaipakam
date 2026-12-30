// src/libraries/LibGraceSale.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibCollateralSettlement} from "./LibCollateralSettlement.sol";
import {LibFallback} from "./LibFallback.sol";
import {LibNumeraireValue} from "./LibNumeraireValue.sol";
import {LibSaleSizing} from "./LibSaleSizing.sol";
import {LibEntitlement} from "./LibEntitlement.sol";
import {LibDefaultRoute} from "./LibDefaultRoute.sol";
import {OracleFacet} from "../facets/OracleFacet.sol";
import {SaleFloorFacet} from "../facets/SaleFloorFacet.sol";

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
 *           there is none. Its price is read one way ({readPrice}), by the
 *           posting, the quote and the fill alike:
 *           a price the guard vouches for: the order never answers below the
 *           lot's value less the forced-sale floor of the loan's tier
 *           (`SaleFloorFacet.saleFloorBps`, #3359);
 *           no price source, on a loan both sides agreed to without a price:
 *           the live floor alone;
 *           anything else: the order waits. It is not posted, quoted or
 *           filled, and one already posted can fill again once the price
 *           reads.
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

    /// @notice What the price guard says about a loan's pair now, for an order
    ///         anyone posted.
    /// @dev Vouched: both assets have a price the guard vouches for.
    ///      UnpricedByAgreement: an asset has no price source, and the loan
    ///      was not priced at opening. Refused: a price is not vouched for,
    ///      or an asset of a loan priced at opening has no source now
    ///      (PRC-018), so the order waits.
    enum PriceAnswer {
        Vouched,
        UnpricedByAgreement,
        Refused
    }

    /// @notice {readPrice}'s answer: the rate when vouched for; the asset that
    ///         stands in the way otherwise, and whether it has no source at
    ///         all (`missing`) rather than a price nobody vouches for.
    struct PriceReading {
        PriceAnswer answer;
        LibFallback.Rate rate;
        address asset;
        bool missing;
    }

    /// @dev The price an order by anyone needs is not vouched for now
    ///      (`missing`: `asset` has no price source, on a loan priced at
    ///      opening), so the order is not posted, quoted or filled until it is.
    error GraceSalePriceDistrusted(uint256 loanId, address asset, bool missing);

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
     *         An order by anyone whose price waits is refused by name
     *         ({GraceSalePriceDistrusted}).
     * @return price The least the order accepts now.
     * @return floor The live floor now.
     * @return bound For an order by anyone, the lot's guarded value less the
     *               tier's forced-sale floor (0 on a loan agreed without a
     *               price, and always 0 for the holder's own order).
     */
    function priceNow(uint256 loanId) internal view returns (uint256 price, uint256 floor, uint256 bound) {
        PriceReading memory p;
        (p, price, floor, bound) = tryPriceNow(loanId);
        requireAnswer(loanId, p);
    }

    /// @notice {priceNow} without the refusal: while the price waits
    ///         (`p.answer == Refused`) `price` and `bound` are 0.
    function tryPriceNow(uint256 loanId)
        internal
        view
        returns (PriceReading memory p, uint256 price, uint256 floor, uint256 bound)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.GraceSaleOrder storage o = s.graceSaleOrders[loanId];
        floor = floorNow(loanId);
        uint256 start = o.startTime;
        uint256 end = o.endTime;
        if (!o.byAnyone) {
            // The holder's own order: the holder's price, no source read.
            if (block.timestamp <= start) {
                price = o.startPrice;
            } else if (block.timestamp >= end) {
                price = o.minPrice;
            } else {
                price = o.startPrice - ((o.startPrice - o.minPrice) * (block.timestamp - start)) / (end - start);
            }
            if (price < floor) price = floor;
            return (p, price, floor, 0);
        }
        LibVaipakam.Loan storage loan = s.loans[loanId];
        p = readPrice(loan);
        if (p.answer == PriceAnswer.Refused) return (p, 0, floor, 0);
        price = floor;
        if (o.startPrice > floor && block.timestamp < end) {
            uint256 from = o.startPrice;
            price = block.timestamp <= start
                ? from
                : from - ((from - floor) * (block.timestamp - start)) / (end - start);
        }
        if (p.answer == PriceAnswer.Vouched) {
            uint256 debt = LibEntitlement.currentBorrowBalance(loan) + LibVaipakam.calculateLateFee(loanId);
            // The cover is the whole pledge's against the debt; the tolerance
            // it allows is then applied to the lot sold (PRC-650).
            uint256 bps = SaleFloorFacet(address(this)).saleFloorBps(loanId, debt).bps;
            bound = LibSaleSizing.floorAtRate(p.rate, s.intentCommits[loanId].makerAmount, bps);
            if (bound > price) price = bound;
        }
    }

    /**
     * @notice The one reading of the price for an order anyone posted (see
     *         {PriceAnswer}): the posting plan, the price now, both amount
     *         reads and the fill's check ask it. Never reverts on a price.
     */
    function readPrice(LibVaipakam.Loan storage loan) internal view returns (PriceReading memory p) {
        address collateral = LibLoanCollateral.asset(loan);
        address principal = loan.principalAsset;
        (OracleFacet.PriceStatus c, uint256 cPrice,) = OracleFacet(address(this)).getAssetPriceStatus(collateral);
        (OracleFacet.PriceStatus q, uint256 qPrice,) = OracleFacet(address(this)).getAssetPriceStatus(principal);
        // No source comes first, as in {LibFallback.tryOracleRate}: it cannot
        // be waited out.
        if (c == OracleFacet.PriceStatus.Unavailable || q == OracleFacet.PriceStatus.Unavailable) {
            p.missing = true;
            p.asset = c == OracleFacet.PriceStatus.Unavailable ? collateral : principal;
            p.answer = LibVaipakam.loanPriced(loan) ? PriceAnswer.Refused : PriceAnswer.UnpricedByAgreement;
            return p;
        }
        if (_unvouched(collateral, c, cPrice)) {
            p.asset = collateral;
        } else if (_unvouched(principal, q, qPrice)) {
            p.asset = principal;
        } else {
            (, p.rate) = LibFallback.tryOracleRate(address(this), collateral, principal);
            return p;
        }
        p.answer = PriceAnswer.Refused;
    }

    /// @notice Refuses by name while the price an order by anyone needs waits.
    function requireAnswer(uint256 loanId, PriceReading memory p) internal pure {
        if (p.answer == PriceAnswer.Refused) revert GraceSalePriceDistrusted(loanId, p.asset, p.missing);
    }

    /**
     * @notice The route a time-based default of the loan would take now, or
     *         `readable = false` when the default itself would refuse for
     *         its prices ({PriceAnswer.Refused}). Never reverts on a price.
     */
    function routeNow(LibVaipakam.Loan storage loan)
        internal
        view
        returns (bool readable, LibDefaultRoute.Route route)
    {
        if (readPrice(loan).answer == PriceAnswer.Refused) return (false, LibDefaultRoute.Route.Refused);
        return (true, LibDefaultRoute.erc20Route(loan));
    }

    /// @dev Whether `asset`'s price, read as (`status`, `price`), is not
    ///      vouched for: its sources disagree, or it or the token's decimals
    ///      can't be read.
    function _unvouched(address asset, OracleFacet.PriceStatus status, uint256 price) private view returns (bool) {
        if (status == OracleFacet.PriceStatus.Divergent || price == 0) return true;
        (bool read,) = LibNumeraireValue.tryTokenDecimals(asset);
        return !read;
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
}
