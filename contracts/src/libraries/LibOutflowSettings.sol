// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibPriceGuard} from "./LibPriceGuard.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {IOutflowLimitConfig} from "../interfaces/IOutflowLimitConfig.sol";
import {IProtocolRegistryReader} from "../interfaces/IProtocolRegistryReader.sol";
import {RegistryKeys} from "../governance/RegistryKeys.sol";

/**
 * @title  LibOutflowSettings
 * @author Vaipakam Developer Team
 * @notice The one read of the withdrawal settings contract that never refuses
 *         for what it finds: the escape withdrawal (`LibOutflowLimiter`) and
 *         the every-account withdrawal delay (`LibWithdrawalDelay`) both ask
 *         it, so the two never take the figure from different places.
 */
library LibOutflowSettings {
    /// @notice What the read found: no settings contract is named, the one
    ///         named does not answer in full, or it answered.
    enum Answer {
        Unset,
        Unreadable,
        Read
    }

    /// @dev The gas the read is given: exactly this much. The settings are at
    ///      most nine storage reads.
    uint256 internal constant LIMITS_READ_GAS = 100_000;

    /**
     * @notice The live settings as plain numbers, in
     *         {IOutflowLimitConfig.Limits}'s order.
     * @dev    Plain numbers, because the ABI decoder reverts on a word too large
     *         for its field: the caller checks each one it uses. Too little gas
     *         for the whole read reverts {LibPriceGuard.PriceReadOutOfGas}, so
     *         the caller's gas never picks the answer.
     */
    function tryWords() internal view returns (Answer answer, uint256[9] memory w) {
        address r = LibVaipakam.storageSlot().protocolRegistry;
        if (r == address(0)) return (Answer.Unset, w);
        address c = IProtocolRegistryReader(r).pointer(RegistryKeys.OUTFLOW_LIMIT);
        if (c == address(0)) return (Answer.Unset, w);
        if (gasleft() < (LIMITS_READ_GAS * 64) / 63 + LibPriceGuard.CALL_OVERHEAD_GAS) {
            revert LibPriceGuard.PriceReadOutOfGas();
        }
        (bool read, bytes memory ret) =
            c.staticcall{gas: LIMITS_READ_GAS}(abi.encodeCall(IOutflowLimitConfig.limits, ()));
        if (!read || ret.length < 9 * 32) return (Answer.Unreadable, w);
        return (Answer.Read, abi.decode(ret, (uint256[9])));
    }
}
