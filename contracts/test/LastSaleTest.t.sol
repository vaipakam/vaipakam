// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {CustodyInvariantBase} from "./invariants/CustodyInvariantBase.sol";
import {CustodyHandler} from "./invariants/CustodyHandler.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {ILastSale, ILastSaleTypes} from "../src/interfaces/ILastSale.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {ForcedSalePreviewFacet} from "../src/facets/ForcedSalePreviewFacet.sol";
import {LastSaleFacet} from "../src/facets/LastSaleFacet.sol";
import {ILastSale, ILastSaleTypes} from "../src/interfaces/ILastSale.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {RepayPeriodicFacet} from "../src/facets/RepayPeriodicFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {IPriceSilence} from "../src/interfaces/IPriceSilence.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibLastSale} from "../src/libraries/LibLastSale.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {OutflowLimitViewFacet} from "../src/facets/OutflowLimitViewFacet.sol";
import {LibTestOutflowLimit} from "./helpers/LibTestOutflowLimit.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {OddCallbackERC20} from "./mocks/OddCallbackERC20.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";

/**
 * @title  LastSaleTest
 * @notice #3640 — the last resort of a loan priced at opening whose price
 *         source ended: the start of the last sale, a purchase, and the end
 *         in kind when nobody bought. The guard's record is scripted here
 *         (its own rules are `PriceGuardSilenceTest`'s); everything else is
 *         the full Diamond of the custody harness.
 */
contract LastSaleTest is CustodyInvariantBase {
    uint32 internal constant SALE = 72 hours;
    uint8 internal constant HALVINGS = 10;
    /// @dev Where the price starts with ten halvings: 4 times 2^10.
    uint256 internal constant FIRST = 4096;
    address internal constant SOURCE = address(0x50CE);

    CustodyHandler internal handler;
    address internal buyer;
    uint256 internal _seed = 900;
    uint64 internal _recordedAt;

    function setUp() public {
        vm.warp(vm.getBlockTimestamp() + 40 days);
        _deployCustodyHarness();
        handler = _deployCustodyHandler();
        buyer = makeAddr("lastSaleBuyer");
        vm.prank(buyer);
        IERC20(usdc).approve(address(diamond), type(uint256).max);
        _recordedAt = uint64(vm.getBlockTimestamp());
        IPriceSilence.SilenceRecord memory none;
        vm.mockCall(_guard(), abi.encodeWithSelector(IPriceSilence.silenceRecord.selector), abi.encode(none));
    }

    // ─── The start ────────────────────────────────────────────────────────

    /// @notice The sale starts only for an Active loan priced at opening, past
    ///         its grace, with a source that has ended; once.
    function test_start_refusalsInTurn_thenOnce() public {
        uint256 id = _open();
        _end(weth, true);
        _expect(id, abi.encodeWithSelector(ILastSaleTypes.NotDefaultedYet.selector));
        vm.warp(_graceEnd(id));
        _expect(id, abi.encodeWithSelector(ILastSaleTypes.NotDefaultedYet.selector));
        vm.warp(_graceEnd(id) + 1);
        _end(weth, false);
        _expect(id, abi.encodeWithSelector(ILastSaleTypes.LastResortNotOpen.selector, id));
        assertEq(uint8(_view(id).phase), uint8(ILastSaleTypes.LastSalePhase.Waiting));
        _end(weth, true);
        assertEq(uint8(_view(id).phase), uint8(ILastSaleTypes.LastSalePhase.Open));

        vm.expectEmit(address(diamond));
        emit LastSaleFacet.LastSaleStarted(
            id,
            weth,
            SOURCE,
            _recordedAt,
            SALE,
            _view(id).owed * FIRST,
            _view(id).owed,
            HALVINGS,
            _one(weth),
            _one(_loan(id).collateralAmount),
            usdc,
            _view(id).owed
        );
        _sale().startLastSale(id);
        ILastSaleTypes.LastSaleView memory v = _view(id);
        assertEq(uint8(v.phase), uint8(ILastSaleTypes.LastSalePhase.OnSale));
        assertEq(v.priceNow, v.owed * FIRST, "where it starts");
        assertEq(v.endsAt, vm.getBlockTimestamp() + SALE);
        assertEq(v.refusal.length, 0, "a purchase would run");
        _expect(id, abi.encodeWithSelector(ILastSaleTypes.LastSaleRunning.selector, id, v.endsAt));
    }

    /// @notice A loan agreed without a price, and one that isn't open, have no
    ///         last resort.
    function test_start_unpricedLoanAndClosedLoanRefused() public {
        uint256 id = _late();
        LibVaipakam.Loan memory l = _loan(id);
        l.collateralLiquidity = LibVaipakam.LiquidityStatus.Illiquid;
        TestMutatorFacet(address(diamond)).setLoan(id, l);
        _expect(id, abi.encodeWithSelector(ILastSaleTypes.LastResortUnpricedLoan.selector, id));
        assertEq(uint8(_view(id).phase), uint8(ILastSaleTypes.LastSalePhase.None));
        l.collateralLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        l.status = LibVaipakam.LoanStatus.Repaid;
        TestMutatorFacet(address(diamond)).setLoan(id, l);
        _expect(id, abi.encodeWithSelector(IVaipakamErrors.InvalidLoanStatus.selector));
    }

    /// @notice The lending asset's ended source opens the sale too.
    function test_start_theLendingAssetsSourceEnded() public {
        uint256 id = _open();
        vm.warp(_graceEnd(id) + 1);
        _end(usdc, true);
        _sale().startLastSale(id);
        ILastSaleTypes.LastSaleView memory v = _view(id);
        assertEq(v.silentAsset, usdc);
        assertEq(uint8(v.phase), uint8(ILastSaleTypes.LastSalePhase.OnSale));
        _buy(id, v.priceNow);
        assertEq(uint8(_loan(id).status), uint8(LibVaipakam.LoanStatus.Defaulted));
    }

    // ─── The price ────────────────────────────────────────────────────────

    /// @notice Fast to four times what is owed in the first third, to twice
    ///         that in the second and to what is owed in the last second; one
    ///         second later the sale is over.
    function test_price_fallsToWhatIsOwed() public {
        uint256 id = _started();
        uint256 t0 = vm.getBlockTimestamp();
        uint256 s = _view(id).owed;
        vm.warp(t0 + SALE / 3);
        assertEq(_view(id).priceNow, 4 * s, "after the first third");
        vm.warp(t0 + SALE / 3 * 2);
        ILastSaleTypes.LastSaleView memory v = _view(id);
        assertEq(v.priceNow, 2 * s, "after the second");
        assertEq(v.slowFrom, s);
        vm.warp(t0 + SALE);
        v = _view(id);
        assertEq(v.priceNow, v.owed, "the last second");
        assertEq(uint8(v.phase), uint8(ILastSaleTypes.LastSalePhase.OnSale));
        uint256 snap = vm.snapshotState();
        _buy(id, v.owed);
        vm.revertToState(snap);

        vm.warp(t0 + SALE + 1);
        assertEq(uint8(_view(id).phase), uint8(ILastSaleTypes.LastSalePhase.InKind));
        _fund(v.owed * 4);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(ILastSaleTypes.LastSaleOver.selector, id));
        _sale().buyAtLastSale(id, type(uint256).max, _one(uint256(0)));
        _expect(id, abi.encodeWithSelector(ILastSaleTypes.LastSaleOver.selector, id));
    }

    /// @notice A part repayment, whoever makes it, lowers only where the
    ///         price ends: the start stays a multiple of what the loan opened
    ///         with.
    function test_price_aPartRepaymentLowersOnlyTheEnd() public {
        uint256 id = _open();
        LibVaipakam.Loan memory l = _loan(id);
        l.allowsPartialRepay = true;
        TestMutatorFacet(address(diamond)).setLoan(id, l);
        address stranger = makeAddr("partPayer");
        ERC20Mock(usdc).mint(stranger, l.principal * 2);
        vm.startPrank(stranger);
        IERC20(usdc).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayPartial(id, l.principal - 1);
        vm.stopPrank();
        assertEq(_loan(id).principal, 1, "one unit is left");

        vm.warp(_graceEnd(id) + 1);
        _end(weth, true);
        _sale().startLastSale(id);
        uint256 t0 = vm.getBlockTimestamp();
        ILastSaleTypes.LastSaleView memory v = _view(id);
        assertGe(v.priceNow, l.principal * FIRST, "a multiple of what the loan opened with");
        assertGt(v.halvings, HALVINGS, "more halvings, down to four times the rest");
        vm.warp(t0 + SALE / 3);
        v = _view(id);
        assertEq(v.priceNow, 4 * v.slowFrom);
        // At one halving an hour the fast third is still above what the loan
        // opened with after eleven of its hours.
        vm.warp(t0 + 11 hours);
        assertGt(_view(id).priceNow, l.principal);
        vm.warp(t0 + SALE);
        v = _view(id);
        assertEq(v.priceNow, v.owed, "it ends at what is owed");
        // Not the last second: a purchase needs a sale that still runs.
        vm.warp(t0 + SALE - 1);
        (uint256 paid,) = _buy(id, _view(id).priceNow);
        assertGt(paid, 0, "a purchase for next to nothing still pays");
        assertEq(uint8(_loan(id).status), uint8(LibVaipakam.LoanStatus.Defaulted));
    }

    /// @notice A debt far above any real one: the start and a purchase in the
    ///         first second still work, and every unit is accounted for.
    function test_price_aHugeDebt_startsAndSells() public {
        uint256 id = _open();
        LibVaipakam.Loan memory l = _loan(id);
        l.principal = 2 ** 200;
        TestMutatorFacet(address(diamond)).setLoan(id, l);
        vm.warp(_graceEnd(id) + 1);
        _end(weth, true);
        _sale().startLastSale(id);
        ILastSaleTypes.LastSaleView memory v = _view(id);
        assertGe(v.priceNow, v.owed * FIRST);
        vm.recordLogs();
        (uint256 paid,) = _buy(id, v.priceNow);
        (uint256 lenderPaid, uint256 treasuryPaid, uint256 held) = _bought();
        assertEq(lenderPaid + treasuryPaid + held, paid);
    }

    /// @notice A pause of the platform stands still in the sale, and stops a
    ///         purchase.
    function test_price_aPauseStandsStill() public {
        uint256 id = _started();
        uint256 t0 = vm.getBlockTimestamp();
        vm.warp(t0 + 10 hours);
        uint256 before = _view(id).priceNow * 1e18 / _view(id).owed;
        AdminFacet(address(diamond)).pause();
        vm.warp(t0 + 30 hours);
        assertGt(_view(id).refusal.length, 0, "refused while paused");
        AdminFacet(address(diamond)).unpause();
        ILastSaleTypes.LastSaleView memory v = _view(id);
        assertApproxEqRel(v.priceNow * 1e18 / v.owed, before, 1e15, "the price has not moved on");
        assertEq(v.endsAt, t0 + SALE + 20 hours);
    }

    // ─── The purchase ─────────────────────────────────────────────────────

    /// @notice Everything the buyer paid is the treasury's part, the lender's
    ///         side and what is held for the borrower's side, to the last unit;
    ///         the whole lot reaches the buyer, and both sides then claim.
    function test_buy_theMoneyAndTheLot() public {
        uint256 id = _started();
        vm.warp(vm.getBlockTimestamp() + 20 hours);
        LibVaipakam.Loan memory l = _loan(id);
        ILastSaleTypes.LastSaleView memory v = _view(id);
        uint256 treasury0 = IERC20(usdc).balanceOf(treasuryEOA);
        uint256 diamond0 = IERC20(usdc).balanceOf(address(diamond));
        vm.recordLogs();
        (uint256 paid, uint256 received) = _buy(id, v.priceNow);
        (uint256 lenderPaid, uint256 treasuryPaid, uint256 held) = _bought();

        assertEq(paid, v.priceNow);
        assertEq(received, l.collateralAmount);
        assertEq(IERC20(weth).balanceOf(buyer), l.collateralAmount, "the lot reached the buyer");
        assertEq(lenderPaid + treasuryPaid + held, paid, "every unit is somebody's");
        assertEq(lenderPaid + treasuryPaid, v.owed, "the lender's side and the treasury take what is owed");
        assertEq(IERC20(usdc).balanceOf(treasuryEOA) - treasury0, treasuryPaid, "the treasury was paid");
        assertEq(IERC20(usdc).balanceOf(address(diamond)), diamond0, "nothing stays on the platform");
        assertEq(uint8(_loan(id).status), uint8(LibVaipakam.LoanStatus.Defaulted));
        (address asset, uint256 amount, bool claimed) = ClaimViewFacet(address(diamond)).getBorrowerSurplusClaim(id);
        assertEq(asset, usdc);
        assertEq(amount, held);
        assertFalse(claimed);

        vm.prank(l.lender);
        ClaimFacet(address(diamond)).claimAsLender(id);
        vm.prank(l.borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(id);
        assertEq(uint8(_loan(id).status), uint8(LibVaipakam.LoanStatus.Settled), "both claims settle it");
        vm.expectRevert(IVaipakamErrors.InvalidLoanStatus.selector);
        vm.prank(buyer);
        _sale().buyAtLastSale(id, type(uint256).max, _one(uint256(0)));
    }

    /// @notice A last sale far above the room all vaults share completes, and
    ///         the room falls by the treasury's share alone: the buyer paid
    ///         for the collateral, so that part is an exchange.
    function test_buy_aboveTheSharedRoom_onlyTheTreasuryShareCounts() public {
        uint256 id = _started();
        uint256 price = _view(id).priceNow;
        uint128 cap = 1_000e18;
        LibTestOutflowLimit.set(address(diamond), type(uint128).max, type(uint128).max, cap);
        vm.recordLogs();
        _buy(id, price);
        (, uint256 treasuryPaid,) = _bought();
        assertGt(treasuryPaid, 0);
        (uint256 p, uint8 dec) = OracleFacet(address(diamond)).getAssetPrice(usdc);
        uint256 worth = (treasuryPaid * p * 1e18) / 10 ** (uint256(dec) + ERC20Mock(usdc).decimals());
        assertGt((price * p * 1e18) / 10 ** (uint256(dec) + ERC20Mock(usdc).decimals()), cap, "fixture: above the room");
        assertLt(worth, cap, "fixture: the share fits");
        (, uint256 roomNow,,) = OutflowLimitViewFacet(address(diamond)).withdrawRoom(usdc);
        assertEq(cap - roomNow, worth, "only the treasury's share left");
        (, uint256 collateralRoom,,) = OutflowLimitViewFacet(address(diamond)).withdrawRoom(weth);
        assertEq(collateralRoom, cap, "the collateral is an exchange");
    }

    /// @notice Three earlier sellers of the loan are paid out of the lender's
    ///         side, and every unit the buyer paid is in somebody's vault or
    ///         with the treasury.
    function test_buy_withThreeEarlierSellers_everyUnitIsSomebodys() public {
        uint256 id = _late();
        address[3] memory sellers = [makeAddr("seller1"), makeAddr("seller2"), makeAddr("seller3")];
        for (uint256 i; i < 3; ++i) {
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(sellers[i]);
            TestMutatorFacet(address(diamond)).pushSellerClaimRaw(id, sellers[i], 1e18 * (i + 1));
        }
        _sale().startLastSale(id);
        vm.warp(vm.getBlockTimestamp() + 30 hours);
        LibVaipakam.Loan memory l = _loan(id);
        uint256 before = IERC20(usdc).balanceOf(treasuryEOA) + _inVault(l.lender) + _inVault(l.borrower);
        (uint256 paid,) = _buy(id, _view(id).priceNow);
        vm.prank(l.lender);
        ClaimFacet(address(diamond)).claimAsLender(id);
        uint256 toSellers;
        for (uint256 i; i < 3; ++i) {
            uint256 got = _inVault(sellers[i]);
            assertGt(got, 0, "each seller is paid");
            assertLe(got, 1e18 * (i + 1), "and no more than the claim");
            toSellers += got;
        }
        uint256 afterwards = IERC20(usdc).balanceOf(treasuryEOA) + _inVault(l.lender) + _inVault(l.borrower);
        assertEq(afterwards - before + toSellers, paid, "every unit is somebody's");
    }

    /// @notice Of two buyers in one block the second is refused and pays
    ///         nothing.
    function test_buy_theSecondInTheBlock_refused() public {
        uint256 id = _started();
        uint256 price = _view(id).priceNow;
        _buy(id, price);
        address second = makeAddr("secondBuyer");
        ERC20Mock(usdc).mint(second, price);
        vm.startPrank(second);
        IERC20(usdc).approve(address(diamond), type(uint256).max);
        vm.expectRevert(IVaipakamErrors.InvalidLoanStatus.selector);
        _sale().buyAtLastSale(id, price, _one(uint256(0)));
        vm.stopPrank();
        assertEq(IERC20(usdc).balanceOf(second), price);
    }

    /// @notice The buyer's two limits, a flagged buyer, and the lender's side
    ///         as the buyer.
    function test_buy_limitsAndWhoMayBuy() public {
        uint256 id = _started();
        ILastSaleTypes.LastSaleView memory v = _view(id);
        _fund(v.priceNow);
        vm.startPrank(buyer);
        vm.expectRevert(
            abi.encodeWithSelector(ILastSaleTypes.LastSalePriceAbove.selector, v.priceNow, v.priceNow - 1)
        );
        _sale().buyAtLastSale(id, v.priceNow - 1, _one(uint256(0)));
        vm.expectRevert(abi.encodeWithSelector(ILastSaleTypes.LastSaleReceivesBelow.selector, weth, v.lots[0], v.lots[0] + 1));
        _sale().buyAtLastSale(id, v.priceNow, _one(v.lots[0] + 1));
        vm.expectRevert(abi.encodeWithSelector(ILastSaleTypes.LastSaleLeastCount.selector, 0, 1));
        _sale().buyAtLastSale(id, v.priceNow, new uint256[](0));
        vm.stopPrank();

        sanctionsList.setFlagged(buyer, true);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, buyer));
        _sale().buyAtLastSale(id, v.priceNow, _one(v.lots[0]));

        address lender = _loan(id).lender;
        ERC20Mock(usdc).mint(lender, v.priceNow);
        uint256 lot0 = IERC20(weth).balanceOf(lender);
        vm.prank(lender);
        _sale().buyAtLastSale(id, v.priceNow, _one(v.lots[0]));
        assertEq(IERC20(weth).balanceOf(lender) - lot0, v.lots[0], "the lender's side may buy");
    }

    /// @notice A lending asset that keeps a part of every transfer pays less
    ///         than the price, so the purchase is refused whole.
    function test_buy_aPaymentThatDoesNotAllArrive_refused() public {
        uint256 id = _started();
        uint256 price = _view(id).priceNow;
        _fund(price);
        vm.etch(usdc, address(new OddCallbackERC20()).code);
        OddCallbackERC20(usdc).setFee(100, false);
        vm.prank(buyer);
        vm.expectRevert();
        _sale().buyAtLastSale(id, price, _one(uint256(0)));
        assertEq(uint8(_loan(id).status), uint8(LibVaipakam.LoanStatus.Active));
    }

    /// @notice The borrower's side may still repay in full while the sale
    ///         runs, and that ends it.
    function test_repayInFullDuringTheSale() public {
        uint256 id = _started();
        LibVaipakam.Loan memory l = _loan(id);
        ERC20Mock(usdc).mint(l.borrower, l.principal * 4);
        vm.prank(l.borrower);
        RepayFacet(address(diamond)).repayLoan(id);
        assertEq(uint8(_loan(id).status), uint8(LibVaipakam.LoanStatus.Repaid));
        vm.prank(buyer);
        vm.expectRevert(IVaipakamErrors.InvalidLoanStatus.selector);
        _sale().buyAtLastSale(id, type(uint256).max, _one(uint256(0)));
    }

    // ─── Repaying while the loan waits ────────────────────────────────────

    /// @notice Past its grace a loan with both prices is repaid in full only,
    ///         until its default lands; without a price of either asset it
    ///         takes part repayments too, and none again when the price is
    ///         back.
    function test_repayAfterGrace_openWhileAPriceIsMissing() public {
        uint256 id = _partLoan();
        assertEq(_window(id), uint8(ILastSaleTypes.RepaymentWindow.BeforeGraceEnd));
        vm.warp(_graceEnd(id));
        assertEq(_window(id), uint8(ILastSaleTypes.RepaymentWindow.BeforeGraceEnd));
        vm.warp(_graceEnd(id) + 1);
        _expectFullOnly(id);

        address[2] memory assets = [weth, usdc];
        for (uint256 i; i < 2; ++i) {
            uint256 snap = vm.snapshotState();
            (OracleFacet.PriceStatus st, uint256 price, uint8 dec) =
                OracleFacet(address(diamond)).getAssetPriceStatus(assets[i]);
            _noPrice(assets[i]);
            assertEq(_window(id), uint8(ILastSaleTypes.RepaymentWindow.WaitsForPrice));
            _repayPartly(id);
            _repayWhole(id);
            assertEq(_window(id), uint8(ILastSaleTypes.RepaymentWindow.None));
            vm.revertToState(snap);
            // The price is back.
            vm.mockCall(
                address(diamond),
                abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, assets[i]),
                abi.encode(st, price, dec)
            );
            _expectFullOnly(id);
        }
    }

    /// @notice The repayment stays open before the last sale, while it runs
    ///         and after it, until the default hands the collateral over.
    function test_repayAfterGrace_openUntilTheCollateralLeft() public {
        uint256 id = _partLoan();
        vm.warp(_graceEnd(id) + 1);
        _end(weth, true);
        _repayPartly(id);
        _sale().startLastSale(id);
        uint256 before = _view(id).owed;
        _repayPartly(id);
        assertLt(_view(id).owed, before, "a part repayment lowers where the price ends");
        assertEq(uint8(_view(id).phase), uint8(ILastSaleTypes.LastSalePhase.OnSale), "the sale goes on");
        vm.warp(vm.getBlockTimestamp() + SALE + 1);
        assertEq(uint8(_view(id).phase), uint8(ILastSaleTypes.LastSalePhase.InKind));
        uint256 snap = vm.snapshotState();
        _repayWhole(id);
        vm.revertToState(snap);
        DefaultedFacet(address(diamond)).triggerDefault(id, 0, new LibSwap.AdapterCall[](0));
        assertEq(_window(id), uint8(ILastSaleTypes.RepaymentWindow.None));
        vm.prank(_loan(id).borrower);
        vm.expectRevert(IVaipakamErrors.InvalidLoanStatus.selector);
        RepayFacet(address(diamond)).repayLoan(id);
    }

    /// @notice The price goes, comes back and goes again, a block apart. In
    ///         every block exactly one side is open: the repayment, or the
    ///         ordinary default with the last sale shut.
    function test_repayAfterGrace_priceComesAndGoes() public {
        uint256 id = _partLoan();
        vm.warp(_graceEnd(id) + 1);
        _end(weth, true);
        _sale().startLastSale(id);
        (OracleFacet.PriceStatus st, uint256 price, uint8 dec) =
            OracleFacet(address(diamond)).getAssetPriceStatus(weth);
        for (uint256 i; i < 4; ++i) {
            vm.roll(vm.getBlockNumber() + 1);
            vm.warp(vm.getBlockTimestamp() + 2);
            bool back = i % 2 == 1;
            _end(weth, !back);
            if (back) {
                vm.mockCall(
                    address(diamond),
                    abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, weth),
                    abi.encode(st, price, dec)
                );
                _expectFullOnly(id);
                _expect(id, abi.encodeWithSelector(ILastSaleTypes.LastResortNotOpen.selector, id));
                vm.prank(buyer);
                vm.expectRevert(abi.encodeWithSelector(ILastSaleTypes.LastResortNotOpen.selector, id));
                _sale().buyAtLastSale(id, type(uint256).max, _one(uint256(0)));
                // The default gets as far as its sale, which has no route here.
                uint256 sell = ForcedSalePreviewFacet(address(diamond))
                    .previewForcedSale(id, ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault).sell;
                vm.expectRevert(abi.encodeWithSelector(LibSwap.NoEnabledSwapRoute.selector, id));
                DefaultedFacet(address(diamond)).triggerDefault(id, sell, new LibSwap.AdapterCall[](0));
            } else {
                _noPrice(weth);
                _repayPartly(id);
                vm.expectPartialRevert(ILastSaleTypes.LastSaleRunning.selector);
                DefaultedFacet(address(diamond)).triggerDefault(id, 0, new LibSwap.AdapterCall[](0));
            }
        }
    }

    /// @notice A purchase and a repayment in one block: the first one closes
    ///         the loan whole and the other is refused.
    function test_repayAfterGrace_purchaseFirst_repaymentRefused() public {
        uint256 id = _started();
        LibVaipakam.Loan memory l = _loan(id);
        ERC20Mock(usdc).mint(l.borrower, l.principal * 4);
        _buy(id, _view(id).priceNow);
        vm.prank(l.borrower);
        vm.expectRevert(IVaipakamErrors.InvalidLoanStatus.selector);
        RepayFacet(address(diamond)).repayLoan(id);
    }

    /// @notice While the platform is paused nobody can close a loan that waits
    ///         for a price, so its borrower may still repay in part, until the
    ///         collateral has left.
    function test_repayAfterGrace_partStaysOpenInAPause() public {
        uint256 id = _partLoan();
        vm.warp(_graceEnd(id) + 1);
        _end(weth, true);
        _sale().startLastSale(id);
        uint256 snap = vm.snapshotState();
        AdminFacet(address(diamond)).pause();
        vm.warp(vm.getBlockTimestamp() + 2 hours);
        assertEq(_window(id), uint8(ILastSaleTypes.RepaymentWindow.WaitsForPrice));
        _repayPartly(id);

        vm.revertToState(snap);
        _buy(id, _view(id).priceNow);
        AdminFacet(address(diamond)).pause();
        LibVaipakam.Loan memory l = _loan(id);
        assertEq(_partRefusal(id), abi.encodeWithSelector(IVaipakamErrors.InvalidLoanStatus.selector));
        vm.prank(l.borrower);
        vm.expectRevert(IVaipakamErrors.InvalidLoanStatus.selector);
        RepayFacet(address(diamond)).repayPartial(id, l.principal / 4);
    }

    /// @notice A part repayment restarts no clock: the grace end, the sale's
    ///         start and end and the late fee's rate stay, and so does what
    ///         the price starts from.
    function test_repayAfterGrace_partRestartsNoClock() public {
        uint256 id = _partLoan();
        vm.warp(_graceEnd(id) + 1);
        _end(weth, true);
        uint256 grace = _graceEnd(id);
        uint256 start = _view(id).owed;
        _repayPartly(id);
        assertEq(_graceEnd(id), grace);
        _sale().startLastSale(id);
        ILastSaleTypes.LastSaleView memory v = _view(id);
        assertGe(v.priceNow, start * FIRST * 9 / 10, "the start is not lower for the part repaid");
        vm.warp(vm.getBlockTimestamp() + SALE / 2);
        uint256 rate = _lateRate(id);
        _repayPartly(id);
        assertEq(_lateRate(id), rate, "the rest owes the late fee at the same rate");
        ILastSaleTypes.LastSaleView memory w = _view(id);
        assertEq(w.startedAt, v.startedAt);
        assertEq(w.endsAt, v.endsAt);
        assertEq(w.slowFrom, v.slowFrom);
        assertEq(_graceEnd(id), grace);
        vm.warp(v.endsAt + 1);
        _repayPartly(id);
        assertEq(uint8(_view(id).phase), uint8(ILastSaleTypes.LastSalePhase.InKind), "still over");
        assertEq(_graceEnd(id), grace);
    }

    /// @notice While the cross-check source's silence is announced for an
    ///         asset, a close-out reads the primary answer alone and the
    ///         part repayment stays open beside it. That is the only way the
    ///         two may differ: whatever the guard answers, a loan closed to
    ///         part repayments has a default that isn't refused for its price.
    function test_repayAfterGrace_theDefaultReadsWheneverPartIsClosed() public {
        uint256 id = _partLoan();
        vm.warp(_graceEnd(id) + 1);
        uint256 sell = _toSell(id);
        (, uint256 price, uint8 dec) = OracleFacet(address(diamond)).getAssetPriceStatus(weth);
        bytes memory noRoute = abi.encodeWithSelector(LibSwap.NoEnabledSwapRoute.selector, id);

        // A counting reading: in full only, and the default reads its price.
        _expectFullOnly(id);
        _expectDefault(id, sell, noRoute);

        // No reading and no open announcement: nothing but the repayment.
        bytes memory needed = abi.encodeWithSelector(IPriceGuard.CrossCheckReadingNeeded.selector, weth, bytes32("id"));
        _guardRefuses(weth, needed);
        vm.mockCallRevert(_guard(), abi.encodeCall(IPriceGuard.getAssetPriceCloseOut, (weth)), needed);
        assertEq(_window(id), uint8(ILastSaleTypes.RepaymentWindow.WaitsForPrice));
        _expectDefault(id, sell, "");
        uint256 snap = vm.snapshotState();
        _repayPartly(id);
        vm.revertToState(snap);

        // The announcement is open: both.
        vm.mockCall(
            _guard(), abi.encodeCall(IPriceGuard.getAssetPriceCloseOut, (weth)), abi.encode(price, dec)
        );
        assertEq(_window(id), uint8(ILastSaleTypes.RepaymentWindow.WaitsForPrice));
        _expectDefault(id, sell, noRoute);
        _repayPartly(id);
        _repayWhole(id);
    }

    /// @notice A part repayment below the asset's least is refused, before
    ///         the last sale and while it runs, and changes no figure of it.
    ///         Where no least is set, the smallest one leaves a quote made
    ///         before it good for the default.
    function test_repayAfterGrace_aSmallPartUpsetsNoCloseOut() public {
        uint256 id = _partLoan();
        TestMutatorFacet(address(diamond)).setMinPartialBpsRaw(usdc, 500);
        vm.warp(_graceEnd(id) + 1);
        uint256 sell = _toSell(id);
        uint256 snap = vm.snapshotState();
        _end(weth, true);
        _refusedTooSmall(id);
        _sale().startLastSale(id);
        bytes32 before = keccak256(abi.encode(_view(id)));
        _refusedTooSmall(id);
        assertEq(keccak256(abi.encode(_view(id))), before, "the sale is as it was");
        vm.revertToState(snap);

        TestMutatorFacet(address(diamond)).setMinPartialBpsRaw(usdc, 0);
        (, uint256 price, uint8 dec) = OracleFacet(address(diamond)).getAssetPriceStatus(weth);
        _guardRefuses(
            weth, abi.encodeWithSelector(IPriceGuard.CrossCheckReadingNeeded.selector, weth, bytes32("id"))
        );
        vm.mockCall(
            _guard(), abi.encodeCall(IPriceGuard.getAssetPriceCloseOut, (weth)), abi.encode(price, dec)
        );
        IPriceSilence.SilenceRecord memory none;
        vm.mockCall(_guard(), abi.encodeWithSelector(IPriceSilence.silenceRecord.selector, weth), abi.encode(none));
        vm.prank(_loan(id).borrower);
        RepayFacet(address(diamond)).repayPartial(id, 1);
        _expectDefault(id, sell, abi.encodeWithSelector(LibSwap.NoEnabledSwapRoute.selector, id));
    }

    function _refusedTooSmall(uint256 id) internal {
        LibVaipakam.Loan memory l = _loan(id);
        vm.prank(l.borrower);
        vm.expectRevert(RepayFacet.InsufficientPartialAmount.selector);
        RepayFacet(address(diamond)).repayPartial(id, l.principal * 500 / 10_000 - 1);
        assertEq(_loan(id).principal, l.principal);
    }

    /// @dev What the time-based default has to sell now.
    function _toSell(uint256 id) internal view returns (uint256) {
        return ForcedSalePreviewFacet(address(diamond))
            .previewForcedSale(id, ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault).sell;
    }

    /// @dev The default, with no route to sell through, ends in `err`; for an
    ///      empty `err`, in a refusal of the price.
    function _expectDefault(uint256 id, uint256 sell, bytes memory err) internal {
        if (err.length != 0) vm.expectRevert(err);
        else vm.expectPartialRevert(IPriceGuard.CrossCheckReadingNeeded.selector);
        DefaultedFacet(address(diamond)).triggerDefault(id, sell, new LibSwap.AdapterCall[](0));
    }

    /// @dev The guard's ordinary answer for `asset`, refused with `err`.
    function _guardRefuses(address asset, bytes memory err) internal {
        vm.mockCallRevert(_guard(), abi.encodeCall(IPriceGuard.getAssetPrice, (asset)), err);
        vm.mockCall(
            _guard(),
            abi.encodeCall(IPriceGuard.getAssetPriceStatus, (asset)),
            abi.encode(uint8(IPriceGuard.PriceStatus.Divergent), uint256(0), uint8(0))
        );
    }

    /// @dev The late fee in BPS of what is left of the principal.
    function _lateRate(uint256 id) internal view returns (uint256) {
        return RepayPeriodicFacet(address(diamond)).previewPartialRepay(id, _loan(id).principal / 4, address(this)).lateFee * 10_000
            / (_loan(id).principal / 4);
    }

    /// @notice A loan opened without a price never waits for one.
    function test_repayAfterGrace_unpricedLoanIsInFullOnly() public {
        uint256 id = _partLoan();
        LibVaipakam.Loan memory l = _loan(id);
        l.collateralLiquidity = LibVaipakam.LiquidityStatus.Illiquid;
        TestMutatorFacet(address(diamond)).setLoan(id, l);
        vm.warp(_graceEnd(id) + 1);
        _noPrice(weth);
        _expectFullOnly(id);
    }

    /// @notice Too little gas to read the prices is refused by name; it is
    ///         never taken for a missing price.
    function test_repayAfterGrace_tooLittleGasIsNoAnswer() public {
        uint256 id = _late();
        _end(weth, false);
        bytes memory q = abi.encodeCall(ILastSale.waitsForPrice, (id));
        for (uint256 g = 60_000; g < 1_600_000; g += 20_000) {
            (bool ok, bytes memory ret) = address(diamond).staticcall{gas: g}(q);
            if (ok) assertFalse(abi.decode(ret, (bool)), "a short call answered that the loan waits");
        }
    }

    function _window(uint256 id) internal view returns (uint8) {
        return uint8(ILastSale(address(diamond)).repaymentWindow(id));
    }

    /// @dev A loan that allows part repayments, its borrower funded.
    function _partLoan() internal returns (uint256 id) {
        id = _open();
        LibVaipakam.Loan memory l = _loan(id);
        l.allowsPartialRepay = true;
        TestMutatorFacet(address(diamond)).setLoan(id, l);
        ERC20Mock(usdc).mint(l.borrower, l.principal * 4);
    }

    function _repayPartly(uint256 id) internal {
        uint256 owed = _loan(id).principal;
        assertEq(_partRefusal(id), "", "the preview agrees");
        vm.prank(_loan(id).borrower);
        RepayFacet(address(diamond)).repayPartial(id, owed / 4);
        assertEq(_loan(id).principal, owed - owed / 4);
    }

    function _repayWhole(uint256 id) internal {
        uint256 lot = _loan(id).collateralAmount;
        vm.prank(_loan(id).borrower);
        RepayFacet(address(diamond)).repayLoan(id);
        assertEq(uint8(_loan(id).status), uint8(LibVaipakam.LoanStatus.Repaid));
        (, uint256 claimable,) = ClaimViewFacet(address(diamond)).getClaimableAmount(id, false);
        assertEq(claimable, lot, "the collateral goes back whole");
    }

    /// @dev Past its grace and able to default: closed to a part repayment,
    ///      open to a full one, which leaves nothing for a default.
    function _expectFullOnly(uint256 id) internal {
        bytes memory err = abi.encodeWithSelector(RepayFacet.RepaymentPastGracePeriod.selector);
        assertEq(_window(id), uint8(ILastSaleTypes.RepaymentWindow.FullOnly));
        assertEq(_partRefusal(id), err, "the preview names it");
        LibVaipakam.Loan memory l = _loan(id);
        vm.prank(l.borrower);
        vm.expectRevert(err);
        RepayFacet(address(diamond)).repayPartial(id, l.principal / 4);
        uint256 snap = vm.snapshotState();
        _repayWhole(id);
        vm.expectRevert(IVaipakamErrors.InvalidLoanStatus.selector);
        DefaultedFacet(address(diamond)).triggerDefault(id, 0, new LibSwap.AdapterCall[](0));
        vm.revertToState(snap);
    }

    function _partRefusal(uint256 id) internal view returns (bytes memory) {
        return RepayPeriodicFacet(address(diamond)).previewPartialRepay(id, _loan(id).principal / 4, address(this)).refusal;
    }

    // ─── A source that answers ────────────────────────────────────────────

    /// @notice An answer of the source, or a price the guard vouches for,
    ///         stops the start, the purchase and the end in kind.
    function test_notEndedAnyMore_stopsAllThree() public {
        uint256 id = _started();
        uint256 t0 = vm.getBlockTimestamp();
        _end(weth, false);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(ILastSaleTypes.LastResortNotOpen.selector, id));
        _sale().buyAtLastSale(id, type(uint256).max, _one(uint256(0)));
        _expect(id, abi.encodeWithSelector(ILastSaleTypes.LastResortNotOpen.selector, id));
        vm.warp(t0 + SALE + 1);
        assertFalse(ILastSale(address(diamond)).lastResortInKind(id), "the usual rule for a price applies");
    }

    /// @notice A record made again after an answer is a new one: the old sale
    ///         does not stand, and a new one starts at its first price.
    function test_aNewRecordStartsANewSale() public {
        uint256 id = _started();
        vm.warp(vm.getBlockTimestamp() + 60 hours);
        _recordedAt += 1;
        _end(weth, true);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(ILastSaleTypes.LastSaleNotStarted.selector, id));
        _sale().buyAtLastSale(id, type(uint256).max, _one(uint256(0)));
        assertEq(uint8(_view(id).phase), uint8(ILastSaleTypes.LastSalePhase.Open));
        _sale().startLastSale(id);
        ILastSaleTypes.LastSaleView memory v = _view(id);
        assertEq(v.priceNow, v.owed * FIRST);
        assertEq(v.slowFrom, v.owed, "taken again");
    }

    /// @notice A part repayment between two sales: the second one starts from
    ///         what the loan opened with again and comes down to what is owed
    ///         at its own start.
    function test_aNewSaleAfterAPartRepayment_takesTheRestAtItsStart() public {
        uint256 id = _started();
        uint256 first = _view(id).priceNow;
        uint256 opened = _loan(id).principal;
        LibVaipakam.Loan memory l = _loan(id);
        l.allowsPartialRepay = true;
        TestMutatorFacet(address(diamond)).setLoan(id, l);
        ERC20Mock(usdc).mint(l.borrower, opened * 2);
        vm.prank(l.borrower);
        RepayFacet(address(diamond)).repayPartial(id, opened / 2);
        _end(weth, false);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        _recordedAt = uint64(vm.getBlockTimestamp());
        _end(weth, true);
        _sale().startLastSale(id);
        ILastSaleTypes.LastSaleView memory v = _view(id);
        assertGe(v.priceNow, opened * FIRST, "the start is not lower for the part repaid");
        assertLe(v.priceNow, first * 2, "nor out of reach");
        assertEq(v.slowFrom, v.owed, "the rest, taken at this start");
        vm.warp(vm.getBlockTimestamp() + SALE / 3);
        v = _view(id);
        assertEq(v.priceNow, 4 * v.slowFrom);
    }

    /// @notice A liquidation answers the same with and without a record that
    ///         stands, and asks the guard for none.
    function test_liquidation_neverAsksForARecord() public {
        uint256 id = _open();
        _end(weth, true);
        vm.expectCall(_guard(), abi.encodeWithSelector(IPriceSilence.silenceRecord.selector), 0);
        uint256 before = handler.swapLiquidations();
        for (uint256 i; i < 8 && handler.swapLiquidations() == before; ++i) handler.liquidate(i, false);
        assertEq(handler.swapLiquidations(), before + 1, "a loan was liquidated");
        assertEq(uint8(_loan(id).status), uint8(LibVaipakam.LoanStatus.Defaulted));
    }

    // ─── Nobody bought ────────────────────────────────────────────────────

    /// @notice While the sale runs the default waits for its end; after it the
    ///         default hands the whole collateral to the lender's side, with no
    ///         price of the asset, and the treasury takes nothing.
    function test_unsold_theDefaultHandsItOver() public {
        uint256 id = _started();
        LibVaipakam.Loan memory l = _loan(id);
        uint256 endsAt = _view(id).endsAt;
        _noPrice(weth);
        LibSwap.AdapterCall[] memory none = new LibSwap.AdapterCall[](0);
        vm.expectRevert(abi.encodeWithSelector(ILastSaleTypes.LastSaleRunning.selector, id, endsAt));
        DefaultedFacet(address(diamond)).triggerDefault(id, 0, none);

        vm.warp(endsAt + 1);
        uint256 treasury0 = IERC20(weth).balanceOf(treasuryEOA);
        vm.expectEmit(address(diamond));
        emit LastSaleFacet.LastResortInKind(id, weth, weth, l.collateralAmount);
        DefaultedFacet(address(diamond)).triggerDefault(id, 0, none);
        assertEq(uint8(_loan(id).status), uint8(LibVaipakam.LoanStatus.Defaulted));
        assertEq(IERC20(weth).balanceOf(treasuryEOA), treasury0, "the treasury takes nothing");
        address vault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(l.lender);
        vm.prank(l.lender);
        ClaimFacet(address(diamond)).claimAsLender(id);
        assertGe(IERC20(weth).balanceOf(vault), l.collateralAmount, "whole, to the holder's vault");
    }

    /// @notice With no sale started the default still waits for a price.
    function test_noSale_theDefaultWaits() public {
        uint256 id = _late();
        _noPrice(weth);
        LibSwap.AdapterCall[] memory none = new LibSwap.AdapterCall[](0);
        vm.expectRevert();
        DefaultedFacet(address(diamond)).triggerDefault(id, 0, none);
        assertEq(uint8(_loan(id).status), uint8(LibVaipakam.LoanStatus.Active));
    }

    /// @notice Only the platform's own default records the end in kind.
    function test_recordInKind_isThePlatformsOwn() public {
        uint256 id = _started();
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        _sale().recordLastResortInKind(id);
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    function _one(address a) internal pure returns (address[] memory r) {
        r = new address[](1);
        r[0] = a;
    }

    function _one(uint256 a) internal pure returns (uint256[] memory r) {
        r = new uint256[](1);
        r[0] = a;
    }

    function _guard() internal view returns (address) {
        return LibTestPriceGuard.guardOf(address(diamond));
    }

    function _sale() internal view returns (LastSaleFacet) {
        return LastSaleFacet(address(diamond));
    }

    function _view(uint256 id) internal view returns (ILastSaleTypes.LastSaleView memory) {
        return ILastSale(address(diamond)).lastSale(id);
    }

    function _loan(uint256 id) internal view returns (LibVaipakam.Loan memory) {
        return LoanFacet(address(diamond)).getLoanDetails(id);
    }

    function _graceEnd(uint256 id) internal view returns (uint256 graceEnd) {
        (,,, graceEnd) = LoanClockFacet(address(diamond)).getLoanDeadlines(id);
    }

    /// @dev The guard's record for `asset` as every caller reads it.
    function _end(address asset, bool ended) internal {
        IPriceSilence.SilenceRecord memory r = IPriceSilence.SilenceRecord({
            recordedAt: _recordedAt,
            confirmedAt: _recordedAt + 30 days,
            countedFor: 30 days,
            waitFor: 30 days,
            saleFor: SALE,
            source: SOURCE,
            ended: ended,
            halvings: HALVINGS
        });
        vm.mockCall(_guard(), abi.encodeWithSelector(IPriceSilence.silenceRecord.selector, asset), abi.encode(r));
    }

    function _noPrice(address asset) internal {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, asset),
            abi.encode(uint8(IPriceGuard.PriceStatus.Unavailable), uint256(0), uint8(0))
        );
    }

    function _open() internal returns (uint256) {
        handler.openLoan(++_seed, 1_000e18, 0);
        uint256[] memory ids = handler.loanIds();
        return ids[ids.length - 1];
    }

    /// @dev Past its grace, with the collateral's source ended.
    function _late() internal returns (uint256 id) {
        id = _open();
        vm.warp(_graceEnd(id) + 1);
        _end(weth, true);
    }

    function _started() internal returns (uint256 id) {
        id = _late();
        _sale().startLastSale(id);
    }

    function _expect(uint256 id, bytes memory err) internal {
        vm.expectRevert(err);
        _sale().startLastSale(id);
    }

    /// @dev What `who`'s vault holds of the lending asset.
    function _inVault(address who) internal view returns (uint256) {
        return IERC20(usdc).balanceOf(VaultFactoryFacet(address(diamond)).getUserVaultAddress(who));
    }

    function _fund(uint256 amount) internal {
        ERC20Mock(usdc).mint(buyer, amount);
    }

    function _buy(uint256 id, uint256 price) internal returns (uint256 paid, uint256 received) {
        _fund(price);
        vm.prank(buyer);
        uint256[] memory got;
        (paid, got) = _sale().buyAtLastSale(id, price, _one(uint256(1)));
        received = got[0];
    }

    /// @dev The three shares the purchase's own event states.
    function _bought() internal returns (uint256 lenderPaid, uint256 treasuryPaid, uint256 held) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != LastSaleFacet.LastSaleBought.selector) continue;
            (,, lenderPaid, treasuryPaid, held,,,) =
                abi.decode(
                    logs[i].data, (address, uint256, uint256, uint256, uint256, address[], uint256[], uint256[])
                );
            return (lenderPaid, treasuryPaid, held);
        }
        fail("no purchase stated");
    }
}

