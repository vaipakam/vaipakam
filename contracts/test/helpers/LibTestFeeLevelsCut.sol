// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {FeeLevelsFacet} from "../../src/facets/FeeLevelsFacet.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";

/**
 * @title LibTestFeeLevelsCut
 * @notice The fee settings' host for a hand-built test Diamond whose suite
 *         sets a fee. Every fee setter lives on `FeeLevelsFacet`, so a
 *         Diamond without it reverts `FunctionDoesNotExist` on the setter.
 *         Reading a fee needs no host: the fee rules are a library.
 */
library LibTestFeeLevelsCut {
    /// @notice `cuts` with the fee settings' host appended. `selectors` is
    ///         the facet's routed surface
    ///         (`HelperTest.getFeeLevelsFacetSelectors`).
    function withFeeLevels(IDiamondCut.FacetCut[] memory cuts, bytes4[] memory selectors)
        internal
        returns (IDiamondCut.FacetCut[] memory out)
    {
        out = new IDiamondCut.FacetCut[](cuts.length + 1);
        for (uint256 i; i < cuts.length; ++i) out[i] = cuts[i];
        out[cuts.length] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(FeeLevelsFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: selectors
        });
    }
}
