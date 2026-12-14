// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibCarried} from "../libraries/LibCarried.sol";
import {LibOfferPriceGuard} from "../libraries/LibOfferPriceGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibOfferRefund} from "../libraries/LibOfferRefund.sol";
import {LegalFacet} from "./LegalFacet.sol";
import {CadenceAdmissionFacet} from "./CadenceAdmissionFacet.sol";
import {CollateralConcentrationFacet} from "./CollateralConcentrationFacet.sol";

/**
 * @title  OfferPriceGuardFacet
 * @author Vaipakam Developer Team
 * @notice #3358 — the maker's price-move guard (owner decision 2026-11-08).
 *
 *         An offer waits on the book while the market moves. A taker can
 *         fill it the moment the price has moved in the taker's favour, at
 *         terms the maker set against the old price. The guard lets the
 *         maker bound that: a guarded offer refuses a fill when the
 *         collateral/principal rate has moved more than the maker's limit
 *         since the guard was recorded, or when the pair is not calm against
 *         the last two hourly price checkpoints (the calm rule forced sales
 *         use). It is off by default and only ever refuses a fill; it moves
 *         no funds and changes no term of a loan.
 *
 *         Two ways to set it, both the creator's own:
 *         - {armOfferPriceGuard} BEFORE posting, in the same transaction
 *           (batched with the post through `MulticallFacet`): the guard is
 *           recorded inside the posting itself, with the prices at posting,
 *           so the offer is never on the book unguarded;
 *         - {setOfferPriceGuard} on an offer already posted: recorded from
 *           the prices when it is set. Between the post and that call the
 *           offer is unguarded.
 *
 *         Every fill reads it at one place, loan creation
 *         (`LoanFacet.initiateLoan` self-calls {requireOfferPriceGuardsClear}
 *         for the accepted offer and, in a match, the lender offer too), so
 *         a direct accept, every match path and every acceptance that opens
 *         a loan from an offer are covered. `previewAccept` and
 *         `previewMatch` report a refusal as `PriceGuardRefused`, and
 *         {getOfferPriceGuard} says which condition holds and by how much.
 *
 *         Not covered: a gasless signed offer, which is put on the book only
 *         at its fill, by the taker; its signer cannot arm a guard (the
 *         signed terms carry none yet, see #3327).
 *
 * @dev    The guard needs the hourly checkpoints the forced-sale floor reads
 *         (`SaleFloorFacet.checkpointHourlyPrices`, permissionless, backed by
 *         a keeper pass). While the last two hours of either asset are
 *         missing, a guarded offer cannot be filled, and the views say so.
 */
contract OfferPriceGuardFacet is DiamondPausable, IVaipakamErrors {
    /// @notice An offer's guard and where it stands now.
    /// @param maxMoveBps             The creator's limit; 0 = no guard.
    /// @param setAt                  When it was recorded (unix seconds).
    /// @param refCollateralPrice1e18 The collateral asset's oracle price then.
    /// @param refPrincipalPrice1e18  The principal asset's oracle price then.
    /// @param status                 See {LibOfferPriceGuard.Status}.
    /// @param moveBps                How far the rate has moved since, in bps
    ///                               of the recorded rate, rounded up (0 when
    ///                               it cannot be measured now).
    /// @param calmMoveBps            The calm bound in effect, in bps.
    struct OfferPriceGuardView {
        uint16 maxMoveBps;
        uint64 setAt;
        uint256 refCollateralPrice1e18;
        uint256 refPrincipalPrice1e18;
        LibOfferPriceGuard.Status status;
        uint256 moveBps;
        uint16 calmMoveBps;
    }

    error InvalidOffer();
    error OfferAlreadyAccepted();

    /// @notice The rate moved `moveBps` since the guard was recorded, past the
    ///         creator's limit of `maxMoveBps`.
    error OfferPriceMoved(uint256 offerId, uint256 moveBps, uint256 maxMoveBps);
    /// @notice A checkpoint for one of the last two hours is missing for an
    ///         asset of the offer, so the pair cannot be shown to be calm.
    error OfferPairNoCheckpoint(uint256 offerId);
    /// @notice The pair moved past the calm bound against one of the last two
    ///         hourly checkpoints.
    error OfferPairNotCalm(uint256 offerId);
    /// @notice A current price of one of the offer's assets cannot be read.
    error OfferPriceUnreadable(uint256 offerId);

    /// @notice A lender intent slot's calm-price check was switched.
    /// @param owner           The slot's owner, who switched it.
    /// @param lendingAsset    The slot's lending asset.
    /// @param collateralAsset The slot's collateral asset.
    /// @param slot            The slot.
    /// @param on              The state now: true = later fills are checked.
    /// @custom:event-category state-change/offer-mutation
    event IntentCalmCheckSet(
        address indexed owner,
        address indexed lendingAsset,
        address indexed collateralAsset,
        uint8 slot,
        bool on
    );

    /// @notice A fill from an intent slot is refused: a checkpoint for one of
    ///         the last two hours is missing for an asset of the pair.
    error IntentPairNoCheckpoint(address lendingAsset, address collateralAsset);
    /// @notice A fill from an intent slot is refused: the pair moved past the
    ///         calm bound against one of the last two hourly checkpoints.
    error IntentPairNotCalm(address lendingAsset, address collateralAsset);
    /// @notice A fill from an intent slot is refused: a current price of one
    ///         of the pair's assets cannot be read.
    error IntentPairUnpriced(address lendingAsset, address collateralAsset);
    /// @notice A platform-run slot (the backstop vault's, an aggregator
    ///         adapter's) cannot switch the calm-price check off.
    error IntentCalmCheckRequired(address owner);
    /// @notice `slot` is at or above `LibVaipakam.MAX_INTENT_SLOTS`.
    error IntentSlotOutOfRange(uint8 slot);

    /**
     * @notice Arm a guard for the next offer you post in this transaction.
     * @dev    Batch it ahead of the post through `MulticallFacet`. The post
     *         records it with the prices at posting and emits
     *         `OfferPriceGuardSet`; a post whose pair cannot be priced (not
     *         ERC-20 on both legs, or no current price) is refused with
     *         `OfferPriceGuardUnpriced`. Applies to the first offer created
     *         with you as its creator in this transaction, and to that one
     *         only; it lapses with the transaction.
     * @param maxMoveBps The most the collateral/principal rate may move, in
     *        bps, within [{OFFER_PRICE_GUARD_BPS_MIN},
     *        {OFFER_PRICE_GUARD_BPS_MAX}].
     */
    function armOfferPriceGuard(uint16 maxMoveBps) external whenNotPaused {
        _requireInRange(maxMoveBps);
        LibOfferPriceGuard.arm(msg.sender, maxMoveBps);
    }

    /**
     * @notice Set, change or clear the guard on an offer you posted and that
     *         is still open.
     * @dev    A non-zero limit is recorded from the prices now; 0 clears it.
     *         Changing it re-records the prices. The pair must be priceable
     *         (`OfferPriceGuardUnpriced` otherwise).
     * @param offerId    The offer.
     * @param maxMoveBps The limit in bps, in range, or 0 to clear.
     */
    function setOfferPriceGuard(uint256 offerId, uint16 maxMoveBps) external whenNotPaused {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage o = s.offers[offerId];
        if (o.creator == address(0)) revert InvalidOffer();
        if (o.accepted) revert OfferAlreadyAccepted();
        LibAuth.requireOfferHolder(o);
        if (maxMoveBps == 0) {
            LibOfferPriceGuard.clear(s, offerId);
            return;
        }
        _requireInRange(maxMoveBps);
        LibOfferPriceGuard.record(s, offerId, maxMoveBps);
    }

    /// @notice `offerId`'s guard and where it stands now.
    function getOfferPriceGuard(uint256 offerId) external view returns (OfferPriceGuardView memory v) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.OfferPriceGuard storage g = s.offerPriceGuard[offerId];
        v.maxMoveBps = g.maxMoveBps;
        v.setAt = g.setAt;
        v.refCollateralPrice1e18 = g.refCollateralPrice1e18;
        v.refPrincipalPrice1e18 = g.refPrincipalPrice1e18;
        (v.status, v.moveBps) = LibOfferPriceGuard.status(s, offerId);
        v.calmMoveBps = LibVaipakam.cfgSaleFloor().calmMoveBps;
    }

    /**
     * @notice Reverts with the named refusal when a fill of `offerId`, or of
     *         `otherOfferId` (0 = none), would be refused by its guard now;
     *         returns otherwise. An offer with no guard always passes.
     * @dev    The one check every fill runs, from loan creation, and the one
     *         the accept and match previews ask.
     */
    function requireOfferPriceGuardsClear(uint256 offerId, uint256 otherOfferId) external view {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // #3851 — id 0 is a side built in the call, which carries no maker
        // guard; it is skipped by name, never read.
        if (offerId != 0) _requireClear(s, offerId);
        if (otherOfferId != 0) _requireClear(s, otherOfferId);
    }

    /// @notice The first check loan creation runs after the accept or match
    ///         core that would refuse the loan, if any: the opening rule (the
    ///         network is open, #3864, then the parties' Terms acceptance,
    ///         #3734), the offer's cadence (#3025), then the makers'
    ///         price-move guards (#3358). Members are appended, never
    ///         reordered.
    enum OriginationRefusal {
        None,
        CadenceNotAdmitted,
        PriceGuardRefused,
        TermsNotAccepted,
        NetworkClosing,
        // #3744 — the holder of `offerId`'s or `otherOfferId`'s position
        // token, who owns the loan side that offer creates, is flagged by
        // the sanctions oracle.
        // The accept refuses `SanctionedAddress(holder)`. Appended.
        OfferHolderFlagged,
        // #4475 — the collateral's opening stamp is outside the bound a
        // borrower's offer carries; loan creation refuses
        // `OpeningStampBelowBound`. Appended.
        OpeningStampOutsideBound
    }

    /**
     * @notice The first origination check loan creation would refuse a loan
     *         opened now from `offerId` with `principal` funded, between
     *         `partyA` and `partyB` (0 = skip), where `otherOfferId` (0 =
     *         none) is the other maker's offer in a match: the screens on the
     *         closing state, the holder of each offer's token where it is not
     *         the creator (#3744), the parties' Terms acceptance, the cadence rule, the
     *         price-move guards, then the borrower's bound on the opening
     *         stamp (#4475).
     * @dev The match and standing-intent previews ask it; each check asks
     *      the entry loan creation itself calls, so the refusal is the one it
     *      would raise. Not for a lender-sale vehicle, which the cadence rule
     *      exempts. Hosted here (beside the guard it reads) because
     *      `OfferPreviewFacet` has no EIP-170 room; the accept preview runs
     *      the same three checks inline.
     */
    function previewOriginationRefusal(
        uint256 offerId,
        uint256 principal,
        uint256 otherOfferId,
        address partyA,
        address partyB
    ) external view returns (OriginationRefusal) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        (uint64 closingSince, address blocked,) = LegalFacet(address(this)).openingBlocker(partyA, partyB);
        if (closingSince != 0) return OriginationRefusal.NetworkClosing;
        // #3744 — the holder of the offer's token takes the creator's side of
        // the loan, so the fill screens it as it screens the parties.
        OriginationRefusal held = _holderRefusal(s, offerId);
        if (held == OriginationRefusal.None && otherOfferId != 0) held = _holderRefusal(s, otherOfferId);
        if (held != OriginationRefusal.None) return held;
        if (blocked != address(0)) return OriginationRefusal.TermsNotAccepted;
        try CadenceAdmissionFacet(address(this)).requireOriginationCadenceAdmitted(_cadenceTerms(s.offers[offerId], principal)) {} catch {
            return OriginationRefusal.CadenceNotAdmitted;
        }
        if (s.offerPriceGuard[offerId].maxMoveBps != 0 || s.offerPriceGuard[otherOfferId].maxMoveBps != 0) {
            try OfferPriceGuardFacet(address(this)).requireOfferPriceGuardsClear(offerId, otherOfferId) {} catch {
                return OriginationRefusal.PriceGuardRefused;
            }
        }
        // #4475 — loan creation stamps the collateral inside the borrower's
        // bound; the host answers false for an offer that carries none.
        CollateralConcentrationFacet cc = CollateralConcentrationFacet(address(this));
        if (cc.openingStampOutsideBound(offerId) || (otherOfferId != 0 && cc.openingStampOutsideBound(otherOfferId))) {
            return OriginationRefusal.OpeningStampOutsideBound;
        }
        return OriginationRefusal.None;
    }

    /// @dev The cadence figures of stored offer `o` for a loan funding
    ///      `principal` (#3851: the rule takes figures, not an offer id).
    function _cadenceTerms(LibVaipakam.Offer storage o, uint256 principal)
        private
        view
        returns (LibCarried.CadenceTerms memory)
    {
        return LibCarried.CadenceTerms({
            lendingAsset: o.lendingAsset,
            assetType: o.assetType,
            collateralAsset: o.collateralAsset,
            collateralAssetType: o.collateralAssetType,
            durationDays: o.durationDays,
            cadence: o.periodicInterestCadence,
            principal: principal
        });
    }

    /// @dev #3744 — the screens on the holder of `offerId`'s token, which
    ///      owns the loan side the offer creates, where it is not the creator
    ///      (the creator is screened as a party).
    function _holderRefusal(LibVaipakam.Storage storage s, uint256 offerId) private view returns (OriginationRefusal) {
        address holder = LibOfferRefund.holder(s.offers[offerId]);
        if (holder == s.offers[offerId].creator) return OriginationRefusal.None;
        if (LibVaipakam.isSanctionedAddress(holder)) return OriginationRefusal.OfferHolderFlagged;
        (, address blocked,) = LegalFacet(address(this)).openingBlocker(holder, address(0));
        if (blocked != address(0)) return OriginationRefusal.TermsNotAccepted;
        return OriginationRefusal.None;
    }

    /**
     * @notice Switch the calm-price check on your own lender intent slot for
     *         (`lendingAsset`, `collateralAsset`, `slot`). On (the default),
     *         every fill from the slot is refused while the pair has moved
     *         past the calm bound against either of the last two hourly price
     *         checkpoints, while either checkpoint is missing, or while a
     *         price cannot be read. Off, the slot fills whatever the pair has
     *         done in the last two hours.
     * @dev    Only the slot's owner (the caller), never a keeper, a manager
     *         or a mandate. A platform-run owner (the backstop vault, an
     *         aggregator adapter) is refused switching it off. Allowed with
     *         or without a live intent and while fills are open; it applies
     *         to later fills only. Cancelling the intent switches it back on
     *         (`LenderIntentFacet.cancelLenderIntent` deletes the switch and
     *         emits {IntentCalmCheckSet} with `on` = true when it was off), so
     *         a new intent in the slot starts with the check on.
     */
    function setIntentCalmCheck(address lendingAsset, address collateralAsset, uint8 slot, bool on) external {
        if (slot >= LibVaipakam.MAX_INTENT_SLOTS) revert IntentSlotOutOfRange(slot);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (!on && (s.isAggregatorAdapter[msg.sender] || msg.sender == s.backstopVault)) {
            revert IntentCalmCheckRequired(msg.sender);
        }
        s.intentCalmCheckOff[msg.sender][lendingAsset][collateralAsset][slot] = !on;
        emit IntentCalmCheckSet(msg.sender, lendingAsset, collateralAsset, slot, on);
    }

    /**
     * @notice Where a fill from `owner`'s intent slot stands against the
     *         calm-price check now: Off (switched off), Clear, NoCheckpoint,
     *         NotCalm or Unpriced (see {LibOfferPriceGuard.Status}).
     * @dev    The fill and `IntentPreviewFacet.previewIntent` read this same
     *         answer, so they cannot disagree.
     */
    function intentCalmStatus(address owner, address lendingAsset, address collateralAsset, uint8 slot)
        external
        view
        returns (LibOfferPriceGuard.Status)
    {
        return LibOfferPriceGuard.intentStatus(
            LibVaipakam.storageSlot(), owner, lendingAsset, collateralAsset, slot
        );
    }

    /**
     * @notice Reverts with the named refusal when a fill from `owner`'s
     *         intent slot is refused by the calm-price check now.
     * @dev    Self-called from `LibIntentFill.admitFill`, the one admission
     *         every slot fill takes: a solver's `matchIntent` (Auto-lend, the
     *         backstop fill, the aggregator adapters) and a borrower's own
     *         instant borrow (#3656).
     */
    function requireIntentPairCalm(address owner, address lendingAsset, address collateralAsset, uint8 slot)
        external
        view
    {
        LibOfferPriceGuard.Status st = LibOfferPriceGuard.intentStatus(
            LibVaipakam.storageSlot(), owner, lendingAsset, collateralAsset, slot
        );
        if (st == LibOfferPriceGuard.Status.NoCheckpoint) revert IntentPairNoCheckpoint(lendingAsset, collateralAsset);
        if (st == LibOfferPriceGuard.Status.NotCalm) revert IntentPairNotCalm(lendingAsset, collateralAsset);
        if (st == LibOfferPriceGuard.Status.Unpriced) revert IntentPairUnpriced(lendingAsset, collateralAsset);
    }

    function _requireClear(LibVaipakam.Storage storage s, uint256 offerId) private view {
        (LibOfferPriceGuard.Status st, uint256 moved) = LibOfferPriceGuard.status(s, offerId);
        if (st == LibOfferPriceGuard.Status.Moved) {
            revert OfferPriceMoved(offerId, moved, s.offerPriceGuard[offerId].maxMoveBps);
        }
        if (st == LibOfferPriceGuard.Status.NoCheckpoint) revert OfferPairNoCheckpoint(offerId);
        if (st == LibOfferPriceGuard.Status.NotCalm) revert OfferPairNotCalm(offerId);
        if (st == LibOfferPriceGuard.Status.Unpriced) revert OfferPriceUnreadable(offerId);
    }

    function _requireInRange(uint16 maxMoveBps) private pure {
        if (
            maxMoveBps < LibVaipakam.OFFER_PRICE_GUARD_BPS_MIN
                || maxMoveBps > LibVaipakam.OFFER_PRICE_GUARD_BPS_MAX
        ) {
            revert ParameterOutOfRange(
                // forge-lint: disable-next-line(unsafe-typecast)
                bytes32("offerPriceGuardBps"),
                maxMoveBps,
                LibVaipakam.OFFER_PRICE_GUARD_BPS_MIN,
                LibVaipakam.OFFER_PRICE_GUARD_BPS_MAX
            );
        }
    }
}
