// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibCarried} from "./LibCarried.sol";
import {LibPairCalm} from "./LibPairCalm.sol";

/// @dev The one host of the guard's refusal (`OfferPriceGuardFacet`), named
///      by its selector only so this library need not import the facet.
interface IOfferPriceGuardHost {
    function requireOfferPriceGuardsClear(uint256 offerId, uint256 otherOfferId) external view;
}

/**
 * @title  LibOfferPriceGuard
 * @author Vaipakam Developer Team
 * @notice #3358 — the maker's price-move guard on an offer (owner decision
 *         2026-11-08). An offer's creator may set a limit on how far the
 *         collateral/principal rate may move. A guarded offer refuses a fill
 *         when either:
 *         1. the rate has moved more than the limit since the guard was
 *            recorded (the two prices are stored when it is recorded: at
 *            posting when the creator arms it before posting, otherwise when
 *            they set it); or
 *         2. the pair is not calm against the hourly price checkpoints, the
 *            same calm rule forced sales use (`LibPairCalm`, bound
 *            `SaleFloorConfig.calmMoveBps`).
 *         A price that cannot be read, or a missing checkpoint, refuses the
 *         fill too: the creator asked for the protection, so a fill that
 *         cannot be shown to be inside it does not happen. Off by default.
 *
 * @dev    Every write to `Storage.offerPriceGuard` is here. Inlined into
 *         `OfferPriceGuardFacet` (the setter, the arm and the reads) and
 *         `OfferBookFacet` (which records an armed guard as the offer is
 *         opened on the book). {requireClear} is the one check every step
 *         that fills an offer runs: loan creation (`LoanFacet`, which every
 *         accept, match and intent fill reaches) and the two steps that fill
 *         an offer without opening a loan, the direct loan sale
 *         (`EarlyWithdrawalDirectFacet`, the buyer's lender offer) and the
 *         obligation handover (`PrecloseFacet`, the new borrower's offer).
 */
library LibOfferPriceGuard {
    /// @notice Where a guarded offer stands now.
    /// @dev    Off: no guard. NoOffer: a guard row remains but the offer is
    ///         gone (cancelled, or filled and closed). Clear: a fill passes
    ///         the guard now. Moved: the rate moved past the creator's limit.
    ///         NoCheckpoint: a checkpoint for one of the last two hours is
    ///         missing, so calm cannot be shown. NotCalm: the pair moved past
    ///         the calm bound against a checkpoint. Unpriced: a current
    ///         price cannot be read.
    enum Status {
        Off,
        NoOffer,
        Clear,
        Moved,
        NoCheckpoint,
        NotCalm,
        Unpriced
    }

    /// @dev Transient key base for a guard armed before posting.
    bytes32 private constant ARM_BASE = keccak256("vaipakam.offerPriceGuard.armed");

    /// @notice An offer's price-move guard was recorded or cleared.
    /// @param offerId                The offer.
    /// @param creator                Its creator, who set it.
    /// @param maxMoveBps             The limit now in effect; 0 = cleared.
    /// @param refCollateralPrice1e18 The collateral asset's oracle price the
    ///                               limit is measured from (0 when cleared).
    /// @param refPrincipalPrice1e18  The principal asset's oracle price the
    ///                               limit is measured from (0 when cleared).
    /// @custom:event-category state-change/offer-mutation
    event OfferPriceGuardSet(
        uint256 indexed offerId,
        address indexed creator,
        uint16 maxMoveBps,
        uint256 refCollateralPrice1e18,
        uint256 refPrincipalPrice1e18
    );

    /// @notice A guard cannot be put on this offer: one of its assets is not
    ///         an ERC-20, or a current price for either cannot be read.
    error OfferPriceGuardUnpriced(uint256 offerId);
    /// @notice The price-move limit signed with an offer has a form no guard
    ///         can take: outside the allowed range, without both prices it is
    ///         measured from, prices without a limit, or a limit on an offer
    ///         that is not one ERC-20 against another.
    error SignedPriceLimitMalformed(uint16 maxMoveBps, uint256 refCollateralPrice1e18, uint256 refPrincipalPrice1e18);

    /// @notice Arm a guard of `maxMoveBps` for the next offer `creator` posts
    ///         in this transaction. Consumed by {takeArmed}; cleared by the
    ///         end of the transaction if nothing is posted.
    function arm(address creator, uint16 maxMoveBps) internal {
        bytes32 key = keccak256(abi.encode(ARM_BASE, creator));
        assembly ("memory-safe") {
            tstore(key, maxMoveBps)
        }
    }

    /// @notice The guard `creator` armed in this transaction (0 = none),
    ///         clearing it so it applies to one offer only.
    function takeArmed(address creator) internal returns (uint16 maxMoveBps) {
        bytes32 key = keccak256(abi.encode(ARM_BASE, creator));
        uint256 v;
        assembly ("memory-safe") {
            v := tload(key)
        }
        if (v != 0) {
            assembly ("memory-safe") {
                tstore(key, 0)
            }
        }
        // forge-lint: disable-next-line(unsafe-typecast)
        maxMoveBps = uint16(v);
    }

    /// @notice Record a guard of `maxMoveBps` on `offerId`, measured from the
    ///         prices now. The caller has checked who may set it and the
    ///         range.
    function record(LibVaipakam.Storage storage s, uint256 offerId, uint16 maxMoveBps) internal {
        LibVaipakam.Offer storage o = s.offers[offerId];
        if (
            o.assetType != LibVaipakam.AssetType.ERC20
                || LibLoanCollateral.assetType(o) != LibVaipakam.AssetType.ERC20
        ) revert OfferPriceGuardUnpriced(offerId);
        (bool okC, uint256 pC) = LibPairCalm.price1e18(LibLoanCollateral.asset(o));
        (bool okP, uint256 pP) = LibPairCalm.price1e18(o.lendingAsset);
        if (!okC || !okP) revert OfferPriceGuardUnpriced(offerId);
        _write(s, offerId, maxMoveBps, pC, pP);
    }

    /// @dev The one write of a guard's row, and its event.
    function _write(LibVaipakam.Storage storage s, uint256 offerId, uint16 maxMoveBps, uint256 pC, uint256 pP) private {
        s.offerPriceGuard[offerId] = LibVaipakam.OfferPriceGuard({
            maxMoveBps: maxMoveBps,
            setAt: uint64(block.timestamp),
            refCollateralPrice1e18: pC,
            refPrincipalPrice1e18: pP
        });
        emit OfferPriceGuardSet(offerId, s.offers[offerId].creator, maxMoveBps, pC, pP);
    }

    /// @notice Record on `offerId` the guard its maker signed with the offer:
    ///         a limit of `maxMoveBps` measured from the two prices signed. An
    ///         offer signed without one records nothing. The caller has run
    ///         {requireSignedForm}.
    function recordSigned(
        LibVaipakam.Storage storage s,
        uint256 offerId,
        uint16 maxMoveBps,
        uint256 refCollateralPrice1e18,
        uint256 refPrincipalPrice1e18
    ) internal {
        if (maxMoveBps == 0) return;
        _write(s, offerId, maxMoveBps, refCollateralPrice1e18, refPrincipalPrice1e18);
    }

    /// @notice Whether a signed limit has a form a guard can take: a limit in
    ///         the range a posted offer's has, with both prices, on two ERC-20
    ///         assets; or none of the three. A basket or an NFT has no one
    ///         price to measure from, so neither carries a limit.
    /// @param singlePair Whether the offer names one ERC-20 collateral and an
    ///                   ERC-20 lent asset.
    function signedFormOk(
        uint16 maxMoveBps,
        uint256 refCollateralPrice1e18,
        uint256 refPrincipalPrice1e18,
        bool singlePair
    ) internal pure returns (bool) {
        if (maxMoveBps == 0) return refCollateralPrice1e18 == 0 && refPrincipalPrice1e18 == 0;
        return singlePair && refCollateralPrice1e18 != 0 && refPrincipalPrice1e18 != 0
            && maxMoveBps >= LibVaipakam.OFFER_PRICE_GUARD_BPS_MIN && maxMoveBps <= LibVaipakam.OFFER_PRICE_GUARD_BPS_MAX;
    }

    /// @notice Refuse a signed limit of a form no guard can take
    ///         ({signedFormOk}).
    function requireSignedForm(
        uint16 maxMoveBps,
        uint256 refCollateralPrice1e18,
        uint256 refPrincipalPrice1e18,
        bool singlePair
    ) internal pure {
        if (!signedFormOk(maxMoveBps, refCollateralPrice1e18, refPrincipalPrice1e18, singlePair)) {
            revert SignedPriceLimitMalformed(maxMoveBps, refCollateralPrice1e18, refPrincipalPrice1e18);
        }
    }

    /// @notice Refuse a fill of `offerId` (and of `otherOfferId`, the other
    ///         maker's offer in a match; 0 = none) unless each guard lets it
    ///         through now. Reverts with the host's named refusal.
    /// @dev    Asks the host only when one of the two carries a guard, so an
    ///         unguarded fill (the default) pays for no self-call, and a
    ///         Diamond without the host still fills unguarded offers.
    function requireClear(LibVaipakam.Storage storage s, uint256 offerId, uint256 otherOfferId)
        internal
        view
    {
        // #3851 — id 0 is a side built in the call, never a stored offer: it
        // carries no maker guard (a slot side is checked by the slot's own
        // calm rule at admission), so it is skipped here by name and the
        // guard row is never read for it.
        if (
            (offerId != 0 && s.offerPriceGuard[offerId].maxMoveBps != 0)
                || (otherOfferId != 0 && s.offerPriceGuard[otherOfferId].maxMoveBps != 0)
        ) {
            IOfferPriceGuardHost(address(this)).requireOfferPriceGuardsClear(offerId, otherOfferId);
        }
    }

    /// @notice Where a fill from `owner`'s lender intent slot stands against
    ///         the calm rule now: Off when the owner switched the check off,
    ///         otherwise Clear, NoCheckpoint, NotCalm or Unpriced for the
    ///         fill's own pair (`lendingAsset`, `collateralAsset`). The same
    ///         rule and bound a guarded offer's calm part uses
    ///         (`LibPairCalm.calmNow`, `SaleFloorConfig.calmMoveBps`); a
    ///         missing checkpoint or an unreadable price refuses too.
    function intentStatus(
        LibVaipakam.Storage storage s,
        address owner,
        address lendingAsset,
        address collateralAsset,
        uint8 slot
    ) internal view returns (Status) {
        return intentLegStatus(s, owner, lendingAsset, collateralAsset, slot, collateralAsset);
    }

    /// @notice Where the calm check of the slot keyed `(owner, lendingAsset,
    ///         keyCollateral, slot)` stands for the pair of `lendingAsset`
    ///         and `asset`. A pair slot asks its own collateral
    ///         (`asset == keyCollateral`); a basket slot (`keyCollateral`
    ///         zero) asks each leg's asset, under its one switch.
    function intentLegStatus(
        LibVaipakam.Storage storage s,
        address owner,
        address lendingAsset,
        address keyCollateral,
        uint8 slot,
        address asset
    ) internal view returns (Status) {
        if (s.intentCalmCheckOff[owner][lendingAsset][keyCollateral][slot]) return Status.Off;
        (bool okC, uint256 pC) = LibPairCalm.price1e18(asset);
        (bool okP, uint256 pP) = LibPairCalm.price1e18(lendingAsset);
        if (!okC || !okP) return Status.Unpriced;
        LibPairCalm.Calm calm = LibPairCalm.calmNow(
            asset, lendingAsset, pC, pP, LibVaipakam.cfgSaleFloor().calmMoveBps
        );
        if (calm == LibPairCalm.Calm.NoCheckpoint) return Status.NoCheckpoint;
        if (calm == LibPairCalm.Calm.Moving) return Status.NotCalm;
        return Status.Clear;
    }

    /// @notice Remove `offerId`'s guard.
    function clear(LibVaipakam.Storage storage s, uint256 offerId) internal {
        delete s.offerPriceGuard[offerId];
        emit OfferPriceGuardSet(offerId, s.offers[offerId].creator, 0, 0, 0);
    }

    /// @notice Where `offerId`'s guard stands now.
    /// @return st       The status (see {Status}).
    /// @return moveBps  How far the rate has moved since the guard was
    ///                  recorded, in bps of the recorded rate, rounded up;
    ///                  0 when it could not be measured (Off, NoOffer,
    ///                  Unpriced).
    function status(LibVaipakam.Storage storage s, uint256 offerId)
        internal
        view
        returns (Status st, uint256 moveBps)
    {
        LibCarried.requireStored(offerId); // #3851 — never read the empty row
        LibVaipakam.OfferPriceGuard storage g = s.offerPriceGuard[offerId];
        if (g.maxMoveBps == 0) return (Status.Off, 0);
        LibVaipakam.Offer storage o = s.offers[offerId];
        if (o.creator == address(0)) return (Status.NoOffer, 0);
        return standing(g, LibLoanCollateral.asset(o), o.lendingAsset);
    }

    /// @notice Where the guard `g` on an offer of `lendingAsset` against
    ///         `cAsset` stands now, stored or as signed ({status}).
    function standing(LibVaipakam.OfferPriceGuard memory g, address cAsset, address lendingAsset)
        internal
        view
        returns (Status st, uint256 moveBps)
    {
        (bool okC, uint256 pC) = LibPairCalm.price1e18(cAsset);
        (bool okP, uint256 pP) = LibPairCalm.price1e18(lendingAsset);
        if (!okC || !okP) return (Status.Unpriced, 0);
        moveBps = LibPairCalm.moveBps(pC, pP, g.refCollateralPrice1e18, g.refPrincipalPrice1e18);
        if (moveBps > g.maxMoveBps) return (Status.Moved, moveBps);
        LibPairCalm.Calm calm = LibPairCalm.calmNow(
            cAsset, lendingAsset, pC, pP, LibVaipakam.cfgSaleFloor().calmMoveBps
        );
        if (calm == LibPairCalm.Calm.NoCheckpoint) return (Status.NoCheckpoint, moveBps);
        if (calm == LibPairCalm.Calm.Moving) return (Status.NotCalm, moveBps);
        return (Status.Clear, moveBps);
    }
}
