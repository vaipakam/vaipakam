// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {CadenceAdmissionFacet} from "../../src/facets/CadenceAdmissionFacet.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";

/**
 * @title LibTestCadenceAdmissionCut
 * @notice #4475 — the cadence rule's host every hand-built test Diamond that
 *         posts an offer or opens a loan needs. Offer creation, offer
 *         mutation, loan creation and the accept preview reach
 *         `CadenceAdmissionFacet` by self-call (it moved off
 *         OfferPreviewFacet), so a Diamond without it reverts
 *         `FunctionDoesNotExist` there.
 */
library LibTestCadenceAdmissionCut {
    /// @notice CadenceAdmissionFacet's routed surface; mirrors
    ///         `DeployDiamond._getCadenceAdmissionSelectors`.
    function cadenceAdmissionSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](4);
        s[0] = CadenceAdmissionFacet.requireCadenceAdmitted.selector;
        s[1] = CadenceAdmissionFacet.requireOriginationCadenceAdmitted.selector;
        s[2] = CadenceAdmissionFacet.previewCadenceAdmission.selector;
        s[3] = CadenceAdmissionFacet.requireOpeningAssets.selector;
    }

    /// @notice `cuts` with the cadence host appended.
    function withCadenceHost(IDiamondCut.FacetCut[] memory cuts)
        internal
        returns (IDiamondCut.FacetCut[] memory out)
    {
        out = new IDiamondCut.FacetCut[](cuts.length + 1);
        for (uint256 i; i < cuts.length; ++i) out[i] = cuts[i];
        out[cuts.length] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(CadenceAdmissionFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: cadenceAdmissionSelectors()
        });
    }
}
