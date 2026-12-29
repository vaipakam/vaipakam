// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {CollateralConcentrationFacet} from "../../src/facets/CollateralConcentrationFacet.sol";
import {CollateralLienFacet} from "../../src/facets/CollateralLienFacet.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";

/**
 * @title LibTestCollateralCut
 * @notice #3685 — two hosts every hand-built test Diamond that opens or
 *         changes a loan needs:
 *         - `CollateralConcentrationFacet`: loan creation, the match and
 *           accept previews and the offer book read the new-loan init-LTV
 *           cap from it by self-call;
 *         - `CollateralLienFacet`: every collateral lien change (release,
 *           decrement, increment, re-create) runs there by self-call, split
 *           off `EncumbranceMutateFacet`, and every lien opening states its
 *           loan to the vault there (#3379 B3 2c-3c).
 *         A Diamond that cuts a caller without them reverts
 *         `FunctionDoesNotExist` at that self-call.
 */
library LibTestCollateralCut {
    function concentrationSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](24);
        s[0] = CollateralConcentrationFacet.setConcentrationConfig.selector;
        s[1] = CollateralConcentrationFacet.setAssetConcentrationConfig.selector;
        s[2] = CollateralConcentrationFacet.getConcentrationConfig.selector;
        s[3] = CollateralConcentrationFacet.getAssetConcentrationThresholds.selector;
        s[4] = CollateralConcentrationFacet.getConcentration.selector;
        s[5] = CollateralConcentrationFacet.newLoanFigures.selector;
        s[6] = CollateralConcentrationFacet.loanConcentrationAtInit.selector;
        s[7] = CollateralConcentrationFacet.setExposureLimit.selector;
        s[8] = CollateralConcentrationFacet.getExposure.selector;
        s[9] = CollateralConcentrationFacet.previewNewExposure.selector;
        s[10] = CollateralConcentrationFacet.openingFigures.selector;
        s[11] = CollateralConcentrationFacet.requireExposureRoom.selector;
        s[12] = CollateralConcentrationFacet.previewOpeningExposure.selector;
        s[13] = CollateralConcentrationFacet.countPledged.selector;
        s[14] = CollateralConcentrationFacet.setPledgedAmount.selector;
        s[15] = CollateralConcentrationFacet.getPledgeRecord.selector;
        s[16] = CollateralConcentrationFacet.getOpeningStamp.selector;
        s[17] = CollateralConcentrationFacet.openingStampOutsideBound.selector; // #4475
        s[18] = CollateralConcentrationFacet.openingStampOutsideBoundOf.selector; // #4475
        s[19] = CollateralConcentrationFacet.requireHandoverAdmitted.selector; // #4164 / #4475
        s[20] = CollateralConcentrationFacet.requireOpeningStampInside.selector; // #4132 / #4475
        s[21] = CollateralConcentrationFacet.getLending.selector;
        s[22] = CollateralConcentrationFacet.previewLendingRoom.selector;
        s[23] = CollateralConcentrationFacet.requireLendingRoom.selector;
    }

    function lienSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](18);
        s[0] = CollateralLienFacet.releaseCollateralLien.selector;
        s[1] = CollateralLienFacet.decrementCollateralLien.selector;
        s[2] = CollateralLienFacet.incrementCollateralLien.selector;
        s[3] = CollateralLienFacet.recreateCollateralLien.selector;
        s[4] = CollateralLienFacet.rekeyCollateralLienOnRefinance.selector;
        s[5] = CollateralLienFacet.reserveFinalClaim.selector;
        s[6] = CollateralLienFacet.pledgeRecordStep.selector;
        s[7] = CollateralLienFacet.stateCollateralTerms.selector; // #3379 B3 2c-3c
        s[8] = CollateralLienFacet.decrementBasketLegLien.selector; // #4537 part B
        s[9] = CollateralLienFacet.consolidateBasketLegs.selector; // #4537 part B
        s[10] = CollateralLienFacet.incrementBasketLegLien.selector; // #4537 part B
        s[11] = CollateralLienFacet.getBasketLien.selector; // #4537 part B
        s[12] = CollateralLienFacet.setRentLien.selector;
        s[13] = CollateralLienFacet.getLoanReservations.selector;
        s[14] = CollateralLienFacet.moveBasketLeg.selector;
        s[15] = CollateralLienFacet.restateCollateralTerms.selector;
        s[16] = CollateralLienFacet.followLoan.selector;
        s[17] = CollateralLienFacet.moveCollateralLien.selector;
    }

    /// @notice `cuts` with both collateral hosts appended.
    function withCollateralHosts(IDiamondCut.FacetCut[] memory cuts)
        internal
        returns (IDiamondCut.FacetCut[] memory out)
    {
        out = new IDiamondCut.FacetCut[](cuts.length + 2);
        for (uint256 i; i < cuts.length; ++i) out[i] = cuts[i];
        out[cuts.length] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(CollateralConcentrationFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: concentrationSelectors()
        });
        out[cuts.length + 1] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(CollateralLienFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: lienSelectors()
        });
    }
}
