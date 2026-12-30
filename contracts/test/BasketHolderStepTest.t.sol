// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {FeeOnTransferERC20Mock} from "./mocks/FeeOnTransferERC20Mock.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {BasketSaleTestHost} from "./BasketSaleTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibPartialSwapPlan} from "../src/libraries/LibPartialSwapPlan.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {LibBasketSale} from "../src/libraries/LibBasketSale.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {BasketSaleFacet} from "../src/facets/BasketSaleFacet.sol";
import {BasketOpenSaleFacet} from "../src/facets/BasketOpenSaleFacet.sol";
import {BasketHolderStepFacet} from "../src/facets/BasketHolderStepFacet.sol";
import {SwapToRepaySettleFacet} from "../src/facets/SwapToRepaySettleFacet.sol";
import {SwapToRepayPartialFacet} from "../src/facets/SwapToRepayPartialFacet.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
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

/// @dev Reads the one minimum rule of a partial repayment.
contract MinPrincipalProbe {
    function least(uint256 principal, uint16 minBps) external returns (uint256) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.loans[1].principal = principal;
        s.assetRiskParams[s.loans[1].principalAsset].minPartialBps = minBps;
        return LibPartialSwapPlan.minPrincipal(s.loans[1]);
    }
}

/// @title BasketHolderStepTest
/// @notice #4537 part C3b — the holder's swap-to-repay on a basket loan, in
///         full and in part: the legs sold in the chain's order, each under
///         the swap-to-repay cap, to need and no further; the full step
///         closing the loan through the one full settlement and returning
///         every unsold leg in kind; the partial step booking by the
///         single-asset partial rule, the loan open and its health not
///         lower; the same gates as the single-asset routes; and every unit
///         of the proceeds stated.
contract BasketHolderStepTest is SetupTest {
    uint256 internal constant LOAN = 1;
    uint256 internal constant ADAPTER_IDX = 1;
    uint256 internal constant PLEDGED_A = 5000 ether;
    uint256 internal constant PLEDGED_B = 5000 ether;

    MockSwapAdapter internal adapter;
    address internal tokB;
    uint256 internal startTs;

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
        bytes4[] memory sel = new bytes4[](1);
        sel[0] = BasketSaleTestHost.convertToBasket.selector;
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

    function _preview(uint256 amount) internal view returns (BasketHolderStepFacet.HolderPreview memory) {
        return BasketHolderStepFacet(address(diamond)).previewSwapToRepayBasket(LOAN, amount);
    }

    function _full(BasketSaleFacet.LegQuotes memory q) internal {
        vm.prank(borrower);
        BasketHolderStepFacet(address(diamond)).swapToRepayBasketFull(LOAN, q, uint64(block.timestamp + 1 hours));
    }

    function _partial(uint256 amount, BasketSaleFacet.LegQuotes memory q) internal {
        vm.prank(borrower);
        BasketHolderStepFacet(address(diamond)).swapToRepayBasketPartial(
            LOAN, amount, q, uint64(block.timestamp + 1 hours)
        );
    }

    function _hf() internal view returns (uint256 hf) {
        (hf,,) = IBasketHealth(address(diamond)).basketHealthFactor(LOAN);
    }

    function _legs() internal view returns (LibVaipakam.BasketLeg[] memory legs) {
        (, legs) = BasketFacet(address(diamond)).getLoanCollateral(LOAN);
    }

    // ─── Full ─────────────────────────────────────────────────────────────

    /// @notice The full step sells the deepest leg only for the whole debt,
    ///         closes the loan through the one full settlement, returns what
    ///         is left of every leg in kind, and states every unit.
    function test_full_closesTheLoan_returnsTheRestInKind() public {
        BasketHolderStepFacet.HolderPreview memory v = _preview(0);
        assertEq(v.refusal.length, 0, "no refusal");
        assertGt(v.need, 1000 ether, "the need is the debt with its interest");

        vm.recordLogs();
        _full(_quotes(v.plan));
        Vm.Log[] memory logs = vm.getRecordedLogs();

        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(LOAN);
        assertEq(uint8(l.status), uint8(LibVaipakam.LoanStatus.Repaid), "loan closed");
        LibVaipakam.BasketLeg[] memory legs = _legs();
        for (uint256 i; i < legs.length; ++i) assertEq(legs[i].amount, 0, "every leg out of the record");

        (uint256 sold, uint256 returned, uint256 settled) = _count(logs);
        assertEq(sold, 1, "one leg covers the debt");
        assertEq(returned, 2, "both legs' rest returned in kind");
        assertEq(settled, 1, "one BasketRepaySettled");
        (uint8 kind, uint256 proceeds, uint256 principal,, uint256 lenderPaid, uint256 treasury, uint256 surplus) =
            _settled(logs);
        assertEq(kind, LibBasketSale.KIND_SWAP_TO_REPAY_FULL, "kind");
        assertEq(principal, 1000 ether, "the whole principal");
        assertGe(proceeds, v.need, "the need was raised");
        assertEq(proceeds, lenderPaid + treasury + surplus, "every unit stated");
    }

    /// @notice Neither step sells while the holder is held, whichever lock
    ///         holds them.
    function test_heldHolder_bothStepsRefused() public {
        BasketSaleFacet.LegQuotes memory full = _quotes(_preview(0).plan);
        BasketSaleFacet.LegQuotes memory part = _quotes(_preview(100 ether).plan);
        bytes memory why = abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrower);
        uint256 open = vm.snapshotState();
        for (uint256 i; i < 2; ++i) {
            LibTestProtection.hold(address(diamond), borrower, i == 1);
            vm.expectRevert(why);
            this.fullExt(full);
            vm.expectRevert(why);
            this.partialExt(100 ether, part);
            vm.revertToState(open);
        }
    }

    function fullExt(BasketSaleFacet.LegQuotes memory q) external {
        _full(q);
    }

    function partialExt(uint256 amount, BasketSaleFacet.LegQuotes memory q) external {
        _partial(amount, q);
    }

    /// @notice The holder's sale takes the sized amount and no more: a quote
    ///         at the top of the accepted range still sells `sell`, and the
    ///         rest stays the borrower's collateral.
    function test_full_quoteAboveTheSize_sellsTheSize() public {
        BasketHolderStepFacet.HolderPreview memory v = _preview(0);
        LibBasketSale.LegPlan memory lp = v.plan.legs[0];
        assertGt(lp.maxSell, lp.sell, "the range has room above the size");
        BasketSaleFacet.LegQuotes memory q = _quotes(v.plan);
        q.quotes[0] = lp.maxSell;
        address vault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(borrower);
        uint256 before = IERC20(lp.asset).balanceOf(vault);
        _full(q);
        assertEq(before - IERC20(lp.asset).balanceOf(vault), lp.sell, "the size left the vault, nothing more");
    }

    /// @notice A quote a little under the size sells that amount when the
    ///         route still clears the whole size's floor.
    function test_full_quoteUnderTheSize_sellsTheQuote() public {
        BasketHolderStepFacet.HolderPreview memory v = _preview(0);
        LibBasketSale.LegPlan memory lp = v.plan.legs[0];
        BasketSaleFacet.LegQuotes memory q = _quotes(v.plan);
        q.quotes[0] = lp.sell - lp.sell / 100;
        address vault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(borrower);
        uint256 before = IERC20(lp.asset).balanceOf(vault);
        _full(q);
        assertEq(before - IERC20(lp.asset).balanceOf(vault), q.quotes[0], "the quoted amount");
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(LOAN).status), uint8(LibVaipakam.LoanStatus.Repaid), "closed"
        );
    }

    /// @notice A collateral token that delivers less than it sends refuses
    ///         the holder's sale by name: nothing is sold on a short arrival.
    function test_full_shortArrival_refused() public {
        BasketHolderStepFacet.HolderPreview memory v = _preview(0);
        address asset = v.plan.legs[0].asset;
        vm.etch(asset, address(new FeeOnTransferERC20Mock("F", "F", 18)).code);
        FeeOnTransferERC20Mock(asset).setFeeBps(100);
        FeeOnTransferERC20Mock(asset).setChargedSender(VaultFactoryFacet(address(diamond)).getUserVaultAddress(borrower));
        BasketSaleFacet.LegQuotes memory q = _quotes(v.plan);
        vm.expectPartialRevert(IVaipakamErrors.TokenDeliveryShort.selector);
        _full(q);
    }

    /// @notice Legs that cannot raise the debt under the cap are refused
    ///         before anything moves, and the preview names it.
    function test_full_legsShort_refused() public {
        _price(mockCollateralERC20, 40 * 1e8);
        _price(tokB, 10 * 1e8);
        BasketHolderStepFacet.HolderPreview memory v = _preview(0);
        assertEq(bytes4(v.refusal), IBasketSaleEvents.BasketHolderSaleShort.selector, "preview names it");
        BasketSaleFacet.LegQuotes memory q = _quotes(v.plan);
        vm.expectPartialRevert(IBasketSaleEvents.BasketHolderSaleShort.selector);
        _full(q);
    }

    /// @notice Only the borrower position's holder runs it.
    function test_full_notTheHolder_refused() public {
        BasketSaleFacet.LegQuotes memory q = _quotes(_preview(0).plan);
        vm.prank(lender);
        vm.expectRevert();
        BasketHolderStepFacet(address(diamond)).swapToRepayBasketFull(LOAN, q, uint64(block.timestamp + 1 hours));
    }

    /// @notice A late transaction is refused as late.
    function test_full_pastDeadline_refused() public {
        BasketSaleFacet.LegQuotes memory q = _quotes(_preview(0).plan);
        vm.prank(borrower);
        vm.expectRevert();
        BasketHolderStepFacet(address(diamond)).swapToRepayBasketFull(LOAN, q, uint64(block.timestamp - 1));
    }

    /// @notice Past the grace period the holder's step is refused by the
    ///         single-asset route's own error.
    function test_full_pastGrace_refused() public {
        _later(200 days);
        BasketSaleFacet.LegQuotes memory q;
        vm.expectRevert(SwapToRepayPartialFacet.RepaymentPastGracePeriod.selector);
        _full(q);
    }

    /// @notice The sale and the settlements are the Diamond's own steps.
    function test_hosts_onlyTheDiamond() public {
        BasketSaleFacet.LegQuotes memory q;
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        BasketOpenSaleFacet(address(diamond)).sellBasketForHolder(LOAN, 1, 500, 4, true, q);
        vm.expectRevert(SwapToRepaySettleFacet.OnlyDiamondInternal.selector);
        SwapToRepaySettleFacet(address(diamond)).settleFullSwapProceeds(LOAN, 1);
        vm.expectRevert(SwapToRepaySettleFacet.OnlyDiamondInternal.selector);
        SwapToRepaySettleFacet(address(diamond)).settleBasketPartialProceeds(LOAN, 1, 0);
    }

    // ─── Partial ──────────────────────────────────────────────────────────

    /// @notice The partial step sells to the stated amount, books it by the
    ///         single-asset partial rule (interest first, then principal),
    ///         leaves the loan open with its health not lower, returns
    ///         nothing in kind, and states every unit.
    function test_partial_repaysPart_loanStaysOpen() public {
        uint256 amount = 300 ether;
        BasketHolderStepFacet.HolderPreview memory v = _preview(amount);
        assertEq(v.refusal.length, 0, "no refusal");
        assertEq(v.need, amount, "the need is the stated amount");
        assertGe(v.hfAfter, v.hfBefore, "health does not fall");
        uint256 hfBefore = _hf();

        vm.recordLogs();
        _partial(amount, _quotes(v.plan));
        Vm.Log[] memory logs = vm.getRecordedLogs();

        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(LOAN);
        assertEq(uint8(l.status), uint8(LibVaipakam.LoanStatus.Active), "loan stays open");
        assertLt(l.principal, 1000 ether, "principal retired");
        assertGe(_hf(), hfBefore, "basket health not lower");
        (uint256 sold, uint256 returned, uint256 settled) = _count(logs);
        assertEq(sold, 1, "one leg sold");
        assertEq(returned, 0, "nothing in kind on an open loan");
        assertEq(settled, 1, "one BasketRepaySettled");
        (uint8 kind, uint256 proceeds, uint256 principal, uint256 interest, uint256 lenderPaid, uint256 treasury, uint256 surplus) =
            _settled(logs);
        assertEq(kind, LibBasketSale.KIND_SWAP_TO_REPAY_PARTIAL, "kind");
        assertEq(1000 ether - principal, l.principal, "the principal stated is the principal retired");
        assertGt(interest, 0, "interest paid first");
        assertGe(proceeds, amount, "the amount was raised");
        assertEq(proceeds, lenderPaid + treasury + surplus, "every unit stated");
    }

    /// @notice Several part repayments in a row never leave the basket's
    ///         health, everything owed counted, lower than it stood.
    function test_partial_inARow_healthNeverLower() public {
        uint256 last = SwapToRepaySettleFacet(address(diamond)).repayHealth(LOAN);
        for (uint256 i; i < 3; ++i) {
            BasketHolderStepFacet.HolderPreview memory v = _preview(50 ether + i);
            assertEq(v.refusal.length, 0, "no refusal");
            _partial(50 ether + i, _quotes(v.plan));
            uint256 health = SwapToRepaySettleFacet(address(diamond)).repayHealth(LOAN);
            assertGe(health, last, "no lower");
            last = health;
        }
    }

    /// @notice A borrower position that changed hands is consolidated to its
    ///         new holder first, every leg through the basket lien host, and
    ///         the holder's step then sells from the holder's own vault (Codex
    ///         #4797 r1).
    function test_partial_afterPositionMoved_consolidatesTheLegs() public {
        address newHolder = makeAddr("basket-new-holder");
        uint256 tokenId = LoanFacet(address(diamond)).getLoanDetails(LOAN).borrowerTokenId;
        LibTestPositionNFT.move(address(diamond), tokenId, newHolder);
        _later(1 days); // the new holder has held the side for the delay
        uint256 amount = 300 ether;
        BasketHolderStepFacet.HolderPreview memory v = _preview(amount);
        assertEq(v.refusal.length, 0, "no refusal");

        vm.recordLogs();
        vm.prank(newHolder);
        BasketHolderStepFacet(address(diamond)).swapToRepayBasketPartial(
            LOAN, amount, _quotes(v.plan), uint64(block.timestamp + 1 hours)
        );
        Vm.Log[] memory logs = vm.getRecordedLogs();

        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(LOAN);
        assertEq(l.borrower, newHolder, "the borrower side is anchored to its holder");
        assertLt(l.principal, 1000 ether, "principal retired");
        bool asked;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length != 0 && logs[i].topics[0] == BasketSaleTestHost.ConsolidationAsked.selector) {
                (uint256 id, address to) = abi.decode(logs[i].data, (uint256, address));
                assertEq(id, LOAN, "consolidation: loan");
                assertEq(to, newHolder, "consolidation: holder");
                asked = true;
            }
        }
        assertTrue(asked, "the legs moved through the basket lien host");
    }

    /// @notice The stated amount is held to the single-asset partial bounds
    ///         before anything moves: the whole principal is the full step's.
    function test_partial_wholePrincipal_refused() public {
        uint256 amount = 1500 ether;
        BasketHolderStepFacet.HolderPreview memory v = _preview(amount);
        assertEq(
            bytes4(v.refusal), SwapToRepayPartialFacet.PartialWouldRetireFullPrincipal.selector, "preview names it"
        );
        BasketSaleFacet.LegQuotes memory q;
        vm.expectRevert(SwapToRepayPartialFacet.PartialWouldRetireFullPrincipal.selector);
        _partial(amount, q);
    }

    /// @notice A leg sold in whole units can deliver more than was asked. When
    ///         the least it delivers retires the whole principal, the preview
    ///         names the settlement's refusal.
    function test_partial_roundedSaleRetiresThePrincipal_refused() public {
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(LOAN);
        loan.principal = 100;
        TestMutatorFacet(address(diamond)).setLoan(LOAN, loan);
        // One unit of leg A is worth 200 units of the lending asset.
        _price(mockCollateralERC20, 200_000 * 1e8);
        BasketHolderStepFacet.HolderPreview memory v = _preview(99);
        assertTrue(v.plan.covered, "the legs cover it");
        assertEq(
            bytes4(v.refusal), SwapToRepayPartialFacet.PartialWouldRetireFullPrincipal.selector, "preview names it"
        );
        vm.expectRevert(SwapToRepayPartialFacet.PartialWouldRetireFullPrincipal.selector);
        _partial(99, _quotes(v.plan));
    }

    /// @notice The least principal a partial retires is the asset's share
    ///         rounded down, at least one unit.
    function test_minPrincipal_roundsDown_atLeastOne() public {
        MinPrincipalProbe probe = new MinPrincipalProbe();
        assertEq(probe.least(101, 1_000), 10, "rounded down");
        assertEq(probe.least(9, 1_000), 1, "at least one unit");
        assertEq(probe.least(1_000, 0), 1, "no minimum set");
    }

    /// @notice What the loan itself refuses is named by the preview and raised
    ///         by the step with the same error: grace over, part payments not
    ///         allowed, a loan no longer Active. Part payments alone concern
    ///         the part step only.
    function test_previewNamesTheLoansOwnRefusal_asTheStepRaisesIt() public {
        LibVaipakam.Loan memory stored = LoanFacet(address(diamond)).getLoanDetails(LOAN);
        assertEq(_preview(100 ether).refusal.length, 0, "clear");

        LibVaipakam.Loan memory l = stored;
        l.allowsPartialRepay = false;
        TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
        _refusedAlike(100 ether, SwapToRepayPartialFacet.PartialRepayNotAllowed.selector);
        assertEq(_preview(0).refusal.length, 0, "the whole debt may still be repaid");

        l.allowsPartialRepay = true;
        l.status = LibVaipakam.LoanStatus.Repaid;
        TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
        _refusedAlike(100 ether, IVaipakamErrors.InvalidLoanStatus.selector);
        _refusedAlike(0, IVaipakamErrors.InvalidLoanStatus.selector);

        l.status = LibVaipakam.LoanStatus.Active;
        TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
        _later(200 days);
        _refusedAlike(100 ether, SwapToRepayPartialFacet.RepaymentPastGracePeriod.selector);
        _refusedAlike(0, SwapToRepayPartialFacet.RepaymentPastGracePeriod.selector);
    }

    /// @dev The preview's refusal for `amount` (0 = the whole debt) is `why`,
    ///      and the step reverts with it.
    function _refusedAlike(uint256 amount, bytes4 why) internal {
        assertEq(_preview(amount).refusal, abi.encodeWithSelector(why), "the preview names it");
        BasketSaleFacet.LegQuotes memory q;
        vm.expectRevert(why);
        if (amount == 0) this.fullExt(q);
        else this.partialExt(amount, q);
    }

    /// @notice An amount below the interest due is refused.
    function test_partial_belowInterest_refused() public {
        BasketSaleFacet.LegQuotes memory q;
        vm.expectRevert(IVaipakamErrors.InsufficientProceeds.selector);
        _partial(1, q);
    }

    /// @notice Near the liquidation line a leg sale at the cap lowers the
    ///         basket's health: the preview names the refusal and the step
    ///         reverts by name, nothing sold.
    function test_partial_legLowersHealth_refused() public {
        _price(mockCollateralERC20, 140 * 1e8);
        _price(tokB, 35 * 1e8);
        BasketHolderStepFacet.HolderPreview memory v = _preview(300 ether);
        assertEq(bytes4(v.refusal), BasketOpenSaleFacet.BasketLegLowersHealth.selector, "preview names it");
        BasketSaleFacet.LegQuotes memory q = _quotes(v.plan);
        vm.expectPartialRevert(BasketOpenSaleFacet.BasketLegLowersHealth.selector);
        _partial(300 ether, q);
    }

    /// @notice A quote outside the plan's range is refused by name.
    function test_partial_quoteOutOfRange_refused() public {
        BasketHolderStepFacet.HolderPreview memory v = _preview(300 ether);
        BasketSaleFacet.LegQuotes memory q = _quotes(v.plan);
        q.quotes[0] = v.plan.legs[0].sell * 2 + 1 ether;
        vm.expectPartialRevert(IBasketSaleEvents.BasketLegQuoteOutOfRange.selector);
        _partial(300 ether, q);
    }

    /// @notice A loan that is not a basket is refused by name.
    function test_notABasket_refused() public {
        vm.expectRevert(abi.encodeWithSelector(BasketHolderStepFacet.NotABasketLoan.selector, uint256(99)));
        BasketHolderStepFacet(address(diamond)).previewSwapToRepayBasket(99, 0);
    }

    // ─── Reads ────────────────────────────────────────────────────────────

    function _count(Vm.Log[] memory logs) internal view returns (uint256 sold, uint256 returned, uint256 settled) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(diamond) || logs[i].topics.length == 0) continue;
            bytes32 t0 = logs[i].topics[0];
            if (t0 == IBasketSaleEvents.BasketLegSold.selector) ++sold;
            if (t0 == IBasketSaleEvents.BasketLegReturned.selector) ++returned;
            if (t0 == IBasketSaleEvents.BasketRepaySettled.selector) ++settled;
        }
    }

    function _settled(Vm.Log[] memory logs)
        internal
        view
        returns (
            uint8 kind,
            uint256 proceeds,
            uint256 principal,
            uint256 interest,
            uint256 lenderPaid,
            uint256 treasury,
            uint256 surplus
        )
    {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(diamond) || logs[i].topics.length == 0) continue;
            if (logs[i].topics[0] != IBasketSaleEvents.BasketRepaySettled.selector) continue;
            assertEq(uint256(logs[i].topics[1]), LOAN, "settled: loan");
            assertEq(address(uint160(uint256(logs[i].topics[2]))), borrower, "settled: holder");
            (kind, proceeds, principal, interest, lenderPaid, treasury, surplus) = abi.decode(
                logs[i].data, (uint8, uint256, uint256, uint256, uint256, uint256, uint256)
            );
        }
    }
}
