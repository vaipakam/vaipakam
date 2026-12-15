// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LenderIntentFacet} from "./LenderIntentFacet.sol";
import {MarketLedgerFacet} from "./MarketLedgerFacet.sol";
import {RateLinkFacet} from "./RateLinkFacet.sol";
import {BasketFacet} from "./BasketFacet.sol";
import {NumeraireValueFacet} from "./NumeraireValueFacet.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibTerms} from "../libraries/LibTerms.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibPriceGuard} from "../libraries/LibPriceGuard.sol";
import {LibIntentTerms} from "../libraries/LibIntentTerms.sol";
import {LibLendingBalance} from "../libraries/LibLendingBalance.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";

/**
 * @title BasketSlotFacet
 * @author Vaipakam Developer Team
 * @notice #4537 part A3d — a lender's Auto-lend slot that lends against a
 *         basket: two or three named ERC-20 assets, each with the lender's
 *         own cap (1 to 10,000 basis points), in place of one collateral
 *         asset and a loan-to-value ceiling. A fill may use any two or all
 *         three of the named assets.
 * @dev    A basket slot is keyed (owner, lendingAsset, address(0), slot) in
 *         the slot lists every walk reads, so it shares its owner's lending
 *         balance, slot limit, closing-day limit, smallest-fill floor and
 *         keeper feed with the pair slots through the one rule in
 *         `LibLendingBalance`, and its room joins Declared through the
 *         ledger's one host (`MarketLedgerFacet.syncSlot`). On the ledger the
 *         row (lendingAsset, address(0)) is the owner's BASKET SLOTS, never a
 *         pair with an asset zero. Its terms live in `Storage.basketIntent`
 *         and its assets in `Storage.basketIntentLegs`, read only through
 *         `LibVaipakam.intentAt` and this facet. Every route built for one
 *         collateral asset refuses the basket key by name
 *         (`LibBasketSlot.requirePairKey`). Nothing fills a basket slot yet:
 *         the fill (part A3d-2) arrives with the basket match.
 */
contract BasketSlotFacet is DiamondReentrancyGuard, DiamondPausable, IVaipakamErrors {
    /// @notice A basket slot's terms. A pair slot's terms without the
    ///         loan-to-value ceiling, which the legs' own caps replace.
    /// @param maxExposure        Most live principal the slot may hold (> 0).
    /// @param minRateBps         Rate floor in basis points.
    /// @param maxDurationDays    Longest term the slot lends for (> 0).
    /// @param minFillAmount      Smallest fill (> 0, at most `maxExposure`).
    /// @param requiresKeeperAuth Only a solver the owner authorized may fill.
    /// @param lendUntil          The lend-until time (0 = none), as on a pair
    ///                           slot.
    /// @param acceptsProRata     The slot also fills pro-rata requests.
    struct BasketSlotTerms {
        uint256 maxExposure;
        uint256 minRateBps;
        uint32 maxDurationDays;
        uint256 minFillAmount;
        bool requiresKeeperAuth;
        uint64 lendUntil;
        bool acceptsProRata;
    }

    /// @notice `owner` set basket slot `slot` on `lendingAsset`: its terms,
    ///         the market link on its rate floor, the rate warnings the write
    ///         raised, and the assets it accepts, each with the owner's own
    ///         cap in basis points. Supersedes the slot's earlier terms and
    ///         assets. The slot's ledger row is (lendingAsset, address(0)):
    ///         the owner's basket slots.
    /// @custom:event-category state-change/offer-mutation
    event BasketSlotSet(
        address indexed owner,
        address indexed lendingAsset,
        uint8 slot,
        BasketSlotTerms terms,
        uint8 linkKind,
        int16 linkMarginBps,
        uint8 warnings,
        address[] assets,
        uint16[] lenderCapsBps
    );

    /// @notice `owner` cancelled basket slot `slot` on `lendingAsset`. Loans
    ///         it already made are unaffected.
    /// @custom:event-category state-change/offer-mutation
    event BasketSlotCancelled(address indexed owner, address indexed lendingAsset, uint8 slot);

    /**
     * @notice Set or replace one of the caller's basket slots on
     *         `lendingAsset`.
     * @dev    The same screens, bounds and limits as a pair slot
     *         (`LenderIntentFacet.setLenderIntent`): the deadline, the opening
     *         screen, the protected-account and Terms rules, the consent, the
     *         bounds, the lending asset priced and the smallest fill above
     *         the floor, the slot and closing-day limits, the rate link and
     *         band. Then the basket's own: the switch on, two or three
     *         distinct named ERC-20 assets that are not the lending asset,
     *         each unpaused, not a position token, liquid and priced now, with
     *         a cap of 1 to 10,000 basis points and no amount
     *         (`BasketFacet.requireBasketLegsAdmitted`). A re-set restarts the
     *         terms' minimum age. Tier-1 sanctions-gated.
     * @param lendingAsset        The ERC-20 the slot lends.
     * @param slot                The slot (0 to MAX_INTENT_SLOTS - 1). Basket
     *                            slots on an asset have their own numbering.
     * @param terms               The slot's terms.
     * @param legs                The accepted assets with their caps.
     * @param riskAndTermsConsent Must be true.
     * @param rate                The market link and the band acknowledgement,
     *                            as on a pair slot.
     * @param validUntil          The caller's transaction deadline.
     */
    function setBasketSlot(
        address lendingAsset,
        uint8 slot,
        BasketSlotTerms calldata terms,
        LibVaipakam.BasketLeg[] calldata legs,
        bool riskAndTermsConsent,
        LibVaipakam.IntentRateTerms calldata rate,
        uint64 validUntil
    ) external nonReentrant whenNotPaused {
        LibTiming.requireDeadline(validUntil);
        LibVaipakam.assertMayOpenScreen(msg.sender);
        LibProtectedAccount.requireCanOpen(msg.sender);
        LibTerms.requireMayOpen(msg.sender);
        if (!riskAndTermsConsent) revert RiskAndTermsConsentRequired();
        if (lendingAsset == address(0)) revert LenderIntentFacet.LenderIntentZeroAddress();
        LibPositionNFT.requireNotPositionToken(lendingAsset);
        if (slot >= LibVaipakam.MAX_INTENT_SLOTS) revert LenderIntentFacet.LenderIntentSlotOutOfRange(slot);
        if (
            terms.maxExposure == 0 || terms.minFillAmount == 0 || terms.minFillAmount > terms.maxExposure
                || terms.minRateBps > LibVaipakam.MAX_INTEREST_BPS || terms.maxDurationDays == 0
                || !LibIntentTerms.validLendUntil(terms.lendUntil)
        ) revert LenderIntentFacet.LenderIntentInvalidBounds();
        BasketFacet(address(this)).requireBasketLegsAdmitted(legs, lendingAsset, true);
        _requireLendingAdmitted(lendingAsset, terms.minFillAmount);
        LibLendingBalance.requireRoomForSlot(
            msg.sender,
            lendingAsset,
            LibVaipakam.intentKeyHash(msg.sender, lendingAsset, address(0), slot),
            terms.lendUntil
        );

        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.LenderIntent storage intent = s.basketIntent[msg.sender][lendingAsset][slot];
        uint8 warnings = _admitRate(intent, lendingAsset, terms, rate);
        s.basketIntent[msg.sender][lendingAsset][slot] = LibVaipakam.LenderIntent({
            active: true,
            maxExposure: terms.maxExposure,
            minRateBps: terms.minRateBps,
            maxInitLtvBps: 0,
            maxDurationDays: terms.maxDurationDays,
            minFillAmount: terms.minFillAmount,
            requiresKeeperAuth: terms.requiresKeeperAuth,
            termsSetAt: uint64(block.timestamp),
            lendUntil: terms.lendUntil,
            acceptsProRata: terms.acceptsProRata,
            linkKind: rate.linkKind,
            linkMarginBps: rate.linkMarginBps
        });
        (address[] memory assets, uint16[] memory caps) = _writeLegs(s, lendingAsset, slot, legs);

        LibLendingBalance.syncSlot(msg.sender, lendingAsset, address(0), slot);
        _syncLedger(lendingAsset, slot);
        emit BasketSlotSet(
            msg.sender, lendingAsset, slot, terms, rate.linkKind, rate.linkMarginBps, warnings, assets, caps
        );
    }

    /**
     * @notice Cancel one of the caller's basket slots. No new fill uses it;
     *         loans it already made settle as usual. Its money stays in the
     *         caller's lending balance for their other slots.
     * @dev    Not sanctions-gated and open in a pause, like a pair slot's
     *         cancel: winding a commitment down is always allowed.
     * @param lendingAsset The ERC-20 the slot lends.
     * @param slot         The slot.
     */
    function cancelBasketSlot(address lendingAsset, uint8 slot) external nonReentrant {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.LenderIntent storage intent = s.basketIntent[msg.sender][lendingAsset][slot];
        if (!intent.active) revert LenderIntentFacet.LenderIntentNotActive();
        intent.active = false;
        LibLendingBalance.syncSlot(msg.sender, lendingAsset, address(0), slot);
        _syncLedger(lendingAsset, slot);
        emit BasketSlotCancelled(msg.sender, lendingAsset, slot);
    }

    /**
     * @notice One basket slot: its terms (`active` false = none or
     *         cancelled; `maxInitLtvBps` always zero), the assets it accepts
     *         with the owner's cap for each (amount and opening cap zero),
     *         and the live principal of the loans it holds.
     * @param owner        The slot's owner.
     * @param lendingAsset The ERC-20 it lends.
     * @param slot         The slot.
     */
    function getBasketSlot(address owner, address lendingAsset, uint8 slot)
        external
        view
        returns (LibVaipakam.LenderIntent memory intent, LibVaipakam.BasketLeg[] memory legs, uint256 live)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        intent = s.basketIntent[owner][lendingAsset][slot];
        legs = s.basketIntentLegs[owner][lendingAsset][slot];
        live = s.lenderIntentLivePrincipal[owner][lendingAsset][address(0)][slot];
    }

    // ─── Internals ────────────────────────────────────────────────────────

    /// @dev The lending asset is lent at a rate (never rate-priced), priced
    ///      by the one value rule, and the smallest fill is worth at least
    ///      the governed floor: a pair slot's admission without its
    ///      collateral half, which the legs' own admission replaces.
    function _requireLendingAdmitted(address lendingAsset, uint256 minFillAmount) private view {
        LibPriceGuard.requireNotRatePricedLending(lendingAsset);
        uint256 value = NumeraireValueFacet(address(this)).getNumeraireValue(lendingAsset, minFillAmount, false);
        uint256 minimum = LibVaipakam.cfgMinIntentFillNumeraire();
        if (value < minimum) revert LenderIntentFacet.LenderIntentFillBelowMinimum(value, minimum);
    }

    /// @dev The rate terms through their one host, as a pair slot's: the
    ///      link is admitted, then the band is checked on the floor for the
    ///      longest term; a re-set of a live slot that keeps its floor asks
    ///      for no new acknowledgement. Returns the warnings mask.
    function _admitRate(
        LibVaipakam.LenderIntent storage current,
        address lendingAsset,
        BasketSlotTerms calldata terms,
        LibVaipakam.IntentRateTerms calldata rate
    ) private view returns (uint8) {
        RateLinkFacet(address(this)).requireLinkAdmissible(lendingAsset, rate.linkKind, rate.linkMarginBps);
        bool floorKept = current.active && current.minRateBps == terms.minRateBps;
        return RateLinkFacet(address(this)).checkRateWrite(
            lendingAsset, terms.maxDurationDays, terms.minRateBps, rate.rateFarFromAverageAcknowledged || floorKept
        );
    }

    /// @dev Replace the slot's accepted assets with `legs`, and return them
    ///      as the event states them.
    function _writeLegs(
        LibVaipakam.Storage storage s,
        address lendingAsset,
        uint8 slot,
        LibVaipakam.BasketLeg[] calldata legs
    ) private returns (address[] memory assets, uint16[] memory caps) {
        LibVaipakam.BasketLeg[] storage rec = s.basketIntentLegs[msg.sender][lendingAsset][slot];
        while (rec.length != 0) rec.pop();
        uint256 n = legs.length;
        assets = new address[](n);
        caps = new uint16[](n);
        for (uint256 i; i < n; ++i) {
            rec.push(LibVaipakam.BasketLeg(legs[i].asset, 0, 0, legs[i].lenderCapBps, 0));
            assets[i] = legs[i].asset;
            caps[i] = legs[i].lenderCapBps;
        }
    }

    /// @dev The slot's room and its owner's share of Available, on the
    ///      ledger's one host.
    function _syncLedger(address lendingAsset, uint8 slot) private {
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(MarketLedgerFacet.syncSlot.selector, msg.sender, lendingAsset, address(0), slot),
            IVaipakamErrors.CrossFacetCallFailed.selector
        );
    }
}
