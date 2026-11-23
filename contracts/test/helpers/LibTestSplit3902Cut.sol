// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {EarlyWithdrawalSettleFacet} from "../../src/facets/EarlyWithdrawalSettleFacet.sol";
import {RewardStagingViewFacet} from "../../src/facets/RewardStagingViewFacet.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";

/**
 * @title LibTestSplit3902Cut
 * @notice The facets #3902 split off near-full facets, for every hand-built
 *         test Diamond that cuts a parent: the listed sale's settlement
 *         ({EarlyWithdrawalSettleFacet}, beside EarlyWithdrawalFacet) and the
 *         reward staging reads ({RewardStagingViewFacet}, beside
 *         RewardStagingDomainFacet). The selector lists are the ONE test-side
 *         copy; HelperTest's getters return them, and each mirrors its
 *         `DeployDiamond` getter.
 */
library LibTestSplit3902Cut {
    function earlyWithdrawalSettleSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = EarlyWithdrawalSettleFacet.completeLoanSale.selector;
        // #951 (Codex #959) — cross-facet completion entry.
        s[1] = EarlyWithdrawalSettleFacet.completeLoanSaleInternal.selector;
    }

    function rewardStagingViewSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](9);
        s[0] = RewardStagingViewFacet.getStagingDomain.selector;
        s[1] = RewardStagingViewFacet.getLegacySliceDomain.selector; // A2-ii (c)
        s[2] = RewardStagingViewFacet.getStagingRecord.selector;
        s[3] = RewardStagingViewFacet.getStagingRecordBatches.selector;
        s[4] = RewardStagingViewFacet.getStagingRecordEntries.selector;
        s[5] = RewardStagingViewFacet.getStagingRecordPending.selector;
        s[6] = RewardStagingViewFacet.getTransportBatchWindow.selector; // A2-ii
        s[7] = RewardStagingViewFacet.isTransportBatchPriorityUsed.selector; // A2-ii
        s[8] = RewardStagingViewFacet.getStagingEncumberedCount.selector;
    }

    /// @notice `cuts` with the listed sale's settlement appended.
    function withEarlyWithdrawalSettle(IDiamondCut.FacetCut[] memory cuts)
        internal
        returns (IDiamondCut.FacetCut[] memory)
    {
        return _append(cuts, ArtifactDeploy.deploy(type(EarlyWithdrawalSettleFacet).name), earlyWithdrawalSettleSelectors());
    }

    /// @notice `cuts` with the reward staging reads appended.
    function withRewardStagingView(IDiamondCut.FacetCut[] memory cuts)
        internal
        returns (IDiamondCut.FacetCut[] memory)
    {
        return _append(cuts, ArtifactDeploy.deploy(type(RewardStagingViewFacet).name), rewardStagingViewSelectors());
    }

    function _append(IDiamondCut.FacetCut[] memory cuts, address facet, bytes4[] memory sels)
        private
        pure
        returns (IDiamondCut.FacetCut[] memory out)
    {
        out = new IDiamondCut.FacetCut[](cuts.length + 1);
        for (uint256 i; i < cuts.length; ++i) out[i] = cuts[i];
        out[cuts.length] = IDiamondCut.FacetCut({
            facetAddress: facet,
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: sels
        });
    }
}
