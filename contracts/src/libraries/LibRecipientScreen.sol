// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IVaipakamSanctionsView} from "../seaport/IVaipakamSanctionsView.sol";

/// @title  LibRecipientScreen
/// @author Vaipakam Developer Team
/// @notice {LibVaipakam.isRecipientBarred}, asked of the Diamond itself
///         (`ProfileFacet.isRecipientBarred`), for a facet with no EIP-170
///         room for the rule's own code. One rule, one host.
library LibRecipientScreen {
    /// @notice Whether `who` is barred from being paid.
    /// @dev    Fail-closed: a failed read reverts with its own error, and an
    ///         answer shorter than a word reverts, so a Diamond that does not
    ///         route the read pays nobody by mistake.
    /// @param  who    The wallet that would be paid.
    /// @return barred Whether it is barred.
    function isRecipientBarred(address who) internal view returns (bool barred) {
        bytes4 sel = IVaipakamSanctionsView.isRecipientBarred.selector;
        // Memory-safe: the 36-byte input and the one-word answer use only the
        // scratch space (0x00-0x3f). A revert's data is copied at the free
        // memory pointer, past everything allocated, and the frame ends there.
        // The call is bound first: Yul evaluates arguments right to left, so
        // a `returndatasize()` beside the call would read the size before it.
        assembly ("memory-safe") {
            mstore(0x00, sel)
            mstore(0x04, who)
            let ok := staticcall(gas(), address(), 0x00, 0x24, 0x00, 0x20)
            if iszero(and(ok, gt(returndatasize(), 0x1f))) {
                let p := mload(0x40)
                returndatacopy(p, 0, returndatasize())
                revert(p, returndatasize())
            }
            barred := iszero(iszero(mload(0x00)))
        }
    }
}
