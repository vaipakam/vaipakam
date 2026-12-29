// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibLoanCollateral} from "../src/libraries/LibLoanCollateral.sol";
import {LibEncumbrance} from "../src/libraries/LibEncumbrance.sol";
import {LibVaultOutflow} from "../src/libraries/LibVaultOutflow.sol";
import {LibFallbackGate} from "../src/libraries/LibFallbackGate.sol";
import {LibBasketSale} from "../src/libraries/LibBasketSale.sol";
import {LibSaleSizing} from "../src/libraries/LibSaleSizing.sol";
import {LibFallback} from "../src/libraries/LibFallback.sol";
import {LibReentrancyGuard} from "../src/libraries/LibReentrancyGuard.sol";
import {LibForcedSaleSplit} from "../src/libraries/LibForcedSaleSplit.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {BasketSaleFacet} from "../src/facets/BasketSaleFacet.sol";
import {BasketReduceFacet} from "../src/facets/BasketReduceFacet.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {IBasketLienHost} from "../src/interfaces/IBasketLienHost.sol";
import {IBasketSaleEvents} from "../src/interfaces/IBasketSaleEvents.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSwapAdapter} from "./mocks/MockSwapAdapter.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Vm} from "forge-std/Vm.sol";

/// @dev Test stand-in for part B's basket lien host and for the opening a
///      basket loan does (A3b). It turns an opened single-asset loan into a
///      basket whose first leg is the loan's own collateral and whose other
///      legs sit in the borrower's vault. Part B's basket lien is not built
///      yet, so the stand-in releases the single lien before the conversion
///      and records each lien call as an event: the tests check that the
///      sale asks for the right draw per leg and for the in-kind return,
///      not the lien's own bookkeeping (part B's tests own that). It holds
///      no state.
contract BasketSaleTestHost is IBasketLienHost {
    event LegLienDrawn(uint256 loanId, uint256 legIndex, uint256 amount);
    event LegLienAdded(uint256 loanId, uint256 legIndex, uint256 amount);
    event ConsolidationAsked(uint256 loanId, address to);

    function convertToBasket(uint256 loanId, LibVaipakam.BasketLeg[] memory legs) external {
        LibEncumbrance.releaseCollateralLien(loanId);
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        loan.collateralAsset = address(0);
        loan.collateralAmount = 0;
        LibLoanCollateral.openBasket(loan, legs, loan.principalAsset);
        // The opening stamps each leg's tier and line in the same step.
        BasketFacet(address(this)).stampBasketLegs(loanId, new uint16[](legs.length));
    }

    /// @dev What is left of a leg, set without a sale.
    function setLegAmount(uint256 loanId, uint256 leg, uint256 amount) external {
        LibVaipakam.storageSlot().loanBasketLegs[loanId][leg].amount = amount;
    }

    /// @dev A leg's recorded tier, set apart from its live one.
    function setLegStampTier(uint256 loanId, uint256 leg, uint8 tier) external {
        LibVaipakam.storageSlot().loanBasketLegStamps[loanId][leg].tier = tier;
    }

    /// @dev Open part B's basket lien on a converted loan's legs, as the
    ///      opening does, so a test can run against the real lien.
    function openBasketLien(uint256 loanId) external {
        LibEncumbrance.createBasketCollateralLien(loanId);
    }

    /// @dev A basket lien record with nothing liened, for suites that stub
    ///      the lien host's seam: the in-kind close can mark it split and
    ///      release it without a vault lien row behind it.
    function stubBasketLien(uint256 loanId) external {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.loanBasketLien[loanId].user = s.loans[loanId].borrower;
    }

    /// @dev A wallet the sanctions registry has confirmed flagged (as a
    ///      fail-closed screen elsewhere would have recorded it).
    function confirmFlag(address who) external {
        LibVaipakam.storageSlot().sanctionsConfirmedFlagged[who] = true;
    }

    /// @dev A failed sale of the loan first recorded at `firstFailAt`, so a
    ///      suite about what follows an open fallback starts with it open.
    function recordFailedSale(uint256 loanId, uint256 firstFailAt) external {
        LibVaipakam.storageSlot().fallbackGate[loanId] =
            LibVaipakam.FallbackGate(uint40(firstFailAt), uint40(firstFailAt), 1);
    }

    /// @dev An open borrower surplus row of `amount` of `asset` (as a periodic
    ///      sale's held extra leaves one), paid from the borrower's vault.
    function setBorrowerSurplus(uint256 loanId, address asset, uint256 amount) external {
        LibVaipakam.storageSlot().borrowerSurplusClaims[loanId] =
            LibVaipakam.ClaimInfo(asset, amount, LibVaipakam.AssetType.ERC20, 0, 0, false);
    }

    /// @dev Stamp the legs again, as if the loan had opened under the tier
    ///      lines in force now (a test that changes the lines first).
    function restampLegs(uint256 loanId) external {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        delete s.loanBasketLegStamps[loanId];
        BasketFacet(address(this)).stampBasketLegs(loanId, new uint16[](s.loanBasketLegs[loanId].length));
    }

    /// @dev Drops a loan's leg stamps, to show every basket read refuses an
    ///      unstamped loan.
    function unstampLegs(uint256 loanId) external {
        delete LibVaipakam.storageSlot().loanBasketLegStamps[loanId];
    }

    /// @dev The sale as a basket entry makes it: under the Diamond guard,
    ///      through the self-call.
    function sellUnderGuard(
        uint256 loanId,
        ForcedSaleFacet.ForcedSaleKind kind,
        uint256[] calldata quotes,
        LibSwap.AdapterCall[][] calldata calls,
        address keeper
    ) external returns (BasketSaleFacet.BasketSaleOutcome memory out) {
        LibReentrancyGuard._enter();
        out = BasketSaleFacet(address(this)).sellBasketToNeed(loanId, kind, quotes, calls, keeper);
        LibReentrancyGuard._exit();
    }

    /// @dev The one sizing rule, as the plan and the sale both call it.
    function sizeLegOf(
        uint256 loanId,
        LibBasketSale.LegPlan memory lp,
        uint256 need,
        uint256 raised,
        uint256 assured
    ) external view returns (LibBasketSale.LegPlan memory) {
        LibBasketSale.sizeLeg(LibVaipakam.storageSlot().loans[loanId], lp, need, raised, assured);
        return lp;
    }

    /// @dev The floor of selling `amount` of `asset` for the loan's lending asset.
    function floorOf(uint256 loanId, address asset, uint256 amount, uint256 floorBps) external view returns (uint256) {
        return LibSaleSizing.floorAtRate(
            LibFallback.oracleRate(address(this), asset, LibVaipakam.storageSlot().loans[loanId].principalAsset),
            amount,
            floorBps
        );
    }

    /// @dev Lower leg `index` through the one leg writer, as a sale does.
    function reduceLegAt(uint256 loanId, uint256 index, uint256 amount) external {
        LibLoanCollateral.reduceLeg(LibVaipakam.storageSlot().loans[loanId], index, amount);
    }

    function decrementBasketLegLien(uint256 loanId, uint256 legIndex, uint256 amount) external {
        emit LegLienDrawn(loanId, legIndex, amount);
    }

    /// @dev Part B's lien raise (#4537 A4, C4), recorded only.
    function incrementBasketLegLien(uint256 loanId, uint256 legIndex, uint256 amount) external {
        emit LegLienAdded(loanId, legIndex, amount);
    }

    /// @dev Moves every leg to the holder's vault through the consolidation
    ///      class, as part B's host does; no lien to move here.
    function moveBasketLeg(uint256, address, uint256 amount) external pure returns (uint256) {
        return amount;
    }

    function consolidateBasketLegs(uint256 loanId, address to) external {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        for (uint256 i; i < legs.length; ++i) {
            LibVaultOutflow.toConsolidatedHolder(
                loan.borrower, LibVaultOutflow.ERC20, legs[i].asset, 0, legs[i].amount, loanId, loan.borrowerTokenId
            );
        }
        emit ConsolidationAsked(loanId, to);
    }
}

/// @title BasketSaleBase
/// @notice A seeded two-asset basket loan and the calls the sale suites make
///         on it. No tests of its own.
abstract contract BasketSaleBase is SetupTest {
    uint256 internal constant LOAN = 1;
    uint256 internal constant ADAPTER_IDX = 1;
    uint256 internal constant PLEDGED_A = 5000 ether;
    uint256 internal constant PLEDGED_B = 5000 ether;

    MockSwapAdapter internal adapter;
    address internal keeper = makeAddr("basket-sale-keeper");
    address internal tokB;
    BasketSaleTestHost internal host;

    function setUp() public {
        setupHelper();
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        adapter = new MockSwapAdapter("basket");
        ERC20Mock(mockERC20).mint(address(adapter), 1_000_000 ether);
        AdminFacet(address(diamond)).addSwapAdapter(address(adapter));
        adapter.setTokenPrice(mockERC20, 1_000 * 1e8);

        tokB = address(new ERC20Mock("BasketLegB", "BLB", 18));
        // Leg A worth 2,000 principal units, leg B 500 (both 5,000 units).
        _price(mockCollateralERC20, 400 * 1e8);
        _price(tokB, 100 * 1e8);

        _createLoan();
        _cutHost();
        // Leg B into the borrower's own vault.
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

    function _price(address token, uint256 price8) internal {
        mockOraclePrice(token, price8, 8);
        adapter.setTokenPrice(token, price8);
    }

    function _cutHost() internal {
        host = new BasketSaleTestHost();
        bytes4[] memory sel = new bytes4[](8);
        sel[0] = BasketSaleTestHost.convertToBasket.selector;
        sel[1] = BasketSaleTestHost.sellUnderGuard.selector;
        sel[2] = BasketSaleTestHost.reduceLegAt.selector;
        sel[3] = BasketSaleTestHost.restampLegs.selector;
        sel[4] = BasketSaleTestHost.stubBasketLien.selector;
        sel[5] = BasketSaleTestHost.recordFailedSale.selector;
        sel[6] = BasketSaleTestHost.sizeLegOf.selector;
        sel[7] = BasketSaleTestHost.floorOf.selector;
        // #4537 part B — the lien host routes the two seam entries on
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

    function _plan() internal view returns (LibBasketSale.Plan memory) {
        return BasketReduceFacet(address(diamond))
            .previewBasketSale(LOAN, ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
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

    /// @dev The sale as its caller (the liquidation entry) makes it: a
    ///      self-call from the Diamond under its guard.
    function _sellExact(uint256[] memory q) public returns (BasketSaleFacet.BasketSaleOutcome memory) {
        return BasketSaleTestHost(address(diamond)).sellUnderGuard(
            LOAN, ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation, q, _calls(q.length), keeper
        );
    }

    /// @dev The sale as a keeper sends it: start from the preview's quotes,
    ///      simulate, and where a later leg's range moved with the earlier
    ///      legs' actual proceeds, take the least amount the refusal names.
    function _sell(uint256[] memory q) internal returns (BasketSaleFacet.BasketSaleOutcome memory) {
        for (uint256 attempt; attempt <= q.length; ++attempt) {
            try this._sellExact(q) returns (BasketSaleFacet.BasketSaleOutcome memory out) {
                return out;
            } catch (bytes memory err) {
                if (bytes4(err) != IBasketSaleEvents.BasketLegQuoteOutOfRange.selector) _bubble(err);
                (, address asset,, uint256 least,) = abi.decode(_args(err), (uint256, address, uint256, uint256, uint256));
                LibBasketSale.Plan memory p = _plan();
                for (uint256 k; k < p.legs.length; ++k) if (p.legs[k].asset == asset) q[k] = least;
            }
        }
        revert("keeper could not size the sale");
    }

    function _args(bytes memory err) internal pure returns (bytes memory a) {
        a = new bytes(err.length - 4);
        for (uint256 i; i < a.length; ++i) a[i] = err[i + 4];
    }

    function _bubble(bytes memory err) internal pure {
        assembly ("memory-safe") {
            revert(add(err, 0x20), mload(err))
        }
    }

    function _vaultOf(address who) internal view returns (address) {
        return VaultFactoryFacet(address(diamond)).getUserVaultAddress(who);
    }

    function _legs() internal view returns (LibVaipakam.BasketLeg[] memory legs) {
        (, legs) = BasketFacet(address(diamond)).getLoanCollateral(LOAN);
    }
}

/// @title BasketSaleTest
/// @notice #4537 part C1 — the basket close-out sale on a seeded basket loan:
///         the chain's leg order (deepest tier first, then the larger value),
///         each leg sold only for what is still uncovered under its own floor,
///         selling stopping once the need is covered, what is left of every
///         leg returned in kind, one reward over the whole sale, a failed leg
///         never passed over, and every quote held to the plan.
contract BasketSaleTest is BasketSaleBase {
    // ─── Order ────────────────────────────────────────────────────────────

    /// @dev Equal tiers: the larger value sells first (leg A, worth 2,000).
    function test_order_equalTiers_largerValueFirst() public view {
        LibBasketSale.Plan memory p = _plan();
        assertEq(p.legs.length, 2);
        assertEq(p.legs[0].asset, mockCollateralERC20, "larger value first");
        assertEq(p.legs[1].asset, tokB);
    }

    /// @dev A deeper tier sells first whatever the values.
    function test_order_deeperTierFirst() public {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveCloseOutLiquidityTier.selector, tokB),
            abi.encode(uint8(3))
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveCloseOutLiquidityTier.selector, mockCollateralERC20),
            abi.encode(uint8(1))
        );
        LibBasketSale.Plan memory p = _plan();
        assertEq(p.legs[0].asset, tokB, "deeper tier first");
        assertEq(p.legs[0].tier, 3);
        assertEq(p.legs[1].asset, mockCollateralERC20);
    }

    // ─── Sell to need ─────────────────────────────────────────────────────

    /// @dev The first leg covers the need: only it is sold, and only the least
    ///      covering amount; the rest of it and all of leg B return in kind.
    function test_firstLegCovers_secondUntouched_restReturned() public {
        LibBasketSale.Plan memory p = _plan();
        assertTrue(p.covered);
        assertGt(p.legs[0].sell, 0);
        assertLt(p.legs[0].sell, PLEDGED_A, "a slice of leg A");
        assertEq(p.legs[1].sell, 0, "leg B not needed");

        address v = _vaultOf(borrower);
        uint256 a0 = IERC20(mockCollateralERC20).balanceOf(v);
        uint256 b0 = IERC20(tokB).balanceOf(v);
        vm.recordLogs();
        BasketSaleFacet.BasketSaleOutcome memory out = _sell(_quotes(p));

        assertEq(a0 - IERC20(mockCollateralERC20).balanceOf(v), p.legs[0].sell, "only leg A's slice left");
        assertEq(IERC20(tokB).balanceOf(v), b0, "leg B untouched");
        assertGe(out.lenderPaid, 1000 ether, "lender at least the principal");
        LibVaipakam.BasketLeg[] memory legs = _legs();
        assertEq(legs[0].amount, 0, "leg record holds nothing after the close");
        assertEq(legs[1].amount, 0);

        Vm.Log[] memory logs = vm.getRecordedLogs();
        _assertSettled(logs, out);
        (uint256 sold, uint256 returned, uint256 drawn) = _countLegEvents(logs);
        assertEq(sold, 1, "one leg sold");
        assertEq(returned, 2, "both legs' rest returned");
        // #4844: the rest returns through the in-kind split's release rule,
        // one lien draw per leg released.
        assertEq(drawn, 3, "a lien draw for the leg sold and each leg's rest");
    }

    /// @dev Leg A cannot cover alone: it is sold whole, and leg B only for
    ///      what is still uncovered.
    function test_needSpansTwoLegs() public {
        _price(mockCollateralERC20, 200 * 1e8); // leg A worth 1,000
        LibBasketSale.Plan memory p = _plan();
        assertEq(p.legs[0].asset, mockCollateralERC20);
        assertEq(p.legs[0].sell, PLEDGED_A, "leg A whole");
        assertGt(p.legs[1].sell, 0, "leg B for the rest");
        assertLt(p.legs[1].sell, PLEDGED_B);
        assertTrue(p.covered);

        address v = _vaultOf(borrower);
        uint256 b0 = IERC20(tokB).balanceOf(v);
        BasketSaleFacet.BasketSaleOutcome memory out = _sell(_quotes(p));
        uint256 soldB = b0 - IERC20(tokB).balanceOf(v);
        assertGt(soldB, 0, "leg B sold for the rest");
        // The route paid the oracle, above leg A's floor. The preview's figure
        // for leg B still stands: the most does not move with that.
        assertEq(soldB, p.legs[1].sell, "leg B sold as quoted");
        assertGe(out.proceeds, p.need, "need covered");
        assertEq(out.lenderPaid + out.keeperBonus + out.handlingFee + out.borrowerExtra, out.proceeds);
    }

    /// @dev Selling stops once the need is covered, even where the plan
    ///      (sized at the floor) named a slice of a later leg.
    function test_sellingStopsOnceCovered() public {
        _price(mockCollateralERC20, 200 * 1e8);
        LibBasketSale.Plan memory p = _plan();
        // The route pays 10% above the oracle: leg A alone now covers.
        adapter.setOutputMultiplierBps(11_000);
        address v = _vaultOf(borrower);
        uint256 b0 = IERC20(tokB).balanceOf(v);
        _sell(_quotes(p));
        assertEq(IERC20(tokB).balanceOf(v), b0, "leg B not sold once covered");
    }

    // ─── One reward ───────────────────────────────────────────────────────

    /// @dev The reward is paid once, on the whole sale, at the lowest cap.
    function test_oneRewardOverTheWholeSale() public {
        _price(mockCollateralERC20, 200 * 1e8);
        LibBasketSale.Plan memory p = _plan();
        uint256 k0 = IERC20(mockERC20).balanceOf(keeper);
        BasketSaleFacet.BasketSaleOutcome memory out = _sell(_quotes(p));
        uint256 base = out.proceeds < p.debt ? out.proceeds : p.debt;
        assertEq(IERC20(mockERC20).balanceOf(keeper) - k0, out.keeperBonus, "paid once");
        assertLe(out.keeperBonus, (base * p.bonusCapBps) / 10_000, "capped once");
        assertLe(p.bonusCapBps, 300, "never above 3%");
    }

    // ─── Refusals ─────────────────────────────────────────────────────────

    /// @dev Every route for the first leg fails: the walk never moves on to
    ///      leg B; that sale is undone whole and the close turns to the
    ///      in-kind split (#4537 C4, BasketInKindTest covers the split).
    function test_failedLeg_neverPassedOver() public {
        // The in-kind close marks part B's lien split, so this loan needs a
        // lien record (the seam itself is stubbed here).
        BasketSaleTestHost(address(diamond)).stubBasketLien(LOAN);
        // An earlier failed sale is old enough, so the fallback is open (#3538).
        vm.warp(vm.getBlockTimestamp() + LibFallbackGate.MIN_SPAN);
        BasketSaleTestHost(address(diamond)).recordFailedSale(LOAN, vm.getBlockTimestamp() - LibFallbackGate.MIN_SPAN);
        _price(mockCollateralERC20, 200 * 1e8);
        _price(tokB, 1e8);
        LibBasketSale.Plan memory p = _plan();
        adapter.setShouldRevert(true);
        uint256[] memory q = _quotes(p);
        address v = _vaultOf(borrower);
        uint256 b0 = IERC20(tokB).balanceOf(v);
        BasketSaleFacet.BasketSaleOutcome memory out = BasketSaleTestHost(address(diamond)).sellUnderGuard(
            LOAN, ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation, q, _calls(2), keeper
        );
        assertTrue(out.inKind, "closed in kind");
        assertEq(out.proceeds, 0, "nothing sold");
        assertGe(IERC20(tokB).balanceOf(v), b0 - b0 / 10, "leg B never sold in its place (only its treasury share left)");
    }

    function test_quoteOutOfRange_refused() public {
        LibBasketSale.Plan memory p = _plan();
        uint256[] memory q = _quotes(p);
        // Above the first leg's range: it would sell more than the need.
        q[0] = p.legs[0].maxSell + 1;
        vm.prank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(
                IBasketSaleEvents.BasketLegQuoteOutOfRange.selector,
                LOAN, p.legs[0].asset, q[0], p.legs[0].sell, p.legs[0].maxSell
            )
        );
        BasketSaleFacet(address(diamond)).sellBasketToNeed(
            LOAN, ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation, q, _calls(2), keeper
        );
    }

    function test_openStepKindsNotCarried() public {
        uint256[] memory q = new uint256[](2);
        vm.prank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(
                BasketSaleFacet.BasketSaleKindNotCarried.selector,
                LOAN,
                uint8(ForcedSaleFacet.ForcedSaleKind.PeriodicSettlement)
            )
        );
        BasketSaleFacet(address(diamond)).sellBasketToNeed(
            LOAN, ForcedSaleFacet.ForcedSaleKind.PeriodicSettlement, q, _calls(2), keeper
        );
    }

    function test_onlyTheDiamond() public {
        uint256[] memory q = new uint256[](2);
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        BasketSaleFacet(address(diamond)).sellBasketToNeed(
            LOAN, ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation, q, _calls(2), keeper
        );
    }

    /// @notice A leg index past the basket's legs is refused by name: the
    ///         one leg writer never reaches past the record.
    function test_legIndexPastTheBasket_refused() public {
        vm.expectRevert(abi.encodeWithSelector(LibLoanCollateral.BasketLegOutOfRange.selector, uint256(2)));
        BasketSaleTestHost(address(diamond)).reduceLegAt(LOAN, 2, 1);
    }

    // ─── Event counting ───────────────────────────────────────────────────

    /// @dev Exactly one `BasketSaleSettled`, for this loan and keeper, whose
    ///      figures are the sale's outcome: the proceeds, the lender's
    ///      share, the handling fee, the one reward and the borrower's extra.
    function _assertSettled(Vm.Log[] memory logs, BasketSaleFacet.BasketSaleOutcome memory out) internal view {
        uint256 seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(diamond) || logs[i].topics.length == 0) continue;
            if (logs[i].topics[0] != IBasketSaleEvents.BasketSaleSettled.selector) continue;
            ++seen;
            assertEq(uint256(logs[i].topics[1]), LOAN, "settled: loan");
            assertEq(address(uint160(uint256(logs[i].topics[2]))), keeper, "settled: keeper");
            (
                uint8 kind,,,
                uint256 proceeds,
                uint256 lenderPaid,
                uint256 handlingFee,
                uint256 treasuryInterest,
                uint256 keeperBonus,
                uint256 borrowerExtra
            ) = abi.decode(logs[i].data, (uint8, uint256, uint256, uint256, uint256, uint256, uint256, uint256, uint256));
            assertEq(kind, uint8(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation), "settled: kind");
            assertEq(proceeds, out.proceeds, "settled: proceeds");
            assertEq(lenderPaid, out.lenderPaid, "settled: lender");
            assertEq(handlingFee, out.handlingFee, "settled: fee");
            assertEq(keeperBonus, out.keeperBonus, "settled: reward");
            assertEq(borrowerExtra, out.borrowerExtra, "settled: borrower extra");
            assertEq(treasuryInterest, out.treasuryInterest, "settled: treasury interest");
            assertEq(
                proceeds,
                lenderPaid + handlingFee + treasuryInterest + keeperBonus + borrowerExtra,
                "settled: every unit stated"
            );
        }
        assertEq(seen, 1, "one BasketSaleSettled");
    }

    function _countLegEvents(Vm.Log[] memory logs)
        internal
        view
        returns (uint256 sold, uint256 returned, uint256 drawn)
    {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(diamond) || logs[i].topics.length == 0) continue;
            bytes32 t0 = logs[i].topics[0];
            if (t0 == IBasketSaleEvents.BasketLegSold.selector) ++sold;
            if (t0 == IBasketSaleEvents.BasketLegReturned.selector) ++returned;
            if (t0 == BasketSaleTestHost.LegLienDrawn.selector) ++drawn;
        }
    }
}
