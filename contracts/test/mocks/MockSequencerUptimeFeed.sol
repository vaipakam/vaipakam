// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {AggregatorV3Interface} from "@chainlink/contracts/src/v0.8/shared/interfaces/AggregatorV3Interface.sol";

/// @title MockSequencerUptimeFeed
/// @notice Test double for the Chainlink l2 Sequencer Uptime feed
///         consumed by `OracleFacet._requireSequencerHealthy`. Lets
///         tests script sequencer state transitions (up / down / just
///         recovered) without depending on the real feed.
/// @dev Chainlink l2 uptime feed encoding:
///        answer == 0 → sequencer UP
///        answer == 1 → sequencer DOWN
///      `startedAt` is the unix timestamp when the current status began;
///      The protocol's 1h grace period is measured against this value.
contract MockSequencerUptimeFeed is AggregatorV3Interface {
    int256 public answer_; // 0=up, 1=down
    uint256 public startedAt_;
    uint80 public roundId_ = 1;
    // forge-lint: disable-next-line(screaming-snake-case-const)
    uint8 public constant override decimals = 0;

    /// @dev #3410 — every round's status, so `getRoundData` answers for an
    ///      earlier round the way the real feed does (the outage start is the
    ///      previous round's `startedAt`).
    mapping(uint80 => int256) public roundAnswer;
    mapping(uint80 => uint256) public roundStartedAt;

    /// @dev #4404 — rounds whose `getRoundData` reverts, as a real feed's
    ///      history may be unreadable.
    mapping(uint80 => bool) public roundMissing;

    error NoDataPresent();

    /// @param initialAnswer 0 = up, 1 = down at construction.
    /// @param initialStartedAt Unix seconds when the current status began.
    constructor(int256 initialAnswer, uint256 initialStartedAt) {
        answer_ = initialAnswer;
        startedAt_ = initialStartedAt;
        roundAnswer[1] = initialAnswer;
        roundStartedAt[1] = initialStartedAt;
    }

    function setStatus(int256 newAnswer, uint256 newStartedAt) external {
        answer_ = newAnswer;
        startedAt_ = newStartedAt;
        roundId_ += 1;
        roundAnswer[roundId_] = newAnswer;
        roundStartedAt[roundId_] = newStartedAt;
    }

    /// @dev #4404 — a new round under an explicit id, such as round 1 of a
    ///      new phase (`(phase << 64) | 1`), which has no readable round
    ///      before it.
    function setStatusAtRound(uint80 id, int256 newAnswer, uint256 newStartedAt) external {
        answer_ = newAnswer;
        startedAt_ = newStartedAt;
        roundId_ = id;
        roundAnswer[id] = newAnswer;
        roundStartedAt[id] = newStartedAt;
    }

    /// @dev #4404 — make round `id`'s `getRoundData` revert.
    function setRoundMissing(uint80 id, bool missing) external {
        roundMissing[id] = missing;
    }

    function description() external pure override returns (string memory) {
        return "MockSequencerUptimeFeed";
    }

    function version() external pure override returns (uint256) {
        return 1;
    }

    function getRoundData(uint80 _roundId)
        external
        view
        override
        returns (uint80, int256, uint256, uint256, uint80)
    {
        if (_roundId == 0 || _roundId > roundId_ || roundMissing[_roundId]) revert NoDataPresent();
        return (_roundId, roundAnswer[_roundId], roundStartedAt[_roundId], roundStartedAt[_roundId], _roundId);
    }

    function latestRoundData()
        external
        view
        override
        returns (uint80, int256, uint256, uint256, uint80)
    {
        return (roundId_, answer_, startedAt_, block.timestamp, roundId_);
    }
}
