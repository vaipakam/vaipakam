// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  PriceSourceShapeStub
 * @notice The body a suite etches at a mocked price source address, so the
 *         guard's setter probe sees a well-shaped source (#4003). It answers
 *         `latestRoundData()` / `getRoundData(uint80)` with a zero round of
 *         the right length, reverts the Pyth and secondary reads (their
 *         probe passes on a revert), and answers anything else with one zero
 *         word: a `decimals()`, an `epoch()`, a registry with no feed. A
 *         suite's own `vm.mockCall` answers win over this body.
 */
contract PriceSourceShapeStub {
    fallback(bytes calldata data) external returns (bytes memory) {
        bytes4 sel = data.length >= 4 ? bytes4(data[:4]) : bytes4(0);
        // latestRoundData() / getRoundData(uint80)
        if (sel == 0xfeaf968c || sel == 0x9a6fc8f5) return new bytes(160);
        // getPriceUnsafe(bytes32) / getDataBefore(bytes32,uint256) /
        // readDataFeedWithDapiNameHash(bytes32) / getValue(string)
        if (sel == 0x96834ad3 || sel == 0xa792765f || sel == 0xb62408a3 || sel == 0x960384a0) revert();
        return new bytes(32);
    }
}
