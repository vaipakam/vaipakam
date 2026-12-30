// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {VPFIToken} from "../src/token/VPFIToken.sol";
import {VPFIDiscountFacet} from "../src/facets/VPFIDiscountFacet.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {ProtocolBroadcastFacet} from "../src/facets/ProtocolBroadcastFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {RewardReporterFacet} from "../src/facets/RewardReporterFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {CcipMessenger} from "../src/crosschain/CcipMessenger.sol";
import {VaipakamRewardMessenger} from "../src/crosschain/VaipakamRewardMessenger.sol";
import {MockCcipRouter} from "./mocks/MockCcipRouter.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {LibTestFees} from "./helpers/LibTestFees.sol";

/// @dev A messenger stand-in whose quote burns every unit of gas it is
///      given: a lane that fails on its own, however much gas it gets.
contract GasBurningTierMessenger {
    function getBroadcastDestinations() external pure returns (uint256[] memory d) {
        d = new uint256[](1);
        d[0] = 11_155_111;
    }

    function quoteSendTierUpdateTo(uint256, address, uint8, uint16, uint40, uint256, uint40, uint16)
        external
        view
        returns (uint256)
    {
        uint256 x;
        while (gasleft() > 0) {
            unchecked {
                ++x;
            }
        }
        return x;
    }
}

/// @dev A two-lane messenger stand-in: lane A's quote burns every unit of
///      gas it is given, lane B quotes and sends normally. Lets a test show
///      that a lane failing by gas exhaustion leaves the next lane served.
contract FirstLaneBurnsTierMessenger {
    uint256 internal constant LANE_A = 11_155_111;
    uint256 internal constant LANE_B = 421_614;
    uint256 public sentToB;

    function getBroadcastDestinations() external pure returns (uint256[] memory d) {
        d = new uint256[](2);
        d[0] = LANE_A;
        d[1] = LANE_B;
    }

    function quoteSendTierUpdateTo(uint256 dst, address, uint8, uint16, uint40, uint256, uint40, uint16)
        external
        view
        returns (uint256)
    {
        if (dst == LANE_A) {
            uint256 x;
            while (gasleft() > 0) {
                unchecked {
                    ++x;
                }
            }
            return x;
        }
        return 1 gwei;
    }

    function sendTierUpdateTo(uint256 dst, address, uint8, uint16, uint40, uint256, uint40, uint16, address payable)
        external
        payable
        returns (bytes32)
    {
        require(dst == LANE_B && msg.value == 1 gwei, "unexpected send");
        ++sentToB;
        return bytes32(sentToB);
    }
}

/// @dev #3970 — a messenger stand-in that returns part of its fee to the
///      refund address by a plain transfer, and can (a) have another address
///      try a plain transfer to the Diamond during the call, and (b) force
///      coin into the Diamond during the call.
contract RefundingTierMessenger {
    uint256 internal constant LANE_A = 11_155_111;
    uint256 internal constant LANE_B = 421_614;
    address internal constant HEVM = address(uint160(uint256(keccak256("hevm cheat code"))));
    uint256 public constant QUOTE = 1 gwei;
    uint256 public refund;
    address public intruder;
    uint256 public forced;
    bool public intruderRefused;
    bytes public intruderRevert;
    uint256 public sent;

    function configure(uint256 refund_, address intruder_, uint256 forced_) external {
        refund = refund_;
        intruder = intruder_;
        forced = forced_;
    }

    function getBroadcastDestinations() external pure returns (uint256[] memory d) {
        d = new uint256[](2);
        d[0] = LANE_A;
        d[1] = LANE_B;
    }

    function quoteSendTierUpdateTo(uint256, address, uint8, uint16, uint40, uint256, uint40, uint16)
        external
        pure
        returns (uint256)
    {
        return QUOTE;
    }

    function sendTierUpdateTo(uint256, address, uint8, uint16, uint40, uint256, uint40, uint16, address payable to)
        external
        payable
        returns (bytes32)
    {
        ++sent;
        if (intruder != address(0)) {
            (bool ok, bytes memory ret) = CoinIntruder(payable(intruder)).poke(to);
            intruderRefused = !ok;
            intruderRevert = ret;
        }
        if (forced != 0) {
            (bool okDeal,) = HEVM.call(abi.encodeWithSignature("deal(address,uint256)", to, to.balance + forced));
            require(okDeal, "deal");
        }
        if (refund != 0) {
            (bool ok,) = to.call{value: refund}("");
            require(ok, "refund refused");
        }
        return bytes32(sent);
    }

    /// @dev A plain transfer to `to` after the step has ended.
    function lateTransfer(address payable to) external returns (bool ok, bytes memory ret) {
        (ok, ret) = to.call{value: 1 wei}("");
    }

    receive() external payable {}
}

/// @dev Another address trying a plain transfer while the Diamond expects
///      coin from the messenger only.
contract CoinIntruder {
    function poke(address payable to) external returns (bool ok, bytes memory ret) {
        (ok, ret) = to.call{value: 1 wei}("");
    }

    receive() external payable {}
}

/// @title TierPushDeliveryTest
/// @notice #898 / #911 / #1277 — the cross-chain tier push never makes the
///         user's action fail. Each broadcast lane is delivered on its own
///         and stays owed when it cannot go out; the protocol budget pays a
///         lowered tier at once and anything else once per spacing window;
///         anyone may pay to deliver an owed lane; too little gas for a
///         call reverts the action.
contract TierPushDeliveryTest is SetupTest {
    VPFIToken internal vpfiToken;
    MockCcipRouter internal router;
    CcipMessenger internal messenger;
    VaipakamRewardMessenger internal rewardMsgr;
    ProtocolBroadcastFacet internal pb;
    address internal user;
    address internal stranger;

    uint256 internal constant MIRROR_A = 11_155_111; // Sepolia
    uint256 internal constant MIRROR_B = 421_614; // Arbitrum Sepolia
    uint64 internal constant SEL_A = 5009297550715157269;
    uint64 internal constant SEL_B = 3478487238524512106;
    bytes32 internal constant CHANNEL = keccak256("vaipakam.ccip.channel.vpfi-reward");
    uint256 internal constant FEE = 0.01 ether;
    uint256 internal constant STAKE = 500 ether; // tier 1

    function setUp() public {
        setupHelper();
        user = makeAddr("user");
        stranger = makeAddr("stranger");
        pb = ProtocolBroadcastFacet(payable(address(diamond)));

        VPFIToken impl = new VPFIToken();
        vpfiToken = VPFIToken(
            address(
                ERC1967Proxy(payable(ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(address(impl), abi.encodeCall(VPFIToken.initialize, (address(this), address(this), address(this)))))))
            )
        );
        VPFITokenFacet(address(diamond)).setCanonicalVPFIChain(true);
        VPFITokenFacet(address(diamond)).setVPFIToken(address(vpfiToken));

        router = new MockCcipRouter();
        router.setFixedFee(FEE);
        router.setSupported(SEL_A, true);
        router.setSupported(SEL_B, true);
        CcipMessenger msgrImpl = new CcipMessenger(address(router));
        messenger = CcipMessenger(
            address(ERC1967Proxy(payable(ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(address(msgrImpl), abi.encodeCall(CcipMessenger.initialize, (address(this))))))))
        );
        VaipakamRewardMessenger rmImpl = new VaipakamRewardMessenger();
        rewardMsgr = VaipakamRewardMessenger(
            payable(
                address(
                    ERC1967Proxy(payable(ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(address(rmImpl), abi.encodeCall(
                            VaipakamRewardMessenger.initialize,
                            (address(this), address(messenger), address(diamond), true, 0, 400_000)
                        )))))
                )
            )
        );
        messenger.registerChannel(CHANNEL, address(rewardMsgr));
        _wireLane(MIRROR_A, SEL_A);
        _wireLane(MIRROR_B, SEL_B);
        uint256[] memory dests = new uint256[](2);
        dests[0] = MIRROR_A;
        dests[1] = MIRROR_B;
        rewardMsgr.setBroadcastDestinations(dests);

        RewardReporterFacet(address(diamond)).setRewardMessenger(address(rewardMsgr));
        vm.deal(address(this), 10 ether);
        pb.topUpBroadcastBudget{value: 1 ether}();

        vpfiToken.transfer(user, STAKE + 1);
        vm.startPrank(user);
        VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(true);
        IERC20(address(vpfiToken)).approve(address(diamond), type(uint256).max);
        VPFIDiscountFacet(address(diamond)).depositVPFIToVault(STAKE);
        vm.stopPrank();
    }

    function _wireLane(uint256 chainId, uint64 sel) internal {
        address remote = makeAddr(string(abi.encode(chainId)));
        messenger.setChainSelector(chainId, sel);
        messenger.setRemoteMessenger(chainId, remote);
        messenger.setChannelPeer(CHANNEL, chainId, remote);
    }

    /// @dev Age the stake past the min-history gate and roll up: tier 1 is
    ///      committed, and (#1277) left owed on both lanes, since a first
    ///      discount is a raise the protocol budget never pays. The user then
    ///      pays to deliver it on both lanes.
    function _reachTierOne() internal {
        vm.warp(block.timestamp + 3 days + 1);
        uint256 budgetBefore = pb.getProtocolBroadcastBudget();
        vm.prank(user);
        VPFIDiscountFacet(address(diamond)).depositVPFIToVault(1);
        assertEq(router.pendingCount(), 0, "a first discount is not budget-paid");
        assertTrue(_lane(MIRROR_A).owed, "raise owed");
        assertFalse(_lane(MIRROR_A).budgetPays, "and only a paying caller delivers it");
        _payRaise();
        assertEq(router.pendingCount(), 2, "tier 1 went out on both lanes");
        assertEq(pb.getProtocolBroadcastBudget(), budgetBefore, "caller-paid: the budget was not touched");
    }

    /// @dev The user pays for both lanes of an owed raise.
    function _payRaise() internal {
        vm.deal(user, 2 * FEE);
        vm.prank(user);
        pb.deliverTierPush{value: 2 * FEE}(user);
        assertEq(user.balance, 0, "exactly the two fees spent");
        assertFalse(_lane(MIRROR_A).owed);
        assertFalse(_lane(MIRROR_B).owed);
    }

    function _lane(uint256 chainId) internal view returns (ProtocolBroadcastFacet.TierLaneStatus memory l) {
        (,,,,, ProtocolBroadcastFacet.TierLaneStatus[] memory lanes) = pb.getTierPushStatus(user);
        for (uint256 i; i < lanes.length; ++i) {
            if (lanes[i].destChainId == chainId) return lanes[i];
        }
        revert("lane not listed");
    }

    function _unstakeAll() internal {
        vm.prank(user);
        VPFIDiscountFacet(address(diamond)).withdrawVPFIFromVault(STAKE + 1, user, STAKE + 1);
    }

    // ─── One lane down ──────────────────────────────────────────────────

    function test_LaneDown_UnstakeLands_OtherLaneDelivered_DownLaneOwed() public {
        _reachTierOne();
        uint256 budgetBefore = pb.getProtocolBroadcastBudget();
        router.setSupported(SEL_B, false);

        vm.expectEmit(true, true, true, true, address(diamond));
        emit ProtocolBroadcastFacet.TierPushDeferred(user, MIRROR_B, 2, ProtocolBroadcastFacet.TierPushDeferral.Quote);
        _unstakeAll();

        assertEq(router.pendingCount(), 3, "only the live lane carried the downgrade");
        assertEq(pb.getProtocolBroadcastBudget(), budgetBefore - FEE, "one lane's fee, from the budget");
        assertFalse(_lane(MIRROR_A).owed, "live lane delivered");
        assertTrue(_lane(MIRROR_B).owed, "down lane owed");
        assertEq(_lane(MIRROR_B).delivered.tier, 1, "down lane still holds tier 1");

        // The lane comes back; anyone delivers the owed downgrade, budget-paid.
        router.setSupported(SEL_B, true);
        vm.prank(stranger);
        pb.deliverTierPush(user);
        assertFalse(_lane(MIRROR_B).owed, "down lane delivered after recovery");
        assertEq(_lane(MIRROR_B).delivered.tier, 0);
        assertEq(pb.getProtocolBroadcastBudget(), budgetBefore - 2 * FEE);
    }

    function test_MessengerPaused_UnstakeLands_BothLanesOwed() public {
        _reachTierOne();
        rewardMsgr.pause();
        _unstakeAll();
        assertEq(router.pendingCount(), 2, "nothing sent while paused");
        assertTrue(_lane(MIRROR_A).owed);
        assertTrue(_lane(MIRROR_B).owed);
        assertEq(IERC20(address(vpfiToken)).balanceOf(user), STAKE + 1, "principal back in the wallet");
    }

    function test_NoDestinations_UnstakeLands_AndAnnounces() public {
        _reachTierOne();
        rewardMsgr.setBroadcastDestinations(new uint256[](0));
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ProtocolBroadcastFacet.TierPushDeferred(user, 0, 2, ProtocolBroadcastFacet.TierPushDeferral.NoDestinations);
        _unstakeAll();
    }

    // ─── Budget ─────────────────────────────────────────────────────────

    function test_BudgetEmpty_UnstakeLands_CallerPaysAndIsRefunded() public {
        _reachTierOne();
        pb.withdrawBudget(payable(address(this)), pb.getProtocolBroadcastBudget());

        _unstakeAll();
        assertTrue(_lane(MIRROR_A).owed, "budget empty: owed");
        assertTrue(_lane(MIRROR_B).owed, "budget empty: owed");

        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        pb.deliverTierPush{value: 1 ether}(user);
        assertFalse(_lane(MIRROR_A).owed);
        assertFalse(_lane(MIRROR_B).owed);
        assertEq(stranger.balance, 1 ether - 2 * FEE, "caller paid exactly the two fees");
        assertEq(pb.getProtocolBroadcastBudget(), 0, "the budget was not touched");
    }

    // ─── Lowers only (#1277) ────────────────────────────────────────────

    /// @dev The consent toggle of #1277: dropping the tier is budget-paid at
    ///      once; raising it back is never budget-paid, however long it
    ///      waits, and goes out only when a caller pays.
    function test_ConsentToggle_DropIsBudgetPaid_RaiseIsNot() public {
        _reachTierOne();
        uint256 budgetBefore = pb.getProtocolBroadcastBudget();

        // Consent off then poke: a lowered tier, budget-paid at once.
        vm.startPrank(user);
        VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(false);
        VPFIDiscountFacet(address(diamond)).pokeMyTier();
        assertEq(router.pendingCount(), 4, "downgrade sent at once");
        assertEq(pb.getProtocolBroadcastBudget(), budgetBefore - 2 * FEE, "from the budget");

        // Consent on then poke: the raise stays owed.
        VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(true);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ProtocolBroadcastFacet.TierPushDeferred(user, MIRROR_A, 3, ProtocolBroadcastFacet.TierPushDeferral.RaiseUnpaid);
        VPFIDiscountFacet(address(diamond)).pokeMyTier();
        vm.stopPrank();
        assertEq(router.pendingCount(), 4, "raise not sent");
        ProtocolBroadcastFacet.TierLaneStatus memory a = _lane(MIRROR_A);
        assertTrue(a.owed);
        assertFalse(a.budgetPays, "a raise is never budget-paid");

        // No window opens it: a month later an unpaid delivery still sends nothing.
        vm.warp(block.timestamp + 30 days);
        vm.prank(stranger);
        pb.deliverTierPush(user);
        assertEq(router.pendingCount(), 4, "still not sent");
        assertEq(pb.getProtocolBroadcastBudget(), budgetBefore - 2 * FEE, "the budget paid only the drop");

        // Toggling off again: the lanes already hold tier 0, so they settle
        // without a message.
        vm.startPrank(user);
        VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(false);
        VPFIDiscountFacet(address(diamond)).pokeMyTier();
        vm.stopPrank();
        assertEq(router.pendingCount(), 4, "no message for a lane that already holds tier 0");
        assertFalse(_lane(MIRROR_A).owed);
    }

    /// @dev The drain bound: however often the tier is toggled, the budget
    ///      pays one drop per lane for each raise a caller paid for, so the
    ///      churner spends at least what the budget spends.
    function test_ConsentChurn_BudgetNeverOutspendsTheChurner() public {
        _reachTierOne();
        uint256 budgetBefore = pb.getProtocolBroadcastBudget();
        uint256 callerSpent = 2 * FEE; // the first raise, in _reachTierOne
        for (uint256 i; i < 5; ++i) {
            vm.startPrank(user);
            VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(false);
            VPFIDiscountFacet(address(diamond)).pokeMyTier();
            VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(true);
            VPFIDiscountFacet(address(diamond)).pokeMyTier();
            // Unpaid toggles in between cost the budget nothing more.
            VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(false);
            VPFIDiscountFacet(address(diamond)).pokeMyTier();
            VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(true);
            VPFIDiscountFacet(address(diamond)).pokeMyTier();
            vm.stopPrank();
            _payRaise();
            callerSpent += 2 * FEE;
        }
        uint256 budgetSpent = budgetBefore - pb.getProtocolBroadcastBudget();
        assertEq(budgetSpent, 5 * 2 * FEE, "one drop per lane per paid raise");
        assertLe(budgetSpent, callerSpent, "the budget never outspends the churner");
    }

    /// @dev A raise goes out the moment a caller pays for it.
    function test_CallerFundedRaise_Delivers() public {
        _reachTierOne();
        vm.startPrank(user);
        VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(false);
        VPFIDiscountFacet(address(diamond)).pokeMyTier();
        VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(true);
        VPFIDiscountFacet(address(diamond)).pokeMyTier();
        vm.stopPrank();
        assertTrue(_lane(MIRROR_A).owed);
        uint256 budgetBefore = pb.getProtocolBroadcastBudget();
        _payRaise();
        assertEq(router.pendingCount(), 6, "raise delivered on both lanes");
        assertEq(pb.getProtocolBroadcastBudget(), budgetBefore, "caller-paid");
    }

    // ─── #1856: renewal of a steady tier ──────────────────────────────

    /// @dev A steady holding's tier never changes, but a mirror retires its
    ///      cached tier at its maximum age. Once the last commit and the last
    ///      delivery are `TIER_PUSH_RENEWAL_AGE_SEC` old, a poke commits the
    ///      same tuple again and every lane is owed it; the renewal keeps a
    ///      discount alive, so only a paying caller delivers it.
    function test1856_SteadyTier_RenewalOwedAfterAge_CallerPaid() public {
        _reachTierOne();
        (uint64 nonceBefore,,,,,) = pb.getTierPushStatus(user);
        vm.warp(vm.getBlockTimestamp() + 15 days);
        vm.prank(user);
        VPFIDiscountFacet(address(diamond)).pokeMyTier();
        (uint64 nonceAfter,,,,,) = pb.getTierPushStatus(user);
        assertEq(nonceAfter, nonceBefore + 1, "the unchanged tuple was committed again");
        assertTrue(_lane(MIRROR_A).owed, "lane A owed the renewal");
        assertTrue(_lane(MIRROR_B).owed, "lane B owed the renewal");
        assertFalse(_lane(MIRROR_A).budgetPays, "a renewal is never budget-paid");
        uint256 budgetBefore = pb.getProtocolBroadcastBudget();
        uint256 sentBefore = router.pendingCount();
        _payRaise();
        assertEq(router.pendingCount(), sentBefore + 2, "renewal delivered on both lanes");
        assertEq(pb.getProtocolBroadcastBudget(), budgetBefore, "caller-paid");
        // The status view reports each lane's last send time, the renewal's.
        assertEq(_lane(MIRROR_A).delivered.sentAt, uint40(block.timestamp), "lane A last sent now");
        assertEq(_lane(MIRROR_B).delivered.sentAt, uint40(block.timestamp), "lane B last sent now");
        // The renewal carries the tier resolved NOW (the commit re-resolves
        // it), which for a steady holding is the tier it already had.
        (, uint8 tierNow,,,,) = pb.getTierPushStatus(user);
        assertEq(_lane(MIRROR_A).delivered.tier, tierNow, "renewed with the tier resolved now");
        assertGt(tierNow, 0, "a non-zero tier is what renews");
    }

    /// @dev #1856 — the renewal is aged from the COMMIT and a lane from its
    ///      last DELIVERY, so a lane delivered late must still be owed a
    ///      renewal committed after that delivery. Sequence: tier 1 is
    ///      committed at T0 but paid for and delivered only at T0 + 10 days;
    ///      a poke at T0 + 15 days commits the renewal (the commit is 15 days
    ///      old) while the lane's delivery is only 5 days old. The lane must
    ///      be owed that renewal, not settled with no send, so the mirror's
    ///      cache is refreshed well before its 30-day maximum age runs out.
    function test1856_LateDelivery_RenewalInsideLaneWindow_StillOwed() public {
        vm.warp(block.timestamp + 3 days + 1);
        vm.prank(user);
        VPFIDiscountFacet(address(diamond)).depositVPFIToVault(1);
        uint256 t0 = vm.getBlockTimestamp();
        assertTrue(_lane(MIRROR_A).owed, "tier 1 committed and owed at T0");

        // Late delivery: the user pays only ten days after the commit.
        vm.warp(t0 + 10 days);
        _payRaise();
        uint40 deliveredAt = _lane(MIRROR_A).delivered.sentAt;
        assertEq(deliveredAt, uint40(t0 + 10 days), "delivered late");

        // The commit is now renewal-aged; the lane's delivery is not.
        vm.warp(t0 + 15 days);
        (uint64 nonceBefore,,,,,) = pb.getTierPushStatus(user);
        vm.prank(user);
        VPFIDiscountFacet(address(diamond)).pokeMyTier();
        (uint64 nonceAfter,,,,,) = pb.getTierPushStatus(user);
        assertEq(nonceAfter, nonceBefore + 1, "the renewal was committed");
        assertTrue(_lane(MIRROR_A).owed, "lane A still owed the renewal it was last sent before");
        assertTrue(_lane(MIRROR_B).owed, "lane B still owed the renewal it was last sent before");
        assertLt(_lane(MIRROR_A).delivered.nonce, nonceAfter, "the lane was not settled without a send");

        // Paying delivers it, inside the mirror's maximum age.
        uint256 sentBefore = router.pendingCount();
        _payRaise();
        assertEq(router.pendingCount(), sentBefore + 2, "renewal sent on both lanes");
        uint40 renewedAt = _lane(MIRROR_A).delivered.sentAt;
        assertEq(renewedAt, uint40(t0 + 15 days), "renewed at the poke");
        assertLt(
            uint256(renewedAt),
            uint256(deliveredAt) + LibVaipakam.MIN_MIRROR_TIER_MAX_AGE_SEC,
            "the mirror is refreshed before its cache's maximum age expires"
        );
    }

    /// @dev #1856 — the renewal age is at most half the lowest maximum age a
    ///      mirror may be configured with, so a steady holder can always
    ///      renew before any mirror's backstop expires their cached tier.
    function test1856_RenewalAge_AtMostHalfTheMirrorSetterMinimum() public {
        assertLe(
            uint256(LibVaipakam.TIER_PUSH_RENEWAL_AGE_SEC) * 2,
            uint256(LibVaipakam.MIN_MIRROR_TIER_MAX_AGE_SEC),
            "renewal age <= half the setter minimum"
        );
        assertEq(LibVaipakam.MIN_MIRROR_TIER_MAX_AGE_SEC, 30 days, "the setter minimum is 30 days");
        // The setter enforces that same minimum.
        vm.expectRevert();
        ConfigFacet(address(diamond)).setMirrorTierMaxAgeSec(LibVaipakam.MIN_MIRROR_TIER_MAX_AGE_SEC - 1);
        ConfigFacet(address(diamond)).setMirrorTierMaxAgeSec(LibVaipakam.MIN_MIRROR_TIER_MAX_AGE_SEC);
    }

    /// @dev Before the renewal age an unchanged tuple is no news: no commit,
    ///      nothing owed.
    function test1856_SteadyTier_NoRenewalBeforeAge() public {
        _reachTierOne();
        (uint64 nonceBefore,,,,,) = pb.getTierPushStatus(user);
        vm.warp(vm.getBlockTimestamp() + 15 days - 1);
        vm.prank(user);
        VPFIDiscountFacet(address(diamond)).pokeMyTier();
        (uint64 nonceAfter,,,,,) = pb.getTierPushStatus(user);
        assertEq(nonceAfter, nonceBefore, "no commit inside the renewal age");
        assertFalse(_lane(MIRROR_A).owed);
        assertFalse(_lane(MIRROR_B).owed);
    }

    /// @dev Tier 0 needs no freshness on a mirror (it already reads as no
    ///      discount), so an aged tier 0 commits nothing.
    function test1856_TierZero_NeverRenewed() public {
        _reachTierOne();
        _unstakeAll();
        (uint64 nonceBefore,,,,,) = pb.getTierPushStatus(user);
        vm.warp(vm.getBlockTimestamp() + 40 days);
        vm.prank(user);
        VPFIDiscountFacet(address(diamond)).pokeMyTier();
        (uint64 nonceAfter,,,,,) = pb.getTierPushStatus(user);
        assertEq(nonceAfter, nonceBefore, "tier 0 is not renewed");
        assertFalse(_lane(MIRROR_A).owed);
    }

    /// @dev A push under a new tier-table version reinstates a discount on a
    ///      mirror (which reads a cached tier from another version as none),
    ///      so it is not budget-paid even when its bps is lower.
    function test_NewTableVersion_LowerBps_IsNotBudgetPaid() public {
        _reachTierOne();
        uint16 bpsBefore = _lane(MIRROR_A).delivered.bps;
        LibTestFees.setTierDiscounts(address(diamond), bpsBefore - 1, 0, 0, 0);
        uint256 budgetBefore = pb.getProtocolBroadcastBudget();
        vm.prank(user);
        VPFIDiscountFacet(address(diamond)).pokeMyTier();
        ProtocolBroadcastFacet.TierLaneStatus memory a = _lane(MIRROR_A);
        assertTrue(a.owed, "the new version is owed");
        assertFalse(a.budgetPays, "a new version is never budget-paid");
        assertEq(router.pendingCount(), 2, "nothing sent");
        assertEq(pb.getProtocolBroadcastBudget(), budgetBefore);
    }

    // ─── Gas ────────────────────────────────────────────────────────────

    /// @dev A lane whose own call runs out of the gas it was given is the
    ///      lane's failure, not the caller's: with ample gas the action lands
    ///      and the lane is deferred.
    function test_GasBurningLane_IsDeferred_ActionLands() public {
        _reachTierOne();
        GasBurningTierMessenger burner = new GasBurningTierMessenger();
        RewardReporterFacet(address(diamond)).setRewardMessenger(address(burner));
        vm.expectEmit(true, true, false, true, address(diamond));
        emit ProtocolBroadcastFacet.TierPushDeferred(
            user, MIRROR_A, 2, ProtocolBroadcastFacet.TierPushDeferral.Quote
        );
        vm.prank(user);
        VPFIDiscountFacet(address(diamond)).withdrawVPFIFromVault{gas: 30_000_000}(STAKE + 1, user, STAKE + 1);
        assertEq(IERC20(address(vpfiToken)).balanceOf(user), STAKE + 1, "unstake landed");
    }

    /// @dev Codex #2853 r3 P1. Each call is capped at its own budget, so a
    ///      first lane that burns all the gas its quote is given cannot take
    ///      the gas the second lane needs: the action lands, lane A is
    ///      deferred and lane B is delivered. Uncapped, lane A's quote would
    ///      have consumed 63/64 of the transaction's gas and lane B's guard
    ///      would have reverted the whole unstake.
    function test_FirstLaneBurnsGas_SecondLaneDelivered_ActionLands() public {
        _reachTierOne();
        FirstLaneBurnsTierMessenger stand = new FirstLaneBurnsTierMessenger();
        RewardReporterFacet(address(diamond)).setRewardMessenger(address(stand));
        uint256 budgetBefore = pb.getProtocolBroadcastBudget();
        vm.expectEmit(true, true, false, true, address(diamond));
        emit ProtocolBroadcastFacet.TierPushDeferred(
            user, MIRROR_A, 2, ProtocolBroadcastFacet.TierPushDeferral.Quote
        );
        vm.prank(user);
        VPFIDiscountFacet(address(diamond)).withdrawVPFIFromVault{gas: 3_000_000}(STAKE + 1, user, STAKE + 1);
        assertEq(IERC20(address(vpfiToken)).balanceOf(user), STAKE + 1, "unstake landed");
        assertEq(stand.sentToB(), 1, "lane B sent");
        assertEq(_lane(MIRROR_B).delivered.nonce, 2, "lane B delivered");
        assertEq(_lane(MIRROR_A).delivered.nonce, 1, "lane A still owed");
        assertEq(pb.getProtocolBroadcastBudget(), budgetBefore - 1 gwei, "budget paid lane B only");
    }

    /// @dev Codex #2853 r1 P1. Through the real reward messenger, CCIP adapter
    ///      and router, sweep the gas a downgrading unstake carries: at every
    ///      limit it either reverts or delivers the downgrade on both lanes.
    ///      No limit lands the action with a lane left owed, so no nested
    ///      call can be starved into a deferral. The guard is what refuses
    ///      the low limits, not a raw out-of-gas somewhere else.
    function test_GasSweep_DowngradeIsNeverSkipped() public {
        _reachTierOne();
        bytes memory data = abi.encodeCall(VPFIDiscountFacet.withdrawVPFIFromVault, (STAKE + 1, user, STAKE + 1));
        uint256 landed;
        uint256 guarded;
        for (uint256 g = 150_000; g <= 3_000_000; g += 15_000) {
            uint256 snap = vm.snapshotState();
            vm.prank(user);
            (bool ok, bytes memory ret) = address(diamond).call{gas: g}(data);
            if (ok) {
                ++landed;
                (uint64 nonce,,,,,) = pb.getTierPushStatus(user);
                assertEq(_lane(MIRROR_A).delivered.nonce, nonce, "lane A delivered");
                assertEq(_lane(MIRROR_B).delivered.nonce, nonce, "lane B delivered");
            } else if (ret.length >= 4 && bytes4(ret) == ProtocolBroadcastFacet.TierPushOutOfGas.selector) {
                ++guarded;
            }
            vm.revertToState(snap);
        }
        assertGt(landed, 0, "ample gas lands the unstake");
        assertGt(guarded, 0, "the gas guard refuses the tight limits");
    }

    // ─── Table version (#912) ───────────────────────────────────────────

    /// @dev Governance changes the discount table: Base's version goes up.
    function _bumpTable() internal {
        LibTestFees.setTierDiscounts(address(diamond), 99, 0, 0, 0);
    }

    /// @dev Anyone may send Base's version to one mirror; the caller's value
    ///      pays exactly that lane, the rest comes back, and the budget is
    ///      not touched.
    function test_TableVersion_SentToOneMirror_CallerPaysAndIsRefunded() public {
        _bumpTable();
        assertEq(pb.getTierTableVersion(), 1, "the change raised the version");
        assertEq(pb.quoteBroadcastTierTableVersionTo(MIRROR_A), FEE, "one lane's fee");
        uint256 budgetBefore = pb.getProtocolBroadcastBudget();
        uint256 pendingBefore = router.pendingCount();

        vm.deal(stranger, 3 * FEE);
        vm.expectEmit(false, true, false, true, address(rewardMsgr));
        emit VaipakamRewardMessenger.VersionBumpSent(bytes32(0), MIRROR_A, 1);
        vm.prank(stranger);
        pb.broadcastTierTableVersionTo{value: 3 * FEE}(MIRROR_A);

        assertEq(router.pendingCount(), pendingBefore + 1, "one message, one lane");
        (uint64 destSel,,,,) = router.pending(pendingBefore);
        assertEq(destSel, SEL_A, "to the lane asked for");
        assertEq(stranger.balance, 2 * FEE, "the unspent value came back");
        assertEq(pb.getProtocolBroadcastBudget(), budgetBefore, "the budget paid nothing");
    }

    /// @dev Version 0 is every mirror's start: before any table change there
    ///      is nothing to send, and the quote says so too.
    function test_TableVersion_Unset_Refused() public {
        vm.expectRevert(ProtocolBroadcastFacet.TierTableVersionUnset.selector);
        pb.quoteBroadcastTierTableVersionTo(MIRROR_A);
        vm.deal(stranger, FEE);
        vm.prank(stranger);
        vm.expectRevert(ProtocolBroadcastFacet.TierTableVersionUnset.selector);
        pb.broadcastTierTableVersionTo{value: FEE}(MIRROR_A);
    }

    /// @dev A chain off the broadcast list cannot be sprayed: the messenger
    ///      refuses it, and nothing is sent.
    function test_TableVersion_OffListChain_Refused() public {
        _bumpTable();
        uint256 pendingBefore = router.pendingCount();
        vm.deal(stranger, FEE);
        vm.prank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(VaipakamRewardMessenger.NotBroadcastDestination.selector, uint256(999))
        );
        pb.broadcastTierTableVersionTo{value: FEE}(999);
        assertEq(router.pendingCount(), pendingBefore);
    }

    /// @dev Too little value for the lane: the send refuses, nothing goes out.
    function test_TableVersion_FeeShort_Refused() public {
        _bumpTable();
        vm.deal(stranger, FEE);
        vm.prank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(VaipakamRewardMessenger.InsufficientFee.selector, FEE - 1, FEE)
        );
        pb.broadcastTierTableVersionTo{value: FEE - 1}(MIRROR_A);
    }

    /// @dev Only the canonical chain owns the table.
    function test_TableVersion_OnMirror_Refused() public {
        _bumpTable();
        VPFITokenFacet(address(diamond)).setCanonicalVPFIChain(false);
        vm.expectRevert(ProtocolBroadcastFacet.TierPushNotConfigured.selector);
        pb.broadcastTierTableVersionTo(MIRROR_A);
        vm.expectRevert(ProtocolBroadcastFacet.TierPushNotConfigured.selector);
        pb.quoteBroadcastTierTableVersionTo(MIRROR_A);
    }

    // ─── Surface ────────────────────────────────────────────────────────

    function test_DeliverOnMirror_Refused() public {
        VPFITokenFacet(address(diamond)).setCanonicalVPFIChain(false);
        vm.expectRevert(ProtocolBroadcastFacet.TierPushNotConfigured.selector);
        pb.deliverTierPush(user);
    }

    function test_NonSelfProducerCall_Refused() public {
        vm.expectRevert(abi.encodeWithSelector(ProtocolBroadcastFacet.OnlyInternal.selector, address(this)));
        pb.protocolBroadcastTierUpdate(user);
    }

    // ─── #4184: which refresh queues a push ─────────────────────────────

    /// @dev Expect the end-of-action push flush exactly `count` times.
    function _expectFlush(uint64 count) internal {
        vm.expectCall(address(diamond), abi.encodeWithSignature("flushTierPushes()"), count);
    }

    function test4184_NoStake_NeverPushed_RefreshQueuesNothing() public {
        _expectFlush(0);
        vm.prank(stranger);
        VPFIDiscountFacet(address(diamond)).pokeMyTier();
    }

    function test4184_StakeHolder_UnchangedRefresh_StillQueued() public {
        // Time alone can raise a held tier, so a holder is queued on a
        // refresh that changed nothing.
        vm.warp(block.timestamp + 1 days);
        _expectFlush(1);
        vm.prank(user);
        VPFIDiscountFacet(address(diamond)).pokeMyTier();
    }

    /// @dev Cross-network: a holder with a tier on the other networks
    ///      withdraws everything. The refresh that ends the holding is a
    ///      change, so it is queued, and both networks receive tier 0.
    function test4184_WithdrawAll_OtherNetworksReceiveTierZero() public {
        _reachTierOne();
        assertEq(_lane(MIRROR_A).delivered.tier, 1);
        _expectFlush(1);
        _unstakeAll();
        assertEq(router.pendingCount(), 4, "the lowering went out on both lanes");
        assertFalse(_lane(MIRROR_A).owed);
        assertFalse(_lane(MIRROR_B).owed);
        assertEq(_lane(MIRROR_A).delivered.tier, 0, "network A holds tier 0");
        assertEq(_lane(MIRROR_B).delivered.tier, 0, "network B holds tier 0");
    }

    /// @dev Cross-network: the same, with the first delivery failing. The
    ///      holder now has no stake and a later refresh changes nothing, but
    ///      a tier was pushed for them before, so the refresh is still
    ///      queued and the owed lowering goes out.
    function test4184_WithdrawAll_FirstDeliveryFails_LaterRefreshRetries() public {
        _reachTierOne();
        rewardMsgr.pause();
        _unstakeAll();
        assertEq(router.pendingCount(), 2, "nothing sent while paused");
        assertTrue(_lane(MIRROR_A).owed);
        assertTrue(_lane(MIRROR_B).owed);
        assertEq(_lane(MIRROR_A).delivered.tier, 1, "network A still holds tier 1");

        rewardMsgr.unpause();
        vm.warp(block.timestamp + 1 hours);
        _expectFlush(1);
        vm.prank(user);
        VPFIDiscountFacet(address(diamond)).pokeMyTier();
        assertEq(router.pendingCount(), 4, "the owed lowering went out on both lanes");
        assertFalse(_lane(MIRROR_A).owed);
        assertFalse(_lane(MIRROR_B).owed);
        assertEq(_lane(MIRROR_A).delivered.tier, 0, "network A holds tier 0");
        assertEq(_lane(MIRROR_B).delivered.tier, 0, "network B holds tier 0");
    }

    // Accept withdrawBudget's payout.
    receive() external payable {}

    // ─── #3970: the one plain coin transfer the Diamond takes ────────────

    function _refundingStand(uint256 refund, address intruder, uint256 forced)
        internal
        returns (RefundingTierMessenger stand)
    {
        _reachTierOne();
        stand = new RefundingTierMessenger();
        vm.deal(address(stand), 1 ether);
        stand.configure(refund, intruder, forced);
        RewardReporterFacet(address(diamond)).setRewardMessenger(address(stand));
    }

    /// @dev The messenger's remainder comes back and the push books the fee
    ///      less the remainder; after the step, the same messenger's plain
    ///      transfer is refused.
    function test_3970_remainderAdmittedFromTheMessenger_lateTransferRefused() public {
        uint256 back = 0.4 gwei;
        RefundingTierMessenger stand = _refundingStand(back, address(0), 0);
        uint256 budgetBefore = pb.getProtocolBroadcastBudget();
        _unstakeAll();
        assertEq(stand.sent(), 2, "both lanes sent");
        assertEq(
            pb.getProtocolBroadcastBudget(),
            budgetBefore - 2 * (stand.QUOTE() - back),
            "each lane booked its fee less the remainder"
        );
        (bool ok, bytes memory ret) = stand.lateTransfer(payable(address(diamond)));
        assertFalse(ok, "late transfer refused");
        assertEq(ret, abi.encodeWithSelector(VaipakamDiamond.NativeCoinRefused.selector, address(stand), 1 wei));
    }

    /// @dev While the mark names the messenger, a plain transfer from any
    ///      other address is refused, naming it.
    function test_3970_otherSenderRefusedWhileTheMarkIsOpen() public {
        CoinIntruder intruder = new CoinIntruder();
        vm.deal(address(intruder), 1 ether);
        RefundingTierMessenger stand = _refundingStand(0, address(intruder), 0);
        _unstakeAll();
        assertEq(stand.sent(), 2, "both lanes sent");
        assertTrue(stand.intruderRefused(), "intruder refused");
        assertEq(
            stand.intruderRevert(),
            abi.encodeWithSelector(VaipakamDiamond.NativeCoinRefused.selector, address(intruder), 1 wei)
        );
    }

    /// @dev Coin forced in during the call never reverts a delivered push:
    ///      the booked cost saturates at zero.
    function test_3970_forcedCoinDuringTheCall_costSaturatesAtZero() public {
        RefundingTierMessenger stand = _refundingStand(0, address(0), 1 ether);
        uint256 budgetBefore = pb.getProtocolBroadcastBudget();
        _unstakeAll();
        assertEq(stand.sent(), 2, "both lanes delivered");
        assertEq(pb.getProtocolBroadcastBudget(), budgetBefore, "nothing booked against the budget");
        assertEq(IERC20(address(vpfiToken)).balanceOf(user), STAKE + 1, "the action landed");
    }
}
