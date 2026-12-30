// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibOfferCreate} from "../libraries/LibOfferCreate.sol";
import {LibBasketOfferCreate} from "../libraries/LibBasketOfferCreate.sol";
import {LibOfferAdmission} from "../libraries/LibOfferAdmission.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibDepositoryLedger} from "../libraries/LibDepositoryLedger.sol";
import {LibReadyBalance} from "../libraries/LibReadyBalance.sol";
import {OfferMaterializeFacet} from "./OfferMaterializeFacet.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";
import {LibSignedOffer} from "../libraries/LibSignedOffer.sol";
import {LibOfferPriceGuard} from "../libraries/LibOfferPriceGuard.sol";
import {LibSettingsVersion} from "../libraries/LibSettingsVersion.sol";

/**
 * @title BasketOfferFacet
 * @author Vaipakam Developer Team
 * @notice #4537 A3 — posting a basket offer: an ERC-20 loan offer whose
 *         collateral is two or three ERC-20 legs.
 *
 *         A lender's basket offer names the assets it accepts, two or three,
 *         each with the lender's own cap; it fills a basket of any two of
 *         them or of all three. A borrower's basket offer names its legs and
 *         their amounts, which go into the borrower's own vault and stay
 *         there under one lien until the offer fills or ends.
 *
 *         Every other offer term is the single offer's, in the same
 *         `CreateOfferParams`, with every collateral field zero. Posting is
 *         refused while the basket switch is off ({BasketFacet}).
 * @dev Its own facet so the single-offer hosts, which sit at EIP-170, carry
 *      none of the basket steps. The steps are {LibBasketOfferCreate}'s.
 */
contract BasketOfferFacet is DiamondReentrancyGuard, DiamondPausable, IVaipakamErrors {
    /// @notice Offer `offerId` is a basket with these legs: each asset, and
    ///         for a borrower's offer its amount, for a lender's offer its
    ///         own cap (basis points), and for a borrower's offer the lowest
    ///         liquidation line it accepts per leg (#4475, basis points, 0 =
    ///         any; always 0 on a lender's offer). `OfferCreated` is emitted
    ///         in the same step and names no collateral.
    /// @custom:event-category state-change/offer-mutation
    event BasketLegsOffered(
        uint256 indexed offerId, address[] assets, uint256[] amounts, uint16[] lenderCapsBps, uint16[] minLinesBps
    );

    /**
     * @notice Post a basket offer.
     * @dev The steps: check and build the offer, record it, record its legs,
     *      bring the creator's assets into their vault (a lender's principal
     *      up to `amountMax`, or each of a borrower's legs), then the position
     *      token, the lock and the book entry. Any refusal reverts the whole
     *      post. The legs' value against the principal is the fill's check,
     *      not this one.
     * @param params     The offer's terms. Every collateral field must be zero;
     *                   the loan is an ERC-20 loan.
     * @param legs       The legs. A lender's: each asset with its own cap
     *                   above zero, no amount and no line bound. A
     *                   borrower's: each asset with its amount, no caps, and
     *                   the lowest liquidation line it accepts for the asset
     *                   (#4475, 0 = any). The offer's single bound fields
     *                   must be zero: a basket states its bound per leg.
     * @param validUntil The last second the caller will accept this post
     *                   landing (zero: no deadline).
     * @return offerId The new offer's id.
     */
    function createBasketOffer(
        LibVaipakam.CreateOfferParams calldata params,
        LibVaipakam.BasketLeg[] calldata legs,
        uint64 validUntil
    ) external nonReentrant whenNotPaused returns (uint256 offerId) {
        LibTiming.requireDeadline(validUntil);
        LibVaipakam.Offer memory offer = LibBasketOfferCreate.build(msg.sender, params, legs);
        offerId = LibOfferCreate.rest(msg.sender, offer);
        LibBasketOfferCreate.recordLegs(offerId, legs, params.lendingAsset);
        LibFacet.vaultOf(msg.sender);
        if (params.offerType == LibVaipakam.OfferType.Lender) {
            _deposit(msg.sender, params.lendingAsset, params.amountMax == 0 ? params.amount : params.amountMax);
        } else {
            for (uint256 i; i < legs.length; ++i) {
                _deposit(msg.sender, legs[i].asset, legs[i].amount);
            }
        }
        LibBasketOfferCreate.finish(msg.sender, offerId, params, legs, LibOfferAdmission.Route.UserPosted);
        _emitLegs(offerId, legs);
    }

    /**
     * @notice Materialize a lender's signed basket order as a basket offer,
     *         funded from the lender's own vault (#4537 A3c).
     * @dev    Callable only by the Diamond itself: the signed basket fill
     *         ({BasketSignedOfferFacet}) self-calls it after the order's
     *         signature and fill checks. The offer is built and recorded by
     *         the same steps as {createBasketOffer}. The principal is the
     *         lender's free vault balance (not under any lien), drawn from its
     *         ready balance and its depository record exactly as a single
     *         vault-backed signed offer's is, then locked as on a posted offer.
     * @param signer The order's signer, the offer's creator.
     * @param params The order's terms as offer parameters; a lender's, with
     *               every collateral field zero.
     * @param legs   The named assets, each with the lender's cap.
     * @param limits What must still hold for the signature to count: the
     *               signer's settings version, and no price-move limit.
     * @return offerId The materialized offer's id.
     */
    function createSignedBasketOfferVault(
        address signer,
        LibVaipakam.CreateOfferParams calldata params,
        LibVaipakam.BasketLeg[] calldata legs,
        LibSignedOffer.MakerLimits calldata limits
    ) external whenNotPaused returns (uint256 offerId) {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        if (params.offerType != LibVaipakam.OfferType.Lender) revert OfferMaterializeFacet.SignedOfferUnsupportedShape();
        LibSettingsVersion.requireSigned(signer, limits.settingsVersion); // VLT-752
        // #3358 — a basket has no one price to measure a limit from.
        LibOfferPriceGuard.requireSignedForm(
            limits.maxPriceMoveBps, limits.refCollateralPrice1e18, limits.refPrincipalPrice1e18, false
        );
        LibVaipakam.Offer memory offer = LibBasketOfferCreate.build(signer, params, legs);
        // The loan is compared with what the lender signed, not with the
        // standing read as its offer is written for this fill.
        offer.principalLiquidity = limits.lendingAgreed;
        offerId = LibOfferCreate.rest(signer, offer);
        LibBasketOfferCreate.recordLegs(offerId, legs, params.lendingAsset);
        uint256 amount = params.amountMax == 0 ? params.amount : params.amountMax;
        uint256 free = LibEncumbrance.freeBalance(
            signer, params.lendingAsset, 0, LibVaipakam.trackedHolding(signer, params.lendingAsset, 0)
        );
        free = LibDepositoryLedger.withdrawable(signer, params.lendingAsset, 0, free);
        if (free < amount) {
            revert OfferMaterializeFacet.SignedOfferInsufficientFreeBalance(params.lendingAsset, free, amount);
        }
        LibDepositoryLedger.debit(signer, params.lendingAsset, 0, amount);
        LibReadyBalance.spendViaHost(signer, params.lendingAsset, amount);
        LibBasketOfferCreate.finish(signer, offerId, params, legs, LibOfferAdmission.Route.SignedMaterialize);
        _emitLegs(offerId, legs);
    }

    /**
     * @notice Post the listing of a basket loan's lender position for sale
     *         (#4537): a borrower-type offer naming the loan's assets, with no
     *         amount on any leg, as a single loan's listing names its
     *         collateral with amount zero.
     * @dev    Callable only by the Diamond itself: `EarlyWithdrawalFacet`
     *         self-calls it inside its own create (`saleVehicleCreate`), and
     *         links the offer to the loan after. Nothing is deposited or
     *         locked. The buyer accepts it through `acceptBasketOffer`,
     *         signing the least each leg must hold; the loan's own record is
     *         what the acceptance is checked against ({BasketLoanFacet}).
     * @param seller The position's holder, the offer's creator.
     * @param params The listing's terms, every collateral field zero.
     * @param legs   The loan's assets in its leg order, every figure zero.
     * @return offerId The listing's offer id.
     */
    function createBasketSaleOffer(
        address seller,
        LibVaipakam.CreateOfferParams calldata params,
        LibVaipakam.BasketLeg[] calldata legs
    ) external whenNotPaused returns (uint256 offerId) {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        if (!LibVaipakam.storageSlot().saleVehicleCreate) revert LibBasketOfferCreate.BasketOfferShapeInvalid();
        LibVaipakam.Offer memory offer = LibBasketOfferCreate.build(seller, params, legs);
        offerId = LibOfferCreate.rest(seller, offer);
        LibBasketOfferCreate.recordLegs(offerId, legs, params.lendingAsset);
        LibFacet.vaultOf(seller);
        LibBasketOfferCreate.finish(seller, offerId, params, legs, LibOfferAdmission.Route.OnBehalf);
        _emitLegs(offerId, legs);
    }

    /// @dev Bring `amount` of `asset` from `creator`'s wallet into their
    ///      vault through the vault's own measured deposit.
    function _deposit(address creator, address asset, uint256 amount) private {
        LibFacet.crossFacetCall(
            abi.encodeCall(VaultFactoryFacet.vaultDepositERC20, (creator, asset, amount)),
            VaultDepositFailed.selector
        );
    }

    function _emitLegs(uint256 offerId, LibVaipakam.BasketLeg[] calldata legs) private {
        uint256 n = legs.length;
        address[] memory assets = new address[](n);
        uint256[] memory amounts = new uint256[](n);
        uint16[] memory caps = new uint16[](n);
        uint16[] memory lines = new uint16[](n);
        for (uint256 i; i < n; ++i) {
            assets[i] = legs[i].asset;
            amounts[i] = legs[i].amount;
            caps[i] = legs[i].lenderCapBps;
            lines[i] = legs[i].minLineBps;
        }
        emit BasketLegsOffered(offerId, assets, amounts, caps, lines);
    }
}
