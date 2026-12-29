// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibDueBy} from "../libraries/LibDueBy.sol";
import {LibBasketSlot} from "../libraries/LibBasketSlot.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibInitRiskGate} from "../libraries/LibInitRiskGate.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {LibCarried} from "../libraries/LibCarried.sol";
import {LibOpeningAssets} from "../libraries/LibOpeningAssets.sol";
import {LibOfferPriceGuard} from "../libraries/LibOfferPriceGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibOfferRefund} from "../libraries/LibOfferRefund.sol";
import {LegalFacet} from "./LegalFacet.sol";
import {OfferAcceptFacet} from "./OfferAcceptFacet.sol";
import {SaleAdmissionFacet} from "./SaleAdmissionFacet.sol";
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
 *         A gasless signed offer carries its guard in its signed terms (the
 *         limit and the two prices the maker saw), since it reaches the book
 *         only at its fill, by the taker: `OfferMaterializeFacet` records it
 *         there, and {signedPriceLimitStanding} reports it before.
 *
 * @dev    The guard needs the hourly checkpoints the forced-sale floor reads
 *         (`PriceRecordFacet.checkpointHourlyPrices`, permissionless, backed by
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
    /// @notice A platform-run slot (an aggregator adapter's) cannot switch the calm-price check off.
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
     * @notice Where a price-move limit signed with an offer stands now, before
     *         the offer is on chain: `maxMoveBps` measured from the two prices
     *         signed, for a loan of `lendingAsset` against `collateralAsset`.
     *         The rule a fill is held to; `Off` for a limit of 0.
     * @return st      See {LibOfferPriceGuard.Status}.
     * @return moveBps How far the rate has moved from the prices signed.
     */
    function signedPriceLimitStanding(
        address lendingAsset,
        address collateralAsset,
        uint16 maxMoveBps,
        uint256 refCollateralPrice1e18,
        uint256 refPrincipalPrice1e18
    ) external view returns (LibOfferPriceGuard.Status st, uint256 moveBps) {
        if (maxMoveBps == 0) return (LibOfferPriceGuard.Status.Off, 0);
        return LibOfferPriceGuard.standing(
            LibVaipakam.OfferPriceGuard(maxMoveBps, 0, refCollateralPrice1e18, refPrincipalPrice1e18),
            collateralAsset,
            lendingAsset
        );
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
        // #4164 — the loan's collateral would take its asset's pledged value
        // past the exposure limit (PRC-540): loan opening refuses
        // `ExposureLimitReached`. Appended.
        ExposureLimitReached,
        // #4399 (PRC-636) — the collateral asset's pledged total is short,
        // so new exposure in it is stopped until the record is corrected:
        // loan opening refuses `PledgeRecordShort(asset)`. Appended.
        PledgeRecordShort,
        // #4475 — the collateral's opening stamp is outside the bound a
        // borrower's offer carries; loan creation refuses
        // `OpeningStampBelowBound`. Appended.
        OpeningStampOutsideBound,
        // PRC-663 — the loan's principal would take what open priced loans
        // owe in the lent asset past its limit; loan opening refuses
        // `LendingLimitReached`. Appended.
        LendingLimitReached,
        // An asset of the loan (lent, pledged, or a rental's payment) is
        // paused: loan creation refuses `AssetPaused(asset)`. Appended.
        LoanAssetPaused,
        // An asset is no longer what a maker agreed to, liquid or not, or
        // its price cannot be trusted now: loan creation refuses
        // `AssetLiquidityNotAsAgreed` or the price's own error. Appended.
        AssetsNotAsAgreed,
        // VLT-034 — the holder of a borrower offer's token has no vault, and
        // a payment never makes one: paying out the principal refuses
        // `PayeeHasNoVault(holder)`. Appended.
        PayeeHasNoVault,
        // The sale a listing offers could not complete: the lender position
        // moved since the listing, the seller's own limits, or a rate
        // difference the price does not cover. The accept refuses with the
        // error `SaleAdmissionFacet.previewListedLoan` reports as
        // `completion`. Appended.
        SaleCannotComplete
    }

    /// @notice #4164 — what the accept preview asks of the origination rules
    ///         for a loan opened now from an offer (see
    ///         {previewAcceptOrigination}).
    /// @param offerId          The offer; 0 for a signed offer not yet stored.
    /// @param saleLoanId       The live loan a lender-sale vehicle sells, or 0.
    ///                         A vehicle's seller is not asked the Terms, its
    ///                         token holder is not screened and its cadence is
    ///                         exempt, as loan creation exempts them.
    /// @param creator          The offer's creator.
    /// @param holder           The holder of the offer's token (the creator
    ///                         for an unstored offer).
    /// @param acceptor         The accepting party.
    /// @param cadence          The assets, term, cadence and principal of the
    ///                         loan; the hosts asked read what is live.
    /// @param collateralAmount What it pledges; 0 or a non-ERC-20 pledge asks
    ///                         no exposure question.
    /// @param borrowerOffer    #4475 — the offer is a borrower's, so loan
    ///                         creation stamps inside the bound it carries.
    /// @param minLiquidationLtvBps #4475 — that bound's lowest line.
    /// @param maxLiqDiscountBps    #4475 — that bound's largest discount.
    /// @param prepayAsset      A rental's payment asset.
    /// @param lendingAgreed    The standing of the lent asset, liquid or not,
    ///                         the offer's maker agreed to.
    /// @param collateralAgreed The same for the collateral.
    struct AcceptOrigination {
        uint256 offerId;
        uint256 saleLoanId;
        address creator;
        address holder;
        address acceptor;
        LibCarried.CadenceTerms cadence;
        uint256 collateralAmount;
        bool borrowerOffer;
        uint16 minLiquidationLtvBps;
        uint16 maxLiqDiscountBps;
        address prepayAsset;
        LibVaipakam.LiquidityStatus lendingAgreed;
        LibVaipakam.LiquidityStatus collateralAgreed;
    }

    /**
     * @notice The first origination check loan creation would refuse a loan
     *         opened now from `offerId` with `principal` funded, between
     *         `partyA` and `partyB` (0 = skip), where `otherOfferId` (0 =
     *         none) is the other maker's offer in a match: the screens on the
     *         closing state, the holder of each offer's token where it is not
     *         the creator (#3744), the parties' Terms acceptance, the loan's
     *         assets (none paused, each as its makers agreed), the exposure
     *         limit on `collateralAmount` of the offer's collateral (#4164),
     *         the cadence rule, the price-move guards, then the borrower's
     *         bound on the opening stamp (#4475), in loan creation's order.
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
        address partyB,
        uint256 collateralAmount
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
        LibVaipakam.Offer storage o = s.offers[offerId];
        OriginationRefusal ex = _assetsRefusal(LibOpeningAssets.ofStored(o, s.offers[otherOfferId], otherOfferId != 0));
        if (ex != OriginationRefusal.None) return ex;
        ex = _exposureRefusal(offerId, LibLoanCollateral.assetType(o), o.lendingAsset, LibLoanCollateral.asset(o), collateralAmount);
        if (ex != OriginationRefusal.None) return ex;
        ex = _lendingRefusal(offerId, LibLoanCollateral.assetType(o), o.lendingAsset, LibLoanCollateral.asset(o), principal);
        if (ex != OriginationRefusal.None) return ex;
        try CadenceAdmissionFacet(address(this)).requireOriginationCadenceAdmitted(_cadenceTerms(o, principal)) {} catch {
            return OriginationRefusal.CadenceNotAdmitted;
        }
        if (!_guardsClear(s, offerId, otherOfferId)) return OriginationRefusal.PriceGuardRefused;
        // #4475 — loan creation stamps the collateral inside the borrower's
        // bound; the host answers false for an offer that carries none.
        CollateralConcentrationFacet cc = CollateralConcentrationFacet(address(this));
        if (cc.openingStampOutsideBound(offerId) || (otherOfferId != 0 && cc.openingStampOutsideBound(otherOfferId))) {
            return OriginationRefusal.OpeningStampOutsideBound;
        }
        if (_paysWalletWithoutVault(s, o.offerType == LibVaipakam.OfferType.Borrower, o.assetType, o.refinanceTargetLoanId, LibOfferRefund.holder(o))) {
            return OriginationRefusal.PayeeHasNoVault;
        }
        return OriginationRefusal.None;
    }

    /**
     * @notice #4164 — the origination rules the accept preview reports, in
     *         loan creation's order: the closing state and the parties'
     *         Terms (the seller of a lender-sale vehicle is not asked, and
     *         the holder of the offer's token is asked where it is not the
     *         creator), the loan's assets, the exposure limit, the cadence rule (a vehicle is
     *         exempt), the offer's price-move guard, then, for a vehicle,
     *         whether its sale could complete.
     * @dev    The accept and signed-offer previews ask it with the offer's
     *         values, so an offer not yet stored is asked the same rules.
     *         It shares every check with {previewOriginationRefusal}, which
     *         the match and intent previews ask, so the three previews cannot
     *         disagree. Holder sanctions are the accept preview's own earlier
     *         check, so they are not asked again here.
     * @return The refusal by the accept preview's own name for it.
     */
    function previewAcceptOrigination(AcceptOrigination calldata q)
        external
        view
        returns (OfferAcceptFacet.AcceptError)
    {
        // Each refusal by its accept-error name, indexed by the refusal.
        OfferAcceptFacet.AcceptError[14] memory byRefusal = [
            OfferAcceptFacet.AcceptError.None,
            OfferAcceptFacet.AcceptError.CadenceNotAdmitted,
            OfferAcceptFacet.AcceptError.PriceGuardRefused,
            OfferAcceptFacet.AcceptError.TermsNotAccepted,
            OfferAcceptFacet.AcceptError.NetworkClosing,
            OfferAcceptFacet.AcceptError.SanctionedOfferHolder,
            OfferAcceptFacet.AcceptError.ExposureLimitReached,
            OfferAcceptFacet.AcceptError.PledgeRecordShort,
            OfferAcceptFacet.AcceptError.OpeningStampOutsideBound, // #4475
            OfferAcceptFacet.AcceptError.LendingLimitReached,
            OfferAcceptFacet.AcceptError.AssetPaused,
            OfferAcceptFacet.AcceptError.AssetsNotAsAgreed,
            OfferAcceptFacet.AcceptError.PayeeHasNoVault,
            OfferAcceptFacet.AcceptError.SaleCannotComplete
        ];
        return byRefusal[uint8(_acceptOriginationRefusal(q))];
    }

    /// @dev {previewAcceptOrigination}'s checks, in loan creation's order.
    function _acceptOriginationRefusal(AcceptOrigination calldata q) private view returns (OriginationRefusal r) {
        r = _opening(q.saleLoanId == 0 ? q.creator : address(0), q.acceptor);
        if (r == OriginationRefusal.None && q.saleLoanId == 0 && q.holder != q.creator) r = _opening(q.holder, address(0));
        if (r != OriginationRefusal.None) return r;
        if (q.saleLoanId == 0) {
            r = _assetsRefusal(
                LibOpeningAssets.ofFigures(q.cadence, q.prepayAsset, q.lendingAgreed, q.collateralAgreed)
            );
        }
        if (r != OriginationRefusal.None) return r;
        r = _exposureRefusal(q.offerId, q.cadence.collateralAssetType, q.cadence.lendingAsset, q.cadence.collateralAsset, q.collateralAmount);
        if (r != OriginationRefusal.None) return r;
        r = _lendingRefusal(q.offerId, q.cadence.collateralAssetType, q.cadence.lendingAsset, q.cadence.collateralAsset, q.cadence.principal);
        if (r != OriginationRefusal.None) return r;
        if (q.saleLoanId == 0) {
            try CadenceAdmissionFacet(address(this)).requireOriginationCadenceAdmitted(q.cadence) {} catch {
                return OriginationRefusal.CadenceNotAdmitted;
            }
        }
        if (!_guardsClear(LibVaipakam.storageSlot(), q.offerId, 0)) return OriginationRefusal.PriceGuardRefused;
        // #4475 — loan creation stamps the collateral inside the bound a
        // borrower's offer carries, read from the offer's values so a signed
        // order (not stored, `offerId` 0) is checked as a stored one is. A
        // vehicle binds no borrower.
        if (
            q.borrowerOffer && q.saleLoanId == 0
                && CollateralConcentrationFacet(address(this)).openingStampOutsideBoundOf(
                    q.cadence.collateralAsset, q.cadence.lendingAsset, q.cadence.assetType, q.minLiquidationLtvBps, q.maxLiqDiscountBps
                )
        ) return OriginationRefusal.OpeningStampOutsideBound;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (
            _paysWalletWithoutVault(
                s,
                q.borrowerOffer && q.saleLoanId == 0,
                q.cadence.assetType,
                s.offers[q.offerId].refinanceTargetLoanId,
                q.holder
            )
        ) {
            return OriginationRefusal.PayeeHasNoVault;
        }
        // The sale completes inside the accept, after everything above.
        if (
            q.saleLoanId != 0
                && SaleAdmissionFacet(address(this)).previewListedLoan(q.offerId).completion.length != 0
        ) return OriginationRefusal.SaleCannotComplete;
    }

    /// @dev VLT-034 — whether the fill of a borrower's offer pays its principal
    ///      to a `holder` without a vault, which the payment refuses. Only an
    ///      ERC-20 principal is paid out, and a refinance request's goes to
    ///      the old lender. An offer's creator always has a vault, so this is
    ///      only ever a wallet the offer's token was sent to.
    function _paysWalletWithoutVault(
        LibVaipakam.Storage storage s,
        bool borrowerOffer,
        LibVaipakam.AssetType lent,
        uint256 refinanceTargetLoanId,
        address holder
    ) private view returns (bool) {
        return borrowerOffer && lent == LibVaipakam.AssetType.ERC20 && refinanceTargetLoanId == 0
            && s.userVaipakamVaults[holder] == address(0);
    }

    /// @dev The opening rule's refusal for a loan between `a` and `b` (0 =
    ///      skip): the closing state first, then the parties' Terms. A failed
    ///      read refuses as the Terms refusal, never as an all-clear.
    function _opening(address a, address b) private view returns (OriginationRefusal) {
        (bool ok, bytes memory ret) =
            address(this).staticcall(abi.encodeWithSelector(LegalFacet.openingBlocker.selector, a, b));
        if (!ok) return OriginationRefusal.TermsNotAccepted;
        (uint64 closingSince, address wallet,) = abi.decode(ret, (uint64, address, uint32));
        if (closingSince != 0) return OriginationRefusal.NetworkClosing;
        if (wallet != address(0)) return OriginationRefusal.TermsNotAccepted;
        return OriginationRefusal.None;
    }

    /// @dev The refusal of the rule for the loan's assets, asked of the host
    ///      loan creation asks. A price that cannot be trusted now refuses as
    ///      the changed-asset refusal, never as an all-clear.
    function _assetsRefusal(LibOpeningAssets.Opening memory o) private view returns (OriginationRefusal) {
        try CadenceAdmissionFacet(address(this)).requireOpeningAssets(o) {
            return OriginationRefusal.None;
        } catch (bytes memory reason) {
            return bytes4(reason) == IVaipakamErrors.AssetPaused.selector
                ? OriginationRefusal.LoanAssetPaused
                : OriginationRefusal.AssetsNotAsAgreed;
        }
    }

    /// @dev The cadence figures of stored offer `o` for a loan funding
    ///      `principal` (#3851: the rule takes figures, not an offer id).
    function _cadenceTerms(LibVaipakam.Offer storage o, uint256 principal)
        private
        view
        returns (LibCarried.CadenceTerms memory)
    {
        // #4734 — a due-by request's cadence is admitted on the term a fill
        // takes now; where none can be taken the caller's preview reports
        // that first, and the stored term stands in.
        (uint256 termDays, bool ok) = LibDueBy.tryTerm(o.durationDays, o.dueBy);
        return LibCarried.CadenceTerms({
            lendingAsset: o.lendingAsset,
            assetType: o.assetType,
            collateralAsset: LibLoanCollateral.asset(o),
            collateralAssetType: LibLoanCollateral.assetType(o),
            durationDays: ok ? termDays : o.durationDays,
            cadence: o.periodicInterestCadence,
            principal: principal
        });
    }

    /// @dev #4164 — whether the exposure limit admits a loan from `offerId`
    ///      pledging `amount` of `asset`: asked of the concentration host by
    ///      the rule loan opening applies. A pledge that is not ERC-20 is not
    ///      counted and asks nothing. #4399 — a refusal for a short pledged
    ///      total is reported as its own member.
    function _exposureRefusal(
        uint256 offerId,
        LibVaipakam.AssetType assetType,
        address lendingAsset,
        address asset,
        uint256 amount
    ) private view returns (OriginationRefusal) {
        if (assetType != LibVaipakam.AssetType.ERC20 || amount == 0) return OriginationRefusal.None;
        (bool admitted,, bool short) =
            CollateralConcentrationFacet(address(this)).previewOpeningExposure(offerId, lendingAsset, asset, amount);
        if (admitted) return OriginationRefusal.None;
        return short ? OriginationRefusal.PledgeRecordShort : OriginationRefusal.ExposureLimitReached;
    }

    /// @dev PRC-663 — what the lending limit would refuse of a loan opened
    ///      from `offerId` with `principal` of `lendingAsset`. Asked for a
    ///      priced pair only, as loan opening asks it.
    function _lendingRefusal(
        uint256 offerId,
        LibVaipakam.AssetType assetType,
        address lendingAsset,
        address asset,
        uint256 principal
    ) private view returns (OriginationRefusal) {
        if (assetType != LibVaipakam.AssetType.ERC20 || principal == 0) return OriginationRefusal.None;
        OracleFacet oracle = OracleFacet(address(this));
        if (!LibInitRiskGate.applies(oracle.checkLiquidity(lendingAsset), oracle.checkLiquidity(asset))) {
            return OriginationRefusal.None;
        }
        (bool admitted,) =
            CollateralConcentrationFacet(address(this)).previewLendingRoom(offerId, lendingAsset, principal);
        return admitted ? OriginationRefusal.None : OriginationRefusal.LendingLimitReached;
    }

    /// @dev Whether the price-move guards on `offerId` and `otherOfferId`
    ///      (0 = none) let a fill through now; asked only when one of them
    ///      carries a guard, as loan creation asks.
    function _guardsClear(LibVaipakam.Storage storage s, uint256 offerId, uint256 otherOfferId)
        private
        view
        returns (bool)
    {
        if (s.offerPriceGuard[offerId].maxMoveBps == 0 && s.offerPriceGuard[otherOfferId].maxMoveBps == 0) return true;
        try OfferPriceGuardFacet(address(this)).requireOfferPriceGuardsClear(offerId, otherOfferId) {
            return true;
        } catch {
            return false;
        }
    }

    /// @dev #3744 — the screens on the holder of `offerId`'s token, which
    ///      owns the loan side the offer creates, where it is not the creator
    ///      (the creator is screened as a party).
    function _holderRefusal(LibVaipakam.Storage storage s, uint256 offerId) private view returns (OriginationRefusal) {
        address holder = LibOfferRefund.holder(s.offers[offerId]);
        if (holder == s.offers[offerId].creator) return OriginationRefusal.None;
        if (LibVaipakam.openingScreenFlags(holder)) return OriginationRefusal.OfferHolderFlagged;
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
     *         or a mandate. A platform-run owner (an aggregator adapter) is
     *         refused switching it off. Allowed with
     *         or without a live intent and while fills are open; it applies
     *         to later fills only. Cancelling the intent switches it back on
     *         (`LenderIntentFacet.cancelLenderIntent` deletes the switch and
     *         emits {IntentCalmCheckSet} with `on` = true when it was off), so
     *         a new intent in the slot starts with the check on.
     */
    function setIntentCalmCheck(address lendingAsset, address collateralAsset, uint8 slot, bool on) external {
        LibBasketSlot.requirePairKey(collateralAsset);
        if (slot >= LibVaipakam.MAX_INTENT_SLOTS) revert IntentSlotOutOfRange(slot);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (!on && (s.isAggregatorAdapter[msg.sender])) {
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
     *         aggregator adapters) and a borrower's own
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
