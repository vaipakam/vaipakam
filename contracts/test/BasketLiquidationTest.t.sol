// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {BasketSaleTestHost} from "./BasketSaleTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibLoanClock} from "../src/libraries/LibLoanClock.sol";
import {LibBasketSale} from "../src/libraries/LibBasketSale.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {BasketSaleFacet} from "../src/facets/BasketSaleFacet.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {BasketLiquidationFacet} from "../src/facets/BasketLiquidationFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {IBasketHealth} from "../src/interfaces/IBasketHealth.sol";
import {IBasketLienHost} from "../src/interfaces/IBasketLienHost.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSwapAdapter} from "./mocks/MockSwapAdapter.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title BasketLiquidationTest
/// @notice #4537 part C2 — the basket close-out entries: the one liquidation
///         entry picks the form from the basket health factor (refused at or
///         above 1, closing below the closing line, the reducing form not
///         carried yet between the two), the default after grace, the
///         closing-line setting and its bounds, the fail-closed health read
///         until part A2 fills it, and the single-asset entries refusing a
///         basket by name. Part A2's health read is mocked where a test needs
///         a figure; part B's lien host is the C1 stand-in.
contract BasketLiquidationTest is SetupTest {
    uint256 internal constant LOAN = 1;
    uint256 internal constant ADAPTER_IDX = 1;
    uint256 internal constant PLEDGED_A = 5000 ether;
    uint256 internal constant PLEDGED_B = 5000 ether;

    MockSwapAdapter internal adapter;
    address internal keeper = makeAddr("basket-liq-keeper");
    address internal tokB;

    function setUp() public {
        setupHelper();
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        adapter = new MockSwapAdapter("basket");
        ERC20Mock(mockERC20).mint(address(adapter), 1_000_000 ether);
        AdminFacet(address(diamond)).addSwapAdapter(address(adapter));
        adapter.setTokenPrice(mockERC20, 1_000 * 1e8);

        tokB = address(new ERC20Mock("BasketLegB", "BLB", 18));
        _prices();

        _createLoan();
        _cutHost();
        ERC20Mock(tokB).mint(borrower, PLEDGED_B);
        vm.startPrank(borrower);
        IERC20(tokB).approve(address(diamond), PLEDGED_B);
        VaultDepositoryFacet(address(diamond)).depositToVault(uint8(LibVaipakam.AssetType.ERC20), tokB, 0, PLEDGED_B);
        vm.stopPrank();

        LibVaipakam.BasketLeg[] memory legs = new LibVaipakam.BasketLeg[](2);
        legs[0] = LibVaipakam.BasketLeg(mockCollateralERC20, PLEDGED_A, 0, 0);
        legs[1] = LibVaipakam.BasketLeg(tokB, PLEDGED_B, 0, 0);
        BasketSaleTestHost(address(diamond)).convertToBasket(LOAN, legs);
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    /// @dev Fresh prices for the lending asset and both legs (after a warp).
    function _prices() internal {
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        _price(mockCollateralERC20, 400 * 1e8);
        _price(tokB, 100 * 1e8);
    }

    function _price(address token, uint256 price8) internal {
        mockOraclePrice(token, price8, 8);
        adapter.setTokenPrice(token, price8);
    }

    function _cutHost() internal {
        BasketSaleTestHost host = new BasketSaleTestHost();
        bytes4[] memory sel = new bytes4[](3);
        sel[0] = BasketSaleTestHost.convertToBasket.selector;
        sel[1] = IBasketLienHost.decrementBasketLegLien.selector;
        sel[2] = IBasketLienHost.returnBasketLegsInKind.selector;
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(host), action: IDiamondCut.FacetCutAction.Add, functionSelectors: sel
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
    }

    function _createLoan() internal {
        vm.prank(lender);
        uint256 offerId = OfferCreateFacet(address(diamond)).createOffer(
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: 1000 ether,
                interestRateBps: 500,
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
                interestRateBpsMax: 500,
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
                maxLiqDiscountBps: 10_000
            }),
            type(uint64).max
        );
        _signAndAcceptOffer(borrower, borrowerPk, offerId);
    }

    /// @dev Part A2's read, mocked to `hf` (1e18).
    function _health(uint256 hf) internal {
        vm.mockCall(
            address(diamond),
            abi.encodeCall(IBasketHealth.basketHealthFactor, (LOAN)),
            abi.encode(hf, uint256(0), uint256(0))
        );
    }

    function _plan(ForcedSaleFacet.ForcedSaleKind kind) internal view returns (LibBasketSale.Plan memory) {
        return BasketSaleFacet(address(diamond)).previewBasketSale(LOAN, kind);
    }

    function _quotes(LibBasketSale.Plan memory p) internal pure returns (uint256[] memory q) {
        q = new uint256[](p.legs.length);
        for (uint256 k; k < p.legs.length; ++k) q[k] = p.legs[k].sell;
    }

    function _calls(uint256 n) internal pure returns (LibSwap.AdapterCall[][] memory calls) {
        calls = new LibSwap.AdapterCall[][](n);
        for (uint256 k; k < n; ++k) {
            calls[k] = new LibSwap.AdapterCall[](1);
            calls[k][0] = LibSwap.AdapterCall({adapterIdx: ADAPTER_IDX, data: ""});
        }
    }

    function _liquidate() internal {
        LibBasketSale.Plan memory p = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        vm.prank(keeper);
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(LOAN, _quotes(p), _calls(p.legs.length));
    }

    function _status() internal view returns (LibVaipakam.LoanStatus) {
        return LoanFacet(address(diamond)).getLoanDetails(LOAN).status;
    }

    // ─── The health read ──────────────────────────────────────────────────

    /// @dev The health read is fail-closed: a basket loan its opening did not
    ///      stamp (this suite writes its basket record by hand) cannot be
    ///      valued, so the read refuses and no basket liquidation can run on a
    ///      guessed figure.
    function test_healthReadFailsClosed_unstamped() public {
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketLegsNotStamped.selector, LOAN));
        BasketFacet(address(diamond)).basketHealthFactor(LOAN);

        uint256[] memory q = new uint256[](2);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketLegsNotStamped.selector, LOAN));
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(LOAN, q, _calls(2));
    }

    // ─── The form the chain picks ─────────────────────────────────────────

    function test_healthAtOrAboveOne_refused() public {
        _health(1e18);
        uint256[] memory q = new uint256[](2);
        vm.prank(keeper);
        vm.expectRevert(BasketLiquidationFacet.HealthFactorNotLow.selector);
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(LOAN, q, _calls(2));
    }

    /// @dev Between the closing line (0.90) and 1 the reducing form applies;
    ///      until C2b builds it nothing sells.
    function test_betweenLineAndOne_reduceFormNotCarried() public {
        _health(0.95e18);
        uint256[] memory q = new uint256[](2);
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(
                BasketLiquidationFacet.BasketReduceFormNotCarried.selector, LOAN, uint256(0.95e18), uint256(0.9e18)
            )
        );
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(LOAN, q, _calls(2));
    }

    /// @dev Below the closing line the loan closes by sale: Defaulted, the
    ///      leg records empty, one BasketLiquidated naming the figures.
    function test_belowLine_closes() public {
        _health(0.85e18);
        vm.expectEmit(true, true, false, false, address(diamond));
        emit BasketLiquidationFacet.BasketLiquidated(LOAN, keeper, 0.85e18, 0.9e18, 0);
        _liquidate();

        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted));
        (, LibVaipakam.BasketLeg[] memory legs) = BasketFacet(address(diamond)).getLoanCollateral(LOAN);
        assertEq(legs[0].amount, 0);
        assertEq(legs[1].amount, 0);
    }

    /// @dev The closing line is the setting in force, not a constant.
    function test_belowLine_followsTheSetting() public {
        BasketLiquidationFacet(address(diamond)).setBasketClosingLine(8_000);
        _health(0.85e18); // below 1, above the new 0.80 line
        uint256[] memory q = new uint256[](2);
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(
                BasketLiquidationFacet.BasketReduceFormNotCarried.selector, LOAN, uint256(0.85e18), uint256(0.8e18)
            )
        );
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(LOAN, q, _calls(2));
    }

    // ─── Refusals ─────────────────────────────────────────────────────────

    function test_notActive_refused() public {
        uint256[] memory q = new uint256[](2);
        vm.prank(keeper);
        vm.expectRevert(BasketLiquidationFacet.InvalidLoan.selector);
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(99, q, _calls(2));
    }

    function test_singleAssetLoan_refusedByBasketEntries() public {
        _createLoan(); // loan 2, single asset
        uint256[] memory q = new uint256[](1);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(BasketLiquidationFacet.NotABasketLoan.selector, uint256(2)));
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(2, q, _calls(1));
        vm.warp(vm.getBlockTimestamp() + 200 days);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(BasketLiquidationFacet.NotABasketLoan.selector, uint256(2)));
        BasketLiquidationFacet(address(diamond)).triggerBasketDefault(2, q, _calls(1));
    }

    /// @dev The single-asset entries refuse a basket by name.
    function test_singleAssetEntries_refuseBasket() public {
        LibSwap.AdapterCall[] memory one = new LibSwap.AdapterCall[](1);
        one[0] = LibSwap.AdapterCall({adapterIdx: ADAPTER_IDX, data: ""});
        vm.prank(keeper);
        vm.expectRevert();
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, 1, one);

        vm.warp(vm.getBlockTimestamp() + 200 days);
        _prices();
        vm.prank(keeper);
        vm.expectRevert();
        DefaultedFacet(address(diamond)).triggerDefault(LOAN, 1, one);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active), "nothing closed");
    }

    // ─── The default ──────────────────────────────────────────────────────

    function test_default_beforeGrace_refused() public {
        uint256[] memory q = new uint256[](2);
        vm.prank(keeper);
        vm.expectRevert(BasketLiquidationFacet.NotDefaultedYet.selector);
        BasketLiquidationFacet(address(diamond)).triggerBasketDefault(LOAN, q, _calls(2));
    }

    function test_default_afterGrace_closes() public {
        vm.warp(vm.getBlockTimestamp() + 200 days);
        _prices();
        LibBasketSale.Plan memory p = _plan(ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault);
        vm.expectEmit(true, true, false, false, address(diamond));
        emit BasketLiquidationFacet.BasketDefaulted(LOAN, keeper, 0);
        vm.prank(keeper);
        BasketLiquidationFacet(address(diamond)).triggerBasketDefault(LOAN, _quotes(p), _calls(p.legs.length));
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted));
    }

    /// @dev Codex #4599 r1: a flagged wallet may still close an overdue loan
    ///      (a safety step); the sale pays it no reward.
    function test_default_flaggedCaller_closes_withoutReward() public {
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(keeper, true);
        vm.warp(vm.getBlockTimestamp() + 200 days);
        _prices();
        LibBasketSale.Plan memory p = _plan(ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault);
        uint256 before = IERC20(mockERC20).balanceOf(keeper);
        vm.prank(keeper);
        BasketLiquidationFacet(address(diamond)).triggerBasketDefault(LOAN, _quotes(p), _calls(p.legs.length));
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted), "the overdue loan closed");
        assertEq(IERC20(mockERC20).balanceOf(keeper), before, "a flagged caller is paid no reward");
    }

    /// @dev Codex #4599 r1: with KYC enforcement on, the default checks the
    ///      lender's tier against the loan's value (principal plus every leg),
    ///      as the single-asset default does.
    function test_default_lenderBelowKycTier_refused() public {
        AdminFacet(address(diamond)).setKYCEnforcement(true);
        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier0);
        vm.warp(vm.getBlockTimestamp() + 200 days);
        _prices();
        LibBasketSale.Plan memory p = _plan(ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault);
        uint256[] memory q = _quotes(p);
        LibSwap.AdapterCall[][] memory c = _calls(p.legs.length);
        vm.prank(keeper);
        vm.expectRevert(IVaipakamErrors.KYCRequired.selector);
        BasketLiquidationFacet(address(diamond)).triggerBasketDefault(LOAN, q, c);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active), "nothing closed");
    }

    /// @dev Codex #4599 r1: with KYC enforcement on, the liquidation checks
    ///      the caller's tier against its reward; a refusal undoes the sale.
    function test_liquidation_callerBelowKycTier_refused() public {
        AdminFacet(address(diamond)).setKYCEnforcement(true);
        ProfileFacet(address(diamond)).updateKYCTier(keeper, LibVaipakam.KYCTier.Tier0);
        _health(0.85e18);
        LibBasketSale.Plan memory p = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        uint256[] memory q = _quotes(p);
        LibSwap.AdapterCall[][] memory c = _calls(p.legs.length);
        vm.prank(keeper);
        vm.expectRevert(IVaipakamErrors.KYCRequired.selector);
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(LOAN, q, c);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active), "nothing closed");
    }

    // ─── The closing line ─────────────────────────────────────────────────

    function test_closingLine_defaultIsPoint90() public view {
        assertEq(BasketLiquidationFacet(address(diamond)).basketClosingLine(), 0.9e18);
    }

    function test_closingLine_bounds() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                BasketLiquidationFacet.BasketClosingLineOutOfRange.selector, uint16(7_999), uint16(8_000), uint16(9_500)
            )
        );
        BasketLiquidationFacet(address(diamond)).setBasketClosingLine(7_999);
        vm.expectRevert(
            abi.encodeWithSelector(
                BasketLiquidationFacet.BasketClosingLineOutOfRange.selector, uint16(9_501), uint16(8_000), uint16(9_500)
            )
        );
        BasketLiquidationFacet(address(diamond)).setBasketClosingLine(9_501);

        vm.expectEmit(true, false, false, true, address(diamond));
        emit BasketLiquidationFacet.BasketClosingLineSet(0, 9_500, address(this));
        BasketLiquidationFacet(address(diamond)).setBasketClosingLine(9_500);
        assertEq(BasketLiquidationFacet(address(diamond)).basketClosingLine(), 0.95e18);
    }

    function test_closingLine_adminOnly() public {
        vm.prank(keeper);
        vm.expectRevert();
        BasketLiquidationFacet(address(diamond)).setBasketClosingLine(8_500);
    }
}
