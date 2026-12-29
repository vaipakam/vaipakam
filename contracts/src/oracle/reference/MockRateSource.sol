// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IRateSourceReader} from "../../interfaces/IRateSourceReader.sol";
import {TestnetChains} from "../../compliance/TestnetChains.sol";

/**
 * @title  MockRateSource
 * @author Vaipakam Developer Team
 * @notice A TEST source for the rate reference (#3337 part 1,
 *         `RateReferenceDesign.md` section 3): the testnets' outside markets
 *         are thin and their rates mean nothing, so each testnet asset reads
 *         three or more of these. Per asset it keeps a borrowing index that
 *         grows at the rate the test admin sets, as a real market's does, and
 *         the admin may also move the index itself. It is its own reader and
 *         its own market. Refused on every chain that is not a listed
 *         testnet, so a mainnet series can never name one.
 */
contract MockRateSource is IRateSourceReader, Ownable {
    error NotATestnet(uint256 chainId);

    /// @notice The index an asset starts at.
    uint256 public constant START_INDEX = 1e27;

    /// @dev One asset's market: its index when last booked, when that was,
    ///      and the annual rate (1e18-scaled) it grows at since.
    struct Book {
        uint256 index;
        uint256 rate1e18;
        uint256 at;
    }

    mapping(address => Book) private _book;
    /// @notice When true the source answers nothing, as a failed market.
    bool public failing;
    /// @notice When true the second getter disagrees with the first.
    bool public disputed;

    event RateSet(address indexed asset, uint256 rate1e18);
    event IndexSet(address indexed asset, uint256 index);
    event FailingSet(bool failing);
    event DisputedSet(bool disputed);

    constructor(address owner_) Ownable(owner_) {
        if (!TestnetChains.isTestnet(block.chainid)) revert NotATestnet(block.chainid);
    }

    /// @notice The rate `asset`'s index grows at, 1e18-scaled annual.
    function rateOf(address asset) external view returns (uint256) {
        return _book[asset].rate1e18;
    }

    /// @notice Set the rate `asset`'s index grows at from now. The time
    ///         already past is booked first, at the rate it had. The test
    ///         admin only.
    function setRate(address asset, uint256 rate1e18) external onlyOwner {
        if (_book[asset].index == 0) _book[asset].index = START_INDEX;
        book(asset);
        _book[asset].rate1e18 = rate1e18;
        emit RateSet(asset, rate1e18);
    }

    /// @notice Put `asset`'s index at `index` now. The test admin only.
    function setIndex(address asset, uint256 index) external onlyOwner {
        _book[asset].index = index;
        _book[asset].at = block.timestamp;
        emit IndexSet(asset, index);
    }

    /// @notice Book the interest up to now, as any use of a real market does.
    ///         Anyone may call; it moves no figure.
    function book(address asset) public {
        _book[asset].index = _indexNow(asset);
        _book[asset].at = block.timestamp;
    }

    /// @notice Make the source fail or answer again. The test admin only.
    function setFailing(bool f) external onlyOwner {
        failing = f;
        emit FailingSet(f);
    }

    /// @notice Make the second getter disagree or agree. The test admin only.
    function setDisputed(bool d) external onlyOwner {
        disputed = d;
        emit DisputedSet(d);
    }

    /// @inheritdoc IRateSourceReader
    function readIndex(address asset, address market, bytes32 marketAssetId)
        external
        view
        returns (bool ok, uint256 index)
    {
        if (failing || market != address(this) || marketAssetId != bytes32(0)) return (false, 0);
        index = _indexNow(asset);
        return (index != 0, index);
    }

    /// @inheritdoc IRateSourceReader
    function confirmsIndex(address asset, address market, bytes32 marketAssetId, uint256 index)
        external
        view
        returns (bool)
    {
        return !failing && !disputed && market == address(this) && marketAssetId == bytes32(0)
            && index == _indexNow(asset);
    }

    /// @dev The booked index with the interest since, rounded up.
    function _indexNow(address asset) private view returns (uint256) {
        Book storage b = _book[asset];
        uint256 grown = b.index * b.rate1e18 * (block.timestamp - b.at);
        return b.index + (grown + 1e18 * 365 days - 1) / (1e18 * 365 days);
    }
}
