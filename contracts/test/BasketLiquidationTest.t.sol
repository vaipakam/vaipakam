// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestListCase} from "./helpers/LibTestListCase.sol";
import {LibTestGuard} from "./helpers/LibTestGuard.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {BasketSaleTestHost} from "./BasketSaleTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibLoanClock} from "../src/libraries/LibLoanClock.sol";
import {LibFallbackGate} from "../src/libraries/LibFallbackGate.sol";
import {LibBasketSale} from "../src/libraries/LibBasketSale.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {BasketSaleFacet} from "../src/facets/BasketSaleFacet.sol";
import {BasketReduceFacet} from "../src/facets/BasketReduceFacet.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {BasketLiquidationFacet} from "../src/facets/BasketLiquidationFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {IBasketHealth} from "../src/interfaces/IBasketHealth.sol";
import {IBasketLienHost} from "../src/interfaces/IBasketLienHost.sol";
import {IBasketSaleEvents} from "../src/interfaces/IBasketSaleEvents.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSwapAdapter} from "./mocks/MockSwapAdapter.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Vm} from "forge-std/Vm.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";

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
        legs[0] = LibVaipakam.BasketLeg(mockCollateralERC20, PLEDGED_A, 0, 0, 0);
        legs[1] = LibVaipakam.BasketLeg(tokB, PLEDGED_B, 0, 0, 0);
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
        bytes4[] memory sel = new bytes4[](4);
        sel[0] = BasketSaleTestHost.convertToBasket.selector;
        sel[1] = BasketSaleTestHost.restampLegs.selector;
        sel[2] = BasketSaleTestHost.unstampLegs.selector;
        sel[3] = BasketSaleTestHost.stubBasketLien.selector;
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
                maxLiqDiscountBps: 10_000,
                dueBy: 0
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
        return BasketReduceFacet(address(diamond)).previewBasketSale(LOAN, kind);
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

    function _set(uint256[] memory q, LibSwap.AdapterCall[][] memory c)
        internal
        pure
        returns (BasketSaleFacet.LegQuotes memory)
    {
        return BasketSaleFacet.LegQuotes({quotes: q, calls: c});
    }

    function _none() internal pure returns (BasketSaleFacet.LegQuotes memory) {
        return _set(new uint256[](0), new LibSwap.AdapterCall[][](0));
    }

    function _liquidate() internal {
        LibBasketSale.Plan memory p = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        vm.prank(keeper);
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(LOAN, _none(), _set(_quotes(p), _calls(p.legs.length)));
    }

    function _status() internal view returns (LibVaipakam.LoanStatus) {
        return LoanFacet(address(diamond)).getLoanDetails(LOAN).status;
    }

    // ─── The health read ──────────────────────────────────────────────────

    /// @dev A basket with no leg stamps cannot be valued, so the health read
    ///      refuses and no basket liquidation runs on a guessed figure.
    function test_healthReadFailsClosed_withoutStamps() public {
        BasketSaleTestHost(address(diamond)).unstampLegs(LOAN);
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketLegsNotStamped.selector, LOAN));
        BasketFacet(address(diamond)).basketHealthFactor(LOAN);

        uint256[] memory q = new uint256[](2);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketLegsNotStamped.selector, LOAN));
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(LOAN, _none(), _set(q, _calls(2)));
    }

    // ─── The form the chain picks ─────────────────────────────────────────

    function test_healthAtOrAboveOne_refused() public {
        _health(1e18);
        uint256[] memory q = new uint256[](2);
        vm.prank(keeper);
        vm.expectRevert(BasketLiquidationFacet.HealthFactorNotLow.selector);
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(LOAN, _none(), _set(q, _calls(2)));
    }

    /// @dev Below the closing line the loan closes by sale: Defaulted, the
    ///      leg records empty, one BasketLiquidated naming the figures.
    function test_belowLine_closes() public {
        _health(0.85e18);
        vm.expectEmit(true, true, false, false, address(diamond));
        emit BasketLiquidationFacet.BasketLiquidated(LOAN, keeper, 0.85e18, 0.9e18, 0, false);
        _liquidate();

        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted));
        (, LibVaipakam.BasketLeg[] memory legs) = BasketFacet(address(diamond)).getLoanCollateral(LOAN);
        assertEq(legs[0].amount, 0);
        assertEq(legs[1].amount, 0);
    }

    /// @dev The closing line is the setting in force, not a constant: with
    ///      the line at 0.80, a health of 0.85 takes the reducing form, which
    ///      asks for one reduce quote per leg.
    function test_belowLine_followsTheSetting() public {
        BasketLiquidationFacet(address(diamond)).setBasketClosingLine(8_000);
        _health(0.85e18); // below 1, above the new 0.80 line
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(BasketSaleFacet.BasketQuoteCount.selector, LOAN, uint256(0), uint256(2)));
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(LOAN, _none(), _none());
    }

    // ─── Refusals ─────────────────────────────────────────────────────────

    function test_notActive_refused() public {
        uint256[] memory q = new uint256[](2);
        vm.prank(keeper);
        vm.expectRevert(BasketLiquidationFacet.InvalidLoan.selector);
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(99, _none(), _set(q, _calls(2)));
    }

    function test_singleAssetLoan_refusedByBasketEntries() public {
        _createLoan(); // loan 2, single asset
        uint256[] memory q = new uint256[](1);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(BasketLiquidationFacet.NotABasketLoan.selector, uint256(2)));
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(2, _none(), _set(q, _calls(1)));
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

    /// @dev The loan past its grace period, under a sanctions list.
    function _overdueUnderList() private returns (MockSanctionsList m) {
        m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        vm.warp(vm.getBlockTimestamp() + 200 days);
        _prices();
    }

    function _defaultAs(address who, bool refused) private {
        LibBasketSale.Plan memory p = _plan(ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault);
        uint256[] memory q = _quotes(p);
        LibSwap.AdapterCall[][] memory c = _calls(p.legs.length);
        vm.prank(who);
        if (refused) vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, who));
        BasketLiquidationFacet(address(diamond)).triggerBasketDefault(LOAN, q, c);
        assertEq(
            uint8(_status()),
            uint8(refused ? LibVaipakam.LoanStatus.Active : LibVaipakam.LoanStatus.Defaulted),
            "open after a refusal, closed after a default"
        );
    }

    /// @dev PLT-066: a flagged sender is refused, a party to the loan or not;
    ///      a clean caller still closes a flagged borrower's loan.
    function test_PLT066_default_flaggedSenderRefused_cleanCallerCloses() public {
        MockSanctionsList m = _overdueUnderList();
        // The flagged borrower's rest is held under the basket lien, which
        // the seeded basket lacks.
        BasketSaleTestHost(address(diamond)).stubBasketLien(LOAN);
        address outsider = makeAddr("flaggedOutsider");
        m.setFlagged(outsider, true);
        _defaultAs(outsider, true);
        m.setFlagged(lender, true);
        _defaultAs(lender, true);
        m.setFlagged(lender, false);
        m.setFlagged(borrower, true);
        _defaultAs(borrower, true);
        _defaultAs(keeper, false);
    }

    /// @dev PLT-065: while the list can't be read the default stays open,
    ///      except to a wallet already confirmed flagged.
    function test_PLT065_default_listUnreadable_onlyConfirmedRefused() public {
        MockSanctionsList m = _overdueUnderList();
        address confirmed = makeAddr("confirmedFlagged");
        m.setFlagged(confirmed, true);
        ProfileFacet(address(diamond)).refreshSanctionsFlag(confirmed);
        m.setRevertOnRead(true);
        _defaultAs(confirmed, true);
        _defaultAs(keeper, false);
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
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(LOAN, _none(), _set(q, c));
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
    // ─── The reducing form (C2b) ──────────────────────────────────────────

    /// @dev Stamp the legs (the basket opening's step) so part A2's one
    ///      valuation reads real figures, then price the lending asset so the
    ///      basket's health is `targetHf`.
    function _realHealth(uint256 targetHf) internal returns (uint256 hf) {
        BasketSaleTestHost(address(diamond)).restampLegs(LOAN);
        (uint256 now_,,) = IBasketHealth(address(diamond)).basketHealthFactor(LOAN);
        _price(mockERC20, (1_000 * 1e8 * now_) / targetHf);
        (hf,,) = IBasketHealth(address(diamond)).basketHealthFactor(LOAN);
    }

    function _reduceQuotes(LibBasketSale.Plan memory p) internal pure returns (BasketSaleFacet.LegQuotes memory) {
        return _set(_quotes(p), _calls(p.legs.length));
    }

    function _legsTotal() internal view returns (uint256 a, uint256 b) {
        (, LibVaipakam.BasketLeg[] memory legs) = BasketFacet(address(diamond)).getLoanCollateral(LOAN);
        return (legs[0].amount, legs[1].amount);
    }

    /// @dev Between the closing line and 1, the reduce sells to the close
    ///      factor's slice, books it once and leaves the loan open with its
    ///      health at or above 1, as the preview said.
    function test_reduce_restoresHealth_loanStaysOpen() public {
        // Lines well under the sale's cost ratio, so selling a leg raises
        // health (at a 90% line a sale at its floor, with its charges, lowers
        // it, and the reduce goes on to close: see the escalation tests).
        ConfigFacet(address(diamond)).setTierLiquidationLtvBps(6_000, 6_500, 7_000);
        ConfigFacet(address(diamond)).setMaxPartialLiquidationCloseFactorBps(5_000);
        uint256 hf = _realHealth(0.95e18);
        assertLt(hf, 1e18);
        assertGe(hf, 0.9e18);
        BasketReduceFacet.ReducePreview memory v = BasketReduceFacet(address(diamond)).previewBasketReduce(LOAN);
        assertFalse(v.escalates, "the preview says the reduce restores the loan");
        assertGe(v.hfAfter, 1e18);
        uint256 principalBefore = LoanFacet(address(diamond)).getLoanDetails(LOAN).principal;
        (uint256 a0, uint256 b0) = _legsTotal();

        vm.expectEmit(true, true, false, false, address(diamond));
        emit BasketLiquidationFacet.BasketReduced(LOAN, keeper, hf, 0, 0, 0);
        vm.prank(keeper);
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(LOAN, _reduceQuotes(v.reduce), _none());

        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active), "the loan stays open");
        assertLt(LoanFacet(address(diamond)).getLoanDetails(LOAN).principal, principalBefore, "principal retired");
        (uint256 a1, uint256 b1) = _legsTotal();
        assertLt(a1 + b1, a0 + b0, "collateral sold");
        (uint256 hfAfter,,) = IBasketHealth(address(diamond)).basketHealthFactor(LOAN);
        assertGe(hfAfter, 1e18, "health restored");
    }

    /// @dev The booked reduce states itself once: BasketReduceSettled names
    ///      the loan and the caller paid the reward, before BasketReduced.
    function test_reduce_emitsBasketReduceSettled() public {
        ConfigFacet(address(diamond)).setTierLiquidationLtvBps(6_000, 6_500, 7_000);
        ConfigFacet(address(diamond)).setMaxPartialLiquidationCloseFactorBps(5_000);
        _realHealth(0.95e18);
        BasketReduceFacet.ReducePreview memory v = BasketReduceFacet(address(diamond)).previewBasketReduce(LOAN);
        assertFalse(v.escalates);

        vm.expectEmit(true, true, false, false, address(diamond));
        emit BasketReduceFacet.BasketReduceSettled(LOAN, 0, 0, 0, 0, 0, 0, 0, 0, 0, keeper);
        vm.prank(keeper);
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(LOAN, _reduceQuotes(v.reduce), _none());
    }

    /// @dev The booking refuses by name when the stored health after it is
    ///      still under 1, whatever the split predicted: here a split that
    ///      repays nothing while claiming a health of 1.1.
    function test_reduceBooking_healthStillLow_refusedByName() public {
        uint256 hf = _realHealth(0.95e18);
        assertLt(hf, 1e18);
        BasketReduceFacet.BookArgs memory a = BasketReduceFacet.BookArgs({
            loanId: LOAN, slice: 0, need: 0, proceeds: 0, interestDue: 0, keeper: keeper
        });
        LibBasketSale.ReduceSplit memory sp = LibBasketSale.ReduceSplit({
            covers: true, repaid: 0, lateFee: 0, bonus: 0, fee: 0, debtAfter: 0, hf: 1.1e18
        });
        vm.prank(address(diamond));
        vm.expectPartialRevert(BasketReduceFacet.BasketReduceHealthMismatch.selector);
        BasketReduceFacet(address(diamond)).bookBasketReduce(a, sp);
    }

    /// @dev A sale of a basket loan that owes nothing on that ground is
    ///      refused by name: no periodic shortfall is due on this loan, and a
    ///      loan that is no longer open owes no liquidation sale.
    function test_sale_notDue_refusedByName() public {
        vm.expectRevert(abi.encodeWithSelector(BasketReduceFacet.BasketSaleNotDue.selector, LOAN));
        BasketReduceFacet(address(diamond)).previewBasketSale(LOAN, ForcedSaleFacet.ForcedSaleKind.PeriodicSettlement);

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(LOAN);
        loan.status = LibVaipakam.LoanStatus.Repaid;
        TestMutatorFacet(address(diamond)).setLoan(LOAN, loan);
        uint256[] memory q = new uint256[](2);
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(BasketSaleFacet.BasketSaleNotDue.selector, LOAN));
        BasketSaleFacet(address(diamond)).sellBasketToNeed(
            LOAN, ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation, q, _calls(2), keeper
        );
    }

    /// @dev Stamping the legs states each leg's tier and liquidation line,
    ///      in leg order, as the stamps record them.
    function test_stamp_emitsBasketLegsStamped() public {
        vm.recordLogs();
        BasketSaleTestHost(address(diamond)).restampLegs(LOAN);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 topic = keccak256("BasketLegsStamped(uint256,uint8[],uint16[])");
        uint256 seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(diamond) || logs[i].topics[0] != topic) continue;
            ++seen;
            assertEq(uint256(logs[i].topics[1]), LOAN);
            (uint8[] memory tiers, uint16[] memory lines) = abi.decode(logs[i].data, (uint8[], uint16[]));
            LibVaipakam.BasketLegStamp[] memory st = BasketFacet(address(diamond)).getBasketLegStamps(LOAN);
            assertEq(tiers.length, 2);
            assertEq(lines.length, 2);
            for (uint256 j; j < 2; ++j) {
                assertEq(tiers[j], st[j].tier);
                assertEq(lines[j], st[j].liquidationLineBps);
            }
        }
        assertEq(seen, 1, "one BasketLegsStamped");
    }

    /// @dev A reduce too small to restore health goes on to close in the same
    ///      call, counting what the reduce raised, with one reward.
    function test_reduce_escalatesToClose_whenHealthStaysBelowOne() public {
        ConfigFacet(address(diamond)).setMaxPartialLiquidationCloseFactorBps(100);
        uint256 hf = _realHealth(0.95e18);
        BasketReduceFacet.ReducePreview memory v = BasketReduceFacet(address(diamond)).previewBasketReduce(LOAN);
        assertTrue(v.escalates, "a 1% slice cannot restore the loan");
        // Each sale raises (just above) its floor, so the close plan the
        // preview read is the one the sale meets.
        adapter.setOutputMultiplierBps(10_000 - v.reduce.legs[0].floorBps + 1);
        uint256[] memory cq = _quotes(v.close);
        for (uint256 k; k < cq.length; ++k) {
            uint256 up = cq[k] + cq[k] / 200;
            cq[k] = up > v.close.legs[k].maxSell ? v.close.legs[k].maxSell : up;
        }

        vm.expectEmit(true, true, false, false, address(diamond));
        emit BasketLiquidationFacet.BasketLiquidated(LOAN, keeper, hf, 0.9e18, 0, true);
        vm.prank(keeper);
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(
            LOAN, _reduceQuotes(v.reduce), _set(cq, _calls(cq.length))
        );
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted), "closed in the same call");
        (uint256 a1, uint256 b1) = _legsTotal();
        assertEq(a1 + b1, 0, "what was left went back in kind");
    }

    /// @dev Between the closing line and 1 the liquidation follows the same
    ///      fallback gate (#3538): a first sale with no route leaves the loan
    ///      open and whole, and only one after the span closes it in kind.
    function test_reduce_noRoute_followsTheFallbackGate() public {
        // The in-kind close marks the lien split and releases it.
        BasketSaleTestHost(address(diamond)).stubBasketLien(LOAN);
        ConfigFacet(address(diamond)).setTierLiquidationLtvBps(6_000, 6_500, 7_000);
        ConfigFacet(address(diamond)).setMaxPartialLiquidationCloseFactorBps(5_000);
        _realHealth(0.95e18);
        vm.mockCallRevert(address(adapter), abi.encodeWithSelector(MockSwapAdapter.execute.selector), "no route");
        (uint256 a0, uint256 b0) = _legsTotal();
        uint256 opens = vm.getBlockTimestamp() + LibFallbackGate.MIN_SPAN;

        BasketSaleFacet.LegQuotes memory rq =
            _reduceQuotes(BasketReduceFacet(address(diamond)).previewBasketReduce(LOAN).reduce);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ForcedSaleFacet.ForcedSaleFallbackDeferred(
            LOAN, uint8(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation), 1, opens, keeper
        );
        vm.prank(keeper);
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(LOAN, rq, _none());
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active), "the loan stays open");
        (uint256 a1, uint256 b1) = _legsTotal();
        assertEq(a1, a0, "leg A whole");
        assertEq(b1, b0, "leg B whole");

        vm.warp(opens);
        _prices();
        _realHealth(0.95e18);
        rq = _reduceQuotes(BasketReduceFacet(address(diamond)).previewBasketReduce(LOAN).reduce);
        vm.prank(keeper);
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(LOAN, rq, _none());
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted), "closed in kind");
    }

    /// @dev An escalation with no close quotes reverts by name; nothing moved.
    function test_reduce_escalation_withoutCloseQuotes_reverts() public {
        ConfigFacet(address(diamond)).setMaxPartialLiquidationCloseFactorBps(100);
        _realHealth(0.95e18);
        BasketReduceFacet.ReducePreview memory v = BasketReduceFacet(address(diamond)).previewBasketReduce(LOAN);
        BasketSaleFacet.LegQuotes memory rq = _reduceQuotes(v.reduce);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(BasketSaleFacet.BasketCloseQuotesMissing.selector, LOAN));
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(LOAN, rq, _none());
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active));
    }

    /// @dev With the default close factor (no cap) the slice is the whole
    ///      debt, which no partial can book, so the reduce goes on to close.
    function test_reduce_defaultCloseFactor_closes() public {
        uint256 hf = _realHealth(0.95e18);
        BasketReduceFacet.ReducePreview memory v = BasketReduceFacet(address(diamond)).previewBasketReduce(LOAN);
        assertTrue(v.escalates, "a whole-debt slice is the close");
        assertEq(v.reduce.legs.length, 0, "no reduce plan at 100%");
        // One quote set, the close's; the reduce set stays empty. Each sale
        // raises just above its floor, so later legs are sized as planned.
        adapter.setOutputMultiplierBps(10_000 - v.close.legs[0].floorBps + 1);
        uint256[] memory cq = _quotes(v.close);
        for (uint256 k; k < cq.length; ++k) {
            uint256 up = cq[k] + cq[k] / 200;
            cq[k] = up > v.close.legs[k].maxSell ? v.close.legs[k].maxSell : up;
        }
        vm.expectEmit(true, true, false, false, address(diamond));
        emit BasketLiquidationFacet.BasketLiquidated(LOAN, keeper, hf, 0.9e18, 0, false);
        vm.prank(keeper);
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(
            LOAN, _none(), _set(cq, _calls(cq.length))
        );
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted), "closed, no open loan owing nothing");
    }

    /// @dev The over-sale guard: once a sold leg brings health to the target
    ///      (1.20 by default), the reduce sells no further leg.
    function test_reduce_stopsAtTargetHealth() public {
        ConfigFacet(address(diamond)).setTierLiquidationLtvBps(6_000, 6_500, 7_000);
        ConfigFacet(address(diamond)).setMaxPartialLiquidationCloseFactorBps(9_999);
        // Two legs of equal value, so the first sold cannot cover the slice
        // and only the guard stops the second.
        _price(mockCollateralERC20, 100 * 1e8);
        _realHealth(0.95e18);
        BasketReduceFacet.ReducePreview memory v = BasketReduceFacet(address(diamond)).previewBasketReduce(LOAN);
        assertFalse(v.escalates);
        assertGe(v.hfAfter, 1.2e18, "stopped at the target");
        assertLt(v.raised, v.reduce.need, "stopped before the whole slice");
        (uint256 a0, uint256 b0) = _legsTotal();
        vm.prank(keeper);
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(LOAN, _reduceQuotes(v.reduce), _none());
        (uint256 a1, uint256 b1) = _legsTotal();
        assertTrue(a1 == a0 || b1 == b0, "one leg left unsold");
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active));
    }

    /// @dev A reduce quote outside the plan's range reverts the whole call by
    ///      name; it never counts as a failed leg.
    function test_reduce_quoteOutOfRange_revertsByName() public {
        ConfigFacet(address(diamond)).setMaxPartialLiquidationCloseFactorBps(5_000);
        _realHealth(0.95e18);
        BasketReduceFacet.ReducePreview memory v = BasketReduceFacet(address(diamond)).previewBasketReduce(LOAN);
        BasketSaleFacet.LegQuotes memory rq = _reduceQuotes(v.reduce);
        LibBasketSale.LegPlan memory lp = v.reduce.legs[0];
        rq.quotes[0] = lp.sell - 1;
        (uint256 a0, uint256 b0) = _legsTotal();
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(
                IBasketSaleEvents.BasketLegQuoteOutOfRange.selector, LOAN, lp.asset, lp.sell - 1, lp.sell, lp.maxSell
            )
        );
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(LOAN, rq, _none());
        (uint256 a1, uint256 b1) = _legsTotal();
        assertEq(a1, a0);
        assertEq(b1, b0);
    }

    /// @dev Past the grace period the loan is defaultable, so the entry
    ///      closes even between the closing line and 1.
    function test_reduceRange_pastGrace_closes() public {
        ConfigFacet(address(diamond)).setMaxPartialLiquidationCloseFactorBps(5_000);
        vm.warp(vm.getBlockTimestamp() + 200 days);
        _prices();
        uint256 hf = _realHealth(0.95e18);
        LibBasketSale.Plan memory p = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        vm.expectEmit(true, true, false, false, address(diamond));
        emit BasketLiquidationFacet.BasketLiquidated(LOAN, keeper, hf, 0.9e18, 0, false);
        vm.prank(keeper);
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(
            LOAN, _none(), _set(_quotes(p), _calls(p.legs.length))
        );
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted));
    }

    // ─── A confirmed flag is remembered ───────────────────────────────────

    /// @notice The basket liquidation refuses a sender confirmed listed while
    ///         the list cannot be read, and closes for any other sender.
    /// @custom:spec PLT-065 functional
    /// @custom:spec PLT-066 functional
    function test_liquidation_senderConfirmedFlagRemembered() public {
        _health(0.85e18);
        LibBasketSale.Plan memory p = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        for (uint8 c; c < LibTestListCase.COUNT; ++c) {
            uint256 snap = vm.snapshotState();
            bool barred = LibTestListCase.put(address(diamond), keeper, LibTestListCase.Case(c));
            if (barred) vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, keeper));
            vm.prank(keeper);
            BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(
                LOAN, _none(), _set(_quotes(p), _calls(p.legs.length))
            );
            assertEq(uint8(_status()), uint8(barred ? LibVaipakam.LoanStatus.Active : LibVaipakam.LoanStatus.Defaulted));
            vm.revertToState(snap);
        }
    }

    /// @notice The closing sale, whoever sent the step: a keeper confirmed
    ///         listed is paid nothing, the loan still closes.
    /// @custom:spec PLT-063 functional
    /// @custom:spec PLT-065 functional
    function test_closingSale_rewardConfirmedFlagRemembered() public {
        LibBasketSale.Plan memory p = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        for (uint8 c; c < LibTestListCase.COUNT; ++c) {
            uint256 snap = vm.snapshotState();
            uint256 before = IERC20(mockERC20).balanceOf(keeper);
            bool barred = LibTestListCase.put(address(diamond), keeper, LibTestListCase.Case(c));
            LibTestGuard.hold(address(diamond)); // the guarded liquidation's stand-in (#3432)
            vm.prank(address(diamond));
            BasketSaleFacet.BasketSaleOutcome memory out = BasketSaleFacet(address(diamond)).sellBasketToNeed(
                LOAN,
                ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation,
                _quotes(p),
                _calls(p.legs.length),
                keeper
            );
            LibTestGuard.release(address(diamond));
            assertGt(out.lenderPaid, 0, "the lender is paid");
            assertEq(out.keeperBonus > 0, !barred, "the reward");
            assertEq(IERC20(mockERC20).balanceOf(keeper) - before, out.keeperBonus, "what reached the keeper");
            vm.revertToState(snap);
        }
    }

    /// @notice The reducing form, whoever sent the step: a keeper confirmed
    ///         listed is paid nothing, the reduce still books.
    /// @custom:spec PLT-063 functional
    /// @custom:spec PLT-065 functional
    function test_reduce_rewardConfirmedFlagRemembered() public {
        ConfigFacet(address(diamond)).setTierLiquidationLtvBps(6_000, 6_500, 7_000);
        ConfigFacet(address(diamond)).setMaxPartialLiquidationCloseFactorBps(5_000);
        uint256 hf = _realHealth(0.95e18);
        BasketReduceFacet.ReducePreview memory v = BasketReduceFacet(address(diamond)).previewBasketReduce(LOAN);
        assertFalse(v.escalates, "fixture: the reduce restores the loan");
        for (uint8 c; c < LibTestListCase.COUNT; ++c) {
            uint256 snap = vm.snapshotState();
            uint256 before = IERC20(mockERC20).balanceOf(keeper);
            bool barred = LibTestListCase.put(address(diamond), keeper, LibTestListCase.Case(c));
            LibTestGuard.hold(address(diamond)); // the guarded liquidation's stand-in (#3432)
            vm.prank(address(diamond));
            (BasketSaleFacet.ReduceOutcome memory r,) = BasketSaleFacet(address(diamond)).reduceBasketOrClose(
                LOAN, hf, _reduceQuotes(v.reduce), _none(), keeper
            );
            LibTestGuard.release(address(diamond));
            assertFalse(r.escalated, "the loan stays open");
            assertGt(r.principalRepaid, 0, "the slice is booked");
            assertEq(r.keeperBonus > 0, !barred, "the reward");
            assertEq(IERC20(mockERC20).balanceOf(keeper) - before, r.keeperBonus, "what reached the keeper");
            vm.revertToState(snap);
        }
    }
}
