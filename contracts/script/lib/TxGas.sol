// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  TxGas
 * @notice The gas a deploy step names itself, for the few calls that need
 *         most of what one transaction may have.
 * @dev    EIP-7825 refuses a transaction that ASKS for more than 2^24 gas,
 *         whatever it would use. `forge script` asks for what a call used in
 *         its simulation plus a margin of 30%, so a call that needs 14 million
 *         is refused although it fits. A call that names its gas is sent with
 *         exactly that figure. Reading the whole Diamond routing
 *         (`LibRewardCustody.routing`) is such a call: the complete-cut stamp
 *         and the reward custody activation both do it.
 */
library TxGas {
    /// @dev What one transaction may ask for (EIP-7825).
    uint256 internal constant CAP = 2 ** 24;

    /// @dev For a call that reads the whole Diamond routing: under {CAP}, and
    ///      about 17% over what the call needs today.
    uint256 internal constant WHOLE_ROUTING = 16_500_000;
}
