// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IPyth} from "../../src/interfaces/IPyth.sol";

/**
 * @title  MockPythNewest
 * @notice A signed-price source that, like Pyth, keeps only the newest
 *         reading it has been brought for each id: a reading older than the
 *         one held is dropped (#4009). An id never brought answers zeros.
 */
contract MockPythNewest {
    mapping(bytes32 id => IPyth.Price) internal _held;

    /// @notice Bring a reading; an older one than the held one changes nothing.
    function push(bytes32 id, int64 price, uint64 conf, int32 expo, uint256 publishTime) external {
        if (publishTime <= _held[id].publishTime) return;
        _held[id] = IPyth.Price(price, conf, expo, publishTime);
    }

    function getPriceUnsafe(bytes32 id) external view returns (IPyth.Price memory) {
        return _held[id];
    }
}
