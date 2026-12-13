// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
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
        (,,, uint64 executableAt,,,,) = reg.proposals(id);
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
    function test_FeedLatePastItsHeartbeatWithinTheGraceIsLive() public {
        linkUsd.set(2000e8, block.timestamp - 86400 - reg.LIVENESS_GRACE());
        VaipakamFeedRegistry.Change[] memory cs = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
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
            abi.encodeWithSelector(
                VaipakamFeedRegistry.ExpectedFeedMismatch.selector, 0, address(0), address(linkUsd)
            )
        );
        reg.execute(b, first);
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
        string memory longPair = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456 / USD"; // 33-byte base
        RegistryFeedStub longFeed = new RegistryFeedStub(longPair, 8);
        _proposeAndExecute(_change(tok2, USD, address(0), address(longFeed), longPair));
        assertEq(reg.pairBase(tok2, USD), bytes32(0), "a base longer than a word reads as none");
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

    function test_ProposerCannotReplaceOrRemoveAnOwnerPlacedHighEntry() public {
        VaipakamFeedRegistry.Change[] memory add = _change(link, USD, address(0), address(linkUsd), "LINK / USD");
        add[0].category = VaipakamFeedRegistry.Category.High;
        vm.prank(OWNER);
        uint256 id = reg.propose(add, DIR, DIR_DATE);
        vm.warp(block.timestamp + reg.DEFAULT_DELAY());
        linkUsd.set(2000e8, block.timestamp);
        reg.execute(id, add);

        // A removal by the proposer.
        VaipakamFeedRegistry.Change[] memory rm = _change(link, USD, address(linkUsd), address(0), "");
        vm.prank(BOT);
        uint256 rmId = reg.propose(rm, DIR, DIR_DATE);
        // A replacement by the proposer, re-labelled into its own scope.
        RegistryFeedStub other = new RegistryFeedStub("LINK / USD", 8);
        VaipakamFeedRegistry.Change[] memory rp = _change(link, USD, address(linkUsd), address(other), "LINK / USD");
        other.set(2000e8, block.timestamp);
        vm.prank(BOT);
        uint256 rpId = reg.propose(rp, DIR, DIR_DATE);

        vm.warp(block.timestamp + reg.DEFAULT_DELAY());
        linkUsd.set(2000e8, block.timestamp);
        other.set(2000e8, block.timestamp);
        vm.expectRevert(
            abi.encodeWithSelector(
                VaipakamFeedRegistry.CategoryNeedsOwner.selector, 0, VaipakamFeedRegistry.Category.High
            )
        );
        reg.execute(rmId, rm);
        vm.expectRevert(
            abi.encodeWithSelector(
                VaipakamFeedRegistry.CategoryNeedsOwner.selector, 0, VaipakamFeedRegistry.Category.High
            )
        );
        reg.execute(rpId, rp);
        assertEq(reg.getFeed(link, USD), address(linkUsd), "the owner's entry stands");

        // The owner may remove it.
        vm.prank(OWNER);
        uint256 ownerRm = reg.propose(rm, DIR, DIR_DATE);
        vm.warp(block.timestamp + reg.DEFAULT_DELAY());
        reg.execute(ownerRm, rm);
        assertEq(reg.getFeed(link, USD), address(0));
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
        _proposeAndExecute(_change(link, USD, address(linkUsd), address(successor), "LINK2 / USD"));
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
