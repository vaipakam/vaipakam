// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {LoanFiguresFacet} from "../../src/facets/LoanFiguresFacet.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";

/**
 * @title LibTestLoanFiguresCut
 * @notice The host of the loan figures' settings for a hand-built test
 *         Diamond whose suite sets a tier's cap, ceiling or line, a limit or
 *         a closing figure. A Diamond without it reverts
 *         `FunctionDoesNotExist` on the setter; reading a figure needs no
 *         host.
 */
library LibTestLoanFiguresCut {
    /// @notice `cuts` with the settings' host appended. `selectors` is the
    ///         facet's routed surface
    ///         (`HelperTest.getLoanFiguresFacetSelectors`).
    function withLoanFigures(IDiamondCut.FacetCut[] memory cuts, bytes4[] memory selectors)
        internal
        returns (IDiamondCut.FacetCut[] memory out)
    {
        out = new IDiamondCut.FacetCut[](cuts.length + 1);
        for (uint256 i; i < cuts.length; ++i) out[i] = cuts[i];
        out[cuts.length] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LoanFiguresFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: selectors
        });
    }
}
