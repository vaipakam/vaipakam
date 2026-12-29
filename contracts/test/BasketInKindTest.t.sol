// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {MetricsDashboardFacet} from "../src/facets/MetricsDashboardFacet.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {BasketSaleTestHost} from "./BasketSaleTest.t.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibFallbackGate} from "../src/libraries/LibFallbackGate.sol";
import {ForcedSalePreviewFacet} from "../src/facets/ForcedSalePreviewFacet.sol";
import {LibFallback} from "../src/libraries/LibFallback.sol";
import {LibNumeraireValue} from "../src/libraries/LibNumeraireValue.sol";
import {LibBasketSale} from "../src/libraries/LibBasketSale.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ILastSale, ILastSaleTypes} from "../src/interfaces/ILastSale.sol";
import {OutflowLimitViewFacet} from "../src/facets/OutflowLimitViewFacet.sol";
import {LibBuyerPayment} from "../src/libraries/LibBuyerPayment.sol";
import {LibTestOutflowLimit} from "./helpers/LibTestOutflowLimit.sol";
import {LastSaleFacet} from "../src/facets/LastSaleFacet.sol";
import {ILastSale, ILastSaleTypes} from "../src/interfaces/ILastSale.sol";
import {IPriceSilence} from "../src/interfaces/IPriceSilence.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {BasketSaleFacet} from "../src/facets/BasketSaleFacet.sol";
import {BasketReduceFacet} from "../src/facets/BasketReduceFacet.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {BasketLiquidationFacet} from "../src/facets/BasketLiquidationFacet.sol";
import {BasketInKindFacet} from "../src/facets/BasketInKindFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimPartsFacet} from "../src/facets/ClaimPartsFacet.sol";
import {ClaimPart, ClaimPartView, IClaimPartsHost} from "../src/interfaces/IClaimPartsHost.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {RepayPeriodicFacet} from "../src/facets/RepayPeriodicFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {EncumbranceMutateFacet} from "../src/facets/EncumbranceMutateFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {IBasketLienHost} from "../src/interfaces/IBasketLienHost.sol";
import {IBasketSaleEvents} from "../src/interfaces/IBasketSaleEvents.sol";
import {IForcedPullHost} from "../src/interfaces/IForcedPullHost.sol";
import {LibBasketLegSale} from "../src/libraries/LibBasketLegSale.sol";
import {OutflowReason} from "../src/vault/VaultOutflowTypes.sol";
import {ConsolidationFacet} from "../src/facets/ConsolidationFacet.sol";
import {CollateralLienFacet} from "../src/facets/CollateralLienFacet.sol";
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

        singleLoan = vm.snapshotState();
        _toBasket(2);
    }

    /// @dev The state before the loan turned into a basket.
    uint256 internal singleLoan;

    /// @dev Turn the loan into a basket of leg A, leg B and, with `n` 3, leg C
    ///      (as much of it as of leg B, at the same price).
    function _toBasket(uint256 n) internal {
        LibVaipakam.BasketLeg[] memory legs = new LibVaipakam.BasketLeg[](n);
        legs[0] = LibVaipakam.BasketLeg(tokA, PLEDGED_A, 0, 0, 0);
        legs[1] = LibVaipakam.BasketLeg(tokB, PLEDGED_B, 0, 0, 0);
        if (n == 3) legs[2] = LibVaipakam.BasketLeg(tokC, PLEDGED_B, 0, 0, 0);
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

        (uint256 splits, uint256 shares) = _countInKind(vm.getRecordedLogs());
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

    /// @dev A leg with nothing left is read for nothing: its asset's price can
    ///      be in any state and the order of the other leg still answers.
    function test_emptyLeg_priceNeverRead() public {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, tokB),
            abi.encode(OracleFacet.PriceStatus.Divergent, uint256(100 * 1e8), uint8(8))
        );
        uint256[] memory amounts = new uint256[](2);
        amounts[0] = _legs()[0].amount;
        (uint8[] memory ord, uint8[] memory tiers, uint8 unpriced) =
            BasketInKindFacet(address(diamond)).basketSaleOrder(LOAN, amounts);
        assertEq(ord[0], 0, "the leg that holds something first");
        assertEq(tiers[1], 0, "no tier read for the empty leg");
        assertEq(unpriced, 0, "an empty leg is not one without a price");

        amounts[1] = 1;
        vm.expectRevert(abi.encodeWithSelector(IBasketSaleEvents.BasketLegPriceDistrusted.selector, LOAN, tokB));
        BasketInKindFacet(address(diamond)).basketSaleOrder(LOAN, amounts);
    }

    /// @dev The order reads each leg's tier as the sale floor does: under the
    ///      asset's confidence tier.
    function test_order_readsTheEffectiveCloseOutTier() public {
        vm.mockCall(
            address(diamond),
            abi.encodeCall(OracleFacet.getEffectiveCloseOutLiquidityTier, (tokA)),
            abi.encode(uint8(1))
        );
        vm.mockCall(
            address(diamond),
            abi.encodeCall(OracleFacet.getEffectiveCloseOutLiquidityTier, (tokB)),
            abi.encode(uint8(3))
        );
        vm.mockCall(
            address(diamond), abi.encodeCall(OracleFacet.getCloseOutLiquidityTier, (tokA)), abi.encode(uint8(3))
        );
        uint256[] memory amounts = new uint256[](2);
        (amounts[0], amounts[1]) = (_legs()[0].amount, _legs()[1].amount);
        (uint8[] memory ord, uint8[] memory tiers,) =
            BasketInKindFacet(address(diamond)).basketSaleOrder(LOAN, amounts);
        assertEq(ord[0], 1, "the deeper effective tier first");
        assertEq(tiers[0], 1, "stated as read");
    }

    /// @dev #5020: a basket loan opens priced, so its default waits while any
    ///      of its assets, the lending asset included, has no price. The plan,
    ///      the in-kind preview and the default give the same refusal, nothing
    ///      moves, and the same default goes through once the price reads.
    /// @custom:spec PRC-018 functional
    function test_missingPrice_defaultWaits() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        address[3] memory assets = [tokA, tokB, mockERC20];
        for (uint256 i; i < 3; ++i) {
            uint256 snap = vm.snapshotState();
            _noSource(assets[i]);
            _assertWaits(q, abi.encodeWithSelector(LibFallback.CloseOutPriceMissing.selector, assets[i]));
            vm.revertToState(snap);
            _sourceBack(assets[i]);
        }
        _default(q);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted), "goes through once priced");
    }

    /// @dev #5020: the same where a token's `decimals()` can't be read.
    function test_unreadableDecimals_defaultWaits() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        address[3] memory assets = [tokA, tokB, mockERC20];
        for (uint256 i; i < 3; ++i) {
            vm.mockCallRevert(assets[i], abi.encodeWithSignature("decimals()"), "");
            _assertWaits(q, abi.encodeWithSelector(LibNumeraireValue.TokenDecimalsUnreadable.selector, assets[i]));
            vm.mockCall(assets[i], abi.encodeWithSignature("decimals()"), abi.encode(uint8(18)));
        }
        _default(q);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted), "goes through once read");
    }

    // ─── The last sale (#3640) ────────────────────────────────────────────

    /// @notice Leg B's source has ended and leg A covers the debt: no last
    ///         sale. The default sells leg A to need and leg B goes back whole.
    function test_lastSale_pricedLegCovers_endedLegGoesBack() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        _endSource(tokB);
        vm.expectRevert(abi.encodeWithSelector(ILastSaleTypes.LastSaleNotNeeded.selector, LOAN));
        _lastSale().startLastSale(LOAN);
        uint256 b0 = _free(borrower, tokB);
        _default(q);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted));
        assertEq(_free(borrower, tokB) - b0, PLEDGED_B, "the ended leg, whole");
    }

    /// @notice Leg A's source has ended and leg B can't cover: nothing is sold
    ///         before the last sale, and its buyer takes both legs.
    function test_lastSale_wholeBasketIsOneLot() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        _endSource(tokA);
        vm.expectRevert(abi.encodeWithSelector(ILastSaleTypes.LastSaleNotStarted.selector, LOAN));
        this._defaultExact(q);
        _lastSale().startLastSale(LOAN);
        ILastSaleTypes.LastSaleView memory v = ILastSale(address(diamond)).lastSale(LOAN);
        assertEq(uint8(v.phase), uint8(ILastSaleTypes.LastSalePhase.OnSale));
        assertEq(v.lotAssets.length, 2);
        assertEq(v.lotAssets[0], tokA);
        assertEq(v.lots[1], PLEDGED_B);
        vm.expectRevert(abi.encodeWithSelector(ILastSaleTypes.LastSaleRunning.selector, LOAN, v.endsAt));
        this._defaultExact(q);

        vm.warp(v.startedAt + 60 hours);
        v = ILastSale(address(diamond)).lastSale(LOAN);
        address buyer = makeAddr("basketLastSaleBuyer");
        ERC20Mock(mockERC20).mint(buyer, v.priceNow);
        uint256[] memory least = new uint256[](2);
        (least[0], least[1]) = (PLEDGED_A, PLEDGED_B + 1);
        vm.startPrank(buyer);
        IERC20(mockERC20).approve(address(diamond), v.priceNow);
        vm.expectRevert(
            abi.encodeWithSelector(ILastSaleTypes.LastSaleReceivesBelow.selector, tokB, PLEDGED_B, PLEDGED_B + 1)
        );
        _lastSale().buyAtLastSale(LOAN, v.priceNow, least);
        least[1] = PLEDGED_B;
        (uint256 paid, uint256[] memory received) = _lastSale().buyAtLastSale(LOAN, v.priceNow, least);
        vm.stopPrank();
        assertEq(paid, v.priceNow);
        assertEq(received[0], PLEDGED_A);
        assertEq(IERC20(tokA).balanceOf(buyer), PLEDGED_A);
        assertEq(IERC20(tokB).balanceOf(buyer), PLEDGED_B);
        assertEq(IERC20(mockERC20).balanceOf(buyer), 0);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted));
        assertEq(_legs()[0].amount + _legs()[1].amount, 0, "nothing is left to claim in kind");
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN);
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Settled));
    }

    /// @notice One payment buys every asset of the basket, so none of them is
    ///         counted as leaving the platform: each room stays as it was.
    function test_lastSale_onePaymentCoversEveryAsset() public {
        _pastGrace(400 * 1e8);
        _endSource(tokA);
        _lastSale().startLastSale(LOAN);
        ILastSaleTypes.LastSaleView memory v = ILastSale(address(diamond)).lastSale(LOAN);
        LibTestOutflowLimit.set(address(diamond), type(uint128).max, type(uint128).max, 1e18);
        address buyer = makeAddr("lotBuyer");
        deal(mockERC20, buyer, v.priceNow);
        vm.startPrank(buyer);
        IERC20(mockERC20).approve(address(diamond), v.priceNow);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LibBuyerPayment.BuyerPaymentReceived(LOAN, buyer, mockERC20, v.priceNow);
        _lastSale().buyAtLastSale(LOAN, v.priceNow, new uint256[](2));
        vm.stopPrank();
        assertEq(IERC20(tokB).balanceOf(buyer), PLEDGED_B, "fixture: both assets left");
        (, uint256 roomA,,) = OutflowLimitViewFacet(address(diamond)).withdrawRoom(tokA);
        (, uint256 roomB,,) = OutflowLimitViewFacet(address(diamond)).withdrawRoom(tokB);
        assertEq(roomA, 1e18, "the first asset is an exchange");
        assertEq(roomB, 1e18, "and so is the second");
    }

    /// @notice Past its grace the basket is repaid in full only while every
    ///         leg has a price. Once leg A's source has ended it is open in
    ///         part too, before the last sale and while it runs.
    function test_lastSale_repaidWhileItWaits() public {
        _pastGrace(400 * 1e8);
        ERC20Mock(mockERC20).mint(borrower, _loan().principal * 4);
        bytes memory closed = abi.encodeWithSelector(RepayFacet.RepaymentPastGracePeriod.selector);
        assertEq(uint8(ILastSale(address(diamond)).repaymentWindow(LOAN)), uint8(ILastSaleTypes.RepaymentWindow.FullOnly));
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        uint256 quarter = _loan().principal / 4;
        vm.expectRevert(closed);
        RepayFacet(address(diamond)).repayPartial(LOAN, quarter);
        uint256 snap = vm.snapshotState();
        RepayFacet(address(diamond)).repayLoan(LOAN);
        vm.stopPrank();
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Repaid), "in full after the grace");
        vm.revertToState(snap);

        _endSource(tokA);
        assertTrue(ILastSale(address(diamond)).waitsForPrice(LOAN));
        uint256 part = _loan().principal / 4;
        uint256 owed = _loan().principal;
        assertEq(RepayPeriodicFacet(address(diamond)).previewPartialRepay(LOAN, part, address(this)).refusal, "");
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(LOAN, part);
        _lastSale().startLastSale(LOAN);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(LOAN, part);
        assertEq(_loan().principal, owed - 2 * part);
        assertEq(_legs()[0].amount, PLEDGED_A, "a part repayment releases no leg");
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(LOAN);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Repaid));
        vm.expectRevert(IVaipakamErrors.InvalidLoanStatus.selector);
        _lastSale().buyAtLastSale(LOAN, type(uint256).max, new uint256[](2));
    }

    /// @notice Nobody bought and leg B has a working route: it is sold for
    ///         money, and the ended leg goes to the lender's side whole.
    function test_lastSale_unsold_pricedLegIsSoldForMoney() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        _endSource(tokA);
        _lastSaleRunsOut();
        q = _planQuotes();
        uint256 routed = IERC20(tokB).balanceOf(address(adapter));
        _default(q);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted));
        assertEq(IERC20(tokB).balanceOf(address(adapter)) - routed, PLEDGED_B, "sold whole");
        assertEq(_legs()[0].amount, PLEDGED_A, "the ended leg is the lender's slice, whole");
        assertEq(_legs()[1].amount, 0);
    }

    /// @notice Nobody bought and leg B has no route either: both go whole.
    function test_lastSale_unsold_noRoute_goesWhole() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        _endSource(tokA);
        _noRouteFor(tokB);
        _lastSaleRunsOut();
        // The earlier failed sale the gate asks for is of the last day.
        BasketSaleTestHost(address(diamond)).recordFailedSale(LOAN, vm.getBlockTimestamp() - LibFallbackGate.MIN_SPAN);
        q = _planQuotes();
        this._defaultExact(q);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted));
        assertEq(_legs()[0].amount, PLEDGED_A);
        assertEq(_legs()[1].amount, PLEDGED_B);
    }

    /// @notice Short at the start and covered at the end: the default sells
    ///         leg B to need and the ended leg goes back whole.
    function test_lastSale_coveredAtTheEnd_endedLegGoesBack() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        _endSource(tokA);
        _lastSaleRunsOut();
        _price(tokB, 400 * 1e8);
        assertFalse(ILastSale(address(diamond)).lastResortInKind(LOAN));
        q = _planQuotes();
        uint256 a0 = _free(borrower, tokA);
        _default(q);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted));
        assertEq(_free(borrower, tokA) - a0, PLEDGED_A);
    }

    /// @notice The lending asset's own source has ended: the whole basket is
    ///         the lot, and unsold it goes whole.
    function test_lastSale_lendingAssetEnded_goesWhole() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        _endSource(mockERC20);
        _lastSaleRunsOut();
        q = _planQuotes();
        this._defaultExact(q);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted));
        assertEq(_legs()[0].amount, PLEDGED_A);
        assertEq(_legs()[1].amount, PLEDGED_B);
    }

    /// @notice A leg the guard prices but whose decimals can't be read closes
    ///         out the same way once the guard counts it as ended.
    function test_lastSale_unreadableDecimals() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        vm.mockCallRevert(tokA, abi.encodeWithSignature("decimals()"), "");
        // The oracle reports a token whose decimals can't be read as illiquid.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidity.selector, tokA),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.liquidityAnswer.selector, tokA),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid, address(0))
        );
        _endRecord(tokA);
        _lastSaleRunsOut();
        q = _planQuotes();
        _default(q);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted));
        assertEq(_legs()[0].amount, PLEDGED_A);
    }

    function _lastSale() internal view returns (LastSaleFacet) {
        return LastSaleFacet(address(diamond));
    }

    /// @dev Start the last sale and let it end unsold.
    function _lastSaleRunsOut() internal {
        _lastSale().startLastSale(LOAN);
        vm.warp(vm.getBlockTimestamp() + 72 hours + 1);
        assertEq(uint8(ILastSale(address(diamond)).lastSale(LOAN).phase), uint8(ILastSaleTypes.LastSalePhase.InKind));
    }

    /// @dev What each leg of the default's plan sells now.
    function _planQuotes() internal view returns (uint256[] memory q) {
        LibBasketSale.Plan memory p =
            BasketReduceFacet(address(diamond)).previewBasketSale(LOAN, ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault);
        q = new uint256[](p.legs.length);
        for (uint256 k; k < p.legs.length; ++k) q[k] = p.legs[k].sell;
    }

    function _free(address who, address token) internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(who, token, 0);
    }

    /// @dev `asset` has no price and the guard counts it as ended.
    function _endSource(address asset) internal {
        _noSource(asset);
        _endRecord(asset);
    }

    function _endRecord(address asset) internal {
        IPriceSilence.SilenceRecord memory r = IPriceSilence.SilenceRecord({
            recordedAt: uint64(vm.getBlockTimestamp() - 180 days),
            confirmedAt: uint64(vm.getBlockTimestamp()),
            countedFor: 180 days,
            waitFor: 180 days,
            saleFor: 72 hours,
            source: address(0),
            ended: true,
            halvings: 10
        });
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(IPriceSilence.silenceRecord.selector, asset),
            abi.encode(r)
        );
    }

    function _assertWaits(uint256[] memory q, bytes memory refusal) internal {
        vm.expectRevert(refusal);
        BasketReduceFacet(address(diamond)).previewBasketSale(LOAN, ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault);
        vm.expectRevert(refusal);
        _preview();
        vm.expectRevert(refusal);
        this._defaultExact(q);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Active), "still open");
        assertEq(_legs()[0].amount, PLEDGED_A, "leg A untouched");
        assertEq(_legs()[1].amount, PLEDGED_B, "leg B untouched");
    }

    /// @dev The settings name no source for `asset`.
    function _noSource(address asset) internal {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, asset),
            abi.encode(OracleFacet.PriceStatus.Unavailable, uint256(0), uint8(0))
        );
    }

    /// @dev The asset has the source {_pastGrace} priced it at again.
    function _sourceBack(address asset) internal {
        (uint256 p, uint8 d) = OracleFacet(address(diamond)).getAssetPrice(asset);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, asset),
            abi.encode(OracleFacet.PriceStatus.Priced, p, d)
        );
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
        _assertRetired(true, false);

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
        _assertRetired(true, true);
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

    /// @notice A borrower side with nothing left but a held basket rest stays
    ///         on its holder's claim list, one row per token with
    ///         its amount, and goes once the claim has released them.
    function test_heldRestAlone_isOnTheBorrowersClaimList() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        _noRouteFor(tokA);
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(borrower, true);
        _default(q);
        m.setFlagged(borrower, false);

        (uint256[] memory ids, ClaimPartView[] memory rows,) =
            MetricsDashboardFacet(address(diamond)).getUserDashboardClaimables(borrower, true, 0, 50);
        ClaimPartView[] memory owed = IClaimPartsHost(address(diamond)).getClaimParts(LOAN, false);
        assertEq(ids.length, owed.length, "one row per token held");
        assertGt(owed.length, 0, "listed");
        for (uint256 i; i < ids.length; ++i) {
            assertEq(ids[i], LOAN);
            assertEq(uint256(rows[i].part), uint256(ClaimPart.BorrowerRest));
            assertEq(rows[i].asset, owed[i].asset, "the token is named");
            assertEq(rows[i].amount, owed[i].amount, "its amount is stated");
            assertGt(rows[i].amount, 0);
        }

        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN);
        (ids,,) = MetricsDashboardFacet(address(diamond)).getUserDashboardClaimables(borrower, true, 0, 50);
        assertEq(ids.length, 0, "gone once released");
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

    /// @dev A held rest whose token refuses the move stays recorded and keeps
    ///      the borrower position; the other rest and the surplus are paid by
    ///      the same claim, once. A claim with nothing else to pay refuses by
    ///      name, and the last rest retires the position and settles the loan.
    function test_refusedRest_othersPaidOnce_laterClaimMovesIt() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        _noRouteFor(tokA);
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(borrower, true);
        _default(q);
        m.setFlagged(borrower, false);
        ERC20Mock(tokB).mint(borrower, 1 ether);
        vm.startPrank(borrower);
        IERC20(tokB).approve(address(diamond), 1 ether);
        VaultDepositoryFacet(address(diamond)).depositToVault(uint8(LibVaipakam.AssetType.ERC20), tokB, 0, 1 ether);
        vm.stopPrank();
        BasketSaleTestHost(address(diamond)).setBorrowerSurplus(LOAN, tokB, 1 ether);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN);

        // The position moves on, so each rest is a real transfer.
        address holder = _moveBorrowerPosition();
        address hv = _vaultOf(holder);

        (, uint256[] memory held) = BasketInKindFacet(address(diamond)).getBasketRestHeld(LOAN);
        assertGt(held[0], 0, "leg A rest held");
        assertGt(held[1], 0, "leg B rest held");
        vm.mockCallRevert(tokA, abi.encodeWithSelector(IERC20.transfer.selector), "paused token");
        vm.prank(holder);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN);
        assertEq(IERC20(tokB).balanceOf(hv), held[1] + 1 ether, "leg B rest and the surplus paid");
        assertEq(_legs()[0].amount, held[0], "leg A rest still recorded");
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted), "not settled over a rest");
        _assertRetired(true, false);

        vm.prank(holder);
        vm.expectRevert(abi.encodeWithSelector(ClaimPartsFacet.ClaimPartsRefused.selector, LOAN, tokA));
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN);

        vm.clearMockedCalls();
        _prices(400 * 1e8);
        vm.prank(holder);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN);
        assertEq(IERC20(tokA).balanceOf(hv), held[0], "leg A rest arrived later");
        assertEq(IERC20(tokB).balanceOf(hv), held[1] + 1 ether, "nothing paid twice");
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Settled), "the last rest settles the loan");
        _assertRetired(true, true);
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
        // The borrower side had nothing to claim, so both positions ended.
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Settled), "settled");
        _assertRetired(true, true);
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
        _assertRetired(false, false);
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
        _assertRetired(true, true);
        // Nothing left: the slice claim refuses by name.
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(IBasketSaleEvents.BasketSlicesNone.selector, LOAN));
        BasketInKindFacet(address(diamond)).claimBasketSlices(LOAN);
    }

    /// @dev Which of the loan's two position tokens have become receipts.
    function _assertRetired(bool lenderSide, bool borrowerSide) internal view {
        VaipakamNFTFacet nft = VaipakamNFTFacet(address(diamond));
        assertEq(nft.isPositionRetired(_loan().lenderTokenId), lenderSide, "lender position");
        assertEq(nft.isPositionRetired(_loan().borrowerTokenId), borrowerSide, "borrower position");
    }

    /// @dev VPFI in a split basket leaves the stored borrower's fee tier
    ///      while it is owed to another holder: the lender's slice even when
    ///      no position moved, until that claim takes it.
    function test_vpfiSlice_excludedFromTheBorrowersTier_untilClaimed() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        _noRouteFor(tokA);
        TestMutatorFacet(address(diamond)).setVpfiTokenRaw(tokA);
        assertEq(_owedToOthers(), 0, "nothing owed while the loan is open");
        _default(q);
        uint256 slice = _legs()[0].amount;
        assertGt(slice, 0, "a VPFI slice waits");
        assertEq(_owedToOthers(), slice, "exactly the slice");
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN);
        assertEq(_owedToOthers(), 0, "cleared by the claim");
    }

    /// @dev A held VPFI rest is the stored borrower's own while they hold the
    ///      position, and counts as owed once the position has moved on.
    function test_vpfiHeldRest_excludedOnceThePositionMoves() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        _noRouteFor(tokA);
        TestMutatorFacet(address(diamond)).setVpfiTokenRaw(tokA);
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(borrower, true);
        _default(q);
        m.setFlagged(borrower, false);
        (, uint256[] memory held) = BasketInKindFacet(address(diamond)).getBasketRestHeld(LOAN);
        uint256 whole = _legs()[0].amount;
        assertGt(held[0], 0, "a VPFI rest is held");
        assertEq(_owedToOthers(), whole - held[0], "the slice only");

        address holder = _moveBorrowerPosition();
        assertEq(_owedToOthers(), whole, "the rest is the new holder's");
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN);
        assertEq(_owedToOthers(), held[0], "the slice has left");
        vm.prank(holder);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN);
        assertEq(_owedToOthers(), 0, "nothing owed after both claims");
    }

    // ─── A leg whose token refuses to move ────────────────────────────────

    address internal tokC;

    /// @dev `token` refuses every transfer, as a token its issuer paused does.
    function _refuses(address token) internal {
        vm.mockCallRevert(token, abi.encodeWithSelector(IERC20.transfer.selector), "paused token");
    }

    /// @dev The token allows transfers again, at the prices given.
    function _allows() internal {
        vm.clearMockedCalls();
        _prices(400 * 1e8);
        if (tokC != address(0)) _price(tokC, 100 * 1e8);
    }

    /// @dev A leg whose token refuses to leave the vault is a leg that could
    ///      not be sold: the first time is recorded and moves nothing, and once
    ///      the fallback is open the loan closes in kind.
    function test_refusingLeg_default_recordedThenClosesInKind() public {
        uint256[] memory q = _pastGraceNoRecord(400 * 1e8);
        _refuses(tokA);
        address bv = _vaultOf(borrower);
        uint256 a0 = IERC20(tokA).balanceOf(bv);
        uint256 b0 = IERC20(tokB).balanceOf(bv);
        this._defaultExact(q);
        _assertUntouched(a0, b0);
        (uint256 fails,, uint256 opensAt) = _gate();
        assertEq(fails, 1, "recorded");

        vm.warp(opensAt);
        _prices(400 * 1e8);
        BasketInKindFacet.InKindPreview memory pv = _preview();
        _default(q);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted), "closed");
        LibVaipakam.BasketLeg[] memory legs = _legs();
        assertEq(legs[0].amount, pv.lenderSlice[0], "leg A slice recorded");
        assertEq(legs[1].amount, pv.lenderSlice[1], "leg B slice recorded");

        // The lender reaches the other leg now and this one once it moves.
        address lv = _vaultOf(lender);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN);
        assertEq(IERC20(tokB).balanceOf(lv), pv.lenderSlice[1], "leg B slice arrived");
        assertEq(_legs()[0].amount, pv.lenderSlice[0], "leg A slice stays recorded");
        _allows();
        vm.prank(lender);
        BasketInKindFacet(address(diamond)).claimBasketSlices(LOAN);
        assertEq(IERC20(tokA).balanceOf(lv), pv.lenderSlice[0], "leg A slice arrived later");
    }

    /// @dev The same on the Health Factor liquidation.
    function test_refusingLeg_liquidation_closesInKind() public {
        _prices(100 * 1e8);
        (uint256 hf,,) = BasketFacet(address(diamond)).basketHealthFactor(LOAN);
        assertLt(hf, 0.95e18, "below the closing line");
        LibBasketSale.Plan memory p = BasketReduceFacet(address(diamond)).previewBasketSale(
            LOAN, ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation
        );
        uint256[] memory q = new uint256[](p.legs.length);
        for (uint256 k; k < q.length; ++k) q[k] = p.legs[k].sell;
        vm.warp(vm.getBlockTimestamp() + LibFallbackGate.MIN_SPAN);
        _prices(100 * 1e8);
        BasketSaleTestHost(address(diamond)).recordFailedSale(LOAN, vm.getBlockTimestamp() - LibFallbackGate.MIN_SPAN);
        _refuses(p.legs[0].asset);
        BasketSaleFacet.LegQuotes memory none;
        vm.prank(keeper);
        BasketLiquidationFacet(address(diamond)).triggerBasketLiquidation(
            LOAN, none, BasketSaleFacet.LegQuotes({quotes: q, calls: _calls(q.length)})
        );
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted), "closed");
        assertTrue(BasketInKindFacet(address(diamond)).basketSlicesRecorded(LOAN), "in kind");
    }

    /// @dev Three legs, the middle one of the sale refusing: the legs sold
    ///      before it stand, and the rest of the debt is split over what is
    ///      left of every leg.
    function test_refusingLeg_threeLegs_earlierSaleStands() public {
        vm.revertToState(singleLoan);
        tokC = address(new ERC20Mock("BasketLegC", "BLC", 18));
        ERC20Mock(tokC).mint(borrower, PLEDGED_B);
        vm.startPrank(borrower);
        IERC20(tokC).approve(address(diamond), PLEDGED_B);
        VaultDepositoryFacet(address(diamond)).depositToVault(uint8(LibVaipakam.AssetType.ERC20), tokC, 0, PLEDGED_B);
        vm.stopPrank();
        _toBasket(3);
        vm.warp(vm.getBlockTimestamp() + 200 days);
        _prices(100 * 1e8);
        _price(tokC, 100 * 1e8);
        BasketSaleTestHost(address(diamond)).recordFailedSale(LOAN, vm.getBlockTimestamp() - LibFallbackGate.MIN_SPAN);
        LibBasketSale.Plan memory p =
            BasketReduceFacet(address(diamond)).previewBasketSale(LOAN, ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault);
        uint256[] memory q = new uint256[](3);
        for (uint256 k; k < 3; ++k) q[k] = p.legs[k].sell;
        assertGt(q[1], 0, "the need reaches the second leg");
        _refuses(p.legs[1].asset);
        _default(q);

        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted), "closed");
        LibVaipakam.BasketLeg[] memory legs = _legs();
        uint256 slices;
        for (uint256 i; i < 3; ++i) {
            if (legs[i].asset == p.legs[0].asset) assertEq(legs[i].amount, 0, "the first leg sold whole");
            else if (legs[i].amount != 0) ++slices;
        }
        assertEq(slices, 2, "the rest is split over both other legs");
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN);
        assertGt(IERC20(p.legs[2].asset).balanceOf(_vaultOf(lender)), 0, "the third leg's slice arrived");
    }

    /// @dev The borrower position moved and one leg's token refuses: every leg
    ///      stays in the stored borrower's vault, the close goes on from there,
    ///      the other leg's rest arrives at the holder and the refused one is
    ///      held for the holder's claim.
    function test_refusingLeg_positionMoved_closesFromTheStoredVault() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        address holder = _moveBorrowerPosition();
        q = _pastGrace(400 * 1e8);
        _refuses(tokA);
        BasketInKindFacet.InKindPreview memory pv = _preview();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit IBasketSaleEvents.BasketRestHeld(LOAN, tokA, pv.borrowerRest[0], holder);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit IBasketSaleEvents.BasketLegReturned(LOAN, tokB, pv.borrowerRest[1], pv.borrowerRest[1], holder);
        this._defaultExact(q);

        assertEq(_loan().borrower, borrower, "the stored borrower stays with the legs");
        assertEq(IERC20(tokB).balanceOf(_vaultOf(holder)), pv.borrowerRest[1], "leg B rest arrived");
        (, uint256[] memory held) = BasketInKindFacet(address(diamond)).getBasketRestHeld(LOAN);
        assertEq(held[0], pv.borrowerRest[0], "leg A rest held");
        assertEq(held[1], 0);
        assertEq(_legs()[0].amount, pv.borrowerRest[0] + pv.lenderSlice[0], "leg A record: both parts");

        _allows();
        vm.prank(holder);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN);
        assertEq(IERC20(tokA).balanceOf(_vaultOf(holder)), pv.borrowerRest[0], "leg A rest claimed");
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN);
        assertEq(IERC20(tokA).balanceOf(_vaultOf(lender)), pv.lenderSlice[0], "leg A slice claimed");
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Settled), "settled");
    }

    /// @dev Outside a forced close the move of the legs is refused by name,
    ///      whole: the stored borrower and both legs stay.
    function test_refusingLeg_holderConsolidation_refusedWhole() public {
        address holder = _moveBorrowerPosition();
        _refuses(tokB);
        uint256 a0 = IERC20(tokA).balanceOf(_vaultOf(borrower));
        vm.prank(holder);
        vm.expectRevert(abi.encodeWithSelector(IBasketLienHost.BasketLegMoveRefused.selector, LOAN, tokB));
        ConsolidationFacet(address(diamond)).consolidateCollateralToHolder(LOAN);
        assertEq(_loan().borrower, borrower);
        assertEq(IERC20(tokA).balanceOf(_vaultOf(borrower)), a0, "leg A did not move alone");
    }

    /// @dev A route the Diamond does not host is never read as a token's
    ///      refusal: the step reverts as it is and records nothing.
    function test_missingRoute_neverReadAsARefusal() public {
        uint256[] memory q = _pastGrace(400 * 1e8);
        bytes memory missing = abi.encodeWithSelector(bytes4(keccak256("FunctionDoesNotExist()")));
        vm.mockCallRevert(address(diamond), abi.encodeWithSelector(IForcedPullHost.pullForSale.selector), missing);
        (uint256 before,,) = _gate();
        vm.expectRevert(missing);
        this._defaultExact(q);
        (uint256 fails,,) = _gate();
        assertEq(fails, before, "nothing recorded");
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Active));
    }

    function _owedToOthers() internal view returns (uint256) {
        return EncumbranceMutateFacet(address(diamond)).getVpfiOwedToOthers(borrower);
    }

    /// @dev The borrower position moves to a fresh account with a vault.
    function _moveBorrowerPosition() internal returns (address holder) {
        holder = makeAddr("rest holder");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(holder);
        uint256 token = _loan().borrowerTokenId;
        // A token never moves in the block value last left its position.
        vm.roll(vm.getBlockNumber() + 1);
        vm.warp(vm.getBlockTimestamp() + 3 days);
        _prices(400 * 1e8);
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).transferFrom(borrower, holder, token);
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
        BasketInKindFacet(address(diamond)).moveHeldRest(LOAN, 0, 1);
        vm.expectRevert();
        IForcedPullHost(address(diamond)).pullForSale(LOAN, tokA, 1, OutflowReason.LIQUIDATION);
        LibBasketLegSale.Job memory j;
        LibBasketSale.LegPlan memory lp;
        vm.expectRevert();
        BasketSaleFacet(address(diamond)).sellBasketLeg(j, lp, 1, new LibSwap.AdapterCall[](0));
        vm.expectRevert();
        CollateralLienFacet(address(diamond)).moveBasketLeg(LOAN, tokA, 1);
        vm.expectRevert();
        ConsolidationFacet(address(diamond)).eagerConsolidateBothSides(LOAN);
    }

    function _countInKind(Vm.Log[] memory logs) internal pure returns (uint256 splits, uint256 shares) {
        for (uint256 i; i < logs.length; ++i) {
            bytes32 t = logs[i].topics[0];
            if (t == IBasketSaleEvents.BasketLegSplit.selector) ++splits;
            else if (t == IBasketSaleEvents.BasketTreasuryShareTaken.selector) ++shares;
        }
    }
}
