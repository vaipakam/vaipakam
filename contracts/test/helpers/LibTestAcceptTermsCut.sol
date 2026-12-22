// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {OfferAcceptTermsFacet} from "../../src/facets/OfferAcceptTermsFacet.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";

/**
 * @title LibTestAcceptTermsCut
 * @notice #3851 — the accept-terms check's host every hand-built test Diamond
 *         that accepts an offer needs. `acceptOffer`, `acceptOfferWithPermit`,
 *         the signed-offer fills and the collection fills reach
 *         `OfferAcceptTermsFacet.verifyAndBindAccept` by self-call, so a
 *         Diamond that cuts the accept facet without it reverts
 *         `FunctionDoesNotExist` before any value moves.
 */
library LibTestAcceptTermsCut {
    /// @notice OfferAcceptTermsFacet's routed surface; mirrors
    ///         `DeployDiamond._getOfferAcceptTermsSelectors`.
    function acceptTermsSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](5);
        s[0] = OfferAcceptTermsFacet.verifyAndBindAccept.selector;
        s[1] = OfferAcceptTermsFacet.requireOfferAcceptable.selector;
        s[2] = OfferAcceptTermsFacet.requireStoredMatchable.selector;
        s[3] = OfferAcceptTermsFacet.verifyAndBindBasketAccept.selector;
        s[4] = OfferAcceptTermsFacet.calculateTransactionValueNumeraire.selector;
    }

    /// @notice `cuts` with the accept-terms host appended.
    function withAcceptTermsHost(IDiamondCut.FacetCut[] memory cuts)
        internal
        returns (IDiamondCut.FacetCut[] memory out)
    {
        out = new IDiamondCut.FacetCut[](cuts.length + 1);
        for (uint256 i; i < cuts.length; ++i) out[i] = cuts[i];
        out[cuts.length] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(OfferAcceptTermsFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: acceptTermsSelectors()
        });
    }
}
