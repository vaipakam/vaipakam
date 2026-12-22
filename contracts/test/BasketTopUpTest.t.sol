// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {BasketSaleTestHost} from "./BasketSaleTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../src/libraries/LibLoanCollateral.sol";
import {LibStandingInstructions} from "../src/libraries/LibStandingInstructions.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {SharedTopUpFacet} from "../src/facets/SharedTopUpFacet.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {StandingInstructionPlanFacet} from "../src/facets/StandingInstructionPlanFacet.sol";
import {ReserveRefillFacet} from "../src/facets/ReserveRefillFacet.sol";
import {LibVaultCommitmentTypes} from "../src/vault/LibVaultCommitmentTypes.sol";
import {BorrowingFacet} from "../src/facets/BorrowingFacet.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {BasketExitPlanFacet} from "../src/facets/BasketExitPlanFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {IBasketHealth} from "../src/interfaces/IBasketHealth.sol";
import {IBasketLienHost} from "../src/interfaces/IBasketLienHost.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Vm} from "forge-std/Vm.sol";

/// @title BasketTopUpTest
/// @notice #4537 part A4 — the standing top-up on a basket loan (design
///         ruling 2026-12-20, point 2): the basket borrowing holds one loan,
///         its collateral reserve holds the one leg its owner names, the run
///         reads the basket health factor for the trigger and the target and
///         sizes the add to the named leg by that leg's guarded value times
///         its line, the add raises the leg and its lien (part B's seam), and
///         a leg the price reader cannot value is skipped with its reason.
contract BasketTopUpTest is SetupTest {
    uint256 internal constant LOAN = 1;
    uint256 internal constant PLEDGED_A = 5000 ether;
    uint256 internal constant PLEDGED_B = 5000 ether;
    uint8 internal constant COLLATERAL = 1;
    uint8 internal constant PAYMENT = 0;
    uint64 internal constant TRIGGER = 1.4e18;
    uint64 internal constant TARGET = 1.8e18;
    address internal constant RUNNER = address(0xBEEF);

    address internal tokB;

    event LegLienAdded(uint256 loanId, uint256 legIndex, uint256 amount);

    function setUp() public {
        setupHelper();
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        tokB = address(new ERC20Mock("BasketLegB", "BLB", 18));
        mockOraclePrice(mockCollateralERC20, 400 * 1e8, 8);
        mockOraclePrice(tokB, 100 * 1e8, 8);
        mockOracleLiquidity(tokB, LibVaipakam.LiquidityStatus.Liquid);
        _cutHost();
        _createLoan();
        _toBasket(LOAN);
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    function _cutHost() internal {
        BasketSaleTestHost host = new BasketSaleTestHost();
        bytes4[] memory sel = new bytes4[](1);
        sel[0] = BasketSaleTestHost.convertToBasket.selector;
        // #4537 part B — CollateralLienFacet routes the lien seam; this
        // suite's stubs replace it to observe the calls on a seeded basket
        // that has no basket lien.
        bytes4[] memory seam = new bytes4[](3);
        seam[0] = IBasketLienHost.decrementBasketLegLien.selector;
        seam[1] = IBasketLienHost.incrementBasketLegLien.selector;
        seam[2] = IBasketLienHost.consolidateBasketLegs.selector;
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](2);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(host), action: IDiamondCut.FacetCutAction.Add, functionSelectors: sel
        });
        cuts[1] = IDiamondCut.FacetCut({
            facetAddress: address(host), action: IDiamondCut.FacetCutAction.Replace, functionSelectors: seam
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
    }

    function _toBasket(uint256 loanId) internal {
        _deposit(tokB, PLEDGED_B);
        LibVaipakam.BasketLeg[] memory legs = new LibVaipakam.BasketLeg[](2);
        legs[0] = LibVaipakam.BasketLeg(mockCollateralERC20, PLEDGED_A, 0, 0, 0);
        legs[1] = LibVaipakam.BasketLeg(tokB, PLEDGED_B, 0, 0, 0);
        BasketSaleTestHost(address(diamond)).convertToBasket(loanId, legs);
    }

    function _deposit(address token, uint256 amount) internal {
        ERC20Mock(token).mint(borrower, amount);
        vm.startPrank(borrower);
        IERC20(token).approve(address(diamond), amount);
        VaultDepositoryFacet(address(diamond)).depositToVault(uint8(LibVaipakam.AssetType.ERC20), token, 0, amount);
        vm.stopPrank();
    }

    function _createLoan() internal returns (uint256 loanId) {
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
                collateralAmount: PLEDGED_A,
                durationDays: 90,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: true,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: 1000 ether,
                interestRateBpsMax: 1200,
                collateralAmountMax: PLEDGED_A,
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
        loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);
    }

    function _si() internal view returns (StandingInstructionFacet) {
        return StandingInstructionFacet(address(diamond));
    }

    function _open() internal returns (uint256 b) {
        vm.prank(borrower);
        b = BorrowingFacet(address(diamond)).openBorrowing(LOAN);
    }

    function _nameLeg(uint256 b, address asset) internal {
        vm.prank(borrower);
        _si().setReserveLeg(b, 0, asset);
    }

    function _fund(uint256 b, uint256 amount) internal {
        ERC20Mock(tokB).mint(borrower, amount);
        vm.startPrank(borrower);
        IERC20(tokB).approve(address(diamond), amount);
        LibTestOfferPost.fundBorrowingReserve(address(diamond), b, 0, COLLATERAL, amount);
        vm.stopPrank();
    }

    function _setTopUp(uint256 b) internal {
        vm.prank(borrower);
        _si().setStandingInstructions(b, 0, StandingInstructionFacet.InstructionInput(TRIGGER, TARGET, false, false, 0));
    }

    /// @dev Ready: borrowing opened, leg B named, `reserve` of it funded, the
    ///      top-up set.
    function _ready(uint256 reserve) internal returns (uint256 b) {
        b = _open();
        _nameLeg(b, tokB);
        _fund(b, reserve);
        _setTopUp(b);
    }

    /// @dev Prices that leave the basket below the trigger and above one.
    function _drop() internal {
        mockOraclePrice(mockCollateralERC20, 210 * 1e8, 8);
        mockOraclePrice(tokB, 50 * 1e8, 8);
    }

    function _hf() internal view returns (uint256 hf) {
        (hf,,) = IBasketHealth(address(diamond)).basketHealthFactor(LOAN);
    }

    function _legB() internal view returns (uint256) {
        (, LibVaipakam.BasketLeg[] memory legs) = BasketFacet(address(diamond)).getLoanCollateral(LOAN);
        return legs[1].amount;
    }

    function _reserve(uint256 b) internal view returns (StandingInstructionPlanFacet.ReserveView memory) {
        return StandingInstructionPlanFacet(address(diamond)).getBorrowingReserve(b, borrower);
    }

    function _skipReason(Vm.Log[] memory logs) internal view returns (uint256 n, uint8 reason) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(diamond) || logs[i].topics.length == 0) continue;
            if (logs[i].topics[0] != StandingInstructionFacet.StandingInstructionSkipped.selector) continue;
            ++n;
            (reason,,) = abi.decode(logs[i].data, (uint8, uint256, address));
        }
    }

    // ─── The reserve leg ──────────────────────────────────────────────────

    /// @notice The owner names one of the loan's legs; the reserve view and
    ///         the event name it, and the settings version rises.
    function test_reserveLeg_namesALeg() public {
        uint256 b = _open();
        vm.expectEmit(true, true, false, false, address(diamond));
        emit StandingInstructionFacet.ReserveLegSet(b, borrower, borrower, tokB, 0);
        _nameLeg(b, tokB);
        assertEq(_reserve(b).collateralAsset, tokB, "the reserve holds leg B");
    }

    /// @notice Named by the loan, the leg is set in one step: the loan's
    ///         borrowing is opened in the same call and returned.
    function test_reserveLeg_byLoanOpensTheBorrowing() public {
        assertEq(BorrowingFacet(address(diamond)).borrowingOf(LOAN), 0, "no borrowing yet");
        vm.prank(borrower);
        uint256 b = _si().setReserveLeg(0, LOAN, tokB);
        assertGt(b, 0);
        assertEq(BorrowingFacet(address(diamond)).borrowingOf(LOAN), b, "the loan counts in it");
        assertEq(_reserve(b).collateralAsset, tokB, "the reserve holds leg B");
        // Named again by the loan, the same borrowing is used.
        vm.prank(borrower);
        assertEq(_si().setReserveLeg(0, LOAN, tokB), b);
    }

    /// @notice An asset that is no leg of the loan is refused.
    function test_reserveLeg_refusesANonLeg() public {
        uint256 b = _open();
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(StandingInstructionFacet.ReserveLegInvalid.selector, b, mockERC20));
        _si().setReserveLeg(b, 0, mockERC20);
    }

    /// @notice Only the borrowing's owner (its manager) names the leg.
    function test_reserveLeg_ownerOnly() public {
        uint256 b = _open();
        vm.prank(lender);
        vm.expectRevert();
        _si().setReserveLeg(b, 0, tokB);
    }

    /// @notice The leg changes only while the reserve is empty, so a reserve
    ///         never holds two assets.
    function test_reserveLeg_lockedWhileFunded() public {
        uint256 b = _open();
        _nameLeg(b, tokB);
        _fund(b, 100 ether);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(StandingInstructionFacet.ReserveLegInUse.selector, b, 100 ether));
        _si().setReserveLeg(b, 0, mockCollateralERC20);
    }

    /// @notice A basket borrowing's collateral reserve is not offered until
    ///         its leg is named.
    function test_fund_refusedBeforeTheLegIsNamed() public {
        uint256 b = _open();
        ERC20Mock(tokB).mint(borrower, 1 ether);
        vm.startPrank(borrower);
        IERC20(tokB).approve(address(diamond), 1 ether);
        vm.expectRevert(abi.encodeWithSelector(StandingInstructionFacet.LoanReserveNotOffered.selector, b, COLLATERAL));
        LibTestOfferPost.fundBorrowingReserve(address(diamond), b, 0, COLLATERAL, 1 ether);
        vm.stopPrank();
    }

    // ─── Setting ──────────────────────────────────────────────────────────

    /// @notice The top-up on a basket needs the reserve leg named first.
    function test_set_needsTheLeg() public {
        uint256 b = _open();
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(StandingInstructionFacet.ReserveLegNotSet.selector, b));
        _si().setStandingInstructions(b, 0, StandingInstructionFacet.InstructionInput(TRIGGER, TARGET, false, false, 0));
    }

    /// @notice The due-date repayment is carried beside the top-up. The
    ///         interest payment is refused here only because this loan has no
    ///         payment periods, as on any loan ({BasketRepayTest} runs both).
    function test_set_paymentsCarried() public {
        uint256 b = _open();
        _nameLeg(b, tokB);
        vm.startPrank(borrower);
        _si().setStandingInstructions(b, 0, StandingInstructionFacet.InstructionInput(TRIGGER, TARGET, false, true, 0));
        vm.expectRevert(abi.encodeWithSelector(StandingInstructionFacet.StandingInstructionNotOffered.selector, LOAN, uint8(2)));
        _si().setStandingInstructions(b, 0, StandingInstructionFacet.InstructionInput(TRIGGER, TARGET, true, false, 0));
        vm.stopPrank();
    }

    /// @notice A basket borrowing with the top-up set holds one loan: a second
    ///         basket loan of the same owner and lending asset cannot carry it.
    function test_set_oneLoanOnly() public {
        uint256 b = _ready(100 ether);
        uint256 second = _createLoan();
        _toBasket(second);
        vm.expectRevert(abi.encodeWithSelector(StandingInstructionFacet.BasketBorrowingOneLoan.selector, b, second));
        _si().requireInstructionsCarriable(b, second);
    }

    // ─── The run ──────────────────────────────────────────────────────────

    /// @notice Above the trigger there is nothing to run.
    function test_run_nothingAboveTheTrigger() public {
        uint256 b = _ready(10_000 ether);
        assertGt(_hf(), TRIGGER, "healthy");
        vm.prank(RUNNER);
        vm.expectRevert(
            abi.encodeWithSelector(StandingInstructionFacet.NothingToRun.selector, b, LibStandingInstructions.INSTRUCTION_TOP_UP)
        );
        _si().runCollateralTopUp(b);
    }

    /// @notice Below the trigger the run adds the planned amount of the named
    ///         leg from the reserve: the leg rises by it, the lien is raised
    ///         on that leg, the basket health factor reaches the target, and
    ///         the one event names the leg, the amount and both health factors.
    function test_run_addsTheNamedLegToTheTarget() public {
        uint256 b = _ready(100_000 ether);
        _drop();
        uint256 hfBefore = _hf();
        assertLt(hfBefore, TRIGGER, "below the trigger");
        uint256 planned = StandingInstructionPlanFacet(address(diamond)).topUpNowFor(b, LOAN);
        assertGt(planned, 0, "a top-up is planned");
        assertLt(planned, 100_000 ether, "the need, not the reserve, sizes it");
        uint256 legBefore = _legB();

        vm.recordLogs();
        vm.expectEmit(address(diamond));
        emit LegLienAdded(LOAN, 1, planned);
        vm.prank(RUNNER);
        _si().runCollateralTopUp(b);

        assertEq(_legB(), legBefore + planned, "leg B rose by the plan");
        uint256 hfAfter = _hf();
        assertGe(hfAfter, TARGET, "the target is reached");
        assertLt(hfAfter, TARGET + 0.001e18, "and not far past it");
        assertEq(_reserve(b).collateralReserve, 100_000 ether - planned, "the reserve paid it");

        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 n;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length == 0 || logs[i].topics[0] != StandingInstructionFacet.BasketLegTopUpRun.selector) {
                continue;
            }
            ++n;
            (, address asset, uint256 idx, uint256 amount, uint256 newLeg, uint256 hb, uint256 ha, uint256 left,) = abi
                .decode(
                logs[i].data, (address, address, uint256, uint256, uint256, uint256, uint256, uint256, address)
            );
            assertEq(asset, tokB, "event: the leg's asset");
            assertEq(idx, 1, "event: the leg's index");
            assertEq(amount, planned, "event: the amount");
            assertEq(newLeg, legBefore + planned, "event: the leg after");
            assertEq(hb, hfBefore, "event: health before");
            assertEq(ha, hfAfter, "event: health after");
            assertEq(left, 100_000 ether - planned, "event: the reserve left");
        }
        assertEq(n, 1, "one event");
        (uint256 skips,) = _skipReason(logs);
        assertEq(skips, 0, "no skip");
    }

    /// @notice A reserve short of the need gives what it holds.
    function test_run_shortReserveGivesWhatItHolds() public {
        uint256 b = _ready(10 ether);
        _drop();
        uint256 legBefore = _legB();
        vm.prank(RUNNER);
        _si().runCollateralTopUp(b);
        assertEq(_legB(), legBefore + 10 ether, "all of the reserve");
        assertEq(_reserve(b).collateralReserve, 0, "the reserve is empty");
    }

    /// @notice A loan tops up at most once per interval.
    function test_run_oncePerInterval() public {
        uint256 b = _ready(10 ether);
        _drop();
        vm.prank(RUNNER);
        _si().runCollateralTopUp(b);
        _fund(b, 10 ether);
        vm.prank(RUNNER);
        vm.expectRevert(
            abi.encodeWithSelector(StandingInstructionFacet.NothingToRun.selector, b, LibStandingInstructions.INSTRUCTION_TOP_UP)
        );
        _si().runCollateralTopUp(b);
    }

    /// @notice A leg the price reader cannot value is skipped with its
    ///         reason, and nothing moves.
    function test_run_unpricedLegIsSkipped() public {
        uint256 b = _ready(10_000 ether);
        _drop();
        uint256 legBefore = _legB();
        vm.mockCallRevert(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, tokB),
            "no price"
        );
        vm.recordLogs();
        vm.prank(RUNNER);
        _si().runCollateralTopUp(b);
        (uint256 n, uint8 reason) = _skipReason(vm.getRecordedLogs());
        assertEq(n, 1, "one skip");
        assertEq(reason, LibStandingInstructions.SKIP_PRICE_UNAVAILABLE, "for the price");
        assertEq(_legB(), legBefore, "nothing moved");
        assertEq(_reserve(b).collateralReserve, 10_000 ether, "the reserve is whole");
    }

    /// @notice A basket borrowing holds one loan, so it has no other loan to
    ///         draw from: the shared top-up is refused by name, and the
    ///         walk's sizing stays the reserve's own with the switch on.
    function test_sharedTopUp_refusedOnABasket() public {
        uint256 b = _ready(10 ether);
        vm.prank(owner);
        SharedTopUpFacet(address(diamond)).setSharedTopUpEnabled(true);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(LibLoanCollateral.BasketNotSupported.selector, SharedTopUpFacet.setSharedTopUp.selector)
        );
        SharedTopUpFacet(address(diamond)).setSharedTopUp(b, 3e18);
        _drop();
        assertEq(StandingInstructionPlanFacet(address(diamond)).topUpNowFor(b, LOAN), 10 ether, "the reserve alone");
    }

    // ─── The reserve refill (#4534 step 3b) ───────────────────────────────

    /// @dev Records the owner's refill rule on `b`'s reserve, for leg B.
    function _setRefillRule(uint256 b, uint256 targetHf) internal {
        vm.prank(owner);
        ReserveRefillFacet(address(diamond)).setReserveRefillEnabled(true);
        ReserveRefillFacet.RefillRuleInput memory r = ReserveRefillFacet.RefillRuleInput({
            triggerHf: TRIGGER,
            targetHf: targetHf,
            floor: 1_000 ether,
            maxPerRefill: 40_000 ether,
            maxPerWindow: 40_000 ether,
            endsAt: uint64(vm.getBlockTimestamp() + 30 days)
        });
        LibVaultCommitmentTypes.VaultProof memory p = LibTestOfferPost.signedRefillRule(
            address(diamond),
            borrower,
            borrowerPk,
            tokB,
            b,
            [r.triggerHf, r.targetHf, r.floor, r.maxPerRefill, r.maxPerWindow, uint256(r.endsAt)]
        );
        vm.prank(borrower);
        ReserveRefillFacet(address(diamond)).setRefillRule(b, r, p);
    }

    /// @notice A basket borrowing refills the leg its owner named, sized by
    ///         the basket's own health rule to the rule's target, and the walk
    ///         adds it to that leg in the same run.
    function test_refill_servesTheNamedLeg() public {
        uint256 b = _ready(10 ether);
        _deposit(tokB, 50_000 ether);
        _setRefillRule(b, 1.6e18);
        _drop();
        StandingInstructionPlanFacet plans = StandingInstructionPlanFacet(address(diamond));
        StandingInstructionPlanFacet.RefillPlan memory plan = plans.refillPlan(b);
        assertGt(plan.gap, 0, "a refill is due");
        assertEq(plan.amount, plan.gap, "the gap sets the amount");
        assertEq(plans.topUpNowFor(b, LOAN), plan.gap + 10 ether, "the whole walk: the reserve and its refill");
        assertTrue(plans.topUpLiftsTo(b, LOAN, 1.6e18), "the exit planners see the refill");
        uint256 legBefore = _legB();
        uint256 ownBefore = VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, tokB, 0);

        vm.prank(RUNNER);
        _si().runCollateralTopUp(b);

        assertEq(_legB(), legBefore + plan.gap + 10 ether, "the named leg took both");
        assertGe(_hf(), 1.6e18, "the rule's target is reached");
        assertLt(_hf(), 1.601e18, "and not passed");
        assertEq(_reserve(b).collateralReserve, 0, "nothing left over");
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, tokB, 0),
            ownBefore - plan.gap,
            "paid from the owner's own balance"
        );
    }

    /// @notice Naming another leg ends the rule signed for the one before: no
    ///         refill of the old asset, or of the new one, is due under it.
    function test_refill_anotherLegEndsTheRule() public {
        uint256 b = _open();
        _nameLeg(b, tokB);
        _setTopUp(b);
        _deposit(tokB, 50_000 ether);
        _setRefillRule(b, 1.6e18);
        // Naming the same leg again changes nothing.
        _nameLeg(b, tokB);
        StandingInstructionPlanFacet plans = StandingInstructionPlanFacet(address(diamond));
        _drop();
        assertFalse(plans.refillPlan(b).vault.rule.ended, "still in force");
        assertGt(plans.refillPlan(b).gap, 0, "and due");

        _nameLeg(b, mockCollateralERC20);
        assertTrue(plans.refillPlan(b).vault.rule.ended, "ended");
        assertEq(plans.refillPlan(b).gap, 0, "nothing due under it");
    }

    // ─── The top-up acts before an exit sale ──────────────────────────────

    function _lifts(uint256 b, uint256 level) internal view returns (bool) {
        return StandingInstructionPlanFacet(address(diamond)).topUpLiftsTo(b, LOAN, level);
    }

    function _exitSkip(uint64 level) internal view returns (uint8) {
        LibVaipakam.ExitSettings memory st = LibVaipakam.ExitSettings({
            form: LibVaipakam.EXIT_FORM_CLOSE, actInFastMarket: true, toleranceBps: 300, levelHf: level, targetHf: 0
        });
        return BasketExitPlanFacet(address(diamond)).planBasketExit(LOAN, borrower, st).skip;
    }

    /// @notice The one rule: a reserve that covers the need lifts the basket
    ///         to any level up to the target; above the target it does not.
    function test_liftsTo_fullReserveReachesTheTarget() public {
        uint256 b = _ready(100_000 ether);
        _drop();
        assertTrue(_lifts(b, 1.5e18), "below the target");
        assertTrue(_lifts(b, TARGET), "the target itself");
        assertFalse(_lifts(b, TARGET + 0.01e18), "past the target");
    }

    /// @notice A short reserve lifts the basket in proportion to what it
    ///         holds: to a level just above today's health, not to the target.
    function test_liftsTo_shortReserveLiftsInProportion() public {
        uint256 b = _ready(1 ether);
        _drop();
        uint256 hf = _hf();
        assertTrue(_lifts(b, hf), "today's health is reached");
        assertFalse(_lifts(b, 1.5e18), "a level the small add cannot reach");
    }

    /// @notice The figure is the health the walk's add really gives, not an
    ///         interpolation toward the target over the rounded-up need: run
    ///         the walk, read the health it left, and the view (asked before
    ///         the run) reaches exactly that level and not one above it.
    function test_liftsTo_shortReserveMatchesWhatTheWalkLeaves() public {
        uint256 b = _ready(1 ether);
        _drop();
        uint256 snap = vm.snapshotState();
        vm.prank(RUNNER);
        _si().runCollateralTopUp(b);
        uint256 hfAfter = _hf();
        vm.revertToState(snap);
        assertTrue(_lifts(b, hfAfter), "the health the walk leaves is reached");
        assertFalse(_lifts(b, hfAfter + 1), "and nothing above it");
    }

    /// @notice No top-up set, or a loan above its trigger: the walk adds
    ///         nothing, so it acts first on no level.
    function test_liftsTo_falseWhenTheWalkAddsNothing() public {
        uint256 b = _open();
        _nameLeg(b, tokB);
        _fund(b, 100_000 ether);
        _drop();
        assertFalse(_lifts(b, 1.1e18), "no top-up instruction");
        _setTopUp(b);
        mockOraclePrice(mockCollateralERC20, 400 * 1e8, 8);
        mockOraclePrice(tokB, 100 * 1e8, 8);
        assertFalse(_lifts(b, 1.1e18), "above the trigger");
    }

    /// @notice The basket exit planner asks the same rule: a sale the top-up
    ///         makes needless skips with SKIP_TOP_UP_FIRST, and one the
    ///         top-up cannot spare does not.
    /// @dev Past the newly-held wait the holder's own steps (the sale) take
    ///      after the loan opens, with the prices dropped again at the new time.
    function _pastHolderWait() internal {
        vm.warp(block.timestamp + 30 days);
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        _drop();
    }

    function test_basketExit_topUpActsFirst() public {
        _ready(100_000 ether);
        _pastHolderWait();
        assertEq(_exitSkip(1.5e18), LibStandingInstructions.SKIP_TOP_UP_FIRST, "the top-up mends it");
    }

    function test_basketExit_shortTopUpDoesNotHoldTheSale() public {
        _ready(1 ether);
        _pastHolderWait();
        assertEq(_exitSkip(1.5e18), 0, "too little to mend it: the sale goes ahead");
    }
}
