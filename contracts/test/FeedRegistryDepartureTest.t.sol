// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {VaipakamFeedRegistry} from "../src/oracle/VaipakamFeedRegistry.sol";
import {RegistryFeedStub, RegistryTokenStub} from "./VaipakamFeedRegistryTest.t.sol";

/// @title FeedRegistryDepartureTest
/// @notice PRC-542 — the register records when an asset's primary source
///         leaves it: the epoch at whose end the asset has no entry left,
///         having had one. A change of source that leaves it with one is
///         not a departure.
/// @custom:spec PRC-542
contract FeedRegistryDepartureTest is Test {
    address internal constant USD = 0x0000000000000000000000000000000000000348;
    address internal constant ETH = 0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE;
    address internal constant OWNER = address(0xA11CE);
    address internal constant SAFE = address(0x5AFE);

    VaipakamFeedRegistry internal reg;
    address internal link;
    RegistryFeedStub internal linkUsd;
    RegistryFeedStub internal linkUsd2;
    RegistryFeedStub internal linkEth;

    function setUp() public {
        vm.chainId(8453);
        vm.warp(1_800_000_000);
        reg = new VaipakamFeedRegistry(OWNER, SAFE);
        link = address(new RegistryTokenStub());
        linkUsd = new RegistryFeedStub("LINK / USD", 8);
        linkUsd2 = new RegistryFeedStub("LINK / USD", 8);
        linkEth = new RegistryFeedStub("LINK / ETH", 18);
    }

    function _c(address quote, address expected, address feed, string memory pair, uint8 dec)
        internal
        view
        returns (VaipakamFeedRegistry.Change memory)
    {
        return VaipakamFeedRegistry.Change({
            base: link,
            quote: quote,
            kind: VaipakamFeedRegistry.EntryKind.Price,
            expectedFeed: expected,
            feed: feed,
            feedDecimals: dec,
            category: VaipakamFeedRegistry.Category.Low,
            heartbeat: 86400,
            pair: pair
        });
    }

    function _one(VaipakamFeedRegistry.Change memory c) internal pure returns (VaipakamFeedRegistry.Change[] memory cs) {
        cs = new VaipakamFeedRegistry.Change[](1);
        cs[0] = c;
    }

    function _run(VaipakamFeedRegistry.Change[] memory cs) internal {
        for (uint256 i; i < cs.length; ++i) {
            if (cs[i].feed != address(0)) RegistryFeedStub(cs[i].feed).set(2000e8, block.timestamp);
        }
        vm.prank(OWNER);
        uint256 id = reg.propose(cs, keccak256("dir"), 20261212);
        vm.warp(block.timestamp + reg.delay());
        for (uint256 i; i < cs.length; ++i) {
            if (cs[i].feed != address(0)) RegistryFeedStub(cs[i].feed).set(2000e8, block.timestamp);
        }
        reg.execute(id, cs);
    }

    function _addUsd() internal {
        _run(_one(_c(USD, address(0), address(linkUsd), "LINK / USD", 8)));
    }

    function test_neverRegistered_hasNeverLeft() public view {
        assertEq(reg.leftRegisterAt(link), 0);
        assertEq(reg.liveEntriesOf(link), 0);
    }

    function test_removingTheLastEntry_recordsTheEpoch() public {
        _addUsd();
        assertEq(reg.liveEntriesOf(link), 1);
        assertEq(reg.leftRegisterAt(link), 0, "registered, not left");
        uint64 next = reg.epoch() + 1;
        vm.recordLogs();
        _run(_one(_c(USD, address(linkUsd), address(0), "", 8)));
        assertEq(reg.leftRegisterAt(link), next);
        bool seen;
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == VaipakamFeedRegistry.AssetLeftRegister.selector) {
                assertEq(logs[i].topics[1], bytes32(uint256(uint160(link))));
                assertEq(uint256(logs[i].topics[2]), next);
                seen = true;
            }
        }
        assertTrue(seen, "AssetLeftRegister emitted");
        assertEq(reg.liveEntriesOf(link), 0);
    }

    function test_replacingTheFeed_isNotADeparture() public {
        _addUsd();
        _run(_one(_c(USD, address(linkUsd), address(linkUsd2), "LINK / USD", 8)));
        assertEq(reg.leftRegisterAt(link), 0);
        assertEq(reg.liveEntriesOf(link), 1);
    }

    function test_removingOneOfTwoEntries_isNotADeparture() public {
        _addUsd();
        _run(_one(_c(ETH, address(0), address(linkEth), "LINK / ETH", 18)));
        assertEq(reg.liveEntriesOf(link), 2);
        _run(_one(_c(USD, address(linkUsd), address(0), "", 8)));
        assertEq(reg.leftRegisterAt(link), 0, "the ETH route still stands");
        assertEq(reg.liveEntriesOf(link), 1);
    }

    function test_changeOfSourceInOneProposal_isNotADeparture() public {
        _addUsd();
        VaipakamFeedRegistry.Change[] memory cs = new VaipakamFeedRegistry.Change[](2);
        cs[0] = _c(USD, address(linkUsd), address(0), "", 8);
        cs[1] = _c(ETH, address(0), address(linkEth), "LINK / ETH", 18);
        _run(cs);
        assertEq(reg.leftRegisterAt(link), 0, "the asset kept a source across the proposal");
        assertEq(reg.liveEntriesOf(link), 1);
    }

    function test_leavingAndReturning_keepsTheDeparture() public {
        _addUsd();
        _run(_one(_c(USD, address(linkUsd), address(0), "", 8)));
        uint64 left = reg.leftRegisterAt(link);
        assertGt(left, 0);
        _addUsd();
        assertEq(reg.leftRegisterAt(link), left, "a return does not erase the departure");
        assertEq(reg.liveEntriesOf(link), 1);
    }
}
