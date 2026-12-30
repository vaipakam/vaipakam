// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLoanFees} from "../libraries/LibLoanFees.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibBasketStage} from "../libraries/LibBasketStage.sol";
import {LibBasketValue} from "../libraries/LibBasketValue.sol";
import {LibBasketSaleTerms} from "../libraries/LibBasketSaleTerms.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibCarried} from "../libraries/LibCarried.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {BasketFacet} from "./BasketFacet.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";
import {SaleExitVerdictFacet} from "./SaleExitVerdictFacet.sol";
import {NumeraireValueFacet} from "./NumeraireValueFacet.sol";
import {LibCompliance} from "../libraries/LibCompliance.sol";
import {LibBasketCadence} from "../libraries/LibBasketCadence.sol";
import {LibRevert} from "../libraries/LibRevert.sol";
import {LibRiskAccess} from "../libraries/LibRiskAccess.sol";
import {LibOfferRefund} from "../libraries/LibOfferRefund.sol";
import {LibBasketAcceptTerms} from "../libraries/LibBasketAcceptTerms.sol";
import {LibPriceRead} from "../libraries/LibPriceRead.sol";

/**
 * @title  BasketLoanFacet
 * @author Vaipakam Developer Team
 * @notice Opens a basket loan's collateral (#4537): the one step
 *         {LoanFacet.initiateLoan} takes in place of a single collateral's,
 *         when the offer it opens holds a basket. Loan creation stays the one
 *         opening rule; only the collateral is opened here.
 * @dev    One entry, callable only by the Diamond itself. In order:
 *         1. the basket the loan opens with, from the offer's own leg record
 *            and the acceptor's side staged by the basket entry
 *            ({LibBasketStage}): a borrower's offer fixes the assets and
 *            amounts and the lender states a cap per leg (0 = the tier's cap
 *            alone, allowed only here); a lender's offer names the assets and
 *            a cap per asset, and the borrower posts any two or all three of
 *            them, each named, with an amount above zero;
 *         2. every leg admitted as at posting (the switch, the shape, pause,
 *            position token, a guard price, liquidity), so the switch is
 *            asked at fill as well as at create;
 *         3. each leg's opening cap ({LibBasketValue.openingCapBps}: the lower
 *            of the lender's cap and the tier's);
 *         4. the one opening rule ({LibBasketValue.basketOpeningVerdict}),
 *            before anything is recorded or liened: each leg's exposure room
 *            counted as new, the weakest-leg borrowing power and the opening
 *            health factor, refusing with the verdict's own error;
 *         5. the leg record written (its one writer, {LibLoanCollateral.openBasket});
 *         6. each leg's tier and liquidation line stamped
 *            ({LibBasketValue.stampLegs}), refusing a line below the
 *            borrower's bound for that leg (#4475: the borrower's offer's, or
 *            the borrower's acceptance of a lender's offer);
 *         7. the one lien over every leg
 *            ({LibEncumbrance.createBasketCollateralLien}, which reads the
 *            record just written);
 *         8. the cadence per leg, through the one cadence rule.
 *         Nothing a single collateral's opening checks is skipped: each is
 *         done here per leg or for the whole basket.
 *
 *         **Refreshed together with LoanFacet, LoanOpenRecordFacet and the
 *         basket entries**: a LoanFacet that opens a basket on a Diamond
 *         without this host reverts `FunctionDoesNotExist`.
 */
contract BasketLoanFacet is IVaipakamErrors {
    /// @notice Loan `loanId` opened with this basket as its collateral: each
    ///         leg's asset, the amount pledged from the borrower's vault, the
    ///         cap that governs it (the lower of the lender's cap and the
    ///         tier's) and the lender's own cap (0 = the tier's cap alone).
    ///         Emitted beside `LoanInitiated`, whose collateral amount reads
    ///         0 for a basket: this event is the loan's collateral statement.
    /// @custom:event-category state-change/loan-mutation
    event BasketLegsOpened(
        uint256 indexed loanId,
        address[] assets,
        uint256[] amounts,
        uint16[] openingCapsBps,
        uint16[] lenderCapsBps
    );

    /// @notice The acceptor's side does not fit the offer's basket: a leg
    ///         the lender did not name, a different asset or order than the
    ///         borrower's offer, or a count the offer does not allow.
    error BasketLegNotOffered(address asset);

    /// @notice A lender's cap is above 100%, or zero where only a lender
    ///         accepting a borrower's offer may leave it to the tier.
    error BasketLegCapInvalid(address asset, uint16 capBps);

    /// @notice #4475: a lender's leg carries a line bound. The bound is the
    ///         borrower's alone: on a borrower's offer it is the offer's, and
    ///         the accepting lender restates each leg with 0.
    error BasketLegBoundMisplaced(address asset, uint16 minLineBps);

    /// @notice Offer `offerId` is not a stored basket offer.
    error NotABasketOffer(uint256 offerId);

    /// @notice What a basket accept would meet ({previewBasketAccept}).
    /// @param assets        Each leg's asset, in the order the loan opens them.
    /// @param holderBlock   Per leg, the risk-access block of the offer's
    ///                      holder for the lending asset with that leg.
    /// @param acceptorBlock Per leg, the acceptor's block for the same pair.
    /// @param powerValue    The basket's borrowing power (1e18), 0 on an
    ///                      admission refusal.
    /// @param healthFactor  The opening health factor (1e18), 0 on an
    ///                      admission refusal.
    /// @param refusal       The admission's or the opening verdict's refusal,
    ///                      ABI-encoded as the accept raises it (empty = none).
    struct BasketAcceptPreview {
        address[] assets;
        uint8[] holderBlock;
        uint8[] acceptorBlock;
        uint256 powerValue;
        uint256 healthFactor;
        bytes refusal;
    }

    uint16 private constant MAX_CAP_BPS = 10_000;

    /**
     * @notice Open loan `loanId`'s basket collateral from offer `offerId`.
     * @param loanId  The loan {LoanFacet.initiateLoan} is writing.
     * @param offerId The basket offer it fills.
     * @return healthFactor The basket's opening health factor (1e18).
     */
    function openBasketCollateral(uint256 loanId, uint256 offerId) external returns (uint256 healthFactor) {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // The buyer of a listed position opens nothing: the loan it buys holds
        // the basket. The signed legs, checked against that loan before any
        // value moved ({takeBasketCollateralIn}), are used up here.
        if (s.saleOfferToLoanId[offerId] != 0) {
            LibBasketStage.take(offerId);
            return 0;
        }
        LibVaipakam.Offer storage offer = s.offers[offerId];
        LibVaipakam.Loan storage loan = s.loans[loanId];

        LibVaipakam.BasketLeg[] memory legs = _compose(offer, LibBasketStage.take(offerId));
        address lendingAsset = loan.principalAsset;
        _admit(legs, lendingAsset);
        uint16[] memory minLines = new uint16[](legs.length);
        for (uint256 i; i < legs.length; ++i) {
            legs[i].openingCapBps = LibBasketValue.openingCapBps(legs[i].asset, lendingAsset, legs[i].lenderCapBps);
            minLines[i] = legs[i].minLineBps;
        }
        // The one opening rule (A2), BEFORE anything is recorded or liened:
        // each leg's amount against its asset's exposure limit counted as
        // new (PRC-540), the weakest-leg borrowing power and the opening
        // health factor. A refusal reverts with the verdict's own error.
        bytes memory refusal;
        (, healthFactor, refusal) = LibBasketValue.basketOpeningVerdict(legs, lendingAsset, loan.principal);
        if (refusal.length != 0) {
            assembly ("memory-safe") {
                revert(add(refusal, 0x20), mload(refusal))
            }
        }
        LibLoanCollateral.openBasket(loan, legs, lendingAsset);
        for (uint256 i; i < legs.length; ++i) {
            LibLoanFees.limitByLeg(loan, legs[i].asset);
        }
        // Each leg's tier and liquidation line, recorded once; a line below
        // the borrower's bound for that leg refuses the opening (#4475).
        LibBasketValue.stampLegs(loanId, minLines);
        LibEncumbrance.createBasketCollateralLien(loanId);
        LibRevert.bubble(
            LibBasketCadence.refusal(
                LibCarried.CadenceTerms({
                    lendingAsset: loan.principalAsset,
                    assetType: loan.assetType,
                    collateralAsset: address(0), // set per leg
                    collateralAssetType: LibVaipakam.AssetType.ERC20,
                    durationDays: loan.durationDays,
                    cadence: loan.periodicInterestCadence,
                    principal: loan.principal
                }),
                legs
            )
        );
    }

    /**
     * @notice Bring a basket's legs under the loan about to open from offer
     *         `offerId`: for a lender's offer, pull each leg the borrower
     *         signed from its wallet into its own vault; for a borrower's
     *         offer, release the offer's lien on its legs (already in the
     *         borrower's vault since posting), so the loan's lien takes them.
     * @dev    Callable only by the Diamond itself: the accept self-calls it
     *         in place of a single collateral's pull and release, before
     *         loan creation. The acceptor's legs are read as staged (left for
     *         {openBasketCollateral}) and checked against the offer's record
     *         first, so nothing is pulled for a leg the offer does not allow.
     * @param offerId  The basket offer being accepted.
     * @param borrower The borrower whose vault holds the legs.
     */
    function takeBasketCollateralIn(uint256 offerId, address borrower) external {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.Offer storage offer = LibVaipakam.storageSlot().offers[offerId];
        uint256 soldLoanId = LibVaipakam.storageSlot().saleOfferToLoanId[offerId];
        if (soldLoanId != 0) {
            // A sale listing: no collateral moves. The loan's legs, live, must
            // be the ones the buyer signed, each asset not paused.
            LibVaipakam.Loan storage sold = LibVaipakam.storageSlot().loans[soldLoanId];
            LibBasketSaleTerms.requireSigned(sold, LibBasketStage.peek(offerId));
            LibFacet.requireLoanAssetsNotPaused(sold);
            return;
        }
        LibVaipakam.BasketLeg[] memory legs = _compose(offer, LibBasketStage.peek(offerId));
        if (offer.offerType == LibVaipakam.OfferType.Lender) {
            for (uint256 i; i < legs.length; ++i) {
                LibFacet.crossFacetCall(
                    abi.encodeCall(VaultFactoryFacet.vaultDepositERC20, (borrower, legs[i].asset, legs[i].amount)),
                    VaultDepositFailed.selector
                );
            }
        } else {
            LibEncumbrance.releaseOfferBasket(offerId);
        }
    }

    /**
     * @notice The transaction value of a basket fill of offer `offerId` (the
     *         figure the accept's identity checks compare): the principal
     *         `lendingAmount` plus every leg the basket entry staged, each
     *         valued by the one numeraire rule (an illiquid leg is worth 0).
     * @dev    Callable only by the Diamond itself, during a basket accept
     *         (the legs are read as staged; none staged refuses). The legs
     *         are checked against the offer's record and admitted first.
     * @param offerId       The basket offer being accepted.
     * @param lendingAmount The loan's principal.
     * @return value        The value in the numeraire, 1e18.
     */
    function basketTransactionValue(uint256 offerId, uint256 lendingAmount) external view returns (uint256 value) {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.Offer storage offer = LibVaipakam.storageSlot().offers[offerId];
        // A sale listing is worth the position bought: the loan's own figure.
        uint256 soldLoanId = LibVaipakam.storageSlot().saleOfferToLoanId[offerId];
        if (soldLoanId != 0) return NumeraireValueFacet(address(this)).getLiquidLoanValue(soldLoanId);
        // The legs are checked against the offer and admitted before any of
        // them is priced, so a leg the offer does not allow (or a switch
        // turned off) is refused by name, never as a missing price.
        LibVaipakam.BasketLeg[] memory legs = _compose(offer, LibBasketStage.peek(offerId));
        _admit(legs, offer.lendingAsset);
        value = LibCompliance.offerValueNumeraire(
            address(this),
            offer.assetType,
            offer.lendingAsset,
            offer.prepayAsset,
            lendingAmount,
            offer.durationDays,
            legs[0].asset,
            legs[0].amount
        );
        for (uint256 i = 1; i < legs.length; ++i) {
            value += NumeraireValueFacet(address(this)).getLiquidNumeraireValue(legs[i].asset, legs[i].amount);
        }
    }

    /**
     * @notice The collateral assets a basket fill of offer `offerId` opens
     *         with, in leg order: the offer's legs composed with the legs the
     *         basket entry staged (none staged refuses). Loan creation asks it
     *         before the collateral opens, to gate each party's risk access
     *         once per leg (#4537), so the gate reads the very legs the
     *         opening will record.
     * @dev    Callable only by the Diamond itself, during a basket fill.
     * @param offerId The basket offer being filled.
     * @return assets Each leg's asset.
     */
    function basketLegAssets(uint256 offerId) external view returns (address[] memory assets) {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.BasketLeg[] memory legs =
            _compose(LibVaipakam.storageSlot().offers[offerId], LibBasketStage.peek(offerId));
        assets = new address[](legs.length);
        for (uint256 i; i < legs.length; ++i) {
            assets[i] = legs[i].asset;
        }
    }

    /**
     * @notice What a basket accept of stored offer `offerId` by `acceptor`
     *         with the legs `legs` would meet, in one read: each leg's
     *         risk-access block for the offer's holder and for the acceptor,
     *         and the basket's opening verdict. Built for the app, so a leg a
     *         party may not enter shows before signing, not as a refused
     *         transaction.
     * @dev    The same code as the accept, so the two cannot drift: the legs
     *         are the offer's record composed with `legs` by the accept's own
     *         rule ({_compose}, which refuses a leg the offer does not allow
     *         by name, as the accept does); each pair is the lending asset
     *         with one leg, read against the same live tier and standing
     *         consent the accept's gate reads (every block 0 while the gate is
     *         off); the admission and the opening verdict are the ones the
     *         opening runs, with each leg's opening cap as the opening sets
     *         it. An admission refusal (switch off, a leg not priced, the
     *         basket's shape) is returned in `refusal` in place of the
     *         verdict, with power and health factor 0; an admission read short
     *         of gas reverts by name instead (PRC-041). When the verdict is
     *         clear, each leg's line bound is checked as the opening stamps
     *         it, and the first leg below its bound is returned in `refusal`
     *         as `BasketLegLineBelowBound`, with the verdict's power and
     *         health factor kept; then the loan's periodic-interest cadence
     *         is asked for each leg, as the opening asks it last, and its
     *         refusal is returned the same way. The principal is the
     *         one a direct accept opens at (a lender's `amountMax`, a
     *         borrower's `amount`). Not checked here: the acceptor's
     *         signature and nonce, the offer being open, funding, and the
     *         illiquid acknowledgement (no illiquid leg is admitted).
     *         A listing of an open basket loan's position is previewed against
     *         that loan instead ({_previewSale}).
     *         Block codes: 0 = clear or gate off, 1 = tier too low,
     *         2 = illiquid pair needs a standing consent, 3 = strict-mode
     *         mid-tier pair needs a fresh acknowledgement.
     * @param offerId  The stored basket offer.
     * @param acceptor The party who would accept.
     * @param legs     The legs the accept would carry, as signed.
     * @return p The per-leg blocks and the opening verdict.
     */
    function previewBasketAccept(
        uint256 offerId,
        address acceptor,
        LibBasketAcceptTerms.CollateralLeg[] calldata legs
    ) external view returns (BasketAcceptPreview memory p) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage offer = s.offers[offerId];
        if (!LibLoanCollateral.isBasket(offer)) revert NotABasketOffer(offerId);
        if (s.saleOfferToLoanId[offerId] != 0) {
            return _previewSale(s.saleOfferToLoanId[offerId], acceptor, LibBasketAcceptTerms.toLegs(legs));
        }
        LibVaipakam.BasketLeg[] memory composed = _compose(offer, LibBasketAcceptTerms.toLegs(legs));
        uint256 n = composed.length;
        p.assets = new address[](n);
        p.holderBlock = new uint8[](n);
        p.acceptorBlock = new uint8[](n);
        bool gated = LibVaipakam.cfgRiskAccessGateEnabled();
        LibRiskAccess.PairId memory pair = LibRiskAccess.PairId({
            lendAsset: offer.lendingAsset,
            lendType: offer.assetType,
            lendTokenId: offer.tokenId,
            collAsset: address(0),
            collType: LibVaipakam.AssetType.ERC20,
            collTokenId: 0,
            prepayAsset: offer.prepayAsset
        });
        address holder = LibOfferRefund.holder(offer);
        for (uint256 i; i < n; ++i) {
            p.assets[i] = composed[i].asset;
            if (gated) {
                pair.collAsset = composed[i].asset;
                p.holderBlock[i] = LibRiskAccess.previewActorBlock(s, holder, pair);
                p.acceptorBlock[i] = LibRiskAccess.previewActorBlock(s, acceptor, pair);
            }
        }
        // A read short of gas reverts by name (PRC-041), never reads as an
        // admission refusal.
        (bool admitted, bytes memory r) = LibPriceRead.trySelfRead(
            abi.encodeCall(BasketFacet.requireBasketLegsAdmitted, (_asPosted(composed), offer.lendingAsset, false))
        );
        if (!admitted) {
            p.refusal = r;
            return p;
        }
        for (uint256 i; i < n; ++i) {
            composed[i].openingCapBps =
                LibBasketValue.openingCapBps(composed[i].asset, offer.lendingAsset, composed[i].lenderCapBps);
        }
        uint256 principal = offer.offerType == LibVaipakam.OfferType.Lender ? offer.amountMax : offer.amount;
        (p.powerValue, p.healthFactor, p.refusal) =
            LibBasketValue.basketOpeningVerdict(composed, offer.lendingAsset, principal);
        if (p.refusal.length == 0) p.refusal = _lineBoundRefusal(composed, offer.lendingAsset);
        if (p.refusal.length == 0) {
            p.refusal = LibBasketCadence.refusal(LibBasketCadence.termsOf(offer, principal), composed);
        }
    }

    /// @dev The opening's per-leg line bound (BasketFacet.stampBasketLegs,
    ///      #4475, PRC-625): each leg's line is the one the stamp would
    ///      record, which must not be below the borrower's bound for it. The
    ///      first leg that fails, as the stamp would refuse it; empty if none.
    function _lineBoundRefusal(LibVaipakam.BasketLeg[] memory legs, address lendingAsset)
        private
        view
        returns (bytes memory)
    {
        for (uint256 i; i < legs.length; ++i) {
            (,, uint16 line) = BasketFacet(address(this)).basketLegOpeningCap(legs[i].asset, lendingAsset, 0);
            if (line < legs[i].minLineBps) {
                return abi.encodeWithSelector(
                    BasketFacet.BasketLegLineBelowBound.selector, legs[i].asset, line, legs[i].minLineBps
                );
            }
        }
        return "";
    }

    /// @dev {previewBasketAccept} for a listed position: the loan's live legs,
    ///      the buyer's block for each pair (the exiting seller is exempt), the
    ///      loan's borrowing power and health factor now, and in `refusal` a
    ///      paused asset or the position no longer fit for a new lender. A leg
    ///      that does not fit what the buyer would sign reverts by name, as a
    ///      leg an offer does not allow does.
    function _previewSale(uint256 loanId, address acceptor, LibVaipakam.BasketLeg[] memory signed)
        private
        view
        returns (BasketAcceptPreview memory p)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        LibBasketSaleTerms.requireSigned(loan, signed);
        LibVaipakam.BasketLeg[] memory held = LibLoanCollateral.basketLegs(loanId);
        uint256 n = held.length;
        p.assets = LibLoanCollateral.assets(loan);
        p.holderBlock = new uint8[](n);
        p.acceptorBlock = new uint8[](n);
        uint256[] memory amounts = new uint256[](n);
        bool gated = LibVaipakam.cfgRiskAccessGateEnabled();
        LibRiskAccess.PairId memory pair = LibRiskAccess.PairId({
            lendAsset: loan.principalAsset,
            lendType: loan.assetType,
            lendTokenId: loan.tokenId,
            collAsset: address(0),
            collType: LibVaipakam.AssetType.ERC20,
            collTokenId: 0,
            prepayAsset: loan.prepayAsset
        });
        for (uint256 i; i < n; ++i) {
            amounts[i] = held[i].amount;
            if (p.refusal.length == 0 && LibFacet.isAssetPaused(held[i].asset)) {
                p.refusal = abi.encodeWithSelector(IVaipakamErrors.AssetPaused.selector, held[i].asset);
            }
            if (gated) {
                pair.collAsset = held[i].asset;
                p.acceptorBlock[i] = LibRiskAccess.previewActorBlock(s, acceptor, pair);
            }
        }
        if (p.refusal.length != 0) return p;
        (bool ok, bytes memory r) =
            LibPriceRead.trySelfRead(abi.encodeCall(SaleExitVerdictFacet.requireSaleAdmission, (loanId)));
        if (!ok) {
            p.refusal = r;
            return p;
        }
        (p.powerValue,) = BasketFacet(address(this)).basketBorrowingPowerOf(loanId, amounts);
        (p.healthFactor,,) = IBasketHealth(address(this)).basketHealthFactor(loanId);
    }

    /// @dev The loan's legs from the offer's record and the acceptor's side.
    function _compose(LibVaipakam.Offer storage offer, LibVaipakam.BasketLeg[] memory side)
        private
        view
        returns (LibVaipakam.BasketLeg[] memory legs)
    {
        LibVaipakam.BasketLeg[] memory offered = LibLoanCollateral.legs(offer);
        if (offer.offerType == LibVaipakam.OfferType.Borrower) {
            // The borrower's assets and amounts, in their order, restated by
            // the accepting lender (what it signed); its cap per leg (0 = the
            // tier's cap alone). The line bound is the borrower's offer's;
            // the lender's restatement carries none.
            if (side.length != offered.length) revert LibLoanCollateral.BasketLegsInvalid();
            legs = new LibVaipakam.BasketLeg[](offered.length);
            for (uint256 i; i < offered.length; ++i) {
                address a = offered[i].asset;
                if (side[i].asset != a || side[i].amount != offered[i].amount) revert BasketLegNotOffered(side[i].asset);
                uint16 cap = side[i].lenderCapBps;
                if (cap > MAX_CAP_BPS) revert BasketLegCapInvalid(a, cap);
                if (side[i].minLineBps != 0) revert BasketLegBoundMisplaced(a, side[i].minLineBps);
                legs[i] = LibVaipakam.BasketLeg(a, offered[i].amount, 0, cap, offered[i].minLineBps);
            }
        } else {
            // Any two of the lender's named assets, or all three; each with
            // the borrower's amount and line bound and the lender's own cap.
            legs = new LibVaipakam.BasketLeg[](side.length);
            for (uint256 i; i < side.length; ++i) {
                address a = side[i].asset;
                uint16 cap = _namedCap(offered, a);
                if (side[i].amount == 0 || side[i].lenderCapBps != 0) revert BasketLegNotOffered(a);
                if (cap == 0 || cap > MAX_CAP_BPS) revert BasketLegCapInvalid(a, cap);
                legs[i] = LibVaipakam.BasketLeg(a, side[i].amount, 0, cap, side[i].minLineBps);
            }
        }
    }

    /// @dev The lender's cap for `asset`, refusing an asset it did not name.
    function _namedCap(LibVaipakam.BasketLeg[] memory offered, address asset) private pure returns (uint16) {
        for (uint256 j; j < offered.length; ++j) {
            if (offered[j].asset == asset) return offered[j].lenderCapBps;
        }
        revert BasketLegNotOffered(asset);
    }

    /// @dev Every leg admitted as at posting (shape, switch, pause, position
    ///      token, a guard price, liquidity), through the one admission host.
    function _admit(LibVaipakam.BasketLeg[] memory legs, address lendingAsset) private view {
        BasketFacet(address(this)).requireBasketLegsAdmitted(_asPosted(legs), lendingAsset, false);
    }

    /// @dev The legs as the admission reads them: asset and amount only.
    function _asPosted(LibVaipakam.BasketLeg[] memory legs)
        private
        pure
        returns (LibVaipakam.BasketLeg[] memory asPosted)
    {
        asPosted = new LibVaipakam.BasketLeg[](legs.length);
        for (uint256 i; i < legs.length; ++i) {
            asPosted[i] = LibVaipakam.BasketLeg(legs[i].asset, legs[i].amount, 0, 0, 0);
        }
    }
}
