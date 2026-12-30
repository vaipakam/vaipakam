// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestListCase} from "./helpers/LibTestListCase.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestGuard} from "./helpers/LibTestGuard.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {SaleFloorFacet} from "../src/facets/SaleFloorFacet.sol";
import {BasketSaleTestHost} from "./BasketSaleTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibLoanClock} from "../src/libraries/LibLoanClock.sol";
import {LibFallbackGate} from "../src/libraries/LibFallbackGate.sol";
import {LibBasketSale} from "../src/libraries/LibBasketSale.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {ForcedSalePreviewFacet} from "../src/facets/ForcedSalePreviewFacet.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {BasketReduceSaleFacet} from "../src/facets/BasketReduceSaleFacet.sol";
import {BasketSaleFacet} from "../src/facets/BasketSaleFacet.sol";
import {BasketReduceFacet} from "../src/facets/BasketReduceFacet.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {BasketLiquidationFacet} from "../src/facets/BasketLiquidationFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {LoanFiguresFacet} from "../src/facets/LoanFiguresFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {IBasketHealth} from "../src/interfaces/IBasketHealth.sol";
import {IBasketLienHost} from "../src/interfaces/IBasketLienHost.sol";
import {IBasketSaleEvents} from "../src/interfaces/IBasketSaleEvents.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {FeeOnTransferERC20Mock} from "./mocks/FeeOnTransferERC20Mock.sol";
import {MockSwapAdapter} from "./mocks/MockSwapAdapter.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LiquidationFormFacet} from "../src/facets/LiquidationFormFacet.sol";
import {ILiquidationForm} from "../src/interfaces/ILiquidationForm.sol";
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
        bytes4[] memory sel = new bytes4[](5);
        sel[4] = BasketSaleTestHost.setLegAmount.selector;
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
        emit BasketLiquidationFacet.BasketLiquidated(LOAN, keeper, 0.85e18, 0.95e18, 0);
        _liquidate();

        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted));
        (, LibVaipakam.BasketLeg[] memory legs) = BasketFacet(address(diamond)).getLoanCollateral(LOAN);
        assertEq(legs[0].amount, 0);
        assertEq(legs[1].amount, 0);
    }

    /// @dev The closing line is the loan's own: with the setting lowered to
    ///      0.92 after it opened, a health of 0.93 still closes it.
    function test_belowLine_isTheLoansOwnRecord() public {
        LoanFiguresFacet(address(diamond)).setClosingFigures(9_200, 0, 0);
        _health(0.93e18);
        ILiquidationForm.Verdict memory v = _form();
        assertEq(uint8(v.form), uint8(ILiquidationForm.Form.Close));
        assertEq(uint8(v.why), uint8(ILiquidationForm.Why.BelowClosingLine));
        assertEq(v.closingLine, 0.95e18, "as recorded when it opened");
        _liquidate();
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted));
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

    /// @dev A basket default asks the lender position's current holder, as the
    ///      single-asset default does, and the public read agrees with it.
    function test_default_kycFollowsTheLenderPositionsHolder() public {
        address holder = makeAddr("lenderPositionHolder");
        LibTestPositionNFT.move(
            address(diamond), LoanFacet(address(diamond)).getLoanDetails(LOAN).lenderTokenId, holder
        );
        AdminFacet(address(diamond)).setKYCEnforcement(true);
        vm.warp(vm.getBlockTimestamp() + 200 days);
        _prices();
        LibBasketSale.Plan memory p = _plan(ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault);
        uint256[] memory q = _quotes(p);
        LibSwap.AdapterCall[][] memory c = _calls(p.legs.length);

        (bool admitted, bytes memory refusal) = DefaultedFacet(address(diamond)).defaultKycAdmission(LOAN);
        assertFalse(admitted, "read: the holder's tier decides");
        vm.prank(keeper);
        vm.expectRevert(refusal);
        BasketLiquidationFacet(address(diamond)).triggerBasketDefault(LOAN, q, c);

        ProfileFacet(address(diamond)).updateKYCTier(holder, LibVaipakam.KYCTier.Tier2);
        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier0);
        (admitted,) = DefaultedFacet(address(diamond)).defaultKycAdmission(LOAN);
        assertTrue(admitted, "read: the cleared holder is admitted");
        vm.prank(keeper);
        BasketLiquidationFacet(address(diamond)).triggerBasketDefault(LOAN, q, c);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted), "the default agrees with the read");
    }

    /// @dev The value the tiers are compared against counts every leg: the
    ///      part a leg adds decides between two tiers.
    function test_default_kycValueCountsEveryLeg() public {
        AdminFacet(address(diamond)).setKYCEnforcement(true);
        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier1);
        // 1,000 tokens at 1 = 1,000; leg A alone keeps the total under the
        // tier-1 line; leg B takes it over.
        mockOraclePrice(mockERC20, 1 * 1e8, 8);
        mockOraclePrice(mockCollateralERC20, 1e6, 8);
        mockOraclePrice(tokB, 1e6, 8);
        mockOracleLiquidity(tokB, LibVaipakam.LiquidityStatus.Liquid);
        (bool admitted,) = DefaultedFacet(address(diamond)).defaultKycAdmission(LOAN);
        assertTrue(admitted, "under the line with both legs small");
        mockOraclePrice(tokB, 1_000 * 1e8, 8);
        (admitted,) = DefaultedFacet(address(diamond)).defaultKycAdmission(LOAN);
        assertFalse(admitted, "the second leg takes the value over the line");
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

    // ─── The part sale that brings a loan back ───────────────────────────

    /// @dev Stamp the legs (the basket opening's step) so part A2's one
    ///      valuation reads real figures, then price the lending asset, now at
    ///      `lendingPrice8`, so the basket's health is `targetHf`.
    function _realHealth(uint256 targetHf, uint256 lendingPrice8) internal returns (uint256 hf) {
        BasketSaleTestHost(address(diamond)).restampLegs(LOAN);
        (uint256 now_,,) = IBasketHealth(address(diamond)).basketHealthFactor(LOAN);
        _price(mockERC20, (lendingPrice8 * now_) / targetHf);
        (hf,,) = IBasketHealth(address(diamond)).basketHealthFactor(LOAN);
    }

    /// @dev {_realHealth} from the opening prices.
    function _freshHealth(uint256 targetHf) internal returns (uint256) {
        _prices();
        _price(mockERC20, 1_000 * 1e8);
        return _realHealth(targetHf, 1_000 * 1e8);
    }

    function _form() internal view returns (ILiquidationForm.Verdict memory) {
        return ILiquidationForm(address(diamond)).liquidationForm(LOAN);
    }

    /// @dev The preview, which must name a part sale.
    function _partSale() internal view returns (BasketReduceFacet.ReducePreview memory v) {
        v = BasketReduceFacet(address(diamond)).previewBasketReduce(LOAN);
        assertEq(uint8(v.form.form), uint8(ILiquidationForm.Form.BringBack), "fixture: a part sale");
        assertEq(v.close.legs.length, 0, "no plan for the form it does not take");
    }

    function _reduce(BasketSaleFacet.LegQuotes memory rq) internal {
        vm.prank(keeper);
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(LOAN, rq, _none());
    }

    function _reduceQuotes(LibBasketSale.Plan memory p) internal pure returns (BasketSaleFacet.LegQuotes memory) {
        return _set(_quotes(p), _calls(p.legs.length));
    }

    function _legsTotal() internal view returns (uint256 a, uint256 b) {
        (, LibVaipakam.BasketLeg[] memory legs) = BasketFacet(address(diamond)).getLoanCollateral(LOAN);
        return (legs[0].amount, legs[1].amount);
    }

    /// @dev At or above the closing line and below 1, the entry sells what
    ///      brings the loan back to its target and leaves it open, as the
    ///      preview said.
    function test_partSale_bringsTheLoanBack() public {
        uint256 hf = _freshHealth(0.97e18);
        BasketReduceFacet.ReducePreview memory v = _partSale();
        assertGe(v.hfAfter, v.form.target);
        uint256 principalBefore = LoanFacet(address(diamond)).getLoanDetails(LOAN).principal;
        (uint256 a0, uint256 b0) = _legsTotal();

        vm.expectEmit(true, true, false, false, address(diamond));
        emit LiquidationFormFacet.PartSaleSettled(LOAN, keeper, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
        vm.expectEmit(true, true, false, false, address(diamond));
        emit BasketLiquidationFacet.BasketReduced(LOAN, keeper, hf, 0, 0, 0);
        _reduce(_reduceQuotes(v.reduce));

        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active), "the loan stays open");
        assertLt(LoanFacet(address(diamond)).getLoanDetails(LOAN).principal, principalBefore, "principal retired");
        (uint256 a1, uint256 b1) = _legsTotal();
        assertLt(a1 + b1, a0 + b0, "collateral sold");
        (uint256 hfAfter,,) = IBasketHealth(address(diamond)).basketHealthFactor(LOAN);
        assertGe(hfAfter, 1.05e18, "at its target");
    }

    /// @dev The booking refuses by name when the health after it is below the
    ///      target, whatever the sale was sized to: here ten units are booked
    ///      on a loan of a thousand.
    function test_partSaleBooking_belowTarget_refusedByName() public {
        _freshHealth(0.97e18);
        ERC20Mock(mockERC20).mint(address(diamond), 10 ether);
        LibTestGuard.hold(address(diamond));
        vm.prank(address(diamond));
        vm.expectPartialRevert(LiquidationFormFacet.PartSaleBelowTarget.selector);
        LiquidationFormFacet(address(diamond)).bookPartSale(
            LiquidationFormFacet.PartSale({
                loanId: LOAN,
                slice: 10 ether,
                need: 10 ether,
                proceeds: 10 ether,
                rewardBps: 0,
                keeper: keeper,
                sold: 0,
                pledged: 0
            })
        );
    }

    /// @dev Only the Diamond books a part sale.
    function test_partSaleBooking_directCallRefused() public {
        LiquidationFormFacet.PartSale memory p;
        p.loanId = LOAN;
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        LiquidationFormFacet(address(diamond)).bookPartSale(p);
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

    /// @dev A part sale with no route is recorded and nothing moves, however
    ///      long it goes on: the loan never goes to the lender in kind while
    ///      it is at or above its closing line. Once its health falls below
    ///      the line, the failures recorded before count.
    function test_partSale_noRoute_waits_thenCountsBelowTheLine() public {
        // The in-kind close marks the lien split and releases it.
        BasketSaleTestHost(address(diamond)).stubBasketLien(LOAN);
        _freshHealth(0.97e18);
        BasketSaleFacet.LegQuotes memory rq = _reduceQuotes(_partSale().reduce);
        adapter.setShouldRevert(true);
        (uint256 a0, uint256 b0) = _legsTotal();
        for (uint256 i = 1; i <= 2; ++i) {
            vm.expectEmit(true, true, true, true, address(diamond));
            emit ForcedSaleFacet.ForcedSaleFallbackDeferred(
                LOAN, uint8(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation), i, 0, keeper
            );
            _reduce(rq);
            assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active), "the loan stays open");
            (uint256 a1, uint256 b1) = _legsTotal();
            assertEq(a1, a0, "leg A whole");
            assertEq(b1, b0, "leg B whole");
            vm.warp(vm.getBlockTimestamp() + LibFallbackGate.MIN_SPAN);
            _freshHealth(0.97e18);
            rq = _reduceQuotes(_partSale().reduce);
        }

        _freshHealth(0.94e18);
        _liquidate();
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted), "closed in kind");
    }

    /// @dev A sale that is undone and only recorded leaves the loan's parties
    ///      as they were; the one that closes the loan moves them to the
    ///      positions' current holders.
    function test_deferredSale_leavesThePartiesAsTheyWere() public {
        BasketSaleTestHost(address(diamond)).stubBasketLien(LOAN);
        address holder = makeAddr("newLenderHolder");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(holder);
        LibTestPositionNFT.move(
            address(diamond), LoanFacet(address(diamond)).getLoanDetails(LOAN).lenderTokenId, holder
        );
        _health(0.85e18);
        adapter.setShouldRevert(true);
        _liquidate();
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active), "recorded only");
        assertEq(LoanFacet(address(diamond)).getLoanDetails(LOAN).lender, lender, "lender side untouched");

        adapter.setShouldRevert(false);
        _liquidate();
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted), "closed");
        assertEq(LoanFacet(address(diamond)).getLoanDetails(LOAN).lender, holder, "moved with the sale");
    }

    /// @dev A part sale that could leave a very small amount is a close from
    ///      the start, and so is any sale of a loan that owes one already.
    function test_verySmallDebt_closes() public {
        // The same loan at a five-hundredth of its worth: about 2,000 units.
        _price(mockCollateralERC20, 0.8e8);
        _price(tokB, 0.2e8);
        _price(mockERC20, 2 * 1e8);
        _realHealth(0.97e18, 2 * 1e8);
        assertEq(uint8(_form().why), uint8(ILiquidationForm.Why.LeavesVerySmallDebt));

        uint256 snap = vm.snapshotState();
        LoanFiguresFacet(address(diamond)).setClosingFigures(0, 0, 10_000);
        assertEq(uint8(_form().why), uint8(ILiquidationForm.Why.VerySmallDebt));
        vm.revertToState(snap);
        LoanFiguresFacet(address(diamond)).setClosingFigures(0, 0, 100);
        assertEq(uint8(_form().form), uint8(ILiquidationForm.Form.BringBack), "a lower amount: a part sale");
        LoanFiguresFacet(address(diamond)).setClosingFigures(0, 0, 0);

        _liquidate();
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted), "closed, nothing small left open");
    }

    /// @dev A reduce quote outside the plan's range reverts the whole call by
    ///      name; it never counts as a failed leg.
    function test_reduce_quoteOutOfRange_revertsByName() public {
        _freshHealth(0.97e18);
        BasketReduceFacet.ReducePreview memory v = _partSale();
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

    /// @dev A failed partial, then one that works: health is back and the
    ///      failed-sale record ends. Health below 1 again starts a new
    ///      one, so one more failure is only recorded.
    function test_reduceThatRestoresHealth_endsTheFailureRecord() public {
        _freshHealth(0.97e18);
        _failingReduce();
        assertEq(_fails(), 1, "recorded");
        assertFalse(_runNamedForm(0, 10_000), "reduced");
        assertEq(_fails(), 0, "the record ended");

        vm.warp(vm.getBlockTimestamp() + LibFallbackGate.MIN_SPAN);
        _freshHealth(0.97e18);
        _failingReduce();
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active), "one failure is only recorded");
        assertEq(_fails(), 1, "a new record");
    }

    /// @dev The borrower's own part repayment does not end the record.
    function test_partRepayment_keepsTheFailureRecord() public {
        _freshHealth(0.97e18);
        _failingReduce();
        (, uint256 first0,) = ForcedSalePreviewFacet(address(diamond)).getFallbackGate(LOAN);
        ERC20Mock(mockERC20).mint(borrower, 100 ether);
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayPartial(LOAN, 100 ether);
        vm.stopPrank();
        (uint256 fails, uint256 first,) = ForcedSalePreviewFacet(address(diamond)).getFallbackGate(LOAN);
        assertEq(fails, 1, "the record stays");
        assertEq(first, first0);
    }

    function _failingReduce() internal {
        BasketSaleFacet.LegQuotes memory rq = _reduceQuotes(_partSale().reduce);
        adapter.setShouldRevert(true);
        vm.prank(keeper);
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(LOAN, rq, _none());
        adapter.setShouldRevert(false);
    }

    function _fails() internal view returns (uint256 fails) {
        (fails,,) = ForcedSalePreviewFacet(address(diamond)).getFallbackGate(LOAN);
    }

    // ─── The form is decided before anything is sold ──────────────────────

    /// @dev Run the liquidation in the form the preview names, with that
    ///      form's quotes alone. The first asset is quoted at `pick` within
    ///      its range and the route pays `route` of the guarded price. The
    ///      form that ran must be the one named, and a partial's reward stays
    ///      within the largest rate on what it repaid.
    function _runNamedForm(uint256 pick, uint256 route) internal returns (bool closed) {
        BasketReduceFacet.ReducePreview memory v = BasketReduceFacet(address(diamond)).previewBasketReduce(LOAN);
        bool close = v.form.form == ILiquidationForm.Form.Close;
        LibBasketSale.Plan memory p = close ? v.close : v.reduce;
        uint256[] memory q = _quotes(p);
        q[0] = bound(pick, p.legs[0].sell, p.legs[0].maxSell);
        uint256 tighter = 10_000;
        for (uint256 k; k < p.legs.length; ++k) if (p.legs[k].floorBps < tighter) tighter = p.legs[k].floorBps;
        adapter.setOutputMultiplierBps(bound(route, 10_000 - tighter + 1, 10_000));
        BasketSaleFacet.LegQuotes memory set = _set(q, _calls(q.length));
        uint256 k0 = IERC20(mockERC20).balanceOf(keeper);
        vm.recordLogs();
        vm.prank(keeper);
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(
            LOAN, close ? _none() : set, close ? set : _none()
        );
        closed = _status() == LibVaipakam.LoanStatus.Defaulted;
        assertEq(closed, close, "the form the preview named");
        if (closed) return closed;
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active), "the loan stays open");
        (uint256 repaid, uint256 bonus, uint256 hfAfter) = _settled(vm.getRecordedLogs());
        assertGe(hfAfter, v.form.target, "at its target");
        assertEq(IERC20(mockERC20).balanceOf(keeper) - k0, bonus, "the reward as stated");
        assertLe(bonus, (repaid * p.bonusCapBps) / 10_000, "at most the largest rate on the part repaid");
    }

    /// @dev What the one `PartSaleSettled` states: the principal and interest
    ///      repaid, the caller's reward and the health after. Its parts sum to
    ///      what the sale raised.
    function _settled(Vm.Log[] memory logs) internal pure returns (uint256 repaid, uint256 bonus, uint256 hfAfter) {
        uint256 seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length == 0 || logs[i].topics[0] != LiquidationFormFacet.PartSaleSettled.selector) {
                continue;
            }
            uint256[12] memory f = abi.decode(logs[i].data, (uint256[12]));
            repaid = f[3] + f[4];
            bonus = f[10];
            hfAfter = f[11];
            assertEq(repaid + f[5] + f[8] + bonus, f[2], "the parts sum to the proceeds");
            assertEq(f[6] + f[7], repaid + f[5], "the lender's part and the treasury's");
            ++seen;
        }
        assertEq(seen, 1, "one PartSaleSettled");
    }

    /// @dev Over prices, amounts in the range and routes above the floor, the
    ///      form that runs is the one the preview names, and a part sale
    ///      leaves the loan at its target.
    function testFuzz_formIsThePreviews(uint256 hf, uint256 pick, uint256 route) public {
        uint256 got = _freshHealth(bound(hf, 0.94e18, 0.999e18));
        vm.assume(got < 1e18);
        _runNamedForm(pick, route);
    }

    /// @dev A better and a worse route, each above the floor, and the least
    ///      and the most of the range all end in one form.
    function test_sameFormWhateverTheRouteAndTheQuote() public {
        uint256[4] memory healths = [uint256(0.94e18), 0.952e18, 0.97e18, 0.99e18];
        for (uint256 i; i < healths.length; ++i) {
            _freshHealth(healths[i]);
            uint256 start = vm.snapshotState();
            bool form = _runNamedForm(0, 10_000);
            for (uint256 k = 1; k < 4; ++k) {
                vm.revertToState(start);
                assertEq(
                    _runNamedForm(k & 1 == 0 ? 0 : type(uint256).max, k & 2 == 0 ? 10_000 : 0),
                    form,
                    "one form"
                );
            }
            vm.revertToState(start);
        }
    }

    /// @dev Past the due date and inside the grace period the late fee is
    ///      part of the need: the part sale still stands at the least and at
    ///      the most of the range.
    function test_pastDue_partSaleStands() public {
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(LOAN);
        vm.warp(uint256(loan.startTime) + loan.durationDays * 1 days + 1 hours);
        _freshHealth(0.98e18);
        uint256 snap = vm.snapshotState();
        assertFalse(_runNamedForm(0, 0), "open");
        vm.revertToState(snap);
        assertFalse(_runNamedForm(type(uint256).max, 10_000), "open");
    }

    /// @dev With the slippage setting far below the base the reward is taken
    ///      from, every sale pays the most. The form named still is the form
    ///      run.
    function test_slippageBelowTheRewardCap_formIsThePreviews() public {
        SaleFloorFacet(address(diamond)).setSaleFloorConfig(100, 100, 100, 0, 0);
        ConfigFacet(address(diamond)).setMaxLiquidationSlippageBps(100);
        _freshHealth(0.97e18);
        assertFalse(_runNamedForm(type(uint256).max, 10_000), "open");
    }

    /// @dev A part sale whose first asset arrives 40% short now needs the next
    ///      asset too, which the preview's quotes sell none of. The step is
    ///      undone by name and closes nothing: only the decision made before
    ///      the sale closes a loan whole.
    function test_partSaleThatFallsShort_isUndone() public {
        _freshHealth(0.97e18);
        BasketReduceFacet.ReducePreview memory v = _partSale();
        assertEq(v.reduce.legs[0].asset, mockCollateralERC20);
        vm.etch(mockCollateralERC20, address(new FeeOnTransferERC20Mock("Short", "SHT", 18)).code);
        FeeOnTransferERC20Mock(mockCollateralERC20).setChargedSender(
            VaultFactoryFacet(address(diamond)).getUserVaultAddress(borrower)
        );
        FeeOnTransferERC20Mock(mockCollateralERC20).setFeeBps(4_000);
        (uint256 a0, uint256 b0) = _legsTotal();
        BasketSaleFacet.LegQuotes memory rq = _reduceQuotes(v.reduce);
        vm.prank(keeper);
        vm.expectPartialRevert(IBasketSaleEvents.BasketLegQuoteOutOfRange.selector);
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(LOAN, rq, rq);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active));
        (uint256 a1, uint256 b1) = _legsTotal();
        assertEq(a1, a0);
        assertEq(b1, b0);
    }

    /// @dev Past the grace period the loan is defaultable, so the entry
    ///      closes even between the closing line and 1.
    function test_reduceRange_pastGrace_closes() public {
        vm.warp(vm.getBlockTimestamp() + 200 days);
        uint256 hf = _freshHealth(0.97e18);
        LibBasketSale.Plan memory p = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        vm.expectEmit(true, true, false, false, address(diamond));
        emit BasketLiquidationFacet.BasketLiquidated(LOAN, keeper, hf, 0.95e18, 0);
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
        _freshHealth(0.97e18);
        BasketReduceFacet.ReducePreview memory v = _partSale();
        for (uint8 c; c < LibTestListCase.COUNT; ++c) {
            uint256 snap = vm.snapshotState();
            uint256 before = IERC20(mockERC20).balanceOf(keeper);
            bool barred = LibTestListCase.put(address(diamond), keeper, LibTestListCase.Case(c));
            LibTestGuard.hold(address(diamond)); // the guarded liquidation's stand-in (#3432)
            vm.prank(address(diamond));
            (, LiquidationFormFacet.PartSaleOutcome memory r) = BasketReduceSaleFacet(address(diamond)).reduceBasket(
                LOAN, v.form.slice, v.form.target, _reduceQuotes(v.reduce), keeper
            );
            LibTestGuard.release(address(diamond));
            assertGt(r.principalRepaid, 0, "the slice is booked");
            assertEq(r.keeperBonus > 0, !barred, "the reward");
            assertEq(IERC20(mockERC20).balanceOf(keeper) - before, r.keeperBonus, "what reached the keeper");
            vm.revertToState(snap);
        }
    }

    /// @notice Every leg sold already, or its last unit worth nothing: the
    ///         default closes the basket with nothing to plan or sell.
    function test_default_nothingLeftToSell_closes() public {
        BasketSaleTestHost host = BasketSaleTestHost(address(diamond));
        vm.warp(vm.getBlockTimestamp() + 200 days);
        _prices();
        _price(tokB, 5e7);
        for (uint256 left; left < 2; ++left) {
            uint256 snap = vm.snapshotState();
            host.setLegAmount(LOAN, 0, 0);
            host.setLegAmount(LOAN, 1, left);
            LibBasketSale.Plan memory p = _plan(ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault);
            vm.prank(keeper);
            BasketLiquidationFacet(address(diamond)).triggerBasketDefault(
                LOAN, _quotes(p), _calls(p.legs.length)
            );
            assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted), "closed");
            vm.revertToState(snap);
        }
    }

    // ─── Whole legs that are worth nothing ───────────────────────────────

    /// @dev Where one leg's token is: every place a close-out may send it.
    function _spread(address token) private returns (uint256 inPlatform, uint256 total) {
        VaultFactoryFacet f = VaultFactoryFacet(address(diamond));
        inPlatform = IERC20(token).balanceOf(address(diamond));
        total = inPlatform + IERC20(token).balanceOf(f.getOrCreateUserVault(borrower))
            + IERC20(token).balanceOf(f.getOrCreateUserVault(lender)) + IERC20(token).balanceOf(address(adapter))
            + IERC20(token).balanceOf(AdminFacet(address(diamond)).getTreasury())
            + IERC20(token).balanceOf(keeper);
    }

    /// @dev Default the loan at the prices in force: it closes, every token of
    ///      both legs is accounted for, and none stays on the platform.
    function _defaultWorthless() private returns (uint256 raised) {
        BasketSaleTestHost(address(diamond)).stubBasketLien(LOAN);
        (uint256 heldA, uint256 totalA) = _spread(mockCollateralERC20);
        (uint256 heldB, uint256 totalB) = _spread(tokB);
        uint256 owedBefore = IERC20(mockERC20).balanceOf(address(adapter));

        LibBasketSale.Plan memory p = _plan(ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault);
        vm.prank(keeper);
        BasketLiquidationFacet(address(diamond)).triggerBasketDefault(LOAN, _quotes(p), _calls(p.legs.length));

        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted), "closed");
        (uint256 heldA1, uint256 totalA1) = _spread(mockCollateralERC20);
        (uint256 heldB1, uint256 totalB1) = _spread(tokB);
        assertEq(totalA1, totalA, "every token of the first leg is accounted for");
        assertEq(totalB1, totalB, "and of the second");
        assertEq(heldA1, heldA, "none stays on the platform");
        assertEq(heldB1, heldB, "of either");
        raised = owedBefore - IERC20(mockERC20).balanceOf(address(adapter));
    }

    /// @notice One whole leg fell to almost nothing: the default sells it with
    ///         the other, and nothing of either is left in the record.
    function test_default_oneWorthlessLeg_closes() public {
        vm.warp(vm.getBlockTimestamp() + 200 days);
        _prices();
        _price(tokB, 1);
        assertGt(_defaultWorthless(), 0, "the other leg pays");
        (uint256 a, uint256 b) = _legsTotal();
        assertEq(a + b, 0, "the record is empty");
    }

    /// @notice Both whole legs fell to almost nothing: the loan still ends,
    ///         for whatever little they raise.
    function test_default_allLegsAlmostWorthless_closes() public {
        vm.warp(vm.getBlockTimestamp() + 200 days);
        _prices();
        _price(mockCollateralERC20, 1);
        _price(tokB, 1);
        uint256 raised = _defaultWorthless();
        assertLt(raised, 1e12, "next to nothing");
        (uint256 a, uint256 b) = _legsTotal();
        assertEq(a + b, 0, "the record is empty");
    }

    /// @notice Both whole legs are worth less than one unit of what is owed:
    ///         the default sells them for nothing, and the loan still ends.
    function test_default_allLegsWorthNothing_closes() public {
        vm.warp(vm.getBlockTimestamp() + 200 days);
        _prices();
        _price(mockCollateralERC20, 1);
        _price(tokB, 1);
        _price(mockERC20, 1e33);
        assertEq(_defaultWorthless(), 0, "nothing is raised");
        (uint256 a, uint256 b) = _legsTotal();
        assertEq(a + b, 0, "the record is empty");
    }
}
