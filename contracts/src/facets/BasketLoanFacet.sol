// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibBasketStage} from "../libraries/LibBasketStage.sol";
import {LibBasketValue} from "../libraries/LibBasketValue.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibCarried} from "../libraries/LibCarried.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {BasketFacet} from "./BasketFacet.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";
import {NumeraireValueFacet} from "./NumeraireValueFacet.sol";
import {LibCompliance} from "../libraries/LibCompliance.sol";
import {CadenceAdmissionFacet} from "./CadenceAdmissionFacet.sol";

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
        LibVaipakam.Offer storage offer = s.offers[offerId];
        LibVaipakam.Loan storage loan = s.loans[loanId];

        LibVaipakam.BasketLeg[] memory legs = _compose(offer, LibBasketStage.take(offerId));
        address lendingAsset = loan.principalAsset;
        _admit(legs, lendingAsset);
        uint16[] memory minLines = new uint16[](legs.length);
        for (uint256 i; i < legs.length; ++i) {
            legs[i].openingCapBps = LibBasketValue.openingCapBps(legs[i].asset, legs[i].lenderCapBps);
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
        // Each leg's tier and liquidation line, recorded once; a line below
        // the borrower's bound for that leg refuses the opening (#4475).
        LibBasketValue.stampLegs(loanId, minLines);
        LibEncumbrance.createBasketCollateralLien(loanId);
        _admitCadence(loan, legs);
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
        LibVaipakam.BasketLeg[] memory legs = _compose(offer, LibBasketStage.peek(offerId));
        if (offer.offerType == LibVaipakam.OfferType.Lender) {
            for (uint256 i; i < legs.length; ++i) {
                LibFacet.crossFacetCall(
                    abi.encodeWithSelector(
                        VaultFactoryFacet.vaultDepositERC20.selector, borrower, legs[i].asset, legs[i].amount
                    ),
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
        LibVaipakam.BasketLeg[] memory asPosted = new LibVaipakam.BasketLeg[](legs.length);
        for (uint256 i; i < legs.length; ++i) {
            asPosted[i] = LibVaipakam.BasketLeg(legs[i].asset, legs[i].amount, 0, 0, 0);
        }
        BasketFacet(address(this)).requireBasketLegsAdmitted(asPosted, lendingAsset, false);
    }

    /// @dev The loan's cadence admitted for every leg by the one cadence rule.
    function _admitCadence(LibVaipakam.Loan storage loan, LibVaipakam.BasketLeg[] memory legs) private view {
        for (uint256 i; i < legs.length; ++i) {
            CadenceAdmissionFacet(address(this)).requireOriginationCadenceAdmitted(
                LibCarried.CadenceTerms({
                    lendingAsset: loan.principalAsset,
                    assetType: loan.assetType,
                    collateralAsset: legs[i].asset,
                    collateralAssetType: LibVaipakam.AssetType.ERC20,
                    durationDays: loan.durationDays,
                    cadence: loan.periodicInterestCadence,
                    principal: loan.principal
                })
            );
        }
    }
}
