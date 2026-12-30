// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {LiquidationFormFacet} from "../../src/facets/LiquidationFormFacet.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";

/**
 * @title LibTestLiquidationFormCut
 * @notice The one host that decides whether a loan below its line is
 *         brought back or closed, for every hand-built test Diamond that
 *         liquidates or defaults a loan. The forced sale and its previews
 *         reach `LiquidationFormFacet` by self-call, so a Diamond without it
 *         reverts `FunctionDoesNotExist` there.
 */
library LibTestLiquidationFormCut {
    /// @notice LiquidationFormFacet's routed surface; mirrors
    ///         `DeployDiamond._getLiquidationFormSelectors`.
    function liquidationFormSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = LiquidationFormFacet.liquidationForm.selector;
        s[1] = LiquidationFormFacet.bookPartSale.selector;
    }

    /// @notice `cuts` with the host appended.
    function withLiquidationForm(IDiamondCut.FacetCut[] memory cuts)
        internal
        returns (IDiamondCut.FacetCut[] memory out)
    {
        out = new IDiamondCut.FacetCut[](cuts.length + 1);
        for (uint256 i; i < cuts.length; ++i) out[i] = cuts[i];
        out[cuts.length] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LiquidationFormFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: liquidationFormSelectors()
        });
    }
}
