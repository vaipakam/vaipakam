// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {ConsolidationFacet} from "../../src/facets/ConsolidationFacet.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";

/**
 * @title  LibTestConsolidationCut
 * @notice Every step that closes a loan first moves each side to its present
 *         holder's vault through a self-call to {ConsolidationFacet}, so a
 *         test Diamond built from a hand-picked facet list must cut that facet
 *         too or the close reverts `FunctionDoesNotExist`. This is the one
 *         test copy of its selector list (HelperTest reads it) and the one way
 *         a hand-built Diamond adds it.
 */
library LibTestConsolidationCut {
    function selectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](8);
        s[0] = ConsolidationFacet.consolidateCollateralToHolder.selector;
        s[1] = ConsolidationFacet.consolidatePrincipalToHolder.selector;
        s[2] = ConsolidationFacet.eagerConsolidateToHolder.selector;
        s[3] = ConsolidationFacet.eagerConsolidateBothSides.selector;
        s[4] = ConsolidationFacet.consolidateStrictInternal.selector;
        s[5] = ConsolidationFacet.consolidateSideOrStay.selector;
        s[6] = ConsolidationFacet.pullForSaleOrRefused.selector;
        s[7] = ConsolidationFacet.pullForSale.selector;
    }

    /// @dev `cuts` with the facet appended, deployed from its artifact.
    function withConsolidation(IDiamondCut.FacetCut[] memory cuts)
        internal
        returns (IDiamondCut.FacetCut[] memory out)
    {
        out = new IDiamondCut.FacetCut[](cuts.length + 1);
        for (uint256 i; i < cuts.length; ++i) out[i] = cuts[i];
        out[cuts.length] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ConsolidationFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: selectors()
        });
    }
}
