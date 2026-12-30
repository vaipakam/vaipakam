// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/// @title  MockPhasedFeed
/// @notice A Chainlink-style feed proxy that keeps its answers: each inner
///         contract's answers under its own number (`phaseId`), numbered from
///         1, the number of an answer carrying the inner contract's in its
///         top 16 bits.
contract MockPhasedFeed {
    struct Answer {
        int256 answer;
        uint256 at;
    }

    string public description;
    uint8 public decimals;
    uint16 public phaseId = 1;
    mapping(uint16 => Answer[]) internal _answers;
    /// @dev A round whose read spends all the gas it is given.
    uint80 public greedy;

    constructor(string memory d, uint8 dec, int256 first) {
        description = d;
        decimals = dec;
        push(first, block.timestamp);
    }

    /// @notice Add an answer given at `at`; returns its number.
    function push(int256 answer, uint256 at) public returns (uint80) {
        _answers[phaseId].push(Answer(answer, at));
        return last();
    }

    function setAnswer(uint80 id, int256 answer) external {
        _answers[uint16(id >> 64)][uint64(id) - 1].answer = answer;
    }

    function setTime(uint80 id, uint256 at) external {
        _answers[uint16(id >> 64)][uint64(id) - 1].at = at;
    }

    function setGreedy(uint80 id) external {
        greedy = id;
    }

    /// @notice Move to a new inner contract.
    function nextPhase() external {
        ++phaseId;
    }

    function last() public view returns (uint80) {
        return (uint80(phaseId) << 64) | uint80(_answers[phaseId].length);
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return getRoundData(last());
    }

    function getRoundData(uint80 id) public view returns (uint80, int256, uint256, uint256, uint80) {
        if (id == greedy) while (true) {}
        Answer[] storage list = _answers[uint16(id >> 64)];
        uint256 n = uint64(id);
        require(n != 0 && n <= list.length, "No data present");
        Answer memory a = list[n - 1];
        return (id, a.answer, a.at, a.at, id);
    }
}
