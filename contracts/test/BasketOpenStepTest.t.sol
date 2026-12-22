// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestListCase} from "./helpers/LibTestListCase.sol";
import {LibTestGuard} from "./helpers/LibTestGuard.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {BasketSaleTestHost} from "./BasketSaleTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibBasketSale} from "../src/libraries/LibBasketSale.sol";
import {IInterestPaymentHost} from "../src/libraries/LibInterestPayment.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {BasketSaleFacet} from "../src/facets/BasketSaleFacet.sol";
import {BasketOpenSaleFacet} from "../src/facets/BasketOpenSaleFacet.sol";
import {BasketOpenStepFacet} from "../src/facets/BasketOpenStepFacet.sol";
import {SaleFloorFacet} from "../src/facets/SaleFloorFacet.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {LibLoanCollateral} from "../src/libraries/LibLoanCollateral.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {NumeraireConfigFacet} from "../src/facets/NumeraireConfigFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {IBasketHealth} from "../src/interfaces/IBasketHealth.sol";
import {IBasketLienHost} from "../src/interfaces/IBasketLienHost.sol";
import {IBasketSaleEvents} from "../src/interfaces/IBasketSaleEvents.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSwapAdapter} from "./mocks/MockSwapAdapter.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Vm} from "forge-std/Vm.sol";

/// @title BasketOpenStepTest
/// @notice #4537 part C3a — the periodic interest sale on a basket loan:
///         the legs sold to the period's shortfall in the chain's order and
///         under the one basket floor, booked through the one interest
///         booking, the loan left open with the period advanced; a leg sale
///         that would lower the basket's health refused by name (and named by
///         the keeper preview); the same preconditions as the single-asset
///         settlement; and the floor reading each leg's own recorded tier.
contract BasketOpenStepTest is SetupTest {
    uint256 internal constant LOAN = 1;
    uint256 internal constant ADAPTER_IDX = 1;
    uint256 internal constant PLEDGED_A = 5000 ether;
    uint256 internal constant PLEDGED_B = 5000 ether;

    MockSwapAdapter internal adapter;
    address internal keeper = makeAddr("basket-periodic-keeper");
    address internal tokB;
    uint256 internal startTs;

    function setUp() public {
        setupHelper();
        vm.prank(owner);
        NumeraireConfigFacet(address(diamond)).setPeriodicInterestEnabled(true);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setMaxOfferDurationDays(2 * 365);
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        adapter = new MockSwapAdapter("basket-periodic");
        ERC20Mock(mockERC20).mint(address(adapter), 1_000_000 ether);
        AdminFacet(address(diamond)).addSwapAdapter(address(adapter));
        adapter.setTokenPrice(mockERC20, 1_000 * 1e8);

        tokB = address(new ERC20Mock("BasketLegB", "BLB", 18));
        // Leg A worth 2,000 principal units, leg B 500.
        _price(mockCollateralERC20, 400 * 1e8);
        _price(tokB, 100 * 1e8);

        _createLoan();
        startTs = uint256(LoanFacet(address(diamond)).getLoanDetails(LOAN).startTime);
        _cutHost();
        ERC20Mock(tokB).mint(borrower, PLEDGED_B);
        vm.startPrank(borrower);
        IERC20(tokB).approve(address(diamond), PLEDGED_B);
        VaultDepositoryFacet(address(diamond)).depositToVault(uint8(LibVaipakam.AssetType.ERC20), tokB, 0, PLEDGED_B);
        vm.stopPrank();

        LibVaipakam.BasketLeg[] memory legs = new LibVaipakam.BasketLeg[](2);
        legs[0] = LibVaipakam.BasketLeg(mockCollateralERC20, PLEDGED_A, 0, 0, 0);
        legs[1] = LibVaipakam.BasketLeg(tokB, PLEDGED_B, 0, 0, 0);
        BasketSaleTestHost(address(diamond)).convertToBasket(LOAN, legs);
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    function _price(address token, uint256 price8) internal {
        mockOraclePrice(token, price8, 8);
        adapter.setTokenPrice(token, price8);
    }

    function _cutHost() internal {
        BasketSaleTestHost host = new BasketSaleTestHost();
        bytes4[] memory sel = new bytes4[](1);
        sel[0] = BasketSaleTestHost.convertToBasket.selector;
        // #4537 part B — the lien host routes the seam entries on
        // CollateralLienFacet; this test's stubs replace them to observe the
        // calls on a seeded basket that has no basket lien.
        bytes4[] memory seam = new bytes4[](2);
        seam[0] = IBasketLienHost.decrementBasketLegLien.selector;
        seam[1] = IBasketLienHost.incrementBasketLegLien.selector;
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](2);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(host), action: IDiamondCut.FacetCutAction.Add, functionSelectors: sel
        });
        cuts[1] = IDiamondCut.FacetCut({
            facetAddress: address(host), action: IDiamondCut.FacetCutAction.Replace, functionSelectors: seam
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
    }

    function _createLoan() internal {
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond),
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
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.Monthly,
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

    /// @dev Past the first period's grace (monthly: 30 days + 1 day grace).
    function _pastGrace() internal {
        vm.warp(startTs + 31 days + 1);
        // Keep the prices fresh after the warp.
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        _price(mockCollateralERC20, 400 * 1e8);
        _price(tokB, 100 * 1e8);
    }

    function _quotes(LibBasketSale.Plan memory p) internal pure returns (BasketSaleFacet.LegQuotes memory q) {
        q.quotes = new uint256[](p.legs.length);
        q.calls = new LibSwap.AdapterCall[][](p.legs.length);
        for (uint256 k; k < p.legs.length; ++k) {
            q.quotes[k] = p.legs[k].sell;
            q.calls[k] = new LibSwap.AdapterCall[](1);
            q.calls[k][0] = LibSwap.AdapterCall({adapterIdx: ADAPTER_IDX, data: ""});
        }
    }

    function _preview() internal view returns (BasketOpenStepFacet.PeriodicPreview memory) {
        return BasketOpenStepFacet(address(diamond)).previewBasketPeriodic(LOAN);
    }

    // ─── The sale ─────────────────────────────────────────────────────────

    /// @notice A short period past its grace: the legs sell to the shortfall,
    ///         the lender is paid through the one interest booking, the loan
    ///         stays open with the period advanced, nothing is returned in
    ///         kind, and every unit of the proceeds is stated.
    function test_periodicSale_paysThePeriod_loanStaysOpen() public {
        _pastGrace();
        BasketOpenStepFacet.PeriodicPreview memory v = _preview();
        assertTrue(v.due, "due");
        assertEq(v.refusal.length, 0, "no refusal on a healthy basket");
        assertGe(v.hfAfter, v.hfBefore, "health does not fall");

        uint256 lenderBefore = IERC20(mockERC20).balanceOf(_vaultOf(lender));
        vm.recordLogs();
        vm.prank(keeper);
        BasketOpenStepFacet(address(diamond)).settleBasketPeriodicInterest(LOAN, _quotes(v.plan));
        Vm.Log[] memory logs = vm.getRecordedLogs();

        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(LOAN);
        assertEq(uint8(l.status), uint8(LibVaipakam.LoanStatus.Active), "loan stays open");
        assertEq(uint256(l.lastPeriodicInterestSettledAt), startTs + 30 days, "period advanced once");

        (uint256 sold, uint256 returned, uint256 settled, uint256 periodic) = _count(logs);
        assertGe(sold, 1, "a leg sold");
        assertEq(returned, 0, "nothing returned in kind on an open loan");
        assertEq(settled, 1, "one BasketSaleSettled");
        assertEq(periodic, 1, "one BasketPeriodicInterestSettled");
        _assertSettledStatesEveryUnit(logs);
        assertGt(IERC20(mockERC20).balanceOf(_vaultOf(lender)) + _heldForLender(), lenderBefore, "lender side paid");
    }

    /// @notice The measured check: when the booking credits less than the
    ///         sale paid (a lending token that delivers short), the loan as it
    ///         stands after the booking is read once, and a basket left less
    ///         healthy than before refuses the whole step by name.
    function test_periodicSale_shortBooking_refusedByMeasuredHealth() public {
        _pastGrace();
        BasketOpenStepFacet.PeriodicPreview memory v = _preview();
        // The booking credits nothing: the debt stays while collateral left.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(IInterestPaymentHost.bookInterestPayment.selector),
            abi.encode(uint256(0), uint256(0))
        );
        vm.expectPartialRevert(BasketOpenSaleFacet.BasketSaleLowersHealth.selector);
        vm.prank(keeper);
        BasketOpenStepFacet(address(diamond)).settleBasketPeriodicInterest(LOAN, _quotes(v.plan));
    }

    /// @notice Before the period's grace ends the step is refused by the
    ///         single-asset settlement's own error.
    function test_beforeGrace_refused() public {
        vm.warp(startTs + 30 days + 1);
        BasketSaleFacet.LegQuotes memory q;
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.PeriodicSettleNotDue.selector, LOAN, startTs + 30 days, startTs + 31 days
            )
        );
        vm.prank(keeper);
        BasketOpenStepFacet(address(diamond)).settleBasketPeriodicInterest(LOAN, q);
    }

    /// @notice Near the liquidation line a leg sale at its floor (with the
    ///         reward and the fee) lowers the basket's health: the preview
    ///         names the refusal and the step reverts by name, nothing sold.
    function test_legLowersHealth_refusedAndPreviewed() public {
        _pastGrace();
        // Collateral worth about what is owed: any sale at a floor lowers health.
        _price(mockCollateralERC20, 160 * 1e8);
        _price(tokB, 40 * 1e8);
        BasketOpenStepFacet.PeriodicPreview memory v = _preview();
        assertTrue(v.due, "due");
        assertGt(v.refusal.length, 0, "preview names the refusal");
        assertEq(bytes4(v.refusal), BasketOpenSaleFacet.BasketLegLowersHealth.selector, "refusal by name");

        BasketSaleFacet.LegQuotes memory q = _quotes(v.plan);
        vm.prank(keeper);
        vm.expectPartialRevert(BasketOpenSaleFacet.BasketLegLowersHealth.selector);
        BasketOpenStepFacet(address(diamond)).settleBasketPeriodicInterest(LOAN, q);
    }

    /// @notice A quote outside the plan's range is refused by name.
    function test_quoteOutOfRange_refused() public {
        _pastGrace();
        BasketOpenStepFacet.PeriodicPreview memory v = _preview();
        BasketSaleFacet.LegQuotes memory q = _quotes(v.plan);
        q.quotes[0] = v.plan.legs[0].sell * 2 + 1 ether;
        vm.prank(keeper);
        vm.expectPartialRevert(IBasketSaleEvents.BasketLegQuoteOutOfRange.selector);
        BasketOpenStepFacet(address(diamond)).settleBasketPeriodicInterest(LOAN, q);
    }

    /// @notice A leg whose every route fails stops the step: nothing sold,
    ///         no other leg sold in its place.
    function test_failedLeg_refused() public {
        _pastGrace();
        BasketOpenStepFacet.PeriodicPreview memory v = _preview();
        BasketSaleFacet.LegQuotes memory q = _quotes(v.plan);
        adapter.setShouldRevert(true);
        vm.prank(keeper);
        vm.expectPartialRevert(IBasketSaleEvents.BasketLegSaleFailed.selector);
        BasketOpenStepFacet(address(diamond)).settleBasketPeriodicInterest(LOAN, q);
    }

    /// @notice The sale host is the Diamond's own step.
    function test_saleHost_onlyTheDiamond() public {
        BasketSaleFacet.LegQuotes memory q;
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        BasketOpenSaleFacet(address(diamond)).sellBasketPeriodic(LOAN, q, keeper);
    }

    // ─── The one basket floor ─────────────────────────────────────────────

    /// @notice The floor reads each leg's recorded tier: a leg recorded at a
    ///         deeper tier than its live one keeps the deeper tier.
    function test_floor_readsTheRecordedTier() public {
        _pastGrace();
        SaleFloorFacet.SaleFloor memory f = SaleFloorFacet(address(diamond)).basketLegFloorBps(LOAN, 0, _storedAmounts(), 10 ether);
        LibVaipakam.BasketLegStamp[] memory stamps =
            _stamps();
        assertGe(f.tier, stamps[0].tier, "never shallower than the recorded tier");
    }

    /// @notice A leg index past the basket is refused by name.
    function test_floor_legPastTheBasket_refused() public {
        uint256[] memory amounts = _storedAmounts();
        vm.expectRevert(abi.encodeWithSelector(LibLoanCollateral.BasketLegOutOfRange.selector, uint256(2)));
        SaleFloorFacet(address(diamond)).basketLegFloorBps(LOAN, 2, amounts, 10 ether);
    }

    /// @notice The cushion values the basket the plan names, not the stored
    ///         one: a reduce's close plans on what the reduce left, so its
    ///         preview and its sale read the same floor. An empty basket has
    ///         no cushion, so it never reads the tight figure.
    function test_floor_cushionValuesTheAmountsGiven() public {
        _pastGrace();
        SaleFloorFacet.SaleFloor memory stored =
            SaleFloorFacet(address(diamond)).basketLegFloorBps(LOAN, 0, _storedAmounts(), 10 ether);
        uint256[] memory none = new uint256[](2);
        SaleFloorFacet.SaleFloor memory empty =
            SaleFloorFacet(address(diamond)).basketLegFloorBps(LOAN, 0, none, 10 ether);
        assertGe(empty.bps, stored.bps, "never tighter with less collateral");
        if (stored.reason == SaleFloorFacet.FloorReason.Tight) {
            assertEq(uint8(empty.reason), uint8(SaleFloorFacet.FloorReason.ThinCushion), "no cushion");
        }
        uint256[] memory wrong = new uint256[](3);
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketLegCountMismatch.selector, uint256(2), uint256(3)));
        SaleFloorFacet(address(diamond)).basketLegFloorBps(LOAN, 0, wrong, 10 ether);
    }

    // ─── Reads ────────────────────────────────────────────────────────────

    function _storedAmounts() internal view returns (uint256[] memory a) {
        (, LibVaipakam.BasketLeg[] memory legs) = BasketFacet(address(diamond)).getLoanCollateral(LOAN);
        a = new uint256[](legs.length);
        for (uint256 i; i < legs.length; ++i) a[i] = legs[i].amount;
    }

    function _stamps() internal view returns (LibVaipakam.BasketLegStamp[] memory) {
        (bool ok, bytes memory ret) =
            address(diamond).staticcall(abi.encodeWithSignature("getBasketLegStamps(uint256)", LOAN));
        require(ok, "stamps");
        return abi.decode(ret, (LibVaipakam.BasketLegStamp[]));
    }

    function _vaultOf(address who) internal view returns (address v) {
        (bool ok, bytes memory ret) =
            address(diamond).staticcall(abi.encodeWithSignature("getUserVaultAddress(address)", who));
        require(ok, "vault");
        v = abi.decode(ret, (address));
    }

    /// @dev What the Diamond holds for the lender side of this loan (a
    ///      payment the booking parked rather than delivered).
    function _heldForLender() internal view returns (uint256) {
        return IERC20(mockERC20).balanceOf(address(diamond));
    }

    function _count(Vm.Log[] memory logs)
        internal
        view
        returns (uint256 sold, uint256 returned, uint256 settled, uint256 periodic)
    {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(diamond) || logs[i].topics.length == 0) continue;
            bytes32 t0 = logs[i].topics[0];
            if (t0 == IBasketSaleEvents.BasketLegSold.selector) ++sold;
            if (t0 == IBasketSaleEvents.BasketLegReturned.selector) ++returned;
            if (t0 == IBasketSaleEvents.BasketSaleSettled.selector) ++settled;
            if (t0 == BasketOpenStepFacet.BasketPeriodicInterestSettled.selector) ++periodic;
        }
    }

    function _assertSettledStatesEveryUnit(Vm.Log[] memory logs) internal view {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(diamond) || logs[i].topics.length == 0) continue;
            if (logs[i].topics[0] == BasketOpenStepFacet.BasketPeriodicInterestSettled.selector) {
                (,, uint256 pp, uint256 lp, uint256 bonus, uint256 fee, uint256 ti, uint256 extra) = abi.decode(
                    logs[i].data, (uint256, uint256, uint256, uint256, uint256, uint256, uint256, uint256)
                );
                assertEq(pp, lp + bonus + fee + ti + extra, "period settled: every unit stated");
                continue;
            }
            if (logs[i].topics[0] != IBasketSaleEvents.BasketSaleSettled.selector) continue;
            assertEq(uint256(logs[i].topics[1]), LOAN, "settled: loan");
            assertEq(address(uint160(uint256(logs[i].topics[2]))), keeper, "settled: keeper");
            assertEq(address(uint160(uint256(logs[i].topics[3]))), borrower, "settled: holder");
            (
                uint8 kind,,,
                uint256 proceeds,
                uint256 lenderPaid,
                uint256 handlingFee,
                uint256 treasuryInterest,
                uint256 keeperBonus,
                uint256 borrowerExtra
            ) = abi.decode(logs[i].data, (uint8, uint256, uint256, uint256, uint256, uint256, uint256, uint256, uint256));
            assertEq(kind, uint8(ForcedSaleFacet.ForcedSaleKind.PeriodicSettlement), "settled: kind");
            assertGt(proceeds, 0, "settled: proceeds");
            assertEq(
                proceeds,
                lenderPaid + handlingFee + treasuryInterest + keeperBonus + borrowerExtra,
                "settled: every unit stated"
            );
        }
    }

    // ─── A confirmed flag is remembered ───────────────────────────────────

    /// @notice The basket settlement refuses a sender confirmed listed while
    ///         the list cannot be read, and settles for any other sender.
    /// @custom:spec PLT-065 functional
    /// @custom:spec PLT-066 functional
    function test_periodicSettle_senderConfirmedFlagRemembered() public {
        _pastGrace();
        BasketSaleFacet.LegQuotes memory q = _quotes(_preview().plan);
        for (uint8 c; c < LibTestListCase.COUNT; ++c) {
            uint256 snap = vm.snapshotState();
            uint256 before = IERC20(mockERC20).balanceOf(keeper);
            bool barred = LibTestListCase.put(address(diamond), keeper, LibTestListCase.Case(c));
            if (barred) vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, keeper));
            vm.prank(keeper);
            BasketOpenStepFacet(address(diamond)).settleBasketPeriodicInterest(LOAN, q);
            assertEq(IERC20(mockERC20).balanceOf(keeper) > before, !barred, "paid only when not barred");
            vm.revertToState(snap);
        }
    }

    /// @notice The basket's periodic sale, whoever sent the step: a keeper
    ///         confirmed listed is paid nothing, the period is still paid.
    /// @custom:spec PLT-063 functional
    /// @custom:spec PLT-065 functional
    function test_periodicSale_rewardConfirmedFlagRemembered() public {
        _pastGrace();
        BasketSaleFacet.LegQuotes memory q = _quotes(_preview().plan);
        for (uint8 c; c < LibTestListCase.COUNT; ++c) {
            uint256 snap = vm.snapshotState();
            uint256 before = IERC20(mockERC20).balanceOf(keeper);
            bool barred = LibTestListCase.put(address(diamond), keeper, LibTestListCase.Case(c));
            LibTestGuard.hold(address(diamond)); // the guarded settlement's stand-in (#3432)
            vm.prank(address(diamond));
            BasketSaleFacet.BasketSaleOutcome memory out =
                BasketOpenSaleFacet(address(diamond)).sellBasketPeriodic(LOAN, q, keeper);
            LibTestGuard.release(address(diamond));
            assertGt(out.lenderPaid, 0, "the lender is paid");
            assertEq(out.keeperBonus > 0, !barred, "the reward");
            assertEq(IERC20(mockERC20).balanceOf(keeper) - before, out.keeperBonus, "what reached the keeper");
            vm.revertToState(snap);
        }
    }
}
