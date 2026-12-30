// src/facets/CadenceAdmissionFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibCarried} from "../libraries/LibCarried.sol";
import {LibOpeningAssets} from "../libraries/LibOpeningAssets.sol";
import {LibCadenceAdmission} from "../libraries/LibCadenceAdmission.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibNumeraireValueRead} from "../libraries/LibNumeraireValueRead.sol";

/**
 * @title  CadenceAdmissionFacet
 * @author Vaipakam Developer Team
 * @notice The one runtime host of the periodic-interest cadence rule
 *         ({LibCadenceAdmission}, #3009 / #3025): whether an offer or a loan
 *         opened now may carry the offer's cadence. Offer creation and offer
 *         mutation self-call {requireCadenceAdmitted}; loan creation, the
 *         accept preview and the origination preview self-call
 *         {requireOriginationCadenceAdmitted}; {previewCadenceAdmission} collects
 *         each cadence's refusal through {requireCadenceAdmitted}.
 *         Beside it, the one runtime host of the rule for the assets a new
 *         loan stands on ({requireOpeningAssets}).
 * @dev    Moved off `OfferPreviewFacet` (#4475) as a pure move, selectors and
 *         refusals unchanged, when the borrower's stamp bound left that facet
 *         over EIP-170. **These two entries are NOT on OfferPreviewFacet any
 *         more**, and neither is {previewCadenceAdmission}, which #4734 moved
 *         here beside the rule it reports (selector unchanged). A caller refreshed onto a Diamond that does not route them
 *         reverts `FunctionDoesNotExist` on every offer post, amount change or
 *         loan creation (a hard revert, never an unchecked cadence). View only;
 *         holds nothing.
 */
contract CadenceAdmissionFacet {
    /**
     * @notice Reverts with the refusal offer creation raises for a cadence on
     *         these terms, or returns when it is admitted. The rule is
     *         {LibCadenceAdmission}'s, the one creation and offer mutation
     *         enforce; this entry also lets {previewCadenceAdmission}
     *         collect each refusal's exact revert data.
     * @param terms The offer's cadence terms.
     */
    function requireCadenceAdmitted(LibCadenceAdmission.Terms calldata terms) external view {
        LibCadenceAdmission.enforce(terms);
    }

    /**
     * @notice #3025 — reverts with the rule's refusal when a loan opened now
     *         on these terms may not carry the offer's cadence; returns when
     *         it may. Loan creation calls it for every origination from an
     *         offer, and the origination preview
     *         (`OfferPriceGuardFacet.previewOriginationRefusal`) calls it to
     *         report the same refusal before anyone signs.
     * @dev Diamond-only (#3851): it takes figures carried from the offer
     *      value, which may not be stored. The terms are the offer's own,
     *      the funded principal and both legs' liquidity read now, against
     *      the live switch and threshold. A lender-sale vehicle is exempt
     *      from the rule; its callers do not ask.
     * @param f The offer's cadence figures and the principal the loan funds
     *          (the borrower offer's on a match).
     */
    function requireOriginationCadenceAdmitted(LibCarried.CadenceTerms calldata f) external view {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        LibCadenceAdmission.enforce(LibCadenceAdmission.originationTermsFromFigures(f));
    }

    /**
     * @notice The rule for the assets a new loan stands on, beside the rule
     *         for its cadence: reverts `AssetPaused(asset)` when one of them
     *         is paused and `AssetLiquidityNotAsAgreed(asset, standing)` when
     *         one is not what a maker agreed to ({LibOpeningAssets}). A
     *         price that cannot be trusted now refuses with its own error.
     *         For a lender-sale vehicle, which opens no loan, it only reads.
     * @dev Diamond-only: the agreed standings are carried from the offer
     *      value, which may not be stored. Loan creation self-calls it once
     *      per loan and records what it returns; the origination previews
     *      self-call it to report the same refusal.
     * @param o The loan's assets and what its makers agreed to.
     * @return lending    The lent asset's standing now.
     * @return collateral The collateral's; Illiquid where the opening names
     *                    none (a rental, a basket).
     */
    function requireOpeningAssets(LibOpeningAssets.Opening calldata o)
        external
        view
        returns (LibVaipakam.LiquidityStatus lending, LibVaipakam.LiquidityStatus collateral)
    {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        return LibOpeningAssets.check(o);
    }

    // ─── #3009 — periodic-interest cadence admission ─────────────────────

    /// @notice One cadence's admission verdict.
    /// @param cadence  The cadence.
    /// @param admitted Offer creation admits the cadence on these terms.
    /// @param refusal  When not admitted, the exact revert data creation
    ///                 raises (`PeriodicInterestDisabled`,
    ///                 `CadenceNotAllowedForIlliquid` or `CadenceNotAllowed`),
    ///                 decodable with the Diamond ABI. Empty with `admitted`
    ///                 false means the rule could not be evaluated (the check
    ///                 reverted without data), which is not an admission.
    struct CadenceAdmission {
        LibVaipakam.PeriodicInterestCadence cadence;
        bool admitted;
        bytes refusal;
    }

    /// @notice What the cadence rule reads for a set of offer terms, and its
    ///         verdict for every cadence.
    /// @param periodicInterestEnabled The protocol switch. While off only
    ///                                `None` is admitted.
    /// @param principalLiquidity      The lending asset's class, as creation
    ///                                records it.
    /// @param collateralLiquidity     The collateral's class, as creation
    ///                                records it (Illiquid for a rental, which
    ///                                carries no collateral leg).
    /// @param bothLegsQualify         Both legs liquid AND ERC-20, which
    ///                                periodic interest needs.
    /// @param annualFloorApplies      The loan is longer than 365 days, the
    ///                                switch is on and both legs qualify, so
    ///                                `None` is refused and at least `Annual`
    ///                                is required.
    /// @param principalNumeraire      The principal's value the threshold is
    ///                                compared with (1e18 numeraire units,
    ///                                rounded down; 0 when it cannot be
    ///                                valued, which reads as below the
    ///                                threshold).
    /// @param threshold               The finer-cadence threshold in effect.
    /// @param cadences                One verdict per cadence, `None` first.
    struct CadenceAdmissionPreview {
        bool periodicInterestEnabled;
        LibVaipakam.LiquidityStatus principalLiquidity;
        LibVaipakam.LiquidityStatus collateralLiquidity;
        bool bothLegsQualify;
        bool annualFloorApplies;
        uint256 principalNumeraire;
        uint256 threshold;
        CadenceAdmission[] cadences;
    }

    /**
     * @notice The periodic-interest cadences an offer on these terms may
     *         carry, with the reason for each one it may not, so a create form
     *         offers only what creation will accept and says why the rest are
     *         closed.
     * @dev Liquidity is classified live, exactly as creation classifies it,
     *      so the answer can change with the oracle, the switch or the
     *      threshold before the offer is sent. It covers the cadence rule
     *      only: an offer refused for another reason (its duration, its
     *      amounts) is refused by creation whatever this says. A lender-sale
     *      vehicle is created by the protocol and is exempt from the rule, so
     *      this does not describe one.
     * @param lendingAsset        The principal asset.
     * @param amount              The offer's `amount` (the lower bound under a
     *                            range), which the threshold rows value.
     * @param assetType           The lending asset's type.
     * @param collateralAsset     The collateral asset.
     * @param collateralAssetType The collateral asset's type.
     * @param durationDays        The loan duration in days.
     */
    function previewCadenceAdmission(
        address lendingAsset,
        uint256 amount,
        LibVaipakam.AssetType assetType,
        address collateralAsset,
        LibVaipakam.AssetType collateralAssetType,
        uint256 durationDays
    ) external view returns (CadenceAdmissionPreview memory preview) {
        LibCadenceAdmission.Terms memory terms;
        terms.lendingAsset = lendingAsset;
        terms.amount = amount;
        terms.durationDays = durationDays;
        terms.assetType = assetType;
        terms.collateralAssetType = collateralAssetType;
        (terms.principalLiquidity, terms.collateralLiquidity) =
            LibCadenceAdmission.legLiquidity(lendingAsset, assetType, collateralAsset, true);

        preview.periodicInterestEnabled = LibVaipakam.storageSlot().protocolCfg.periodicInterestEnabled;
        preview.principalLiquidity = terms.principalLiquidity;
        preview.collateralLiquidity = terms.collateralLiquidity;
        preview.bothLegsQualify = LibCadenceAdmission.bothLiquid(terms);
        preview.annualFloorApplies = LibCadenceAdmission.annualFloorApplies(terms);
        preview.principalNumeraire = LibNumeraireValueRead.valueOrZero(lendingAsset, amount);
        preview.threshold = LibCadenceAdmission.threshold();

        uint256 count = uint256(type(LibVaipakam.PeriodicInterestCadence).max) + 1;
        preview.cadences = new CadenceAdmission[](count);
        for (uint256 i; i < count; ++i) {
            terms.cadence = LibVaipakam.PeriodicInterestCadence(i);
            preview.cadences[i].cadence = terms.cadence;
            try this.requireCadenceAdmitted(terms) {
                preview.cadences[i].admitted = true;
            } catch (bytes memory reason) {
                preview.cadences[i].refusal = reason;
            }
        }
    }
}
