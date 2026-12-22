// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {LibTestPayout} from "./helpers/LibTestPayout.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";

import {VPFIToken} from "../src/token/VPFIToken.sol";
import {VPFIDiscountFacet} from "../src/facets/VPFIDiscountFacet.sol";
import {VPFIDiscountAccumulatorFacet} from "../src/facets/VPFIDiscountAccumulatorFacet.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {ProtocolBroadcastFacet} from "../src/facets/ProtocolBroadcastFacet.sol";
import {RewardReporterFacet} from "../src/facets/RewardReporterFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {CcipMessenger} from "../src/crosschain/CcipMessenger.sol";
import {VaipakamRewardMessenger} from "../src/crosschain/VaipakamRewardMessenger.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibTierRecord} from "../src/libraries/LibTierRecord.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {SettlementLegFacet} from "../src/facets/SettlementLegFacet.sol";
import {MockCcipRouter} from "./mocks/MockCcipRouter.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/// @dev Drives {LibTierRecord}'s transient queue outside a Diamond.
contract TierQueueHarness {
    function enqueueTwiceThenDrain(address a, address b) external returns (uint256 queued, address[] memory users) {
        LibTierRecord.enqueue(a);
        LibTierRecord.enqueue(b);
        LibTierRecord.enqueue(a);
        queued = LibTierRecord.pending();
        users = LibTierRecord.drain();
        LibTierRecord.enqueue(a); // a drained user may be queued again
        require(LibTierRecord.pending() == 1, "re-queue after drain");
        LibTierRecord.drain();
    }

    function pendingNow() external view returns (uint256) {
        return LibTierRecord.pending();
    }

    /// @dev #3669 — a nested bracket hands its notes to the outermost close.
    function deferNested(address a, address b)
        external
        returns (bool open, uint256 innerLen, address[] memory outer, bool openAfter)
    {
        LibTierRecord.beginDeferral();
        LibTierRecord.defer(a);
        LibTierRecord.beginDeferral();
        LibTierRecord.defer(b);
        LibTierRecord.defer(a);
        open = LibTierRecord.deferring();
        innerLen = LibTierRecord.endDeferral().length;
        outer = LibTierRecord.endDeferral();
        openAfter = LibTierRecord.deferring();
    }
}

/// @title TierRecordSeamTest
/// @notice #1820 — a user's VPFI tier record is refreshed wherever their
///         tracked VPFI changes, through one seam, and their tier is pushed
///         once per action, when the action releases the reentrancy guard.
contract TierRecordSeamTest is SetupTest {
    VPFIToken internal vpfiToken;
    MockCcipRouter internal router;
    CcipMessenger internal messenger;
    VaipakamRewardMessenger internal rewardMsgr;
    ProtocolBroadcastFacet internal pb;
    address internal user;

    uint256 internal constant MIRROR_A = 11_155_111;
    uint256 internal constant MIRROR_B = 421_614;
    uint64 internal constant SEL_A = 5009297550715157269;
    uint64 internal constant SEL_B = 3478487238524512106;
    bytes32 internal constant CHANNEL = keccak256("vaipakam.ccip.channel.vpfi-reward");
    uint256 internal constant STAKE = 500 ether;

    function setUp() public {
        setupHelper();
        user = makeAddr("user");
        pb = ProtocolBroadcastFacet(payable(address(diamond)));
    }

    /// @dev The canonical VPFI token and a two-lane push route, as on Base.
    function _wirePush() internal {
        VPFIToken impl = new VPFIToken();
        vpfiToken = VPFIToken(
            address(
                ERC1967Proxy(payable(ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(address(impl), abi.encodeCall(VPFIToken.initialize, (address(this), address(this), address(this)))))))
            )
        );
        VPFITokenFacet(address(diamond)).setCanonicalVPFIChain(true);
        VPFITokenFacet(address(diamond)).setVPFIToken(address(vpfiToken));
        VPFIDiscountFacet(address(diamond)).setVPFIDiscountRate(1e15);

        router = new MockCcipRouter();
        router.setFixedFee(0.01 ether);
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
        vm.stopPrank();
    }

    function _wireLane(uint256 chainId, uint64 sel) internal {
        address remote = makeAddr(string(abi.encode(chainId)));
        messenger.setChainSelector(chainId, sel);
        messenger.setRemoteMessenger(chainId, remote);
        messenger.setChannelPeer(CHANNEL, chainId, remote);
    }

    function _removeRoute(bytes4 selector) internal {
        bytes4[] memory sel = new bytes4[](1);
        sel[0] = selector;
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(0),
            action: IDiamondCut.FacetCutAction.Remove,
            functionSelectors: sel
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
    }

    // ─── The seam's fixed selectors ────────────────────────────────────

    function test_SelectorsPinnedToTheFacets() public pure {
        assertEq(LibTierRecord.SYNC_SELECTOR, VPFIDiscountAccumulatorFacet.syncTierRecord.selector, "sync");
        assertEq(LibTierRecord.FLUSH_SELECTOR, ProtocolBroadcastFacet.flushTierPushes.selector, "flush");
    }

    // ─── Push once, at the end of the action ───────────────────────────

    function test_GuardedAction_QueuesThenFlushesOnce() public {
        _wirePush();
        vm.expectCall(address(diamond), abi.encodeCall(VPFIDiscountAccumulatorFacet.syncTierRecord, (user)), 1);
        vm.expectCall(address(diamond), abi.encodeCall(ProtocolBroadcastFacet.flushTierPushes, ()), 1);
        vm.expectCall(address(diamond), abi.encodeCall(ProtocolBroadcastFacet.protocolBroadcastTierUpdate, (user)), 0);
        vm.prank(user);
        VPFIDiscountFacet(address(diamond)).depositVPFIToVault(STAKE);
    }

    function test_Poke_RefreshesWithoutMovingVpfi_OnePushPerAction() public {
        _wirePush();
        vm.prank(user);
        VPFIDiscountFacet(address(diamond)).depositVPFIToVault(STAKE);
        vm.warp(block.timestamp + 3 days + 1);
        uint256 before = router.pendingCount();
        // Time alone lifted the tier; the poke refreshes with no balance write
        // and the guard's release commits the new tier once. It is a raise,
        // which the budget never pays (#1277), so both lanes stay owed.
        vm.expectCall(address(diamond), abi.encodeCall(ProtocolBroadcastFacet.flushTierPushes, ()), 1);
        vm.prank(user);
        VPFIDiscountFacet(address(diamond)).pokeMyTier();
        assertEq(router.pendingCount(), before, "a raise waits for a payer");
        // One paid delivery sends the one committed push on both lanes.
        vm.deal(user, 1 ether);
        vm.prank(user);
        ProtocolBroadcastFacet(payable(address(diamond))).deliverTierPush{value: 1 ether}(user);
        assertEq(router.pendingCount() - before, 2, "one push, both lanes");
    }

    /// @dev Two tier-balance writes in one action: the record sees the
    ///      trough (dayMin), and the tier is pushed once, at the end.
    function test_TwoWritesInOneAction_RecordSeesTrough_OnePush() public {
        _wirePush();
        vm.prank(user);
        VPFIDiscountFacet(address(diamond)).depositVPFIToVault(STAKE);
        vm.warp(block.timestamp + 1 days);

        vm.expectCall(address(diamond), abi.encodeCall(VPFIDiscountAccumulatorFacet.syncTierRecord, (user)), 2);
        vm.expectCall(address(diamond), abi.encodeCall(ProtocolBroadcastFacet.flushTierPushes, ()), 1);
        vm.expectCall(address(diamond), abi.encodeCall(ProtocolBroadcastFacet.protocolBroadcastTierUpdate, (user)), 0);
        TestMutatorFacet(address(diamond)).guardedVpfiOutAndBackRaw(user, 400 ether);

        (,, uint120 dayClose, uint120 dayMin) = TestMutatorFacet(address(diamond)).getStakeRollupStateRaw(user);
        assertEq(uint256(dayClose), STAKE, "close of day is the restored balance");
        assertEq(uint256(dayMin), STAKE - 400 ether, "the trough inside the action is recorded");
    }

    /// @dev #4184: an unchanged refresh queues a push only for a party with
    ///      a stake or a tier pushed before, so the holder stakes first.
    function _wirePushAndStake() internal {
        _wirePush();
        vm.prank(user);
        VPFIDiscountFacet(address(diamond)).depositVPFIToVault(STAKE);
    }

    function test_UnguardedRefresh_PushesInline() public {
        _wirePushAndStake();
        vm.expectCall(address(diamond), abi.encodeCall(ProtocolBroadcastFacet.protocolBroadcastTierUpdate, (user)), 1);
        vm.expectCall(address(diamond), abi.encodeCall(ProtocolBroadcastFacet.flushTierPushes, ()), 0);
        TestMutatorFacet(address(diamond)).refreshTierRecordRaw(user);
    }

    function test_NoMessenger_RecordsWithoutPushOrQueue() public {
        vm.expectCall(address(diamond), abi.encodeCall(ProtocolBroadcastFacet.protocolBroadcastTierUpdate, (user)), 0);
        vm.expectCall(address(diamond), abi.encodeCall(ProtocolBroadcastFacet.flushTierPushes, ()), 0);
        TestMutatorFacet(address(diamond)).refreshTierRecordRaw(user);
    }

    // ─── Missing routes ────────────────────────────────────────────────

    function test_MissingPushHost_RevertsByName() public {
        _wirePushAndStake();
        _removeRoute(ProtocolBroadcastFacet.protocolBroadcastTierUpdate.selector);
        vm.expectRevert(VPFIDiscountAccumulatorFacet.TierPushHostMissing.selector);
        TestMutatorFacet(address(diamond)).refreshTierRecordRaw(user);
    }

    function test_MissingAccumulator_RecordsNothing() public {
        _removeRoute(VPFIDiscountAccumulatorFacet.syncTierRecord.selector);
        TestMutatorFacet(address(diamond)).refreshTierRecordRaw(user); // no revert
    }

    function test_SyncTierRecord_OnlyInternal() public {
        vm.expectRevert();
        VPFIDiscountAccumulatorFacet(address(diamond)).syncTierRecord(user);
        vm.expectRevert();
        pb.flushTierPushes();
    }

    // ─── The queue ─────────────────────────────────────────────────────

    function test_Queue_DedupesAndDrains() public {
        TierQueueHarness h = new TierQueueHarness();
        address a = makeAddr("a");
        address b = makeAddr("b");
        (uint256 queued, address[] memory users) = h.enqueueTwiceThenDrain(a, b);
        assertEq(queued, 2, "a user is queued once");
        assertEq(users.length, 2, "drained both");
        assertEq(users[0], a, "first queued first");
        assertEq(users[1], b, "second");
        assertEq(h.pendingNow(), 0, "empty after the action");
    }

    // ─── Deferral (#3669) ──────────────────────────────────────────────

    function test_Deferral_NestsAndHandsNotesToTheOutermostClose() public {
        TierQueueHarness h = new TierQueueHarness();
        address a = makeAddr("a");
        address b = makeAddr("b");
        (bool open, uint256 innerLen, address[] memory outer, bool openAfter) = h.deferNested(a, b);
        assertTrue(open, "open inside the bracket");
        assertEq(innerLen, 0, "an inner close returns nothing");
        assertEq(outer.length, 2, "the outer close returns each user once");
        assertEq(outer[0], a, "first noted first");
        assertEq(outer[1], b, "second");
        assertFalse(openAfter, "closed");
    }

    /// @dev A settlement leg's move runs under a fixed gas allowance. The
    ///      payee's tier record is 40 days stale, so its rollup rewrites
    ///      every day slot: inside the allowance that parked a deliverable
    ///      leg. The rollup now runs after the move, outside it.
    function test_SettlementLeg_StaleRecordRefreshesAfterTheMove_LegDelivers() public {
        _wirePush();
        address payee = makeAddr("payee");
        vpfiToken.transfer(payee, 100 ether);
        vpfiToken.transfer(user, 50 ether);
        vm.startPrank(payee);
        VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(true);
        IERC20(address(vpfiToken)).approve(address(diamond), type(uint256).max);
        VPFIDiscountFacet(address(diamond)).depositVPFIToVault(100 ether);
        vm.stopPrank();
        vm.warp(block.timestamp + 40 days);

        LibVaipakam.Loan memory loan;
        loan.id = 77;
        loan.lender = payee;
        loan.borrower = user;
        TestMutatorFacet(address(diamond)).setLoan(77, loan);

        vm.expectCall(address(diamond), abi.encodeCall(VPFIDiscountAccumulatorFacet.syncTierRecord, (payee)), 2);
        vm.prank(address(diamond));
        bool parked = SettlementLegFacet(address(diamond)).payLenderPayoffOrPark(
            LibVaipakam.LegTerms(77, 0, LibVaipakam.LegPurpose.Repayment, address(vpfiToken), 50 ether, 0),
            user,
            false,
            0,
            0
        );
        assertFalse(parked, "the leg is delivered");
        (,, uint120 dayClose,) = TestMutatorFacet(address(diamond)).getStakeRollupStateRaw(payee);
        assertEq(uint256(dayClose), 150 ether, "the payee's record carries the delivered VPFI");
    }

    // ─── Paths that used to leave the record stale ─────────────────────

    /// @dev Lending VPFI moves it into the lender's vault as offer escrow and
    ///      back on cancel; neither path stamped the record before #1820.
    function test_VpfiLendingOffer_CreateCancelWithdraw_RefreshTheRecord() public {
        VPFITokenFacet(address(diamond)).setCanonicalVPFIChain(true); // #4184: the record lives on Base only
        VPFITokenFacet(address(diamond)).setVPFIToken(mockERC20);
        uint256 amount = 1_000 ether;

        vm.expectCall(address(diamond), abi.encodeCall(VPFIDiscountAccumulatorFacet.syncTierRecord, (lender)));
        uint256 offerId = _postVpfiLenderOffer(amount);
        (,, uint120 dayClose,) = TestMutatorFacet(address(diamond)).getStakeRollupStateRaw(lender);
        assertEq(uint256(dayClose), amount, "record carries the escrowed VPFI");

        // #664 — the cancel cooldown applies to every fresh offer.
        vm.warp(block.timestamp + LibVaipakam.MIN_OFFER_CANCEL_DELAY);
        vm.prank(lender);
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);
        // #3744 — the refund stays in the lender's vault as its free balance,
        // so the VPFI the record carries has not moved.
        (,, dayClose,) = TestMutatorFacet(address(diamond)).getStakeRollupStateRaw(lender);
        assertEq(uint256(dayClose), amount, "the refund stays in the vault");

        vm.expectCall(address(diamond), abi.encodeCall(VPFIDiscountAccumulatorFacet.syncTierRecord, (lender)));
        LibTestPayout.withdrawAllFree(address(diamond), lender);
        (,, dayClose,) = TestMutatorFacet(address(diamond)).getStakeRollupStateRaw(lender);
        assertEq(uint256(dayClose), 0, "record follows the withdrawal");
    }

    function test_NonVpfiMovement_DoesNotRefresh() public {
        VPFITokenFacet(address(diamond)).setVPFIToken(mockCollateralERC20);
        vm.expectCall(address(diamond), abi.encodeCall(VPFIDiscountAccumulatorFacet.syncTierRecord, (lender)), 0);
        _postVpfiLenderOffer(1_000 ether); // lends mockERC20, which is not VPFI here
    }

    function _postVpfiLenderOffer(uint256 amount) internal returns (uint256 offerId) {
        vm.prank(lender);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: amount,
                interestRateBps: 500,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 1_800 ether,
                durationDays: 30,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: amount,
                interestRateBpsMax: 500,
                collateralAmountMax: 1_800 ether,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: false,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );
    }
}
