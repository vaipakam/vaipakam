// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {NumeraireValueFacet} from "../src/facets/NumeraireValueFacet.sol";
import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibBasketMath} from "../src/libraries/LibBasketMath.sol";
import {LibLoanCollateral} from "../src/libraries/LibLoanCollateral.sol";
import {LibLoanFigures} from "../src/libraries/LibLoanFigures.sol";
import {LibAccessControl} from "../src/libraries/LibAccessControl.sol";

/// @dev Exposes LibBasketMath to the tests.
contract BasketMathHarness {
    function power(uint256[] memory v, uint8[] memory t, uint16[] memory c, uint256 w)
        external
        pure
        returns (uint256 p, uint256 u, LibBasketMath.TierFigure[] memory f)
    {
        return LibBasketMath.borrowingPower(v, t, c, w);
    }

    function cover(uint256[] memory v, uint16[] memory l) external pure returns (uint256) {
        return LibBasketMath.coverable(v, l);
    }
}

/// @notice #4537 A2 — the arithmetic, figure for figure against the vector
///         set the off-chain twin (`packages/lib/src/basketValue.ts`) is
///         checked against too (`test/vectors/basket-value.json`).
contract BasketMathTest is Test {
    BasketMathHarness internal h;

    function setUp() public {
        h = new BasketMathHarness();
    }

    function _three(uint256 a, uint256 b, uint256 c) internal pure returns (uint256[] memory v) {
        v = new uint256[](3);
        (v[0], v[1], v[2]) = (a, b, c);
    }

    function _tiers() internal pure returns (uint8[] memory t) {
        t = new uint8[](3);
        (t[0], t[1], t[2]) = (2, 1, 0); // deep, middle, thin
    }

    function _caps() internal pure returns (uint16[] memory c) {
        c = new uint16[](3);
        (c[0], c[1], c[2]) = (6500, 6000, 5000);
    }

    /// @dev The shared vector set (`test/vectors/basket-value.json`), which
    ///      the off-chain twin's test reads too, so both are held to the
    ///      same figures. Each vector states the power, the uncapped sum,
    ///      what each tier counts (deepest first) and the coverable value.
    function test_sharedVectors() public view {
        string memory json = vm.readFile(string.concat(vm.projectRoot(), "/test/vectors/basket-value.json"));
        uint256 count = vm.parseJsonUint(json, ".count");
        assertGt(count, 0);
        for (uint256 i; i < count; ++i) {
            string memory at = string.concat(".vectors[", vm.toString(i), "]");
            uint256[] memory values = vm.parseJsonUintArray(json, string.concat(at, ".values"));
            uint256[] memory rawTiers = vm.parseJsonUintArray(json, string.concat(at, ".tiers"));
            uint256[] memory rawCaps = vm.parseJsonUintArray(json, string.concat(at, ".capsBps"));
            uint256[] memory rawLines = vm.parseJsonUintArray(json, string.concat(at, ".linesBps"));
            uint8[] memory tiers = new uint8[](values.length);
            uint16[] memory caps = new uint16[](values.length);
            uint16[] memory lines = new uint16[](values.length);
            for (uint256 j; j < values.length; ++j) {
                tiers[j] = uint8(rawTiers[j]);
                caps[j] = uint16(rawCaps[j]);
                lines[j] = uint16(rawLines[j]);
            }
            (uint256 p, uint256 u, LibBasketMath.TierFigure[] memory f) =
                h.power(values, tiers, caps, vm.parseJsonUint(json, string.concat(at, ".shareBps")));
            string memory name = vm.parseJsonString(json, string.concat(at, ".name"));
            assertEq(p, vm.parseJsonUint(json, string.concat(at, ".power")), name);
            assertEq(u, vm.parseJsonUint(json, string.concat(at, ".uncapped")), name);
            uint256[] memory order = vm.parseJsonUintArray(json, string.concat(at, ".tierOrder"));
            uint256[] memory parts = vm.parseJsonUintArray(json, string.concat(at, ".tierParts"));
            uint256[] memory counted = vm.parseJsonUintArray(json, string.concat(at, ".tierCounted"));
            assertEq(f.length, order.length, name);
            for (uint256 j; j < order.length; ++j) {
                assertEq(f[j].tier, order[j], name);
                assertEq(f[j].part, parts[j], name);
                assertEq(f[j].counted, counted[j], name);
            }
            assertEq(h.cover(values, lines), vm.parseJsonUint(json, string.concat(at, ".coverable")), name);
        }
    }

    function testFuzz_powerNeverAboveUncapped(uint96 a, uint96 b, uint96 c, uint16 w) public view {
        w = uint16(bound(w, 2500, 7500));
        (uint256 p, uint256 u,) = h.power(_three(a, b, c), _tiers(), _caps(), w);
        assertLe(p, u);
        // The deepest tier always counts whole.
        assertGe(p, uint256(a) * 6500 / 10_000);
    }
}

/// @dev BasketFacet at its own address, so its self-calls land on it and the
///      other facets' reads can be mocked there.
contract BasketFacetHarness is BasketFacet {
    function grant(bytes32 role, address who) external {
        LibAccessControl.grantRole(role, who);
    }

    function setBasketLoan(uint256 id, address lending, uint256 principal, LibVaipakam.BasketLeg[] memory legs)
        external
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[id];
        loan.id = id;
        loan.principalAsset = lending;
        loan.principal = principal;
        if (legs.length != 0) LibLoanCollateral.openBasket(loan, legs, lending);
    }

    function stampAsDiamond(uint256 id) external {
        this.stampBasketLegs(id, new uint16[](LibVaipakam.storageSlot().loanBasketLegs[id].length));
    }

    function stampAsDiamondWith(uint256 id, uint16[] calldata bounds) external {
        this.stampBasketLegs(id, bounds);
    }

    function line(uint8 tier) external view returns (uint256) {
        return LibVaipakam.cfgTierLiquidationLtvBps(tier);
    }

    function floor(uint8 tier) external view returns (uint256) {
        return LibVaipakam.admissionHealthFactorFloor(tier);
    }
}

/// @notice #4537 A2 — the facet reads: opening cap, opening verdict, stamps
///         and the health reads, each failing closed.
contract BasketValueFacetTest is Test {
    BasketFacetHarness internal f;
    address internal constant LEND = address(0x1E1D);
    address internal constant A = address(0xA1); // deep
    address internal constant B = address(0xB2); // middle
    address internal constant C = address(0xC3); // thin
    address internal admin = makeAddr("admin");

    function setUp() public {
        f = new BasketFacetHarness();
        f.grant(LibAccessControl.ADMIN_ROLE, admin);
        _asset(A, 2, 6500);
        _asset(B, 1, 6000);
        _asset(C, 0, 5000);
        _price(LEND);
        vm.mockCall(
            address(f), abi.encodeWithSelector(CollateralConcentrationFacet.requireLendingRoom.selector, 0, LEND), ""
        );
        // 1 unit of every asset = 1e18 numeraire in these tests.
    }

    function _asset(address a, uint8 tier, uint256 capBps) internal {
        vm.mockCall(
            address(f),
            abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, a),
            abi.encode(tier)
        );
        vm.mockCall(
            address(f),
            abi.encodeCall(CollateralConcentrationFacet.newLoanFigures, (a, LEND)),
            abi.encode(
                LibLoanFigures.Figures({
                    capBps: uint16(capBps),
                    lineBps: uint16(f.line(tier)),
                    healthFloor: uint64(f.floor(tier)),
                    tier: tier,
                    figureTier: tier,
                    lendingTier: 3,
                    level: 0,
                    loweredCapBinds: false
                })
            )
        );
        vm.mockCall(
            address(f),
            abi.encodeWithSelector(CollateralConcentrationFacet.requireExposureRoom.selector, a),
            ""
        );
        _price(a);
    }

    function _price(address a) internal {
        vm.mockCall(
            address(f),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, a),
            abi.encode(OracleFacet.PriceStatus.Priced, uint256(1e8), uint8(8))
        );
        for (uint256 r; r < 2; ++r) {
            // value(asset, amount) = amount, for the amounts the tests use.
            uint256[6] memory amts = [uint256(100e18), 500e18, 1000e18, 1500e18, 2000e18, 1e18];
            for (uint256 i; i < amts.length; ++i) {
                vm.mockCall(
                    address(f),
                    abi.encodeWithSelector(NumeraireValueFacet.getNumeraireValue.selector, a, amts[i], r == 1),
                    abi.encode(amts[i])
                );
            }
        }
    }

    function _legs(uint256 a, uint256 b, uint256 c, bool withCaps)
        internal
        pure
        returns (LibVaipakam.BasketLeg[] memory legs)
    {
        legs = new LibVaipakam.BasketLeg[](3);
        legs[0] = LibVaipakam.BasketLeg(A, a, withCaps ? 6500 : 0, 0, 0);
        legs[1] = LibVaipakam.BasketLeg(B, b, withCaps ? 6000 : 0, 0, 0);
        legs[2] = LibVaipakam.BasketLeg(C, c, withCaps ? 5000 : 0, 0, 0);
    }

    function test_openingCap_lenderCapLowers() public view {
        (uint16 cap, uint8 tier, uint16 line) = f.basketLegOpeningCap(A, LEND, 0);
        assertEq(cap, 6500);
        assertEq(tier, 2);
        assertEq(line, f.line(2));
        (cap,,) = f.basketLegOpeningCap(A, LEND, 6000);
        assertEq(cap, 6000);
        (cap,,) = f.basketLegOpeningCap(A, LEND, 7000);
        assertEq(cap, 6500);
    }

    function test_verdict_opensWithinPower() public view {
        (uint256 p, uint256 hf, bytes memory refusal) =
            f.basketOpeningVerdict(_legs(1000e18, 500e18, 2000e18, true), LEND, 1500e18);
        assertEq(p, 1900e18);
        uint256 cov = 1000e18 * f.line(2) / 1e4 + 500e18 * f.line(1) / 1e4 + 2000e18 * f.line(0) / 1e4;
        assertEq(hf, cov * 1e18 / 1500e18);
        if (hf >= f.floor(0)) assertEq(refusal.length, 0);
    }

    /// @dev Collateral is valued rounded down and debt rounded up, and each
    ///      leg's own amount is what the exposure limit is asked for: the
    ///      opposite rounding reverts here, and any other amount leaves the
    ///      expected call unmade.
    function test_verdict_roundsAndAsksPerLeg() public {
        _noValue(A, 1000e18, true);
        _noValue(B, 500e18, true);
        _noValue(C, 2000e18, true);
        _noValue(LEND, 100e18, false);
        bytes4 room = CollateralConcentrationFacet.requireExposureRoom.selector;
        vm.expectCall(address(f), abi.encodeWithSelector(room, A, 1000e18));
        vm.expectCall(address(f), abi.encodeWithSelector(room, B, 500e18));
        vm.expectCall(address(f), abi.encodeWithSelector(room, C, 2000e18));
        (uint256 p,, bytes memory refusal) =
            f.basketOpeningVerdict(_legs(1000e18, 500e18, 2000e18, true), LEND, 100e18);
        assertEq(p, 1900e18);
        assertEq(refusal.length, 0);
    }

    function _noValue(address a, uint256 amount, bool roundUp) internal {
        vm.mockCallRevert(
            address(f),
            abi.encodeWithSelector(NumeraireValueFacet.getNumeraireValue.selector, a, amount, roundUp),
            "wrong rounding"
        );
    }

    function test_verdict_refusesAbovePower() public view {
        (,, bytes memory refusal) = f.basketOpeningVerdict(_legs(1000e18, 500e18, 2000e18, true), LEND, 2000e18);
        assertEq(refusal, abi.encodeWithSelector(BasketFacet.BasketBorrowingPowerExceeded.selector, 2000e18, 1900e18));
    }

    function test_verdict_refusesCapAboveInForce() public view {
        LibVaipakam.BasketLeg[] memory legs = _legs(1000e18, 500e18, 2000e18, true);
        legs[1].lenderCapBps = 5500;
        (,, bytes memory refusal) = f.basketOpeningVerdict(legs, LEND, 100e18);
        assertEq(refusal, abi.encodeWithSelector(BasketFacet.BasketLegCapInvalid.selector, B, 6000, 5500));
        legs[1].openingCapBps = 0;
        (,, refusal) = f.basketOpeningVerdict(legs, LEND, 100e18);
        assertEq(refusal, abi.encodeWithSelector(BasketFacet.BasketLegCapInvalid.selector, B, 0, 5500));
    }

    function test_verdict_refusesUnpricedLeg() public {
        vm.mockCall(
            address(f),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, C),
            abi.encode(OracleFacet.PriceStatus.Divergent, uint256(0), uint8(0))
        );
        (,, bytes memory refusal) = f.basketOpeningVerdict(_legs(1000e18, 500e18, 2000e18, true), LEND, 100e18);
        assertEq(refusal, abi.encodeWithSelector(BasketFacet.BasketLegNotPriced.selector, C, uint8(2)));
    }

    function test_verdict_refusesEmptyLeg() public view {
        (,, bytes memory refusal) = f.basketOpeningVerdict(_legs(1000e18, 0, 2000e18, true), LEND, 100e18);
        assertEq(refusal, abi.encodeWithSelector(BasketFacet.BasketLegTermsInvalid.selector, B));
    }

    function test_stamps_onceAndDiamondOnly() public {
        f.setBasketLoan(7, LEND, 1500e18, _legs(1000e18, 500e18, 2000e18, true));
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        f.stampBasketLegs(7, new uint16[](3));
        f.stampAsDiamond(7);
        LibVaipakam.BasketLegStamp[] memory s = f.getBasketLegStamps(7);
        assertEq(s.length, 3);
        assertEq(s[0].tier, 2);
        assertEq(s[2].tier, 0);
        assertEq(s[1].liquidationLineBps, f.line(1));
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketLegsAlreadyStamped.selector, 7));
        f.stampAsDiamond(7);
    }

    /// @dev PRC-540 per leg: one leg over its asset's limit refuses the
    ///      whole basket with the exposure host's own refusal.
    function test_verdict_refusesLegOverExposure() public {
        bytes memory over = abi.encodeWithSelector(IVaipakamErrors.ExposureLimitReached.selector, B, 100e18, 500e18);
        vm.mockCallRevert(
            address(f), abi.encodeWithSelector(CollateralConcentrationFacet.requireExposureRoom.selector, B), over
        );
        (uint256 p, uint256 hf, bytes memory refusal) =
            f.basketOpeningVerdict(_legs(1000e18, 500e18, 2000e18, true), LEND, 100e18);
        assertEq(refusal, over);
        assertEq(p, 0);
        assertEq(hf, 0);
    }

    /// @dev PRC-663: what the basket borrows is asked once, whole; past the
    ///      lent asset's limit the basket is refused with that host's refusal.
    function test_verdict_refusesOverTheLendingLimit() public {
        bytes memory over = abi.encodeWithSelector(IVaipakamErrors.LendingLimitReached.selector, LEND, 1e18, 100e18);
        vm.mockCallRevert(
            address(f),
            abi.encodeCall(CollateralConcentrationFacet.requireLendingRoom, (0, LEND, 100e18)),
            over
        );
        (uint256 p, uint256 hf, bytes memory refusal) =
            f.basketOpeningVerdict(_legs(1000e18, 500e18, 2000e18, true), LEND, 100e18);
        assertEq(refusal, over);
        assertEq(p, 0);
        assertEq(hf, 0);
    }

    /// @dev #4475 per leg: a line below the borrower's bound for that leg
    ///      refuses the stamp by the leg's asset; a bound at the line passes.
    function test_stamps_borrowerBoundPerLeg() public {
        f.setBasketLoan(11, LEND, 1500e18, _legs(1000e18, 500e18, 2000e18, true));
        uint16[] memory bounds = new uint16[](3);
        bounds[2] = uint16(f.line(0)) + 1;
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketLegLineBelowBound.selector, C, f.line(0), bounds[2]));
        f.stampAsDiamondWith(11, bounds);
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketLegCountMismatch.selector, 3, 2));
        f.stampAsDiamondWith(11, new uint16[](2));
        (bounds[0], bounds[1], bounds[2]) = (uint16(f.line(2)), uint16(f.line(1)), uint16(f.line(0)));
        f.stampAsDiamondWith(11, bounds);
        assertEq(f.getBasketLegStamps(11).length, 3);
    }

    function test_health_failsClosed() public {
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketLoanRequired.selector, 8));
        f.basketHealthFactor(8);
        f.setBasketLoan(8, LEND, 1500e18, _legs(1000e18, 500e18, 2000e18, true));
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketLegsNotStamped.selector, 8));
        f.basketHealthFactor(8);
        f.stampAsDiamond(8);
        uint256[] memory two = new uint256[](2);
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketLegCountMismatch.selector, 3, 2));
        f.basketHealthFactorOf(8, two, 1500e18);
    }

    function test_health_storedAndAfterAgree() public {
        f.setBasketLoan(9, LEND, 1500e18, _legs(1000e18, 500e18, 2000e18, true));
        f.stampAsDiamond(9);
        // Interest accrues on nothing here (no start time, no rate).
        (uint256 hf, uint256 cov, uint256 debt) = f.basketHealthFactor(9);
        uint256[] memory amts = new uint256[](3);
        (amts[0], amts[1], amts[2]) = (1000e18, 500e18, 2000e18);
        (uint256 hf2, uint256 cov2, uint256 debt2) = f.basketHealthFactorOf(9, amts, 1500e18);
        assertEq(debt, 1500e18);
        assertEq(hf, hf2);
        assertEq(cov, cov2);
        assertEq(debt, debt2);
        // The weakest-leg limit does not apply to the health factor.
        assertEq(cov, 1000e18 * f.line(2) / 1e4 + 500e18 * f.line(1) / 1e4 + 2000e18 * f.line(0) / 1e4);
        // An emptied leg is worth nothing and reads no price.
        amts[1] = 0;
        (, uint256 cov3,) = f.basketHealthFactorOf(9, amts, 1500e18);
        assertEq(cov3, cov - 500e18 * f.line(1) / 1e4);
        // No debt reads as the largest figure.
        (uint256 hf4,,) = f.basketHealthFactorOf(9, amts, 0);
        assertEq(hf4, type(uint256).max);
    }

    function test_borrowingPowerOf_usesStamps() public {
        f.setBasketLoan(10, LEND, 1500e18, _legs(1000e18, 500e18, 2000e18, true));
        f.stampAsDiamond(10);
        uint256[] memory amts = new uint256[](3);
        (amts[0], amts[1], amts[2]) = (100e18, 1000e18, 2000e18);
        // A later tier change does not move the open loan's grouping.
        _asset(A, 0, 6500);
        (uint256 p, uint256 debt) = f.basketBorrowingPowerOf(10, amts);
        assertEq(p, 260e18);
        assertEq(debt, 1500e18);
    }

    function test_share_boundsAndRole() public {
        assertEq(f.getBasketWeakestLegShare(), 5000);
        vm.expectRevert();
        f.setBasketWeakestLegShare(4000);
        vm.startPrank(admin);
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketWeakestLegShareOutOfRange.selector, 2499));
        f.setBasketWeakestLegShare(2499);
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketWeakestLegShareOutOfRange.selector, 7501));
        f.setBasketWeakestLegShare(7501);
        vm.expectEmit(true, false, false, true, address(f));
        emit BasketFacet.BasketWeakestLegShareSet(2500, admin);
        f.setBasketWeakestLegShare(2500);
        vm.stopPrank();
        assertEq(f.getBasketWeakestLegShare(), 2500);
    }
}
