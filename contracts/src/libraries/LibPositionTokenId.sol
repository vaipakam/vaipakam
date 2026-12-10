// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";

/**
 * @title  LibPositionTokenId — the one place a position token id is taken (#4365)
 * @notice Every network shares one position token contract address, so an id
 *         carries its network: a network's ids start at its chain id times
 *         10^10 (Base token 57 is 84530000000057). The base is set once, before
 *         the first id is taken ({setBase}); a Diamond that never sets it
 *         (test Diamonds) takes ids from 1, as before.
 *
 *         {next} is the only allocator: offer creation, loan creation and the
 *         two position handovers call it. It refuses once the network's range
 *         of 10^10 ids is used, so a network never takes an id from another
 *         network's range.
 *
 *         Every id stays at or under 2^53 - 1, the largest whole number a
 *         JavaScript number holds exactly: {setBase} refuses a chain id whose
 *         range would pass it (any chain id above {MAX_CHAIN_ID}). Apps still
 *         read ids as big integers.
 */
library LibPositionTokenId {
    /// @notice How many ids one network's range holds.
    uint256 internal constant RANGE = 1e10;
    /// @notice The largest whole number a JavaScript number holds exactly.
    uint256 internal constant JS_SAFE_MAX = 2 ** 53 - 1;
    /// @notice The largest chain id whose whole range stays at or under
    ///         {JS_SAFE_MAX}: (MAX_CHAIN_ID + 1) * RANGE - 1 <= 2^53 - 1.
    uint256 internal constant MAX_CHAIN_ID = 900_718;

    /// @notice The network's range of ids is used up.
    error PositionTokenIdRangeFull(uint256 base, uint256 lastId);
    /// @notice The id base was already set on this Diamond.
    error PositionTokenIdBaseAlreadySet(uint256 base);
    /// @notice An id was already taken, so the base can no longer be set.
    error PositionTokenIdBaseAfterFirstId(uint256 highestId);
    /// @notice The base given is not this network's: it must be chain id * 10^10.
    error PositionTokenIdBaseNotThisNetwork(uint256 given, uint256 expected);
    /// @notice This network's range would pass 2^53 - 1.
    error PositionTokenIdChainIdTooLarge(uint256 chainId, uint256 maxChainId);

    /// @notice This network's id base: chain id * 10^10.
    function networkBase() internal view returns (uint256) {
        return block.chainid * RANGE;
    }

    /// @notice Takes the next position token id.
    /// @dev    Ids run from base + 1 to base + RANGE - 1 and are never reused.
    function next(LibVaipakam.Storage storage s) internal returns (uint256 id) {
        uint256 base = s.positionTokenIdBase;
        id = s.nextTokenId + 1;
        if (id >= base + RANGE) revert PositionTokenIdRangeFull(base, s.nextTokenId);
        s.nextTokenId = id;
    }

    /// @notice Sets the id base, once, before the first id is taken.
    /// @dev    The caller states the base so a deploy that means another
    ///         network fails here instead of minting in the wrong range.
    function setBase(LibVaipakam.Storage storage s, uint256 base) internal {
        if (s.positionTokenIdBase != 0) revert PositionTokenIdBaseAlreadySet(s.positionTokenIdBase);
        if (s.nextTokenId != 0) revert PositionTokenIdBaseAfterFirstId(s.nextTokenId);
        if (block.chainid > MAX_CHAIN_ID) revert PositionTokenIdChainIdTooLarge(block.chainid, MAX_CHAIN_ID);
        uint256 expected = networkBase();
        if (base != expected) revert PositionTokenIdBaseNotThisNetwork(base, expected);
        s.positionTokenIdBase = base;
        s.nextTokenId = base;
    }
}
