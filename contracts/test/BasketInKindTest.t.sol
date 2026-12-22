// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {BasketSaleTestHost} from "./BasketSaleTest.t.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibFallbackGate} from "../src/libraries/LibFallbackGate.sol";
import {ForcedSalePreviewFacet} from "../src/facets/ForcedSalePreviewFacet.sol";
import {LibBasketSale} from "../src/libraries/LibBasketSale.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {BasketSaleFacet} from "../src/facets/BasketSaleFacet.sol";
import {BasketReduceFacet} from "../src/facets/BasketReduceFacet.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {BasketLiquidationFacet} from "../src/facets/BasketLiquidationFacet.sol";
import {BasketInKindFacet} from "../src/facets/BasketInKindFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {IBasketLienHost} from "../src/interfaces/IBasketLienHost.sol";
import {IBasketSaleEvents} from "../src/interfaces/IBasketSaleEvents.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSwapAdapter} from "./mocks/MockSwapAdapter.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Vm} from "forge-std/Vm.sol";

/// @title BasketInKindTest
/// @notice #4537 part C4 — a basket close-out with a leg no route would buy:
///         the close happens in the same call, every sale already made
///         stands, the debt still owed is split leg by leg (each priced once),
///         each leg's treasury share leaves at once, the borrower's rest is
///         released at once, the lender's slices stay recorded under the lien
///         and its one claim moves them all, a slice whose token refuses stays
///         recorded for a later claim, and a distrusted price refuses the
///         whole step by name. Part B's lien host is the C1 stand-in.
contract BasketInKindTest is SetupTest {
    uint256 internal constant LOAN = 1;
    uint256 internal constant ADAPTER_IDX = 1;
    uint256 internal constant PLEDGED_A = 5000 ether;
    uint256 internal constant PLEDGED_B = 5000 ether;

    MockSwapAdapter internal adapter;
    address internal keeper = makeAddr("basket-inkind-keeper");
    address internal tokA;
    address internal tokB;

    function setUp() public {
        setupHelper();
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        adapter = new MockSwapAdapter("basket");
        ERC20Mock(mockERC20).mint(address(adapter), 1_000_000 ether);
        AdminFacet(address(diamond)).addSwapAdapter(address(adapter));
        adapter.setTokenPrice(mockERC20, 1_000 * 1e8);

        tokA = mockCollateralERC20;
        tokB = address(new ERC20Mock("BasketLegB", "BLB", 18));
        _prices(400 * 1e8);

        _createLoan();
        _cutHost();
        ERC20Mock(tokB).mint(borrower, PLEDGED_B);
        vm.startPrank(borrower);
        IERC20(tokB).approve(address(diamond), PLEDGED_B);
        VaultDepositoryFacet(address(diamond)).depositToVault(uint8(LibVaipakam.AssetType.ERC20), tokB, 0, PLEDGED_B);
        vm.stopPrank();

        LibVaipakam.BasketLeg[] memory legs = new LibVaipakam.BasketLeg[](2);
        legs[0] = LibVaipakam.BasketLeg(tokA, PLEDGED_A, 0, 0, 0);
        legs[1] = LibVaipakam.BasketLeg(tokB, PLEDGED_B, 0, 0, 0);
        BasketSaleTestHost(address(diamond)).convertToBasket(LOAN, legs);
        BasketSaleTestHost(address(diamond)).openBasketLien(LOAN);
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    /// @dev Fresh prices: the lending asset, leg A at `priceA`, leg B at 100.
    function _prices(uint256 priceA) internal {
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        _price(tokA, priceA);
        _price(tokB, 100 * 1e8);
    }

    function _price(address token, uint256 price8) internal {
        mockOraclePrice(token, price8, 8);
        adapter.setTokenPrice(token, price8);
    }

    function _cutHost() internal {
        BasketSaleTestHost host = new BasketSaleTestHost();
        // The real basket lien (part B) and its host: the split, the claims
        // and the release run against it.
        bytes4[] memory sel = new bytes4[](5);
        sel[0] = BasketSaleTestHost.convertToBasket.selector;
        sel[1] = BasketSaleTestHost.openBasketLien.selector;
        sel[2] = BasketSaleTestHost.confirmFlag.selector;
        sel[3] = BasketSaleTestHost.setBorrowerSurplus.selector;
        sel[4] = BasketSaleTestHost.recordFailedSale.selector;
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(host), action: IDiamondCut.FacetCutAction.Add, functionSelectors: sel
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

    function _calls(uint256 n) internal pure returns (LibSwap.AdapterCall[][] memory calls) {
        calls = new LibSwap.AdapterCall[][](n);
        for (uint256 k; k < n; ++k) {
            calls[k] = new LibSwap.AdapterCall[](1);
            calls[k][0] = LibSwap.AdapterCall({adapterIdx: ADAPTER_IDX, data: ""});
        }
    }

    /// @dev Every route refuses to buy `token`.
    function _noRouteFor(address token) internal {
        vm.mockCallRevert(
            address(adapter), abi.encodeWithSelector(MockSwapAdapter.execute.selector, token), "no route"
        );
    }

    /// @dev Past grace with the fallback open (an earlier failed sale is old
    ///      enough): the default's plan and quotes at the leg A price given.
    function _pastGrace(uint256 priceA) internal returns (uint256[] memory q) {
        q = _pastGraceNoRecord(priceA);
        BasketSaleTestHost(address(diamond)).recordFailedSale(LOAN, vm.getBlockTimestamp() - LibFallbackGate.MIN_SPAN);
    }

    /// @dev Past grace with no failed sale recorded.
    function _pastGraceNoRecord(uint256 priceA) internal returns (uint256[] memory q) {
        vm.warp(vm.getBlockTimestamp() + 200 days);
        _prices(priceA);
        LibBasketSale.Plan memory p =
            BasketReduceFacet(address(diamond)).previewBasketSale(LOAN, ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault);
        q = new uint256[](p.legs.length);
        for (uint256 k; k < p.legs.length; ++k) q[k] = p.legs[k].sell;
    }

    function _defaultExact(uint256[] memory q) public {
        vm.prank(keeper);
        BasketLiquidationFacet(address(diamond)).triggerBasketDefault(LOAN, q, _calls(q.length));
    }

    /// @dev The default as a keeper sends it: where a later leg's range moved
    ///      with the earlier legs' actual proceeds, take the least amount the
    ///      refusal names.
    function _default(uint256[] memory q) internal {
        for (uint256 attempt; attempt <= q.length; ++attempt) {
            try this._defaultExact(q) {
                return;
            } catch (bytes memory err) {
                if (bytes4(err) != IBasketSaleEvents.BasketLegQuoteOutOfRange.selector) {
                    assembly ("memory-safe") {
                        revert(add(err, 0x20), mload(err))
                    }
                }
                bytes memory a = new bytes(err.length - 4);
                for (uint256 i; i < a.length; ++i) a[i] = err[i + 4];
                (, address asset,, uint256 least,) = abi.decode(a, (uint256, address, uint256, uint256, uint256));
                LibBasketSale.Plan memory p = BasketReduceFacet(address(diamond))
                    .previewBasketSale(LOAN, ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault);
                for (uint256 k; k < p.legs.length; ++k) if (p.legs[k].asset == asset) q[k] = least;
            }
        }
        revert("keeper could not size the default");
    }

    function _vaultOf(address who) internal view returns (address) {
        return VaultFactoryFacet(address(diamond)).getUserVaultAddress(who);
    }

    function _legs() internal view returns (LibVaipakam.BasketLeg[] memory legs) {
        (, legs) = BasketFacet(address(diamond)).getLoanCollateral(LOAN);
    }

    function _preview() internal view returns (BasketInKindFacet.InKindPreview memory) {
        return BasketInKindFacet(address(diamond)).previewBasketInKind(LOAN);
    }

    function _loan() internal view returns (LibVaipakam.Loan memory) {
        return LoanFacet(address(diamond)).getLoanDetails(LOAN);
    }

    function _gate() internal view returns (uint256 fails, uint256 firstFailAt, uint256 opensAt) {
        return ForcedSalePreviewFacet(address(diamond)).getFallbackGate(LOAN);
    }

    /// @dev Nothing left either leg's vault or record, and the loan is open.
    function _assertUntouched(uint256 a0, uint256 b0) internal view {
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Active), "the loan stays open");
        assertEq(_legs()[0].amount, PLEDGED_A, "leg A record");
        assertEq(_legs()[1].amount, PLEDGED_B, "leg B record");
        address bv = _vaultOf(borrower);
        assertEq(IERC20(tokA).balanceOf(bv), a0, "leg A in the vault");
        assertEq(IERC20(tokB).balanceOf(bv), b0, "leg B in the vault");
        assertFalse(BasketInKindFacet(address(diamond)).basketSlicesRecorded(LOAN), "no in-kind split");
    }

    // ─── The fallback gate (#3538) ────────────────────────────────────────

    /// @dev The basket close follows the single-asset fallback gate: a first
    ///      sale with no route changes nothing but the record and says when the
    ///      fallback opens; one before that time still waits; one at it closes
    ///      the loan in kind.
    function test_gate_firstFailedSaleWaits_secondAfterTheSpanCloses() public {
        uint256[] memory q = _pastGraceNoRecord(400 * 1e8);
        _noRouteFor(tokA);
        address bv = _vaultOf(borrower);
        uint256 a0 = IERC20(tokA).balanceOf(bv);
        uint256 b0 = IERC20(tokB).balanceOf(bv);
        uint256 t0 = vm.getBlockTimestamp();
        uint256 opens = t0 + LibFallbackGate.MIN_SPAN;

        vm.expectEmit(true, true, true, true, address(diamond));
        emit ForcedSaleFacet.ForcedSaleFallbackDeferred(
            LOAN, uint8(ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault), 1, opens, keeper
        );
        this._defaultExact(q);
        _assertUntouched(a0, b0);
        (uint256 fails, uint256 firstFailAt, uint256 opensAt) = _gate();
        assertEq(fails, 1);
        assertEq(firstFailAt, t0);
        assertEq(opensAt, opens, "the read says when the fallback opens");

        vm.warp(opens - 1);
        _prices(400 * 1e8);
        _default(q);
        _assertUntouched(a0, b0);
        (fails,, opensAt) = _gate();
        assertEq(fails, 2);
        assertEq(opensAt, opens, "a later failure does not move it");

        vm.warp(opens);
        _prices(400 * 1e8);
        _default(q);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted), "closed in kind");
        assertTrue(BasketInKindFacet(address(diamond)).basketSlicesRecorded(LOAN));
    }

    /// @dev While the fallback is not open, a later leg with no route undoes
    ///      the earlier leg's sale too.
    function test_gate_laterLegWithNoRoute_undoesTheEarlierSale() public {
        uint256[] memory q = _pastGraceNoRecord(200 * 1e8);
        assertGt(q[1], 0, "leg B planned");
        _noRouteFor(tokB);
        address bv = _vaultOf(borrower);
        uint256 a0 = IERC20(tokA).balanceOf(bv);
        uint256 b0 = IERC20(tokB).balanceOf(bv);
        uint256 paid = IERC20(mockERC20).balanceOf(keeper);
        _default(q);
        _assertUntouched(a0, b0);
        assertEq(IERC20(mockERC20).balanceOf(keeper), paid, "no reward");
        (uint256 fails,,) = _gate();
        assertEq(fails, 1);
    }

    /// @dev A working route after a failed one sells the legs as usual.
    function test_gate_workingRouteInBetween_sells() public {
        uint256[] memory q = _pastGraceNoRecord(400 * 1e8);
        _noRouteFor(tokA);
        this._defaultExact(q);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Active));
        vm.clearMockedCalls();
        _prices(400 * 1e8);
        _default(q);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted), "closed by sale");
        assertFalse(BasketInKindFacet(address(diamond)).basketSlicesRecorded(LOAN), "no in-kind split");
    }

    // ─── The close ────────────────────────────────────────────────────────

    /// @dev The first leg finds no route: nothing is sold, the loan closes
    ///      Defaulted in the same call, and each leg splits as the preview
    ///      said: treasury share gone, the borrower's rest free in their vault,
    ///      the lender's slice recorded under the lien.
    function test_firstLegUnsold_closesInKind_splitPerLeg() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        _noRouteFor(tokA);
        BasketInKindFacet.InKindPreview memory pv = _preview();
        assertTrue(pv.covered, "legs cover the lender");
        assertEq(pv.assets[0], tokA);
        assertGt(pv.lenderSlice[0], 0);
        assertGt(pv.treasuryShare[0], 0);

        address bv = _vaultOf(borrower);
        uint256 a0 = IERC20(tokA).balanceOf(bv);
        uint256 b0 = IERC20(tokB).balanceOf(bv);
        uint256 ha0 = VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, tokA, 0);
        uint256 hb0 = VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, tokB, 0);
        vm.recordLogs();
        // The close statement names the failed leg and the dues it split.
        vm.expectEmit(true, true, false, true, address(diamond));
        emit IBasketSaleEvents.BasketInKindSplit(LOAN, tokA, pv.lenderDue, pv.treasuryDue, pv.covered);
        this._defaultExact(q);

        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted), "closed in kind: Defaulted");
        // Codex #4824 r1: the rest released in place is the holder's free,
        // withdrawable balance (the depository holding rises by it).
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, tokA, 0) - ha0,
            pv.borrowerRest[0],
            "leg A rest withdrawable"
        );
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, tokB, 0) - hb0,
            pv.borrowerRest[1],
            "leg B rest withdrawable"
        );
        assertTrue(BasketInKindFacet(address(diamond)).basketSlicesRecorded(LOAN));
        LibVaipakam.BasketLeg[] memory legs = _legs();
        assertEq(legs[0].amount, pv.lenderSlice[0], "leg A record = lender slice");
        assertEq(legs[1].amount, pv.lenderSlice[1], "leg B record = lender slice");
        assertEq(a0 - IERC20(tokA).balanceOf(bv), pv.treasuryShare[0], "only the treasury share left leg A");
        assertEq(b0 - IERC20(tokB).balanceOf(bv), pv.treasuryShare[1], "only the treasury share left leg B");
        for (uint256 i; i < 2; ++i) {
            assertEq(
                pv.lenderSlice[i] + pv.treasuryShare[i] + pv.borrowerRest[i],
                i == 0 ? PLEDGED_A : PLEDGED_B,
                "parts sum to the leg"
            );
        }

        (uint256 unsold, uint256 splits, uint256 shares) = _countInKind(vm.getRecordedLogs());
        assertEq(unsold, 1, "one leg unsold");
        assertEq(splits, 2, "one split statement per leg");
        assertEq(shares, 2, "one treasury share per leg");
    }

    /// @dev The second leg finds no route after the first sold: the first
    ///      sale stands, and the split covers only what is still owed.
    function test_secondLegUnsold_firstSaleStands() public {
        uint256[] memory q = _pastGrace(200 * 1e8); // leg A worth 1,000: the need spans both legs
        assertGt(q[1], 0, "leg B planned");
        _noRouteFor(tokB);
        address bv = _vaultOf(borrower);
        uint256 b0 = IERC20(tokB).balanceOf(bv);
        _default(q);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted));
        LibVaipakam.BasketLeg[] memory legs = _legs();
        assertEq(legs[0].amount, 0, "leg A sold whole");
        assertLt(legs[1].amount, PLEDGED_B / 5, "leg B's slice covers only the rest of the debt");
        assertLe(b0 - IERC20(tokB).balanceOf(bv), PLEDGED_B, "leg B stays with the borrower but its treasury share");
    }

    /// @dev A distrusted price on any leg refuses the whole step by name.
    function test_distrustedLegPrice_refusesWholeStep() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        _noRouteFor(tokA);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, tokB),
            abi.encode(OracleFacet.PriceStatus.Divergent, uint256(100 * 1e8), uint8(8))
        );
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(IBasketSaleEvents.BasketLegPriceDistrusted.selector, LOAN, tokB));
        BasketLiquidationFacet(address(diamond)).triggerBasketDefault(LOAN, q, _calls(q.length));
    }

    /// @dev A leg with no price is left to the borrower whole while the
    ///      priced legs cover the lender.
    function test_unpricedLeg_leftToTheBorrower() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        _noRouteFor(tokA);
        _retireFeed(tokB);
        BasketInKindFacet.InKindPreview memory pv = _preview();
        assertFalse(pv.priced[1]);
        assertEq(pv.borrowerRest[1], PLEDGED_B, "unpriced leg to the borrower");
        assertTrue(pv.covered);
        _default(q);
        assertEq(_legs()[1].amount, 0, "no lender slice of the unpriced leg");
        assertEq(_legs()[0].amount, pv.lenderSlice[0]);
    }

    /// @dev Codex #4861 r1: a leg whose feed is retired (the strict price
    ///      read reverts) is ordered last and never sold. While the priced
    ///      leg covers the need, the default runs and the unpriced leg goes
    ///      back to the borrower whole, free in their vault.
    function test_retiredFeed_pricedLegCovers_unpricedReturned() public {
        vm.warp(vm.getBlockTimestamp() + 200 days);
        _prices(400 * 1e8);
        _retireFeed(tokB);
        uint256[] memory q = _salePlanQuotes(tokB);
        uint256 hb0 = VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, tokB, 0);
        _default(q);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted));
        assertEq(_legs()[1].amount, 0, "unpriced leg released");
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, tokB, 0) - hb0,
            PLEDGED_B,
            "unpriced leg back whole, withdrawable"
        );
        assertFalse(BasketInKindFacet(address(diamond)).basketSlicesRecorded(LOAN), "no in-kind split");
    }

    /// @dev Codex #4861 r1: when the priced leg sold whole still leaves debt,
    ///      the sale stops at the leg with no price and the loan goes to the
    ///      in-kind close-out over it, in the same call, naming that leg. No
    ///      failed sale is recorded first: a leg with no price has no sale to
    ///      try, so it is outside the fallback gate.
    function test_retiredFeed_needLeft_inKindOverUnpricedLeg() public {
        vm.warp(vm.getBlockTimestamp() + 200 days);
        _prices(200 * 1e8);
        _retireFeed(tokB);
        uint256[] memory q = _salePlanQuotes(tokB);
        vm.recordLogs();
        _default(q);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted));
        assertEq(_legs()[0].amount, 0, "priced leg sold whole");
        assertGt(_legs()[1].amount, 0, "the lender's slice of the unpriced leg kept under the lien");
        assertTrue(BasketInKindFacet(address(diamond)).basketSlicesRecorded(LOAN));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool split;
        for (uint256 i; i < logs.length; ++i) {
            if (
                logs[i].topics[0] == IBasketSaleEvents.BasketInKindSplit.selector
                    && address(uint160(uint256(logs[i].topics[2]))) == tokB
            ) split = true;
        }
        assertTrue(split, "the split names the unpriced leg");
    }

    /// @dev Mark `token`'s feed retired: no price status, strict read reverts.
    function _retireFeed(address token) internal {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, token),
            abi.encode(OracleFacet.PriceStatus.Unavailable, uint256(0), uint8(0))
        );
        vm.mockCallRevert(
            address(diamond), abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, token), "feed retired"
        );
    }

    /// @dev The default's plan quotes, checking `unpricedAsset` is planned
    ///      last with no sale.
    function _salePlanQuotes(address unpricedAsset) internal view returns (uint256[] memory q) {
        LibBasketSale.Plan memory p =
            BasketReduceFacet(address(diamond)).previewBasketSale(LOAN, ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault);
        LibBasketSale.LegPlan memory last = p.legs[p.legs.length - 1];
        assertEq(last.asset, unpricedAsset, "unpriced leg last");
        assertTrue(last.unpriced, "planned with no price");
        assertEq(last.sell, 0, "never sold");
        q = new uint256[](p.legs.length);
        for (uint256 k; k < p.legs.length; ++k) q[k] = p.legs[k].sell;
    }

    /// @dev Codex #4824 r2/r4: a flagged borrower does not stop the close-out.
    ///      Its rest of each leg is held in the leg record, under the lien;
    ///      the lender's claim moves only the slices and does not settle the
    ///      loan; the borrower position holder's ordinary claim collects the
    ///      rest once the flag clears, as free balance, and settles.
    function test_flaggedBorrower_restHeld_closeRuns_claimAfterClear() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        _noRouteFor(tokA);
        BasketInKindFacet.InKindPreview memory pv = _preview();
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(borrower, true);

        vm.expectEmit(true, true, true, true, address(diamond));
        emit IBasketSaleEvents.BasketRestHeld(LOAN, tokA, pv.borrowerRest[0], borrower);
        this._defaultExact(q);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted), "the close-out ran");
        (, uint256[] memory held) = BasketInKindFacet(address(diamond)).getBasketRestHeld(LOAN);
        LibVaipakam.BasketLeg[] memory legs = _legs();
        for (uint256 i; i < 2; ++i) {
            assertEq(held[i], pv.borrowerRest[i], "rest held");
            assertEq(legs[i].amount, pv.lenderSlice[i] + pv.borrowerRest[i], "slice + held rest recorded");
        }

        // The lender's claim moves the slices only.
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN);
        address lv = _vaultOf(lender);
        assertEq(IERC20(tokA).balanceOf(lv), pv.lenderSlice[0], "leg A slice only");
        assertEq(IERC20(tokB).balanceOf(lv), pv.lenderSlice[1], "leg B slice only");
        assertEq(_legs()[0].amount, pv.borrowerRest[0], "held rest stays recorded");
        // Codex #4824 r4: the held rest keeps the borrower side open, so the
        // lender's claim does not settle the loan over it.
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted), "not settled over a held rest");

        // Flagged: the borrower claim is refused.
        vm.prank(borrower);
        vm.expectRevert();
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN);

        // Cleared: the borrower claim releases the rest as the holder's free,
        // withdrawable balance, then settles the loan.
        m.setFlagged(borrower, false);
        uint256 ha0 = VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, tokA, 0);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit IBasketSaleEvents.BasketRestReleased(LOAN, tokA, pv.borrowerRest[0], pv.borrowerRest[0], borrower);
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Settled), "settled once the rest is out");
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, tokA, 0) - ha0,
            pv.borrowerRest[0],
            "leg A rest withdrawable"
        );
        assertEq(_legs()[0].amount + _legs()[1].amount, 0, "nothing left recorded");
    }

    /// @dev Codex #4824 r3: a borrower claim that pays a surplus retires the
    ///      borrower token, so it releases the held rest first; nothing is
    ///      stranded behind a retired token.
    function test_borrowerClaim_releasesHeldRest_beforeRetiring() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        _noRouteFor(tokA);
        BasketInKindFacet.InKindPreview memory pv = _preview();
        // A free extra in the borrower's vault for the surplus row to pay.
        ERC20Mock(tokB).mint(borrower, 1 ether);
        vm.startPrank(borrower);
        IERC20(tokB).approve(address(diamond), 1 ether);
        VaultDepositoryFacet(address(diamond)).depositToVault(uint8(LibVaipakam.AssetType.ERC20), tokB, 0, 1 ether);
        vm.stopPrank();
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(borrower, true);
        _default(q);
        BasketSaleTestHost(address(diamond)).setBorrowerSurplus(LOAN, tokB, 1 ether);

        m.setFlagged(borrower, false);
        uint256 ha0 = VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, tokA, 0);
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN);
        (, uint256[] memory held) = BasketInKindFacet(address(diamond)).getBasketRestHeld(LOAN);
        assertEq(held[0] + held[1], 0, "the claim released every held rest");
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, tokA, 0) - ha0,
            pv.borrowerRest[0],
            "leg A rest withdrawable"
        );
    }

    /// @dev Codex #4824 r3: a lender confirmed flagged after the close-out
    ///      cannot collect a kept slice during a sanctions-read outage: the
    ///      slice claim stamps the claimant first, so the fail-closed screen
    ///      holds it.
    function test_sliceClaim_confirmedFlaggedLender_heldDuringOutage() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        _noRouteFor(tokA);
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        _default(q);
        vm.mockCallRevert(tokA, abi.encodeWithSelector(IERC20.transfer.selector), "paused token");
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN);
        vm.clearMockedCalls();
        _prices(400 * 1e8);
        assertTrue(BasketInKindFacet(address(diamond)).basketSlicesRecorded(LOAN), "a slice kept");

        BasketSaleTestHost(address(diamond)).confirmFlag(lender);
        m.setRevertOnRead(true);
        vm.prank(lender);
        vm.expectRevert();
        BasketInKindFacet(address(diamond)).claimBasketSlices(LOAN);
    }

    /// @dev #4844: when every leg sells to need, the remainder returns by the
    ///      same release rule as the in-kind split, so a flagged borrower
    ///      position holder's rest is held and the close-out still runs; the
    ///      borrower claim pays it once the flag clears.
    function test_allLegsSold_flaggedHolder_restHeld_closeRuns() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(borrower, true);
        _default(q);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted), "the close-out ran");
        (, uint256[] memory held) = BasketInKindFacet(address(diamond)).getBasketRestHeld(LOAN);
        LibVaipakam.BasketLeg[] memory legs = _legs();
        uint256 total;
        for (uint256 i; i < legs.length; ++i) {
            assertEq(held[i], legs[i].amount, "the whole remainder is held, under the lien");
            total += held[i];
        }
        assertGt(total, 0, "something is held");
        assertFalse(BasketInKindFacet(address(diamond)).basketSlicesRecorded(LOAN), "no lender slice");

        m.setFlagged(borrower, false);
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN);
        (, held) = BasketInKindFacet(address(diamond)).getBasketRestHeld(LOAN);
        assertEq(held[0] + held[1], 0, "the borrower claim released it");
        assertEq(_legs()[0].amount + _legs()[1].amount, 0, "nothing left recorded");
    }

    /// @dev Only the borrower position holder claims a held rest.
    function test_restClaim_onlyBorrowerHolder() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        _noRouteFor(tokA);
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(borrower, true);
        _default(q);
        m.setFlagged(borrower, false);
        vm.prank(lender);
        vm.expectRevert();
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN);
        (, uint256[] memory held) = BasketInKindFacet(address(diamond)).getBasketRestHeld(LOAN);
        assertGt(held[0] + held[1], 0, "still held");
    }

    // ─── The lender's claim ───────────────────────────────────────────────

    /// @dev One lender claim moves every slice to the lender's vault, and the
    ///      lender token goes with the last slice.
    function test_lenderClaim_movesEverySlice() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        _noRouteFor(tokA);
        _default(q);
        LibVaipakam.BasketLeg[] memory legs = _legs();

        vm.expectEmit(true, true, true, true, address(diamond));
        emit IBasketSaleEvents.BasketSliceHandedOver(LOAN, tokA, legs[0].amount, legs[0].amount, lender);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN);

        address lv = _vaultOf(lender);
        assertEq(IERC20(tokA).balanceOf(lv), legs[0].amount, "leg A slice arrived");
        assertEq(IERC20(tokB).balanceOf(lv), legs[1].amount, "leg B slice arrived");
        assertFalse(BasketInKindFacet(address(diamond)).basketSlicesRecorded(LOAN));
        assertEq(_legs()[0].amount + _legs()[1].amount, 0, "nothing left recorded");
        // Nothing left: the slice claim refuses by name.
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(IBasketSaleEvents.BasketSlicesNone.selector, LOAN));
        BasketInKindFacet(address(diamond)).claimBasketSlices(LOAN);
    }

    /// @dev A slice whose token refuses stays recorded with the lender token;
    ///      a later slice claim moves it and retires the token.
    function test_refusedSlice_staysRecorded_laterClaimMovesIt() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        _noRouteFor(tokA);
        _default(q);
        LibVaipakam.BasketLeg[] memory legs = _legs();

        vm.mockCallRevert(tokA, abi.encodeWithSelector(IERC20.transfer.selector), "paused token");
        vm.expectEmit(true, true, false, true, address(diamond));
        emit IBasketSaleEvents.BasketSliceKept(LOAN, tokA, legs[0].amount);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN);
        address lv = _vaultOf(lender);
        assertEq(IERC20(tokB).balanceOf(lv), legs[1].amount, "leg B moved");
        // Codex #4861 r1: the lender side is not done while a slice is
        // recorded, so the loan does not read Settled.
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted), "not settled over a slice");
        // The token still refuses: a slice claim that moves nothing refuses
        // by name, and the slice stays recorded.
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(IBasketSaleEvents.BasketSlicesRefused.selector, LOAN));
        BasketInKindFacet(address(diamond)).claimBasketSlices(LOAN);
        assertEq(_legs()[0].amount, legs[0].amount, "leg A slice still recorded");
        assertTrue(BasketInKindFacet(address(diamond)).basketSlicesRecorded(LOAN));
        // The lender token is kept: the later claim below is asked by it (a
        // retired token reads as gone to every holder check).

        vm.clearMockedCalls();
        _prices(400 * 1e8);
        vm.prank(lender);
        BasketInKindFacet(address(diamond)).claimBasketSlices(LOAN);
        assertEq(IERC20(tokA).balanceOf(lv), legs[0].amount, "leg A slice arrived later");
        assertFalse(BasketInKindFacet(address(diamond)).basketSlicesRecorded(LOAN));
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Settled), "the last slice settles the loan");
        // Nothing left: the slice claim refuses by name.
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(IBasketSaleEvents.BasketSlicesNone.selector, LOAN));
        BasketInKindFacet(address(diamond)).claimBasketSlices(LOAN);
    }

    /// @dev Only the lender token's holder may claim the slices.
    function test_sliceClaim_onlyLenderHolder() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        _noRouteFor(tokA);
        _default(q);
        vm.prank(borrower);
        vm.expectRevert();
        BasketInKindFacet(address(diamond)).claimBasketSlices(LOAN);
    }

    /// @dev Nothing recorded: the slice claim refuses by name.
    function test_sliceClaim_nothingRecorded_refused() public {
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(IBasketSaleEvents.BasketSlicesNone.selector, LOAN));
        BasketInKindFacet(address(diamond)).claimBasketSlices(LOAN);
    }

    /// @dev The split steps are Diamond-only.
    function test_hostsAreDiamondOnly() public {
        vm.expectRevert();
        BasketInKindFacet(address(diamond)).settleBasketRest(LOAN, 0, 0, tokA);
        vm.expectRevert();
        BasketInKindFacet(address(diamond)).handOverLenderSlices(LOAN);
        vm.expectRevert();
        BasketInKindFacet(address(diamond)).moveLenderSlice(LOAN, 0, 1);
        vm.expectRevert();
        BasketInKindFacet(address(diamond)).returnUnsoldLeg(LOAN, 0, 1, 1);
    }

    function _countInKind(Vm.Log[] memory logs) internal pure returns (uint256 unsold, uint256 splits, uint256 shares) {
        for (uint256 i; i < logs.length; ++i) {
            bytes32 t = logs[i].topics[0];
            if (t == IBasketSaleEvents.BasketLegUnsold.selector) ++unsold;
            else if (t == IBasketSaleEvents.BasketLegSplit.selector) ++splits;
            else if (t == IBasketSaleEvents.BasketTreasuryShareTaken.selector) ++shares;
        }
    }
}
