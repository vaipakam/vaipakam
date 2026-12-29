// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {ClaimPartsFacet} from "../../src/facets/ClaimPartsFacet.sol";
import {ClaimViewFacet} from "../../src/facets/ClaimViewFacet.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";

/**
 * @title LibTestClaimViewCut
 * @notice The claim reads every hand-built test Diamond that cuts ClaimFacet
 *         needs beside it: `getClaimable`, `getClaimableAmount`,
 *         `getBorrowerSurplusClaim`, `getFallbackSnapshot`, `getOwedAtDefault`
 *         and `getOwedAtInternalMatch` live on {ClaimViewFacet}, split off
 *         ClaimFacet along its read / write seam (EIP-170), and what every
 *         claim and every step that holds the borrower side's money
 *         self-calls ({ClaimPartsFacet}).
 */
library LibTestClaimViewCut {
    /// @notice ClaimViewFacet's routed surface; mirrors
    ///         `DeployDiamond._getClaimViewSelectors`.
    function selectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](8);
        s[0] = ClaimViewFacet.getClaimableAmount.selector;
        s[1] = ClaimViewFacet.getClaimable.selector;
        s[2] = ClaimViewFacet.getFallbackSnapshot.selector;
        s[3] = ClaimViewFacet.getBorrowerSurplusClaim.selector;
        s[4] = ClaimViewFacet.getOwedAtDefault.selector;
        s[5] = ClaimViewFacet.getOwedAtInternalMatch.selector;
        s[6] = ClaimViewFacet.getFrozenClaimant.selector; // #3340
        // #3183 — what is held for the lender position, and for whom.
        s[7] = ClaimViewFacet.getHeldForLender.selector;
    }

    /// @notice ClaimPartsFacet's routed surface; mirrors
    ///         `DeployDiamond._getClaimPartsSelectors`.
    function partSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](6);
        s[0] = ClaimPartsFacet.holdBorrowerShare.selector;
        s[1] = ClaimPartsFacet.moveBorrowerShare.selector;
        s[2] = ClaimPartsFacet.payHeldBorrowerShares.selector;
        s[3] = ClaimPartsFacet.payClaimParts.selector;
        s[4] = ClaimPartsFacet.payClaimPart.selector;
        s[5] = ClaimPartsFacet.getClaimParts.selector;
    }

    /// @notice `cuts` with the claim reads and the claim parts appended.
    function withClaimView(IDiamondCut.FacetCut[] memory cuts)
        internal
        returns (IDiamondCut.FacetCut[] memory out)
    {
        out = new IDiamondCut.FacetCut[](cuts.length + 2);
        for (uint256 i; i < cuts.length; ++i) out[i] = cuts[i];
        out[cuts.length] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ClaimViewFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: selectors()
        });
        out[cuts.length + 1] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ClaimPartsFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: partSelectors()
        });
    }
}
