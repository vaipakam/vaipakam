// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";

/**
 * @title  LibBasketSaleTerms
 * @author Vaipakam Developer Team
 * @notice #4537 — whether a buyer's terms fit the basket of the loan whose
 *         lender position they buy: the buyer of a listing, who signs each
 *         leg, and the buyer whose lender basket offer a direct sale fills.
 *         One rule for both routes on what each leg may be.
 * @dev    A sale opens nothing: the legs stay where they are, under the loan's
 *         own lien, at the caps they opened with. So a buyer's cap is held
 *         against the cap recorded on the leg, and the loan's debt against its
 *         borrowing power at those caps is the sale admission's own check
 *         ({SaleAdmissionFacet.saleAdmission}). Together they keep the buyer
 *         inside every cap it stated.
 */
library LibBasketSaleTerms {
    /// @notice The buyer's terms do not name the loan's legs: a leg is
    ///         missing, not in the loan, or (a listing's signed legs) out of
    ///         the loan's order. `asset` is the leg at fault, or zero when the
    ///         number of legs differs.
    error BasketSaleLegMismatch(address asset);

    /// @notice The loan holds less of `asset` than the buyer signed for.
    error BasketSaleLegBelowSigned(address asset, uint256 held, uint256 signed);

    /// @notice The loan's leg opened at a higher cap than the buyer accepts
    ///         for `asset`.
    error BasketSaleLegCapAbove(address asset, uint16 openedAtBps, uint16 buyerCapBps);

    /**
     * @notice Require the legs a listing's buyer signed to fit `loan` now: the
     *         loan's assets in its order, each holding at least the signed
     *         amount, and opened at no more than the signed cap. A cap of zero
     *         admits no leg: on an opening it means "the tier's cap", and
     *         here there is no such cap to stand in for it, so it is refused
     *         instead of read as "any". A
     *         leg that grew since signing only helps the buyer.
     * @param loan   The basket loan listed for sale.
     * @param signed The buyer's legs. A line bound is the borrower's to state,
     *               so none may carry one.
     */
    function requireSigned(LibVaipakam.Loan storage loan, LibVaipakam.BasketLeg[] memory signed) internal view {
        LibVaipakam.BasketLeg[] memory held = LibLoanCollateral.basketLegs(loan.id);
        if (held.length == 0 || signed.length != held.length) revert BasketSaleLegMismatch(address(0));
        for (uint256 i; i < held.length; ++i) {
            address a = held[i].asset;
            if (signed[i].asset != a || signed[i].minLineBps != 0) revert BasketSaleLegMismatch(signed[i].asset);
            if (held[i].amount < signed[i].amount) {
                revert BasketSaleLegBelowSigned(a, held[i].amount, signed[i].amount);
            }
            _requireCap(held[i], signed[i].lenderCapBps);
        }
    }

    /**
     * @notice Require a lender basket offer's named assets to fit `loan` now:
     *         every leg of the loan is an asset the offer names, opened at no
     *         more than the offer's cap for it. The offer may name an asset
     *         the loan does not hold, as when it opens a loan.
     * @param loan    The basket loan being sold.
     * @param offered The offer's named assets, each with its cap (never 0).
     */
    function requireOffered(LibVaipakam.Loan storage loan, LibVaipakam.BasketLeg[] memory offered) internal view {
        LibVaipakam.BasketLeg[] memory held = LibLoanCollateral.basketLegs(loan.id);
        if (held.length == 0) revert BasketSaleLegMismatch(address(0));
        for (uint256 i; i < held.length; ++i) {
            uint256 j;
            while (j < offered.length && offered[j].asset != held[i].asset) ++j;
            if (j == offered.length) revert BasketSaleLegMismatch(held[i].asset);
            _requireCap(held[i], offered[j].lenderCapBps);
        }
    }

    /// @dev The leg's recorded opening cap against the buyer's.
    function _requireCap(LibVaipakam.BasketLeg memory held, uint16 capBps) private pure {
        if (held.openingCapBps > capBps) revert BasketSaleLegCapAbove(held.asset, held.openingCapBps, capBps);
    }
}
