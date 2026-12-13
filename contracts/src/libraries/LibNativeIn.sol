// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  LibNativeIn
 * @notice The one way the network's coin may reach the Diamond by a plain transfer (#3970,
 *         PLT-100): a step that expects coin back names its sender for the length of the call
 *         that pays it, and {VaipakamDiamond}'s `receive()` refuses every other plain transfer.
 *
 * @dev    A payable entry called with calldata takes coin through the fallback and asks for it by
 *         being payable, so it needs no mark. Today exactly one step takes a plain transfer: the
 *         tier push (`ProtocolBroadcastFacet`), whose reward messenger returns the unspent fee to
 *         the Diamond. A new step that must take a plain transfer opens the mark the same way.
 *
 *         Transient storage (EIP-1153): the mark lives for one transaction at most, and the step
 *         closes it as soon as its call returns, so a reverted or finished step never leaves it
 *         set. The mark names one sender, so nothing else can pay the Diamond while it is open.
 *         Coin forced in without a call (a `selfdestruct`, a block reward) cannot be refused by
 *         any contract and is not covered.
 */
library LibNativeIn {
    /// @dev `keccak256("vaipakam.transient.nativeIn") - 1`: a transient slot, outside every
    ///      storage layout.
    bytes32 internal constant SLOT = bytes32(uint256(keccak256("vaipakam.transient.nativeIn")) - 1);

    /// @dev Admit a plain coin transfer from `from` until {close}.
    function open(address from) internal {
        bytes32 slot = SLOT;
        assembly {
            tstore(slot, from)
        }
    }

    /// @dev End the admission {open} gave.
    function close() internal {
        bytes32 slot = SLOT;
        assembly {
            tstore(slot, 0)
        }
    }

    /// @dev The sender a step is expecting coin from now, or zero.
    function expected() internal view returns (address from) {
        bytes32 slot = SLOT;
        assembly {
            from := tload(slot)
        }
    }
}
