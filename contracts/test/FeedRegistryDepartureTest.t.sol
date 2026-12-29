// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {VaipakamFeedRegistry} from "../src/oracle/VaipakamFeedRegistry.sol";
import {RegistryFeedStub, RegistryTokenStub} from "./VaipakamFeedRegistryTest.t.sol";

/// @title FeedRegistryDepartureTest
/// @notice PRC-542 — the register answers whether an asset was left with
///         no price entry on the route the caller names (the price guard's
///         PAD and ETH quotes) at the end of some epoch after a given one. A
///         change of source that leaves one of them bound is not a
///         departure; an entry off the route keeps nothing alive.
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

    function _route() internal pure returns (address[] memory q) {
        q = new address[](2);
        q[0] = USD;
        q[1] = ETH;
    }

    function _departed(uint64 fromEpoch) internal view returns (bool d, uint64 at) {
        return reg.departedSince(link, _route(), fromEpoch);
    }

    /// @custom:spec PRC-542 extra
    function test_neverRegistered_hasNeverLeft() public view {
        (bool d,) = _departed(0);
        assertFalse(d);
    }

    /// @custom:spec PRC-542 extra
    function test_removingTheLastPricingEntry_isADeparture() public {
        _addUsd();
        uint64 from = reg.epoch();
        (bool d,) = _departed(from);
        assertFalse(d, "registered, not left");
        uint64 next = reg.epoch() + 1;
        _run(_one(_c(USD, address(linkUsd), address(0), "", 8)));
        uint64 at;
        (d, at) = _departed(from);
        assertTrue(d);
        assertEq(at, next);
    }

    /// @custom:spec PRC-542 extra
    function test_replacingTheFeed_isNotADeparture() public {
        _addUsd();
        uint64 from = reg.epoch();
        _run(_one(_c(USD, address(linkUsd), address(linkUsd2), "LINK / USD", 8)));
        (bool d,) = _departed(from);
        assertFalse(d);
    }

    /// @custom:spec PRC-542 extra
    function test_removingOneOfTwoPricingEntries_isNotADeparture() public {
        _addUsd();
        _run(_one(_c(ETH, address(0), address(linkEth), "LINK / ETH", 18)));
        uint64 from = reg.epoch();
        _run(_one(_c(USD, address(linkUsd), address(0), "", 8)));
        (bool d,) = _departed(from);
        assertFalse(d, "the ETH route still stands");
    }

    /// @custom:spec PRC-542 extra
    function test_changeOfSourceInOneProposal_isNotADeparture() public {
        _addUsd();
        uint64 from = reg.epoch();
        VaipakamFeedRegistry.Change[] memory cs = new VaipakamFeedRegistry.Change[](2);
        cs[0] = _c(USD, address(linkUsd), address(0), "", 8);
        cs[1] = _c(ETH, address(0), address(linkEth), "LINK / ETH", 18);
        _run(cs);
        (bool d,) = _departed(from);
        assertFalse(d, "the asset kept a source across the proposal");
    }

    /// @notice More removals than one read may walk leave the answer not
    ///         known, said as such (a departure with no moment), never as "has
    ///         not left"; a departure already found on the way stands.
    /// @custom:spec PRC-542 extra
    function test_moreRemovalsThanTheReadWalks_isNotKnown() public {
        _run(_one(_c(ETH, address(0), address(linkEth), "LINK / ETH", 18)));
        uint64 from = reg.epoch();
        uint256 walked = reg.MAX_DEPARTURE_CHECKS();
        for (uint256 i; i <= walked; ++i) {
            _addUsd();
            _run(_one(_c(USD, address(linkUsd), address(0), "", 8)));
        }
        (bool d, uint64 at) = _departed(from);
        assertTrue(d, "not known is never \"has not left\"");
        assertEq(at, 0, "and names no moment");
    }

    /// @custom:spec PRC-542 extra
    function test_leavingAndReturning_keepsTheDeparture() public {
        _addUsd();
        uint64 from = reg.epoch();
        _run(_one(_c(USD, address(linkUsd), address(0), "", 8)));
        (, uint64 left) = _departed(from);
        assertGt(left, 0);
        _addUsd();
        (bool d, uint64 at) = _departed(from);
        assertTrue(d, "a return does not erase the departure");
        assertEq(at, left);
        // A record written after the return stands.
        (d,) = _departed(reg.epoch());
        assertFalse(d);
    }

    /// @notice The owner-account finding: an entry the price route does not
    ///         read (here a price quoted in another asset) keeps nothing
    ///         alive. Removing the route's last entry is a departure while it
    ///         remains.
    /// @custom:spec PRC-542 extra
    function test_removingTheRouteWhileANonPricingEntryRemains_isADeparture() public {
        _addUsd();
        address other = address(new RegistryTokenStub());
        RegistryFeedStub linkOther = new RegistryFeedStub("LINK / BTC", 8);
        vm.prank(OWNER);
        reg.setQuoteSymbol(other, "BTC");
        _run(_one(_c(other, address(0), address(linkOther), "LINK / BTC", 8)));
        uint64 from = reg.epoch();
        _run(_one(_c(USD, address(linkUsd), address(0), "", 8)));
        (bool d,) = _departed(from);
        assertTrue(d, "the BTC entry is not on the guard's route");
        assertTrue(reg.getFeed(link, other) != address(0), "the other entry is still there");
    }
}
