// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {ILiquidationForm} from "../src/interfaces/ILiquidationForm.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {SetRateReader} from "./PriceGuardRateTest.t.sol";
import {BasketSaleTestHost} from "./BasketSaleTest.t.sol";
import {MockAaveV3Pool, MockBalancerV2Vault, MockSwapAggregator} from "./FlashLoanLiquidatorTest.t.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MisbehavingPriceSource} from "./mocks/MisbehavingPriceSource.sol";
import {MockPythNewest} from "./mocks/MockPythNewest.sol";
import {MockSwapAdapter} from "./mocks/MockSwapAdapter.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {ISwapAdapter} from "../src/interfaces/ISwapAdapter.sol";
import {ZeroExAggregatorAdapter} from "../src/adapters/ZeroExAggregatorAdapter.sol";
import {FlashLoanLiquidator} from "../src/keeper/FlashLoanLiquidator.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {IBasketHealth} from "../src/interfaces/IBasketHealth.sol";
import {IBasketLienHost} from "../src/interfaces/IBasketLienHost.sol";
import {ICloseOutPreview} from "../src/interfaces/ICloseOutPreview.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {BasketExitFacet} from "../src/facets/BasketExitFacet.sol";
import {BasketExitPlanFacet} from "../src/facets/BasketExitPlanFacet.sol";
import {LoanFiguresFacet} from "../src/facets/LoanFiguresFacet.sol";
import {BasketReduceFacet} from "../src/facets/BasketReduceFacet.sol";
import {BasketLiquidationFacet} from "../src/facets/BasketLiquidationFacet.sol";
import {BasketSaleFacet} from "../src/facets/BasketSaleFacet.sol";
import {ConfidenceTierFacet} from "../src/facets/ConfidenceTierFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {ExitInstructionFacet} from "../src/facets/ExitInstructionFacet.sol";
import {ExitInstructionSettingsFacet} from "../src/facets/ExitInstructionSettingsFacet.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {ForcedSalePreviewFacet} from "../src/facets/ForcedSalePreviewFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {PartialWithdrawalFacet} from "../src/facets/PartialWithdrawalFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RiskSplitLiquidationFacet} from "../src/facets/RiskSplitLiquidationFacet.sol";
import {PriceRecordFacet} from "../src/facets/PriceRecordFacet.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {StandingInstructionPlanFacet} from "../src/facets/StandingInstructionPlanFacet.sol";
import {SwapToRepayFacet} from "../src/facets/SwapToRepayFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {BorrowingFacet} from "../src/facets/BorrowingFacet.sol";
import {LibBasketSale} from "../src/libraries/LibBasketSale.sol";
import {LibDiscountedLiquidation} from "../src/libraries/LibDiscountedLiquidation.sol";
import {LibLoanCollateral} from "../src/libraries/LibLoanCollateral.sol";
import {LibPriceGuard} from "../src/libraries/LibPriceGuard.sol";
import {LibStandingInstructions} from "../src/libraries/LibStandingInstructions.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Vm} from "forge-std/Vm.sol";

/// @dev A swap route that, while it is being sold through, calls the Diamond
///      with each call it was given and keeps what came back.
contract CallingSwapAdapter is ISwapAdapter {
    address internal immutable DIAMOND;
    MockSwapAdapter internal immutable HONEST;
    bytes[] internal _calls;
    bool[] public okOf;
    bytes[] public dataOf;

    constructor(address diamond, MockSwapAdapter honest) {
        DIAMOND = diamond;
        HONEST = honest;
    }

    function add(bytes calldata c) external {
        _calls.push(c);
    }

    function answered() external view returns (uint256) {
        return okOf.length;
    }

    function adapterName() external pure returns (string memory) {
        return "calling";
    }

    function execute(address tIn, address tOut, uint256 amount, uint256 minOut, address to, bytes calldata d)
        external
        returns (uint256)
    {
        for (uint256 i; i < _calls.length; ++i) {
            (bool ok, bytes memory ret) = DIAMOND.call(_calls[i]);
            okOf.push(ok);
            dataOf.push(ret);
        }
        IERC20(tIn).transferFrom(msg.sender, address(this), amount);
        IERC20(tIn).approve(address(HONEST), amount);
        return HONEST.execute(tIn, tOut, amount, minOut, to, d);
    }
}

/**
 * @title  CloseOutPreviewSetup
 * @notice A loan opened through the ordinary accept (1,000 principal against
 *         5,000 collateral, 90 days), then priced by the real price guard: the
 *         principal has one source, the collateral a primary whose update
 *         window is two hours and a cross-check source. {_silence} opens the
 *         collateral's announced silence, {_fresh} ends the need for a
 *         reading.
 */
abstract contract CloseOutPreviewSetup is SetupTest {
    uint256 internal constant LOAN = 1;
    uint256 internal constant ROUTE = 1;
    uint256 internal constant PRINCIPAL = 1_000 ether;
    uint256 internal constant COLLATERAL = 5_000 ether;
    /// @dev The collateral's price when a silence opens: away from a dollar,
    ///      which the guard would confirm as a peg without any reading.
    uint256 internal constant START = 1.5e8;
    bytes32 internal constant ID = bytes32("COLL/USD");
    address internal constant RUNNER = address(0xBEEF);

    PriceGuard internal g;
    MisbehavingPriceSource internal feeds;
    MisbehavingPriceSource internal feedP;
    MisbehavingPriceSource internal feedC;
    MisbehavingPriceSource internal feedOwn;
    MockPythNewest internal pyth;
    MockSwapAdapter internal adapter;
    /// @dev The asset whose source confirms the collateral's price: the
    ///      collateral, or its underlying where an exchange rate prices it.
    address internal checked;

    /// @dev How the collateral is priced. {RatePriced} suites run every test
    ///      again with it priced by a rate of one on an underlying.
    enum Pricing {
        Own,
        Rate,
        RateBesideAnOwnFeed
    }

    function _pricing() internal pure virtual returns (Pricing) {
        return Pricing.Own;
    }

    function _setUpLoan() internal {
        setupHelper();
        mockOraclePrice(mockERC20, 1e8, 8);
        mockOraclePrice(mockCollateralERC20, 1e8, 8);
        adapter = new MockSwapAdapter("honest");
        ERC20Mock(mockERC20).mint(address(adapter), 1_000_000 ether);
        AdminFacet(address(diamond)).addSwapAdapter(address(adapter));
        adapter.setTokenPrice(mockERC20, 1e8);
        _createLoan();
    }

    /// @dev The shared setup's stand-in answers go, and the guard's own
    ///      feeds take over.
    function _useRealPrices() internal {
        vm.clearMockedCalls();
        vm.warp(vm.getBlockTimestamp() + 10 days);
        g = PriceGuard(LibTestPriceGuard.guardOf(address(diamond)));
        feeds = new MisbehavingPriceSource(0, 0, 8);
        feedP = new MisbehavingPriceSource(1e8, vm.getBlockTimestamp(), 8);
        feedC = new MisbehavingPriceSource(1e8, vm.getBlockTimestamp(), 8);
        feeds.setFeed(mockERC20, LibTestPriceGuard.USD, address(feedP));
        bool rated = _pricing() != Pricing.Own;
        checked = rated ? address(new ERC20Mock("Underlying", "UND", 18)) : mockCollateralERC20;
        feeds.setFeed(checked, LibTestPriceGuard.USD, address(feedC));
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.FeedRegistry, address(feeds));
        pyth = new MockPythNewest();
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.PythOracle, address(pyth));
        LibTestPriceGuard.setOn(g, PriceGuardState.Kind.CrossCheckFeed, _word(checked), ID);
        if (rated) _priceByRate();
        _fresh(1e8);
    }

    function _priceByRate() internal {
        if (_pricing() == Pricing.RateBesideAnOwnFeed) {
            // An answer of its own that never needs a reading, and that no
            // price of the token uses: the binding decides.
            feedOwn = new MisbehavingPriceSource(1e8, vm.getBlockTimestamp(), 8);
            feeds.setFeed(mockCollateralERC20, LibTestPriceGuard.USD, address(feedOwn));
        }
        SetRateReader reader = new SetRateReader();
        reader.set(1e18);
        g.proposeRateBinding(
            mockCollateralERC20,
            PriceGuardState.RateBinding({
                underlying: checked,
                source: address(reader),
                sourceIsReader: true,
                rateHeartbeat: 0,
                marketFeed: address(0),
                marketHeartbeat: 0,
                maxRiseBpsPerDay: 100,
                maxFallBps: 500
            })
        );
        g.executeChange(PriceGuardState.Kind.RateBinding, _word(mockCollateralERC20));
    }

    function _word(address a) internal pure returns (bytes32) {
        return bytes32(uint256(uint160(a)));
    }

    // ─── Prices ───────────────────────────────────────────────────────────

    /// @dev Both sources' primaries updated now: no reading is needed.
    function _fresh(uint256 p8) internal {
        feedP.setRound(1e8, vm.getBlockTimestamp());
        feedC.setRound(int256(p8), vm.getBlockTimestamp());
        if (address(feedOwn) != address(0)) feedOwn.setRound(int256(p8), vm.getBlockTimestamp());
        adapter.setTokenPrice(mockCollateralERC20, p8);
    }

    /// @dev The collateral's primary updated 70 minutes ago: past the general
    ///      limit, inside its own feed's update window, so a reading is
    ///      needed. The principal's is new.
    function _old(uint256 p8) internal {
        _fresh(p8);
        feedC.setRound(int256(p8), vm.getBlockTimestamp() - 70 minutes);
    }

    /// @dev The silence announced and one full wait passed.
    function _silence(uint256 p8) internal {
        _old(p8);
        g.noteCrossCheckWait(checked);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        _old(p8);
    }

    function _needed() internal view returns (bytes memory) {
        return abi.encodeWithSelector(IPriceGuard.CrossCheckReadingNeeded.selector, checked, ID);
    }

    // ─── Asks ─────────────────────────────────────────────────────────────

    function _one(uint256 id, ICloseOutPreview.CloseOutAskKind kind)
        internal
        pure
        returns (ICloseOutPreview.CloseOutAsk[] memory asks)
    {
        asks = new ICloseOutPreview.CloseOutAsk[](1);
        asks[0] = ICloseOutPreview.CloseOutAsk(id, kind);
    }

    function _ask(uint256 id, ICloseOutPreview.CloseOutAskKind kind)
        internal
        returns (ICloseOutPreview.CloseOutAnswer memory)
    {
        return ICloseOutPreview(address(diamond)).previewAsCloseOut(_one(id, kind))[0];
    }

    function _asked(ICloseOutPreview.CloseOutAskKind kind) internal returns (bytes memory) {
        ICloseOutPreview.CloseOutAnswer memory a = _ask(LOAN, kind);
        assertTrue(a.ok, "the ask answers");
        return a.data;
    }

    function _health() internal returns (uint256) {
        (uint256 hf) = abi.decode(_asked(ICloseOutPreview.CloseOutAskKind.HealthFactor), (uint256));
        return hf;
    }

    function _basis() internal returns (bool alone, uint64 until) {
        return abi.decode(_asked(ICloseOutPreview.CloseOutAskKind.PriceBasis), (bool, uint64));
    }

    /// @dev The highest collateral price, in one unit of the feed's scale, at
    ///      which the health factor is still below `line`, in the silence.
    function _lastBelow(uint256 line) internal returns (uint256 lo) {
        uint256 hi = START;
        lo = 1;
        while (hi - lo > 1) {
            uint256 mid = (lo + hi) / 2;
            _old(mid);
            if (_health() < line) lo = mid;
            else hi = mid;
        }
    }

    // ─── Runs ─────────────────────────────────────────────────────────────

    function _calls() internal pure returns (LibSwap.AdapterCall[] memory c) {
        c = new LibSwap.AdapterCall[](1);
        c[0] = LibSwap.AdapterCall({adapterIdx: ROUTE, data: ""});
    }

    function _loan() internal view returns (LibVaipakam.Loan memory) {
        return LoanFacet(address(diamond)).getLoanDetails(LOAN);
    }

    function _status() internal view returns (LibVaipakam.LoanStatus) {
        return _loan().status;
    }

    function _setExit(uint8 form, uint64 level, uint64 target, bool waitOff) internal returns (uint256 b) {
        vm.prank(borrower);
        b = ExitInstructionSettingsFacet(address(diamond)).setExitInstruction(
            0, LOAN, ExitInstructionSettingsFacet.ExitInput(form, waitOff, 0, level, target)
        );
    }

    /// @dev A basket's reserve names the leg it adds to.
    function _isBasket() internal pure virtual returns (bool) {
        return false;
    }

    /// @dev A borrowing whose reserve tops up the cross-checked collateral.
    function _openTopUp(uint64 trigger, uint64 target, uint256 reserve) internal returns (uint256 b) {
        // The top-up asset is a priced one; the pool search is not under test.
        vm.mockCall(
            address(diamond),
            abi.encodeCall(OracleFacet.checkLiquidity, (mockCollateralERC20)),
            abi.encode(LibVaipakam.LiquidityStatus.Liquid)
        );
        vm.prank(borrower);
        b = BorrowingFacet(address(diamond)).openBorrowing(LOAN);
        ERC20Mock(mockCollateralERC20).mint(borrower, reserve);
        vm.startPrank(borrower);
        if (_isBasket()) StandingInstructionFacet(address(diamond)).setReserveLeg(b, 0, mockCollateralERC20);
        IERC20(mockCollateralERC20).approve(address(diamond), reserve);
        LibTestOfferPost.fundBorrowingReserve(address(diamond), b, 0, 1, reserve);
        StandingInstructionFacet(address(diamond)).setStandingInstructions(
            b, 0, StandingInstructionFacet.InstructionInput(trigger, target, false, false, 0)
        );
        vm.stopPrank();
    }

    function _createLoan() internal {
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond),
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: 1200,
                collateralAsset: mockCollateralERC20,
                collateralAmount: COLLATERAL,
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
                amountMax: PRINCIPAL,
                interestRateBpsMax: 1200,
                collateralAmountMax: COLLATERAL,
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
}

/**
 * @title  CloseOutPreviewTest
 * @notice PRC-014 — `previewAsCloseOut` answers as a close-out would, and the
 *         borrower's own protection rests on the same prices, on the real
 *         price guard while the cross-check source's announced silence is
 *         open, before it, after it and outside any.
 */
contract CloseOutPreviewTest is CloseOutPreviewSetup {
    uint8 internal constant EXIT = 4;

    function setUp() public {
        _setUpLoan();
        _useRealPrices();
    }

    function _plan(ICloseOutPreview.CloseOutAskKind kind)
        internal
        returns (ForcedSaleFacet.ForcedSalePlan memory)
    {
        return abi.decode(_asked(kind), (ForcedSaleFacet.ForcedSalePlan));
    }

    function _liquidate(uint256 sell) internal {
        vm.prank(RUNNER);
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell, _calls());
    }

    // ─── In the silence: the preview is what the step then does ──────────

    /// @custom:spec PRC-014 functional
    function test_InTheSilence_HealthLine_ThePreviewIsTheLiquidations() public {
        _silence(START);
        uint256 below = _lastBelow(1e18);
        _old(below);
        assertLt(_health(), 1e18, "below the line");
        ForcedSaleFacet.ForcedSalePlan memory p = _plan(ICloseOutPreview.CloseOutAskKind.LiquidationSale);
        assertGt(p.sell, 0, "a sale is due");

        uint256 snap = vm.snapshotState();
        vm.expectPartialRevert(ForcedSaleFacet.ForcedSaleQuoteOutOfRange.selector);
        this.liquidate(p.sell - 1);
        vm.expectPartialRevert(ForcedSaleFacet.ForcedSaleQuoteOutOfRange.selector);
        this.liquidate(p.maxSell + 1);
        _liquidate(p.maxSell);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted), "the largest quote sells");
        vm.revertToState(snap);
        _liquidate(p.sell);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted), "the planned quote sells");
        vm.revertToState(snap);

        _old(below + 1);
        assertGe(_health(), 1e18, "a hair above");
        assertEq(_plan(ICloseOutPreview.CloseOutAskKind.LiquidationSale).sell, 0, "no sale is due");
        vm.expectRevert(RiskFacet.HealthFactorNotLow.selector);
        this.liquidate(p.sell);
    }

    /// @dev External, so an expected refusal is one call.
    function liquidate(uint256 sell) external {
        _liquidate(sell);
    }

    function test_InTheSilence_SplitLiquidation_ThePreviewIsTheStep() public {
        _silence(START);
        _old(_lastBelow(1e18));
        ForcedSaleFacet.ForcedSalePlan memory p = _plan(ICloseOutPreview.CloseOutAskKind.SplitLiquidationSale);
        LibSwap.SplitCall[] memory legs = new LibSwap.SplitCall[](1);
        legs[0] = LibSwap.SplitCall(ROUTE, p.sell, "");
        vm.prank(RUNNER);
        RiskSplitLiquidationFacet(address(diamond)).triggerLiquidationSplit(LOAN, legs);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted));
    }

    function test_InTheSilence_Default_ThePreviewIsTheStep() public {
        vm.warp(vm.getBlockTimestamp() + 200 days);
        _fresh(1e8);
        _silence(START);
        ForcedSaleFacet.ForcedSalePlan memory p = _plan(ICloseOutPreview.CloseOutAskKind.DefaultSale);
        assertGt(p.sell, 0, "a sale is due");
        vm.prank(RUNNER);
        DefaultedFacet(address(diamond)).triggerDefault(LOAN, p.sell, _calls());
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted));
    }

    /// @notice The basis names the silence and when it stops counting.
    function test_PriceBasis_NamesTheSilenceAndItsEnd() public {
        (bool alone, uint64 until) = _basis();
        assertFalse(alone, "both sources stand");
        assertEq(until, 0);
        uint256 noted = vm.getBlockTimestamp();
        _silence(START);
        (alone, until) = _basis();
        assertTrue(alone, "one source");
        assertEq(until, noted + 2 hours, "until the silence stops counting");
        pyth.push(ID, int64(uint64(START)), 0, -8, vm.getBlockTimestamp());
        (alone, until) = _basis();
        assertFalse(alone, "a reading confirmed it");
        assertEq(until, 0);
    }

    // ─── Where the step is refused, the ask answers the refusal ──────────

    function _assertSameRefusal() internal {
        ICloseOutPreview.CloseOutAnswer memory a = _ask(LOAN, ICloseOutPreview.CloseOutAskKind.HealthFactor);
        assertFalse(a.ok, "refused");
        vm.prank(RUNNER);
        (bool ok, bytes memory ret) =
            address(diamond).call(abi.encodeCall(RiskFacet.triggerLiquidation, (LOAN, 1, _calls())));
        assertFalse(ok, "the step is refused");
        assertEq(a.data, ret, "with the step's own refusal");
        assertFalse(_ask(LOAN, ICloseOutPreview.CloseOutAskKind.LiquidationSale).ok, "and so is its size");
    }

    /// @custom:spec PRC-014 functional
    function test_OutsideTheWindow_EachAskAnswersTheStepsRefusal() public {
        _old(0.1e8);
        _assertSameRefusal();
        g.noteCrossCheckWait(checked);
        vm.warp(vm.getBlockTimestamp() + 1 hours - 1);
        _old(0.1e8);
        _assertSameRefusal();
        vm.warp(vm.getBlockTimestamp() + 1 hours + 2);
        _old(0.1e8);
        _assertSameRefusal();
    }

    function test_ADifferingReading_AndADeadPrimary_AnswerTheStepsRefusal() public {
        _silence(0.1e8);
        uint256 snap = vm.snapshotState();
        pyth.push(ID, 0.2e8, 0, -8, vm.getBlockTimestamp());
        _assertSameRefusal();
        vm.revertToState(snap);
        feedC.setRound(0.1e8, vm.getBlockTimestamp() - 3 days);
        _assertSameRefusal();
    }

    // ─── Outside any silence: the view's own answer ──────────────────────

    /// @custom:spec PRC-014 functional
    function test_OutsideAnySilence_EveryAskIsTheViewsOwnAnswer() public {
        uint256 b = _setExit(LibVaipakam.EXIT_FORM_CLOSE, 1.2e18, 0, true);
        _fresh(0.2e8);
        bytes[10] memory views = [
            abi.encodeCall(RiskFacet.calculateHealthFactor, (LOAN)),
            abi.encodeCall(RiskFacet.calculateLTV, (LOAN)),
            abi.encodeCall(
                ForcedSalePreviewFacet.previewForcedSale,
                (LOAN, ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation)
            ),
            abi.encodeCall(
                ForcedSalePreviewFacet.previewForcedSale,
                (LOAN, ForcedSaleFacet.ForcedSaleKind.HealthFactorSplitLiquidation)
            ),
            abi.encodeCall(
                ForcedSalePreviewFacet.previewForcedSale, (LOAN, ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault)
            ),
            abi.encodeCall(ForcedSalePreviewFacet.previewDiscountedLiquidation, (LOAN)),
            abi.encodeCall(ForcedSalePreviewFacet.closeOutPriceBasis, (LOAN)),
            abi.encodeCall(ExitInstructionFacet.previewExit, (LOAN)),
            abi.encodeCall(StandingInstructionPlanFacet.previewCollateralTopUp, (b)),
            abi.encodeCall(BasketReduceFacet.previewBasketReduce, (LOAN))
        ];
        for (uint256 k; k < views.length; ++k) {
            (bool ok, bytes memory ret) = address(diamond).staticcall(views[k]);
            ICloseOutPreview.CloseOutAnswer memory a =
                _ask(k == 8 ? b : LOAN, ICloseOutPreview.CloseOutAskKind(uint8(k)));
            assertEq(a.ok, ok, "the same outcome");
            assertEq(a.view_, bytes4(views[k]), "by the view it names");
            assertEq(a.data, ret, "byte for byte");
        }
    }

    // ─── In the silence, every other step still refuses ──────────────────

    /// @custom:spec PRC-014 extra
    function test_InTheSilence_OrdinaryStepsAndViewsStillRefuse() public {
        _silence(START);
        vm.expectRevert(_needed());
        RiskFacet(address(diamond)).calculateHealthFactor(LOAN);
        vm.expectRevert(_needed());
        OracleFacet(address(diamond)).getAssetPrice(mockCollateralERC20);

        vm.prank(borrower);
        vm.expectRevert();
        PartialWithdrawalFacet(address(diamond)).partialWithdrawCollateral(LOAN, 1 ether);
        vm.prank(borrower);
        vm.expectRevert();
        SwapToRepayFacet(address(diamond)).swapToRepayFull(LOAN, _calls(), COLLATERAL, type(uint64).max);
        vm.expectRevert();
        this.setExit();
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active));
    }

    function setExit() external {
        _setExit(LibVaipakam.EXIT_FORM_CLOSE, 1.2e18, 0, false);
    }

    // ─── The entry itself ────────────────────────────────────────────────

    function test_ARefusedAskFailsAlone() public {
        _createSecondUnpriced();
        _silence(START);
        ICloseOutPreview.CloseOutAsk[] memory asks = new ICloseOutPreview.CloseOutAsk[](3);
        asks[0] = ICloseOutPreview.CloseOutAsk(2, ICloseOutPreview.CloseOutAskKind.HealthFactor);
        asks[1] = ICloseOutPreview.CloseOutAsk(LOAN, ICloseOutPreview.CloseOutAskKind.HealthFactor);
        asks[2] = ICloseOutPreview.CloseOutAsk(999, ICloseOutPreview.CloseOutAskKind.Ltv);
        ICloseOutPreview.CloseOutAnswer[] memory a = ICloseOutPreview(address(diamond)).previewAsCloseOut(asks);
        assertEq(a.length, 3, "an answer for each");
        assertFalse(a[0].ok, "the unpriced loan");
        assertTrue(a[1].ok, "the priced one");
        assertFalse(a[2].ok, "no such loan");
    }

    /// @dev A second loan whose collateral opened unpriced.
    function _createSecondUnpriced() internal {
        LibVaipakam.Loan memory l = _loan();
        l.id = 2;
        l.collateralAsset = address(new ERC20Mock("Unpriced", "UNP", 18));
        l.collateralLiquidity = LibVaipakam.LiquidityStatus.Illiquid;
        TestMutatorFacet(address(diamond)).setLoan(2, l);
    }

    function test_TheReadChangesNothingAndEmitsNothing() public {
        _silence(START);
        vm.recordLogs();
        vm.startStateDiffRecording();
        _asked(ICloseOutPreview.CloseOutAskKind.LiquidationSale);
        Vm.AccountAccess[] memory acc = vm.stopAndReturnStateDiff();
        assertEq(vm.getRecordedLogs().length, 0, "no event");
        for (uint256 i; i < acc.length; ++i) {
            assertEq(acc[i].oldBalance, acc[i].newBalance, "no value moved");
            for (uint256 k; k < acc[i].storageAccesses.length; ++k) {
                Vm.StorageAccess memory s = acc[i].storageAccesses[k];
                // The guard's own word is written on entry and put back on exit.
                if (s.isWrite && !s.reverted) assertEq(vm.load(s.account, s.slot), _firstRead(acc, s), "put back");
            }
        }
    }

    /// @dev What `s`'s slot held before the read.
    function _firstRead(Vm.AccountAccess[] memory acc, Vm.StorageAccess memory s) internal pure returns (bytes32) {
        for (uint256 i; i < acc.length; ++i) {
            for (uint256 k; k < acc[i].storageAccesses.length; ++k) {
                Vm.StorageAccess memory x = acc[i].storageAccesses[k];
                if (x.account == s.account && x.slot == s.slot) return x.previousValue;
            }
        }
        return s.previousValue;
    }

    /// @notice An ask short of gas is never answered as a refusal.
    function test_ShortOfGas_TheWholeCallRevertsByName() public {
        _silence(START);
        bytes memory c = abi.encodeCall(
            ICloseOutPreview.previewAsCloseOut, (_one(LOAN, ICloseOutPreview.CloseOutAskKind.LiquidationSale))
        );
        uint256 answered;
        uint256 byName;
        for (uint256 gas_ = 200_000; gas_ < 9_000_000; gas_ += 200_000) {
            uint256 snap = vm.snapshotState();
            (bool ok, bytes memory ret) = address(diamond).call{gas: gas_}(c);
            vm.revertToState(snap);
            if (ok) {
                assertTrue(
                    abi.decode(ret, (ICloseOutPreview.CloseOutAnswer[]))[0].ok, "a starved ask reads as a refusal"
                );
                ++answered;
            } else if (ret.length >= 4 && bytes4(ret) == LibPriceGuard.PriceReadOutOfGas.selector) {
                ++byName;
            }
        }
        assertGt(answered, 0, "enough gas answers");
        assertGt(byName, 0, "too little is named");
    }

    // ─── Nothing that saves a price runs inside a close-out ──────────────

    function _callingRoute() internal returns (CallingSwapAdapter r, LibSwap.AdapterCall[] memory c) {
        r = new CallingSwapAdapter(address(diamond), adapter);
        AdminFacet(address(diamond)).addSwapAdapter(address(r));
        address[] memory assets = new address[](1);
        assets[0] = mockCollateralERC20;
        r.add(abi.encodeCall(OracleFacet.captureDailyPriceSnapshot, (assets)));
        r.add(abi.encodeCall(PriceRecordFacet.checkpointHourlyPrices, (assets)));
        r.add(abi.encodeCall(ConfidenceTierFacet.recordReading, (mockCollateralERC20)));
        r.add(
            abi.encodeCall(
                ICloseOutPreview.previewAsCloseOut, (_one(LOAN, ICloseOutPreview.CloseOutAskKind.HealthFactor))
            )
        );
        c = _calls();
        c[0].adapterIdx = ROUTE + 1;
    }

    /// @dev Each recorder answered and wrote nothing, so it neither kept the
    ///      step's price nor broke the step; the preview was refused by the
    ///      guard. The same calls after the step write.
    function _assertNothingRecorded(CallingSwapAdapter r) internal {
        assertEq(r.answered(), 4, "the route tried each");
        for (uint256 i; i < 3; ++i) {
            assertTrue(r.okOf(i), "a recorder never breaks the step");
        }
        assertFalse(r.okOf(3), "the preview is refused inside the step");
        assertEq(bytes4(r.dataOf(3)), bytes4(keccak256("ReentrancyGuardReentrantCall()")), "by the guard");

        uint256 day = vm.getBlockTimestamp() / 1 days;
        uint256 hour = vm.getBlockTimestamp() / 1 hours;
        PriceRecordFacet rec = PriceRecordFacet(address(diamond));
        assertEq(_dayPrice(day), 0, "no daily price kept");
        assertEq(rec.getHourlyPriceCheckpoint(mockCollateralERC20, hour), 0, "no hourly price kept");
        assertEq(rec.getRunningPriceDay(mockCollateralERC20).day, 0, "no day opened");

        _fresh(0.9e8);
        address[] memory assets = new address[](1);
        assets[0] = mockCollateralERC20;
        OracleFacet(address(diamond)).captureDailyPriceSnapshot(assets);
        rec.checkpointHourlyPrices(assets);
        assertEq(_dayPrice(day), 0.9e8, "after the step it writes");
        assertEq(rec.getHourlyPriceCheckpoint(mockCollateralERC20, hour), 0.9e18, "after the step it writes");
    }

    /// @custom:spec PRC-014 extra
    function test_ARecorderCalledFromASwapRoute_RecordsNothing_InALiquidation() public {
        _silence(START);
        _old(_lastBelow(1e18));
        (CallingSwapAdapter r, LibSwap.AdapterCall[] memory c) = _callingRoute();
        uint256 sell = _plan(ICloseOutPreview.CloseOutAskKind.LiquidationSale).sell;
        vm.prank(RUNNER);
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell, c);
        _assertNothingRecorded(r);
    }

    function test_ARecorderCalledFromASwapRoute_RecordsNothing_InAnExit() public {
        _setExit(LibVaipakam.EXIT_FORM_CLOSE, 1.2e18, 0, true);
        _silence(START);
        _old(_lastBelow(1.1e18));
        (CallingSwapAdapter r, LibSwap.AdapterCall[] memory c) = _callingRoute();
        vm.prank(RUNNER);
        ExitInstructionFacet(address(diamond)).runExit(LOAN, c, type(uint64).max);
        _assertNothingRecorded(r);
    }

    /// @notice Alone, a recorder saves an ordinary answer or nothing.
    function test_ARecorderAlone_NeverSavesTheOneSourcePrice() public {
        address[] memory assets = new address[](1);
        assets[0] = mockCollateralERC20;
        _silence(0.5e8);
        uint256 day = vm.getBlockTimestamp() / 1 days;
        OracleFacet(address(diamond)).captureDailyPriceSnapshot(assets);
        assertEq(_dayPrice(day), 0, "nothing saved in the silence");
        _fresh(0.5e8);
        OracleFacet(address(diamond)).captureDailyPriceSnapshot(assets);
        assertEq(_dayPrice(day), 0.5e8, "an ordinary answer is saved");
    }

    function _dayPrice(uint256 day) internal view returns (uint256) {
        return uint256(
            OracleFacet(address(diamond)).getHistoricalAssetPrice(mockCollateralERC20, uint32(day)).price
        );
    }

    // ─── The flash-loan liquidator ───────────────────────────────────────

    function test_InTheSilence_TheFlashLoanLiquidatorCompletes() public {
        TestMutatorFacet(address(diamond)).setDiscountPathEnabledRaw(true);
        LibVaipakam.Loan memory l = _loan();
        l.liqDiscountTierAtInit = 3;
        l.liqDiscountBpsAtInit = LibVaipakam.tierLiqDiscountLibraryDefaultBps(3);
        TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
        _silence(START);
        uint256 below = _lastBelow(1e18);
        _old(below);
        LibDiscountedLiquidation.Preview memory p = abi.decode(
            _asked(ICloseOutPreview.CloseOutAskKind.Discounted), (LibDiscountedLiquidation.Preview)
        );
        assertEq(uint8(p.status), uint8(LibDiscountedLiquidation.Status.Ready), "ready");

        MockAaveV3Pool aave = new MockAaveV3Pool();
        aave.setPrincipal(mockERC20);
        aave.setPremiumBps(5);
        ERC20Mock(mockERC20).mint(address(aave), 100_000 ether);
        MockSwapAggregator swap = new MockSwapAggregator();
        swap.setIO(mockCollateralERC20, mockERC20);
        swap.setRateMul(below);
        swap.setRateDiv(1e8);
        ERC20Mock(mockERC20).mint(address(swap), 100_000 ether);
        ZeroExAggregatorAdapter zx = new ZeroExAggregatorAdapter(address(swap));
        AdminFacet(address(diamond)).addSwapAdapter(address(zx));
        FlashLoanLiquidator bot = new FlashLoanLiquidator(
            address(this), address(diamond), address(aave), address(new MockBalancerV2Vault())
        );
        bytes memory data = abi.encode(
            address(swap), abi.encodeCall(MockSwapAggregator.swap, (mockCollateralERC20, mockERC20, p.seized))
        );
        bot.liquidateViaAaveV3(LOAN, p.seized, 0, address(zx), data);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted), "liquidated");
        assertEq(aave.lastAmount(), p.debt, "for the previewed debt");
    }

    /// @notice A refused preview refuses the run with that refusal.
    function test_TheFlashLoanLiquidator_PassesTheRefusalOn() public {
        TestMutatorFacet(address(diamond)).setDiscountPathEnabledRaw(true);
        _old(0.1e8);
        FlashLoanLiquidator bot =
            new FlashLoanLiquidator(address(this), address(diamond), address(1), address(2));
        vm.expectRevert(_needed());
        bot.liquidateViaAaveV3(LOAN, 1, 0, address(adapter), "");
    }

    // ─── The exit instruction ────────────────────────────────────────────

    function _exitPreview() internal returns (ExitInstructionFacet.ExitPreview memory) {
        return abi.decode(
            _asked(ICloseOutPreview.CloseOutAskKind.ExitPlan), (ExitInstructionFacet.ExitPreview)
        );
    }

    function _runExit() internal returns (uint256 skipReason, bool ran, bool alone) {
        vm.recordLogs();
        vm.prank(RUNNER);
        ExitInstructionFacet(address(diamond)).runExit(LOAN, _calls(), type(uint64).max);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length == 0) continue;
            if (logs[i].topics[0] == ExitInstructionFacet.StandingInstructionSkipped.selector) {
                (skipReason,,) = abi.decode(logs[i].data, (uint8, uint256, address));
            }
            if (logs[i].topics[0] == ExitInstructionFacet.ExitInstructionRun.selector) {
                ran = true;
                (,,,,,,,,,, alone) = abi.decode(
                    logs[i].data,
                    (uint256, uint64, uint256, uint256, uint256, uint256, uint256, address, bool, uint8, bool)
                );
            }
        }
    }

    /// @custom:spec PRC-014 extra
    function test_Exit_WaitKept_SkipsOnOneSource() public {
        _setExit(LibVaipakam.EXIT_FORM_CLOSE, 1.2e18, 0, false);
        _silence(START);
        _old(_lastBelow(1.1e18));
        ExitInstructionFacet.ExitPreview memory p = _exitPreview();
        assertEq(p.skip, LibStandingInstructions.SKIP_ONE_PRICE_SOURCE, "waits for the second source");
        assertTrue(p.onePriceSource);
        assertFalse(p.due);
        (uint256 reason, bool ran,) = _runExit();
        assertEq(reason, LibStandingInstructions.SKIP_ONE_PRICE_SOURCE, "and says so");
        assertFalse(ran);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active));
    }

    /// @notice Two calm hourly records do not stand in for the second source.
    function test_Exit_WaitKept_SkipsOnOneSource_WithTwoCalmRecords() public {
        _setExit(LibVaipakam.EXIT_FORM_CLOSE, 1.2e18, 0, false);
        _silence(START);
        uint256 price = _lastBelow(1.1e18);
        address[] memory assets = new address[](2);
        (assets[0], assets[1]) = (mockERC20, mockCollateralERC20);
        vm.warp((vm.getBlockTimestamp() / 1 hours + 3) * 1 hours);
        _fresh(price);
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(assets);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        _fresh(price);
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(assets);
        _old(price);
        g.noteCrossCheckWait(checked);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        _old(price);
        ExitInstructionFacet.ExitPreview memory p = _exitPreview();
        assertEq(p.calm, 0, "the pair is calm");
        assertEq(p.skip, LibStandingInstructions.SKIP_ONE_PRICE_SOURCE, "and the exit still waits");
    }

    /// @custom:spec PRC-014 extra
    function test_Exit_WaitOff_RunsOnOneSource_AHairBelowTheLevelOnly() public {
        _setExit(LibVaipakam.EXIT_FORM_CLOSE, 1.2e18, 0, true);
        _silence(START);
        uint256 below = _lastBelow(1.2e18);
        _old(below + 1);
        assertFalse(_exitPreview().due, "a hair above the level");
        _old(below);
        ExitInstructionFacet.ExitPreview memory p = _exitPreview();
        assertTrue(p.due, "a hair below it");
        assertTrue(p.onePriceSource);
        uint256 snap = vm.snapshotState();
        // A route that delivers less than the holder's tolerance is refused.
        adapter.setOutputMultiplierBps(10_000 - uint256(p.toleranceBps) - 1);
        vm.prank(RUNNER);
        vm.expectRevert();
        ExitInstructionFacet(address(diamond)).runExit(LOAN, _calls(), type(uint64).max);
        vm.revertToState(snap);
        vm.prank(RUNNER);
        ExitInstructionFacet(address(diamond)).runExit(LOAN, _calls(), type(uint64).max);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Repaid), "closed for the holder");
    }

    /// @notice Outside the window the exit has no price, whoever set the wait.
    function test_Exit_OutsideTheWindow_NoPrice() public {
        _setExit(LibVaipakam.EXIT_FORM_CLOSE, 1.2e18, 0, true);
        _old(0.27e8);
        _assertExitUnpriced();
        g.noteCrossCheckWait(checked);
        vm.warp(vm.getBlockTimestamp() + 1 hours - 1);
        _old(0.27e8);
        _assertExitUnpriced();
        vm.warp(vm.getBlockTimestamp() + 2);
        _old(0.27e8);
        uint256 snap = vm.snapshotState();
        pyth.push(ID, 0.5e8, 0, -8, vm.getBlockTimestamp());
        _assertExitUnpriced();
        vm.revertToState(snap);
        feedC.setRound(0.27e8, vm.getBlockTimestamp() - 3 days);
        _assertExitUnpriced();
        vm.warp(vm.getBlockTimestamp() + 1 hours + 1);
        _old(0.27e8);
        _assertExitUnpriced();
    }

    function _assertExitUnpriced() internal {
        uint256 snap = vm.snapshotState();
        (uint256 reason, bool ran,) = _runExit();
        assertEq(reason, LibStandingInstructions.SKIP_PRICE_UNAVAILABLE, "no price to run on");
        assertFalse(ran);
        vm.revertToState(snap);
    }

    // ─── The collateral top-up ───────────────────────────────────────────

    /// @custom:spec PRC-014 extra
    function test_TopUp_RunsOnOneSource() public {
        uint256 b = _openTopUp(1.3e18, 1.5e18, 100_000 ether);
        _silence(START);
        _old(_lastBelow(1.2e18));
        vm.recordLogs();
        vm.prank(RUNNER);
        StandingInstructionFacet(address(diamond)).runCollateralTopUp(b);
        assertGe(_health(), 1.5e18, "at its target");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 n;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length == 0 || logs[i].topics[0] != StandingInstructionFacet.CollateralTopUpRun.selector)
            {
                continue;
            }
            ++n;
            (,,,, uint256 hfAfter,, address ranBy, bool read, bool alone) = abi.decode(
                logs[i].data, (address, uint256, uint256, uint256, uint256, uint256, address, bool, bool)
            );
            assertEq(ranBy, RUNNER, "who ran it");
            assertTrue(read, "the health after was read");
            assertGe(hfAfter, 1.5e18, "and stated");
            assertTrue(alone, "on one source");
        }
        assertEq(n, 1, "one run");
        // What the top-up added cannot be taken out on the same price.
        vm.prank(borrower);
        vm.expectRevert();
        PartialWithdrawalFacet(address(diamond)).partialWithdrawCollateral(LOAN, 1 ether);
    }

    function test_TopUp_BeforeTheWait_MovesNothing() public {
        uint256 b = _openTopUp(1.3e18, 1.5e18, 100_000 ether);
        _old(0.25e8);
        uint256 before = _loan().collateralAmount;
        vm.prank(RUNNER);
        try StandingInstructionFacet(address(diamond)).runCollateralTopUp(b) {} catch {}
        assertEq(_loan().collateralAmount, before, "nothing added");
    }

    /// @notice A walk whose plan cannot be read reverts with that refusal;
    ///         it never reads as nothing to do.
    function test_TopUp_AnUnreadablePlan_RevertsTheWalk() public {
        uint256 b = _openTopUp(1.3e18, 1.5e18, 100_000 ether);
        _silence(0.25e8);
        bytes memory refusal = abi.encodeWithSignature("PlanUnreadable()");
        vm.mockCallRevert(
            address(diamond), abi.encodeCall(StandingInstructionPlanFacet.previewReserveTopUp, (b)), refusal
        );
        vm.prank(RUNNER);
        vm.expectRevert(refusal);
        StandingInstructionFacet(address(diamond)).runCollateralTopUp(b);
    }
}

/**
 * @title  CloseOutPreviewBasketTest
 * @notice The same rules on a basket loan: two legs, one of them the asset
 *         whose cross-check source is silent.
 */
contract CloseOutPreviewBasketTest is CloseOutPreviewSetup {
    address internal tokB;
    MisbehavingPriceSource internal feedB;

    function setUp() public {
        _setUpLoan();
        tokB = address(new ERC20Mock("LegB", "LGB", 18));
        _cutHost();
        ERC20Mock(tokB).mint(borrower, COLLATERAL);
        vm.startPrank(borrower);
        IERC20(tokB).approve(address(diamond), COLLATERAL);
        VaultDepositoryFacet(address(diamond)).depositToVault(
            uint8(LibVaipakam.AssetType.ERC20), tokB, 0, COLLATERAL
        );
        vm.stopPrank();
        LibVaipakam.BasketLeg[] memory legs = new LibVaipakam.BasketLeg[](2);
        legs[0] = LibVaipakam.BasketLeg(mockCollateralERC20, COLLATERAL, 0, 0, 0);
        legs[1] = LibVaipakam.BasketLeg(tokB, COLLATERAL, 0, 0, 0);
        BasketSaleTestHost(address(diamond)).convertToBasket(LOAN, legs);
        _useRealPrices();
        feedB = new MisbehavingPriceSource(1e8, vm.getBlockTimestamp(), 8);
        feeds.setFeed(tokB, LibTestPriceGuard.USD, address(feedB));
        _legB(0.05e8);
    }

    function _legB(uint256 p8) internal {
        feedB.setRound(int256(p8), vm.getBlockTimestamp());
        adapter.setTokenPrice(tokB, p8);
    }

    function _cutHost() internal {
        BasketSaleTestHost host = new BasketSaleTestHost();
        bytes4[] memory sel = new bytes4[](1);
        sel[0] = BasketSaleTestHost.convertToBasket.selector;
        bytes4[] memory seam = new bytes4[](3);
        seam[0] = IBasketLienHost.decrementBasketLegLien.selector;
        seam[1] = IBasketLienHost.consolidateBasketLegs.selector;
        seam[2] = IBasketLienHost.incrementBasketLegLien.selector;
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](2);
        cuts[0] = IDiamondCut.FacetCut(address(host), IDiamondCut.FacetCutAction.Add, sel);
        cuts[1] = IDiamondCut.FacetCut(address(host), IDiamondCut.FacetCutAction.Replace, seam);
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
    }

    function _basketSilence(uint256 p8) internal {
        _silence(p8);
        _legB(0.05e8);
    }

    function _legQuotes(LibBasketSale.Plan memory p) internal pure returns (BasketSaleFacet.LegQuotes memory q) {
        q.quotes = new uint256[](p.legs.length);
        q.calls = new LibSwap.AdapterCall[][](p.legs.length);
        for (uint256 k; k < p.legs.length; ++k) {
            q.quotes[k] = p.legs[k].sell;
            q.calls[k] = _calls();
        }
    }

    /// @dev Every leg quoted whole: the sale stops at the need.
    function _wholeQuotes() internal pure returns (BasketSaleFacet.LegQuotes memory q) {
        q.quotes = new uint256[](2);
        q.calls = new LibSwap.AdapterCall[][](2);
        for (uint256 k; k < 2; ++k) {
            q.quotes[k] = COLLATERAL;
            q.calls[k] = _calls();
        }
    }

    /// @custom:spec PRC-014 functional
    function test_Basket_HealthIsTheBasketsOwn_AndItIsLiquidated() public {
        _basketSilence(START);
        vm.expectRevert(_needed());
        IBasketHealth(address(diamond)).basketHealthFactor(LOAN);
        uint256 below = _lastBelow(1e18);
        _old(below + 1);
        _legB(0.05e8);
        assertGe(_health(), 1e18, "a hair above");
        (bool ok, bytes memory ret) = _tryLiquidate();
        assertFalse(ok);
        assertEq(bytes4(ret), BasketLiquidationFacet.HealthFactorNotLow.selector, "refused as healthy");
        _old(below);
        _legB(0.05e8);
        assertLt(_health(), 1e18, "a hair below");
        (bool alone,) = _basis();
        assertTrue(alone, "one leg rests on one source");
        (ok, ret) = _tryLiquidate();
        assertTrue(ok, "liquidated");
        assertTrue(_status() != LibVaipakam.LoanStatus.Active, "closed");
    }

    function _tryLiquidate() internal returns (bool ok, bytes memory ret) {
        BasketSaleFacet.LegQuotes memory none;
        LibBasketSale.Plan memory p =
            abi.decode(_asked(ICloseOutPreview.CloseOutAskKind.LiquidationSale), (LibBasketSale.Plan));
        BasketSaleFacet.LegQuotes memory close = _legQuotes(p);
        // The first leg raises about its floor, so the second is sized as planned.
        adapter.setOutputMultiplierBps(10_000 - p.legs[0].floorBps + 1);
        vm.prank(RUNNER);
        (ok, ret) = address(diamond).call(
            abi.encodeCall(BasketLiquidationFacet.triggerBasketLiquidation, (LOAN, none, close))
        );
    }

    /// @notice Each question reads the basket's own view, and says which.
    /// @custom:spec PRC-014 functional
    function test_Basket_EveryAskIsTheBasketsOwnView() public {
        _fresh(0.2e8);
        _legB(0.05e8);
        ICloseOutPreview.CloseOutAskKind[5] memory kinds = [
            ICloseOutPreview.CloseOutAskKind.HealthFactor,
            ICloseOutPreview.CloseOutAskKind.LiquidationSale,
            ICloseOutPreview.CloseOutAskKind.DefaultSale,
            ICloseOutPreview.CloseOutAskKind.ExitPlan,
            ICloseOutPreview.CloseOutAskKind.ReducePlan
        ];
        bytes[5] memory views = [
            abi.encodeCall(IBasketHealth.basketHealthFactor, (LOAN)),
            abi.encodeCall(
                BasketReduceFacet.previewBasketSale, (LOAN, ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation)
            ),
            abi.encodeCall(
                BasketReduceFacet.previewBasketSale, (LOAN, ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault)
            ),
            abi.encodeCall(BasketExitPlanFacet.previewBasketExit, (LOAN)),
            abi.encodeCall(BasketReduceFacet.previewBasketReduce, (LOAN))
        ];
        for (uint256 k; k < views.length; ++k) {
            (bool ok, bytes memory ret) = address(diamond).staticcall(views[k]);
            assertTrue(ok, "the view answers");
            ICloseOutPreview.CloseOutAnswer memory a = _ask(LOAN, kinds[k]);
            assertTrue(a.ok, "and so does the ask");
            assertEq(a.view_, bytes4(views[k]), "naming the view");
            assertEq(a.data, ret, "byte for byte");
        }
    }

    /// @notice A question a basket has no view for is refused, never
    ///         answered with a single loan's figure.
    /// @custom:spec PRC-014 extra
    function test_Basket_AKindWithNoBasketViewIsRefused() public {
        TestMutatorFacet(address(diamond)).setDiscountPathEnabledRaw(true);
        ICloseOutPreview.CloseOutAskKind[3] memory kinds = [
            ICloseOutPreview.CloseOutAskKind.Ltv,
            ICloseOutPreview.CloseOutAskKind.SplitLiquidationSale,
            ICloseOutPreview.CloseOutAskKind.Discounted
        ];
        for (uint256 below; below < 2; ++below) {
            _fresh(below == 1 ? 0.05e8 : 1e8);
            _legB(0.05e8);
            for (uint256 k; k < kinds.length; ++k) {
                ICloseOutPreview.CloseOutAnswer memory a = _ask(LOAN, kinds[k]);
                assertFalse(a.ok, "no figure for a basket");
                assertEq(bytes4(a.data), LibLoanCollateral.BasketNotSupported.selector, "by name");
            }
        }
    }

    /// @notice In the silence the reduce plan answers where its view refuses.
    function test_Basket_ReducePlan_AnswersInTheSilence() public {
        // Legs worth 1,177.5 against 1,003 owed: health just under 1, above
        // the closing line, and a part sale leaves no very small debt under
        // the smallest bound, so a part sale is due.
        vm.prank(owner);
        LoanFiguresFacet(address(diamond)).setClosingFigures(0, 0, 100);
        _basketSilence(0.1855e8);
        // The plan starts from the basket's health, so it refuses with the
        // price guard's own name for the leg it can't rest on.
        vm.expectPartialRevert(IPriceGuard.CrossCheckReadingNeeded.selector);
        BasketReduceFacet(address(diamond)).previewBasketReduce(LOAN);
        BasketReduceFacet.ReducePreview memory v =
            abi.decode(_asked(ICloseOutPreview.CloseOutAskKind.ReducePlan), (BasketReduceFacet.ReducePreview));
        assertEq(uint8(v.form.form), uint8(ILiquidationForm.Form.BringBack), "a part sale is due");
        assertGt(v.reduce.debt, 0, "a plan");
    }

    function test_Basket_DefaultsInTheSilence() public {
        vm.warp(vm.getBlockTimestamp() + 200 days);
        _basketSilence(START);
        BasketSaleFacet.LegQuotes memory q = _saleQuotes(ICloseOutPreview.CloseOutAskKind.DefaultSale);
        vm.prank(RUNNER);
        BasketLiquidationFacet(address(diamond)).triggerBasketDefault(LOAN, q.quotes, q.calls);
        assertTrue(_status() != LibVaipakam.LoanStatus.Active, "closed");
    }

    /// @custom:spec PRC-014 extra
    function test_Basket_Exit_WaitKeptSkips_WaitOffRuns() public {
        _setExit(LibVaipakam.EXIT_FORM_CLOSE, 1.2e18, 0, false);
        _basketSilence(START);
        uint256 price = _lastBelow(1.1e18);
        _old(price);
        _legB(0.05e8);
        vm.recordLogs();
        _runBasketExit(_wholeQuotes());
        assertEq(_skip(vm.getRecordedLogs()), LibStandingInstructions.SKIP_ONE_PRICE_SOURCE, "waits");
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active));

        // The setting reads an ordinary price, so it is changed outside the
        // silence.
        vm.warp(vm.getBlockTimestamp() + 3 hours);
        _fresh(1e8);
        _legB(0.05e8);
        _setExit(LibVaipakam.EXIT_FORM_CLOSE, 1.2e18, 0, true);
        _basketSilence(price);
        _runBasketExit(_exitQuotes());
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Repaid), "closed for the holder");
    }

    function _isBasket() internal pure override returns (bool) {
        return true;
    }

    /// @notice A top-up of the leg that rests on one source runs, reaches its
    ///         target and says so.
    /// @custom:spec PRC-014 extra
    function test_Basket_TopUp_RunsOnOneSource() public {
        uint256 b = _openTopUp(1.3e18, 1.5e18, 100_000 ether);
        _basketSilence(START);
        _old(_lastBelow(1.2e18));
        vm.recordLogs();
        vm.prank(RUNNER);
        StandingInstructionFacet(address(diamond)).runCollateralTopUp(b);
        assertGe(_health(), 1.5e18, "at its target");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 n;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length == 0 || logs[i].topics[0] != StandingInstructionFacet.BasketLegTopUpRun.selector) {
                continue;
            }
            ++n;
            (, address asset,,,,, uint256 hfAfter,, address ranBy, bool read, bool alone) = abi.decode(
                logs[i].data,
                (address, address, uint256, uint256, uint256, uint256, uint256, uint256, address, bool, bool)
            );
            assertEq(asset, mockCollateralERC20, "the named leg");
            assertEq(ranBy, RUNNER, "who ran it");
            assertTrue(read, "the health after was read");
            assertGe(hfAfter, 1.5e18, "and stated");
            assertTrue(alone, "on one source");
        }
        assertEq(n, 1, "one run");
    }

    /// @dev The quotes for a sale's own plan, read as the sale reads it.
    function _saleQuotes(ICloseOutPreview.CloseOutAskKind kind) internal returns (BasketSaleFacet.LegQuotes memory) {
        return _legQuotes(abi.decode(_asked(kind), (LibBasketSale.Plan)));
    }

    /// @dev The quotes for the exit's own plan, read as the run reads it.
    function _exitQuotes() internal returns (BasketSaleFacet.LegQuotes memory) {
        BasketExitPlanFacet.BasketExitPreview memory p = abi.decode(
            _asked(ICloseOutPreview.CloseOutAskKind.ExitPlan), (BasketExitPlanFacet.BasketExitPreview)
        );
        assertTrue(p.due, "due");
        assertTrue(p.onePriceSource, "on one source");
        return _legQuotes(p.plan);
    }

    function _runBasketExit(BasketSaleFacet.LegQuotes memory q) internal {
        vm.prank(RUNNER);
        BasketExitFacet(address(diamond)).runBasketExit(LOAN, q, type(uint64).max);
    }

    function _skip(Vm.Log[] memory logs) internal pure returns (uint8 reason) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length == 0) continue;
            if (logs[i].topics[0] != BasketExitFacet.StandingInstructionSkipped.selector) continue;
            (reason,,) = abi.decode(logs[i].data, (uint8, uint256, address));
        }
    }
}

/// @notice Every test above, with the collateral priced by an exchange rate:
///         its underlying's source is the silent one.
contract CloseOutPreviewRatePricedTest is CloseOutPreviewTest {
    function _pricing() internal pure override returns (Pricing) {
        return Pricing.Rate;
    }
}

/// @notice The same, where the token has a price feed of its own as well.
contract CloseOutPreviewRateBesideFeedTest is CloseOutPreviewTest {
    function _pricing() internal pure override returns (Pricing) {
        return Pricing.RateBesideAnOwnFeed;
    }

    /// @notice The guard's plain question asks about the underlying too.
    function test_TheGuardSaysAReadingIsNeeded_ForTheToken() public {
        _old(START);
        (bool needed, bytes32 id,,) = OracleFacet(address(diamond)).crossCheckNeeded(mockCollateralERC20);
        assertTrue(needed, "the underlying's reading");
        assertEq(id, ID, "from its source");
    }
}

/// @notice A basket whose first leg is priced by an exchange rate.
contract CloseOutPreviewBasketRatePricedTest is CloseOutPreviewBasketTest {
    function _pricing() internal pure override returns (Pricing) {
        return Pricing.Rate;
    }
}

/// @notice The same, where that leg's token has a price feed of its own.
contract CloseOutPreviewBasketRateBesideFeedTest is CloseOutPreviewBasketTest {
    function _pricing() internal pure override returns (Pricing) {
        return Pricing.RateBesideAnOwnFeed;
    }
}
