// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibStandingInstructions} from "../src/libraries/LibStandingInstructions.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {PartialWithdrawalFacet} from "../src/facets/PartialWithdrawalFacet.sol";
import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {StandingInstructionPlanFacet} from "../src/facets/StandingInstructionPlanFacet.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {BorrowingFacet} from "../src/facets/BorrowingFacet.sol";
import {SharedTopUpFacet} from "../src/facets/SharedTopUpFacet.sol";
import {PriceRecordFacet} from "../src/facets/PriceRecordFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibLiveOrder, ILiveOrderHost} from "../src/libraries/LibLiveOrder.sol";
import {LibTestStorageSlots} from "./helpers/LibTestStorageSlots.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/// @title SharedTopUpTest
/// @notice #4534 steps 1-2 — the shared top-up (VLT-159): a loan of a
///         borrowing below its trigger, with the collateral reserve short,
///         draws the shortfall from the borrowing's other loans, down to the
///         owner's keep level and never past the release limit of VLT-128.
///         Design: docs/DesignsAndPlans/BorrowingDesign.md §19.
contract SharedTopUpTest is SetupTest {
    uint256 internal constant WEAK = 1;
    uint256 internal constant STRONG = 2;
    uint8 internal constant COLLATERAL = 1;
    uint8 internal constant SHARED = 5;
    uint64 internal constant TRIGGER = 1.3e18;
    uint64 internal constant TARGET = 1.6e18;
    uint64 internal constant KEEP = 2.0e18;

    address internal runner = makeAddr("anyone");
    uint256 internal B;

    function setUp() public {
        setupHelper();
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        mockOraclePrice(mockCollateralERC20, 1_000 * 1e8, 8);
        _openLoan();
        _openLoan();
        vm.prank(borrower);
        B = BorrowingFacet(address(diamond)).openBorrowing(WEAK);
        vm.prank(borrower);
        BorrowingFacet(address(diamond)).gather(B, STRONG);
        vm.prank(borrower);
        StandingInstructionFacet(address(diamond)).setStandingInstructions(
            B, 0, StandingInstructionFacet.InstructionInput(TRIGGER, TARGET, false, false, 0)
        );
        vm.prank(owner);
        _st().setSharedTopUpEnabled(true);
        _twoCheckpoints();
    }

    // ─── Helpers ──────────────────────────────────────────────────────

    function _st() internal view returns (SharedTopUpFacet) {
        return SharedTopUpFacet(address(diamond));
    }

    function _coll(uint256 loanId) internal view returns (uint256) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId).collateralAmount;
    }

    function _openLoan() internal {
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(
            address(diamond),
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: 1000 ether,
                interestRateBps: 1200,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 5000 ether,
                durationDays: 90,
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
                amountMax: 1000 ether,
                interestRateBpsMax: 1200,
                collateralAmountMax: 5000 ether,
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
        _signAndAcceptOffer(borrower, borrowerPk, offerId);
    }

    function _assets() internal view returns (address[] memory a) {
        a = new address[](2);
        a[0] = mockCollateralERC20;
        a[1] = mockERC20;
    }

    function _twoCheckpoints() internal {
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(_assets());
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(_assets());
        vm.warp(vm.getBlockTimestamp() + 1 hours);
    }

    /// @dev An exact-argument health-factor mock for one loan (outranks the
    ///      shared selector-wide mock).
    function _mockHf(uint256 loanId, uint256 hf) internal {
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId), abi.encode(hf)
        );
    }

    function _fundReserve(uint256 amount) internal {
        ERC20Mock(mockCollateralERC20).mint(borrower, amount);
        vm.startPrank(borrower);
        IERC20(mockCollateralERC20).approve(address(diamond), amount);
        LibTestOfferPost.fundBorrowingReserve(address(diamond), B, 0, COLLATERAL, amount);
        vm.stopPrank();
    }

    function _turnOn(uint64 keep) internal {
        vm.prank(borrower);
        _st().setSharedTopUp(B, keep);
    }

    function _run() internal {
        vm.prank(runner);
        StandingInstructionFacet(address(diamond)).runCollateralTopUp(B);
    }

    function _need(uint256 hf) internal pure returns (uint256) {
        return (5000 ether * (TARGET - hf) + hf - 1) / hf;
    }

    // ─── Settings ─────────────────────────────────────────────────────

    function test_switchOff_refusesTurningOn_andMovesNothing() public {
        vm.prank(owner);
        _st().setSharedTopUpEnabled(false);
        vm.prank(borrower);
        vm.expectRevert(SharedTopUpFacet.SharedTopUpDisabled.selector);
        _st().setSharedTopUp(B, KEEP);

        // A setting made while on stays stored but moves nothing while off.
        vm.prank(owner);
        _st().setSharedTopUpEnabled(true);
        _turnOn(KEEP);
        vm.prank(owner);
        _st().setSharedTopUpEnabled(false);
        _mockHf(WEAK, 1.2e18);
        _mockHf(STRONG, 4e18);
        (SharedTopUpFacet.Move[] memory moves,) = _st().previewSharedTopUp(B);
        assertEq(moves.length, 0, "no move while the switch is off");
        // Turning off stays open whatever the switch.
        vm.prank(borrower);
        _st().clearSharedTopUp(B);
    }

    function test_set_refusals() public {
        uint64 floor = TARGET + LibVaipakam.STANDING_MIN_MARGIN_HF_DEFAULT;
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(SharedTopUpFacet.SharedTopUpKeepTooLow.selector, floor - 1, floor));
        _st().setSharedTopUp(B, floor - 1);
        vm.prank(lender);
        vm.expectPartialRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        _st().drawShared(B, lender);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(SharedTopUpFacet.SharedTopUpNotSet.selector, B));
        _st().clearSharedTopUp(B);

        vm.prank(borrower);
        StandingInstructionFacet(address(diamond)).clearStandingInstructions(B);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(SharedTopUpFacet.SharedTopUpNeedsTopUp.selector, B));
        _st().setSharedTopUp(B, KEEP);
    }

    function _version() internal view returns (uint64) {
        return BorrowingFacet(address(diamond)).getBorrowing(B).settingsVersion;
    }

    /// @dev Every settings event, each with its values: the switch, turning
    ///      the shared top-up on (immediate), and turning it off.
    function test_settingsEvents_carryTheirValues() public {
        vm.expectEmit(address(diamond));
        emit SharedTopUpFacet.SharedTopUpEnabledSet(false, owner);
        vm.prank(owner);
        _st().setSharedTopUpEnabled(false);
        vm.expectEmit(address(diamond));
        emit SharedTopUpFacet.SharedTopUpEnabledSet(true, owner);
        vm.prank(owner);
        _st().setSharedTopUpEnabled(true);

        uint64 v = _version();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit SharedTopUpFacet.SharedTopUpSet(B, borrower, borrower, KEEP, v + 1);
        _turnOn(KEEP);

        vm.expectEmit(true, true, true, true, address(diamond));
        emit SharedTopUpFacet.SharedTopUpCleared(B, borrower, borrower, v + 2);
        vm.prank(borrower);
        _st().clearSharedTopUp(B);
    }

    /// @dev On a protected account, turning it on is queued: the event names
    ///      the keep level and the time it takes effect.
    function test_changeQueued_carriesItsValues() public {
        address vault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(borrower);
        vm.mockCall(
            vault,
            abi.encodeWithSignature("protectionCore()"),
            abi.encode(true, false, uint32(1 days), borrower, false)
        );
        uint64 v = _version();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit SharedTopUpFacet.SharedTopUpChangeQueued(
            B, borrower, borrower, KEEP, uint64(vm.getBlockTimestamp() + 1 days), v + 1
        );
        _turnOn(KEEP);
    }

    /// @dev A move larger than the source loan's release limit (VLT-128),
    ///      read again at the move, is refused with the loan, the amount and
    ///      the limit; nothing moves.
    function test_move_overTheReleaseLimit_refused() public {
        _turnOn(KEEP);
        uint256 limit = PartialWithdrawalFacet(address(diamond)).calculateMaxWithdrawable(STRONG);
        uint256 collBefore = _coll(STRONG);
        SharedTopUpFacet.Move memory m = SharedTopUpFacet.Move({
            fromLoanId: STRONG, toLoanId: WEAK, amount: limit + 1, fromHfBefore: 0, toHfBefore: 0
        });
        vm.prank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(SharedTopUpFacet.SharedTopUpOverLimit.selector, STRONG, limit + 1, limit)
        );
        _st().moveShared(B, m, runner);
        assertEq(_coll(STRONG), collBefore, "nothing moved");
    }

    // ─── The move ─────────────────────────────────────────────────────

    /// @dev Reserve empty: the weak loan's whole need moves from the strong
    ///      loan, lien to lien in the owner's vault. The pledged total and
    ///      the vault's balance are unchanged; one event states the move.
    function test_move_reserveEmpty_drawsTheNeedFromTheStrongLoan() public {
        _turnOn(KEEP);
        _mockHf(WEAK, 1.2e18);
        _mockHf(STRONG, 4e18);
        uint256 need = _need(1.2e18);
        address vault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(borrower);
        uint256 vaultBal0 = IERC20(mockCollateralERC20).balanceOf(vault);
        uint256 pledged0 = CollateralConcentrationFacet(address(diamond)).getConcentration(mockCollateralERC20).pledged;

        vm.expectEmit(true, true, true, true, address(diamond));
        emit SharedTopUpFacet.SharedTopUpMoved(
            B, STRONG, WEAK, borrower, mockCollateralERC20, need, 4e18, 4e18, 1.2e18, 1.2e18,
            5000 ether - need, 5000 ether + need, runner
        );
        vm.prank(runner);
        StandingInstructionFacet(address(diamond)).runCollateralTopUp(B);

        assertEq(_coll(WEAK), 5000 ether + need, "the weak loan's lien took the need");
        assertEq(_coll(STRONG), 5000 ether - need, "the strong loan's lien gave it");
        assertEq(IERC20(mockCollateralERC20).balanceOf(vault), vaultBal0, "no token moved");
        assertEq(
            CollateralConcentrationFacet(address(diamond)).getConcentration(mockCollateralERC20).pledged,
            pledged0,
            "the pledged total is unchanged"
        );
    }

    /// @dev Write a live grace-period order anyone posted on `loanId`.
    function _anyoneOrder(uint256 loanId) internal {
        vm.store(address(diamond), LibTestStorageSlots.intentCommit(loanId), keccak256("order"));
        uint256 end = vm.getBlockTimestamp() + 1 days;
        vm.store(address(diamond), LibTestStorageSlots.intentCommitDeadline(loanId), bytes32(end));
        vm.store(address(diamond), LibTestStorageSlots.graceSaleOrder(loanId), bytes32((uint256(1) << 128) | (end << 64)));
    }

    /// @dev The loan that receives is cured, so an order anyone posted on it
    ///      gives way, as to collateral added by hand.
    function test_move_anyoneOrderOnTheReceiver_givesWay() public {
        _turnOn(KEEP);
        _mockHf(WEAK, 1.2e18);
        _mockHf(STRONG, 4e18);
        uint256 need = _need(1.2e18);
        _anyoneOrder(WEAK);
        bytes memory clear = abi.encodeWithSelector(
            ILiveOrderHost.endOrderForStep.selector, WEAK, LibLiveOrder.OrderEnd.CollateralAdded
        );
        vm.mockCall(address(diamond), clear, "");
        vm.expectCall(address(diamond), clear);
        vm.prank(runner);
        StandingInstructionFacet(address(diamond)).runCollateralTopUp(B);
        assertEq(_coll(WEAK), 5000 ether + need, "topped up");
    }

    /// @dev Any live order keeps the giving loan's collateral where it is.
    function test_move_orderOnTheSource_givesNothing() public {
        _turnOn(KEEP);
        _mockHf(WEAK, 1.2e18);
        _mockHf(STRONG, 4e18);
        _anyoneOrder(STRONG);
        vm.prank(runner);
        StandingInstructionFacet(address(diamond)).runCollateralTopUp(B);
        assertEq(_coll(STRONG), 5000 ether, "the source keeps its collateral");
        assertEq(_coll(WEAK), 5000 ether, "nothing moved");
    }

    /// @dev The exit instruction's "top-up acts first" check reads
    ///      topUpNowFor: with the reserve empty, the shared draw is what the
    ///      walk would add, so it counts (#4882 r1, ExitBeforeLiquidation
    ///      §4.1). With a reserve, the two are summed and capped at the need.
    function test_topUpNowFor_countsTheSharedDraw() public {
        StandingInstructionPlanFacet plan = StandingInstructionPlanFacet(address(diamond));
        _mockHf(WEAK, 1.2e18);
        _mockHf(STRONG, 4e18);
        assertEq(plan.topUpNowFor(B, WEAK), 0, "shared off: nothing");
        assertFalse(plan.topUpLiftsTo(B, WEAK, TARGET), "shared off: a sale need not wait");
        _turnOn(KEEP);
        uint256 need = _need(1.2e18);
        assertEq(plan.topUpNowFor(B, WEAK), need, "reserve empty: the shared draw");
        // Both exit planners ask this read: the draw alone mends the loan, so
        // no sale runs before it.
        assertTrue(plan.topUpLiftsTo(B, WEAK, TARGET), "the draw alone reaches the target");
        _fundReserve(500 ether);
        assertEq(plan.topUpNowFor(B, WEAK), need, "both: capped at the need");
        assertEq(plan.topUpNowFor(B, STRONG), 0, "a source is not topped up");
    }

    /// @dev The shared draw is planned as the walk runs it, AFTER the
    ///      reserve's adds (Codex #4882 r3): a weaker loan the reserve mends
    ///      leaves the draw, so the source's room goes to the next loan in
    ///      need, and `topUpNowFor` says so for that loan.
    function test_topUpNowFor_sharedPlannedAfterTheReserve() public {
        _openLoan();
        uint256 third = 3;
        vm.prank(borrower);
        BorrowingFacet(address(diamond)).gather(B, third);
        _mockHf(WEAK, 1.0e18);
        _mockHf(third, 1.2e18);
        _mockHf(STRONG, 4e18);
        _turnOn(KEEP);

        // Before the reserve, the draw serves the weakest loan first and the
        // source cannot also reach the second.
        (SharedTopUpFacet.Move[] memory before,) = _st().previewSharedTopUp(B);
        uint256 intoThird;
        for (uint256 i; i < before.length; ++i) if (before[i].toLoanId == third) intoThird += before[i].amount;
        uint256 room;
        for (uint256 i; i < before.length; ++i) room += before[i].amount;
        assertLt(room, _need(1.0e18) + _need(1.2e18), "the source cannot serve both");

        // The reserve covers the weakest loan whole.
        _fundReserve(_need(1.0e18));
        StandingInstructionPlanFacet plan = StandingInstructionPlanFacet(address(diamond));
        assertEq(plan.topUpNowFor(B, WEAK), _need(1.0e18), "the reserve mends the weakest");
        uint256 expectThird = room < _need(1.2e18) ? room : _need(1.2e18);
        assertGt(expectThird, intoThird, "the room the weakest no longer takes");
        assertEq(plan.topUpNowFor(B, third), expectThird, "the draw serves the next loan in need");
    }

    /// @dev The reserve acts first; the shared step takes only the rest.
    function test_move_reserveFirst_thenTheRest() public {
        _fundReserve(500 ether);
        _turnOn(KEEP);
        _mockHf(WEAK, 1.2e18);
        _mockHf(STRONG, 4e18);
        _run();
        // The reserve's 500 went in first. The shared step then re-reads the
        // need on the collateral as it stands (5,500) at the health factor
        // the mock holds at 1.2: the order is what this pins.
        uint256 hf = 1.2e18;
        uint256 need = (5500 ether * (uint256(TARGET) - hf) + hf - 1) / hf;
        assertEq(_coll(WEAK), 5000 ether + 500 ether + need, "reserve first, then the shared move");
        assertEq(_coll(STRONG), 5000 ether - need);
    }

    /// @dev Nothing to run is decided over both steps (#4534 root check): a
    ///      second run in the block, after the reserve topped the weak loan
    ///      up without reaching target, finds the reserve's plan empty (the
    ///      loan is inside its interval) while the shared step would still
    ///      draw into it. The walk runs instead of refusing.
    function test_reservePlanEmpty_sharedStillMoves_walkRuns() public {
        _fundReserve(100 ether);
        _mockHf(WEAK, 1.2e18);
        _mockHf(STRONG, 4e18);
        _run();
        assertEq(_coll(WEAK), 5100 ether, "the reserve went in, short of target");
        (StandingInstructionPlanFacet.TopUpItem[] memory items, StandingInstructionPlanFacet.WalkSkip[] memory skips) =
            StandingInstructionPlanFacet(address(diamond)).previewCollateralTopUp(B);
        assertEq(items.length + skips.length, 0, "the reserve's plan leaves the loan out now");

        _turnOn(KEEP);
        (SharedTopUpFacet.Move[] memory moves,) = _st().previewSharedTopUp(B);
        assertEq(moves.length, 1, "the shared step would draw into it");
        _run();
        assertGt(_coll(WEAK), 5100 ether, "the shared step moved");
    }

    /// @dev With neither step moving anything, the walk still refuses.
    function test_nothingInEitherPlan_refuses() public {
        _turnOn(KEEP);
        _mockHf(WEAK, 2e18);
        _mockHf(STRONG, 4e18);
        vm.prank(runner);
        vm.expectRevert(
            abi.encodeWithSelector(StandingInstructionFacet.NothingToRun.selector, B, uint8(1))
        );
        StandingInstructionFacet(address(diamond)).runCollateralTopUp(B);
    }

    /// @dev The source gives only down to the keep level, at the lower of
    ///      the price now and the last checkpoint.
    function test_move_stopsAtTheKeepLevel() public {
        _turnOn(KEEP);
        _mockHf(WEAK, 1.2e18);
        _mockHf(STRONG, 2.1e18);
        uint256 room = 5000 ether * (2.1e18 - uint256(KEEP)) / 2.1e18;
        assertLt(room, _need(1.2e18));
        (SharedTopUpFacet.Move[] memory moves,) = _st().previewSharedTopUp(B);
        assertEq(moves.length, 1);
        assertEq(moves[0].amount, room, "down to the keep level, no further");

        // The collateral reads 0.5% higher now than at the last checkpoint:
        // the keep level is applied at the lower (checkpoint) reading, so the
        // room shrinks.
        mockOraclePrice(mockCollateralERC20, 1_005 * 1e8, 8);
        (moves,) = _st().previewSharedTopUp(B);
        assertEq(moves.length, 1);
        assertLt(moves[0].amount, room, "sized at the lower reading");
    }

    /// @dev The release limit of VLT-128 bounds the source even above the
    ///      keep level (VLT-159 test owed: a move at the VLT-128 limit).
    function test_move_stopsAtTheReleaseLimit() public {
        _turnOn(KEEP);
        _mockHf(WEAK, 1.2e18);
        _mockHf(STRONG, 4e18);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(PartialWithdrawalFacet.calculateMaxWithdrawable.selector, STRONG),
            abi.encode(uint256(100 ether))
        );
        _run();
        assertEq(_coll(STRONG), 4900 ether, "exactly the release limit");
        assertEq(_coll(WEAK), 5100 ether);
    }

    function test_noSource_isReported() public {
        _turnOn(KEEP);
        _mockHf(WEAK, 1.2e18);
        _mockHf(STRONG, 1.9e18); // below the keep level
        vm.expectEmit(true, true, false, true, address(diamond));
        emit SharedTopUpFacet.StandingInstructionSkipped(
            WEAK, SHARED, LibStandingInstructions.SKIP_NO_SOURCE, _need(1.2e18), runner
        );
        vm.prank(runner);
        StandingInstructionFacet(address(diamond)).runCollateralTopUp(B);
        assertEq(_coll(STRONG), 5000 ether);
    }

    function test_notCalm_movesNothing() public {
        _turnOn(KEEP);
        _mockHf(WEAK, 1.2e18);
        _mockHf(STRONG, 4e18);
        mockOraclePrice(mockCollateralERC20, 700 * 1e8, 8);
        (SharedTopUpFacet.Move[] memory moves, SharedTopUpFacet.Skip[] memory skips) = _st().previewSharedTopUp(B);
        assertEq(moves.length, 0);
        assertEq(skips.length, 1);
        assertEq(skips[0].reason, LibStandingInstructions.SKIP_NOT_CALM);
    }

    function test_flaggedOwner_movesNothing() public {
        _turnOn(KEEP);
        MockSanctionsList list = new MockSanctionsList();
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
        list.setFlagged(borrower, true);
        _mockHf(WEAK, 1.2e18);
        _mockHf(STRONG, 4e18);
        (SharedTopUpFacet.Move[] memory moves, SharedTopUpFacet.Skip[] memory skips) = _st().previewSharedTopUp(B);
        assertEq(moves.length, 0);
        assertEq(skips[0].reason, LibStandingInstructions.SKIP_SANCTIONED);
    }

    /// @dev No ping-pong: a loan drawn into is no source for one interval.
    function test_noPingPong_drawnIntoIsNoSourceForAnInterval() public {
        _turnOn(KEEP);
        _mockHf(WEAK, 1.2e18);
        _mockHf(STRONG, 4e18);
        _run();
        // Now the roles flip; the loan just drawn into may not give.
        vm.warp(vm.getBlockTimestamp() + 10 minutes);
        _mockHf(WEAK, 4e18);
        _mockHf(STRONG, 1.2e18);
        (SharedTopUpFacet.Move[] memory moves, SharedTopUpFacet.Skip[] memory skips) = _st().previewSharedTopUp(B);
        assertEq(moves.length, 0, "the loan drawn into gives nothing within the interval");
        assertEq(skips[0].reason, LibStandingInstructions.SKIP_NO_SOURCE);
    }

    /// @dev Any lock of the owner's account after the setting ends it.
    function test_lockGenerationChange_endsTheSetting() public {
        _turnOn(KEEP);
        _mockHf(WEAK, 1.2e18);
        _mockHf(STRONG, 4e18);
        vm.mockCall(
            address(diamond), abi.encodeWithSignature("lockGenerationOf(address)", borrower), abi.encode(uint256(7))
        );
        (SharedTopUpFacet.Move[] memory moves,) = _st().previewSharedTopUp(B);
        assertEq(moves.length, 0);
        SharedTopUpFacet.SharedTopUpView memory v = _st().getSharedTopUp(B);
        assertTrue(v.lapsed);
        assertFalse(v.inForce.on);
        (bool on,,) = _st().sharedTopUpCoverOf(STRONG);
        assertFalse(on);
    }

    /// @dev On a protected account, turning it on waits the delay; raising
    ///      the keep level is immediate.
    function test_protectedAccount_turningOnWaits() public {
        address vault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(borrower);
        vm.mockCall(
            vault,
            abi.encodeWithSignature("protectionCore()"),
            abi.encode(true, false, uint32(1 days), borrower, false)
        );
        _turnOn(KEEP);
        SharedTopUpFacet.SharedTopUpView memory v = _st().getSharedTopUp(B);
        assertFalse(v.inForce.on, "waits the delay");
        assertEq(v.pendingAt, uint64(vm.getBlockTimestamp() + 1 days));
        (bool on,, uint64 keep) = _st().sharedTopUpCoverOf(STRONG);
        assertTrue(on, "the lender is told from when it waits");
        assertEq(keep, KEEP);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        assertTrue(_st().getSharedTopUp(B).inForce.on);
        vm.prank(borrower);
        _st().setSharedTopUp(B, KEEP + 0.5e18);
        assertEq(_st().getSharedTopUp(B).inForce.keepHf, KEEP + 0.5e18, "raising applies now");
    }

    function test_cover_isShownToTheSourceLender() public {
        (bool on, uint256 b, uint64 keep) = _st().sharedTopUpCoverOf(STRONG);
        assertFalse(on);
        _turnOn(KEEP);
        (on, b, keep) = _st().sharedTopUpCoverOf(STRONG);
        assertTrue(on);
        assertEq(b, B);
        assertEq(keep, KEEP);
        vm.prank(borrower);
        _st().clearSharedTopUp(B);
        (on,,) = _st().sharedTopUpCoverOf(STRONG);
        assertFalse(on, "clearing is immediate");
    }
}
