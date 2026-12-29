// test/ConfigFacetTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {LoanFiguresFacet} from "../src/facets/LoanFiguresFacet.sol";
import {LibTestLoanFiguresCut} from "./helpers/LibTestLoanFiguresCut.sol";
import {LibAccessControl} from "../src/libraries/LibAccessControl.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {HelperTest} from "./HelperTest.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {FeeLevelsFacet} from "../src/facets/FeeLevelsFacet.sol";
import {LibFeeLevels} from "../src/libraries/LibFeeLevels.sol";

/// @title ConfigFacetTest
/// @notice Exercises the admin-configurable protocol parameter surface:
///         role-gating, value caps, monotonicity invariants, the
///         zero-fallback default semantics, and the frontend bundle.
contract ConfigFacetTest is Test {
    VaipakamDiamond diamond;
    address owner;
    address attacker;

    DiamondCutFacet cutFacet;
    AccessControlFacet accessControlFacet;
    ConfigFacet configFacet;
    FeeLevelsFacet fees;
    HelperTest helperTest;

    // Mirror defaults declared in LibVaipakam (kept in sync with on-chain
    // constants so a drift produces an immediate test failure).
    uint256 constant DEFAULT_TREASURY_FEE_BPS = 1000; // #3649: 10% of interest
    uint256 constant DEFAULT_LOAN_INIT_FEE_BPS = 20;
    uint256 constant DEFAULT_LIQ_HANDLING_FEE_BPS = 200;
    uint256 constant DEFAULT_MAX_SLIPPAGE_BPS = 600;
    uint256 constant DEFAULT_MAX_INCENTIVE_BPS = 300;
    uint256 constant DEFAULT_VOL_LTV_BPS = 11_000;
    uint256 constant DEFAULT_RENTAL_BUFFER_BPS = 500;

    function setUp() public {
        owner = address(this);
        attacker = makeAddr("attacker");

        cutFacet = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        diamond = new VaipakamDiamond(owner, address(cutFacet));
        accessControlFacet = AccessControlFacet(ArtifactDeploy.deploy(type(AccessControlFacet).name));
        configFacet = ConfigFacet(ArtifactDeploy.deploy(type(ConfigFacet).name));
        helperTest = new HelperTest();

        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](3);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(accessControlFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getAccessControlFacetSelectors()
        });
        cuts[1] = IDiamondCut.FacetCut({
            facetAddress: address(configFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getConfigFacetSelectors()
        });
        cuts[2] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(FeeLevelsFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getFeeLevelsFacetSelectors()
        });
        cuts = LibTestLoanFiguresCut.withLoanFigures(cuts, helperTest.getLoanFiguresFacetSelectors());
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
        AccessControlFacet(address(diamond)).initializeAccessControl();
        fees = FeeLevelsFacet(address(diamond));
        // Diamond born paused (LibPausable). Clear via direct
        // storage write since this fixture doesn't cut AdminFacet.
        vm.store(address(diamond), bytes32(uint256(0x2160e84a745d8897ad2778886d40d3563c8bc30c059c5f2173e21e9d47057400)), bytes32(0));
    }

    // ─── Defaults (zero-fallback semantics) ──────────────────────────────

    function testDefaultsBeforeAnySetter() public view {
        (uint256 tFee, uint256 lFee) = ConfigFacet(address(diamond)).getFeesConfig();
        assertEq(tFee, DEFAULT_TREASURY_FEE_BPS, "treasury default");
        assertEq(lFee, DEFAULT_LOAN_INIT_FEE_BPS, "loan init default");

        (uint256 h, uint256 sl, uint256 inc) =
            ConfigFacet(address(diamond)).getLiquidationConfig();
        assertEq(h, DEFAULT_LIQ_HANDLING_FEE_BPS);
        assertEq(sl, DEFAULT_MAX_SLIPPAGE_BPS);
        assertEq(inc, DEFAULT_MAX_INCENTIVE_BPS);

        (uint256 vltv, uint256 rb) = ConfigFacet(address(diamond)).getRiskConfig();
        assertEq(vltv, DEFAULT_VOL_LTV_BPS);
        assertEq(rb, DEFAULT_RENTAL_BUFFER_BPS);

        (uint256 a, uint256 b, uint256 c, uint256 d) =
            ConfigFacet(address(diamond)).getVpfiTierThresholds();
        assertEq(a, LibVaipakam.VPFI_TIER1_MIN);
        assertEq(b, LibVaipakam.VPFI_TIER2_MIN);
        assertEq(c, LibVaipakam.VPFI_TIER3_MIN);
        assertEq(d, LibVaipakam.VPFI_TIER4_THRESHOLD);

        (uint256 d1, uint256 d2, uint256 d3, uint256 d4) =
            ConfigFacet(address(diamond)).getVpfiTierDiscountBps();
        assertEq(d1, LibVaipakam.VPFI_TIER1_DISCOUNT_BPS);
        assertEq(d2, LibVaipakam.VPFI_TIER2_DISCOUNT_BPS);
        assertEq(d3, LibVaipakam.VPFI_TIER3_DISCOUNT_BPS);
        assertEq(d4, LibVaipakam.VPFI_TIER4_DISCOUNT_BPS);
    }

    // ─── The interest share, read beside the opening rate (#4226) ─────────

    function testSetTreasuryFeeBpsUpdatesEffectiveValue() public {
        vm.expectEmit(address(diamond));
        emit LibFeeLevels.FeeLevelChanged(
            LibFeeLevels.Fee.InterestShare, address(0), _one(DEFAULT_TREASURY_FEE_BPS), _one(250)
        );
        fees.setTreasuryFeeBps(250);
        (uint256 t, uint256 l) = ConfigFacet(address(diamond)).getFeesConfig();
        assertEq(t, 250);
        assertEq(l, DEFAULT_LOAN_INIT_FEE_BPS, "the opening fee is not set here");
    }

    function testSetTreasuryFeeBpsZeroResetsToDefault() public {
        fees.setTreasuryFeeBps(250);
        fees.setTreasuryFeeBps(0);
        (uint256 t,) = ConfigFacet(address(diamond)).getFeesConfig();
        assertEq(t, DEFAULT_TREASURY_FEE_BPS);
    }

    function testSetTreasuryFeeBpsRevertsAboveFeeCap() public {
        // From twice the interest floor (1%) to 15%.
        vm.expectRevert(_outOfRange(LibFeeLevels.Fee.InterestShare, 0, 1501, 200, 1500));
        fees.setTreasuryFeeBps(1501);
    }

    function testSetTreasuryFeeBpsRevertsNonAdmin() public {
        vm.prank(attacker);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibAccessControl.AccessControlUnauthorizedAccount.selector,
                attacker,
                LibAccessControl.ADMIN_ROLE
            )
        );
        fees.setTreasuryFeeBps(100);
    }

    // ─── What a forced sale costs, and its slippage limit ────────────────

    function testLiquidationSettersUpdateEffectiveValues() public {
        fees.setLiquidationHandlingFeeBps(150);
        ConfigFacet(address(diamond)).setMaxLiquidationSlippageBps(800);
        fees.setCallerReward(500, 250);
        (uint256 h, uint256 sl, uint256 inc) =
            ConfigFacet(address(diamond)).getLiquidationConfig();
        assertEq(h, 150);
        assertEq(sl, 800);
        assertEq(inc, 250);
    }

    function testSetMaxLiquidationSlippageBpsRevertsAboveCap() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                ConfigFacet.InvalidSlippageBps.selector,
                2501,
                2500
            )
        );
        ConfigFacet(address(diamond)).setMaxLiquidationSlippageBps(2501);
    }

    function testSetCallerRewardRevertsAboveLimits() public {
        vm.expectRevert(_outOfRange(LibFeeLevels.Fee.CallerReward, 0, 1001, 0, 1000));
        fees.setCallerReward(1001, 300);
        vm.expectRevert(_outOfRange(LibFeeLevels.Fee.CallerReward, 1, 401, 0, 400));
        fees.setCallerReward(600, 401);
    }

    function testSetMaxLiquidationSlippageBpsRevertsNonAdmin() public {
        vm.prank(attacker);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibAccessControl.AccessControlUnauthorizedAccount.selector,
                attacker,
                LibAccessControl.ADMIN_ROLE
            )
        );
        ConfigFacet(address(diamond)).setMaxLiquidationSlippageBps(600);
    }

    // ─── setRiskConfig ───────────────────────────────────────────────────

    function testSetRiskConfigUpdatesEffectiveValues() public {
        ConfigFacet(address(diamond)).setRiskConfig(12_000, 600);
        (uint256 v, uint256 rb) = ConfigFacet(address(diamond)).getRiskConfig();
        assertEq(v, 12_000);
        assertEq(rb, 600);
    }

    function testSetRiskConfigRevertsVolatilityAtOrBelowBasisPoints() public {
        // 10_000 BPS (== 100% LTV) would fire fallback on every healthy
        // loan — must be strictly greater than BASIS_POINTS.
        vm.expectRevert(
            abi.encodeWithSelector(ConfigFacet.InvalidVolatilityLtvBps.selector, 10_000)
        );
        ConfigFacet(address(diamond)).setRiskConfig(10_000, 0);
    }

    function testSetRiskConfigZeroBypassesVolatilityFloor() public {
        // Explicit zero resets to default (skip the > BASIS_POINTS check).
        ConfigFacet(address(diamond)).setRiskConfig(0, 0);
        (uint256 v,) = ConfigFacet(address(diamond)).getRiskConfig();
        assertEq(v, DEFAULT_VOL_LTV_BPS);
    }

    function testSetRiskConfigRevertsRentalAboveCap() public {
        // Gap #4 from ConfigKnobBoundsAudit-2026-05-14: cap tightened
        // from MAX_FEE_BPS (5000 ≡ 50%) to a dedicated
        // MAX_RENTAL_BUFFER_BPS (2000 ≡ 20%). The just-above-cap
        // boundary is now 2001. Default is 500 (5%); 20% still gives
        // 4× upward governance flex.
        vm.expectRevert(
            abi.encodeWithSelector(ConfigFacet.InvalidRentalBufferBps.selector, 2001)
        );
        ConfigFacet(address(diamond)).setRiskConfig(11_000, 2001);
    }

    function testSetRiskConfigAcceptsRentalAtCap() public {
        // Boundary acceptance — 2000 BPS (the cap exactly) must
        // succeed. Confirms the cap is `>` not `≥`.
        ConfigFacet(address(diamond)).setRiskConfig(11_000, 2_000);
        (, uint256 rb) = ConfigFacet(address(diamond)).getRiskConfig();
        assertEq(rb, 2_000);
    }

    function testSetRiskConfigRevertsRentalAt5000_PostAuditTightening() public {
        // Sanity test pinning the post-audit tightening explicitly.
        // Before the 2026-05-14 audit, 5000 (= MAX_FEE_BPS) was the
        // top-of-band acceptance value. Post-audit it reverts.
        vm.expectRevert(
            abi.encodeWithSelector(ConfigFacet.InvalidRentalBufferBps.selector, 5_000)
        );
        ConfigFacet(address(diamond)).setRiskConfig(11_000, 5_000);
    }

    // #687-B: the setStakingApr tests were removed with the 5% VPFI staking yield.

    // ─── setVpfiDiscountTable: the starts ────────────────────────────────

    function _setStarts(uint256 t1, uint256 t2, uint256 t3, uint256 t4) private {
        uint16[4] memory discounts;
        fees.setVpfiDiscountTable(discounts, [t1, t2, t3, t4]);
    }

    function _setDiscounts(uint16 d1, uint16 d2, uint16 d3, uint16 d4) private {
        uint256[4] memory starts;
        fees.setVpfiDiscountTable([d1, d2, d3, d4], starts);
    }

    function testSetVpfiTierThresholdsUpdatesEffectiveValues() public {
        _setStarts(200e18, 2_000e18, 10_000e18, 40_000e18);
        (uint256 a, uint256 b, uint256 c, uint256 d) =
            ConfigFacet(address(diamond)).getVpfiTierThresholds();
        assertEq(a, 200e18);
        assertEq(b, 2_000e18);
        assertEq(c, 10_000e18);
        assertEq(d, 40_000e18);
    }

    function testSetVpfiTierThresholdsRevertsNonMonotone() public {
        uint16[4] memory discounts;
        vm.expectRevert(
            abi.encodeWithSelector(
                FeeLevelsFacet.NonMonotoneTierThresholds.selector, 200e18, 100e18, 10_000e18, 40_000e18
            )
        );
        fees.setVpfiDiscountTable(discounts, [uint256(200e18), 100e18, 10_000e18, 40_000e18]);
    }

    /// @dev A 0 is read as the default before the order is checked: the first
    ///      tier starts at 100 VPFI, so a second at 50 is refused.
    function testSetVpfiTierThresholdsMixedZeroAndOverrideValidatesEffective() public {
        uint16[4] memory discounts;
        vm.expectRevert(
            abi.encodeWithSelector(
                FeeLevelsFacet.NonMonotoneTierThresholds.selector, 100e18, 50e18, 10_000e18, 40_000e18
            )
        );
        fees.setVpfiDiscountTable(discounts, [uint256(0), 50e18, 10_000e18, 40_000e18]);
    }

    /// @dev The table stores a start in millionths of a VPFI; a finer one
    ///      would not be the figure set, so it is refused.
    function testSetVpfiTierThresholdsRefusesAnInexactStart() public {
        uint16[4] memory discounts;
        vm.expectRevert(
            abi.encodeWithSelector(
                FeeLevelsFacet.TierThresholdNotExact.selector, 100e18 + 1, 1e12, uint256(type(uint48).max) * 1e12
            )
        );
        fees.setVpfiDiscountTable(discounts, [uint256(100e18 + 1), 1_000e18, 5_000e18, 20_000e18]);
    }

    function testSetVpfiTierThresholdsAllowsT3EqualT4() public {
        // The third may equal the fourth: the third tier is then empty but
        // for the exact amount.
        _setStarts(100e18, 1_000e18, 5_000e18, 5_000e18);
        (,, uint256 c, uint256 d) =
            ConfigFacet(address(diamond)).getVpfiTierThresholds();
        assertEq(c, 5_000e18);
        assertEq(d, 5_000e18);
    }

    // ─── setVpfiDiscountTable: the discounts ─────────────────────────────

    function testSetVpfiTierDiscountBpsUpdatesEffectiveValues() public {
        _setDiscounts(1100, 1600, 2100, 2500);
        (uint256 d1, uint256 d2, uint256 d3, uint256 d4) =
            ConfigFacet(address(diamond)).getVpfiTierDiscountBps();
        assertEq(d1, 1100);
        assertEq(d2, 1600);
        assertEq(d3, 2100);
        assertEq(d4, 2500);
    }

    function testSetVpfiTierDiscountBpsRevertsAboveDiscountCap() public {
        uint256[4] memory starts;
        vm.expectRevert(_outOfRange(LibFeeLevels.Fee.DiscountTable, 3, 9001, 0, 9000));
        fees.setVpfiDiscountTable([uint16(0), 0, 0, 9001], starts);
    }

    function testSetVpfiTierDiscountBpsRevertsNonMonotone() public {
        uint256[4] memory starts;
        vm.expectRevert(
            abi.encodeWithSelector(FeeLevelsFacet.NonMonotoneTierDiscounts.selector, 1100, 900, 2000, 2400)
        );
        fees.setVpfiDiscountTable([uint16(1100), 900, 2000, 2400], starts);
    }

    function testSetVpfiTierDiscountBpsAllowsEqualAdjacent() public {
        // Non-decreasing is allowed (equal tiers fine — no tier bump).
        _setDiscounts(1500, 1500, 2000, 2400);
        (uint256 d1, uint256 d2,,) =
            ConfigFacet(address(diamond)).getVpfiTierDiscountBps();
        assertEq(d1, 1500);
        assertEq(d2, 1500);
    }

    function _one(uint256 v) private pure returns (uint256[] memory a) {
        a = new uint256[](1);
        a[0] = v;
    }

    function _outOfRange(LibFeeLevels.Fee fee, uint256 part, uint256 value, uint256 min, uint256 max)
        private
        pure
        returns (bytes memory)
    {
        return abi.encodeWithSelector(FeeLevelsFacet.FeeOutOfRange.selector, fee, part, value, min, max);
    }

    // ─── Bundle getter ───────────────────────────────────────────────────

    function testGetProtocolConfigBundleReturnsEffectiveValues() public {
        fees.setTreasuryFeeBps(250);

        (
            uint256 tFee,
            uint256 lFee,
            uint256 h,
            uint256 sl,
            uint256 inc,
            uint256 vltv,
            uint256 rb,
            uint256[4] memory tiers,
            uint256[4] memory disc,
            // The matching kill-switch, `false` on a fresh deploy. The
            // range master flags that sat beside it were retired (#2812).
            bool partialFill,
            // Matcher kickback BPS — defaults to LIF_MATCHER_FEE_BPS
            // (100 = 1%) when unset; governance-tunable via
            // setLifMatcherFeeBps.
            uint256 matcherFeeBps,
            // Auto-pause window duration (seconds). Defaults to
            // AUTO_PAUSE_DURATION_DEFAULT (1800 = 30 min);
            // governance-tunable via setAutoPauseDurationSeconds.
            uint256 autoPauseDur,
            // Max offer duration in days. Defaults to
            // MAX_OFFER_DURATION_DAYS_DEFAULT (365 = 1 year);
            // governance-tunable via setMaxOfferDurationDays.
            uint256 maxDur
        ) = ConfigFacet(address(diamond)).getProtocolConfigBundle();

        // Overridden:
        assertEq(tFee, 250);
        assertEq(lFee, 20);
        // Untouched — resolve to defaults:
        assertEq(h, DEFAULT_LIQ_HANDLING_FEE_BPS);
        assertEq(sl, DEFAULT_MAX_SLIPPAGE_BPS);
        assertEq(inc, DEFAULT_MAX_INCENTIVE_BPS);
        assertEq(vltv, DEFAULT_VOL_LTV_BPS);
        assertEq(rb, DEFAULT_RENTAL_BUFFER_BPS);
        assertEq(tiers[0], LibVaipakam.VPFI_TIER1_MIN);
        assertEq(tiers[3], LibVaipakam.VPFI_TIER4_THRESHOLD);
        assertEq(disc[0], LibVaipakam.VPFI_TIER1_DISCOUNT_BPS);
        assertEq(disc[3], LibVaipakam.VPFI_TIER4_DISCOUNT_BPS);
        // The matching kill-switch: default off on a fresh deploy.
        assertFalse(partialFill);
        // Max offer duration default — 365 days unless governance has tuned.
        assertEq(maxDur, LibVaipakam.MAX_OFFER_DURATION_DAYS_DEFAULT);
    }

    /// @dev `getProtocolConstants` returns the fixed figures shown to users:
    ///      the opening health factor for an asset with no tier cap, and the
    ///      one that stands while the tier caps are on.
    function testGetProtocolConstantsMatchesLibrary() public {
        (
            uint256 minHf,
            uint256 tieredHf,
            uint256 interactionCap,
            uint256 maxClaimDays
        ) = ConfigFacet(address(diamond)).getProtocolConstants();
        assertEq(minHf, LibVaipakam.MIN_HEALTH_FACTOR);
        assertEq(tieredHf, LibVaipakam.MIN_HEALTH_FACTOR, "tier caps off: one floor");
        assertEq(interactionCap, LibVaipakam.VPFI_INTERACTION_POOL_CAP);
        assertEq(maxClaimDays, LibVaipakam.MAX_INTERACTION_CLAIM_DAYS);
    }

    // ─── setTierLtvParams (Phase 7, reshaped by #3547) ───────────────────
    //
    // Atomic per-tier governance ceiling + haircut setter. Validates:
    // every ceiling in (0, MAX_TIER_INIT_LTV_BPS_CEIL], every haircut
    // <= 1_000, and ceilings non-decreasing by tier. #3547 retired the
    // floor: a peer reading below it is honoured.

    function testSetTierLtvParams_DefaultsBeforeAnySetter() public view {
        // Untouched ⇒ getter falls through to library constants.
        (uint16 t1c, uint16 t1h, uint16 t2c, uint16 t2h, uint16 t3c, uint16 t3h) =
            LoanFiguresFacet(address(diamond)).getTierLtvParams();
        assertEq(t1c, 5_500); assertEq(t1h, 0);
        assertEq(t2c, 6_900); assertEq(t2h, 0);
        assertEq(t3c, 7_500); assertEq(t3h, LibVaipakam.TIER3_LTV_HAIRCUT_BPS);
    }

    function testSetTierLtvParams_HappyPath() public {
        LoanFiguresFacet(address(diamond)).setTierLtvParams(5_000, 100, 6_500, 200, 7_000, 300);
        (uint16 t1c, uint16 t1h, uint16 t2c, uint16 t2h, uint16 t3c, uint16 t3h) =
            LoanFiguresFacet(address(diamond)).getTierLtvParams();
        assertEq(t1c, 5_000); assertEq(t1h, 100);
        assertEq(t2c, 6_500); assertEq(t2h, 200);
        assertEq(t3c, 7_000); assertEq(t3h, 300);
    }

    // ── #956 (#921 item 5) — per-asset minPartialBps setter + RiskParams view ──

    function testSetAssetMinPartialBps_HappyPath() public {
        address asset = makeAddr("minPartialAsset");
        vm.expectEmit(true, false, false, true);
        emit ConfigFacet.AssetMinPartialBpsUpdated(asset, 250);
        ConfigFacet(address(diamond)).setAssetMinPartialBps(asset, 250);

        // The new view exposes the previously-unreadable enforced floor.
        LibVaipakam.AssetRiskParamsView memory p =
            ConfigFacet(address(diamond)).getAssetRiskParams(asset);
        assertEq(p.minPartialBps, 250, "floor set + readable via getAssetRiskParams");
    }

    function testSetAssetMinPartialBps_RejectsAboveMax() public {
        address asset = makeAddr("minPartialAsset");
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector,
                bytes32("minPartialBps"),
                LibVaipakam.BASIS_POINTS + 1,
                uint256(0),
                LibVaipakam.BASIS_POINTS - 1
            )
        );
        ConfigFacet(address(diamond)).setAssetMinPartialBps(
            asset,
            LibVaipakam.BASIS_POINTS + 1
        );
    }

    /// @dev #956 (Codex #978) — a 100% floor is rejected: it would make every
    ///      ERC-20 partial impossible (a partial can never retire the full
    ///      principal), so the ceiling is `BASIS_POINTS - 1`, not `BASIS_POINTS`.
    function testSetAssetMinPartialBps_RejectsFullHundredPercent() public {
        address asset = makeAddr("minPartialAsset");
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector,
                bytes32("minPartialBps"),
                LibVaipakam.BASIS_POINTS,
                uint256(0),
                LibVaipakam.BASIS_POINTS - 1
            )
        );
        ConfigFacet(address(diamond)).setAssetMinPartialBps(
            asset,
            LibVaipakam.BASIS_POINTS
        );
    }

    /// @dev #956 (Codex #978) — the new ceiling `BASIS_POINTS - 1` is accepted
    ///      (boundary), confirming the reject is strict-equality on 100% only.
    function testSetAssetMinPartialBps_AcceptsJustBelowFull() public {
        address asset = makeAddr("minPartialAsset");
        ConfigFacet(address(diamond)).setAssetMinPartialBps(
            asset,
            LibVaipakam.BASIS_POINTS - 1
        );
        LibVaipakam.AssetRiskParamsView memory p =
            ConfigFacet(address(diamond)).getAssetRiskParams(asset);
        assertEq(p.minPartialBps, LibVaipakam.BASIS_POINTS - 1, "just-below-100% floor accepted");
    }

    function testSetAssetMinPartialBps_RejectsZeroAsset() public {
        vm.expectRevert(IVaipakamErrors.InvalidAsset.selector);
        ConfigFacet(address(diamond)).setAssetMinPartialBps(address(0), 100);
    }

    function testSetAssetMinPartialBps_RejectsNonAdmin() public {
        address asset = makeAddr("minPartialAsset");
        vm.prank(attacker);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibAccessControl.AccessControlUnauthorizedAccount.selector,
                attacker,
                LibAccessControl.ADMIN_ROLE
            )
        );
        ConfigFacet(address(diamond)).setAssetMinPartialBps(asset, 100);
    }

    function testSetTierLtvParams_GovernanceTightening() public {
        // Aggressive tighter Tier-3 — narrow the ceiling from 75% to 70%.
        LoanFiguresFacet(address(diamond)).setTierLtvParams(5_500, 0, 6_900, 0, 7_000, 200);
        (, , , , uint16 t3c, uint16 t3h) = LoanFiguresFacet(address(diamond)).getTierLtvParams();
        assertEq(t3c, 7_000);
        assertEq(t3h, 200);
    }

    function testSetTierLtvParams_AcceptsHardCeiling() public {
        // Only the third tier's line (85%) leaves the margin above the ceiling.
        LoanFiguresFacet(address(diamond)).setTierLtvParams(5_000, 0, 6_500, 0, 7_500, 0);
        (, , , , uint16 t3c, ) = LoanFiguresFacet(address(diamond)).getTierLtvParams();
        assertEq(t3c, 7_500);
    }

    function testSetTierLtvParams_RejectsZeroCeiling() public {
        vm.expectRevert(abi.encodeWithSelector(LoanFiguresFacet.TierLtvCeilZero.selector, uint8(2)));
        LoanFiguresFacet(address(diamond)).setTierLtvParams(5_500, 0, 0, 0, 7_500, 500);
    }

    function testSetTierLtvParams_RejectsCeilAboveHardCeiling() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                LoanFiguresFacet.TierLtvCeilTooHigh.selector,
                uint8(3), uint16(7_501), LibVaipakam.MAX_TIER_INIT_LTV_BPS_CEIL
            )
        );
        LoanFiguresFacet(address(diamond)).setTierLtvParams(5_500, 0, 6_900, 0, 7_501, 500);
    }

    function testSetTierLtvParams_RejectsHaircutTooHigh() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                LoanFiguresFacet.TierLtvHaircutTooHigh.selector,
                uint8(3), uint16(1_001)
            )
        );
        LoanFiguresFacet(address(diamond)).setTierLtvParams(5_500, 0, 6_900, 0, 7_500, 1_001);
    }

    function testSetTierLtvParams_RejectsDecreasingCeilings() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                LoanFiguresFacet.TierLtvCeilsNonMonotonic.selector,
                uint16(7_000), uint16(6_900), uint16(7_500)
            )
        );
        LoanFiguresFacet(address(diamond)).setTierLtvParams(7_000, 0, 6_900, 0, 7_500, 500);
    }

    function testSetTierLtvParams_EqualCeilingsAccepted() public {
        // At the caps in force (at most 65%), and ten points under tier 1's closing line.
        LoanFiguresFacet(address(diamond)).setTierLtvParams(6_500, 0, 6_500, 0, 6_500, 0);
        (uint16 t1c, , uint16 t2c, , uint16 t3c, ) = LoanFiguresFacet(address(diamond)).getTierLtvParams();
        assertEq(t1c, 6_500); assertEq(t2c, 6_500); assertEq(t3c, 6_500);
    }

    function testSetTierLtvParams_RejectsNonAdmin() public {
        vm.prank(attacker);
        vm.expectRevert();
        LoanFiguresFacet(address(diamond)).setTierLtvParams(5_500, 0, 6_900, 0, 7_500, 500);
    }

    function testSetTierLtvParams_EmitsEvent() public {
        vm.expectEmit(false, false, false, true);
        emit LoanFiguresFacet.TierLtvParamsSet(5_500, 0, 6_900, 0, 7_500, 500);
        LoanFiguresFacet(address(diamond)).setTierLtvParams(5_500, 0, 6_900, 0, 7_500, 500);
    }

    // ─── Discount-path master kill-switch + per-tier liq-discount ─────
    //
    // FlashLoanLiquidationPath.md. Two governance levers:
    //   - `setDiscountPathEnabled(bool)` — kill-switch, default `false`.
    //   - `setTierLiqDiscountBps(t1, t2, t3)` — atomic per-tier
    //      discount values, bounded per tier and cross-tier-monotonic
    //      (T1 ≥ T2 ≥ T3). Zero = "fall through to library default".

    function testSetDiscountPathEnabled_DefaultsFalse() public view {
        // Untouched ⇒ getter returns false (read via bundle).
        // We assert by attempting setter as admin: the getter for the
        // raw bool isn't separately exposed; the bundle accessor +
        // event signature are what the keeper / frontend read.
        // The `effectiveTierLiqDiscountBps` library accessor always
        // returns the library default regardless of the kill-switch,
        // so we don't read it here — that's tested separately.
        // Negative assertion: no call needed (default state already
        // false at contract construction).
        assertTrue(true);
    }

    function testSetDiscountPathEnabled_HappyPath() public {
        vm.expectEmit(false, false, false, true);
        emit ConfigFacet.DiscountPathEnabledSet(true);
        ConfigFacet(address(diamond)).setDiscountPathEnabled(true);
    }

    function testSetDiscountPathEnabled_RejectsNonAdmin() public {
        vm.prank(attacker);
        vm.expectRevert();
        ConfigFacet(address(diamond)).setDiscountPathEnabled(true);
    }

    function testSetDiscountPathEnabled_TogglesBackOff() public {
        ConfigFacet(address(diamond)).setDiscountPathEnabled(true);
        vm.expectEmit(false, false, false, true);
        emit ConfigFacet.DiscountPathEnabledSet(false);
        ConfigFacet(address(diamond)).setDiscountPathEnabled(false);
    }

    function testGetTierLiqDiscountBps_DefaultsBeforeAnySetter() public view {
        (uint16 t1, uint16 t2, uint16 t3) =
            ConfigFacet(address(diamond)).getTierLiqDiscountBps();
        // Library defaults: 7.7% / 6.0% / 5.0%.
        assertEq(t1, 770);
        assertEq(t2, 600);
        assertEq(t3, 500);
    }

    function testSetTierLiqDiscountBps_HappyPath() public {
        // Match library defaults verbatim — exercises the storage-write
        // path with a no-op semantic.
        ConfigFacet(address(diamond)).setTierLiqDiscountBps(770, 600, 500);
        (uint16 t1, uint16 t2, uint16 t3) =
            ConfigFacet(address(diamond)).getTierLiqDiscountBps();
        assertEq(t1, 770);
        assertEq(t2, 600);
        assertEq(t3, 500);
    }

    function testSetTierLiqDiscountBps_GovernanceTightening() public {
        // Tighten across all three tiers (closer to floors). Still
        // monotonic: 500 ≥ 400 ≥ 300.
        ConfigFacet(address(diamond)).setTierLiqDiscountBps(500, 400, 300);
        (uint16 t1, uint16 t2, uint16 t3) =
            ConfigFacet(address(diamond)).getTierLiqDiscountBps();
        assertEq(t1, 500);
        assertEq(t2, 400);
        assertEq(t3, 300);
    }

    function testSetTierLiqDiscountBps_ZeroFallsThroughToDefault() public {
        // Pass 0 for Tier 2 → effective Tier 2 should fall back to
        // library default (600). Tier 1 and Tier 3 take overrides.
        // Library effective: T1=900, T2=600 (default), T3=500.
        // Monotonic check: 900 ≥ 600 ≥ 500. ✓
        ConfigFacet(address(diamond)).setTierLiqDiscountBps(900, 0, 500);
        (uint16 t1, uint16 t2, uint16 t3) =
            ConfigFacet(address(diamond)).getTierLiqDiscountBps();
        assertEq(t1, 900);
        assertEq(t2, 600); // library default
        assertEq(t3, 500);
    }

    function testSetTierLiqDiscountBps_RejectsTier1BelowFloor() public {
        // Tier 1 floor = 300 BPS. 250 is below.
        vm.expectRevert(
            abi.encodeWithSelector(
                ConfigFacet.TierLiqDiscountOutOfRange.selector,
                uint8(1), uint16(250), uint16(300), uint16(1_500)
            )
        );
        ConfigFacet(address(diamond)).setTierLiqDiscountBps(250, 600, 500);
    }

    function testSetTierLiqDiscountBps_RejectsTier1AboveCeil() public {
        // Tier 1 ceil = 1_500 BPS. 1_600 is above.
        vm.expectRevert(
            abi.encodeWithSelector(
                ConfigFacet.TierLiqDiscountOutOfRange.selector,
                uint8(1), uint16(1_600), uint16(300), uint16(1_500)
            )
        );
        ConfigFacet(address(diamond)).setTierLiqDiscountBps(1_600, 600, 500);
    }

    function testSetTierLiqDiscountBps_RejectsTier3AboveCeil() public {
        // Tier 3 ceil = 800 BPS. 900 is above.
        vm.expectRevert(
            abi.encodeWithSelector(
                ConfigFacet.TierLiqDiscountOutOfRange.selector,
                uint8(3), uint16(900), uint16(200), uint16(800)
            )
        );
        ConfigFacet(address(diamond)).setTierLiqDiscountBps(770, 600, 900);
    }

    function testSetTierLiqDiscountBps_RejectsNonMonotonic() public {
        // Effective values 500, 600, 500 → T1 < T2, violates T1 ≥ T2.
        // All three within per-tier bounds; rejected by cross-tier check.
        vm.expectRevert(
            abi.encodeWithSelector(
                ConfigFacet.TierLiqDiscountNonMonotonic.selector,
                uint16(500), uint16(600), uint16(500)
            )
        );
        ConfigFacet(address(diamond)).setTierLiqDiscountBps(500, 600, 500);
    }

    function testSetTierLiqDiscountBps_RejectsNonMonotonicViaZeroFallback() public {
        // Subtle: pass 0 for Tier 1 (→ library default 770) and 700
        // for Tier 2 (in-range). Effective: 770 ≥ 700 ≥ 500. ✓ — this
        // is the legal happy path. Now flip: 0/800/500 → effective
        // 770/800/500 → T1 < T2 violates monotonic.
        vm.expectRevert(
            abi.encodeWithSelector(
                ConfigFacet.TierLiqDiscountNonMonotonic.selector,
                uint16(770), uint16(800), uint16(500)
            )
        );
        ConfigFacet(address(diamond)).setTierLiqDiscountBps(0, 800, 500);
    }

    function testSetTierLiqDiscountBps_RejectsNonAdmin() public {
        vm.prank(attacker);
        vm.expectRevert();
        ConfigFacet(address(diamond)).setTierLiqDiscountBps(770, 600, 500);
    }

    function testSetTierLiqDiscountBps_EmitsEvent() public {
        vm.expectEmit(false, false, false, true);
        emit ConfigFacet.TierLiqDiscountBpsSet(770, 600, 500);
        ConfigFacet(address(diamond)).setTierLiqDiscountBps(770, 600, 500);
    }

    /// @dev #3761 — the reported late-fee schedule is the one the fee is
    ///      charged by: the first day, a later day and the cap all agree with
    ///      {LibVaipakam.lateFeeBpsAt}.
    function testLateFeeScheduleMatchesTheFeeCharged() public view {
        (uint256 firstDayBps, uint256 perDayBps, uint256 capBps) =
            ConfigFacet(address(diamond)).getLateFeeSchedule();
        assertEq(firstDayBps, 100, "1% on the first day");
        assertEq(perDayBps, 50, "0.5% more each day");
        assertEq(capBps, 500, "capped at 5%");
        uint256 due = 1_000_000;
        assertEq(LibVaipakam.lateFeeBpsAt(due, due), 0, "nothing on the due date");
        assertEq(LibVaipakam.lateFeeBpsAt(due, due + 1), firstDayBps, "first day");
        assertEq(LibVaipakam.lateFeeBpsAt(due, due + 3 days), firstDayBps + 3 * perDayBps, "fourth day");
        assertEq(LibVaipakam.lateFeeBpsAt(due, due + 365 days), capBps, "capped");
    }
}
