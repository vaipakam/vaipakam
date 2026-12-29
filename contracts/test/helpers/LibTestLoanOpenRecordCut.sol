// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {LoanOpenRecordFacet} from "../../src/facets/LoanOpenRecordFacet.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";

/**
 * @title LibTestLoanOpenRecordCut
 * @notice #3851 — the loan's opening-record host every hand-built test
 *         Diamond that opens a loan needs. `LoanFacet.initiateLoan` reaches
 *         `LoanOpenRecordFacet` by self-call for every loan it opens, so a Diamond that cuts LoanFacet without it reverts
 *         `FunctionDoesNotExist` on every loan it opens.
 */
library LibTestLoanOpenRecordCut {
    /// @notice LoanOpenRecordFacet's routed surface; mirrors
    ///         `DeployDiamond._getLoanOpenRecordSelectors`.
    function loanOpenRecordSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = LoanOpenRecordFacet.recordLoanOpened.selector;
        s[1] = LoanOpenRecordFacet.recordOpeningFees.selector;
    }

    /// @notice `cuts` with the opening-record host appended.
    function withLoanOpenRecordHost(IDiamondCut.FacetCut[] memory cuts)
        internal
        returns (IDiamondCut.FacetCut[] memory out)
    {
        out = new IDiamondCut.FacetCut[](cuts.length + 1);
        for (uint256 i; i < cuts.length; ++i) out[i] = cuts[i];
        out[cuts.length] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LoanOpenRecordFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: loanOpenRecordSelectors()
        });
    }
}
