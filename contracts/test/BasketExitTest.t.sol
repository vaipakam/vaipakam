// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {BasketSaleTestHost} from "./BasketSaleTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibBasketHolderStep} from "../src/libraries/LibBasketHolderStep.sol";
import {LibBasketSale} from "../src/libraries/LibBasketSale.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {BasketSaleFacet} from "../src/facets/BasketSaleFacet.sol";
import {BasketOpenSaleFacet} from "../src/facets/BasketOpenSaleFacet.sol";
import {BasketExitFacet} from "../src/facets/BasketExitFacet.sol";
import {BasketExitPlanFacet} from "../src/facets/BasketExitPlanFacet.sol";
import {ExitInstructionFacet} from "../src/facets/ExitInstructionFacet.sol";
import {ExitInstructionSettingsFacet} from "../src/facets/ExitInstructionSettingsFacet.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {BorrowingFacet} from "../src/facets/BorrowingFacet.sol";
import {LibLoanCollateral} from "../src/libraries/LibLoanCollateral.sol";
import {LibStandingInstructions} from "../src/libraries/LibStandingInstructions.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {IBasketHealth} from "../src/interfaces/IBasketHealth.sol";
import {IBasketLienHost} from "../src/interfaces/IBasketLienHost.sol";
import {IBasketSaleEvents} from "../src/interfaces/IBasketSaleEvents.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSwapAdapter} from "./mocks/MockSwapAdapter.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Vm} from "forge-std/Vm.sol";

/// @dev Puts the basket at whole-unit figures and reads the reduce sizing.
contract CoarseUnitsHost {
    function coarseBasket(uint256 loanId, uint256 principal, uint256 legA, uint256 legB, uint16 lineBps) external {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        loan.principal = principal;
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        LibLoanCollateral.reduceLeg(loan, 0, legs[0].amount - legA);
        LibLoanCollateral.reduceLeg(loan, 1, legs[1].amount - legB);
        s.loanBasketLegStamps[loanId][0].liquidationLineBps = lineBps;
        s.loanBasketLegStamps[loanId][1].liquidationLineBps = lineBps;
    }

    function reduceNeedOf(uint256 loanId, uint256 target, uint256 tolBps)
        external
        view
        returns (uint256 need, uint256 hf, bytes memory refusal)
    {
        return LibBasketHolderStep.reduceNeed(LibVaipakam.storageSlot().loans[loanId], target, tolBps);
    }

    function planOf(uint256 loanId, uint256 need, uint256 tolBps) external view returns (uint256 left0, uint256 left1, uint256 floors) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        LibBasketSale.Plan memory p = LibBasketSale.planHolder(loan, need, tolBps);
        uint256[2] memory left = [legs[0].amount, legs[1].amount];
        for (uint256 k; k < p.legs.length; ++k) {
            left[p.legs[k].index] -= p.legs[k].sell;
            floors += p.legs[k].floor;
        }
        return (left[0], left[1], floors);
    }
}

/// @title BasketExitTest
/// @notice #4537 part C3c — the exit instruction on a basket loan: the
///         setting admits a basket (level and target as basket health
///         factors, a borrowing keyed on the lending asset and the zero
///         address), the close and the reduce run by anyone for the holder
///         through the holder's own sale and the one swap-to-repay
///         settlement, the reduce sized by the chain to the holder's target
///         and refused when no reduce reaches it, the shared skips, and the
///         single-asset runs refusing a basket by name.
contract BasketExitTest is SetupTest {
    uint256 internal constant LOAN = 1;
    uint256 internal constant ADAPTER_IDX = 1;
    uint256 internal constant PLEDGED_A = 5000 ether;
    uint256 internal constant PLEDGED_B = 5000 ether;

    MockSwapAdapter internal adapter;
    address internal tokB;
    uint256 internal startTs;
    address internal constant RUNNER = address(0xBEEF);
    uint64 internal constant LEVEL = 1.3e18;
    uint64 internal constant TARGET = 1.6e18;

    function setUp() public {
        setupHelper();
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        adapter = new MockSwapAdapter("basket-holder");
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
        // Some interest accrues, prices kept fresh.
        _later(10 days);
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    function _price(address token, uint256 price8) internal {
        mockOraclePrice(token, price8, 8);
        adapter.setTokenPrice(token, price8);
    }

    function _later(uint256 by) internal {
        vm.warp(block.timestamp + by);
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        _price(mockCollateralERC20, 400 * 1e8);
        _price(tokB, 100 * 1e8);
    }

    function _cutHost() internal {
        BasketSaleTestHost host = new BasketSaleTestHost();
        bytes4[] memory sel = new bytes4[](2);
        sel[0] = BasketSaleTestHost.convertToBasket.selector;
        sel[1] = BasketSaleTestHost.stubBasketLien.selector;
        // #4537 part B — the lien host routes the seam entries on
        // CollateralLienFacet; this test's stubs replace it to observe the
        // calls on a seeded basket that has no basket lien.
        bytes4[] memory seam = new bytes4[](3);
        seam[0] = IBasketLienHost.decrementBasketLegLien.selector;
        seam[1] = IBasketLienHost.consolidateBasketLegs.selector;
        seam[2] = IBasketLienHost.incrementBasketLegLien.selector;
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

    function _quotes(LibBasketSale.Plan memory p) internal pure returns (BasketSaleFacet.LegQuotes memory q) {
        q.quotes = new uint256[](p.legs.length);
        q.calls = new LibSwap.AdapterCall[][](p.legs.length);
        for (uint256 k; k < p.legs.length; ++k) {
            q.quotes[k] = p.legs[k].sell;
            q.calls[k] = new LibSwap.AdapterCall[](1);
            q.calls[k][0] = LibSwap.AdapterCall({adapterIdx: ADAPTER_IDX, data: ""});
        }
    }

    function _set(uint8 form, bool waitOff) internal returns (uint256 b) {
        vm.prank(borrower);
        b = ExitInstructionSettingsFacet(address(diamond)).setExitInstruction(
            0,
            LOAN,
            ExitInstructionSettingsFacet.ExitInput({
                form: form,
                actInFastMarket: waitOff,
                toleranceBps: 0,
                levelHf: LEVEL,
                targetHf: form == LibVaipakam.EXIT_FORM_REDUCE ? TARGET : 0
            })
        );
    }

    /// @dev Prices that leave the basket's health below the level and above
    ///      one: leg A at 210, leg B at 50.
    function _drop() internal {
        _price(mockCollateralERC20, 210 * 1e8);
        _price(tokB, 50 * 1e8);
    }

    function _preview() internal view returns (BasketExitPlanFacet.BasketExitPreview memory) {
        return BasketExitPlanFacet(address(diamond)).previewBasketExit(LOAN);
    }

    function _hf() internal view returns (uint256 hf) {
        (hf,,) = IBasketHealth(address(diamond)).basketHealthFactor(LOAN);
    }

    function _status() internal view returns (LibVaipakam.LoanStatus) {
        return LoanFacet(address(diamond)).getLoanDetails(LOAN).status;
    }

    function _settled(Vm.Log[] memory logs)
        internal
        view
        returns (uint8 kind, uint256 proceeds, uint256 lenderPaid, uint256 treasury, uint256 surplus, uint256 n)
    {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(diamond) || logs[i].topics.length == 0) continue;
            if (logs[i].topics[0] != IBasketSaleEvents.BasketRepaySettled.selector) continue;
            ++n;
            assertEq(address(uint160(uint256(logs[i].topics[2]))), borrower, "settled: names the holder");
            (kind, proceeds,,, lenderPaid, treasury, surplus) = abi.decode(
                logs[i].data, (uint8, uint256, uint256, uint256, uint256, uint256, uint256)
            );
        }
    }

    function _runs(Vm.Log[] memory logs) internal view returns (uint256 n, address runner) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(diamond) || logs[i].topics.length == 0) continue;
            if (logs[i].topics[0] != BasketExitFacet.BasketExitRun.selector) continue;
            ++n;
            assertEq(address(uint160(uint256(logs[i].topics[2]))), borrower, "run: names the holder");
            bool alone;
            (,,,,,, runner,,, alone) = abi.decode(
                logs[i].data, (uint8, uint256, uint256, uint64, uint64, uint256, address, bool, uint8, bool)
            );
            assertFalse(alone, "run: both price sources stood");
        }
    }

    // ─── Setting ──────────────────────────────────────────────────────────

    /// @notice The setting admits a basket loan: the loan opens a borrowing
    ///         keyed on its lending asset and the zero address, and the
    ///         preview reads the instruction in force.
    function test_set_admitsABasket() public {
        uint256 b = _set(LibVaipakam.EXIT_FORM_CLOSE, true);
        assertEq(BorrowingFacet(address(diamond)).borrowingOf(LOAN), b, "the loan counts in it");
        BorrowingFacet.BorrowingView memory v = BorrowingFacet(address(diamond)).getBorrowing(b);
        assertEq(v.collateralAsset, address(0), "a basket borrowing");
        assertEq(v.lendingAsset, mockERC20, "on the lending asset");
        BasketExitPlanFacet.BasketExitPreview memory p = _preview();
        assertTrue(p.set, "set");
        assertFalse(p.due, "not due above the level");
        assertEq(p.levelHf, LEVEL, "level");
    }

    /// @notice A level the basket's health is already below is refused, as
    ///         on a single-asset loan (the manual steps serve that case).
    function test_set_levelAboveHealth_refused() public {
        _drop();
        uint256 hf = _hf();
        vm.expectRevert(abi.encodeWithSelector(ExitInstructionFacet.ExitLevelAboveHealth.selector, hf, LEVEL));
        _set(LibVaipakam.EXIT_FORM_CLOSE, true);
    }

    /// @notice The payment instructions are not refused for the basket: this
    ///         loan has no interest period, and that is what is refused.
    function test_payInterest_refusedForThePeriodNotTheBasket() public {
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(StandingInstructionFacet.StandingInstructionNotOffered.selector, LOAN, uint8(2))
        );
        StandingInstructionFacet(address(diamond)).setStandingInstructions(
            0, LOAN, StandingInstructionFacet.InstructionInput(0, 0, true, false, 0)
        );
    }

    /// @notice The single-asset runs refuse a basket by name.
    function test_singleAssetRuns_refuseABasket() public {
        _set(LibVaipakam.EXIT_FORM_CLOSE, true);
        _drop();
        LibSwap.AdapterCall[] memory calls;
        vm.prank(RUNNER);
        vm.expectPartialRevert(LibLoanCollateral.BasketNotSupported.selector);
        ExitInstructionFacet(address(diamond)).runExit(LOAN, calls, uint64(block.timestamp + 1 hours));
    }

    // ─── Close ────────────────────────────────────────────────────────────

    /// @notice Below the level anyone runs the close for the holder: the
    ///         legs are sold for the whole debt under the holder's
    ///         tolerance, the loan closes, every unit is stated with the
    ///         close's kind, and the runner is named and paid nothing.
    function test_close_runByAnyone_closesTheLoan() public {
        _set(LibVaipakam.EXIT_FORM_CLOSE, true);
        _drop();
        BasketExitPlanFacet.BasketExitPreview memory v = _preview();
        assertTrue(v.due, "due below the level");
        assertEq(v.refusal.length, 0, "no refusal");
        assertEq(v.toleranceBps, LibVaipakam.EXIT_TOLERANCE_DEFAULT_BPS, "the holder's tolerance");
        uint256 runnerBefore = IERC20(mockERC20).balanceOf(RUNNER);

        vm.recordLogs();
        vm.prank(RUNNER);
        BasketExitFacet(address(diamond)).runBasketExit(LOAN, _quotes(v.plan), uint64(block.timestamp + 1 hours));
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Repaid), "loan closed");
        (uint8 kind, uint256 proceeds, uint256 lenderPaid, uint256 treasury, uint256 surplus, uint256 n) =
            _settled(logs);
        assertEq(n, 1, "one settlement");
        assertEq(kind, LibBasketSale.KIND_EXIT_CLOSE, "the close's kind");
        assertGe(proceeds, v.need, "the need was raised");
        assertEq(proceeds, lenderPaid + treasury + surplus, "every unit stated");
        (uint256 runs, address runner) = _runs(logs);
        assertEq(runs, 1, "one run event");
        assertEq(runner, RUNNER, "the runner named");
        assertEq(IERC20(mockERC20).balanceOf(RUNNER), runnerBefore, "the runner is paid nothing");
    }

    /// @dev Set, below the level and under a sanctions list.
    function _dueUnderList(uint8 form) private returns (MockSanctionsList list) {
        _set(form, true);
        _drop();
        list = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
    }

    function _runAs(address who, uint8 form, bool refused) private {
        BasketSaleFacet.LegQuotes memory q = _quotes(_preview().plan);
        uint64 until = uint64(block.timestamp + 1 hours);
        uint256 hfBefore = _hf();
        vm.prank(who);
        if (refused) vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, who));
        if (form == LibVaipakam.EXIT_FORM_REDUCE) {
            BasketExitFacet(address(diamond)).runBasketReduce(LOAN, q, until);
        } else {
            BasketExitFacet(address(diamond)).runBasketExit(LOAN, q, until);
        }
        if (refused) {
            assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active), "still open");
            assertEq(_hf(), hfBefore, "nothing sold");
        } else if (form == LibVaipakam.EXIT_FORM_REDUCE) {
            assertGt(_hf(), hfBefore, "reduced");
        } else {
            assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Repaid), "closed");
        }
    }

    function _flaggedSenders(uint8 form) private {
        MockSanctionsList list = _dueUnderList(form);
        // The flagged holder's rest is held under the basket lien, which the
        // seeded basket lacks.
        BasketSaleTestHost(address(diamond)).stubBasketLien(LOAN);
        address outsider = makeAddr("flaggedOutsider");
        list.setFlagged(outsider, true);
        _runAs(outsider, form, true);
        list.setFlagged(borrower, true);
        _runAs(borrower, form, true);
        _runAs(RUNNER, form, false);
    }

    function _unreadableList(uint8 form) private {
        MockSanctionsList list = _dueUnderList(form);
        address confirmed = makeAddr("confirmedFlagged");
        list.setFlagged(confirmed, true);
        ProfileFacet(address(diamond)).refreshSanctionsFlag(confirmed);
        list.setRevertOnRead(true);
        _runAs(confirmed, form, true);
        _runAs(RUNNER, form, false);
    }

    /// @notice PLT-066: a flagged sender is refused, the holder included; a
    ///         flagged holder's instruction still runs for a clean caller.
    function test_PLT066_close_flaggedSenderRefused_cleanCallerRuns() public {
        _flaggedSenders(LibVaipakam.EXIT_FORM_CLOSE);
    }

    function test_PLT066_reduce_flaggedSenderRefused_cleanCallerRuns() public {
        _flaggedSenders(LibVaipakam.EXIT_FORM_REDUCE);
    }

    /// @notice PLT-065: while the list can't be read a run stays open, except
    ///         to a wallet already confirmed flagged.
    function test_PLT065_close_listUnreadable_onlyConfirmedRefused() public {
        _unreadableList(LibVaipakam.EXIT_FORM_CLOSE);
    }

    function test_PLT065_reduce_listUnreadable_onlyConfirmedRefused() public {
        _unreadableList(LibVaipakam.EXIT_FORM_REDUCE);
    }

    /// @notice A held holder's exit is skipped by name, whichever lock holds
    ///         it, and runs once the account is open.
    function test_close_heldHolder_skipped_thenRuns() public {
        _set(LibVaipakam.EXIT_FORM_CLOSE, true);
        _drop();
        uint256 open = vm.snapshotState();
        for (uint256 i; i < 2; ++i) {
            LibTestProtection.hold(address(diamond), borrower, i == 1);
            BasketSaleFacet.LegQuotes memory q;
            assertEq(_preview().skip, LibStandingInstructions.SKIP_ACCOUNT_LOCKED, "preview names the skip");
            vm.expectEmit(true, true, false, true, address(diamond));
            emit BasketExitFacet.StandingInstructionSkipped(
                LOAN, 4, LibStandingInstructions.SKIP_ACCOUNT_LOCKED, 0, RUNNER
            );
            vm.prank(RUNNER);
            BasketExitFacet(address(diamond)).runBasketExit(LOAN, q, uint64(block.timestamp + 1 hours));
            assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active), "nothing changed");
            vm.revertToState(open);
        }
        // The snapshot does not undo a mocked call; the vault reads for itself again.
        LibTestProtection.unmock(address(diamond), borrower);
        BasketSaleFacet.LegQuotes memory quotes = _quotes(_preview().plan);
        vm.prank(RUNNER);
        BasketExitFacet(address(diamond)).runBasketExit(LOAN, quotes, uint64(block.timestamp + 1 hours));
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Repaid), "loan closed");
    }

    /// @notice At or above the level the run is refused by name.
    function test_close_aboveLevel_refused() public {
        _set(LibVaipakam.EXIT_FORM_CLOSE, true);
        BasketSaleFacet.LegQuotes memory q;
        vm.prank(RUNNER);
        vm.expectPartialRevert(ExitInstructionFacet.ExitHealthAtOrAboveLevel.selector);
        BasketExitFacet(address(diamond)).runBasketExit(LOAN, q, uint64(block.timestamp + 1 hours));
    }

    /// @notice With the calm wait on and no hourly checkpoint for the legs'
    ///         pairs, the run skips with the shared reason and changes
    ///         nothing.
    function test_close_calmWaitOn_noCheckpoint_skips() public {
        _set(LibVaipakam.EXIT_FORM_CLOSE, false);
        _drop();
        BasketExitPlanFacet.BasketExitPreview memory v = _preview();
        assertEq(v.skip, LibStandingInstructions.SKIP_NO_CHECKPOINT, "preview names the skip");
        assertFalse(v.due, "not due");
        BasketSaleFacet.LegQuotes memory q;
        vm.expectEmit(true, true, false, true, address(diamond));
        emit BasketExitFacet.StandingInstructionSkipped(LOAN, 4, LibStandingInstructions.SKIP_NO_CHECKPOINT, 0, RUNNER);
        vm.prank(RUNNER);
        BasketExitFacet(address(diamond)).runBasketExit(LOAN, q, uint64(block.timestamp + 1 hours));
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active), "nothing changed");
    }

    /// @notice A run of the form not in force is refused by name.
    function test_wrongForm_refused() public {
        _set(LibVaipakam.EXIT_FORM_CLOSE, true);
        _drop();
        BasketSaleFacet.LegQuotes memory q;
        vm.prank(RUNNER);
        vm.expectRevert(
            abi.encodeWithSelector(
                ExitInstructionFacet.ExitInstructionNotSet.selector, LOAN, LibVaipakam.EXIT_FORM_REDUCE
            )
        );
        BasketExitFacet(address(diamond)).runBasketReduce(LOAN, q, uint64(block.timestamp + 1 hours));
    }

    // ─── Reduce ───────────────────────────────────────────────────────────

    /// @notice The reduce sells, in the chain's leg order, what brings the
    ///         basket's health to the holder's target, keeps the loan open,
    ///         states every unit with the reduce's kind, and waits the
    ///         interval before the next one.
    function test_reduce_reachesTheTarget_loanStaysOpen() public {
        _set(LibVaipakam.EXIT_FORM_REDUCE, true);
        _drop();
        uint256 hfBefore = _hf();
        BasketExitPlanFacet.BasketExitPreview memory v = _preview();
        assertTrue(v.due, "due");
        assertEq(v.refusal.length, 0, "no refusal");
        assertGt(v.need, 0, "a need");

        vm.recordLogs();
        vm.prank(RUNNER);
        BasketExitFacet(address(diamond)).runBasketReduce(LOAN, _quotes(v.plan), uint64(block.timestamp + 1 hours));
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active), "loan open");
        uint256 hfAfter = _hf();
        assertGt(hfAfter, hfBefore, "health raised");
        assertGe(hfAfter, TARGET, "the target reached");
        assertLt(hfAfter, TARGET + 0.05e18, "and not overshot");
        (uint8 kind, uint256 proceeds, uint256 lenderPaid, uint256 treasury, uint256 surplus, uint256 n) =
            _settled(logs);
        assertEq(n, 1, "one settlement");
        assertEq(kind, LibBasketSale.KIND_EXIT_REDUCE, "the reduce's kind");
        assertEq(proceeds, lenderPaid + treasury + surplus, "every unit stated");

        // Still below the level? No: the target is above it. A second run
        // inside the interval is refused by name first.
        BasketSaleFacet.LegQuotes memory q;
        vm.prank(RUNNER);
        vm.expectPartialRevert(ExitInstructionFacet.ExitReduceTooSoon.selector);
        BasketExitFacet(address(diamond)).runBasketReduce(LOAN, q, uint64(block.timestamp + 1 hours));
    }

    /// @notice A reduce whose next leg sale would lower the basket's health
    ///         does not run: the preview names the leg and the run reverts
    ///         with the same refusal, nothing sold.
    function test_reduce_legLowersHealth_refused() public {
        _set(LibVaipakam.EXIT_FORM_REDUCE, true);
        _price(mockCollateralERC20, 80 * 1e8);
        _price(tokB, 20 * 1e8);
        BasketExitPlanFacet.BasketExitPreview memory v = _preview();
        assertEq(bytes4(v.refusal), BasketOpenSaleFacet.BasketLegLowersHealth.selector, "preview names it");
        assertFalse(v.due, "not due");
        BasketSaleFacet.LegQuotes memory q;
        vm.prank(RUNNER);
        vm.expectPartialRevert(BasketOpenSaleFacet.BasketLegLowersHealth.selector);
        BasketExitFacet(address(diamond)).runBasketReduce(LOAN, q, uint64(block.timestamp + 1 hours));
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active), "nothing changed");
    }

    /// @notice A reduce whose legs, all sold, cannot lift health to the
    ///         target does not run and never becomes a close. With honest
    ///         prices every leg that raises health also clears the debt
    ///         before running out, so the health read is stood in for: the
    ///         basket reads 1.2 against a debt far larger than its legs.
    function test_reduce_targetUnreachable_refused() public {
        _set(LibVaipakam.EXIT_FORM_REDUCE, true);
        uint256 debt = 1e30;
        vm.mockCall(
            address(diamond),
            abi.encodeCall(IBasketHealth.basketHealthFactor, (LOAN)),
            abi.encode(uint256(1.2e18), debt * 12 / 10, debt)
        );
        BasketExitPlanFacet.BasketExitPreview memory v = _preview();
        assertEq(bytes4(v.refusal), IBasketSaleEvents.BasketExitTargetUnreachable.selector, "preview names it");
        assertFalse(v.due, "not due");
        BasketSaleFacet.LegQuotes memory q;
        vm.prank(RUNNER);
        vm.expectPartialRevert(IBasketSaleEvents.BasketExitTargetUnreachable.selector);
        BasketExitFacet(address(diamond)).runBasketReduce(LOAN, q, uint64(block.timestamp + 1 hours));
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active), "nothing changed");
    }

    /// @notice Whole-unit assets: a debt of 50 against legs of 35 and 20
    ///         worth 1.02 each. The sizing walks past the rounded needs that
    ///         stay under the target and states one the sale's own figures
    ///         reach, without retiring the loan.
    function test_reduceNeed_wholeUnits_reachesTheTarget() public {
        CoarseUnitsHost host = new CoarseUnitsHost();
        bytes4[] memory sel = new bytes4[](3);
        sel[0] = CoarseUnitsHost.coarseBasket.selector;
        sel[1] = CoarseUnitsHost.reduceNeedOf.selector;
        sel[2] = CoarseUnitsHost.planOf.selector;
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(host), action: IDiamondCut.FacetCutAction.Add, functionSelectors: sel
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");

        address[3] memory assets = [mockERC20, mockCollateralERC20, tokB];
        for (uint256 i; i < 3; ++i) {
            vm.mockCall(assets[i], abi.encodeCall(ERC20Mock.decimals, ()), abi.encode(uint8(0)));
        }
        mockOraclePrice(mockERC20, 1e8, 8);
        _price(mockCollateralERC20, 1.02e8);
        _price(tokB, 1.02e8);
        vm.warp(startTs);
        CoarseUnitsHost(address(diamond)).coarseBasket(LOAN, 50, 35, 20, 9000);

        uint256 target = 1.08e18;
        (uint256 need, uint256 hf, bytes memory refusal) =
            CoarseUnitsHost(address(diamond)).reduceNeedOf(LOAN, target, 100);
        assertLt(hf, target, "below the target now");
        assertEq(refusal.length, 0, "a reachable target is not refused");
        (uint256 a, uint256 b, uint256 floors) = CoarseUnitsHost(address(diamond)).planOf(LOAN, need, 100);
        assertLt(floors, 50, "the loan stays open");
        uint256[] memory left = new uint256[](2);
        (left[0], left[1]) = (a, b);
        (uint256 after_,,) = IBasketHealth(address(diamond)).basketHealthFactorOf(LOAN, left, 50 - floors);
        assertGe(after_, target, "the figures reach the target");
    }

    /// @notice The plan is a view anyone may read; it refuses a loan that is
    ///         not a basket.
    function test_plan_notABasket_refused() public {
        LibVaipakam.ExitSettings memory st;
        vm.expectRevert(abi.encodeWithSelector(BasketExitPlanFacet.NotABasketLoan.selector, uint256(99)));
        BasketExitPlanFacet(address(diamond)).planBasketExit(99, borrower, st);
    }
}
