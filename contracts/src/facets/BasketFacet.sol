// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibAccessControl} from "../libraries/LibAccessControl.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title BasketFacet
 * @author Vaipakam Developer Team
 * @notice Basket loans (#4537): a loan whose collateral is two or three
 *         ERC-20 legs instead of one asset. This facet holds the switch that
 *         admits new basket offers and loans, and the two reads that say how
 *         a loan's or an offer's collateral is held.
 *
 *         The switch is asymmetric, like the per-asset pause: turning baskets
 *         ON is the ADMIN's (behind the timelock after handover), turning
 *         them OFF is the ADMIN's or the PAUSER's, at once. Turning them off
 *         stops new basket offers and loans only; an open basket loan keeps
 *         every way to end it.
 *
 *         The leg record is read and written only through
 *         `LibLoanCollateral`; every route that reads one collateral refuses
 *         a basket there (`BasketNotSupported`).
 * @dev Holds no state of its own. The switch ships off.
 */
contract BasketFacet is IVaipakamErrors {
    /// @notice The basket switch changed.
    /// @param enabled Whether new basket offers and loans are admitted now.
    /// @param by      The wallet that changed it.
    /// @custom:event-category informational/config
    event BasketsEnabledSet(bool enabled, address indexed by);

    /**
     * @notice Turn new basket offers and loans on or off.
     * @dev On: ADMIN_ROLE only. Off: ADMIN_ROLE or PAUSER_ROLE, so the fast
     *      incident key can stop new baskets without the timelock. Setting
     *      the value it already has still emits, so every call is on record.
     * @param enabled True to admit new baskets, false to stop them.
     */
    function setBasketsEnabled(bool enabled) external {
        if (
            !LibAccessControl.hasRole(LibAccessControl.ADMIN_ROLE, msg.sender)
                && (enabled || !LibAccessControl.hasRole(LibAccessControl.PAUSER_ROLE, msg.sender))
        ) {
            revert LibAccessControl.AccessControlUnauthorizedAccount(
                msg.sender, enabled ? LibAccessControl.ADMIN_ROLE : LibAccessControl.PAUSER_ROLE
            );
        }
        LibVaipakam.storageSlot().basketsEnabled = enabled;
        emit BasketsEnabledSet(enabled, msg.sender);
    }

    /// @notice Whether new basket offers and loans are admitted now.
    function basketsEnabled() external view returns (bool) {
        return LibVaipakam.storageSlot().basketsEnabled;
    }

    /**
     * @notice How loan `loanId`'s collateral is held.
     * @param loanId The loan.
     * @return kind `Basket` when the loan holds legs, `Single` otherwise
     *         (also for an id no loan has).
     * @return legs A basket's legs (asset, amount, the opening cap stamped at
     *         opening and the lender's own cap, in basis points); one leg for a
     *         single ERC-20 collateral, with no caps; none for an NFT
     *         collateral, which `getLoanDetails` describes by its token, or
     *         for an id no loan has.
     */
    function getLoanCollateral(uint256 loanId)
        external
        view
        returns (LibVaipakam.CollateralKind kind, LibVaipakam.BasketLeg[] memory legs)
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        kind = LibLoanCollateral.isBasket(loan) ? LibVaipakam.CollateralKind.Basket : LibVaipakam.CollateralKind.Single;
        legs = LibLoanCollateral.legs(loan);
    }

    /**
     * @notice How offer `offerId`'s collateral is held.
     * @param offerId The offer.
     * @return kind `Basket` when the offer holds legs, `Single` otherwise
     *         (also for an id no offer has).
     * @return legs A borrower's offer: the legs it offers (no caps). A
     *         lender's offer: the assets it accepts, each with the lender's
     *         own cap (zero = the tier's cap alone), amount zero. One leg for
     *         a single ERC-20 collateral; none for an NFT collateral or for an
     *         id no offer has.
     */
    function getOfferCollateral(uint256 offerId)
        external
        view
        returns (LibVaipakam.CollateralKind kind, LibVaipakam.BasketLeg[] memory legs)
    {
        LibVaipakam.Offer storage offer = LibVaipakam.storageSlot().offers[offerId];
        kind = LibLoanCollateral.isBasket(offer) ? LibVaipakam.CollateralKind.Basket : LibVaipakam.CollateralKind.Single;
        legs = LibLoanCollateral.legs(offer);
    }
}
