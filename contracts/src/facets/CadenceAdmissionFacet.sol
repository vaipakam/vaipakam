// src/facets/CadenceAdmissionFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibCarried} from "../libraries/LibCarried.sol";
import {LibCadenceAdmission} from "../libraries/LibCadenceAdmission.sol";

/**
 * @title  CadenceAdmissionFacet
 * @author Vaipakam Developer Team
 * @notice The one runtime host of the periodic-interest cadence rule
 *         ({LibCadenceAdmission}, #3009 / #3025): whether an offer or a loan
 *         opened now may carry the offer's cadence. Offer creation and offer
 *         mutation self-call {requireCadenceAdmitted}; loan creation, the
 *         accept preview and the origination preview self-call
 *         {requireOriginationCadenceAdmitted}; `OfferPreviewFacet.previewCadenceAdmission`
 *         collects each cadence's refusal through {requireCadenceAdmitted}.
 * @dev    Moved off `OfferPreviewFacet` (#4475) as a pure move, selectors and
 *         refusals unchanged, when the borrower's stamp bound left that facet
 *         over EIP-170. **These two entries are NOT on OfferPreviewFacet any
 *         more.** A caller refreshed onto a Diamond that does not route them
 *         reverts `FunctionDoesNotExist` on every offer post, amount change or
 *         loan creation (a hard revert, never an unchecked cadence). View only;
 *         holds nothing.
 */
contract CadenceAdmissionFacet {
    /**
     * @notice Reverts with the refusal offer creation raises for a cadence on
     *         these terms, or returns when it is admitted. The rule is
     *         {LibCadenceAdmission}'s, the one creation and offer mutation
     *         enforce; this entry also lets `OfferPreviewFacet.previewCadenceAdmission`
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
}
