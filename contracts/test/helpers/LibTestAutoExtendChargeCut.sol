// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {AutoExtendChargeFacet} from "../../src/facets/AutoExtendChargeFacet.sol";
import {LoanTermsFacet} from "../../src/facets/LoanTermsFacet.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";

/**
 * @title LibTestAutoExtendChargeCut
 * @notice The in-place extension's charge ({AutoExtendChargeFacet}), split off
 *         AutoLifecycleFacet for EIP-170 room, for every hand-built test
 *         Diamond that cuts AutoLifecycleFacet: `extendLoanInPlace` self-calls
 *         `chargeExtension`, so a Diamond without it reverts
 *         `FunctionDoesNotExist` on every extension. The selector list is the
 *         ONE test-side copy; HelperTest's getter returns it, and it mirrors
 *         `DeployDiamond._getAutoExtendChargeSelectors`.
 */
library LibTestAutoExtendChargeCut {
    function selectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = AutoExtendChargeFacet.chargeExtension.selector;
        s[1] = AutoExtendChargeFacet.requireExtensionFunded.selector;
    }

    /// @notice `cuts` with the extension's charge and the step that sets
    ///         the new terms ({LoanTermsFacet}, #4192) appended.
    function withAutoExtendCharge(IDiamondCut.FacetCut[] memory cuts)
        internal
        returns (IDiamondCut.FacetCut[] memory out)
    {
        out = new IDiamondCut.FacetCut[](cuts.length + 2);
        for (uint256 i; i < cuts.length; ++i) out[i] = cuts[i];
        out[cuts.length] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(AutoExtendChargeFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: selectors()
        });
        bytes4[] memory terms = new bytes4[](1);
        terms[0] = LoanTermsFacet.changeTerms.selector;
        out[cuts.length + 1] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LoanTermsFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: terms
        });
    }
}
