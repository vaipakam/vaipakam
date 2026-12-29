// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestOutflow} from "./helpers/LibTestOutflow.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";

import {Vm} from "forge-std/Vm.sol";
import {Test} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibFallback} from "../src/libraries/LibFallback.sol";
import {LibNumeraireValue} from "../src/libraries/LibNumeraireValue.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {FallbackCustodyFacet} from "../src/facets/FallbackCustodyFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {CollateralLienFacet} from "../src/facets/CollateralLienFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";

/**
 * @title  FallbackPricedSplitTest
 * @notice #1281 item 027, #5020. The fallback split is done at a price the
 *         guard vouches for or not at all, whatever the size of a converted
 *         amount, and sizes the lender's slice as the collateral NEEDED to
 *         cover the lender's due (rounded up, lender first).
 *
 * @dev    Every expected figure is computed here from the loan's terms and
 *         the mocked prices, never read back from the split under test. The
 *         loan is scaffolded the way initiation leaves it and enters the
 *         fallback through the REAL producer (`_enterFallbackViaProducer`).
 *         Both tokens are SetupTest's 18-decimal mocks; feeds are 8-decimal.
 */
contract FallbackPricedSplitTest is SetupTest {
    uint256 internal constant LOAN = 8101;
    uint256 internal constant PRINCIPAL = 1_000 ether;
    uint256 internal constant COLLATERAL = 1_000 ether;
    /// @dev Zero-rate loan with explicit fallback terms: due = principal × 1.03,
    ///      treasury due = principal × 0.02.
    uint16 internal constant BONUS_BPS = 300;
    uint16 internal constant TREASURY_BPS = 200;
    uint256 internal constant DUE = PRINCIPAL + (PRINCIPAL * BONUS_BPS) / 10_000;
    uint256 internal constant TREASURY_DUE = (PRINCIPAL * TREASURY_BPS) / 10_000;
    uint256 internal constant PAR = 1e8;

    address internal lender_;
    address internal borrower_;

    function setUp() public {
        setupHelper();
        lender_ = makeAddr("fpsLender");
        borrower_ = makeAddr("fpsBorrower");
    }

    // ── fixtures ─────────────────────────────────────────────────────────

    function _seed() internal {
        LibVaipakam.Loan memory l;
        l.id = LOAN;
        l.status = LibVaipakam.LoanStatus.Active;
        l.lender = lender_;
        l.borrower = borrower_;
        l.principalAsset = mockERC20;
        l.principal = PRINCIPAL;
        l.collateralAsset = mockCollateralERC20;
        l.collateralAmount = COLLATERAL;
        l.principalLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        l.collateralLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        l.liquidationLtvBpsAtInit = 8_500;
        l.startTime = uint64(block.timestamp);
        l.durationDays = 30;
        l.fallbackLenderBonusBpsAtInit = BONUS_BPS;
        l.fallbackTreasuryBpsAtInit = TREASURY_BPS;
        l.borrowerTokenId = LOAN * 2;
        l.lenderTokenId = LOAN * 2 + 1;
        TestMutatorFacet(address(diamond)).scaffoldActiveLoan(LOAN, l);
        LibTestPositionNFT.mockHolder(address(diamond), LOAN * 2, borrower_);
        LibTestPositionNFT.mockHolder(address(diamond), LOAN * 2 + 1, lender_);
        address bVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower_);
        ERC20Mock(mockCollateralERC20).mint(bVault, COLLATERAL);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(borrower_, mockCollateralERC20, COLLATERAL);
        TestMutatorFacet(address(diamond)).setLoanCollateralLienRaw(
            LOAN, borrower_, mockCollateralERC20, 0, COLLATERAL, LibVaipakam.AssetType.ERC20
        );
    }

    /// @dev Enters the fallback at `collateralPrice` (principal at par) and
    ///      returns the snapshot's three slices.
    function _enterAt(uint256 collateralPrice)
        internal
        returns (uint256 lc, uint256 tc, uint256 bc)
    {
        _seed();
        mockOraclePrice(mockERC20, PAR, 8);
        mockOraclePrice(mockCollateralERC20, collateralPrice, 8);
        _enterFallbackViaProducer(LOAN);
        uint256 due;
        (lc, tc, bc, due, , ) = ClaimViewFacet(address(diamond)).getFallbackSnapshot(LOAN);
        assertEq(due, DUE, "fixture-live: the due is principal plus the 3% bonus");
    }

    // ── a small slice is still a split ──────────────────────────────────

    /// @notice A priced loan whose lender due is worth less than one unit of
    ///         collateral is a fair-value split like any other: the lender
    ///         takes the one unit that covers the due, the borrower keeps the
    ///         rest.
    function test_pricedSliceBelowOneUnit_isASplit() public {
        // 1 collateral token (1e18 units) at 1e30 / 1e8 = $1e22, so one unit
        // is worth $1e4 and the $1,030 due is ~0.1 unit: floor 0, ceil 1.
        uint256 price = 1e30;
        uint256 exact = (DUE * PAR) / price;
        assertEq(exact, 0, "fixture-live: the floored equivalent is zero");

        (uint256 lc, uint256 tc, uint256 bc) = _enterAt(price);
        assertEq(lc, 1, "the lender takes the one unit that covers the due");
        assertEq(tc, (TREASURY_DUE * PAR) / price, "the treasury slice rounds down (to zero here)");
        assertEq(bc, COLLATERAL - lc - tc, "the borrower keeps the rest");
    }

    /// @notice The lender slice rounds UP: at the entry price it is worth at
    ///         least the due, where a floored slice is worth less.
    function test_lenderSlice_roundsUp_coversTheDueAtTheEntryPrice() public {
        uint256 price = 3 * PAR; // 1030e18 / 3 is not a whole number of units
        uint256 floored = (DUE * PAR) / price;
        uint256 ceiled = Math.ceilDiv(DUE * PAR, price);
        assertEq(ceiled, floored + 1, "fixture-live: the conversion has a remainder");
        assertLt((floored * price) / PAR, DUE, "fixture-live: a floored slice falls short of the due");

        (uint256 lc, uint256 tc, uint256 bc) = _enterAt(price);
        assertEq(lc, ceiled, "the lender slice is the collateral needed, rounded up");
        assertGe((lc * price) / PAR, DUE, "and it is worth at least the due at the entry price");
        assertEq(tc, (TREASURY_DUE * PAR) / price, "the treasury slice rounds down");
        assertEq(bc, COLLATERAL - lc - tc, "the borrower takes the remainder");
    }

    /// @notice An asset whose settings name no source is refused by name: the
    ///         entry moves nothing, and the same entry goes through once the
    ///         asset has a price (#5020). The price read fails with a missing
    ///         source, and the real `OracleFacet.getAssetPriceStatus`
    ///         classifies it.
    /// @custom:spec PRC-018 functional
    function test_missingCollateralPrice_refusesTheSplit() public {
        _seed();
        mockOraclePrice(mockERC20, PAR, 8);
        _priceRevertsWith(mockCollateralERC20, OracleFacet.NoPriceFeed.selector);
        _assertEntryRefusedWith(_missing(mockCollateralERC20));
    }

    /// @notice The same for the lending asset.
    function test_missingPrincipalPrice_refusesTheSplit() public {
        _seed();
        mockOraclePrice(mockCollateralERC20, PAR, 8);
        _priceRevertsWith(mockERC20, OracleFacet.NoPriceFeed.selector);
        _assertEntryRefusedWith(_missing(mockERC20));
    }

    /// @notice A token whose `decimals()` cannot be read is a failed read, not
    ///         a missing source: refused by that name, on either asset.
    function test_unreadableDecimals_refuseTheSplit() public {
        _seed();
        mockOraclePrice(mockERC20, PAR, 8);
        mockOraclePrice(mockCollateralERC20, PAR, 8);
        address[2] memory tokens = [mockCollateralERC20, mockERC20];
        for (uint256 i; i < 2; ++i) {
            uint256 snap = vm.snapshotState();
            vm.mockCallRevert(tokens[i], abi.encodeWithSignature("decimals()"), "");
            _assertEntryRefusedWith(
                abi.encodeWithSelector(LibNumeraireValue.TokenDecimalsUnreadable.selector, tokens[i])
            );
            vm.revertToState(snap);
            vm.mockCall(tokens[i], abi.encodeWithSignature("decimals()"), abi.encode(uint8(18)));
        }
    }

    /// @notice {LibFallback.tryOracleRate} tells its three answers apart: a
    ///         price, none, and a refusal for each failed read.
    function test_rateRead_threeAnswers() public {
        LibFallbackRateHarness h = new LibFallbackRateHarness();
        mockOraclePrice(mockERC20, PAR, 8);
        mockOraclePrice(mockCollateralERC20, 2 * PAR, 8);
        assertTrue(h.priced(address(diamond), mockCollateralERC20, mockERC20), "a price");

        vm.mockCallRevert(mockCollateralERC20, abi.encodeWithSignature("decimals()"), "");
        vm.expectRevert(
            abi.encodeWithSelector(LibNumeraireValue.TokenDecimalsUnreadable.selector, mockCollateralERC20)
        );
        h.priced(address(diamond), mockCollateralERC20, mockERC20);

        _priceRevertsWith(mockCollateralERC20, OracleFacet.StalePriceData.selector);
        vm.expectRevert(OracleFacet.StalePriceData.selector);
        h.priced(address(diamond), mockCollateralERC20, mockERC20);

        _priceRevertsWith(mockCollateralERC20, OracleFacet.NoPriceFeed.selector);
        assertFalse(h.priced(address(diamond), mockCollateralERC20, mockERC20), "none");
    }

    // ── #666: a distrusted price refuses by its own error ───────────────

    /// @notice A leg whose price exists but which every responding secondary
    ///         oracle disagrees with is DISTRUSTED, not missing: the fallback
    ///         entry refuses (`OraclePriceDivergence`) instead of handing the
    ///         lender the whole collateral, and nothing is written.
    function test_distrustedCollateralPrice_refusesTheSplit() public {
        _seed();
        mockOraclePrice(mockERC20, PAR, 8);
        _priceRevertsWith(mockCollateralERC20, OracleFacet.OraclePriceDivergence.selector);
        _assertEntryRefused();
    }

    /// @notice The same for the principal leg.
    function test_distrustedPrincipalPrice_refusesTheSplit() public {
        _seed();
        mockOraclePrice(mockCollateralERC20, PAR, 8);
        _priceRevertsWith(mockERC20, OracleFacet.OraclePriceDivergence.selector);
        _assertEntryRefused();
    }

    /// @notice The Pyth cross-check's divergence is distrust too, and the
    ///         refusal carries that read's own error and arguments, so the
    ///         caller can see which check disagreed.
    function test_crossCheckDistrust_refusesTheSplitByItsOwnError() public {
        _seed();
        mockOraclePrice(mockERC20, PAR, 8);
        bytes memory crossCheck = abi.encodeWithSelector(
            OracleFacet.OracleCrossCheckDivergence.selector,
            mockCollateralERC20,
            uint256(2_000_00000000),
            uint256(2_500_00000000),
            uint256(2_500),
            uint256(500)
        );
        vm.mockCallRevert(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockCollateralERC20),
            crossCheck
        );
        _assertEntryRefusedWith(crossCheck);
    }

    /// @notice Where one asset has no source and the other's price is
    ///         distrusted, the refusal names the missing one: that is the one
    ///         waiting alone does not bring back.
    ///         "No price" is only {NoPriceFeed}, the guard's settings naming
    ///         no source (#4003): a stale answer is a distrusted price, below.
    function test_missingPrice_isNamedBeforeADistrustedOne() public {
        _seed();
        _priceRevertsWith(mockERC20, OracleFacet.OraclePriceDivergence.selector);
        _priceRevertsWith(mockCollateralERC20, OracleFacet.NoPriceFeed.selector);
        _assertEntryRefusedWith(_missing(mockCollateralERC20));
    }

    /// @notice A stale answer is a DISTRUSTED price, never "no price"
    ///         (#4003, PRC-040): the split refuses and waits rather than
    ///         handing the lender the whole collateral, raising the stale
    ///         read's own error.
    function test_stalePrice_isDistrusted_refusesTheSplit() public {
        _seed();
        mockOraclePrice(mockERC20, PAR, 8);
        _priceRevertsWith(mockCollateralERC20, OracleFacet.StalePriceData.selector);
        _assertEntryRefusedWith(abi.encodeWithSelector(OracleFacet.StalePriceData.selector));
    }

    /// @dev The Diamond's own `getAssetPrice(asset)` reverts with `selector`,
    ///      so the real status read (`this.getAssetPrice` through the Diamond)
    ///      sees exactly that failure.
    function _priceRevertsWith(address asset, bytes4 selector) internal {
        vm.mockCallRevert(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, asset),
            abi.encodeWithSelector(selector)
        );
    }

    function _missing(address asset) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(LibFallback.CloseOutPriceMissing.selector, asset);
    }

    /// @dev Drives the producer's steps by hand so the revert can be expected
    ///      on `enterFallback` itself, then checks that the refusal left the
    ///      loan Active with no snapshot.
    function _assertEntryRefused() internal {
        _assertEntryRefusedWith(abi.encodeWithSelector(OracleFacet.OraclePriceDivergence.selector));
    }

    function _assertEntryRefusedWith(bytes memory refusal) internal {
        _ensureCollateralLien(LOAN);
        vm.prank(address(diamond));
        vm.expectRevert(refusal);
        FallbackCustodyFacet(address(diamond)).enterFallback(LOAN);

        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(LOAN).status),
            uint8(LibVaipakam.LoanStatus.Active),
            "the refused entry left the loan Active"
        );
        (uint256 lc, uint256 tc, uint256 bc, , , bool active) =
            ClaimViewFacet(address(diamond)).getFallbackSnapshot(LOAN);
        assertFalse(active, "no fallback snapshot was written");
        assertEq(lc + tc + bc, 0, "and no split was recorded");
    }
}

/// @dev Exposes the pure conversions of {LibFallback} to the fuzzer.
contract LibFallbackRateHarness {
    function priced(address diamond, address collateral, address principal) external view returns (bool ok) {
        (ok,) = LibFallback.tryOracleRate(diamond, collateral, principal);
    }

    function toCollateral(uint256 num, uint256 den, uint256 x, bool up) external pure returns (uint256) {
        return LibFallback.toCollateral(
            LibFallback.Rate({num: num, den: den}), x, up ? Math.Rounding.Ceil : Math.Rounding.Floor
        );
    }

    function toPrincipal(uint256 num, uint256 den, uint256 c) external pure returns (uint256) {
        return LibFallback.toPrincipal(LibFallback.Rate({num: num, den: den}), c);
    }
}

/**
 * @title  LibFallbackRateTest
 * @notice The conversion properties the fallback split and the backstop par
 *         guard rely on (#1281): collateral sized to COVER an amount
 *         (rounded up) is worth at least that amount at the same rate, and
 *         differs from the amount's floored worth by at most one unit.
 */
contract LibFallbackRateTest is Test {
    LibFallbackRateHarness internal h;

    function setUp() public {
        h = new LibFallbackRateHarness();
    }

    function testFuzz_coverIsWorthTheAmount(uint256 num, uint256 den, uint256 amount) public view {
        // Realistic scales: a feed price up to 1e30 times decimal factors up
        // to 1e36, and amounts up to 1e30 units.
        num = bound(num, 1, 1e40);
        den = bound(den, 1, 1e40);
        amount = bound(amount, 0, 1e30);
        uint256 cover = h.toCollateral(num, den, amount, true);
        uint256 worth = h.toCollateral(num, den, amount, false);
        assertGe(h.toPrincipal(num, den, cover), amount, "the cover is worth the amount");
        assertLe(cover - worth, 1, "rounding up adds at most one unit");
    }
}
