// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {LoanClockFacet} from "../../src/facets/LoanClockFacet.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";

/**
 * @title LibTestLoanClockCut
 * @notice The loan clock's host for a hand-built test Diamond that sells a
 *         loan into a standing lender offer: the sale asks
 *         `LoanClockFacet.requireStandingBuyerEnd` by self-call, and the buyer of a
 *         listed loan signs the due date the clock reads.
 */
library LibTestLoanClockCut {
    /// @notice `cuts` with the deadline read and the two last-day entries appended.
    function withLoanClock(IDiamondCut.FacetCut[] memory cuts)
        internal
        returns (IDiamondCut.FacetCut[] memory out)
    {
        out = new IDiamondCut.FacetCut[](cuts.length + 1);
        for (uint256 i; i < cuts.length; ++i) out[i] = cuts[i];
        bytes4[] memory s = new bytes4[](3);
        s[0] = LoanClockFacet.standingBuyerEnd.selector;
        s[1] = LoanClockFacet.requireStandingBuyerEnd.selector;
        s[2] = LoanClockFacet.getLoanDeadlines.selector;
        out[cuts.length] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LoanClockFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: s
        });
    }
}
