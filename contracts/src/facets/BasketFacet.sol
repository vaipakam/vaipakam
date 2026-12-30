// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanOnTime} from "../libraries/LibLoanOnTime.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibAccessControl} from "../libraries/LibAccessControl.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibAssetKind} from "../libraries/LibAssetKind.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {NumeraireValueFacet} from "./NumeraireValueFacet.sol";
import {CollateralConcentrationFacet} from "./CollateralConcentrationFacet.sol";
import {LibLoanFigures} from "../libraries/LibLoanFigures.sol";
import {LibEntitlement} from "../libraries/LibEntitlement.sol";
import {LibBasketMath} from "../libraries/LibBasketMath.sol";
import {LibNumeraireValue} from "../libraries/LibNumeraireValue.sol";
import {LibPriceRead} from "../libraries/LibPriceRead.sol";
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
 *
 *         Part A2 adds the basket's value (design section 3.2): each leg's
 *         opening cap, the borrowing power with the weakest-leg limit, the
 *         opening verdict, the per-leg stamps written at opening and the one
 *         health-factor read ({IBasketHealth}). The arithmetic is
 *         {LibBasketMath}; this facet reads the figures it works on.
 * @dev Holds no state of its own (its settings and stamps live in
 *      `LibVaipakam`'s storage). The switch ships off.
 */
contract BasketFacet is IVaipakamErrors, IBasketHealth {
    /// @notice The basket switch changed.
    /// @param enabled Whether new basket offers and loans are admitted now.
    /// @param by      The wallet that changed it.
    /// @custom:event-category informational/config
    event BasketsEnabledSet(bool enabled, address indexed by);

    /// @notice The weakest-leg share changed.
    /// @param shareBps The share now in force, basis points.
    /// @param by       The wallet that changed it.
    /// @custom:event-category informational/config
    event BasketWeakestLegShareSet(uint256 shareBps, address indexed by);

    /// @notice The lowest liquidity tier allowed in a basket changed
    ///         (VLT-179, PRM-133). Emitted on every call, the same value
    ///         included.
    /// @param previous The tier in force before (3 when it was unset).
    /// @param tier     The tier in force now, 1 (thinnest) to 3 (deepest).
    /// @param by       The wallet that changed it.
    /// @custom:event-category informational/config
    event BasketLowestTierSet(uint8 previous, uint8 tier, address indexed by);

    /// @notice Basket loan `loanId`'s legs were stamped at opening: each
    ///         leg's liquidity tier and that tier's liquidation line, in the
    ///         leg record's order. The health factor reads these lines for
    ///         the life of the loan.
    /// @param loanId  The basket loan.
    /// @param tiers   Each leg's liquidity tier at opening.
    /// @param linesBps Each leg's liquidation line, basis points.
    /// @custom:event-category state-change/loan-mutation
    event BasketLegsStamped(uint256 indexed loanId, uint8[] tiers, uint16[] linesBps);

    /// @notice New basket offers and loans are switched off.
    error BasketsDisabled();

    /// @notice Loan `loanId` holds no basket, so a basket-only read refuses it.
    error BasketLoanRequired(uint256 loanId);

    /// @notice Basket loan `loanId` has no stamps (it was not opened through
    ///         the basket opening), so nothing can be valued on it.
    error BasketLegsNotStamped(uint256 loanId);

    /// @notice Basket loan `loanId` already carries its stamps.
    error BasketLegsAlreadyStamped(uint256 loanId);

    /// @notice `given` leg amounts were passed for a basket of `expected` legs.
    error BasketLegCountMismatch(uint256 expected, uint256 given);

    /// @notice Leg `asset` would open at cap `capBps`, but the cap in force
    ///         for it now is `inForceBps` (the lower of its tier's cap and
    ///         the lender's own); a leg opens at a cap above zero and not
    ///         above that.
    error BasketLegCapInvalid(address asset, uint256 capBps, uint256 inForceBps);

    /// @notice The loan's debt, `debtValue` in the numeraire (1e18), is above
    ///         the basket's borrowing power `powerValue` (each leg at its own
    ///         cap, the weakest-leg limit applied).
    error BasketBorrowingPowerExceeded(uint256 debtValue, uint256 powerValue);

    /// @notice Leg `asset` would be stamped with liquidation line `lineBps`,
    ///         below `boundLineBps`, the lowest line the borrower accepts for
    ///         it (#4475, PRC-625, per leg).
    error BasketLegLineBelowBound(address asset, uint256 lineBps, uint256 boundLineBps);

    /// @notice `shareBps` is outside the weakest-leg share's bounds (25% to 75%).
    error BasketWeakestLegShareOutOfRange(uint256 shareBps);

    /// @notice `tier` is not a tier the basket setting may take: 1
    ///         (thinnest) to 3 (deepest).
    error BasketLowestTierOutOfRange(uint8 tier);

    /// @notice `asset`'s liquidity tier now (`tier`, 0 when it has earned
    ///         none) is below the lowest tier allowed in a basket
    ///         (`lowest`, VLT-179), so it cannot be named in one.
    error BasketLegTierBelowLowest(address asset, uint8 tier, uint8 lowest);

    /// @notice Leg `asset` has no price the price guard vouches for now
    ///         (`status` is the guard's reading: 1 no price, 2 a price the
    ///         quorum distrusts), so it cannot back a basket.
    error BasketLegNotPriced(address asset, uint8 status);

    /// @notice The lending asset is not liquid now; a basket loan lends only a
    ///         liquid asset.
    error BasketLendingAssetNotLiquid(address asset);
    /// @notice Leg `asset` is not liquid (no price feed with a deep enough
    ///         market), so it cannot back a basket.
    error BasketLegNotLiquid(address asset);

    /// @notice A lender's leg must state its own cap, above zero and at most
    ///         100% (10,000 basis points), no amount and no line bound; a
    ///         borrower's leg must state an amount and no caps (its line
    ///         bound, #4475, is its own: 0 accepts any).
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

    /**
     * @notice Set the lowest liquidity tier an asset may have to be named in
     *         a basket (VLT-179, PRM-133): 1 (thinnest) to 3 (deepest).
     * @dev Widening (a lower tier than in force) is ADMIN_ROLE only, so after
     *      handover it waits the timelock. Narrowing or the same value is
     *      ADMIN_ROLE or PAUSER_ROLE, at once. It is asked only when assets
     *      are named for a basket (posting, every fill): it never changes an
     *      open loan. Every call emits, the same value included.
     * @param tier The lowest tier allowed, 1 to 3.
     * @custom:emits BasketLowestTierSet
     * @custom:refusals AccessControlUnauthorizedAccount BasketLowestTierOutOfRange
     * @custom:preview getBasketLowestTier
     */
    function setBasketLowestTier(uint8 tier) external {
        if (tier < LibVaipakam.BASKET_LOWEST_TIER_MIN || tier > LibVaipakam.BASKET_LOWEST_TIER_MAX) {
            revert BasketLowestTierOutOfRange(tier);
        }
        uint8 previous = LibVaipakam.cfgBasketLowestTier();
        bool widens = tier < previous;
        if (
            !LibAccessControl.hasRole(LibAccessControl.ADMIN_ROLE, msg.sender)
                && (widens || !LibAccessControl.hasRole(LibAccessControl.PAUSER_ROLE, msg.sender))
        ) {
            revert LibAccessControl.AccessControlUnauthorizedAccount(
                msg.sender, widens ? LibAccessControl.ADMIN_ROLE : LibAccessControl.PAUSER_ROLE
            );
        }
        LibVaipakam.storageSlot().basketLowestTier = tier;
        emit BasketLowestTierSet(previous, tier, msg.sender);
    }

    /// @notice The lowest liquidity tier allowed in a basket now, 1
    ///         (thinnest) to 3 (deepest); 3 when it was never set.
    function getBasketLowestTier() external view returns (uint8) {
        return LibVaipakam.cfgBasketLowestTier();
    }

    /**
     * @notice The one admission rule for a basket's legs, asked at offer
     *         creation and again at every fill: the switch is on, the lending
     *         asset is liquid, the legs
     *         have the basket shape (two or three, distinct, none the lending
     *         asset), each leg is an ERC-20 that is not paused, not a platform
     *         position token, liquid and priced by the guard now, at or
     *         above the lowest tier allowed in a basket (VLT-179; a tier of
     *         0 is below every setting), and each leg's terms fit its side.
     *         Asked only where assets are named for a basket, never on an
     *         open loan, so a narrowing refuses a later fill and leaves open
     *         loans as they are.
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
        // A basket loan is a priced loan on both sides (PRC-533): its health
        // opens its liquidation, and its legs count in their pledged totals.
        if (OracleFacet(address(this)).checkLiquidity(lendingAsset) != LibVaipakam.LiquidityStatus.Liquid) {
            revert BasketLendingAssetNotLiquid(lendingAsset);
        }
        uint8 lowest = LibVaipakam.cfgBasketLowestTier();
        for (uint256 i; i < legs.length; ++i) {
            address a = legs[i].asset;
            if (
                lenderSide
                    ? (
                        legs[i].lenderCapBps == 0 || legs[i].lenderCapBps > LibVaipakam.BASIS_POINTS
                            || legs[i].amount != 0 || legs[i].openingCapBps != 0 || legs[i].minLineBps != 0
                    )
                    : (legs[i].amount == 0 || legs[i].lenderCapBps != 0 || legs[i].openingCapBps != 0)
            ) revert BasketLegTermsInvalid(a);
            LibFacet.requireAssetNotPaused(a);
            LibPositionNFT.requireNotPositionToken(a);
            LibAssetKind.requireFungible(a);
            (OracleFacet.PriceStatus status,,) = OracleFacet(address(this)).getAssetPriceStatus(a);
            if (status != OracleFacet.PriceStatus.Priced) revert BasketLegNotPriced(a, uint8(status));
            if (OracleFacet(address(this)).checkLiquidity(a) != LibVaipakam.LiquidityStatus.Liquid) {
                revert BasketLegNotLiquid(a);
            }
            uint8 tier = LibLoanFigures.effectiveTier(a);
            if (tier < lowest) revert BasketLegTierBelowLowest(a, tier, lowest);
        }
    }

    /// @notice What an open basket loan needs that this build carries, one
    ///         bit each, set in the change that makes it work:
    ///         0 full repayment, 1 part repayment, 2 adding collateral by
    ///         hand, 3 partial withdrawal, 4 preclose, 5 the lender's direct
    ///         sale, 6 the lender's listed sale, 7 payments from the reserve
    ///         (interest, and repayment on the due date), 8 the public reads
    ///         that failed while a basket loan was open, 9 a later asset's sale
    ///         range that does not move with what an earlier one raised
    ///         (`LibBasketSale.sizeLeg`). The mainnet launch check refuses a
    ///         build that does not set all ten.
    /// @return The carried bits.
    function basketRoutesCarried() external pure returns (uint256) {
        return (1 << 10) - 1;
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

    // ─── Part A2: the basket's value ─────────────────────────────────────

    /**
     * @notice Set the weakest-leg share W: each tier's legs count at most
     *         W / (1 - W) times what the deeper tiers count (design section
     *         3.2; 50% by default, owner decision 2026-12-14).
     * @dev ADMIN_ROLE only (behind the timelock after handover). Bounded 25%
     *      to 75%. It changes what a basket may borrow at opening and what a
     *      partial withdrawal leaves; an open loan's health factor does not
     *      read it.
     * @param shareBps The share, basis points.
     * @custom:emits BasketWeakestLegShareSet
     * @custom:refusals AccessControlUnauthorizedAccount BasketWeakestLegShareOutOfRange
     * @custom:preview getBasketWeakestLegShare
     */
    function setBasketWeakestLegShare(uint256 shareBps) external {
        LibAccessControl.checkRole(LibAccessControl.ADMIN_ROLE, msg.sender);
        if (
            shareBps < LibVaipakam.BASKET_WEAKEST_LEG_SHARE_BPS_MIN
                || shareBps > LibVaipakam.BASKET_WEAKEST_LEG_SHARE_BPS_MAX
        ) revert BasketWeakestLegShareOutOfRange(shareBps);
        LibVaipakam.storageSlot().basketWeakestLegShareBps = uint16(shareBps);
        emit BasketWeakestLegShareSet(shareBps, msg.sender);
    }

    /// @notice The weakest-leg share in force, basis points.
    function getBasketWeakestLegShare() external view returns (uint256) {
        return LibVaipakam.cfgBasketWeakestLegShareBps();
    }

    /**
     * @notice What a leg of `asset` would open at now in a basket loan of
     *         `lendingAsset`: the figures of a single loan on that pair
     *         ({CollateralConcentrationFacet.newLoanFigures}).
     * @param asset The leg's asset.
     * @param lendingAsset The asset the basket loan lends.
     * @param lenderCapBps The lender's own cap for it; zero means the cap in
     *        force alone.
     * @return capBps The lower of the cap in force (concentration included)
     *         and the lender's own cap.
     * @return tier The leg's tier: the lower of its asset's and the lent
     *         asset's, a higher number being deeper.
     * @return lineBps The liquidation line the leg would be stamped with now,
     *         which a preview shows beside the borrower's bound for it.
     */
    function basketLegOpeningCap(address asset, address lendingAsset, uint16 lenderCapBps)
        public
        view
        returns (uint16 capBps, uint8 tier, uint16 lineBps)
    {
        LibLoanFigures.Figures memory f =
            CollateralConcentrationFacet(address(this)).newLoanFigures(asset, lendingAsset);
        capBps = lenderCapBps != 0 && lenderCapBps < f.capBps ? lenderCapBps : f.capBps;
        tier = f.tier;
        lineBps = f.lineBps;
    }

    /**
     * @notice Whether a basket of `legs` may back `principal` of
     *         `lendingAsset` now, with the figures the opening reads, so a
     *         preview and the opening cannot differ.
     * @dev Refusals, in order: a leg with no amount
     *      (`BasketLegTermsInvalid`), a leg the guard does not price now
     *      (`BasketLegNotPriced`), a leg whose opening cap is zero or above
     *      the cap in force (`BasketLegCapInvalid`), a leg whose amount does
     *      not fit under its asset's exposure limit (the exposure host's own
     *      refusal, `ExposureLimitReached` or `PledgeRecordShort`, PRC-540:
     *      one leg over its limit refuses the whole basket, nothing is shrunk
     *      to fit), a principal that does not fit under the lent asset's
     *      limit (`LendingLimitReached`, PRC-663), borrowing power below the
     *      debt (`BasketBorrowingPowerExceeded`), and an opening health
     *      factor below the floor of the basket's lowest leg tier (`HealthFactorTooLow`). A
     *      lending asset with no price reverts in the price reader. The
     *      exposure check counts each leg's whole amount as new, so the
     *      opening asks this BEFORE it places the basket's lien (as a single
     *      loan's opening admits its pledge before the lien counts it).
     * @param legs The legs, each with the amount and the opening cap it would
     *        open at ({basketLegOpeningCap}) and the lender's own cap.
     * @param lendingAsset The asset lent.
     * @param principal The principal, in the lending asset's units.
     * @return powerValue The borrowing power, 1e18 numeraire.
     * @return healthFactor The opening health factor, 1e18.
     * @return refusal The ABI-encoded error the opening would raise; empty
     *         when it may open.
     */
    function basketOpeningVerdict(LibVaipakam.BasketLeg[] calldata legs, address lendingAsset, uint256 principal)
        external
        view
        returns (uint256 powerValue, uint256 healthFactor, bytes memory refusal)
    {
        LibLoanCollateral.requireBasketShape(legs, lendingAsset);
        uint256 n = legs.length;
        uint256[] memory values = new uint256[](n);
        uint8[] memory tiers = new uint8[](n);
        uint16[] memory caps = new uint16[](n);
        uint16[] memory lines = new uint16[](n);
        uint8 lowest;
        for (uint256 i; i < n; ++i) {
            LibVaipakam.BasketLeg calldata leg = legs[i];
            if (leg.amount == 0) {
                return (0, 0, abi.encodeWithSelector(BasketLegTermsInvalid.selector, leg.asset));
            }
            (OracleFacet.PriceStatus status,,) = OracleFacet(address(this)).getAssetPriceStatus(leg.asset);
            if (status != OracleFacet.PriceStatus.Priced) {
                return (0, 0, abi.encodeWithSelector(BasketLegNotPriced.selector, leg.asset, uint8(status)));
            }
            (uint16 inForce, uint8 tier, uint16 line) = basketLegOpeningCap(leg.asset, lendingAsset, leg.lenderCapBps);
            if (leg.openingCapBps == 0 || leg.openingCapBps > inForce) {
                return (
                    0,
                    0,
                    abi.encodeWithSelector(BasketLegCapInvalid.selector, leg.asset, leg.openingCapBps, inForce)
                );
            }
            refusal = _limitRefusal(
                abi.encodeCall(CollateralConcentrationFacet.requireExposureRoom, (leg.asset, leg.amount))
            );
            if (refusal.length != 0) return (0, 0, refusal);
            values[i] = NumeraireValueFacet(address(this)).getNumeraireValue(leg.asset, leg.amount, false);
            if (i == 0 || tier < lowest) lowest = tier;
            tiers[i] = tier;
            caps[i] = leg.openingCapBps;
            lines[i] = line;
        }
        refusal = _limitRefusal(
            abi.encodeCall(CollateralConcentrationFacet.requireLendingRoom, (0, lendingAsset, principal))
        );
        if (refusal.length != 0) return (0, 0, refusal);
        (powerValue,,) =
            LibBasketMath.borrowingPower(values, tiers, caps, LibVaipakam.cfgBasketWeakestLegShareBps());
        uint256 debtValue = NumeraireValueFacet(address(this)).getNumeraireValue(lendingAsset, principal, true);
        healthFactor = LibBasketMath.healthFactor(LibBasketMath.coverable(values, lines), debtValue);
        if (powerValue < debtValue) {
            refusal = abi.encodeWithSelector(BasketBorrowingPowerExceeded.selector, debtValue, powerValue);
        } else if (healthFactor < LibVaipakam.admissionHealthFactorFloor(lowest)) {
            refusal = abi.encodeWithSelector(IVaipakamErrors.HealthFactorTooLow.selector);
        }
    }

    /**
     * @notice Stamp basket loan `loanId`'s legs at opening: each leg's tier
     *         and liquidation line now, and on the loan itself its health
     *         floor, its tier and how a liquidation closes it, read by the same rule as
     *         {basketOpeningVerdict}, so the loan carries the figures it was
     *         admitted on.
     * @dev Diamond-only self-call (`address(this)`), made by the basket
     *      opening once the legs are recorded (`LibLoanCollateral.openBasket`),
     *      in the same transaction as the verdict. Written once: a second
     *      call reverts. This is the one place the borrower's bound on each
     *      leg's line is checked (#4475, PRC-625, per leg).
     * @param loanId The basket loan.
     * @param minLinesBps The lowest liquidation line the borrower accepts for
     *        each leg, in the leg record's order; 0 accepts any line.
     */
    function stampBasketLegs(uint256 loanId, uint16[] calldata minLinesBps) external {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.BasketLeg[] memory legs = _basketLegs(loanId);
        uint256 n = legs.length;
        LibVaipakam.BasketLegStamp[] storage stamps = s.loanBasketLegStamps[loanId];
        if (stamps.length != 0) revert BasketLegsAlreadyStamped(loanId);
        if (minLinesBps.length != n) revert BasketLegCountMismatch(n, minLinesBps.length);
        LibVaipakam.Loan storage loan = s.loans[loanId];
        uint8 lowest;
        uint8[] memory tiers = new uint8[](n);
        uint16[] memory lines = new uint16[](n);
        for (uint256 i; i < n; ++i) {
            (, uint8 tier, uint16 line) = basketLegOpeningCap(legs[i].asset, loan.principalAsset, 0);
            if (i == 0 || tier < lowest) lowest = tier;
            if (line < minLinesBps[i]) revert BasketLegLineBelowBound(legs[i].asset, line, minLinesBps[i]);
            stamps.push(LibVaipakam.BasketLegStamp({tier: tier, liquidationLineBps: line}));
            tiers[i] = tier;
            lines[i] = line;
        }
        // What a single loan records with its stamp ({LibCollateralStamp}),
        // at the lowest of the legs' tiers.
        LibVaipakam.LoanOpeningRecord storage rec = s.loanOpeningRecord[loanId];
        rec.tier = lowest;
        rec.closingLineBps = LibVaipakam.cfgClosingLineBps();
        rec.closingTargetBps = LibVaipakam.cfgClosingTargetBps();
        loan.minHealthFactorAtInit = uint64(LibVaipakam.admissionHealthFactorFloor(lowest));
        emit BasketLegsStamped(loanId, tiers, lines);
    }

    /// @notice Basket loan `loanId`'s stamps, in leg order (none for a loan
    ///         that holds no basket).
    function getBasketLegStamps(uint256 loanId) external view returns (LibVaipakam.BasketLegStamp[] memory) {
        return LibVaipakam.storageSlot().loanBasketLegStamps[loanId];
    }

    /// @inheritdoc IBasketHealth
    function basketHealthFactor(uint256 loanId)
        external
        view
        returns (uint256 healthFactor, uint256 countedValue, uint256 debtValue)
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        LibVaipakam.BasketLeg[] memory legs = _basketLegs(loanId);
        uint256[] memory amounts = new uint256[](legs.length);
        for (uint256 i; i < legs.length; ++i) amounts[i] = legs[i].amount;
        return _health(loanId, legs, amounts, LibEntitlement.currentBorrowBalanceOf(loan), loan.principalAsset);
    }

    /// @inheritdoc IBasketHealth
    function basketHealthFactorOf(uint256 loanId, uint256[] calldata legAmounts, uint256 debtAfter)
        external
        view
        returns (uint256 healthFactor, uint256 countedValue, uint256 debtValue)
    {
        LibVaipakam.BasketLeg[] memory legs = _basketLegs(loanId);
        if (legAmounts.length != legs.length) revert BasketLegCountMismatch(legs.length, legAmounts.length);
        return _health(
            loanId, legs, legAmounts, debtAfter, LibVaipakam.storageSlot().loans[loanId].principalAsset
        );
    }

    /// @inheritdoc IBasketHealth
    function basketValueOf(uint256 loanId, uint256[] calldata legAmounts, uint256 debt)
        external
        view
        returns (uint256 collateralValue, uint256 debtValue)
    {
        LibVaipakam.BasketLeg[] memory legs = _basketLegs(loanId);
        if (legAmounts.length != legs.length) revert BasketLegCountMismatch(legs.length, legAmounts.length);
        uint256[] memory values = _legValues(legs, legAmounts);
        for (uint256 i; i < values.length; ++i) collateralValue += values[i];
        debtValue = debt == 0
            ? 0
            : NumeraireValueFacet(address(this)).getNumeraireValue(
                LibVaipakam.storageSlot().loans[loanId].principalAsset, debt, true
            );
    }

    /**
     * @notice What basket loan `loanId` could borrow with leg amounts
     *         `legAmounts`: each leg at the opening cap stamped on it, grouped
     *         by the tier stamped on it, under the weakest-leg share in force,
     *         beside its debt now. A step that lowers a leg (a partial
     *         withdrawal) leaves the loan with power at or above its debt.
     * @param loanId The basket loan.
     * @param legAmounts One amount per leg, in the stored leg order.
     * @return powerValue The borrowing power, 1e18 numeraire.
     * @return debtValue The debt now, 1e18 numeraire, rounded up.
     */
    function basketBorrowingPowerOf(uint256 loanId, uint256[] calldata legAmounts)
        external
        view
        returns (uint256 powerValue, uint256 debtValue)
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        LibVaipakam.BasketLeg[] memory legs = _basketLegs(loanId);
        uint256 n = legs.length;
        if (legAmounts.length != n) revert BasketLegCountMismatch(n, legAmounts.length);
        LibVaipakam.BasketLegStamp[] storage stamps = _stamps(loanId, n);
        uint256[] memory values = _legValues(legs, legAmounts);
        uint8[] memory tiers = new uint8[](n);
        uint16[] memory caps = new uint16[](n);
        for (uint256 i; i < n; ++i) {
            tiers[i] = stamps[i].tier;
            caps[i] = legs[i].openingCapBps;
        }
        (powerValue,,) =
            LibBasketMath.borrowingPower(values, tiers, caps, LibVaipakam.cfgBasketWeakestLegShareBps());
        debtValue = NumeraireValueFacet(address(this)).getNumeraireValue(
            loan.principalAsset, LibEntitlement.currentBorrowBalanceOf(loan), true
        );
    }

    /// @dev The figures {maxBasketWithdrawable} tests each amount against,
    ///      read once: every leg's value and stamps, the debt, and the
    ///      released leg's own price.
    struct ReleaseContext {
        uint256[] values;
        uint8[] tiers;
        uint16[] caps;
        uint16[] lines;
        uint256 shareBps;
        uint256 debtValue;
        uint256 minHf;
        uint256 index;
        uint256 price;
        uint8 feedDecimals;
        uint8 tokenDecimals;
    }

    /**
     * @notice The most of `asset` that `PartialWithdrawalFacet
     *         .withdrawBasketCollateral` would release from basket loan
     *         `loanId` now, on the loan's own figures: zero while the loan is
     *         not Active or is late ({LibLoanOnTime}), or while the lending
     *         asset or any leg is paused or any leg that holds something is
     *         not liquid.
     * @dev    The same two tests as the release, on the same arithmetic, with
     *         every price read once. It does not say whether the caller may
     *         release now (a sale listing, a live order or a refinance
     *         request freezes the collateral by its own name).
     * @param loanId The basket loan.
     * @param asset  One of its collateral assets.
     * @return maxAmount The most that may leave that leg.
     */
    function maxBasketWithdrawable(uint256 loanId, address asset) external view returns (uint256 maxAmount) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        uint256 index = LibLoanCollateral.requireLeg(loan, asset);
        if (loan.status != LibVaipakam.LoanStatus.Active || LibFacet.isLoanAssetPaused(loan)) return 0;
        // A late loan gives none of its collateral back.
        if (!LibLoanOnTime.isOnTime(loan)) return 0;
        // Nor does a position whose holder's account is locked or recovered.
        if (LibProtectedAccount.positionLocked(loan.borrowerTokenId)) return 0;
        LibVaipakam.BasketLeg[] memory legs = _basketLegs(loanId);
        uint256 high = legs[index].amount;
        if (high == 0) return 0;
        uint256 n = legs.length;
        for (uint256 i; i < n; ++i) {
            if (legs[i].amount == 0) continue;
            (bool ok, bytes memory ret) =
                LibPriceRead.trySelfRead(abi.encodeCall(OracleFacet.checkLiquidity, (legs[i].asset)));
            if (!ok || abi.decode(ret, (LibVaipakam.LiquidityStatus)) != LibVaipakam.LiquidityStatus.Liquid) return 0;
        }
        ReleaseContext memory c = _releaseContext(loan, legs, index);
        // Both tests only get harder as more leaves, so the largest amount
        // that passes is found by halving.
        uint256 held = high;
        while (maxAmount < high) {
            uint256 mid = maxAmount + (high - maxAmount + 1) / 2;
            if (_releasable(c, held - mid)) maxAmount = mid;
            else high = mid - 1;
        }
    }

    /// @dev Reads {ReleaseContext} for a release from leg `index`.
    function _releaseContext(
        LibVaipakam.Loan storage loan,
        LibVaipakam.BasketLeg[] memory legs,
        uint256 index
    ) private view returns (ReleaseContext memory c) {
        uint256 n = legs.length;
        uint256[] memory amounts = new uint256[](n);
        c.tiers = new uint8[](n);
        c.caps = new uint16[](n);
        c.lines = new uint16[](n);
        LibVaipakam.BasketLegStamp[] storage stamps = _stamps(loan.id, n);
        for (uint256 i; i < n; ++i) {
            // The released leg is valued per amount tested, not here.
            if (i != index) amounts[i] = legs[i].amount;
            c.tiers[i] = stamps[i].tier;
            c.lines[i] = stamps[i].liquidationLineBps;
            c.caps[i] = legs[i].openingCapBps;
        }
        c.values = _legValues(legs, amounts);
        c.shareBps = LibVaipakam.cfgBasketWeakestLegShareBps();
        c.debtValue = NumeraireValueFacet(address(this)).getNumeraireValue(
            loan.principalAsset, LibEntitlement.currentBorrowBalanceOf(loan), true
        );
        c.minHf = LibVaipakam.effectiveLoanMinHealthFactor(loan.minHealthFactorAtInit);
        c.index = index;
        (c.price, c.feedDecimals) = OracleFacet(address(this)).getAssetPrice(legs[index].asset);
        c.tokenDecimals = LibNumeraireValue.tokenDecimals(legs[index].asset);
    }

    /// @dev Whether the loan still passes with `left` in the released leg.
    function _releasable(ReleaseContext memory c, uint256 left) private pure returns (bool) {
        c.values[c.index] = left == 0
            ? 0
            : LibNumeraireValue.toValue(left, c.price, c.feedDecimals, c.tokenDecimals, false);
        if (LibBasketMath.healthFactor(LibBasketMath.coverable(c.values, c.lines), c.debtValue) < c.minHf) return false;
        (uint256 power,,) = LibBasketMath.borrowingPower(c.values, c.tiers, c.caps, c.shareBps);
        return power >= c.debtValue;
    }

    /// @dev The one valuation both health reads share: each leg's value at
    ///      `amounts` times its stamped line, over `debt` of `lendingAsset`.
    function _health(
        uint256 loanId,
        LibVaipakam.BasketLeg[] memory legs,
        uint256[] memory amounts,
        uint256 debt,
        address lendingAsset
    ) private view returns (uint256 healthFactor, uint256 countedValue, uint256 debtValue) {
        uint256 n = legs.length;
        LibVaipakam.BasketLegStamp[] storage stamps = _stamps(loanId, n);
        uint256[] memory values = _legValues(legs, amounts);
        uint16[] memory lines = new uint16[](n);
        for (uint256 i; i < n; ++i) lines[i] = stamps[i].liquidationLineBps;
        countedValue = LibBasketMath.coverable(values, lines);
        debtValue = debt == 0 ? 0 : NumeraireValueFacet(address(this)).getNumeraireValue(lendingAsset, debt, true);
        healthFactor = LibBasketMath.healthFactor(countedValue, debtValue);
    }

    /// @dev Each leg's value at `amounts`, 1e18 numeraire, floored. A zero
    ///      amount is worth nothing and reads no price; any other amount the
    ///      price reader cannot value reverts there, so a leg is never
    ///      counted at a guessed figure.
    function _legValues(LibVaipakam.BasketLeg[] memory legs, uint256[] memory amounts)
        private
        view
        returns (uint256[] memory values)
    {
        values = new uint256[](legs.length);
        for (uint256 i; i < legs.length; ++i) {
            if (amounts[i] != 0) {
                values[i] = NumeraireValueFacet(address(this)).getNumeraireValue(legs[i].asset, amounts[i], false);
            }
        }
    }

    /// @dev A limit's refusal, asked of its host through the Diamond, as
    ///      bytes; empty when the loan fits. A read that ran short of gas, or
    ///      failed with no reason, is passed on as a revert, never read as a
    ///      refusal, so the caller's gas limit cannot choose it.
    function _limitRefusal(bytes memory ask) private view returns (bytes memory) {
        (bool ok, bytes memory reason) = address(this).staticcall(ask);
        if (ok) return "";
        LibPriceRead.passOnOutOfGas(reason);
        if (reason.length < 4) {
            assembly ("memory-safe") {
                revert(add(reason, 0x20), mload(reason))
            }
        }
        return reason;
    }

    /// @dev Loan `loanId`'s legs, refusing a loan that holds no basket.
    function _basketLegs(uint256 loanId) private view returns (LibVaipakam.BasketLeg[] memory legs) {
        legs = LibLoanCollateral.basketLegs(loanId);
        if (legs.length == 0) revert BasketLoanRequired(loanId);
    }

    /// @dev Loan `loanId`'s stamps, refusing a basket that has none.
    function _stamps(uint256 loanId, uint256 n)
        private
        view
        returns (LibVaipakam.BasketLegStamp[] storage stamps)
    {
        stamps = LibVaipakam.storageSlot().loanBasketLegStamps[loanId];
        if (stamps.length != n) revert BasketLegsNotStamped(loanId);
    }
}
