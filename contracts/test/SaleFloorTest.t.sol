// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestStorageSlots} from "./helpers/LibTestStorageSlots.sol";
import {ForcedSalePreviewFacet} from "../src/facets/ForcedSalePreviewFacet.sol";
import {LibTestFallbackGate} from "./helpers/LibTestFallbackGate.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {SaleFloorFacet} from "../src/facets/SaleFloorFacet.sol";
import {PriceRecordFacet} from "../src/facets/PriceRecordFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSwapAdapter} from "./mocks/MockSwapAdapter.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {OracleAdminFacet} from "../src/facets/OracleAdminFacet.sol";
import {MockProtocolRegistry} from "./mocks/MockProtocolRegistry.sol";
import {RegistryKeys} from "../src/governance/RegistryKeys.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title SaleFloorTest
 * @notice #3359 — the forced-sale floor rule ({SaleFloorFacet.saleFloorBps}),
 *         its hourly checkpoints and settings, and what the forced-sale host
 *         does with it. The rule tightens a forced sale's slippage floor to
 *         the depth tier's figure (2.5% / 3.5% / 4.5%) only when the pair is
 *         calm against BOTH of the last two hourly checkpoints and the
 *         collateral covers 110% of the debt; every other case, including any
 *         missing input, is the full cap (6%).
 */
contract SaleFloorTest is SetupTest {
    uint256 internal constant LOAN = 1;
    uint256 internal constant ADAPTER_IDX = 1; // index 0 is SetupTest's legacy shim
    uint256 internal constant PLEDGED = 5000 ether;
    uint256 internal constant PRINCIPAL = 1000 ether;

    MockSwapAdapter internal adapter;
    address internal keeper = makeAddr("sale-floor-keeper");

    function setUp() public {
        setupHelper();
        // Start on an hour boundary so the checkpoint hours are exact.
        vm.warp(((block.timestamp / 1 hours) + 10) * 1 hours);
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        _colPrice(1_000 * 1e8);

        adapter = new MockSwapAdapter("floor");
        ERC20Mock(mockERC20).mint(address(adapter), 1_000_000 ether);
        AdminFacet(address(diamond)).addSwapAdapter(address(adapter));
        adapter.setTokenPrice(mockERC20, 1_000 * 1e8);
        _createLoan();
        // #4422 — start from a loan that recorded no tier, so the tier of the
        // moment alone decides unless a test records one.
        _record(0);
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    function _createLoan() internal {
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: 500,
                collateralAsset: mockCollateralERC20,
                collateralAmount: PLEDGED,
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
                interestRateBpsMax: 500,
                collateralAmountMax: PLEDGED,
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

    function _colPrice(uint256 price8) internal {
        mockOraclePrice(mockCollateralERC20, price8, 8);
        if (address(adapter) != address(0)) adapter.setTokenPrice(mockCollateralERC20, price8);
    }

    function _tier(uint8 t) internal {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getCloseOutLiquidityTier.selector, mockCollateralERC20),
            abi.encode(t)
        );
        // #4083 — the sale floor reads the tier under the confidence cap.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveCloseOutLiquidityTier.selector, mockCollateralERC20),
            abi.encode(t)
        );
    }

    /// @dev #4422 — write the effective tier the loan recorded at its
    ///      opening (`loanOpeningRecord`, PRC-620), as origination or a
    ///      collateral swap would have.
    function _record(uint8 t) internal {
        bytes32 slot = LibTestStorageSlots.loanOpeningRecord(LOAN);
        uint256 word = uint256(vm.load(address(diamond), slot));
        vm.store(address(diamond), slot, bytes32((word & ~uint256(0xff)) | t));
    }

    /// @dev The effective tier of that moment alone (the close-out depth
    ///      tier under the confidence tier and any hold).
    function _live(uint8 t) internal {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveCloseOutLiquidityTier.selector, mockCollateralERC20),
            abi.encode(t)
        );
    }

    function _assets() internal view returns (address[] memory a) {
        a = new address[](2);
        a[0] = mockCollateralERC20;
        a[1] = mockERC20;
    }

    /// @dev Checkpoint both legs at the current prices in each of the two
    ///      hours before the one this leaves the clock in.
    function _twoCheckpoints() internal {
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(_assets());
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(_assets());
        vm.warp(vm.getBlockTimestamp() + 1 hours);
    }

    /// @dev The floor of a loan whose whole pledge is `collateral`.
    function _floor(uint256 collateral, uint256 debt) internal returns (SaleFloorFacet.SaleFloor memory) {
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(LOAN);
        if (l.collateralAmount != collateral) {
            l.collateralAmount = collateral;
            TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
        }
        return SaleFloorFacet(address(diamond)).saleFloorBps(LOAN, debt);
    }

    /// @dev The ordinary calm, deep, well-cushioned case: 5,000 units at
    ///      $1,000 against a 1,000-unit debt at $1,000 is a 500% cover.
    function _floorNow() internal returns (SaleFloorFacet.SaleFloor memory) {
        return _floor(PLEDGED, PRINCIPAL);
    }

    // ─── The rule ─────────────────────────────────────────────────────────

    function test_tightFiguresByTier() public {
        _twoCheckpoints();
        _tier(3);
        SaleFloorFacet.SaleFloor memory f = _floorNow();
        assertEq(f.bps, 250);
        assertEq(uint8(f.reason), uint8(SaleFloorFacet.FloorReason.Tight));
        _tier(2);
        assertEq(_floorNow().bps, 350);
        _tier(1);
        assertEq(_floorNow().bps, 450);
    }

    function test_shallowCollateralGetsTheCap() public {
        _twoCheckpoints();
        _tier(0);
        SaleFloorFacet.SaleFloor memory f = _floorNow();
        assertEq(f.bps, 600);
        assertEq(uint8(f.reason), uint8(SaleFloorFacet.FloorReason.Shallow));
    }

    function test_noCheckpointsGetsTheCap() public {
        _tier(3);
        SaleFloorFacet.SaleFloor memory f = _floorNow();
        assertEq(f.bps, 600);
        assertEq(uint8(f.reason), uint8(SaleFloorFacet.FloorReason.NoCheckpoint));
    }

    /// @dev One checkpoint is not enough: the look-back must reach a full
    ///      hour, so the hour before the last one must be recorded too.
    function test_onlyTheLastHourCheckpointedGetsTheCap() public {
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(_assets());
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        _tier(3);
        assertEq(uint8(_floorNow().reason), uint8(SaleFloorFacet.FloorReason.NoCheckpoint));
        assertEq(_floorNow().bps, 600);
    }

    function test_aMoveOverTheBoundGetsTheCap() public {
        _twoCheckpoints();
        _tier(3);
        _colPrice(979 * 1e8); // -2.1%
        SaleFloorFacet.SaleFloor memory f = _floorNow();
        assertEq(f.bps, 600);
        assertEq(uint8(f.reason), uint8(SaleFloorFacet.FloorReason.Moving));
    }

    function test_aMoveInsideTheBoundStaysTight() public {
        _twoCheckpoints();
        _tier(3);
        _colPrice(981 * 1e8); // -1.9%
        assertEq(_floorNow().bps, 250);
        _colPrice(1_019 * 1e8); // +1.9%
        assertEq(_floorNow().bps, 250);
    }

    /// @dev The test is on the PAIR's rate: the principal moving counts.
    function test_aPrincipalMoveCounts() public {
        _twoCheckpoints();
        _tier(3);
        mockOraclePrice(mockERC20, 1_030 * 1e8, 8);
        assertEq(uint8(_floorNow().reason), uint8(SaleFloorFacet.FloorReason.Moving));
        // Both legs moving together leave the rate where it was.
        _colPrice(1_030 * 1e8);
        assertEq(_floorNow().bps, 250);
    }

    /// @dev A move against the OLDER checkpoint alone still counts, so a
    ///      checkpoint taken just after a fall cannot hide it.
    function test_aMoveAgainstTheOlderCheckpointCounts() public {
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(_assets());
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        _colPrice(950 * 1e8);
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(_assets());
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        _tier(3);
        assertEq(uint8(_floorNow().reason), uint8(SaleFloorFacet.FloorReason.Moving));
    }

    function test_aThinCushionGetsTheCap() public {
        _twoCheckpoints();
        _tier(3);
        // 1,090 units at $1,000 against a 1,000-unit debt: 109% cover.
        SaleFloorFacet.SaleFloor memory f = _floor(1_090 ether, PRINCIPAL);
        assertEq(f.bps, 600);
        assertEq(uint8(f.reason), uint8(SaleFloorFacet.FloorReason.ThinCushion));
        assertEq(_floor(1_100 ether, PRINCIPAL).bps, 250, "110% is enough");
        assertEq(uint8(_floor(1, 0).reason), uint8(SaleFloorFacet.FloorReason.ThinCushion), "no debt");
    }

    function test_anUnreadablePriceGetsTheCap() public {
        _twoCheckpoints();
        _tier(3);
        vm.mockCallRevert(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockCollateralERC20),
            "stale"
        );
        SaleFloorFacet.SaleFloor memory f = _floorNow();
        assertEq(f.bps, 600);
        assertEq(uint8(f.reason), uint8(SaleFloorFacet.FloorReason.Unpriced));
    }

    /// @dev The tier figures and the cap are one relation, asked by both
    ///      setters: neither can leave a figure above the cap.
    function test_neverAboveTheCap() public {
        _twoCheckpoints();
        _tier(1);
        ConfigFacet config = ConfigFacet(address(diamond));
        SaleFloorFacet floors = SaleFloorFacet(address(diamond));
        // The widest figure stands at its 4.5% default.
        vm.expectRevert(_aboveCap(450, 300));
        config.setMaxLiquidationSlippageBps(300);

        floors.setSaleFloorConfig(300, 250, 200, 0, 0);
        config.setMaxLiquidationSlippageBps(300);
        assertEq(_floorNow().bps, 300);

        // The other way round: back to the defaults is above the cap now.
        vm.expectRevert(_aboveCap(450, 300));
        floors.setSaleFloorConfig(0, 0, 0, 0, 0);
        config.setMaxLiquidationSlippageBps(450);
        floors.setSaleFloorConfig(0, 0, 0, 0, 0);
    }

    function _aboveCap(uint256 figure, uint256 cap) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(
            IVaipakamErrors.ParameterOutOfRange.selector, bytes32("saleFloorTier1Bps"), figure, uint256(100), cap
        );
    }

    // ─── Checkpoints ──────────────────────────────────────────────────────

    function test_checkpointFirstCallerInTheHourWins() public {
        uint256 hour = block.timestamp / 1 hours;
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(_assets());
        assertEq(PriceRecordFacet(address(diamond)).getHourlyPriceCheckpoint(mockCollateralERC20, hour), 1_000e18);
        _colPrice(2_000 * 1e8);
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(_assets());
        assertEq(
            PriceRecordFacet(address(diamond)).getHourlyPriceCheckpoint(mockCollateralERC20, hour),
            1_000e18,
            "a later call in the hour changes nothing"
        );
    }

    function test_checkpointSkipsAnUnreadablePrice() public {
        uint256 hour = block.timestamp / 1 hours;
        vm.mockCallRevert(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockCollateralERC20),
            "stale"
        );
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(_assets());
        assertEq(PriceRecordFacet(address(diamond)).getHourlyPriceCheckpoint(mockCollateralERC20, hour), 0);
        assertEq(PriceRecordFacet(address(diamond)).getHourlyPriceCheckpoint(mockERC20, hour), 1_000e18);
    }

    // ─── Checkpoint versions (#3437) ──────────────────────────────────────

    function test_checkpointRecordsTheGuardAndVersion() public {
        uint256 hour = block.timestamp / 1 hours;
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(_assets());
        (address g, uint64 ge, uint64 re) =
            PriceRecordFacet(address(diamond)).getHourlyPriceCheckpointVersion(mockCollateralERC20, hour);
        address guard = LibTestPriceGuard.guardOf(address(diamond));
        (uint64 ce, uint64 cr) = PriceGuard(guard).priceVersion();
        assertEq(g, guard);
        assertEq(ge, ce);
        assertEq(re, cr);
    }

    /// @dev A guard settings change moves the version. The earlier slots are
    ///      compared with "now" read at their own version, so the change by
    ///      itself is no move, even when the newest version prices the pair
    ///      differently.
    function test_aSettingsChangeAloneIsNotAMove() public {
        _twoCheckpoints();
        _tier(1);
        address guard = LibTestPriceGuard.guardOf(address(diamond));
        (uint64 ge, uint64 re) = PriceGuard(guard).priceVersion();
        LibTestPriceGuard.set(
            address(diamond), PriceGuardState.Kind.FeedMaxStaleness, bytes32(uint256(uint160(mockERC20))), bytes32(uint256(600))
        );
        _colPrice(1_500 * 1e8); // the newest version reads 50% higher
        vm.mockCall(
            guard,
            abi.encodeWithSelector(PriceGuard.getAssetPriceAt.selector, mockCollateralERC20, ge, re),
            abi.encode(uint256(1_000 * 1e8), uint8(8))
        );
        vm.mockCall(
            guard,
            abi.encodeWithSelector(PriceGuard.getAssetPriceAt.selector, mockERC20, ge, re),
            abi.encode(uint256(1_000 * 1e8), uint8(8))
        );
        assertEq(uint8(_floorNow().reason), uint8(SaleFloorFacet.FloorReason.Tight));
    }

    function test_aCheckpointOnARetiredVersionIsNotCalm() public {
        _twoCheckpoints();
        _tier(1);
        address guard = LibTestPriceGuard.guardOf(address(diamond));
        (uint64 ge, uint64 re) = PriceGuard(guard).priceVersion();
        LibTestPriceGuard.set(
            address(diamond), PriceGuardState.Kind.FeedMaxStaleness, bytes32(uint256(uint160(mockERC20))), bytes32(uint256(600))
        );
        vm.mockCallRevert(
            guard,
            abi.encodeWithSelector(PriceGuard.getAssetPriceAt.selector, mockCollateralERC20, ge, re),
            abi.encodeWithSelector(IPriceGuard.PriceVersionRetired.selector, ge, re)
        );
        assertEq(uint8(_floorNow().reason), uint8(SaleFloorFacet.FloorReason.NoCheckpoint));
    }

    function test_aCheckpointByAnotherGuardIsNotCalm() public {
        _twoCheckpoints();
        _tier(1);
        // The registry's pointer moves to a new guard in the same numeraire;
        // the slots were written by the old one.
        PriceGuard next = LibTestPriceGuard.deployGuard(address(this));
        MockProtocolRegistry(OracleAdminFacet(address(diamond)).getProtocolRegistry()).setPointer(
            RegistryKeys.PRICE_GUARD, address(next)
        );
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        _colPrice(1_000 * 1e8);
        assertEq(uint8(_floorNow().reason), uint8(SaleFloorFacet.FloorReason.NoCheckpoint));
    }

    // ─── Settings ─────────────────────────────────────────────────────────

    function test_settingsDefaultsAndReset() public {
        LibVaipakam.SaleFloorConfig memory c = SaleFloorFacet(address(diamond)).getSaleFloorConfig();
        assertEq(c.tier1Bps, 450);
        assertEq(c.tier2Bps, 350);
        assertEq(c.tier3Bps, 250);
        assertEq(c.calmMoveBps, 200);
        assertEq(c.cushionBps, 11_000);
        SaleFloorFacet(address(diamond)).setSaleFloorConfig(500, 400, 300, 300, 12_000);
        c = SaleFloorFacet(address(diamond)).getSaleFloorConfig();
        assertEq(c.tier3Bps, 300);
        SaleFloorFacet(address(diamond)).setSaleFloorConfig(0, 0, 0, 0, 0);
        assertEq(SaleFloorFacet(address(diamond)).getSaleFloorConfig().tier3Bps, 250);
    }

    function test_settingsBounds() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector, bytes32("saleFloorTier1Bps"), 700, 100, 600
            )
        );
        SaleFloorFacet(address(diamond)).setSaleFloorConfig(700, 0, 0, 0, 0);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector, bytes32("saleFloorCushionBps"), 10_000, 10_500, 20_000
            )
        );
        SaleFloorFacet(address(diamond)).setSaleFloorConfig(0, 0, 0, 0, 10_000);
        // A deeper tier may never be looser than a shallower one.
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector, bytes32("saleFloorTierOrder"), 500, 0, 450
            )
        );
        SaleFloorFacet(address(diamond)).setSaleFloorConfig(0, 0, 500, 0, 0);
    }

    function test_settingsAreAdminOnly() public {
        vm.prank(borrower);
        vm.expectRevert();
        SaleFloorFacet(address(diamond)).setSaleFloorConfig(400, 300, 200, 0, 0);
    }

    // ─── The forced-sale host ─────────────────────────────────────────────

    /// @dev The preview states the floor, and sizes the sale and its minimum
    ///      output from it: a tight floor sells less collateral for the same
    ///      need.
    function test_previewCarriesTheFloor() public {
        _liquidatable();
        ForcedSaleFacet.ForcedSalePlan memory loose =
            ForcedSalePreviewFacet(address(diamond)).previewForcedSale(LOAN, ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        assertEq(loose.floorBps, 600, "no checkpoints: the cap");

        _twoCheckpoints();
        _tier(3);
        ForcedSaleFacet.ForcedSalePlan memory tight =
            ForcedSalePreviewFacet(address(diamond)).previewForcedSale(LOAN, ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        assertEq(tight.floorBps, 250);
        assertLt(tight.sell, loose.sell, "a tighter floor needs less collateral sold");
        assertGe(tight.floor, tight.need, "still covers the need");
    }

    function _liquidatable() internal {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, LOAN),
            abi.encode(uint256(0.9e18))
        );
    }

    function _liquidateAtLoss(uint256 outputBps) internal {
        adapter.setOutputMultiplierBps(outputBps);
        ForcedSaleFacet.ForcedSalePlan memory p =
            ForcedSalePreviewFacet(address(diamond)).previewForcedSale(LOAN, ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        LibSwap.AdapterCall[] memory calls = new LibSwap.AdapterCall[](1);
        calls[0] = LibSwap.AdapterCall({adapterIdx: ADAPTER_IDX, data: ""});
        vm.prank(keeper);
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, p.sell, calls);
    }

    function _status() internal view returns (LibVaipakam.LoanStatus) {
        return LoanFacet(address(diamond)).getLoanDetails(LOAN).status;
    }

    /// @dev Under the tight floor, a route that loses 3% fails its minimum
    ///      output, so the sale takes the in-kind fallback instead of
    ///      selling at that loss.
    function test_tightFloorRefusesARouteThatLosesMore() public {
        _liquidatable();
        _twoCheckpoints();
        _tier(3);
        LibTestFallbackGate.open(address(diamond), LOAN);
        _liquidateAtLoss(9_700);
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.FallbackPending), "no sale at a 3% loss");
    }

    /// @dev Without the checkpoints the cap applies, and the same 3% loss fills.
    function test_capFloorFillsTheSameRoute() public {
        _liquidatable();
        _tier(3);
        _liquidateAtLoss(9_700);
        assertTrue(_status() != LibVaipakam.LoanStatus.FallbackPending, "sold under the cap");
        assertTrue(_status() != LibVaipakam.LoanStatus.Active, "the liquidation closed the loan");
    }

    /// @dev A tight-floor sale that loses less than its floor fills.
    function test_tightFloorFillsARouteInsideIt() public {
        _liquidatable();
        _twoCheckpoints();
        _tier(3);
        _liquidateAtLoss(9_800);
        assertTrue(_status() != LibVaipakam.LoanStatus.FallbackPending, "sold inside the floor");
    }

    // ─── #4422: the recorded tier and the tier of that moment ─────────────

    /// @dev PRC-650: the higher of the two. A recorded tier above the tier of
    ///      the moment sets the floor, and the floor says so.
    function test_recordedTierAboveTheMomentSetsTheFloor() public {
        _twoCheckpoints();
        _record(3);
        _live(1);
        SaleFloorFacet.SaleFloor memory f = _floorNow();
        assertEq(f.bps, 250, "the recorded tier's figure");
        assertEq(f.tier, 3);
        assertEq(f.recordedTier, 3);
        assertEq(f.liveTier, 1);
        assertTrue(f.fromRecord, "the record set it");
        assertEq(uint8(f.reason), uint8(SaleFloorFacet.FloorReason.Tight));
    }

    /// @dev A tier of the moment above the recorded one sets the floor.
    function test_tierOfTheMomentAboveTheRecordSetsTheFloor() public {
        _twoCheckpoints();
        _record(1);
        _live(3);
        SaleFloorFacet.SaleFloor memory f = _floorNow();
        assertEq(f.bps, 250);
        assertEq(f.tier, 3);
        assertFalse(f.fromRecord, "the moment set it");
    }

    /// @dev Equal tiers: the moment's figure, and the record is not named as
    ///      what set it.
    function test_equalTiersAreTheMoment() public {
        _twoCheckpoints();
        _record(2);
        _live(2);
        SaleFloorFacet.SaleFloor memory f = _floorNow();
        assertEq(f.bps, 350);
        assertFalse(f.fromRecord);
    }

    /// @dev Nothing after the opening widens the floor: a confidence tier
    ///      lowered, a hold placed or the measured tier fallen all read as a
    ///      lower effective tier, down to none, and the recorded tier holds
    ///      the floor at its figure each time. Raised again, the floor
    ///      tightens past the record.
    function test_aLowerTierAfterTheOpeningNeverWidensTheFloor() public {
        _twoCheckpoints();
        _record(2);
        for (uint8 t; t <= 2; ++t) {
            _live(t);
            SaleFloorFacet.SaleFloor memory f = _floorNow();
            assertEq(f.bps, 350, "held at the recorded tier");
            assertEq(f.liveTier, t);
        }
        _live(3);
        assertEq(_floorNow().bps, 250, "a raised tier tightens it");
    }

    /// @dev A lowered tier of the moment under the real effective read: the
    ///      close-out depth tier itself falls to none (the confidence tier
    ///      and any hold can only lower it further), and the record holds.
    function test_measuredTierFallenToNoneKeepsTheRecord() public {
        _twoCheckpoints();
        // No mock on the effective read here: it runs for real over the
        // measured close-out tier.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getCloseOutLiquidityTier.selector, mockCollateralERC20),
            abi.encode(uint8(0))
        );
        _record(3);
        SaleFloorFacet.SaleFloor memory f = _floorNow();
        assertEq(f.liveTier, 0, "nothing measured now");
        assertEq(f.bps, 250, "the record holds the floor");
        assertTrue(f.fromRecord);
    }

    /// @dev PRC-621: a loan that opened with no tier, on an asset that later
    ///      earned each tier, gets that tier's floor; with none, the full
    ///      floor.
    function test_aLoanThatRecordedNoTierTakesEachTierEarnedLater() public {
        _twoCheckpoints();
        _record(0);
        _live(0);
        SaleFloorFacet.SaleFloor memory f = _floorNow();
        assertEq(f.bps, 600, "neither tier: the full floor");
        assertEq(uint8(f.reason), uint8(SaleFloorFacet.FloorReason.Shallow));
        _live(1);
        assertEq(_floorNow().bps, 450);
        _live(2);
        assertEq(_floorNow().bps, 350);
        _live(3);
        f = _floorNow();
        assertEq(f.bps, 250);
        assertFalse(f.fromRecord);
    }

    /// @dev The record tightens only the tier half: the calm test and the
    ///      cushion still widen to the full floor.
    function test_theRecordDoesNotSkipCalmOrCushion() public {
        _record(3);
        _live(0);
        SaleFloorFacet.SaleFloor memory f = _floorNow();
        assertEq(f.bps, 600, "no checkpoints");
        assertEq(uint8(f.reason), uint8(SaleFloorFacet.FloorReason.NoCheckpoint));

        _twoCheckpoints();
        _colPrice(979 * 1e8);
        f = _floorNow();
        assertEq(uint8(f.reason), uint8(SaleFloorFacet.FloorReason.Moving));
        assertEq(f.bps, 600);

        _colPrice(1_000 * 1e8);
        f = _floor(1_090 ether, PRINCIPAL);
        assertEq(uint8(f.reason), uint8(SaleFloorFacet.FloorReason.ThinCushion));
        assertEq(f.bps, 600);
    }

    /// @dev A collateral swap re-stamps the record for the new asset; the
    ///      floor reads the loan's collateral as it stands and that record,
    ///      never the old asset's tier.
    function test_aCollateralSwapReadsTheNewAssetAndItsRecord() public {
        ERC20Mock fresh = new ERC20Mock("Fresh", "FRS", 18);
        mockOraclePrice(address(fresh), 1_000 * 1e8, 8);
        address[] memory a = new address[](2);
        a[0] = address(fresh);
        a[1] = mockERC20;
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(a);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(a);
        vm.warp(vm.getBlockTimestamp() + 1 hours);

        _live(3); // the old asset: deepest, and no longer the collateral
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveCloseOutLiquidityTier.selector, address(fresh)),
            abi.encode(uint8(0))
        );
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(LOAN);
        l.collateralAsset = address(fresh);
        TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
        _record(1);

        SaleFloorFacet.SaleFloor memory f = _floorNow();
        assertEq(f.liveTier, 0, "the new asset's tier now");
        assertEq(f.recordedTier, 1, "the new asset's record");
        assertEq(f.bps, 450);
    }

    /// @dev A swap that is no loan's sale carries no record.
    function test_swapFloorCarriesNoRecord() public {
        _twoCheckpoints();
        _record(3);
        _live(1);
        SaleFloorFacet.SaleFloor memory s = SaleFloorFacet(address(diamond)).swapFloorBps(mockCollateralERC20, mockERC20);
        assertEq(s.recordedTier, 0);
        assertEq(s.bps, 450, "the tier of the moment alone");
    }

    /// @dev The forced sale's plan and preview read the same rule: the
    ///      record sets the preview's floor when the moment reads none.
    function test_previewReadsTheRecord() public {
        _liquidatable();
        _twoCheckpoints();
        _record(3);
        _live(0);
        ForcedSaleFacet.ForcedSalePlan memory p =
            ForcedSalePreviewFacet(address(diamond)).previewForcedSale(LOAN, ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        assertEq(p.floorBps, 250);
    }
}
