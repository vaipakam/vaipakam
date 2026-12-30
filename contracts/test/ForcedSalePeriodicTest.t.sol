// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {LibTestListCase} from "./helpers/LibTestListCase.sol";
import {LibTestGuard} from "./helpers/LibTestGuard.sol";
import {RefuseTreasury} from "./helpers/RefuseTreasury.sol";
import {ForcedSalePreviewFacet} from "../src/facets/ForcedSalePreviewFacet.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibTestGrace} from "./helpers/LibTestGrace.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {LibGraceSchedule} from "../src/libraries/LibGraceSchedule.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {RepayPeriodicFacet} from "../src/facets/RepayPeriodicFacet.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {PriceRecordFacet} from "../src/facets/PriceRecordFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {NumeraireConfigFacet} from "../src/facets/NumeraireConfigFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {ConsolidationFacet} from "../src/facets/ConsolidationFacet.sol";
import {VPFIDiscountAccumulatorFacet} from "../src/facets/VPFIDiscountAccumulatorFacet.sol";
import {PrecloseFacet} from "../src/facets/PrecloseFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {LibCloseoutFreeze} from "../src/libraries/LibCloseoutFreeze.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSwapAdapter} from "./mocks/MockSwapAdapter.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {defaultQuote, periodicQuote} from "./helpers/ForcedSaleQuote.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/// @title ForcedSalePeriodicTest
/// @notice #2795 — the periodic-interest auto-liquidation sells through the
///         shared forced-sale host: the sale is sized to the missed interest
///         plus the two charges on it, the lender is paid at most what was
///         owed, and the extra goes to the borrower (wallet, or held for the
///         claim when the holder is flagged or the wallet refuses).
///         Design: docs/DesignsAndPlans/ForcedSaleSizingDesign.md §11.
contract ForcedSalePeriodicTest is SetupTest {
    uint256 internal constant LOAN = 1;
    uint256 internal constant ADAPTER_IDX = 1; // index 0 is SetupTest's legacy shim
    /// @dev The loan's stamped treasury share of interest (#1352 default).
    uint256 internal constant TREASURY_BPS = LibVaipakam.TREASURY_FEE_BPS;

    MockSwapAdapter internal adapter;
    address internal settler = makeAddr("periodic-settler");
    uint256 internal startTs;

    function setUp() public {
        setupHelper();
        vm.prank(owner);
        NumeraireConfigFacet(address(diamond)).setPeriodicInterestEnabled(true);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setMaxOfferDurationDays(2 * 365);
        // Both legs at $1,000 (18 decimals): one collateral unit sells for
        // one principal unit at the oracle rate.
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        mockOraclePrice(mockCollateralERC20, 1_000 * 1e8, 8);

        adapter = new MockSwapAdapter("periodic");
        ERC20Mock(mockERC20).mint(address(adapter), 1_000_000 ether);
        AdminFacet(address(diamond)).addSwapAdapter(address(adapter));

        _createMonthlyLoan();
        startTs = uint256(LoanFacet(address(diamond)).getLoanDetails(LOAN).startTime);
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    /// @dev Give the open loan its collateral's own reward limit, as if the
    ///      limit had been set before it opened.
    function _setOwnRewardCap(uint16 capBps) internal {
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(LOAN);
        l.rewardAssetCapBps = capBps;
        TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
    }

    function _createMonthlyLoan() internal {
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
                allowsPartialRepay: true,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: 1000 ether,
                interestRateBpsMax: 1200,
                collateralAmountMax: 5000 ether,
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

    function _calls() internal pure returns (LibSwap.AdapterCall[] memory calls) {
        calls = new LibSwap.AdapterCall[](1);
        calls[0] = LibSwap.AdapterCall({adapterIdx: ADAPTER_IDX, data: ""});
    }

    function _toPeriodEnd(uint256 n) internal {
        vm.warp(startTs + n * 30 days + 1 days + 1);
    }

    function _plan() internal view returns (ForcedSaleFacet.ForcedSalePlan memory) {
        return ForcedSalePreviewFacet(address(diamond)).previewForcedSale(
            LOAN, ForcedSaleFacet.ForcedSaleKind.PeriodicSettlement
        );
    }

    function _settle() internal {
        uint256 sellQuote = periodicQuote(address(diamond), LOAN);
        vm.prank(settler);
        RepayPeriodicFacet(address(diamond)).settlePeriodicInterest(LOAN, sellQuote, _calls());
    }

    /// @dev What `who` owns: its balance plus, since #3205 part 2, the free
    ///      money credited to its vault (a vault address carries none).
    function _bal(address who) internal view returns (uint256) {
        return _owned(who, mockERC20);
    }

    function _vaultOf(address who) internal view returns (address) {
        return VaultFactoryFacet(address(diamond)).getUserVaultAddress(who);
    }

    function _held() internal view returns (uint256 amount) {
        (, amount, ) = ClaimViewFacet(address(diamond)).getBorrowerSurplusClaim(LOAN);
    }

    /// @dev #3629 — what is held for the lender position (never paid to a
    ///      wallet while the loan is open).
    function _lenderHeld() internal view returns (uint256 amount) {
        (, , , , , , amount, ) = ClaimViewFacet(address(diamond)).getClaimable(LOAN, true);
    }

    // ─── The plan ─────────────────────────────────────────────────────────

    function test_plan_needIsDebtPlusChargesOnTheDebt() public {
        _toPeriodEnd(1);
        ForcedSaleFacet.ForcedSalePlan memory p = _plan();
        assertGt(p.debt, 0, "a missed period is owed");
        uint256 fee = Math.mulDiv(p.debt, 200, 10_000, Math.Rounding.Ceil);
        uint256 bonus = Math.mulDiv(p.debt, 300, 10_000, Math.Rounding.Ceil);
        assertEq(p.need, p.debt + fee + bonus, "need = D + ceil(2% D) + ceil(3% D)");
        assertTrue(p.covered, "5,000 units of collateral cover one period");
        assertGe(p.floor, p.need, "the floor covers the need");
        // The least amount: one unit less would not cover the need at the
        // 6% cap (1:1 oracle rate).
        assertLt(((p.sell - 1) * 9_400) / 10_000, p.need, "least amount sold");
        assertLt(p.sell, 5000 ether, "only a slice is sold");
    }

    /// @dev #3359 — a periodic sale covers one period's shortfall, but the
    ///      tighter floor's cushion is measured against the whole loan: a
    ///      calm, deep pair whose collateral is worth only about 105% of the
    ///      loan keeps the full cap, however small the period's shortfall.
    function test_plan_floorCushionIsTheWholeLoan() public {
        _toPeriodEnd(1);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getCloseOutLiquidityTier.selector, mockCollateralERC20),
            abi.encode(uint8(3))
        );
        // #4083 — the sale floor reads the tier under the confidence cap.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveCloseOutLiquidityTier.selector, mockCollateralERC20),
            abi.encode(uint8(3))
        );
        address[] memory assets = new address[](2);
        assets[0] = mockCollateralERC20;
        assets[1] = mockERC20;

        // Well cushioned (500%): the tight tier-3 floor.
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(assets);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(assets);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        assertEq(_plan().floorBps, 250, "calm, deep, cushioned");

        // 5,000 units at $210 against ~1,000 units at $1,000: about 105%
        // of the whole loan, while still many times the period's shortfall.
        mockOraclePrice(mockCollateralERC20, 210 * 1e8, 8);
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(assets);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(assets);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        ForcedSaleFacet.ForcedSalePlan memory p = _plan();
        assertGt(p.debt, 0, "a period is owed");
        assertEq(p.floorBps, 600, "thin against the whole loan: the cap");
    }

    function test_plan_zeroWhenNothingOwed() public view {
        ForcedSaleFacet.ForcedSalePlan memory p = _plan();
        assertEq(p.debt, 0);
        assertEq(p.sell, 0);
    }

    function test_plan_perAssetBonusCeilingLowersTheNeed() public {
        _setOwnRewardCap(100);
        _toPeriodEnd(1);
        ForcedSaleFacet.ForcedSalePlan memory p = _plan();
        uint256 fee = Math.mulDiv(p.debt, 200, 10_000, Math.Rounding.Ceil);
        uint256 bonus = Math.mulDiv(p.debt, 100, 10_000, Math.Rounding.Ceil);
        assertEq(p.need, p.debt + fee + bonus, "bMax is the per-asset 1%");
    }

    // ─── The sale and the split ───────────────────────────────────────────

    /// @notice #3629 — the open-loan sale pays no wallet: the lender's debt is
    ///         held for the lender position and the extra for the borrower's.
    function test_zeroSlippage_lenderDebtHeld_extraHeldForBorrower() public {
        _toPeriodEnd(1);
        ForcedSaleFacet.ForcedSalePlan memory p = _plan();
        uint256 d = p.debt;
        uint256 bonus = (d * 300) / 10_000;
        uint256 fee = (d * 200) / 10_000;
        uint256 extra = p.sell - bonus - d - fee; // 1:1 at zero slippage
        // #3681 — the recovered interest bears the treasury's share at the
        // loan's stamped rate, as any interest payment does.
        uint256 cut = (d * TREASURY_BPS) / 10_000;

        uint256 lender0 = _bal(lender);
        uint256 borrower0 = _bal(borrower);
        uint256 settler0 = _bal(settler);
        uint256 diamond0 = _bal(address(diamond)); // the treasury in tests
        uint256 collateral0 = LoanFacet(address(diamond)).getLoanDetails(LOAN).collateralAmount;

        vm.expectEmit(true, true, true, true, address(diamond));
        emit ForcedSaleFacet.ForcedSaleSettled(
            LOAN, 0, d, p.need, p.sell, p.sell, d - cut, fee, bonus, extra,
            collateral0 - p.sell, true, settler, cut
        );
        _settle();

        assertEq(_bal(lender), lender0, "nothing paid to the lender's wallet or free balance");
        assertEq(_lenderHeld(), d - cut, "the debt less the treasury share is held for the lender position");
        assertEq(_bal(settler) - settler0, bonus, "bonus 3% of the debt");
        assertEq(_bal(address(diamond)) - diamond0, fee + cut, "fee 2% of the debt, and the treasury share");
        assertEq(_bal(borrower), borrower0, "nothing paid to the borrower's wallet");
        assertEq(_held(), extra, "the extra is held for the borrower position");
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(LOAN);
        assertEq(l.collateralAmount, collateral0 - p.sell, "only the slice left the loan");
        assertEq(l.interestSettled, d, "interestSettled rises by the gross interest recovered");
    }

    /// @notice #3396 treasury-legs ruling — the periodic forced sale's fee and
    ///         the treasury's interest share, refused by the treasury, wait in
    ///         the borrower's vault; the period still settles.
    function test_treasuryRefuses_feeAndShareParkInBorrowerVault() public {
        _toPeriodEnd(1);
        ForcedSaleFacet.ForcedSalePlan memory p = _plan();
        uint256 d = p.debt;
        uint256 fee = (d * 200) / 10_000;
        uint256 cut = (d * TREASURY_BPS) / 10_000;
        LibVaipakam.Loan memory l0 = LoanFacet(address(diamond)).getLoanDetails(LOAN);
        RefuseTreasury.refuse(address(diamond));
        _settle();
        vm.clearMockedCalls();
        assertEq(
            RefuseTreasury.parked(address(diamond), l0.borrower, l0.principalAsset), fee + cut, "fee and share parked"
        );
        assertEq(_lenderHeld(), d - cut, "the lender side still held its part");
        assertEq(LoanFacet(address(diamond)).getLoanDetails(LOAN).interestSettled, d, "the period settled");
    }

    /// @notice #3629 — both held parts are claimable while the loan runs, into
    ///         each holder's vault, and the loan stays open.
    function test_heldPartsClaimableMidLoan() public {
        _toPeriodEnd(1);
        _settle();
        uint256 lenderHeld = _lenderHeld();
        uint256 extra = _held();
        assertGt(lenderHeld, 0);
        assertGt(extra, 0);

        uint256 lender0 = _bal(lender);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimHeldForLender(LOAN);
        assertEq(_bal(lender) - lender0, lenderHeld, "the lender claimed the held debt");
        assertEq(_lenderHeld(), 0, "nothing left held");

        uint256 borrower0 = _bal(borrower);
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimHeldForBorrower(LOAN);
        assertEq(_bal(borrower) - borrower0, extra, "the borrower claimed the held extra");
        assertEq(_held(), 0, "the row is spent");
        assertEq(
            uint256(LoanFacet(address(diamond)).getLoanDetails(LOAN).status),
            uint256(LibVaipakam.LoanStatus.Active),
            "the loan stays open"
        );

        vm.prank(lender);
        vm.expectRevert(ClaimFacet.NothingToClaim.selector);
        ClaimFacet(address(diamond)).claimHeldForLender(LOAN);
        vm.prank(borrower);
        vm.expectRevert(ClaimFacet.NothingToClaim.selector);
        ClaimFacet(address(diamond)).claimHeldForBorrower(LOAN);
    }

    /// @notice #3629 — only each side's position holder may claim its part.
    function test_heldClaimsAreHolderOnly() public {
        _toPeriodEnd(1);
        _settle();
        vm.prank(borrower);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        ClaimFacet(address(diamond)).claimHeldForLender(LOAN);
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        ClaimFacet(address(diamond)).claimHeldForBorrower(LOAN);
    }

    function test_atFloor_noBonus_extraIsTheUnusedReserve() public {
        adapter.setOutputMultiplierBps(9_400);
        _toPeriodEnd(1);
        ForcedSaleFacet.ForcedSalePlan memory p = _plan();
        uint256 d = p.debt;
        uint256 proceeds = (p.sell * 9_400) / 10_000;
        uint256 fee = (d * 200) / 10_000;

        uint256 settler0 = _bal(settler);
        _settle();

        assertEq(_lenderHeld(), d - (d * TREASURY_BPS) / 10_000, "lender's net interest in full, held");
        assertEq(_bal(settler) - settler0, 0, "no bonus at the slippage cap");
        uint256 extra = _held();
        assertEq(extra, proceeds - d - fee, "the rest is the borrower's");
        assertGe(extra, Math.mulDiv(d, 300, 10_000, Math.Rounding.Ceil), "unused bonus reserve");
        assertEq(LoanFacet(address(diamond)).getLoanDetails(LOAN).interestSettled, d);
    }

    function test_belowFloor_everyRouteFails_nothingMoves() public {
        adapter.setOutputMultiplierBps(9_300);
        _toPeriodEnd(1);
        uint256 collateral0 = LoanFacet(address(diamond)).getLoanDetails(LOAN).collateralAmount;
        uint256 lender0 = _bal(lender);
        // Quoted before the revert expectation: the quote is a nested call,
        // and the expectation would otherwise bind to it.
        uint256 sellQuote = periodicQuote(address(diamond), LOAN);
        vm.expectPartialRevert(IVaipakamErrors.PeriodicSettleSwapFailed.selector);
        vm.prank(settler);
        RepayPeriodicFacet(address(diamond)).settlePeriodicInterest(LOAN, sellQuote, _calls());
        assertEq(LoanFacet(address(diamond)).getLoanDetails(LOAN).collateralAmount, collateral0);
        assertEq(_bal(lender), lender0);
    }

    // ─── A period whose grace would end when the loan is due (row 69a) ─────

    /// @dev The loan's last period ends on its due date: its interest has no
    ///      sale of its own and is paid with the loan.
    function test_lastPeriod_hasNoSaleOfItsOwn_paidWithTheLoan() public {
        for (uint256 n = 1; n < 3; ++n) {
            _toPeriodEnd(n);
            _settle();
        }
        _toPeriodEnd(3);
        _expectPaidWithTheLoan();
        uint256 held = _lenderHeld();
        ERC20Mock(mockERC20).mint(borrower, 10_000 ether);
        vm.startPrank(borrower);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(LOAN);
        vm.stopPrank();
        (, uint256 owed,) = ClaimViewFacet(address(diamond)).getClaimableAmount(LOAN, true);
        assertGt(owed, 1_000 ether, "the principal and the last period's interest");
        assertEq(_lenderHeld(), held, "nothing more held beside the claim");
    }

    /// @dev To the second: a grace that ends on the due date has no sale, one
    ///      that ends a day before it has.
    function test_periodGraceEndingOnTheDueDate_hasNoSale() public {
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(LOAN);
        // Monthly: the first period's grace ends 31 days after the opening.
        _toPeriodEnd(1);
        l.durationDays = 31;
        TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
        _expectPaidWithTheLoan();
        l.durationDays = 32;
        TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
        assertGt(_plan().debt, 0, "a sale of its own");
        _settle();
        assertEq(
            LoanFacet(address(diamond)).getLoanDetails(LOAN).lastPeriodicInterestSettledAt,
            startTs + 30 days,
            "the period closed"
        );
    }

    function _expectPaidWithTheLoan() internal {
        (,,,,, uint256 shortfall, bool canSettle) = RepayPeriodicFacet(address(diamond)).previewPeriodicSettle(LOAN);
        assertGt(shortfall, 0, "the interest is owed");
        assertFalse(canSettle, "but not settled on its own");
        assertEq(_plan().debt, 0, "no sale is planned");
        vm.prank(settler);
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.PeriodicInterestDueWithLoan.selector, LOAN, shortfall)
        );
        RepayPeriodicFacet(address(diamond)).settlePeriodicInterest(LOAN, 1 ether, _calls());
    }

    function test_collateralBelowNeed_sellsAll_lenderFirst() public {
        // Collateral now worth $1 a unit: 5,000 units = 5 principal units at
        // the oracle rate, under one period's need.
        mockOraclePrice(mockCollateralERC20, 1e8, 8);
        adapter.setTokenPrice(mockCollateralERC20, 1e8);
        adapter.setTokenPrice(mockERC20, 1_000 * 1e8);
        _toPeriodEnd(1);
        ForcedSaleFacet.ForcedSalePlan memory p = _plan();
        assertFalse(p.covered, "the collateral cannot cover the need");
        assertEq(p.sell, 5000 ether, "sells all of it");
        assertLt(p.sell / 1000, p.debt, "proceeds below the debt");

        uint256 proceeds = p.sell / 1000; // fair price
        uint256 bonus = (proceeds * 300) / 10_000; // b on min(D, P) = P
        _settle();

        assertEq(_lenderHeld(), proceeds - bonus, "lender takes all after the bonus, held");
        assertEq(_held(), 0, "no extra");
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(LOAN);
        assertEq(l.collateralAmount, 0);
        assertEq(l.interestSettled, proceeds - bonus, "credited what arrived, not the debt");
    }

    function test_perAssetBonusCeiling_appliesToTheBonusPaid() public {
        _setOwnRewardCap(100);
        _toPeriodEnd(1);
        ForcedSaleFacet.ForcedSalePlan memory p = _plan();
        uint256 settler0 = _bal(settler);
        _settle();
        assertEq(_bal(settler) - settler0, (p.debt * 100) / 10_000, "bonus at the 1% ceiling");
    }

    // ─── The held extra ──────────────────────────────────────────────────

    function test_extraHeldInTheBorrowersVault() public {
        _toPeriodEnd(1);
        ForcedSaleFacet.ForcedSalePlan memory p = _plan();
        uint256 d = p.debt;
        uint256 extra = p.sell - (d * 300) / 10_000 - d - (d * 200) / 10_000;
        address vault = _vaultOf(borrower);
        uint256 vault0 = IERC20(mockERC20).balanceOf(vault);
        _settle();

        assertEq(_held(), extra, "held on the surplus row");
        assertEq(_bal(vault) - vault0, extra, "in the borrower's vault");
    }

    function test_flaggedHolder_heldAcrossTwoPeriods_paidAtClaim() public {
        MockSanctionsList list = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
        list.setFlagged(borrower, true);

        _toPeriodEnd(1);
        _settle();
        uint256 first = _held();
        assertGt(first, 0, "first extra held for the flagged holder");

        _toPeriodEnd(2);
        _settle();
        uint256 total = _held();
        assertGt(total, first, "the row adds, it never overwrites");

        // De-listed, the borrower repays and claims: the held extras come with
        // the collateral.
        list.setFlagged(borrower, false);
        ERC20Mock(mockERC20).mint(borrower, 2_000 ether);
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(LOAN);
        uint256 borrower0 = _bal(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN);
        vm.stopPrank();
        assertEq(_bal(borrower) - borrower0, total, "held extras paid with the claim");
        (, , bool claimed) = ClaimViewFacet(address(diamond)).getBorrowerSurplusClaim(LOAN);
        assertTrue(claimed);
    }

    function test_consolidation_movesTheHeldExtraToTheNewHolder() public {
        _toPeriodEnd(1);
        _settle();
        uint256 held = _held();
        assertGt(held, 0);

        address newHolder = makeAddr("new-borrower-holder");
        uint256 tokenId = LoanFacet(address(diamond)).getLoanDetails(LOAN).borrowerTokenId;
        // #3413 / #3710 — the settlement paid out, so the loan's tokens wait
        // before they move.
        LibTestPositionNFT.waitOutCooldown(address(diamond), tokenId);
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).transferFrom(borrower, newHolder, tokenId);
        vm.prank(newHolder);
        ConsolidationFacet(address(diamond)).consolidateCollateralToHolder(LOAN);

        assertEq(LoanFacet(address(diamond)).getLoanDetails(LOAN).borrower, newHolder);
        assertEq(_bal(_vaultOf(newHolder)), held, "the held extra moved with the position");
        assertEq(_held(), held, "the row is unchanged");
    }

    /// @dev Hold an extra while the borrower is flagged, then de-list them:
    ///      the row carries the fail-closed marker, re-checked at any payout.
    function _heldWhileFlaggedThenDelisted() internal returns (uint256 held) {
        MockSanctionsList list = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
        list.setFlagged(borrower, true);
        _toPeriodEnd(1);
        _settle();
        held = _held();
        assertGt(held, 0);
        list.setFlagged(borrower, false);
    }

    /// @dev A standing borrower offer a replacement borrower funds, taken by
    ///      `transferObligationViaOffer`.
    function _incomingBorrowerOffer() internal returns (address incoming, uint256 offerId) {
        incoming = _provisionFundedActor("incoming-borrower", mockCollateralERC20, 10_000 ether);
        vm.prank(incoming);
        offerId = LibTestOfferPost.poster().createTakeoverOffer(address(diamond), 
            LOAN,
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: mockERC20,
                amount: 1000 ether,
                interestRateBps: 1200,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 5000 ether,
                durationDays: 30,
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
        ERC20Mock(mockERC20).mint(borrower, 2_000 ether);
        LibTestTiming.waitOutTermsAge(address(diamond), offerId); // #3443
    }

    function test_handover_paysTheHeldExtraToTheExitingHolder() public {
        uint256 held = _heldWhileFlaggedThenDelisted();
        (address incoming, uint256 offerId) = _incomingBorrowerOffer();

        address vault = _vaultOf(borrower);
        uint256 vault0 = IERC20(mockERC20).balanceOf(vault);
        uint256 free0 = VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, mockERC20, 0);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LibCloseoutFreeze.BorrowerHeldExtraPaid(LOAN, borrower, mockERC20, held);
        vm.prank(borrower);
        PrecloseFacet(address(diamond)).transferObligationViaOffer(LOAN, offerId, type(uint64).max);

        assertEq(LoanFacet(address(diamond)).getLoanDetails(LOAN).borrower, incoming);
        assertEq(_held(), 0, "the held row is spent");
        // #3205 part 2 — the extra is paid to the exiting holder's vault, the
        // vault it was held in: nothing moves, and it becomes the holder's
        // free money there.
        assertEq(IERC20(mockERC20).balanceOf(vault), vault0, "it stays in the exiting holder's vault");
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, mockERC20, 0) - free0,
            held,
            "now as the exiting holder's free money"
        );
    }

    /// @dev When what leaves the exiting holder's vault on a handover is VPFI
    ///      (here the principal asset, so the held extra), that vault owner is
    ///      refreshed (#1820) so no fee-tier credit stays on VPFI no longer vaulted.
    /// @dev #3205 part 2 (Codex #3387 r2) — the held VPFI extra is paid to the
    ///      exiting holder's OWN vault, the vault it was held in: nothing
    ///      leaves, so the tracked VPFI balance and the tier record are left
    ///      exactly as they were (no withdraw-then-deposit dip, no restamp);
    ///      the extra becomes the holder's free money there.
    function test_handover_heldVpfiPaidToTheSameVault_needsNoRestamp() public {
        _heldWhileFlaggedThenDelisted();
        (, uint256 offerId) = _incomingBorrowerOffer();
        vm.prank(owner);
        VPFITokenFacet(address(diamond)).setVPFIToken(mockERC20);

        vm.expectCall(
            address(diamond),
            abi.encodeWithSelector(VPFIDiscountAccumulatorFacet.syncTierRecord.selector, borrower),
            0
        );
        vm.prank(borrower);
        PrecloseFacet(address(diamond)).transferObligationViaOffer(LOAN, offerId, type(uint64).max);
        assertEq(_held(), 0);
    }

    /// @dev #2795 root rule at the claim: a held extra survives a later
    ///      terminal that leaves the borrower nothing of the collateral (and
    ///      so writes the collateral row claimed). The lender's claim does not
    ///      settle the loan over it, and the borrower's claim pays it.
    function test_zeroSurplusDefault_heldExtraStaysClaimable() public {
        uint256 held = _heldWhileFlaggedThenDelisted();

        // Past maturity and grace, the collateral is worth a little less than
        // the debt (LTV above 100% but below the 110% collapse line), so the
        // liquid default sells it all and leaves the borrower no surplus.
        vm.warp(startTs + 90 days + LibGraceSchedule.period(90, 0) + 1);
        mockOraclePrice(mockCollateralERC20, 199 * 1e8, 8);
        adapter.setOutputMultiplierBps(1990);
        uint256 sellQuote = defaultQuote(address(diamond), LOAN);
        DefaultedFacet(address(diamond)).triggerDefault(LOAN, sellQuote, _calls());

        (, uint256 colAmount, bool colClaimed) =
            ClaimViewFacet(address(diamond)).getClaimableAmount(LOAN, false);
        assertEq(colAmount, 0, "no collateral surplus");
        assertTrue(colClaimed, "the terminal wrote the collateral row claimed");
        assertEq(_held(), held, "the held extra is still on its row");

        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN);
        assertTrue(
            LoanFacet(address(diamond)).getLoanDetails(LOAN).status != LibVaipakam.LoanStatus.Settled,
            "the lender's claim leaves the borrower lane open"
        );

        uint256 borrower0 = _bal(borrower);
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN);
        assertEq(_bal(borrower) - borrower0, held, "the held extra is paid at the claim");
        assertEq(
            uint256(LoanFacet(address(diamond)).getLoanDetails(LOAN).status),
            uint256(LibVaipakam.LoanStatus.Settled)
        );

        vm.prank(borrower);
        vm.expectRevert(IVaipakamErrors.InvalidLoanStatus.selector);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN);
    }

    /// @dev The in-kind default (collapsed collateral) writes only the
    ///      lender's claim, leaving the borrower's collateral row unwritten.
    ///      The claim pays the held extra and skips that empty row, rather
    ///      than withdrawing an unset asset.
    function test_inKindDefault_heldExtraPaid_emptyCollateralRowSkipped() public {
        uint256 held = _heldWhileFlaggedThenDelisted();

        vm.warp(startTs + 90 days + LibGraceSchedule.period(90, 0) + 1);
        // A collapsed value takes the in-kind branch. (#4474: a live depth
        // read no longer routes a loan liquid at opening in kind.)
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateLTV.selector, LOAN),
            abi.encode(uint256(20_000))
        );
        uint256 sellQuote = defaultQuote(address(diamond), LOAN);
        DefaultedFacet(address(diamond)).triggerDefault(LOAN, sellQuote, _calls());

        (address colAsset, uint256 colAmount, ) =
            ClaimViewFacet(address(diamond)).getClaimableAmount(LOAN, false);
        assertEq(colAsset, address(0), "no borrower collateral row written");
        assertEq(colAmount, 0);

        uint256 borrower0 = _bal(borrower);
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN);
        assertEq(_bal(borrower) - borrower0, held, "the held extra is paid at the claim");
    }

    /// @dev On a VPFI-principal loan, holding the extra in the stored
    ///      borrower's vault refreshes their tier record, so the VPFI they now hold counts.
    function test_heldVpfiExtra_restampsTheStoredBorrower() public {
        _toPeriodEnd(1);
        vm.prank(owner);
        VPFITokenFacet(address(diamond)).setVPFIToken(mockERC20);
        vm.expectCall(
            address(diamond),
            abi.encodeWithSelector(VPFIDiscountAccumulatorFacet.syncTierRecord.selector, borrower)
        );
        _settle();
        assertGt(_held(), 0);
    }

    // ─── A confirmed flag is remembered ───────────────────────────────────

    /// @notice The settlement refuses a sender confirmed listed while the list
    ///         cannot be read, and settles for any other sender.
    /// @custom:spec PLT-065 functional
    /// @custom:spec PLT-066 functional
    function test_periodicSettle_senderConfirmedFlagRemembered() public {
        _toPeriodEnd(1);
        uint256 quote = periodicQuote(address(diamond), LOAN);
        for (uint8 c; c < LibTestListCase.COUNT; ++c) {
            uint256 snap = vm.snapshotState();
            uint256 before = _bal(settler);
            bool barred = LibTestListCase.put(address(diamond), settler, LibTestListCase.Case(c));
            if (barred) vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, settler));
            vm.prank(settler);
            RepayPeriodicFacet(address(diamond)).settlePeriodicInterest(LOAN, quote, _calls());
            assertEq(_bal(settler) > before, !barred, "paid only when not barred");
            vm.revertToState(snap);
        }
    }

    /// @notice The forced sale itself, whoever sent the step: a keeper confirmed
    ///         listed is paid nothing while the list cannot be read, the sale
    ///         still settles, and any other keeper is paid.
    /// @custom:spec PLT-063 functional
    /// @custom:spec PLT-065 functional
    function test_forcedSale_rewardConfirmedFlagRemembered() public {
        _toPeriodEnd(1);
        uint256 quote = periodicQuote(address(diamond), LOAN);
        for (uint8 c; c < LibTestListCase.COUNT; ++c) {
            uint256 snap = vm.snapshotState();
            uint256 before = _bal(settler);
            bool barred = LibTestListCase.put(address(diamond), settler, LibTestListCase.Case(c));
            LibTestGuard.hold(address(diamond)); // the guarded settlement's stand-in (#3432)
            vm.prank(address(diamond));
            ForcedSaleFacet.ForcedSaleOutcome memory out = ForcedSaleFacet(address(diamond)).sellToNeed(
                LOAN,
                ForcedSaleFacet.ForcedSaleKind.PeriodicSettlement,
                0,
                quote,
                _calls(),
                new LibSwap.SplitCall[](0),
                settler
            );
            LibTestGuard.release(address(diamond));
            assertTrue(out.sold, "the sale settles for everyone");
            assertGt(out.lenderPaid, 0, "the lender is paid");
            assertEq(out.keeperBonus > 0, !barred, "the reward");
            assertEq(_bal(settler) - before, out.keeperBonus, "what reached the keeper");
            vm.revertToState(snap);
        }
    }

    // ─── The loan's own grace schedule ────────────────────────────────

    /// @dev The loan's grace end and its running period's.
    function _graceEnds() internal view returns (uint256 loanEnd, uint256 periodEnd) {
        (,,, loanEnd) = LoanClockFacet(address(diamond)).getLoanDeadlines(LOAN);
        (,, periodEnd,,,,) = RepayPeriodicFacet(address(diamond)).previewPeriodicSettle(LOAN);
    }

    function _assertGraceEnds(uint256 loanEnd, uint256 periodEnd, string memory when) internal view {
        (uint256 l, uint256 p) = _graceEnds();
        assertEq(l, loanEnd, when);
        assertEq(p, periodEnd, when);
    }

    /// @dev An open loan reads the schedule it opened with, for its own end
    ///      and for a missed interest payment, through every later change of
    ///      the schedule: the shortest, the longest, back to the code's, and
    ///      a new one after that.
    function test_graceSchedule_aChangeNeverReachesAnOpenLoan() public {
        (uint256 loanEnd, uint256 periodEnd) = _graceEnds();
        assertEq(loanEnd, startTs + 90 days + 1 weeks, "the loan's grace as it opened");
        assertEq(periodEnd, startTs + 30 days + 1 days, "the payment's grace as it opened");

        LibTestGrace.set(address(diamond), owner, false);
        _assertGraceEnds(loanEnd, periodEnd, "after the shortest");
        LibTestGrace.set(address(diamond), owner, true);
        _assertGraceEnds(loanEnd, periodEnd, "after the longest");
        LibTestGrace.clear(address(diamond), owner);
        _assertGraceEnds(loanEnd, periodEnd, "after the return to the code's");
        LibTestGrace.set(address(diamond), owner, true);
        _assertGraceEnds(loanEnd, periodEnd, "after one more");
        assertEq(LoanFacet(address(diamond)).getLoanDetails(LOAN).graceSchedule, 0);

        // A loan opened now takes the schedule in force now, the third set.
        _createMonthlyLoan();
        assertEq(LoanFacet(address(diamond)).getLoanDetails(LOAN + 1).graceSchedule, 3);
        (,, uint256 due, uint256 newEnd) = LoanClockFacet(address(diamond)).getLoanDeadlines(LOAN + 1);
        assertEq(newEnd, due + 45 days, "the new loan's own grace");
    }

    /// @dev A missed payment is settled from the moment the loan's own
    ///      schedule gives, whatever is in force by then.
    function test_graceSchedule_missedPayment_settlesOnTheLoansOwn() public {
        LibTestGrace.set(address(diamond), owner, true);
        (, uint256 periodEnd) = _graceEnds();
        vm.warp(periodEnd - 1);
        (,,,,,, bool canSettle) = RepayPeriodicFacet(address(diamond)).previewPeriodicSettle(LOAN);
        assertFalse(canSettle, "a second early");
        vm.warp(periodEnd);
        (,,,,,, canSettle) = RepayPeriodicFacet(address(diamond)).previewPeriodicSettle(LOAN);
        assertTrue(canSettle, "from the loan's own end");
        _settle();
    }

    /// @dev A handover keeps the loan's schedule. It is refused by name while
    ///      that schedule gives the incoming borrower a shorter grace than a
    ///      loan opened now, and passes where it gives the same or more.
    function test_graceSchedule_handover_neverShorterThanALoanOpenedNow() public {
        (address incoming, uint256 offerId) = _incomingBorrowerOffer();
        uint256 term = OfferCancelFacet(address(diamond)).getOfferDetails(offerId).durationDays;
        uint256 loanGrace = LibGraceSchedule.period(term, 0);

        LibTestGrace.set(address(diamond), owner, true);
        uint256 graceNow = ConfigFacet(address(diamond)).getEffectiveGraceSeconds(term);
        assertGt(graceNow, loanGrace, "precondition");
        vm.expectRevert(
            abi.encodeWithSelector(
                CollateralConcentrationFacet.HandoverShortensGrace.selector, LOAN, loanGrace, graceNow
            )
        );
        vm.prank(borrower);
        PrecloseFacet(address(diamond)).transferObligationViaOffer(LOAN, offerId, type(uint64).max);

        // The same grace passes.
        LibTestGrace.clear(address(diamond), owner);
        uint256 snap = vm.snapshotState();
        vm.prank(borrower);
        PrecloseFacet(address(diamond)).transferObligationViaOffer(LOAN, offerId, type(uint64).max);
        vm.revertToState(snap);

        // A longer one passes, and the new term reads the loan's schedule.
        LibTestGrace.set(address(diamond), owner, false);
        assertLt(ConfigFacet(address(diamond)).getEffectiveGraceSeconds(term), loanGrace, "precondition");
        vm.prank(borrower);
        PrecloseFacet(address(diamond)).transferObligationViaOffer(LOAN, offerId, type(uint64).max);
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(LOAN);
        assertEq(l.borrower, incoming);
        assertEq(l.graceSchedule, 0, "the loan keeps its schedule");
        (,, uint256 due, uint256 loanEnd) = LoanClockFacet(address(diamond)).getLoanDeadlines(LOAN);
        assertEq(loanEnd, due + loanGrace);
    }

    /// @dev One period's sale at a price so low that it takes all collateral.
    function _sellEverything() private {
        mockOraclePrice(mockCollateralERC20, 1e8, 8);
        adapter.setTokenPrice(mockCollateralERC20, 1e8);
        adapter.setTokenPrice(mockERC20, 1_000 * 1e8);
        _toPeriodEnd(1);
        _settle();
        assertEq(LoanFacet(address(diamond)).getLoanDetails(LOAN).collateralAmount, 0, "all sold");
    }

    /// @notice A period's sale took everything: past the loan's grace the
    ///         default still closes it, with nothing planned or sold, and the
    ///         lender collects what the sale held for them.
    function test_default_afterEverythingWasSold_closesInKind() public {
        _sellEverything();
        uint256 heldForLender = _lenderHeld();
        assertGt(heldForLender, 0, "the sale's part is held");

        vm.warp(startTs + 90 days + LibGraceSchedule.period(90, 0) + 1);
        assertEq(defaultQuote(address(diamond), LOAN), 0, "the preview plans no sale");
        vm.prank(settler);
        DefaultedFacet(address(diamond)).triggerDefault(LOAN, 0, _calls());
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(LOAN).status),
            uint8(LibVaipakam.LoanStatus.Defaulted),
            "closed"
        );

        uint256 before_ = _bal(lender);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN);
        assertEq(_bal(lender) - before_, heldForLender, "the lender collects what was held");
        assertEq(_lenderHeld(), 0, "nothing left on the row");
    }

    /// @notice One smallest unit left, worth nothing at the guard's price: no
    ///         sale can be planned over it, so it goes to the lender in kind.
    function test_default_worthlessRemainder_goesInKind() public {
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(LOAN);
        l.collateralAmount = 1;
        TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
        vm.warp(startTs + 90 days + LibGraceSchedule.period(90, 0) + 1);
        mockOraclePrice(mockCollateralERC20, 5e7, 8);
        assertEq(defaultQuote(address(diamond), LOAN), 0, "the preview plans no sale");
        vm.prank(settler);
        DefaultedFacet(address(diamond)).triggerDefault(LOAN, 0, _calls());
        (address asset, uint256 amount,) = ClaimViewFacet(address(diamond)).getClaimableAmount(LOAN, true);
        assertEq(asset, mockCollateralERC20, "in kind");
        assertEq(amount, 1, "the unit itself");
    }

    /// @notice Where the sale's money went is stated whole: the five parts
    ///         add up to the proceeds, for a period's sale and a default's.
    function test_settledEvent_partsAddUpToTheProceeds() public {
        _toPeriodEnd(1);
        vm.recordLogs();
        _settle();
        _assertPartsAddUp(uint8(ForcedSaleFacet.ForcedSaleKind.PeriodicSettlement));

        vm.warp(startTs + 90 days + LibGraceSchedule.period(90, 0) + 1);
        uint256 quote = defaultQuote(address(diamond), LOAN);
        assertGt(quote, 0, "a sale");
        vm.recordLogs();
        vm.prank(settler);
        DefaultedFacet(address(diamond)).triggerDefault(LOAN, quote, _calls());
        _assertPartsAddUp(uint8(ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault));
    }

    function _assertPartsAddUp(uint8 kind) private {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != ForcedSaleFacet.ForcedSaleSettled.selector) continue;
            assertEq(uint256(logs[i].topics[2]), kind, "kind");
            uint256[11] memory f = abi.decode(logs[i].data, (uint256[11]));
            assertGt(f[10], 0, "the treasury's share of the interest is stated");
            assertEq(f[3], f[4] + f[5] + f[6] + f[7] + f[10], "proceeds are the five parts");
            ++seen;
        }
        assertEq(seen, 1, "one sale stated");
    }

    /// @notice Loans of 360 and 370 days with monthly payments. The payment
    ///         whose grace ends on or after the due date is paid with the
    ///         loan; ten days more give the same payment a sale of its own.
    function test_ownSale_threeHundredAndSixtyAndSeventyDays() public {
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(LOAN);
        l.durationDays = 360;
        l.lastPeriodicInterestSettledAt = uint64(startTs + 330 days);
        TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
        _toPeriodEnd(12);
        _expectPaidWithTheLoan();

        l.durationDays = 370;
        TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
        (,,,,,, bool canSettle) = RepayPeriodicFacet(address(diamond)).previewPeriodicSettle(LOAN);
        assertTrue(canSettle, "a sale of its own");
        assertGt(_plan().debt, 0, "and it is planned");
    }
}
