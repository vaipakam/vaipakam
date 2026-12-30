// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibFacet} from "./LibFacet.sol";
import {IForcedPullHost} from "../interfaces/IForcedPullHost.sol";

/**
 * @title  LibForcedPull
 * @author Vaipakam Developer Team
 * @notice How a forced close brings collateral to the Diamond to sell it, for
 *         one asset and for a basket leg alike: one attempt on the one host,
 *         and a token that refuses to leave the vault is a sale that did not
 *         happen. The caller then follows its rule for a failed sale
 *         ({LibFallbackGate}).
 */
library LibForcedPull {
    /// @notice {IForcedPullHost.pullForSaleOrRefused} from a facet's code. The
    ///         collateral's lien must already be lowered by `amount`; the
    ///         caller undoes that when `ok` is false, by reverting the frame
    ///         it runs in.
    function tryPull(uint256 loanId, address asset, uint256 amount, uint8 reason)
        internal
        returns (bool ok, uint256 received)
    {
        return abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(IForcedPullHost.pullForSaleOrRefused, (loanId, asset, amount, reason)), bytes4(0)
            ),
            (bool, uint256)
        );
    }
}
