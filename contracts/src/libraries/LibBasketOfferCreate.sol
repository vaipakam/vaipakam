// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibOfferCreate} from "./LibOfferCreate.sol";
import {LibDueBy} from "./LibDueBy.sol";
import {LibOfferAdmission} from "./LibOfferAdmission.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibEncumbrance} from "./LibEncumbrance.sol";
import {LibRiskAccess} from "./LibRiskAccess.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibAssetKind} from "./LibAssetKind.sol";
import {LibFacet} from "./LibFacet.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {OfferCreateFacet} from "../facets/OfferCreateFacet.sol";
import {OfferBookFacet} from "../facets/OfferBookFacet.sol";
import {EncumbranceMutateFacet} from "../facets/EncumbranceMutateFacet.sol";
import {BasketFacet} from "../facets/BasketFacet.sol";
import {OracleFacet} from "../facets/OracleFacet.sol";

/**
 * @title LibBasketOfferCreate
 * @author Vaipakam Developer Team
 * @notice #4537 A3 — offer creation for a basket: an ERC-20 loan whose
 *         collateral is two or three ERC-20 legs. It reuses offer creation's
 *         own steps ({LibOfferCreate}: the principal fields, the record, the
 *         position token, the book) and replaces only the collateral steps,
 *         which for a basket are per leg:
 *
 *         - the single collateral fields stay empty, and the legs are written
 *           to the offer's leg record right after the record exists;
 *         - every leg passes the one admission rule
 *           ({BasketFacet.requireBasketLegsAdmitted}: the switch, the shape,
 *           price, pause, the side's terms);
 *         - the risk-access gate runs once per leg pair;
 *         - a borrower's legs are locked under one basket lien
 *           ({LibEncumbrance.lienOfferBasket}, part B); a lender's principal
 *           is locked exactly as on a single offer.
 *
 *         What a basket offer does not carry in the first version is refused
 *         by name: an NFT loan, a collateral range, a refinance request and a
 *         parallel sale. Whether the legs can back the principal is the fill's
 *         question ({LibBasketValue}, part A2), asked when the loan opens.
 *
 *         Only `BasketOfferFacet` inlines this library, so none of it lands
 *         in the single-offer hosts.
 */
library LibBasketOfferCreate {
    /// @notice The basket offer's parameters carry something a basket does
    ///         not take: a single collateral field, a non-ERC-20 loan, a
    ///         collateral range, a refinance request or a parallel sale; or a
    ///         borrower's basket offer leaves `amountMax` unstated or is not
    ///         all-or-nothing.
    error BasketOfferShapeInvalid();

    /// @notice Run every check basket-offer creation makes and build the
    ///         offer as a value, writing nothing; the legs are checked but not
    ///         yet recorded (the record needs the id {LibOfferCreate.rest}
    ///         allocates).
    /// @param creator The offer's creator.
    /// @param params  The creation parameters; every collateral field zero.
    /// @param legs    The legs: a lender's accepted assets with its caps, or a
    ///                borrower's assets with their amounts.
    /// @return offer  The offer as it would be stored, with id zero.
    function build(
        address creator,
        LibVaipakam.CreateOfferParams calldata params,
        LibVaipakam.BasketLeg[] calldata legs
    ) internal returns (LibVaipakam.Offer memory offer) {
        if (
            params.assetType != LibVaipakam.AssetType.ERC20
                || params.collateralAssetType != LibVaipakam.AssetType.ERC20
                || params.collateralAsset != address(0)
                || (params.collateralAmount | params.collateralAmountMax | params.collateralTokenId
                    | params.collateralQuantity | params.refinanceTargetLoanId) != 0
                || params.allowsParallelSale
                // #4475: a basket's bound is per leg (`minLineBps`), and no
                // discounted route takes a basket, so the single bound
                // fields do not apply and must be zero.
                || (uint256(params.minLiquidationLtvBps) | params.maxLiqDiscountBps) != 0
                // A borrower's basket offer fills whole (its legs back one
                // loan) and states how much it would borrow at most: its
                // ceiling cannot be derived from one collateral.
                || (
                    params.offerType == LibVaipakam.OfferType.Borrower
                        && (params.amountMax == 0 || params.fillMode != LibVaipakam.FillMode.Aon)
                )
        ) revert BasketOfferShapeInvalid();

        // #4734 — the term a basket request is created with: its own, or the
        // whole days left to its due-by date (the rest of the due-by rule is
        // applied as it enters the book).
        uint256 termDays = LibDueBy.createTerm(params.durationDays, params.dueBy);
        if (termDays == 0 && params.dueBy == 0) revert OfferCreateFacet.InvalidOfferType();
        uint256 maxDuration = LibVaipakam.cfgMaxOfferDurationDays();
        if (termDays > maxDuration) {
            revert OfferCreateFacet.OfferDurationExceedsCap(termDays, maxDuration);
        }
        if (params.amount == 0) revert IVaipakamErrors.InvalidAmount();
        LibVaipakam.assertMayOpenScreen(creator);
        LibPositionNFT.requireNotPositionToken(params.lendingAsset);
        LibAssetKind.requireFungible(params.lendingAsset);
        LibFacet.requireAssetNotPaused(params.lendingAsset);

        // A lender's listing of an open basket loan's position
        // (`saleVehicleCreate`, set by `EarlyWithdrawalFacet` around its own
        // create, as for a single loan) opens no basket: its legs name the
        // loan's assets with no amount, and the loan holds them already. So
        // the admission of a new basket (the switch, the price, the tier, the
        // amounts) is not asked again, and a lender's exit never waits for
        // the switch. The pause of each asset is.
        bool sale = LibVaipakam.storageSlot().saleVehicleCreate;
        if (sale) {
            for (uint256 i; i < legs.length; ++i) LibFacet.requireAssetNotPaused(legs[i].asset);
        } else {
            // The legs: the switch, the shape, each leg's price, pause and terms.
            BasketFacet(address(this)).requireBasketLegsAdmitted(
                legs, params.lendingAsset, params.offerType == LibVaipakam.OfferType.Lender
            );
        }

        LibOfferCreate._writeOfferPrincipalFields(offer, creator, params);
        offer.durationDays = termDays; // #4734 — the term {LibDueBy.createTerm} gave
        _writeBasketCollateralFields(offer, params);

        // Every leg is liquid (the admission rule refuses one that is not),
        // so the collateral side is liquid; the principal side is read as on
        // a single offer.
        LibVaipakam.LiquidityStatus principalLiq = OracleFacet(address(this)).checkLiquidity(params.lendingAsset);
        offer.principalLiquidity = principalLiq;
        offer.collateralLiquidity = LibVaipakam.LiquidityStatus.Liquid;

        if (!params.creatorRiskAndTermsConsent) revert IVaipakamErrors.RiskAndTermsConsentRequired();

        if (LibVaipakam.cfgRiskAccessGateEnabled() && !sale) {
            LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
            for (uint256 i; i < legs.length; ++i) {
                LibRiskAccess.assertActorMayTransact(
                    s,
                    creator,
                    LibRiskAccess.PairId({
                        lendAsset: params.lendingAsset,
                        lendType: LibVaipakam.AssetType.ERC20,
                        lendTokenId: 0,
                        collAsset: legs[i].asset,
                        collType: LibVaipakam.AssetType.ERC20,
                        collTokenId: 0,
                        prepayAsset: params.prepayAsset
                    })
                );
            }
        }

        LibOfferCreate._validatePeriodicCadence(params, offer, principalLiq, LibVaipakam.LiquidityStatus.Liquid);
    }

    /// @notice Record `legs` as offer `offerId`'s basket. Called right after
    ///         {LibOfferCreate.rest}, before the creator's assets are pulled
    ///         and before the offer reaches the book, so nothing reads the
    ///         offer as a single collateral in between.
    /// @param offerId The recorded offer.
    /// @param legs    The legs {build} admitted.
    /// @param lendingAsset The offer's lending asset.
    function recordLegs(uint256 offerId, LibVaipakam.BasketLeg[] calldata legs, address lendingAsset) internal {
        LibLoanCollateral.openOfferBasket(LibVaipakam.storageSlot().offers[offerId], legs, lendingAsset);
    }

    /// @notice The end of basket-offer creation, once the creator's assets are
    ///         in their vault: the position token, the lock on what the
    ///         creator put up, and the book entry.
    /// @dev A lender's principal is locked exactly as on a single offer. A
    ///      borrower's legs are locked under one basket lien (part B's
    ///      {LibEncumbrance.lienOfferBasket}).
    /// @param creator The offer's creator.
    /// @param offerId The recorded offer.
    /// @param params  The creation parameters.
    /// @param legs    The recorded legs.
    /// @param route   How the offer reached the book: posted by its creator,
    ///                or materialized from a signed order at its fill.
    function finish(
        address creator,
        uint256 offerId,
        LibVaipakam.CreateOfferParams calldata params,
        LibVaipakam.BasketLeg[] calldata legs,
        LibOfferAdmission.Route route
    ) internal {
        LibOfferCreate.mintOfferToken(creator, offerId, params.offerType, route);
        if (params.offerType == LibVaipakam.OfferType.Lender) {
            // A basket offer presents no vault commitment yet (#3379 B3 part
            // 2c covers single offers), so the Diamond opens the lien's row
            // itself (`rowOpened` false). Encoded with `abi.encodeCall`, so a
            // change to the entry's arguments fails to compile here.
            LibFacet.crossFacetCall(
                abi.encodeCall(
                    EncumbranceMutateFacet.createOfferPrincipalLien,
                    (offerId, creator, LibVaipakam.AssetType.ERC20, params.lendingAsset, 0, params.amountMax == 0 ? params.amount : params.amountMax, false)
                ),
                bytes4(0)
            );
        } else if (!LibVaipakam.storageSlot().saleVehicleCreate) {
            // A sale listing pledges nothing: the loan's own lien holds the legs.
            LibEncumbrance.lienOfferBasket(offerId, creator, legs);
        }
        OfferBookFacet(address(this)).openOfferOnBook(offerId, route, params.rateFarFromAverageAcknowledged);
    }

    /// @dev The offer fields {LibOfferCreate._writeOfferCollateralFields}
    ///      writes, less the single collateral (which stays empty) and the
    ///      parallel sale and refinance request (refused in {build}).
    function _writeBasketCollateralFields(
        LibVaipakam.Offer memory offer,
        LibVaipakam.CreateOfferParams calldata params
    ) private pure {
        offer.creatorRiskAndTermsConsent = params.creatorRiskAndTermsConsent;
        offer.collateralAssetType = LibVaipakam.AssetType.ERC20;
        offer.allowsPartialRepay = params.allowsPartialRepay;
        offer.allowsPrepayListing = params.allowsPrepayListing;
        offer.useFullTermInterest = params.useFullTermInterest;
        offer.lifecycleFlex = params.lifecycleFlex;
        offer.integrator = params.integrator;
        offer.linkKind = params.linkKind;
        offer.linkMarginBps = params.linkMarginBps;
        offer.minLiquidationLtvBps = params.minLiquidationLtvBps;
        offer.maxLiqDiscountBps = params.maxLiqDiscountBps;
    }
}
