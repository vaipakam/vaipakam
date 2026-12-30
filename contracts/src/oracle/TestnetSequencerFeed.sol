// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {AggregatorV3Interface} from "@chainlink/contracts/src/v0.8/shared/interfaces/AggregatorV3Interface.sol";
import {TestnetChains} from "../compliance/TestnetChains.sol";

/**
 * @title  TestnetSequencerFeed
 * @author Vaipakam Developer Team
 * @notice A TESTNET-ONLY sequencer uptime feed that the network's admin
 *         switches between up, down and not readable, so the outage record,
 *         the loan clock and the keeper's passes can be driven on a network
 *         whose test version publishes no such feed.
 * @dev    It answers in the published feed's shape: answer 0 is up and 1 is
 *         down, `startedAt` is when that status began, a new status is a new
 *         round, every round stays readable, and a round id carries its phase
 *         above bit 64. The constructor refuses every chain outside
 *         {TestnetChains}. It holds no funds.
 */
contract TestnetSequencerFeed is AggregatorV3Interface, Ownable2Step {
    /// @notice The feed's one phase, as the published feed's proxy numbers it.
    uint80 public constant PHASE = 1 << 64;

    /// @dev Round `n` of the phase is at index `n - 1`.
    struct Round {
        uint64 startedAt;
        bool down;
    }

    Round[] private _rounds;

    /// @notice Whether the feed answers; every read reverts while it doesn't.
    bool public readable = true;

    /// @notice A status began: round `roundId`, from `startedAt`.
    event StatusSet(uint80 indexed roundId, bool down, uint256 startedAt);
    /// @notice The feed stopped or started answering.
    event ReadableSet(bool readable);

    /// @notice The constructor ran on a chain id outside the testnet allowlist.
    error NotATestnet(uint256 chainId);
    /// @notice The feed already says this; a round is a change of status.
    error StatusUnchanged();
    /// @notice The feed is set to be not readable.
    error NotReadable();
    /// @notice No such round, in the published feed's own words.
    error NoDataPresent();

    /// @param owner_ The network's admin, the only account that switches it.
    ///               The feed starts up, from now.
    constructor(address owner_) Ownable(owner_) {
        if (!TestnetChains.isTestnet(block.chainid)) revert NotATestnet(block.chainid);
        _begin(false);
    }

    /// @notice Begins a new status now: down, or up again.
    function setDown(bool down) external onlyOwner {
        if (_rounds[_rounds.length - 1].down == down) revert StatusUnchanged();
        _begin(down);
    }

    /// @notice Makes every read revert, or answer again. Rounds are kept.
    function setReadable(bool readable_) external onlyOwner {
        if (readable == readable_) revert StatusUnchanged();
        readable = readable_;
        emit ReadableSet(readable_);
    }

    /// @inheritdoc AggregatorV3Interface
    function getRoundData(uint80 id) external view returns (uint80, int256, uint256, uint256, uint80) {
        return _round(id);
    }

    /// @inheritdoc AggregatorV3Interface
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        // safe: a round is one transaction of the owner.
        // forge-lint: disable-next-line(unsafe-typecast)
        return _round(PHASE | uint80(_rounds.length));
    }

    /// @inheritdoc AggregatorV3Interface
    function decimals() external pure returns (uint8) {
        return 0;
    }

    /// @inheritdoc AggregatorV3Interface
    function description() external pure returns (string memory) {
        return "Testnet L2 sequencer uptime status feed";
    }

    /// @inheritdoc AggregatorV3Interface
    function version() external pure returns (uint256) {
        return 1;
    }

    function _begin(bool down) private {
        // safe: a block time fits uint64, and a round is one transaction.
        // forge-lint: disable-next-line(unsafe-typecast)
        _rounds.push(Round({startedAt: uint64(block.timestamp), down: down}));
        // forge-lint: disable-next-line(unsafe-typecast)
        emit StatusSet(PHASE | uint80(_rounds.length), down, block.timestamp);
    }

    function _round(uint80 id) private view returns (uint80, int256, uint256, uint256, uint80) {
        if (!readable) revert NotReadable();
        uint256 n = uint64(id);
        if (id >> 64 != PHASE >> 64 || n == 0 || n > _rounds.length) revert NoDataPresent();
        Round memory r = _rounds[n - 1];
        return (id, r.down ? int256(1) : int256(0), r.startedAt, r.startedAt, id);
    }
}
