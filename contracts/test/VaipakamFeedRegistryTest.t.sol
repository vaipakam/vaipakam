// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Test} from "forge-std/Test.sol";
import {LibChangeLapse} from "../src/libraries/LibChangeLapse.sol";
import {VaipakamFeedRegistry} from "../src/oracle/VaipakamFeedRegistry.sol";

/// @dev A Chainlink feed stand-in with a description, decimals and a
///      settable answer and update time.
contract RegistryFeedStub {
    string public description;
    uint8 public decimals;
    int256 public answer = 2000e8;
    uint256 public updatedAt;

    constructor(string memory d, uint8 dec) {
        description = d;
        decimals = dec;
        updatedAt = block.timestamp;
    }

    function set(int256 a, uint256 t) external {
        answer = a;
        updatedAt = t;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, answer, updatedAt, updatedAt, 1);
    }
}

/// @dev A feed whose `description()` returns a string whose length word
///      points past the returned data.
contract MalformedDescriptionFeed {
    uint8 public decimals = 8;

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, 1e8, block.timestamp, block.timestamp, 1);
    }

    fallback() external {
        // description(): offset 32, length 1000, then one word of data.
        assembly {
            mstore(0, 32)
            mstore(32, 1000)
            mstore(64, 0x4c494e4b202f2055534400000000000000000000000000000000000000000000)
            return(0, 96)
        }
    }
}

contract RegistryTokenStub {
    uint8 public decimals = 18;
}

contract VaipakamFeedRegistryTest is Test {
    address internal constant USD = 0x0000000000000000000000000000000000000348;
    address internal constant ETH = 0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE;
    address internal constant OWNER = address(0xA11CE);
    address internal constant SAFE = address(0x5AFE);
    address internal constant BOT = address(0xB07);
    bytes32 internal constant DIR = keccak256("directory");
    uint32 internal constant DIR_DATE = 20261026;

    VaipakamFeedRegistry internal reg;
    address internal link;
    RegistryFeedStub internal linkUsd;

    function setUp() public {
        vm.chainId(8453); // a production chain: the 1-14 day delay applies
        vm.warp(1_800_000_000);
        reg = new VaipakamFeedRegistry(OWNER, SAFE);
        vm.prank(OWNER);
        reg.setProposer(BOT, true);
        link = address(new RegistryTokenStub());
        linkUsd = new RegistryFeedStub("LINK / USD", 8);
    }

    function _change(address base, address quote, address expected, address feed, string memory pair)
        internal
        pure
        returns (VaipakamFeedRegistry.Change[] memory cs)
    {
        cs = new VaipakamFeedRegistry.Change[](1);
        cs[0] = VaipakamFeedRegistry.Change({
            base: base,
            quote: quote,
            kind: VaipakamFeedRegistry.EntryKind.Price,
            expectedFeed: expected,
            feed: feed,
            feedDecimals: 8,
            category: VaipakamFeedRegistry.Category.Low,
            heartbeat: 86400,
            pair: pair
        });
    }

    function _proposeAndExecute(VaipakamFeedRegistry.Change[] memory cs) internal returns (uint256 id) {
        vm.prank(BOT);
        id = reg.propose(cs, DIR, DIR_DATE);
        vm.warp(block.timestamp + reg.DEFAULT_DELAY());
        // The feed must still be live when the change takes effect.
        for (uint256 i; i < cs.length; ++i) {
            if (cs[i].feed != address(0)) RegistryFeedStub(cs[i].feed).set(2000e8, block.timestamp);
        }
        reg.execute(id, cs);
    }

    function test_AddThenGetFeed() public {
        assertEq(reg.getFeed(link, USD), address(0), "nothing before");
        _proposeAndExecute(_change(link, USD, address(0), address(linkUsd), "LINK / USD"));
        assertEq(reg.getFeed(link, USD), address(linkUsd));
        VaipakamFeedRegistry.Entry memory e = reg.entry(link, USD);
        assertEq(e.pair, "LINK / USD");
        assertEq(e.directorySha256, DIR);
        assertEq(e.directoryDate, DIR_DATE);
        assertEq(reg.entryCount(), 1);
        (address[] memory b, address[] memory q,,) = reg.entriesPage(0, 10);
        assertEq(b[0], link);
        assertEq(q[0], USD);
    }

    function test_NothingTakesEffectBeforeTheDelay() public {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        vm.prank(BOT);
        uint256 id = reg.propose(cs, DIR, DIR_DATE);
        vm.warp(block.timestamp + reg.DEFAULT_DELAY() - 1);
        vm.expectRevert();
        reg.execute(id, cs);
    }

    function test_GuardianVetoStopsIt() public {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        vm.prank(BOT);
        uint256 id = reg.propose(cs, DIR, DIR_DATE);
        vm.prank(SAFE);
        reg.veto(id);
        vm.warp(block.timestamp + reg.DEFAULT_DELAY());
        vm.expectRevert(
            abi.encodeWithSelector(
                VaipakamFeedRegistry.ProposalNotPending.selector, id, VaipakamFeedRegistry.State.Vetoed
            )
        );
        reg.execute(id, cs);
    }

    /// @notice PRC-223: the guardian may refuse a due change until it is
    ///         carried out, one second before it is due included; anyone,
    ///         a stranger included, carries out one that is due.
    /// @custom:spec PRC-223 unit
    function test_GuardianRefusesOneSecondBeforeDueAndAStrangerCarriesOut() public {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        vm.prank(BOT);
        uint256 id = reg.propose(cs, DIR, DIR_DATE);
        (,,, uint64 executableAt,,,,,) = reg.proposals(id);
        vm.warp(executableAt - 1);
        vm.prank(SAFE);
        reg.veto(id);
        vm.warp(executableAt);
        linkUsd.set(2000e8, block.timestamp);
        vm.expectRevert(
            abi.encodeWithSelector(
                VaipakamFeedRegistry.ProposalNotPending.selector, id, VaipakamFeedRegistry.State.Vetoed
            )
        );
        reg.execute(id, cs);
        assertEq(reg.getFeed(link, USD), address(0), "a refused change is never in force");

        vm.prank(BOT);
        uint256 again = reg.propose(cs, DIR, DIR_DATE);
        vm.warp(block.timestamp + reg.DEFAULT_DELAY());
        linkUsd.set(2000e8, block.timestamp);
        vm.prank(makeAddr("stranger"));
        reg.execute(again, cs);
        assertEq(reg.getFeed(link, USD), address(linkUsd), "a stranger carried out exactly what waited");
    }

    /// @notice PRC-220: a proposal's entries take effect together or not at
    ///         all. One entry that fails when it is due refuses the whole
    ///         proposal, which stays waiting and can be carried out again.
    /// @custom:spec PRC-220 extra
    /// @custom:spec PRC-223 extra
    function test_AProposalWithOneFailingEntryTakesEffectNotAtAll() public {
        address uni = address(new RegistryTokenStub());
        RegistryFeedStub uniUsd = new RegistryFeedStub("UNI / USD", 8);
        VaipakamFeedRegistry.Change[] memory cs = new VaipakamFeedRegistry.Change[](2);
        cs[0] = _change(link, USD, address(0), address(linkUsd), "LINK / USD")[0];
        cs[1] = _change(uni, USD, address(0), address(uniUsd), "UNI / USD")[0];
        vm.prank(BOT);
        uint256 id = reg.propose(cs, DIR, DIR_DATE);

        vm.warp(block.timestamp + reg.DEFAULT_DELAY());
        linkUsd.set(2000e8, block.timestamp); // the first entry is still live; the second went stale
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.FeedNotLive.selector, 1, address(uniUsd)));
        reg.execute(id, cs);
        assertEq(reg.getFeed(link, USD), address(0), "the good entry did not take effect alone");
        assertEq(reg.getFeed(uni, USD), address(0));
        assertEq(reg.entryCount(), 0);

        uniUsd.set(2000e8, block.timestamp);
        reg.execute(id, cs);
        assertEq(reg.getFeed(link, USD), address(linkUsd), "both take effect together");
        assertEq(reg.getFeed(uni, USD), address(uniUsd));
    }

    function test_OnlyGuardianOrOwnerVetoes() public {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        vm.prank(BOT);
        uint256 id = reg.propose(cs, DIR, DIR_DATE);
        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.NotGuardianOrOwner.selector, BOT));
        reg.veto(id);
    }

    function test_EthQuotedFeedCannotBeFiledAsUsd() public {
        RegistryFeedStub linkEth = new RegistryFeedStub("LINK / ETH", 8);
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkEth), "LINK / ETH");
        vm.prank(BOT);
        vm.expectRevert(
            abi.encodeWithSelector(VaipakamFeedRegistry.PairQuoteMismatch.selector, 0, "LINK / ETH", "USD")
        );
        reg.propose(cs, DIR, DIR_DATE);
    }

    function test_DescriptionMustMatch() public {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "UNI / USD");
        vm.prank(BOT);
        vm.expectRevert(
            abi.encodeWithSelector(VaipakamFeedRegistry.FeedDescriptionMismatch.selector, 0, address(linkUsd))
        );
        reg.propose(cs, DIR, DIR_DATE);
    }

    function test_MalformedDescriptionReadsAsMismatchNotRevert() public {
        address bad = address(new MalformedDescriptionFeed());
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), bad, "LINK / USD");
        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.FeedDescriptionMismatch.selector, 0, bad));
        reg.propose(cs, DIR, DIR_DATE);
    }

    function test_DecimalsMustMatch() public {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        cs[0].feedDecimals = 18;
        vm.prank(BOT);
        vm.expectRevert(
            abi.encodeWithSelector(VaipakamFeedRegistry.FeedDecimalsMismatch.selector, 0, address(linkUsd), 18)
        );
        reg.propose(cs, DIR, DIR_DATE);
    }

    function test_StaleFeedRefused() public {
        linkUsd.set(2000e8, block.timestamp - 86400 - reg.LIVENESS_GRACE() - 1);
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.FeedNotLive.selector, 0, address(linkUsd)));
        reg.propose(cs, DIR, DIR_DATE);
    }

    /// A round that lands after its heartbeat is late, not dead: up to the
    /// grace the feed still counts as live.
    /// @notice A feed is registered only if the price guard can read it: a
    ///         round identifier of another type, or an answer carried over
    ///         from another round, is refused here as it is there.
    function test_AFeedThePriceGuardCouldNotReadIsRefused() public {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        bytes[] memory bad = new bytes[](2);
        bad[0] = abi.encode(uint256(1) << 80, int256(2000e8), block.timestamp, block.timestamp, uint256(1) << 80);
        bad[1] = abi.encode(uint256(2), int256(2000e8), block.timestamp, block.timestamp, uint256(1));
        for (uint256 i; i < bad.length; ++i) {
            vm.mockCall(address(linkUsd), abi.encodeWithSignature("latestRoundData()"), bad[i]);
            vm.prank(BOT);
            vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.FeedNotLive.selector, 0, address(linkUsd)));
            reg.propose(cs, DIR, DIR_DATE);
        }
    }

    function test_FeedLatePastItsHeartbeatWithinTheGraceIsLive() public {
        linkUsd.set(2000e8, block.timestamp - 86400 - reg.LIVENESS_GRACE());
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        vm.prank(BOT);
        reg.propose(cs, DIR, DIR_DATE);
    }

    /// A stated heartbeat is above nil and at most 24 hours.
    function test_HeartbeatIsAtMostADay() public {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        cs[0].heartbeat = 24 hours + 1;
        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.HeartbeatInvalid.selector, 0, 24 hours + 1));
        reg.propose(cs, DIR, DIR_DATE);
        cs[0].heartbeat = 0;
        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.HeartbeatInvalid.selector, 0, 0));
        reg.propose(cs, DIR, DIR_DATE);
        cs[0].heartbeat = 24 hours;
        vm.prank(BOT);
        reg.propose(cs, DIR, DIR_DATE);
    }

    function test_FeedThatWentStaleDuringTheDelayDoesNotExecute() public {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        vm.prank(BOT);
        uint256 id = reg.propose(cs, DIR, DIR_DATE);
        vm.warp(block.timestamp + reg.DEFAULT_DELAY()); // feed not updated since
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.FeedNotLive.selector, 0, address(linkUsd)));
        reg.execute(id, cs);
    }

    function test_TokenMustBeAContract() public {
        VaipakamFeedRegistry.Change[] memory cs =
            _change(address(0xBEEF), USD, address(0), address(linkUsd), "LINK / USD");
        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.TokenNotReadable.selector, 0, address(0xBEEF)));
        reg.propose(cs, DIR, DIR_DATE);
    }

    function test_ProposerLimitedToLowAndMedium_OwnerMayAddHigh() public {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        cs[0].category = VaipakamFeedRegistry.Category.High;
        vm.prank(BOT);
        vm.expectRevert(
            abi.encodeWithSelector(
                VaipakamFeedRegistry.CategoryNeedsOwner.selector, 0, VaipakamFeedRegistry.Category.High
            )
        );
        reg.propose(cs, DIR, DIR_DATE);
        vm.prank(OWNER);
        uint256 id = reg.propose(cs, DIR, DIR_DATE);
        vm.warp(block.timestamp + reg.DEFAULT_DELAY());
        linkUsd.set(2000e8, block.timestamp);
        reg.execute(id, cs);
        assertEq(uint8(reg.entry(link, USD).category), uint8(VaipakamFeedRegistry.Category.High));
    }

    function test_StaleProposalCannotOverwriteANewerEntry() public {
        VaipakamFeedRegistry.Change[] memory first = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        vm.prank(BOT);
        uint256 a = reg.propose(first, DIR, DIR_DATE);
        vm.prank(BOT);
        uint256 b = reg.propose(first, DIR, DIR_DATE);
        vm.warp(block.timestamp + reg.DEFAULT_DELAY());
        linkUsd.set(2000e8, block.timestamp);
        reg.execute(a, first);
        vm.expectRevert(
            abi.encodeWithSelector(VaipakamFeedRegistry.ChangedSinceProposed.selector, 0, 1, 2)
        );
        reg.execute(b, first);
    }

    // ─── A proposal is open for a stated time, and only to an unchanged pair ───

    function _state(uint256 id) internal view returns (VaipakamFeedRegistry.State st) {
        (,,,,, st,,,) = reg.proposals(id);
    }

    function test_AProposalLapsesFourteenDaysAfterItsWait() public {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        vm.startPrank(BOT);
        uint256 a = reg.propose(cs, DIR, DIR_DATE);
        vm.stopPrank();
        uint256 end = block.timestamp + reg.DEFAULT_DELAY() + LibChangeLapse.LIFETIME;
        assertEq(reg.lapsesAt(a), end, "known from the start");
        assertEq(reg.lapsesAt(a + 1), 0, "never made");
        // A delay altered while it waits leaves its end where it was.
        vm.startPrank(OWNER);
        reg.setDelay(reg.DEFAULT_DELAY() + 1 days);
        assertEq(reg.lapsesAt(a), end);
        reg.setDelay(reg.DEFAULT_DELAY());
        vm.stopPrank();
        vm.warp(end + 1);
        linkUsd.set(2000e8, block.timestamp);
        assertEq(uint8(_state(a)), uint8(VaipakamFeedRegistry.State.Lapsed));
        assertEq(reg.lapsesAt(a), end, "still answered after it passed");
        vm.expectRevert(abi.encodeWithSelector(LibChangeLapse.ChangeLapsed.selector, end));
        reg.execute(a, cs);

        // Proposed again it waits again, and its last second still counts.
        vm.prank(BOT);
        uint256 b = reg.propose(cs, DIR, DIR_DATE);
        vm.warp(block.timestamp + reg.DEFAULT_DELAY() + LibChangeLapse.LIFETIME);
        linkUsd.set(2000e8, block.timestamp);
        assertEq(uint8(_state(b)), uint8(VaipakamFeedRegistry.State.Pending));
        reg.execute(b, cs);
        assertEq(reg.getFeed(link, USD), address(linkUsd));
        assertEq(uint8(_state(b)), uint8(VaipakamFeedRegistry.State.Executed));
        assertEq(reg.lapsesAt(b), 0, "applied");
    }

    /// A change of the same feed (its heartbeat) counts as a change of the
    /// pair, so a proposal made before it no longer applies.
    function test_AProposalOlderThanThePairsLastChangeIsRefused_SameFeed() public {
        _proposeAndExecute(_change(link, USD, address(0), address(linkUsd), "LINK / USD"));
        VaipakamFeedRegistry.Change[] memory old =
            _change(link, USD, address(linkUsd), address(linkUsd), "LINK / USD");
        vm.prank(BOT);
        uint256 a = reg.propose(old, DIR, DIR_DATE);
        VaipakamFeedRegistry.Change[] memory newer =
            _change(link, USD, address(linkUsd), address(linkUsd), "LINK / USD");
        newer[0].heartbeat = 3600;
        _proposeAndExecute(newer);
        assertEq(reg.changedAtEpoch(link, USD, VaipakamFeedRegistry.EntryKind.Price), 3);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.ChangedSinceProposed.selector, 0, 2, 3));
        reg.execute(a, old);
        assertEq(reg.entry(link, USD).heartbeat, 3600);
    }

    /// The pair went back to having no feed: the older proposal to add one
    /// still names what it replaces correctly, and is refused all the same.
    function test_AProposalOlderThanThePairsLastChangeIsRefused_Removed() public {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        vm.prank(BOT);
        uint256 a = reg.propose(cs, DIR, DIR_DATE);
        assertEq(reg.changedAtEpoch(link, USD, VaipakamFeedRegistry.EntryKind.Price), 0);
        _proposeAndExecute(cs);
        _proposeAndExecute(_change(link, USD, address(linkUsd), address(0), ""));
        assertEq(reg.getFeed(link, USD), address(0));
        linkUsd.set(2000e8, block.timestamp);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.ChangedSinceProposed.selector, 0, 1, 3));
        reg.execute(a, cs);
    }

    /// A proposal that names the wrong feed as the one it replaces.
    function test_AProposalNamingAnotherFeedThanThePairsIsRefused() public {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(1), address(linkUsd), "LINK / USD");
        vm.prank(BOT);
        uint256 a = reg.propose(cs, DIR, DIR_DATE);
        vm.warp(block.timestamp + reg.DEFAULT_DELAY());
        linkUsd.set(2000e8, block.timestamp);
        vm.expectRevert(
            abi.encodeWithSelector(VaipakamFeedRegistry.ExpectedFeedMismatch.selector, 0, address(1), address(0))
        );
        reg.execute(a, cs);
    }

    /// Another pair's change leaves a waiting proposal alone.
    function test_AChangeOfAnotherPairLeavesAProposalOpen() public {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        vm.prank(BOT);
        uint256 a = reg.propose(cs, DIR, DIR_DATE);
        address uni = address(new RegistryTokenStub());
        RegistryFeedStub uniUsd = new RegistryFeedStub("UNI / USD", 8);
        _proposeAndExecute(_change(uni, USD, address(0), address(uniUsd), "UNI / USD"));
        linkUsd.set(2000e8, block.timestamp);
        reg.execute(a, cs);
        assertEq(reg.getFeed(link, USD), address(linkUsd));
    }

    /// @dev #2745 - the base symbol of a registered pair is the asset's
    ///      identity for the Diamond's secondary price sources.
    function test_PairBase_IsTheTextBeforeTheSeparator() public {
        assertEq(reg.pairBase(link, USD), bytes32(0), "zero before registration");
        _proposeAndExecute(_change(link, USD, address(0), address(linkUsd), "LINK / USD"));
        assertEq(reg.pairBase(link, USD), bytes32("LINK"));
        assertEq(reg.pairBase(link, ETH), bytes32(0), "another quote has no entry");
    }

    function test_PairBase_TakesTheLastSeparatorAndBoundsTheLength() public {
        address tok = address(new RegistryTokenStub());
        RegistryFeedStub spaced = new RegistryFeedStub("Calculated A / B / USD", 8);
        _proposeAndExecute(_change(tok, USD, address(0), address(spaced), "Calculated A / B / USD"));
        assertEq(reg.pairBase(tok, USD), bytes32("Calculated A / B"));

        address tok2 = address(new RegistryTokenStub());
        string memory longest = "ABCDEFGHIJKLMNOPQRSTUVWXYZ01234 / USD"; // 31-byte base
        RegistryFeedStub longFeed = new RegistryFeedStub(longest, 8);
        _proposeAndExecute(_change(tok2, USD, address(0), address(longFeed), longest));
        assertEq(reg.pairBase(tok2, USD), bytes32("ABCDEFGHIJKLMNOPQRSTUVWXYZ01234"));

        // One more and the readers could not carry the name: refused when
        // proposed, never registered without one.
        string memory tooLong = "ABCDEFGHIJKLMNOPQRSTUVWXYZ012345 / USD";
        RegistryFeedStub tooLongFeed = new RegistryFeedStub(tooLong, 8);
        address tok3 = address(new RegistryTokenStub());
        VaipakamFeedRegistry.Change[] memory cs = _change(tok3, USD, address(0), address(tooLongFeed), tooLong);
        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.BaseSymbolTooLong.selector, 0, tooLong));
        reg.propose(cs, DIR, DIR_DATE);
    }

    function test_PairBase_ClearsWithTheEntry() public {
        _proposeAndExecute(_change(link, USD, address(0), address(linkUsd), "LINK / USD"));
        _proposeAndExecute(_change(link, USD, address(linkUsd), address(0), ""));
        assertEq(reg.pairBase(link, USD), bytes32(0));
    }

    function test_ReplaceAndRemoveWaitTheDelayToo() public {
        _proposeAndExecute(_change(link, USD, address(0), address(linkUsd), "LINK / USD"));
        RegistryFeedStub successor = new RegistryFeedStub("LINK / USD", 8);
        _proposeAndExecute(_change(link, USD, address(linkUsd), address(successor), "LINK / USD"));
        assertEq(reg.getFeed(link, USD), address(successor));

        VaipakamFeedRegistry.Change[] memory rm = _change(link, USD, address(successor), address(0), "");
        vm.prank(BOT);
        uint256 id = reg.propose(rm, DIR, DIR_DATE);
        assertEq(reg.getFeed(link, USD), address(successor), "a removal waits like any change");
        vm.warp(block.timestamp + reg.DEFAULT_DELAY());
        reg.execute(id, rm);
        assertEq(reg.getFeed(link, USD), address(0));
        assertEq(reg.entryCount(), 0);
    }

    function test_RemovingTheProposerVoidsItsPendingProposals() public {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        vm.prank(BOT);
        uint256 id = reg.propose(cs, DIR, DIR_DATE);
        vm.prank(OWNER);
        reg.setProposer(BOT, false);
        vm.warp(block.timestamp + reg.DEFAULT_DELAY());
        linkUsd.set(2000e8, block.timestamp);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.ProposerRemoved.selector, id, BOT));
        reg.execute(id, cs);
    }

    /// @dev One owner-only entry makes every change of the token the owner's,
    ///      in every quote; asked when a change is proposed and again when it
    ///      is applied.
    function test_ProposerCannotChangeATokenWithAnOwnerPlacedHighEntry() public {
        // Proposed while the token still had no entry.
        RegistryFeedStub linkEth = new RegistryFeedStub("LINK / ETH", 8);
        linkEth.set(2000e8, block.timestamp);
        VaipakamFeedRegistry.Change[] memory otherQuote =
            _change(link, ETH, address(0), address(linkEth), "LINK / ETH");
        vm.prank(BOT);
        uint256 early = reg.propose(otherQuote, DIR, DIR_DATE);

        VaipakamFeedRegistry.Change[] memory add = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        add[0].category = VaipakamFeedRegistry.Category.High;
        vm.prank(OWNER);
        uint256 id = reg.propose(add, DIR, DIR_DATE);
        vm.warp(block.timestamp + reg.DEFAULT_DELAY());
        linkUsd.set(2000e8, vm.getBlockTimestamp());
        linkEth.set(2000e8, vm.getBlockTimestamp());
        reg.execute(id, add);
        assertEq(reg.ownerOnlyEntries(link), 1);

        bytes memory refusal = abi.encodeWithSelector(VaipakamFeedRegistry.TokenNeedsOwner.selector, 0, link);
        vm.expectRevert(refusal);
        reg.execute(early, otherQuote);

        // A removal, a replacement re-labelled into its own scope, and an
        // entry in another quote.
        VaipakamFeedRegistry.Change[] memory rm = _change(link, USD, address(linkUsd), address(0), "");
        RegistryFeedStub other = new RegistryFeedStub("LINK / USD", 8);
        other.set(2000e8, vm.getBlockTimestamp());
        VaipakamFeedRegistry.Change[] memory rp = _change(link, USD, address(linkUsd), address(other), "LINK / USD");
        vm.startPrank(BOT);
        vm.expectRevert(refusal);
        reg.propose(rm, DIR, DIR_DATE);
        vm.expectRevert(refusal);
        reg.propose(rp, DIR, DIR_DATE);
        vm.expectRevert(refusal);
        reg.propose(otherQuote, DIR, DIR_DATE);
        vm.stopPrank();
        assertEq(reg.getFeed(link, USD), address(linkUsd), "the owner's entry stands");

        // The owner may remove it.
        vm.prank(OWNER);
        uint256 ownerRm = reg.propose(rm, DIR, DIR_DATE);
        vm.warp(block.timestamp + reg.DEFAULT_DELAY());
        reg.execute(ownerRm, rm);
        assertEq(reg.getFeed(link, USD), address(0));

        // With it gone the token is within a proposer's reach again.
        assertEq(reg.ownerOnlyEntries(link), 0);
        linkEth.set(2000e8, vm.getBlockTimestamp());
        vm.prank(BOT);
        reg.propose(otherQuote, DIR, DIR_DATE);
    }

    function test_ReappointingAProposerDoesNotReviveItsVoidedProposals() public {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        vm.prank(BOT);
        uint256 id = reg.propose(cs, DIR, DIR_DATE);
        vm.startPrank(OWNER);
        reg.setProposer(BOT, false);
        reg.setProposer(BOT, true);
        vm.stopPrank();
        assertEq(reg.authGeneration(BOT), 1, "the removal is counted");
        vm.warp(block.timestamp + reg.DEFAULT_DELAY());
        linkUsd.set(2000e8, block.timestamp);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.ProposerRemoved.selector, id, BOT));
        reg.execute(id, cs);

        // A fresh proposal after reappointment waits the full delay again.
        _proposeAndExecute(cs);
        assertEq(reg.getFeed(link, USD), address(linkUsd));
    }

    /// @dev The key that may veto a change is never one appointed to propose it,
    ///      whichever of the two roles is given first.
    /// @custom:spec PRC-220 unit
    function test_TheGuardianIsNeverAProposer() public {
        vm.startPrank(OWNER);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.GuardianCannotPropose.selector, SAFE));
        reg.setProposer(SAFE, true);
        assertFalse(reg.isProposer(SAFE));

        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.GuardianCannotPropose.selector, BOT));
        reg.setGuardian(BOT);
        assertEq(reg.guardian(), SAFE);

        // Once the key gives up one role it may take the other.
        reg.setProposer(BOT, false);
        reg.setGuardian(BOT);
        assertEq(reg.guardian(), BOT);
        reg.setProposer(SAFE, true);
        assertTrue(reg.isProposer(SAFE));
        vm.stopPrank();
    }

    /// @dev The count follows a replacement across the line in both
    ///      directions, and a rate entry counts.
    function test_OwnerOnlyCountFollowsEveryWrite() public {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        _ownerApply(cs);
        assertEq(reg.ownerOnlyEntries(link), 0, "low");
        cs[0].expectedFeed = address(linkUsd);
        cs[0].category = VaipakamFeedRegistry.Category.New;
        _ownerApply(cs);
        assertEq(reg.ownerOnlyEntries(link), 1, "raised");
        _ownerApply(cs);
        assertEq(reg.ownerOnlyEntries(link), 1, "kept");
        address under = address(new RegistryTokenStub());
        RegistryFeedStub rate = new RegistryFeedStub("wstETH-stETH Exchange Rate", 18);
        rate.set(1.2e18, vm.getBlockTimestamp());
        VaipakamFeedRegistry.Change[] memory rc = _rateChange(link, under, address(0), address(rate));
        vm.prank(OWNER);
        uint256 id = reg.propose(rc, DIR, DIR_DATE);
        vm.warp(vm.getBlockTimestamp() + reg.DEFAULT_DELAY());
        rate.set(1.2e18, vm.getBlockTimestamp());
        reg.execute(id, rc);
        linkUsd.set(2000e8, vm.getBlockTimestamp());
        assertEq(reg.ownerOnlyEntries(link), 2, "a rate");
        cs[0].category = VaipakamFeedRegistry.Category.Medium;
        _ownerApply(cs);
        assertEq(reg.ownerOnlyEntries(link), 1, "lowered");
        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.TokenNeedsOwner.selector, 0, link));
        reg.propose(cs, DIR, DIR_DATE);
        VaipakamFeedRegistry.Change[] memory rm = _rateChange(link, under, address(rate), address(0));
        _ownerApply(rm);
        assertEq(reg.ownerOnlyEntries(link), 0, "removed");
    }

    function _ownerApply(VaipakamFeedRegistry.Change[] memory cs) internal {
        vm.prank(OWNER);
        uint256 id = reg.propose(cs, DIR, DIR_DATE);
        vm.warp(vm.getBlockTimestamp() + reg.DEFAULT_DELAY());
        linkUsd.set(2000e8, vm.getBlockTimestamp());
        reg.execute(id, cs);
    }

    function test_AProposersReplacementKeepsThePairName() public {
        _proposeAndExecute(_change(link, USD, address(0), address(linkUsd), "LINK / USD"));
        RegistryFeedStub other = new RegistryFeedStub("OTHER / USD", 8);
        other.set(2000e8, block.timestamp);
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(linkUsd), address(other), "OTHER / USD");
        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.PairNameNeedsOwner.selector, 0));
        reg.propose(cs, DIR, DIR_DATE);
        vm.prank(OWNER);
        reg.propose(cs, DIR, DIR_DATE);
    }

    function test_AProposalNamesItsDirectoryFile_OnAProductionChain() public {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        vm.startPrank(OWNER);
        vm.expectRevert(VaipakamFeedRegistry.DirectoryNotNamed.selector);
        reg.propose(cs, bytes32(0), DIR_DATE);
        vm.expectRevert(VaipakamFeedRegistry.DirectoryNotNamed.selector);
        reg.propose(cs, DIR, 0);
        vm.stopPrank();

        vm.chainId(84532);
        VaipakamFeedRegistry t = new VaipakamFeedRegistry(OWNER, SAFE);
        vm.prank(OWNER);
        t.propose(cs, bytes32(0), 0);
    }

    function test_TheTwoReadQuotesKeepTheirSymbols() public {
        vm.startPrank(OWNER);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.QuoteSymbolFixed.selector, USD));
        reg.setQuoteSymbol(USD, "EUR");
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.QuoteSymbolFixed.selector, ETH));
        reg.setQuoteSymbol(ETH, "");
        reg.setQuoteSymbol(address(978), "EUR");
        vm.stopPrank();
        assertEq(reg.quoteSymbol(USD), "USD");
        assertEq(reg.quoteSymbol(address(978)), "EUR");
    }

    // ─── A proposer can be stopped at once, and has few places ───────────

    function _proposeOne(address by) internal returns (uint256 id) {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        vm.prank(by);
        id = reg.propose(cs, DIR, DIR_DATE);
    }

    function _assertState(uint256 id, VaipakamFeedRegistry.State want) internal view {
        assertEq(uint8(_state(id)), uint8(want));
    }

    /// @dev The guardian and the owner may each switch a proposer off; all it
    ///      had waiting is void, and being appointed again revives nothing.
    function test_StoppingAProposerVoidsAllItHasWaiting() public {
        address[2] memory by = [SAFE, OWNER];
        for (uint256 i; i < by.length; ++i) {
            uint256 a = _proposeOne(BOT);
            uint256 b = _proposeOne(BOT);
            uint256 mine = _proposeOne(OWNER);

            vm.expectEmit(address(reg));
            emit VaipakamFeedRegistry.AuthorityLapsed(BOT, uint64(i + 1));
            vm.expectEmit(address(reg));
            emit VaipakamFeedRegistry.ProposerSet(BOT, false);
            vm.expectEmit(address(reg));
            emit VaipakamFeedRegistry.ProposerStopped(BOT, by[i]);
            vm.prank(by[i]);
            reg.stopProposer(BOT);

            assertFalse(reg.isProposer(BOT));
            assertEq(reg.waitingProposals(BOT).length, 0);
            _assertState(a, VaipakamFeedRegistry.State.Void);
            _assertState(b, VaipakamFeedRegistry.State.Void);
            _assertState(mine, VaipakamFeedRegistry.State.Pending);
            VaipakamFeedRegistry.Change[] memory cs =
                _change(link, USD, address(0), address(linkUsd), "LINK / USD");
            vm.prank(BOT);
            vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.NotProposer.selector, BOT));
            reg.propose(cs, DIR, DIR_DATE);

            vm.prank(OWNER);
            reg.setProposer(BOT, true);
            _assertState(a, VaipakamFeedRegistry.State.Void);
            uint256 snap = vm.snapshotState();
            vm.warp(vm.getBlockTimestamp() + reg.DEFAULT_DELAY());
            linkUsd.set(2000e8, vm.getBlockTimestamp());
            vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.ProposerRemoved.selector, a, BOT));
            reg.execute(a, cs);
            vm.revertToState(snap);
        }
    }

    function test_WhoMayStopAProposerAndWhomItNeverReaches() public {
        address[2] memory no = [address(0xBAD), BOT];
        for (uint256 i; i < no.length; ++i) {
            vm.prank(no[i]);
            vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.NotGuardianOrOwner.selector, no[i]));
            reg.stopProposer(BOT);
        }
        // The guardian appoints nobody.
        vm.prank(SAFE);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, SAFE));
        reg.setProposer(address(0xB0B), true);

        // Never the owner, not even one that is an appointed proposer too.
        uint256 mine = _proposeOne(OWNER);
        vm.prank(OWNER);
        reg.setProposer(OWNER, true);
        vm.startPrank(SAFE);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.OwnerNotStoppable.selector, OWNER));
        reg.stopProposer(OWNER);
        _assertState(mine, VaipakamFeedRegistry.State.Pending);

        // And only a key that is a proposer.
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.NotProposer.selector, SAFE));
        reg.stopProposer(SAFE);
        vm.stopPrank();
    }

    function _fill() internal returns (uint256[4] memory ids) {
        for (uint256 i; i < 4; ++i) ids[i] = _proposeOne(BOT);
        assertEq(reg.waitingProposals(BOT).length, reg.MAX_WAITING());
        _assertFull();
    }

    function _assertFull() internal {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.TooManyWaiting.selector, BOT, 4));
        reg.propose(cs, DIR, DIR_DATE);
    }

    /// @dev A fifth waiting proposal is refused, and taken again once one of
    ///      the four ended in any way; one end frees one place.
    function test_AProposerHasAtMostFourWaiting_EachEndFreesAPlace() public {
        uint256[4] memory ids = _fill();
        // The owner is not counted, and another key has places of its own.
        for (uint256 i; i < 5; ++i) _proposeOne(OWNER);
        assertEq(reg.waitingProposals(OWNER).length, 0);
        vm.prank(OWNER);
        reg.setProposer(address(0xB0B), true);
        _proposeOne(address(0xB0B));
        _assertFull();

        vm.prank(BOT);
        reg.withdraw(ids[1]);
        _proposeOne(BOT);
        _assertFull();

        vm.prank(SAFE);
        reg.veto(ids[0]);
        uint256 kept = _proposeOne(BOT);
        _assertFull();
        assertEq(reg.waitingProposals(BOT).length, 4);

        // Applied.
        vm.warp(vm.getBlockTimestamp() + reg.DEFAULT_DELAY());
        linkUsd.set(2000e8, vm.getBlockTimestamp());
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        reg.execute(ids[2], cs);
        _proposeOne(BOT);
        _assertFull();

        // Void: all four places at once.
        vm.prank(SAFE);
        reg.stopProposer(BOT);
        vm.prank(OWNER);
        reg.setProposer(BOT, true);
        _assertState(kept, VaipakamFeedRegistry.State.Void);
        _fill();

        // Lapsed: the same.
        vm.warp(vm.getBlockTimestamp() + reg.DEFAULT_DELAY() + LibChangeLapse.LIFETIME + 1);
        linkUsd.set(2000e8, vm.getBlockTimestamp());
        assertEq(reg.waitingProposals(BOT).length, 0);
        _fill();
    }

    function test_AListIsVetoedInOneCall_PassingOverWhatNoLongerWaits() public {
        uint256 a = _proposeOne(BOT);
        uint256 b = _proposeOne(BOT);
        uint256 c = _proposeOne(BOT);
        uint256[] memory ids = new uint256[](4);
        (ids[0], ids[1], ids[2], ids[3]) = (a, b, 99, c);
        vm.prank(BOT);
        reg.withdraw(b);

        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.NotGuardianOrOwner.selector, BOT));
        reg.vetoMany(ids);
        vm.expectEmit(address(reg));
        emit VaipakamFeedRegistry.ProposalVetoed(a, SAFE);
        vm.expectEmit(address(reg));
        emit VaipakamFeedRegistry.ProposalVetoed(c, SAFE);
        vm.prank(SAFE);
        reg.vetoMany(ids);
        _assertState(a, VaipakamFeedRegistry.State.Vetoed);
        _assertState(b, VaipakamFeedRegistry.State.Withdrawn);
        _assertState(c, VaipakamFeedRegistry.State.Vetoed);
        _assertState(99, VaipakamFeedRegistry.State.None);
    }

    function test_SettingAnEnabledProposerAgainVoidsNothing() public {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        vm.prank(BOT);
        uint256 id = reg.propose(cs, DIR, DIR_DATE);
        vm.prank(OWNER);
        reg.setProposer(BOT, true);
        assertEq(reg.authGeneration(BOT), 0);
        vm.warp(block.timestamp + reg.DEFAULT_DELAY());
        linkUsd.set(2000e8, block.timestamp);
        reg.execute(id, cs);
        assertEq(reg.getFeed(link, USD), address(linkUsd));
    }

    function test_OwnershipLeavingVoidsTheOwnersProposalsEvenIfItReturns() public {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        cs[0].category = VaipakamFeedRegistry.Category.High;
        vm.prank(OWNER);
        uint256 id = reg.propose(cs, DIR, DIR_DATE);

        address next = address(0x7173);
        vm.prank(OWNER);
        reg.transferOwnership(next);
        vm.prank(next);
        reg.acceptOwnership();
        vm.prank(next);
        reg.transferOwnership(OWNER);
        vm.prank(OWNER);
        reg.acceptOwnership();
        assertEq(reg.owner(), OWNER, "ownership is back");
        assertEq(reg.authGeneration(OWNER), 1, "its departure is counted");
        _assertState(id, VaipakamFeedRegistry.State.Void);

        vm.warp(block.timestamp + reg.DEFAULT_DELAY());
        linkUsd.set(2000e8, block.timestamp);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.ProposerRemoved.selector, id, OWNER));
        reg.execute(id, cs);
    }

    function test_AnOwnerProposalDoesNotRunAsAProposerOneAfterOwnershipMoves() public {
        // The old owner is also a proposer; its owner-scoped proposal must not
        // execute under that narrower role, nor under the new owner's.
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        vm.prank(OWNER);
        reg.setProposer(OWNER, true);
        vm.prank(OWNER);
        uint256 id = reg.propose(cs, DIR, DIR_DATE);
        address next = address(0x7173);
        vm.prank(OWNER);
        reg.transferOwnership(next);
        vm.prank(next);
        reg.acceptOwnership();
        vm.warp(block.timestamp + reg.DEFAULT_DELAY());
        linkUsd.set(2000e8, block.timestamp);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.ProposerRemoved.selector, id, OWNER));
        reg.execute(id, cs);
    }

    /// @custom:spec PRC-223 unit
    function test_ExecuteNeedsTheProposedListExactly() public {
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        vm.prank(BOT);
        uint256 id = reg.propose(cs, DIR, DIR_DATE);
        vm.warp(block.timestamp + reg.DEFAULT_DELAY());
        cs[0].heartbeat = 3600;
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.ChangesMismatch.selector, id));
        reg.execute(id, cs);
    }

    function test_DelayBoundsOnProduction_ZeroAllowedOnTestnet() public {
        vm.startPrank(OWNER);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.DelayOutOfRange.selector, 0, 7 days, 14 days));
        reg.setDelay(0);
        vm.expectRevert(
            abi.encodeWithSelector(VaipakamFeedRegistry.DelayOutOfRange.selector, 15 days, 7 days, 14 days)
        );
        reg.setDelay(15 days);
        // #3272 — the floor matches the vault code delay: 7 days.
        vm.expectRevert(
            abi.encodeWithSelector(VaipakamFeedRegistry.DelayOutOfRange.selector, 7 days - 1, 7 days, 14 days)
        );
        reg.setDelay(7 days - 1);
        reg.setDelay(7 days);
        vm.stopPrank();

        vm.chainId(84532);
        VaipakamFeedRegistry t = new VaipakamFeedRegistry(OWNER, SAFE);
        vm.prank(OWNER);
        t.setDelay(0);
        assertEq(t.delay(), 0);
    }

    function test_DuplicatePairInOneBatchRefused() public {
        VaipakamFeedRegistry.Change[] memory cs = new VaipakamFeedRegistry.Change[](2);
        VaipakamFeedRegistry.Change[] memory one = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        cs[0] = one[0];
        cs[1] = one[0];
        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.DuplicatePair.selector, 1));
        reg.propose(cs, DIR, DIR_DATE);
    }

    function test_RenounceDisabled() public {
        vm.prank(OWNER);
        vm.expectRevert(VaipakamFeedRegistry.RenounceDisabled.selector);
        reg.renounceOwnership();
    }

    // ─── #3437: epochs and as-of reads ─────────────────────────────────

    function test_EpochRisesOncePerExecutedProposal() public {
        assertEq(reg.epoch(), 1, "starts at 1");
        VaipakamFeedRegistry.Change[] memory cs = new VaipakamFeedRegistry.Change[](2);
        address tok2 = address(new RegistryTokenStub());
        RegistryFeedStub f2 = new RegistryFeedStub("AAVE / USD", 8);
        cs[0] = _change(link, USD, address(0), address(linkUsd), "LINK / USD")[0];
        cs[1] = _change(tok2, USD, address(0), address(f2), "AAVE / USD")[0];
        _proposeAndExecute(cs);
        assertEq(reg.epoch(), 2, "one batch is one epoch");
        assertEq(reg.entry(link, USD).sinceEpoch, 2);
        assertEq(reg.entry(tok2, USD).sinceEpoch, 2);
    }

    function test_AsOfReadsFollowTheHistory() public {
        // e2: add; e3: replace; e4: remove; e5: add again.
        _proposeAndExecute(_change(link, USD, address(0), address(linkUsd), "LINK / USD"));
        RegistryFeedStub successor = new RegistryFeedStub("LINK2 / USD", 8);
        // A new pair name is the owner's.
        VaipakamFeedRegistry.Change[] memory rename =
            _change(link, USD, address(linkUsd), address(successor), "LINK2 / USD");
        vm.prank(OWNER);
        uint256 id = reg.propose(rename, DIR, DIR_DATE);
        vm.warp(vm.getBlockTimestamp() + reg.DEFAULT_DELAY());
        successor.set(2000e8, vm.getBlockTimestamp());
        reg.execute(id, rename);
        _proposeAndExecute(_change(link, USD, address(successor), address(0), ""));
        RegistryFeedStub third = new RegistryFeedStub("LINK3 / USD", 8);
        _proposeAndExecute(_change(link, USD, address(0), address(third), "LINK3 / USD"));
        assertEq(reg.epoch(), 5);

        assertEq(reg.getFeedAt(link, USD, 1), address(0), "before it was added");
        assertEq(reg.getFeedAt(link, USD, 2), address(linkUsd));
        assertEq(reg.getFeedAt(link, USD, 3), address(successor));
        assertEq(reg.getFeedAt(link, USD, 4), address(0), "removed");
        assertEq(reg.getFeedAt(link, USD, 5), address(third));
        assertEq(reg.getFeed(link, USD), address(third), "the live read is the newest epoch");

        assertEq(reg.pairBaseAt(link, USD, 2), bytes32("LINK"));
        assertEq(reg.pairBaseAt(link, USD, 3), bytes32("LINK2"));
        assertEq(reg.pairBaseAt(link, USD, 4), bytes32(0));
        assertEq(reg.pairBaseAt(link, USD, 5), bytes32("LINK3"));
        assertEq(reg.historyLength(link, USD, VaipakamFeedRegistry.EntryKind.Price), 2);
    }

    function test_AsOfReadRefusesAnEpochThatDoesNotExist() public {
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.UnknownEpoch.selector, 0, 1));
        reg.getFeedAt(link, USD, 0);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.UnknownEpoch.selector, 2, 1));
        reg.getFeedAt(link, USD, 2);
    }

    function _rateChange(address token, address underlying, address expected, address feed)
        internal
        pure
        returns (VaipakamFeedRegistry.Change[] memory cs)
    {
        cs = _change(token, underlying, expected, feed, "wstETH-stETH Exchange Rate");
        cs[0].kind = VaipakamFeedRegistry.EntryKind.Rate;
        cs[0].feedDecimals = 18;
        cs[0].category = VaipakamFeedRegistry.Category.Custom;
    }

    function test_RateFeedIsItsOwnEntryAndOwnerOnly() public {
        address wst = address(new RegistryTokenStub());
        address steth = address(new RegistryTokenStub());
        RegistryFeedStub rateFeed = new RegistryFeedStub("wstETH-stETH Exchange Rate", 18);
        VaipakamFeedRegistry.Change[] memory cs = _rateChange(wst, steth, address(0), address(rateFeed));

        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.RateNeedsOwner.selector, 0));
        reg.propose(cs, DIR, DIR_DATE);

        vm.prank(OWNER);
        uint256 id = reg.propose(cs, DIR, DIR_DATE);
        vm.warp(block.timestamp + reg.DEFAULT_DELAY());
        rateFeed.set(1.2e18, block.timestamp);
        reg.execute(id, cs);

        assertEq(reg.getRateFeed(wst, steth), address(rateFeed));
        assertEq(reg.getRateFeedAt(wst, steth, 2), address(rateFeed));
        assertEq(reg.getFeed(wst, steth), address(0), "a rate is never read as a price");
        assertEq(reg.pairBase(wst, steth), bytes32(0));

        // Nor may a proposer remove it.
        VaipakamFeedRegistry.Change[] memory rm = _rateChange(wst, steth, address(rateFeed), address(0));
        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(VaipakamFeedRegistry.RateNeedsOwner.selector, 0));
        reg.propose(rm, DIR, DIR_DATE);
    }

    function test_PriceAndRateOfOnePairAreSeparateEntries() public {
        address steth = address(new RegistryTokenStub());
        RegistryFeedStub rateFeed = new RegistryFeedStub("LINK-stETH Exchange Rate", 18);
        _proposeAndExecute(_change(link, USD, address(0), address(linkUsd), "LINK / USD"));
        VaipakamFeedRegistry.Change[] memory cs = _rateChange(link, steth, address(0), address(rateFeed));
        cs[0].pair = "LINK-stETH Exchange Rate";
        rateFeed.set(1.2e18, block.timestamp); // the first execution moved the clock past its heartbeat
        vm.prank(OWNER);
        uint256 id = reg.propose(cs, DIR, DIR_DATE);
        vm.warp(block.timestamp + reg.DEFAULT_DELAY());
        rateFeed.set(1.2e18, block.timestamp);
        linkUsd.set(2000e8, block.timestamp);
        reg.execute(id, cs);
        assertEq(reg.getFeed(link, USD), address(linkUsd));
        assertEq(reg.getRateFeed(link, steth), address(rateFeed));
        (,, VaipakamFeedRegistry.EntryKind[] memory kinds,) = reg.entriesPage(0, 10);
        assertEq(kinds.length, 2);
    }
}
