// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IOutflowLimitConfig} from "../../src/interfaces/IOutflowLimitConfig.sol";

/// @title  MockOutflowLimitConfig
/// @notice TEST CONVENIENCE ONLY — it must never back a deploy. Withdrawal
///         limit settings (#3206) far above anything a suite moves, so a
///         suite that is not about the limit withdraws as before. The real
///         `OutflowLimitConfig` refuses values outside its bounds; the limit's
///         own suite (`OutflowLimitTest`) uses it. Anyone may set the values.
contract MockOutflowLimitConfig is IOutflowLimitConfig {
    Limits private _l;

    constructor() {
        _l = Limits({
            threshold: type(uint128).max,
            delay: 24 hours,
            vaultCap: type(uint128).max,
            vaultRefill: 1 hours,
            platformCap: type(uint128).max,
            platformRefill: 1 hours,
            nftCap: type(uint64).max,
            nftRefill: 1 hours,
            numeraire: bytes32("usd"),
            lastWait: 48 hours
        });
    }

    function limits() external view returns (Limits memory) {
        return _l;
    }

    function trustedMost() external pure returns (uint64) {
        return 5;
    }

    mapping(address => UnitRoom) private _u;

    function unitRoom(address asset) external view returns (UnitRoom memory) {
        return _u[asset];
    }

    function setUnitRoom(address asset, UnitRoom calldata u) external {
        _u[asset] = u;
    }

    function set(Limits calldata l) external {
        _l = l;
    }
}
