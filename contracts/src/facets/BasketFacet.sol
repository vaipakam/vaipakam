// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibAccessControl} from "../libraries/LibAccessControl.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";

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
contract BasketFacet is IVaipakamErrors, IBasketHealth {
    /// @notice The basket switch changed.
    /// @param enabled Whether new basket offers and loans are admitted now.
    /// @param by      The wallet that changed it.
    /// @custom:event-category informational/config
    event BasketsEnabledSet(bool enabled, address indexed by);

    /// @notice New basket offers and loans are switched off.
    error BasketsDisabled();

    /// @notice #4537 — the basket health read is not built yet (part A2 fills
    ///         it), so every step that decides on a basket's health refuses.
    error BasketHealthNotBuilt(uint256 loanId);

    /// @notice Leg `asset` has no price the price guard vouches for now
    ///         (`status` is the guard's reading: 1 no price, 2 a price the
    ///         quorum distrusts), so it cannot back a basket.
    error BasketLegNotPriced(address asset, uint8 status);

    /// @notice Leg `asset` is not liquid (no price feed with a deep enough
    ///         market), so it cannot back a basket.
    error BasketLegNotLiquid(address asset);

    /// @notice A lender's leg must state its own cap, above zero and at most
    ///         100% (10,000 basis points), and no amount; a borrower's leg
    ///         must state an amount and no caps.
    error BasketLegTermsInvalid(address asset);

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
    /**
     * @notice The one admission rule for a basket's legs, asked at offer
     *         creation and again at every fill: the switch is on, the legs
     *         have the basket shape (two or three, distinct, none the lending
     *         asset), each leg is an ERC-20 that is not paused, not a platform
     *         position token, liquid and priced by the guard now, and each leg's terms
     *         fit its side.
     * @dev Diamond-only self-call (`address(this)`), so the offer and fill
     *      hosts near EIP-170 carry one call instead of the rule. A leg is an
     *      ERC-20 by construction: `BasketLeg` carries no token id or type.
     *      Reverts with the first refusal.
     * @param legs The legs (a lender's accepted assets, or a borrower's legs).
     * @param lendingAsset The asset lent.
     * @param lenderSide True for a lender's offer or slot (each leg names its
     *        own cap, 1 to 10,000 basis points, and no amount); false for a borrower's legs
     *        (an amount above zero and no caps; the caps are stamped at
     *        opening).
     */
    function requireBasketLegsAdmitted(LibVaipakam.BasketLeg[] calldata legs, address lendingAsset, bool lenderSide)
        external
        view
    {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        if (!LibVaipakam.storageSlot().basketsEnabled) revert BasketsDisabled();
        LibLoanCollateral.requireBasketShape(legs, lendingAsset);
        for (uint256 i; i < legs.length; ++i) {
            address a = legs[i].asset;
            if (
                lenderSide
                    ? (
                        legs[i].lenderCapBps == 0 || legs[i].lenderCapBps > LibVaipakam.BASIS_POINTS
                            || legs[i].amount != 0 || legs[i].openingCapBps != 0
                    )
                    : (legs[i].amount == 0 || legs[i].lenderCapBps != 0 || legs[i].openingCapBps != 0)
            ) revert BasketLegTermsInvalid(a);
            LibFacet.requireAssetNotPaused(a);
            LibPositionNFT.requireNotPositionToken(a);
            (OracleFacet.PriceStatus status,,) = OracleFacet(address(this)).getAssetPriceStatus(a);
            if (status != OracleFacet.PriceStatus.Priced) revert BasketLegNotPriced(a, uint8(status));
            if (OracleFacet(address(this)).checkLiquidity(a) != LibVaipakam.LiquidityStatus.Liquid) {
                revert BasketLegNotLiquid(a);
            }
        }
    }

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

    /**
     * @inheritdoc IBasketHealth
     * @dev #4537 — a fail-closed stub until part A2 writes the basket
     *      valuation here (or moves this same signature to its own host).
     *      It refuses every loan, so no step acts on a figure nobody computed.
     */
    function basketHealthFactor(uint256 loanId) external pure returns (uint256, uint256, uint256) {
        revert BasketHealthNotBuilt(loanId);
    }
}
