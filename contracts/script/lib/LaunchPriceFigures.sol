// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {VaipakamFeedRegistry} from "../../src/oracle/VaipakamFeedRegistry.sol";
import {PriceGuardState} from "../../src/oracle/PriceGuardState.sol";
import {IPriceGuard} from "../../src/interfaces/IPriceGuard.sol";
import {LibSafeRead} from "../../src/oracle/LibSafeRead.sol";

/// @dev The reads of the guard the interface leaves out.
interface IPriceGuardConfig {
    function config(PriceGuardState.Kind kind, bytes32 subject) external view returns (bytes32);
    function FEED_ROUND_GAS() external view returns (uint256);
}

/**
 * @title LaunchPriceFigures
 * @notice What the daily launch check reads of the price guard and its feed
 *         registry beside the secondary sources ({LaunchPriceSources}):
 *           - each registered feed's decimal count, read again from the feed
 *             and compared with the register's entry, and whether each
 *             registered token still answers its own (PRC-222). A
 *             feed whose count differs differs; one that does not answer is
 *             unknown;
 *           - whether the sequencer's state can be read, where the guard has
 *             a sequencer feed (PRC-132). Unreadable differs;
 *           - how many assets with a cross-check source have no reading from
 *             the last day. A figure for the reader, never a difference:
 *             readings are brought in by the step that needs one, so a calm
 *             asset has none.
 * @dev Every outside contract is read by the rule the guard and the register
 *      read it by ({LibSafeRead}, with their gas bounds), so what they could
 *      not read is not reported here as read.
 *
 *      Counts only: the text names no asset, because the check's log is
 *      public. The register keeps no token count of its own, so a token that
 *      changed its count cannot be told here; and the guard has no read of a
 *      pinned price version or of the places it has left, so the text says
 *      both are not known.
 */
library LaunchPriceFigures {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    uint256 private constant PAGE = 50;

    /// @dev The register's own bound for a `decimals()` read, its `PROBE_GAS`.
    uint256 private constant DECIMALS_GAS = 100_000;

    /// @notice What was read, as counts.
    struct Figures {
        uint256 feeds;
        uint256 feedsDiffer;
        uint256 feedsUnread;
        uint256 tokens;
        uint256 tokensUnread;
        bool sequencerSet;
        bool sequencerRead;
        uint256 crossChecked;
        uint256 crossCheckQuiet;
        uint256 crossCheckUnread;
    }

    /// @notice Read every figure from `guard` and its feed registry.
    /// @dev Reverts when the registry itself cannot be read; the caller
    ///      reports that as unknown.
    function read(address guard) internal view returns (Figures memory f) {
        address registry = address(
            uint160(uint256(IPriceGuardConfig(guard).config(PriceGuardState.Kind.FeedRegistry, bytes32(0))))
        );
        require(registry.code.length != 0, "LaunchCheck: the guard names no feed registry");
        address[] memory seen = _entries(VaipakamFeedRegistry(registry), f);
        for (uint256 i; i < seen.length; ++i) {
            if (seen[i].code.length == 0) continue; // a denominator, not a token
            ++f.tokens;
            (bool ok,) = _decimals(seen[i]);
            if (!ok) ++f.tokensUnread;
            _crossCheck(guard, seen[i], f);
        }
        address sequencer = address(
            uint160(uint256(IPriceGuardConfig(guard).config(PriceGuardState.Kind.SequencerFeed, bytes32(0))))
        );
        f.sequencerSet = sequencer != address(0);
        if (f.sequencerSet) {
            (f.sequencerRead,) = LibSafeRead.round(
                sequencer, abi.encodeWithSignature("latestRoundData()"), IPriceGuardConfig(guard).FEED_ROUND_GAS()
            );
        }
    }

    /// @notice `ok`, `differs` or `unknown` for what was read.
    function status(Figures memory f) internal pure returns (string memory) {
        if (f.feedsDiffer != 0 || (f.sequencerSet && !f.sequencerRead)) return "differs";
        if (f.feeds == 0 || f.feedsUnread != 0 || f.tokensUnread != 0 || f.crossCheckUnread != 0) return "unknown";
        return "ok";
    }

    /// @notice The public line: counts only.
    function line(Figures memory f) internal pure returns (string memory) {
        return string.concat(
            string.concat(
                "decimals of ",
                VM.toString(f.feeds),
                " feeds: ",
                VM.toString(f.feedsDiffer),
                " differ, ",
                VM.toString(f.feedsUnread),
                " unread; of ",
                VM.toString(f.tokens),
                " tokens: ",
                VM.toString(f.tokensUnread),
                " unread; sequencer state ",
                !f.sequencerSet ? "not set" : f.sequencerRead ? "readable" : "unreadable"
            ),
            string.concat(
                "; cross-checked assets ",
                VM.toString(f.crossChecked),
                ": ",
                VM.toString(f.crossCheckQuiet),
                " with no reading in a day, ",
                VM.toString(f.crossCheckUnread),
                " unread; pinned price versions and places left unknown"
            )
        );
    }

    /// @dev Every live entry's feed against its registered count, into `f`;
    ///      returns each base once.
    function _entries(VaipakamFeedRegistry registry, Figures memory f) private view returns (address[] memory seen) {
        uint256 total = registry.entryCount();
        seen = new address[](total);
        uint256 n;
        for (uint256 at; at < total; at += PAGE) {
            (address[] memory bases,,, VaipakamFeedRegistry.Entry[] memory entries) = registry.entriesPage(at, PAGE);
            for (uint256 i; i < entries.length; ++i) {
                ++f.feeds;
                (bool ok, uint256 dec) = _decimals(entries[i].feed);
                if (!ok) ++f.feedsUnread;
                else if (dec != entries[i].feedDecimals) ++f.feedsDiffer;
                bool known;
                for (uint256 j; j < n; ++j) {
                    if (seen[j] == bases[i]) known = true;
                }
                if (!known) seen[n++] = bases[i];
            }
        }
        assembly ("memory-safe") {
            mstore(seen, n)
        }
    }

    /// @dev Whether `asset` has a cross-check source, and whether its newest
    ///      reading is from the last day.
    function _crossCheck(address guard, address asset, Figures memory f) private view {
        bytes32 id = IPriceGuardConfig(guard).config(PriceGuardState.Kind.CrossCheckFeed, bytes32(uint256(uint160(asset))));
        if (id == bytes32(0)) return;
        ++f.crossChecked;
        try IPriceGuard(guard).crossCheckState(asset) returns (IPriceGuard.CrossCheckState memory st) {
            if (uint256(st.newestPublishTime) + 1 days < VM.getBlockTimestamp()) ++f.crossCheckQuiet;
        } catch {
            ++f.crossCheckUnread;
        }
    }

    /// @dev `decimals()` answered with exactly one word that fits a uint8.
    function _decimals(address target) private view returns (bool ok, uint256 dec) {
        return LibSafeRead.uintWord(target, abi.encodeWithSignature("decimals()"), DECIMALS_GAS, 8);
    }
}
