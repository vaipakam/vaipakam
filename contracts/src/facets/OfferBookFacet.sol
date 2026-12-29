// src/facets/OfferBookFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibDueBy} from "../libraries/LibDueBy.sol";
import {LibTerms} from "../libraries/LibTerms.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibPausable} from "../libraries/LibPausable.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibMetricsHooks} from "../libraries/LibMetricsHooks.sol";
import {LibRiskMath} from "../libraries/LibRiskMath.sol";
import {LibLoanFigures} from "../libraries/LibLoanFigures.sol";
import {LibInitRiskGate} from "../libraries/LibInitRiskGate.sol";
import {LibOfferAdmission} from "../libraries/LibOfferAdmission.sol";
import {LibOfferPriceGuard} from "../libraries/LibOfferPriceGuard.sol";
import {LibRefinanceRequest} from "../libraries/LibRefinanceRequest.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {CollateralConcentrationFacet} from "./CollateralConcentrationFacet.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {OfferCreateFacet} from "./OfferCreateFacet.sol";
import {RateLinkFacet} from "./RateLinkFacet.sol";

/**
 * @title OfferBookFacet
 * @author Vaipakam Developer Team
 * @notice The step where a new offer enters the offer book (#3242), and the
 *         one runtime copy of the book bounds in {LibOfferAdmission}.
 *
 *         Every offer creation ends with a self-call to {openOfferOnBook},
 *         once the offer's row is written, its assets are in the creator's
 *         vault and its position NFT is minted. It applies the two book
 *         bounds (the value floor and the per-wallet open-offer cap), records
 *         the offer in the active index the bounds and the book views read,
 *         and announces it: `OfferCreated`, then `OfferCreatedDetails`. Both
 *         events are `OfferCreateFacet`'s own declarations, emitted from here
 *         by name, so their signatures and topic hashes are unchanged.
 *
 *         An offer whose amount changes is re-checked against the same floor
 *         through {requireOfferValueAdmitted}, and {getOfferBookBounds} states
 *         the bounds in effect for a wallet before it signs.
 * @dev Split out of `OfferCreateFacet`, which had about 100 bytes of EIP-170
 *      headroom: this is the tail of its creation, moved whole. Refreshed
 *      together with `OfferCreateFacet` and `OfferMutateFacet`: a creator
 *      refreshed without this host reverts `FunctionDoesNotExist` on every
 *      create (a hard revert, never an offer missing from the index).
 */
contract OfferBookFacet is IVaipakamErrors {
    /**
     * @notice Store a built offer as a new offer record (#3851 stage 1):
     *         allocate its id, list it under its creator, record a refinance
     *         request when it carries one, and write the record. The one
     *         writer of a new offer record, so the record's layout is copied
     *         in one place rather than in every creation host.
     * @dev Diamond-internal: reached only from {LibOfferCreate.rest}, inside
     *      the creation's own reentrancy guard, after {LibOfferCreate.build}
     *      ran every creation check on the same value. The position token,
     *      the lien and the book entry follow in the creation's own steps.
     * @param creator The offer's creator, as the build was given it.
     * @param offer   The built offer, with id zero.
     * @return offerId The new offer's id.
     */
    function recordOffer(address creator, LibVaipakam.Offer calldata offer) external returns (uint256 offerId) {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        unchecked {
            offerId = ++s.nextOfferId;
        }
        s.userOfferIds[creator].push(offerId);
        // #2407 — one standing request per loan, indexed so the borrower
        // actions that would change the loan can refuse while it is live.
        // The build ran its checks ({LibRefinanceRequest.requireRecordable}).
        if (offer.refinanceTargetLoanId != 0) {
            LibRefinanceRequest.write(offer.refinanceTargetLoanId, offerId);
        }
        s.offers[offerId] = offer;
        s.offers[offerId].id = offerId;
    }

    /**
     * @notice Admits offer `offerId`, just written by a creation through
     *         `route`, to the offer book: reverts with the first book bound
     *         it breaks, otherwise records it as open and emits
     *         `OfferCreated` and `OfferCreatedDetails`.
     * @dev Diamond-internal: only `OfferCreateFacet`'s creation paths reach
     *      it, through a self-call, inside their own reentrancy guard.
     * @param offerId The offer just created.
     * @param route   How the creation reached `OfferCreateFacet`; it decides
     *                which bounds apply (see {LibOfferAdmission.enforceBounds}).
     * @param rateFarFromAverageAcknowledged The creator's acknowledgement of a
     *                checked rate outside the warning band (#3713 section 6.4).
     */
    function openOfferOnBook(uint256 offerId, LibOfferAdmission.Route route, bool rateFarFromAverageAcknowledged)
        external
    {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage offer = s.offers[offerId];
        // #3734 / #3864 — an offer that would give its poster a new position
        // (lend, borrow, rent, buy a loan, an offset) is a standing
        // commitment, so it asks the opening rule: the network is open and
        // its creator has accepted the Terms in force. A loan-sale listing
        // only ends the lister's position (its buyer is asked at the fill),
        // so it is not asked the Terms; it is still an offer that can only
        // fill as a new position, so a closing network refuses it too.
        if (s.saleVehicleCreate) LibTerms.requireNetworkOpen(s);
        else LibTerms.requireMayOpen(offer.creator);
        LibOfferAdmission.enforceLifecycleFlex(offer, route);
        // #4734 — the due-by date's creation rule (a borrower's ERC-20
        // request only, never a refinance or takeover offer, at least a day
        // left, an end at least a day before the date).
        LibDueBy.admitOnBook(s, offerId);
        LibOfferAdmission.enforceBounds(offer, route);
        // #3635 A / #3713 — the rate terms, through their one host: a link the
        // offer may not carry is refused, and a checked rate outside the
        // warning band needs the creator's acknowledgement. The mask is what
        // `OfferCreatedDetails` states.
        uint8 warnings = RateLinkFacet(address(this)).admitOfferRate(offerId, rateFarFromAverageAcknowledged, true);
        LibMetricsHooks.onOfferCreated(offer);
        emit OfferCreateFacet.OfferCreated(offerId, offer.creator, offer.offerType);
        _emitOfferCreatedDetails(offerId, offer, warnings);
        // #3358 — a price-move guard the creator armed earlier in this
        // transaction (`OfferPriceGuardFacet.armOfferPriceGuard`) is recorded
        // here, with the prices at posting, so the offer is never on the book
        // unguarded. Only the creator can arm their own key, so whatever the
        // route, the guard is theirs.
        uint16 armedGuard = LibOfferPriceGuard.takeArmed(offer.creator);
        if (armedGuard != 0) LibOfferPriceGuard.record(LibVaipakam.storageSlot(), offerId, armedGuard);
    }

    /**
     * @notice #3242 — reverts `OfferBelowMinimumValue` when an ERC-20
     *         principal of `amount` can be priced and is worth less than the
     *         offer floor; returns otherwise. `OfferMutateFacet` calls it when
     *         an offer's amount changes.
     * @param lendingAsset The offer's principal asset.
     * @param assetType    The principal's asset type; only an ERC-20 is
     *                     valued.
     * @param amount       The proposed amount, in base units.
     */
    function requireOfferValueAdmitted(
        address lendingAsset,
        LibVaipakam.AssetType assetType,
        uint256 amount
    ) external view {
        LibOfferAdmission.enforceValue(lendingAsset, assetType, amount);
    }

    /**
     * @notice #3242 — the offer-book bounds in effect, and where `wallet`
     *         stands against the cap.
     * @param wallet The wallet asked about.
     * @return minOfferValueNumeraire The value floor on a priced principal,
     *         1e18 numeraire units.
     * @return maxOpenOffers The most offers one wallet may have open.
     * @return openOffers How many `wallet` has open now (an expired offer
     *         counts until it is cancelled).
     */
    function getOfferBookBounds(address wallet)
        external
        view
        returns (uint256 minOfferValueNumeraire, uint256 maxOpenOffers, uint256 openOffers)
    {
        return (
            LibVaipakam.cfgMinOfferValueNumeraire(),
            LibVaipakam.cfgMaxOpenOffersPerWallet(),
            LibVaipakam.storageSlot().openOfferCount[wallet]
        );
    }

    /**
     * @notice #3242 — the smallest amount of ERC-20 `lendingAsset` the value
     *         floor admits as an offer's `amount` (a lender offer's smallest
     *         fill), so a form can size it before the offer is posted.
     * @param lendingAsset The principal asset.
     * @return binds  False when the floor does not apply to this token (not
     *                liquid); any amount is admitted then. Refuses with
     *                the price's own error while the price is distrusted.
     * @return amount The smallest admitted amount in base units, when
     *                `binds`; 0 otherwise.
     */
    function getMinOfferAmount(address lendingAsset) external view returns (bool binds, uint256 amount) {
        return LibOfferAdmission.minAdmittedAmount(lendingAsset);
    }

    /// @notice From when an open offer can be filled, by the one timing rule
    ///         every fill asks ({LibTiming.offerReadyAt}): the short wait
    ///         after its terms were set, and the hour after a pause for terms
    ///         set before the pause ended. A request to refinance an open
    ///         loan does not wait that hour.
    /// @param  offerId The offer, a collection offer included.
    /// @return readyAt Unix seconds from which it can be filled.
    /// @return pauseRunning True while the platform is paused. Nothing fills
    ///         then, and the hour that follows the pause is not in `readyAt`
    ///         yet, because the pause's end is not known.
    function getOfferReadyAt(uint256 offerId) external view returns (uint256 readyAt, bool pauseRunning) {
        LibVaipakam.Offer storage o = LibVaipakam.storageSlot().offers[offerId];
        return (LibTiming.offerReadyAt(o.termsSetAt, o.refinanceTargetLoanId), LibPausable.paused());
    }

    /// @notice {getOfferReadyAt} for an Auto-lend setting. A basket slot has
    ///         the zero address as its collateral asset.
    function getSlotReadyAt(address owner, address lendingAsset, address collateralAsset, uint8 slot)
        external
        view
        returns (uint256 readyAt, bool pauseRunning)
    {
        LibVaipakam.LenderIntent memory intent =
            LibVaipakam.intentAt(LibVaipakam.storageSlot(), owner, lendingAsset, collateralAsset, slot);
        return (LibTiming.termsReadyAt(intent.termsSetAt), LibPausable.paused());
    }

    /**
     * @notice #3744 — reverts `NotOfferHolder` unless `caller` may act on
     *         open offer `offerId`: change its terms or escrow, stage it, or
     *         choose its keepers. That is whoever holds the offer's position
     *         token, since the offer's value follows its token (a fill gives
     *         the creator side to that holder), while it still manages itself
     *         and the offer's creator does too. A cancel follows the same
     *         token but is also open to the holder's controller and, once the
     *         offer is expired, to anyone.
     * @dev    The one runtime copy of the rule ({LibAuth.offerHolderRule});
     *         every facet reaches it through {LibAuth.requireOfferHolder}.
     */
    function requireOfferHolder(uint256 offerId, address caller) external view {
        if (!LibAuth.offerHolderRule(LibVaipakam.storageSlot().offers[offerId], caller)) revert NotOfferHolder();
    }

    /// @dev The most a borrower offer without a stated ceiling could borrow on
    ///      `collateral` now: the new-loan cap from its one host, held to the
    ///      figure tier's cap in either regime, as this payload has always
    ///      applied it. 0, unknown, for a pair the initiation gate does not
    ///      price.
    function _logicalAmountMax(LibVaipakam.Offer storage offer, address collateralAsset, uint256 collateral)
        private
        view
        returns (uint256)
    {
        if (
            offer.assetType != LibVaipakam.AssetType.ERC20
                || LibLoanCollateral.assetType(offer) != LibVaipakam.AssetType.ERC20
                || !LibInitRiskGate.applies(
                    OracleFacet(address(this)).checkLiquidity(offer.lendingAsset),
                    OracleFacet(address(this)).checkLiquidity(collateralAsset)
                )
        ) return 0;
        LibLoanFigures.Figures memory f =
            CollateralConcentrationFacet(address(this)).newLoanFigures(collateralAsset, offer.lendingAsset);
        uint256 cap = LibVaipakam.effectiveTierMaxInitLtvBps(f.figureTier);
        if (f.capBps < cap) cap = f.capBps;
        return LibRiskMath.maxLendingForLtvCap(collateral, offer.lendingAsset, collateralAsset, cap);
    }

    /// @dev Emits `OfferCreatedDetails`. Moved verbatim from
    ///      `OfferCreateFacet` (#3242); populated field by field on a memory
    ///      struct to stay clear of viaIR's stack limit at the emit site.
    function _emitOfferCreatedDetails(uint256 offerId, LibVaipakam.Offer storage offer, uint8 warnings) private {
        OfferCreateFacet.OfferCreatedFields memory f;
        f.offerType = offer.offerType;
        f.assetType = offer.assetType;
        // #4537 — a basket offer names no single collateral here (its legs
        // are in `BasketLegsOffered`, emitted in the same step), and always
        // states its own `amountMax`.
        bool basket = LibLoanCollateral.isBasket(offer);
        f.amount = offer.amount;
        f.tokenId = offer.tokenId;
        address cAsset;
        uint256 cAmount;
        if (!basket) {
            f.collateralAssetType = LibLoanCollateral.assetType(offer);
            cAsset = LibLoanCollateral.asset(offer);
            cAmount = LibLoanCollateral.amount(offer);
        }
        f.collateralAsset = cAsset;
        f.collateralAmount = cAmount;
        f.interestRateBps = offer.interestRateBps;
        f.durationDays = offer.durationDays;
        // Issue #102 / ADR-0010 §3 — indexers see the LOGICAL borrower
        // amount ceiling, never the storage default. The GTC default ships
        // `amountMax = 0` on borrower offers and derives the effective
        // ceiling at match time from `collateralAmountMax × effective
        // init-LTV cap`. Apply the same collapse here so the event payload
        // mirrors what `previewMatch` sees. Lender offers always have
        // `amountMax > 0`, so the conditional is a no-op for them.
        if (!basket && offer.amountMax == 0 && offer.offerType == LibVaipakam.OfferType.Borrower) {
            f.amountMax = _logicalAmountMax(
                offer, cAsset, offer.collateralAmountMax == 0 ? cAmount : offer.collateralAmountMax
            );
        } else {
            f.amountMax = offer.amountMax;
        }
        f.interestRateBpsMax = offer.interestRateBpsMax;
        // Issue #169 — indexers see the LOGICAL upper bound, never the
        // storage default: a single-value offer leaves `collateralAmountMax`
        // at 0, which every read site collapses to `collateralAmount`.
        f.collateralAmountMax = offer.collateralAmountMax == 0
            ? cAmount
            : offer.collateralAmountMax;
        f.creatorRiskAndTermsConsent = offer.creatorRiskAndTermsConsent;
        f.allowsPartialRepay = offer.allowsPartialRepay;
        f.periodicInterestCadence = offer.periodicInterestCadence;
        f.expiresAt = offer.expiresAt;
        f.fillMode = offer.fillMode;
        // T-086 step 4 — the lender's prepay-listing consent.
        f.allowsPrepayListing = offer.allowsPrepayListing;
        // T-092 Phase 2b — the refinance target, so indexers can tell a
        // refinance-tagged borrower offer from a standard one.
        f.refinanceTargetLoanId = offer.refinanceTargetLoanId;
        f.lifecycleFlex = offer.lifecycleFlex;
        f.integrator = offer.integrator;
        f.linkKind = offer.linkKind;
        f.linkMarginBps = offer.linkMarginBps;
        f.warnings = warnings;

        emit OfferCreateFacet.OfferCreatedDetails(offerId, offer.creator, offer.lendingAsset, f);
    }
}
