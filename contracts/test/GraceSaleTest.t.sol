// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultLienTypes} from "../src/vault/LibVaultLienTypes.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {NumeraireConfigFacet} from "../src/facets/NumeraireConfigFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {BorrowingFacet} from "../src/facets/BorrowingFacet.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IOrderMixin} from "@1inch/limit-order-protocol/contracts/interfaces/IOrderMixin.sol";
import {MakerTraits} from "@1inch/limit-order-protocol/contracts/libraries/MakerTraitsLib.sol";
import {Address as LopAddress} from "@1inch/solidity-utils/contracts/libraries/AddressLib.sol";
import {CustodyInvariantBase} from "./invariants/CustodyInvariantBase.sol";
import {CustodyHandler} from "./invariants/CustodyHandler.sol";
import {GraceSaleFacet} from "../src/facets/GraceSaleFacet.sol";
import {GraceSaleQuoteFacet} from "../src/facets/GraceSaleQuoteFacet.sol";
import {PriceRecordFacet} from "../src/facets/PriceRecordFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {LibDefaultRoute} from "../src/libraries/LibDefaultRoute.sol";
import {LibGraceSale} from "../src/libraries/LibGraceSale.sol";
import {LibLiveOrder} from "../src/libraries/LibLiveOrder.sol";
import {SwapToRepayIntentFacet} from "../src/facets/SwapToRepayIntentFacet.sol";
import {IntentDispatchFacet} from "../src/facets/IntentDispatchFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {RepayPeriodicFacet} from "../src/facets/RepayPeriodicFacet.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {LibPositionNFT} from "../src/libraries/LibPositionNFT.sol";
import {LibTestStorageSlots} from "./helpers/LibTestStorageSlots.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {NFTPrepayListingFacet} from "../src/facets/NFTPrepayListingFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {VaultOutflowFacet} from "../src/facets/VaultOutflowFacet.sol";
import {VaultAssetRepayFacet} from "../src/facets/VaultAssetRepayFacet.sol";
import {VaultOutflowTypes} from "../src/vault/VaultOutflowTypes.sol";
import {LibSwapToRepayIntentSettlement} from "../src/libraries/LibSwapToRepayIntentSettlement.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {OddCallbackERC20} from "./mocks/OddCallbackERC20.sol";
import {defaultQuote} from "./helpers/ForcedSaleQuote.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {IntentConfigFacet} from "../src/facets/IntentConfigFacet.sol";
import {SaleFloorFacet} from "../src/facets/SaleFloorFacet.sol";
import {VaultRepayFacet} from "../src/facets/VaultRepayFacet.sol";

/**
 * @title GraceSaleTest
 * @notice #3334 — the grace-period sale of ERC-20 collateral on the limit-order
 *         route: the holder's own sale (falling price, optional named buyer),
 *         the at-floor sale anyone may post inside the grace period, the fill
 *         rule every intent fill now runs (receiver and maker re-checked, the
 *         taker screened against the list in force, failing closed), the
 *         boundaries at the grace end, and the teardown a repayment or a cure
 *         makes of an at-floor order.
 * @dev    Runs on the custody harness (SetupTest's full cut plus the mock order
 *         protocol, which answers an extension's amount getter as the deployed
 *         protocol does). Every fill is ONE call into the mock, so the fill
 *         lock's transient slots live for the whole fill.
 */
contract GraceSaleTest is CustodyInvariantBase {
    uint256 internal constant NONCE_SHIFT = 120;
    /// @dev No partial fills, pre- and post-interaction, has extension.
    uint256 internal constant TRAIT_FLAGS = (1 << 255) | (1 << 252) | (1 << 251) | (1 << 249);
    uint256 internal constant SALE_SECONDS = 1 days;

    CustodyHandler internal handler;
    address internal taker;
    uint256 internal _seed = 300;
    uint256 internal _nextNonce = 1 << 31;

    function setUp() public {
        vm.warp(vm.getBlockTimestamp() + 2 days);
        _deployCustodyHarness();
        handler = _deployCustodyHandler();
        GraceSaleFacet(address(diamond)).setGraceSaleEnabled(true);
        taker = makeAddr("graceTaker");
        vm.prank(taker);
        IERC20(usdc).approve(address(lopFill), type(uint256).max);
    }

    // ═════════════════════════════════════════════════════════════════════
    //  The holder's own sale
    // ═════════════════════════════════════════════════════════════════════

    /// @notice The holder's sale fills at the price now, which falls from the
    ///         start price toward the lowest price: halfway through the window
    ///         the taker pays the midpoint (never below the floor), the lot
    ///         leaves the vault and the loan closes as repaid.
    function test_holderSale_fillsAtTheFallingPrice_andClosesTheLoan() public {
        uint256 loanId = _openAllowed();
        uint256 floor = _floor(loanId);
        uint256 start = floor * 3;
        uint256 low = floor * 2;
        vm.recordLogs();
        _postHolder(loanId, _collateral(loanId), start, low, address(0));
        assertTrue(_sawEvent(GraceSaleFacet.GraceSaleOrderPosted.selector), "the posting is stated");

        vm.warp(vm.getBlockTimestamp() + SALE_SECONDS / 2);
        GraceSaleQuoteFacet.GraceSaleView memory v = GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId);
        assertTrue(v.live, "the order is live");
        assertApproxEqAbs(v.priceNow, (start + low) / 2, 1, "halfway, the price is the midpoint");

        uint256 vaultBefore = IERC20(weth).balanceOf(_vaultOf(loanId));
        _fillGrace(loanId, v.priceNow);

        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Repaid), "the fill repaid the loan");
        assertEq(IERC20(weth).balanceOf(_vaultOf(loanId)), vaultBefore - v.lot, "the lot left the vault");
        assertEq(IERC20(weth).balanceOf(taker), v.lot, "the taker has the lot");
        assertFalse(GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId).live, "the order record is gone");
    }

    /// @notice Below the price now, the fill rule refuses by name; and a
    ///         lowest price under the floor never sells below the floor.
    function test_holderSale_priceBelowNow_refused_andTheFloorHolds() public {
        uint256 loanId = _openAllowed();
        uint256 floor = _floor(loanId);
        _postHolder(loanId, _collateral(loanId), floor * 2, 1, address(0));

        vm.warp(vm.getBlockTimestamp() + SALE_SECONDS - 1);
        GraceSaleQuoteFacet.GraceSaleView memory v = GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId);
        assertGe(v.priceNow, v.floorNow, "the price never falls below the floor");

        vm.expectRevert(abi.encodeWithSelector(GraceSaleFacet.GraceSaleFillRefused.selector, loanId, uint8(3)));
        GraceSaleFacet(address(diamond)).requireIntentFillAllowed(loanId, taker, v.priceNow - 1);
        GraceSaleFacet(address(diamond)).requireIntentFillAllowed(loanId, taker, v.priceNow);
    }

    /// @notice A named buyer alone may fill; anyone else is refused by name.
    ///         The named buyer flagged after posting makes the order unfillable,
    ///         and the read tells the holder so.
    function test_namedTaker_othersRefused_flaggedAfterPosting_unfillable() public {
        uint256 loanId = _openAllowed();
        uint256 floor = _floor(loanId);
        _postHolder(loanId, _collateral(loanId), floor * 2, floor * 2, taker);

        address other = makeAddr("otherTaker");
        vm.expectRevert(abi.encodeWithSelector(GraceSaleFacet.GraceSaleFillRefused.selector, loanId, uint8(2)));
        GraceSaleFacet(address(diamond)).requireIntentFillAllowed(loanId, other, floor * 2);

        sanctionsList.setFlagged(taker, true);
        assertTrue(GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId).namedTakerRefused, "the holder is told");
        _fund(floor * 2);
        SwapToRepayIntentFacet.FusionOrderRead memory r = _read(loanId);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, taker));
        _fillRead(r);
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Active), "nothing settled");
    }

    /// @notice A flagged holder cannot post a sale; nor can a holder name a
    ///         flagged buyer.
    function test_flaggedHolder_cannotPost_norNameAFlaggedBuyer() public {
        uint256 loanId = _openAllowed();
        address holder = _borrower(loanId);
        uint256 floor = _floor(loanId);
        GraceSaleFacet.HolderOrder memory p = _holderOrder(loanId, _collateral(loanId), floor * 2, floor, address(0));

        sanctionsList.setFlagged(holder, true);
        vm.prank(holder);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, holder));
        GraceSaleFacet(address(diamond)).postGraceSale(loanId, p);
        sanctionsList.setFlagged(holder, false);

        address flaggedBuyer = makeAddr("flaggedBuyer");
        sanctionsList.setFlagged(flaggedBuyer, true);
        p = _holderOrder(loanId, _collateral(loanId), floor * 2, floor, flaggedBuyer);
        vm.prank(holder);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, flaggedBuyer));
        GraceSaleFacet(address(diamond)).postGraceSale(loanId, p);
    }

    /// @notice A loan whose terms do not allow a sale before default refuses
    ///         the sale by name; the switch off refuses posting.
    function test_termOff_refused_switchOff_refused() public {
        uint256 loanId = _openKind(++_seed, 0);
        uint256 floor = _floor(loanId);
        GraceSaleFacet.HolderOrder memory p = _holderOrder(loanId, _collateral(loanId), floor * 2, floor, address(0));
        vm.prank(_borrower(loanId));
        vm.expectRevert(abi.encodeWithSelector(GraceSaleFacet.GraceSaleNotAllowed.selector, loanId));
        GraceSaleFacet(address(diamond)).postGraceSale(loanId, p);

        GraceSaleFacet(address(diamond)).setGraceSaleEnabled(false);
        vm.prank(_borrower(loanId));
        vm.expectRevert(GraceSaleFacet.GraceSaleDisabled.selector);
        GraceSaleFacet(address(diamond)).postGraceSale(loanId, p);
    }

    // ═════════════════════════════════════════════════════════════════════
    //  The fill rule every intent fill runs
    // ═════════════════════════════════════════════════════════════════════

    /// @notice A flagged taker is refused on the grace route.
    function test_flaggedTaker_refused_graceRoute() public {
        uint256 loanId = _openAllowed();
        uint256 floor = _floor(loanId);
        _postHolder(loanId, _collateral(loanId), floor * 2, floor * 2, address(0));
        sanctionsList.setFlagged(taker, true);
        _fund(floor * 2);
        SwapToRepayIntentFacet.FusionOrderRead memory r = _read(loanId);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, taker));
        _fillRead(r);
    }

    /// @notice A flagged taker is refused on the repay-with-collateral route
    ///         too: the screen is in the shared pre-hook.
    function test_flaggedTaker_refused_repayWithCollateralRoute() public {
        uint256 loanId = _openKind(++_seed, 0);
        SwapToRepayIntentFacet.FusionOrderRead memory r = _commitSwap(loanId);
        sanctionsList.setFlagged(taker, true);
        _fund(r.takerAmount);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, taker));
        lopFill.fillContractOrderParsed(_orderOf(r), "", r.makerAmount, taker, r.extension, "");
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Active), "nothing settled");
    }

    /// @notice A list that cannot be read refuses the fill (fail closed).
    function test_unreadableList_refusesTheFill() public {
        uint256 loanId = _openKind(++_seed, 0);
        SwapToRepayIntentFacet.FusionOrderRead memory r = _commitSwap(loanId);
        sanctionsList.setRevertOnRead(true);
        _fund(r.takerAmount);
        vm.prank(taker);
        vm.expectRevert();
        lopFill.fillContractOrderParsed(_orderOf(r), "", r.makerAmount, taker, r.extension, "");
        sanctionsList.setRevertOnRead(false);
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Active), "nothing settled");
    }

    /// @notice The pre-hook re-checks at every fill that the order pays the
    ///         Diamond and sells from the loan's vault.
    function test_preHook_wrongReceiverOrMaker_refusedByName() public {
        uint256 loanId = _openKind(++_seed, 0);
        SwapToRepayIntentFacet.FusionOrderRead memory r = _commitSwap(loanId);
        bytes32 orderHash = lopFill.hashOrder(_orderOf(r));
        IOrderMixin.Order memory o = _orderOf(r);

        address stranger = makeAddr("stranger");
        o.receiver = LopAddress.wrap(uint256(uint160(stranger)));
        vm.prank(address(lopFill));
        vm.expectRevert(
            abi.encodeWithSelector(LibSwapToRepayIntentSettlement.IntentFillReceiverNotDiamond.selector, stranger)
        );
        IntentDispatchFacet(address(diamond)).preInteraction(o, r.extension, orderHash, taker, r.makerAmount, r.takerAmount, r.makerAmount, "");

        o = _orderOf(r);
        o.maker = LopAddress.wrap(uint256(uint160(stranger)));
        address vault = _vaultOf(loanId);
        vm.prank(address(lopFill));
        vm.expectRevert(
            abi.encodeWithSelector(LibSwapToRepayIntentSettlement.IntentFillMakerNotVault.selector, stranger, vault)
        );
        IntentDispatchFacet(address(diamond)).preInteraction(o, r.extension, orderHash, taker, r.makerAmount, r.takerAmount, r.makerAmount, "");
    }

    /// @notice Fee-on-transfer collateral (the sender pays) reverts a grace
    ///         fill whole; nothing settles.
    function test_feeOnTransferCollateral_revertsTheGraceFill() public {
        uint256 loanId = _openAllowed();
        uint256 floor = _floor(loanId);
        _postHolder(loanId, _collateral(loanId), floor * 2, floor * 2, address(0));
        OddCallbackERC20 odd = _makeOdd(weth);
        odd.setFee(100, true);
        _fund(floor * 2);
        SwapToRepayIntentFacet.FusionOrderRead memory r = _read(loanId);
        vm.expectRevert();
        _fillRead(r);
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Active), "nothing settled");
    }

    /// @notice Gas: the grace fill, with the added screen and checks, stays
    ///         well inside a block.
    function test_gas_graceFill() public {
        uint256 loanId = _openAllowed();
        uint256 floor = _floor(loanId);
        _postHolder(loanId, _collateral(loanId), floor * 2, floor * 2, address(0));
        _fund(floor * 2);
        SwapToRepayIntentFacet.FusionOrderRead memory r = _read(loanId);
        uint256 g = gasleft();
        _fillRead(r);
        uint256 used = g - gasleft();
        emit log_named_uint("grace fill gas", used);
        assertLt(used, 2_500_000, "the fill fits");
    }

    // ═════════════════════════════════════════════════════════════════════
    //  The sale anyone may post, and the grace end
    // ═════════════════════════════════════════════════════════════════════

    /// @notice The sale by anyone opens only inside the grace period; the
    ///         holder's opt-out refuses it.
    function test_byAnyone_onlyInGrace_andOptOutRefuses() public {
        uint256 loanId = _openAllowed();
        (uint256 dueAt, uint256 graceEnd,,,,,) = GraceSaleFacet(address(diamond)).graceSaleWindow(loanId);
        (uint256 salt, uint256 traits, bytes memory ext) = _anyoneArgs(loanId);
        vm.expectRevert(abi.encodeWithSelector(GraceSaleFacet.GraceSaleNotInGrace.selector, dueAt, graceEnd));
        GraceSaleFacet(address(diamond)).postGraceSaleByAnyone(loanId, salt, traits, ext);

        vm.warp(dueAt + 1);
        address holder = _borrower(loanId);
        vm.prank(holder);
        NFTPrepayListingFacet(address(diamond)).optOutOfAutoList(loanId);
        (salt, traits, ext) = _anyoneArgs(loanId);
        vm.expectRevert(abi.encodeWithSelector(GraceSaleFacet.GraceSaleOptedOut.selector, loanId));
        GraceSaleFacet(address(diamond)).postGraceSaleByAnyone(loanId, salt, traits, ext);
    }

    /// @notice The last second before the grace end: the order by anyone fills
    ///         and closes the loan; a default is refused then.
    function test_byAnyone_lastSecondBeforeGraceEnd_fillsAndDefaultRefused() public {
        uint256 loanId = _openAllowed();
        (uint256 dueAt, uint256 graceEnd,,,,,) = GraceSaleFacet(address(diamond)).graceSaleWindow(loanId);
        vm.warp(dueAt + 1);
        _postByAnyone(loanId);

        vm.warp(graceEnd - 1);
        LibSwap.AdapterCall[] memory route = _workingRoute();
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.IntentPending.selector, loanId));
        DefaultedFacet(address(diamond)).triggerDefault(loanId, 0, route);

        GraceSaleQuoteFacet.GraceSaleView memory v = GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId);
        uint256 least = v.guardedBound > v.floorNow ? v.guardedBound : v.floorNow;
        assertEq(v.priceNow, least, "the order asks the floor, or the guarded bound above it");
        _fillGrace(loanId, v.priceNow);
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Repaid), "the fill repaid the loan");
    }

    /// @notice The first second after the grace end: the fill is refused and
    ///         the default goes ahead, taking the order down.
    function test_byAnyone_afterGraceEnd_fillRefused_defaultTearsDown() public {
        uint256 loanId = _openAllowed();
        (uint256 dueAt, uint256 graceEnd,,,,,) = GraceSaleFacet(address(diamond)).graceSaleWindow(loanId);
        vm.warp(dueAt + 1);
        _postByAnyone(loanId);

        vm.warp(graceEnd + 1);
        GraceSaleQuoteFacet.GraceSaleView memory v = GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId);
        vm.expectRevert(abi.encodeWithSelector(GraceSaleFacet.GraceSaleFillRefused.selector, loanId, uint8(1)));
        GraceSaleFacet(address(diamond)).requireIntentFillAllowed(loanId, taker, v.priceNow);

        uint256 sell = defaultQuote(address(diamond), loanId);
        vm.prank(makeAddr("defaulter"));
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sell, _workingRoute());
        assertTrue(_status(loanId) != LibVaipakam.LoanStatus.Active, "the loan defaulted");
        assertFalse(GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId).live, "the order is gone");
    }

    // ═════════════════════════════════════════════════════════════════════
    //  The order by anyone follows the default the loan would take
    // ═════════════════════════════════════════════════════════════════════

    /// @notice A default that would sell: the lot is sized to need for the
    ///         floor at the order's end, not the whole collateral; the fill
    ///         repays the loan and the rest stays collateral, returned to the
    ///         borrower side's vault.
    function test_byAnyone_saleRoute_lotSizedToNeed_restStays() public {
        uint256 loanId = _inGrace();
        uint256 pledged = _collateral(loanId);
        vm.recordLogs();
        _postByAnyone(loanId);
        GraceSaleQuoteFacet.GraceSaleView memory v = GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId);
        assertEq(v.route, uint8(LibDefaultRoute.Route.Sale), "the route read is stated");
        assertEq(v.sizing, uint8(LibGraceSale.LotSizing.SizedToNeed), "the sizing is stated");
        assertLt(v.lot, pledged, "only what is needed is offered");
        assertEq(v.startPrice, 0, "a sized order sits at the floor");
        assertGe(v.priceNow, v.floorNow, "never below the floor");
        assertGe(v.priceNow, v.guardedBound, "never below the guarded bound");
        assertGt(v.guardedBound, 0, "the guard vouches a price");

        uint256 vault = IERC20(weth).balanceOf(_vaultOf(loanId));
        _fillGrace(loanId, v.priceNow);
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Repaid), "the fill repaid the loan");
        assertEq(IERC20(weth).balanceOf(taker), v.lot, "the taker has only the sized lot");
        assertEq(IERC20(weth).balanceOf(_vaultOf(loanId)), vault - v.lot, "the rest stays in the vault");
    }

    /// @notice A priced pair with no hourly checkpoints is not calm: no order
    ///         by anyone may be posted.
    function test_byAnyone_noCheckpoints_refused() public {
        uint256 loanId = _inGrace();
        (uint256 salt, uint256 traits, bytes memory ext) = _anyoneArgs(loanId);
        vm.expectRevert(abi.encodeWithSelector(GraceSaleQuoteFacet.GraceSalePairNotCalm.selector, loanId, uint8(1)));
        GraceSaleFacet(address(diamond)).postGraceSaleByAnyone(loanId, salt, traits, ext);
    }

    /// @notice A default that would be refused (opened illiquid, no consent
    ///         from both): no order by anyone.
    function test_byAnyone_defaultRefused_noOrder() public {
        uint256 loanId = _inGrace();
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        l.collateralLiquidity = LibVaipakam.LiquidityStatus.Illiquid;
        l.riskAndTermsConsentFromBoth = false;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        _checkpoints();
        (uint256 salt, uint256 traits, bytes memory ext) = _anyoneArgs(loanId);
        vm.expectRevert(abi.encodeWithSelector(GraceSaleQuoteFacet.GraceSaleDefaultRefused.selector, loanId));
        GraceSaleFacet(address(diamond)).postGraceSaleByAnyone(loanId, salt, traits, ext);
    }

    /// @notice A distrusted price on either leg: no order by anyone.
    function test_byAnyone_priceDistrusted_noOrder() public {
        uint256 loanId = _inGrace();
        _checkpoints();
        _mockStatus(weth, OracleFacet.PriceStatus.Divergent);
        (uint256 salt, uint256 traits, bytes memory ext) = _anyoneArgs(loanId);
        vm.expectRevert(abi.encodeWithSelector(LibGraceSale.GraceSalePriceDistrusted.selector, loanId, weth, false));
        GraceSaleFacet(address(diamond)).postGraceSaleByAnyone(loanId, salt, traits, ext);
    }

    /// @notice A loan priced at opening whose collateral has no price now: its
    ///         default waits for one, so anyone's order does too (#5020).
    function test_byAnyone_pricedLoanMissingPrice_noOrder() public {
        uint256 loanId = _inGrace();
        _checkpoints();
        _mockStatus(weth, OracleFacet.PriceStatus.Unavailable);
        (uint256 salt, uint256 traits, bytes memory ext) = _anyoneArgs(loanId);
        vm.expectRevert(abi.encodeWithSelector(LibGraceSale.GraceSalePriceDistrusted.selector, loanId, weth, true));
        GraceSaleFacet(address(diamond)).postGraceSaleByAnyone(loanId, salt, traits, ext);
    }

    /// @notice A loan agreed as unpriced, with no price for the collateral:
    ///         its default moves the collateral in kind, so the order is the
    ///         whole lot at the floor.
    function test_byAnyone_unpriced_wholeLotAtFloor() public {
        uint256 loanId = _inGrace();
        _makeInKind(loanId);
        _mockStatus(weth, OracleFacet.PriceStatus.Unavailable);
        (uint256 salt, uint256 traits, bytes memory ext) = _anyoneArgs(loanId);
        vm.prank(makeAddr("anyPoster"));
        GraceSaleFacet(address(diamond)).postGraceSaleByAnyone(loanId, salt, traits, ext);
        GraceSaleQuoteFacet.GraceSaleView memory v = GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId);
        assertEq(v.route, uint8(LibDefaultRoute.Route.InKind), "in-kind route read");
        assertEq(v.sizing, uint8(LibGraceSale.LotSizing.WholeLotAtFloor), "whole lot at the floor");
        assertEq(v.lot, _collateral(loanId), "the whole lot");
        assertEq(v.guardedBound, 0, "no price vouched, no bound");
        assertEq(v.priceNow, v.floorNow, "it asks the floor");
    }

    /// @notice A default that would move the collateral in kind, with a
    ///         vouched price: the whole lot, starting at the higher of its
    ///         value now and at the last checkpoint, falling toward the floor
    ///         but never below the guarded bound.
    function test_byAnyone_inKind_wholeLotFallsFromTheHigherValue() public {
        uint256 loanId = _inGrace();
        _makeInKind(loanId);
        _checkpoints();
        // The price eases 1% after the checkpoints (still calm).
        mockOraclePrice(weth, 0.99e8, 8);
        _postByAnyoneNoCheckpoint(loanId);
        GraceSaleQuoteFacet.GraceSaleView memory v = GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId);
        uint256 pledged = _collateral(loanId);
        assertEq(v.route, uint8(LibDefaultRoute.Route.InKind), "in-kind route read");
        assertEq(v.sizing, uint8(LibGraceSale.LotSizing.WholeLotFalling), "whole lot, falling");
        assertEq(v.lot, pledged, "the whole lot");
        assertEq(v.startPrice, pledged, "starts at the checkpoint value, the higher one");
        assertEq(v.priceNow, v.startPrice, "at posting it asks the start");

        vm.warp(v.endTime);
        v = GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId);
        assertGt(v.guardedBound, v.floorNow, "fixture-live: the bound is above the floor");
        assertEq(v.priceNow, v.guardedBound, "at the end, the guarded bound holds");
        vm.expectRevert(abi.encodeWithSelector(GraceSaleFacet.GraceSaleFillRefused.selector, loanId, uint8(3)));
        GraceSaleFacet(address(diamond)).requireIntentFillAllowed(loanId, taker, v.guardedBound - 1);
        GraceSaleFacet(address(diamond)).requireIntentFillAllowed(loanId, taker, v.guardedBound);

        // Distrusted at fill: nothing sells until the price is agreed again.
        _mockStatus(weth, OracleFacet.PriceStatus.Divergent);
        v = GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId);
        assertTrue(v.priceWaits, "distrusted: the order waits for a price");
        vm.expectRevert(abi.encodeWithSelector(LibGraceSale.GraceSalePriceDistrusted.selector, loanId, weth, false));
        GraceSaleFacet(address(diamond)).requireIntentFillAllowed(loanId, taker, v.startPrice);
    }

    /// @notice A whole-lot order stops once the loan's default would sell:
    ///         the fill is refused by name (code 4).
    function test_byAnyone_wholeLot_refusedOnceDefaultWouldSell() public {
        uint256 loanId = _inGrace();
        _makeInKind(loanId);
        _postByAnyone(loanId);
        GraceSaleQuoteFacet.GraceSaleView memory v = GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId);
        GraceSaleFacet(address(diamond)).requireIntentFillAllowed(loanId, taker, v.priceNow);

        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        l.collateralLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        vm.expectRevert(abi.encodeWithSelector(GraceSaleFacet.GraceSaleFillRefused.selector, loanId, uint8(4)));
        GraceSaleFacet(address(diamond)).requireIntentFillAllowed(loanId, taker, v.priceNow);
    }

    /// @notice One live order per loan: a second order by anyone is refused
    ///         while the first is live.
    function test_byAnyone_oneLiveOrder() public {
        uint256 loanId = _inGrace();
        _postByAnyone(loanId);
        (uint256 salt, uint256 traits, bytes memory ext) = _anyoneArgs(loanId);
        vm.expectRevert();
        GraceSaleFacet(address(diamond)).postGraceSaleByAnyone(loanId, salt, traits, ext);
    }

    /// @notice Inside a sequencer outage's recovery window an order by anyone
    ///         is neither posted nor filled (code 5); once the window ends it
    ///         fills. The holder keeps the recovery time.
    function test_byAnyone_sequencerRecovery_noPostNoFill() public {
        uint256 loanId = _inGraceByAnyone();
        uint256 windowEnd = vm.getBlockTimestamp() + 30 minutes;
        _mockOutage(vm.getBlockTimestamp() - 10 minutes, windowEnd);
        (,, uint64 deadline,,,,) = GraceSaleFacet(address(diamond)).graceSaleWindow(loanId);
        vm.expectRevert(abi.encodeWithSelector(GraceSaleQuoteFacet.GraceSaleSequencerRecovering.selector, loanId));
        GraceSaleQuoteFacet(address(diamond)).planGraceSaleByAnyone(loanId, deadline);

        SwapToRepayIntentFacet.FusionOrderRead memory r = _read(loanId);
        _fund(r.takerAmount * 2); // the price now is above the order's least
        vm.expectRevert(abi.encodeWithSelector(GraceSaleFacet.IntentFillDuringOutage.selector, loanId));
        _fillRead(r);

        _mockOutage(0, 0);
        _fillRead(r);
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Repaid), "fills once the window ends");
    }

    /// @notice An order by anyone is a forced close: the borrower locking
    ///         their positions does not stop it (the holder's own order waits).
    function test_byAnyone_heldBorrower_stillFills() public {
        uint256 loanId = _inGraceByAnyone();
        address borrower = _borrower(loanId);
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).lock();
        assertTrue(LibTestPositionNFT.core(address(diamond)).isLocked(borrower), "fixture-live: the borrower is locked");
        _fillGrace(loanId, GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId).priceNow);
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Repaid), "the lock does not stop it");
    }

    // ═════════════════════════════════════════════════════════════════════
    //  The forced-order record lives exactly as long as its commit
    // ═════════════════════════════════════════════════════════════════════

    /// @notice Security condition 1: the by-anyone record is gone on every
    ///         path that ends its commit (cancel, repayment teardown, default,
    ///         fill), and a later commit by the holder starts without it.
    function test_forcedRecord_endsWithItsCommit_onEveryPath() public {
        // Holder's cancel, then the holder's own replacement order.
        uint256 a = _inGraceByAnyone();
        vm.prank(_borrower(a));
        GraceSaleFacet(address(diamond)).cancelGraceSale(a);
        _assertNoRecord(a);
        _commitSwap(a);
        _assertNoRecord(a);

        // Repayment teardown.
        uint256 b = _inGraceByAnyone();
        address holder = _borrower(b);
        ERC20Mock(usdc).mint(holder, 10_000e18);
        uint256 principal = LoanFacet(address(diamond)).getLoanDetails(b).principal;
        vm.prank(holder);
        RepayFacet(address(diamond)).repayPartial(b, principal / 4);
        _assertNoRecord(b);

        // Fill.
        uint256 c = _inGraceByAnyone();
        _fillGrace(c, GraceSaleQuoteFacet(address(diamond)).getGraceSale(c).priceNow);
        _assertNoRecord(c);

        // Default after the grace end force-cancels the commit.
        uint256 d = _inGraceByAnyone();
        (, uint256 graceEnd,,,,,) = GraceSaleFacet(address(diamond)).graceSaleWindow(d);
        vm.warp(graceEnd + 1);
        uint256 sell = defaultQuote(address(diamond), d);
        DefaultedFacet(address(diamond)).triggerDefault(d, sell, _workingRoute());
        _assertNoRecord(d);
    }

    /// @notice Security condition 2: once an order by anyone is gone, the
    ///         holder's own order is a holder step again. Under a lock both the
    ///         fill's pre-hook and the vault guard's grant check refuse it.
    function test_afterForcedOrder_holdersOwnOrder_stillGuarded() public {
        _afterForcedOrder_holdersOwnOrder_stillGuarded(false);
    }

    /// @dev The same with the vault locked and the platform side not applied.
    function test_afterForcedOrder_holdersOwnOrder_stillGuarded_vaultLocked() public {
        _afterForcedOrder_holdersOwnOrder_stillGuarded(true);
    }

    function _afterForcedOrder_holdersOwnOrder_stillGuarded(bool vaultLock) internal {
        uint256 loanId = _inGraceByAnyone();
        address borrower = _borrower(loanId);
        vm.prank(borrower);
        GraceSaleFacet(address(diamond)).cancelGraceSale(loanId);
        SwapToRepayIntentFacet.FusionOrderRead memory r = _commitSwap(loanId);
        LibTestProtection.hold(address(diamond), borrower, vaultLock);

        _fund(r.takerAmount);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrower));
        _fillRead(r);

        VaultOutflowTypes.Grant memory g = VaultOutflowTypes.Grant({
            kind: VaultOutflowTypes.AssetKind.ERC20,
            asset: weth,
            tokenId: 0,
            amount: r.makerAmount,
            spender: address(lopFill),
            class_: VaultOutflowTypes.GrantClass.OrderTaker,
            lienClass: LibVaultLienTypes.COLLATERAL,
            ref: loanId
        });
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrower));
        TestMutatorFacet(address(diamond)).checkGrantRaw(borrower, g);
        // While an order by anyone was live the same grant passed; that is
        // shown by the fill under a lock in test_byAnyone_heldBorrower_stillFills.
    }

    /// @notice An account whose controller was replaced has its position held
    ///         for good: its manager can't post the holder's own order.
    ///         Anyone still posts.
    function test_managerOfAHeldAccount_postsNoOrder() public {
        uint256 loanId = _inGrace();
        address account = _borrower(loanId);
        address manager = makeAddr("newController");
        address vault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(account);
        GraceSaleFacet.HolderOrder memory p =
            _holderOrder(loanId, _collateral(loanId), _floor(loanId) * 2, _floor(loanId), address(0));
        vm.mockCall(
            vault, abi.encodeWithSignature("protectionCore()"), abi.encode(true, false, uint32(2 days), manager, true)
        );

        vm.prank(account);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        GraceSaleFacet(address(diamond)).postGraceSale(loanId, p);
        vm.prank(manager);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, account));
        GraceSaleFacet(address(diamond)).postGraceSale(loanId, p);

        _postByAnyone(loanId);
        assertTrue(GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId).byAnyone, "anyone still posts");
    }

    /// @notice A listing or an order of the holder's side gets no grant over a
    ///         replaced account's vault, whoever fills it.
    /// @custom:spec VLT-455 extra
    function test_replacedAccount_noGrantForAnOrderOrAListing() public {
        uint256 loanId = _inGrace();
        address account = _borrower(loanId);
        VaultOutflowTypes.Grant memory g = VaultOutflowTypes.Grant({
            kind: VaultOutflowTypes.AssetKind.ERC20,
            asset: weth,
            tokenId: 0,
            amount: 1,
            spender: address(lopFill),
            class_: VaultOutflowTypes.GrantClass.OrderTaker,
            lienClass: LibVaultLienTypes.COLLATERAL,
            ref: loanId
        });
        LibTestProtection.mockReplaced(address(diamond), account, makeAddr("newController"));
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, account));
        TestMutatorFacet(address(diamond)).checkGrantRaw(account, g);
    }

    /// @notice The repayment previews answer as the entries do: an order by
    ///         anyone does not refuse them (the entry takes it down); the
    ///         holder's own order does (`IntentPending`).
    function test_previews_matchTheEntries_aroundAnOrderByAnyone() public {
        uint256 loanId = _inGraceByAnyone();
        address holder = _borrower(loanId);
        bytes memory pending = abi.encodeWithSelector(IVaipakamErrors.IntentPending.selector, loanId);
        uint256 principal = LoanFacet(address(diamond)).getLoanDetails(loanId).principal;

        assertEq(RepayPeriodicFacet(address(diamond)).previewPartialRepay(loanId, principal / 4, address(this)).refusal, "",
            "partial: an order by anyone does not refuse");
        // The vault-asset preview states the caller's own refusals over the
        // loan's; its full-repayment figure is sized only when the loan-level
        // check (the one IntentPending lives in) passes.
        assertGt(VaultAssetRepayFacet(address(diamond)).previewRepayWithVaultAsset(
            loanId, holder, weth, 1e18, 0, true, 0).needed, 0, "vault-asset full: an order by anyone does not refuse");

        vm.prank(holder);
        GraceSaleFacet(address(diamond)).cancelGraceSale(loanId);
        _commitSwap(loanId);
        assertEq(RepayPeriodicFacet(address(diamond)).previewPartialRepay(loanId, principal / 4, address(this)).refusal, pending,
            "partial: the holder's own order refuses");
        assertEq(VaultAssetRepayFacet(address(diamond)).previewRepayWithVaultAsset(
            loanId, holder, weth, 1e18, 0, true, 0).needed, 0, "vault-asset full: the holder's own order refuses");
    }

    // ═════════════════════════════════════════════════════════════════════
    //  Every refusal, event and read by name
    // ═════════════════════════════════════════════════════════════════════

    /// @notice The holder's own order is posted only while its fill could take
    ///         the lot: a newly held side is refused with the time the window
    ///         read states; an order by anyone never waits.
    function test_holderOrder_waitsWhileNewlyHeld_anyoneDoesNot() public {
        uint256 loanId = _inGrace();
        uint256 floor = _floor(loanId);
        address holder = makeAddr("newBorrowerSide");
        vm.prank(holder);
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(holder);
        LibTestPositionNFT.move(
            address(diamond), LoanFacet(address(diamond)).getLoanDetails(loanId).borrowerTokenId, holder
        );
        uint256 opensAt = vm.getBlockTimestamp() + 1 days;
        (,,,,,, uint256 stated) = GraceSaleFacet(address(diamond)).graceSaleWindow(loanId);
        assertEq(stated, opensAt, "the window states when the holder may post");

        GraceSaleFacet.HolderOrder memory p =
            _holderOrder(loanId, _collateral(loanId), floor * 2, floor, address(0));
        vm.prank(holder);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.BorrowerSideNewlyHeld.selector, loanId, opensAt));
        GraceSaleFacet(address(diamond)).postGraceSale(loanId, p);

        _postByAnyone(loanId);
        assertGt(
            SwapToRepayIntentFacet(address(diamond)).getIntentCommit(loanId).makerAmount, 0,
            "an order by anyone does not wait"
        );
    }

    /// @notice A locked holder reads as never open, and its order is refused.
    function test_holderOrder_refusedWhileLocked() public {
        uint256 loanId = _inGrace();
        uint256 floor = _floor(loanId);
        address holder = _borrower(loanId);
        GraceSaleFacet.HolderOrder memory p =
            _holderOrder(loanId, _collateral(loanId), floor * 2, floor, address(0));
        LibTestProtection.hold(address(diamond), holder, true);
        (,,,,,, uint256 stated) = GraceSaleFacet(address(diamond)).graceSaleWindow(loanId);
        assertEq(stated, type(uint256).max, "locked");
        vm.prank(holder);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, holder));
        GraceSaleFacet(address(diamond)).postGraceSale(loanId, p);
    }

    function test_names_holderPostingRefusals() public {
        uint256 loanId = _inGrace();
        uint256 floor = _floor(loanId);
        uint256 coll = _collateral(loanId);
        address holder = _borrower(loanId);
        GraceSaleFacet.HolderOrder memory p;

        p = _holderOrder(loanId, 0, floor * 2, floor, address(0));
        vm.prank(holder);
        vm.expectRevert(abi.encodeWithSelector(GraceSaleFacet.GraceSaleLot.selector, 0, coll));
        GraceSaleFacet(address(diamond)).postGraceSale(loanId, p);

        p = _holderOrder(loanId, coll, 0, 0, address(0));
        vm.prank(holder);
        vm.expectRevert(abi.encodeWithSelector(GraceSaleFacet.GraceSalePrices.selector, 0, 0));
        GraceSaleFacet(address(diamond)).postGraceSale(loanId, p);

        p = _holderOrder(loanId, coll, floor * 2, floor, address(0));
        (, uint256 graceEnd,,,,,) = GraceSaleFacet(address(diamond)).graceSaleWindow(loanId);
        p.deadline = uint64(graceEnd);
        vm.prank(holder);
        vm.expectRevert(abi.encodeWithSelector(GraceSaleFacet.GraceSaleWindow.selector, graceEnd, graceEnd));
        GraceSaleFacet(address(diamond)).postGraceSale(loanId, p);

        p = _holderOrder(loanId, coll, floor * 2, floor, address(0));
        p.namedTaker = makeAddr("someoneElse");
        vm.prank(holder);
        vm.expectRevert(abi.encodeWithSelector(GraceSaleFacet.GraceSaleNamedTakerMismatch.selector, p.namedTaker));
        GraceSaleFacet(address(diamond)).postGraceSale(loanId, p);

        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        l.collateralAssetType = LibVaipakam.AssetType.ERC721;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        p = _holderOrder(loanId, coll, floor * 2, floor, address(0));
        vm.prank(holder);
        vm.expectRevert(abi.encodeWithSelector(GraceSaleFacet.GraceSaleUnsupportedLoan.selector, loanId));
        GraceSaleFacet(address(diamond)).postGraceSale(loanId, p);
    }

    function test_names_notLive_wholeLotOnly_andTheReads() public {
        uint256 loanId = _inGrace();
        vm.prank(_borrower(loanId));
        vm.expectRevert(abi.encodeWithSelector(GraceSaleFacet.GraceSaleNotLive.selector, loanId));
        GraceSaleFacet(address(diamond)).cancelGraceSale(loanId);
        IOrderMixin.Order memory none;
        vm.expectRevert(abi.encodeWithSelector(GraceSaleQuoteFacet.GraceSaleNotLive.selector, 0));
        GraceSaleQuoteFacet(address(diamond)).getTakingAmount(none, "", bytes32(uint256(1)), taker, 1, 1, "");

        _checkpoints();
        (,, uint64 deadline,,,,) = GraceSaleFacet(address(diamond)).graceSaleWindow(loanId);
        GraceSaleQuoteFacet.AnyonePlan memory plan =
            GraceSaleQuoteFacet(address(diamond)).planGraceSaleByAnyone(loanId, deadline);
        assertGt(plan.lot, 0, "AnyonePlan: a lot");

        vm.recordLogs();
        _postByAnyoneNoCheckpoint(loanId);
        bytes32 orderHash = _postedHash();
        GraceSaleQuoteFacet.GraceSaleView memory v = GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId);
        assertTrue(v.live && v.byAnyone, "GraceSaleView: the live order by anyone");
        assertEq(v.lot, plan.lot, "GraceSaleView: the planned lot");

        vm.expectRevert(abi.encodeWithSelector(GraceSaleQuoteFacet.GraceSaleWholeLotOnly.selector, v.lot - 1, v.lot));
        GraceSaleQuoteFacet(address(diamond)).getTakingAmount(none, "", orderHash, taker, v.lot - 1, v.lot, "");
    }

    function test_names_events() public {
        vm.expectEmit(address(diamond));
        emit GraceSaleFacet.GraceSaleEnabledSet(false);
        GraceSaleFacet(address(diamond)).setGraceSaleEnabled(false);
        GraceSaleFacet(address(diamond)).setGraceSaleEnabled(true);

        uint256 a = _inGraceByAnyone();
        address holder = _borrower(a);
        vm.expectEmit(true, false, true, true, address(diamond));
        emit GraceSaleFacet.GraceSaleOrderEnded(a, bytes32(0), LibLiveOrder.OrderEnd.CancelledByHolder, holder);
        vm.prank(holder);
        GraceSaleFacet(address(diamond)).cancelGraceSale(a);

        uint256 b = _inGraceByAnyone();
        holder = _borrower(b);
        ERC20Mock(usdc).mint(holder, 10_000e18);
        uint256 principal = LoanFacet(address(diamond)).getLoanDetails(b).principal;
        vm.expectEmit(true, false, true, true, address(diamond));
        emit GraceSaleFacet.GraceSaleOrderEnded(b, bytes32(0), LibLiveOrder.OrderEnd.RepaidInPart, holder);
        vm.prank(holder);
        RepayFacet(address(diamond)).repayPartial(b, principal / 4);
    }

    // ═════════════════════════════════════════════════════════════════════
    //  Repayment and cure take an order by anyone down
    // ═════════════════════════════════════════════════════════════════════

    function test_byAnyone_fullRepay_tearsItDown() public {
        uint256 loanId = _inGraceByAnyone();
        address holder = _borrower(loanId);
        ERC20Mock(usdc).mint(holder, 10_000e18);
        vm.prank(holder);
        RepayFacet(address(diamond)).repayLoan(loanId);
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Repaid), "repaid");
        assertFalse(GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId).live, "the order is gone");
    }

    function test_byAnyone_partialRepay_tearsItDown() public {
        uint256 loanId = _inGraceByAnyone();
        address holder = _borrower(loanId);
        ERC20Mock(usdc).mint(holder, 10_000e18);
        uint256 principal = LoanFacet(address(diamond)).getLoanDetails(loanId).principal;
        vm.prank(holder);
        RepayFacet(address(diamond)).repayPartial(loanId, principal / 4);
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Active), "still open");
        assertFalse(GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId).live, "the order is gone");
        vm.expectRevert(abi.encodeWithSelector(SwapToRepayIntentFacet.IntentNoCommit.selector, loanId));
        SwapToRepayIntentFacet(address(diamond)).getIntentCommit(loanId);
    }

    function test_byAnyone_addCollateral_tearsItDown() public {
        uint256 loanId = _inGraceByAnyone();
        address holder = _borrower(loanId);
        ERC20Mock(weth).mint(holder, 1e18);
        vm.startPrank(holder);
        IERC20(weth).approve(address(diamond), 1e18);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, 1e18);
        vm.stopPrank();
        assertFalse(GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId).live, "the order is gone");
    }

    /// @notice A standing repayment that is due and funded runs although
    ///         anyone posted a grace order first: the order gives way, as it
    ///         does to a repayment by hand, and the exact due is drawn.
    function test_byAnyone_standingRepayment_runsAndTearsItDown() public {
        (uint256 loanId, uint256 b) = _borrowingInGrace(0, false, true);
        address holder = _borrower(loanId);
        _fundReserve(holder, b, 0, usdc, 10_000e18);
        _postByAnyone(loanId);
        vm.prank(makeAddr("runner"));
        StandingInstructionFacet(address(diamond)).runPayments(b);
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Repaid), "repaid from the reserve");
        assertFalse(GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId).live, "the order is gone");
    }

    /// @notice The standing interest payment too: the loan stays open and the
    ///         order is gone.
    function test_byAnyone_standingInterest_runsAndTearsItDown() public {
        (uint256 loanId, uint256 b) = _borrowingInGrace(0, true, false);
        address holder = _borrower(loanId);
        _fundReserve(holder, b, 0, usdc, 10_000e18);
        _postByAnyone(loanId);
        vm.recordLogs();
        vm.prank(makeAddr("runner"));
        StandingInstructionFacet(address(diamond)).runPayments(b);
        assertTrue(_sawEvent(StandingInstructionFacet.InterestPaidFromReserve.selector), "the interest was paid");
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Active), "still open");
        _assertNoOrder(loanId);
    }

    /// @notice And the standing collateral top-up.
    function test_byAnyone_standingTopUp_runsAndTearsItDown() public {
        (uint256 loanId, uint256 b) = _borrowingInGrace(1.3e18, false, false);
        address holder = _borrower(loanId);
        _fundReserve(holder, b, 1, weth, 100e18);
        _postByAnyone(loanId);
        uint256 before = _collateral(loanId);
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId), abi.encode(1.2e18)
        );
        vm.prank(makeAddr("runner"));
        StandingInstructionFacet(address(diamond)).runCollateralTopUp(b);
        assertGt(_collateral(loanId), before, "topped up");
        _assertNoOrder(loanId);
    }

    /// @notice The holder's own order still skips a standing repayment.
    function test_holdersOwnOrder_standingRepaymentSkips() public {
        (uint256 loanId, uint256 b) = _borrowingInGrace(0, false, true);
        address holder = _borrower(loanId);
        _fundReserve(holder, b, 0, usdc, 10_000e18);
        uint256 floor = _floor(loanId);
        _postHolder(loanId, _collateral(loanId), floor * 2, floor * 2, address(0));
        vm.recordLogs();
        StandingInstructionFacet(address(diamond)).runPayments(b);
        assertTrue(_sawEvent(StandingInstructionFacet.StandingInstructionSkipped.selector), "skipped");
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Active), "nothing paid");
        assertTrue(GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId).live, "the holder's order stands");
    }

    /// @notice The holder's own order skips the interest payment and the
    ///         top-up too, and stands.
    function test_holdersOwnOrder_standingInterestAndTopUpSkip() public {
        (uint256 loanId, uint256 b) = _borrowingInGrace(1.3e18, true, false);
        address holder = _borrower(loanId);
        _fundReserve(holder, b, 0, usdc, 10_000e18);
        _fundReserve(holder, b, 1, weth, 100e18);
        uint256 floor = _floor(loanId);
        _postHolder(loanId, _collateral(loanId), floor * 2, floor * 2, address(0));
        uint256 before = _collateral(loanId);
        _mockHealth(loanId);
        vm.recordLogs();
        StandingInstructionFacet(address(diamond)).runPayments(b);
        assertFalse(_sawEvent(StandingInstructionFacet.InterestPaidFromReserve.selector), "no interest paid");
        StandingInstructionFacet(address(diamond)).runCollateralTopUp(b);
        assertEq(_collateral(loanId), before, "nothing added");
        assertTrue(GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId).live, "the holder's order stands");
    }

    /// @notice A payment that fails part way leaves the order anyone posted
    ///         standing, with the reserve and the lot where they were.
    function test_byAnyone_failedStandingPayment_keepsTheOrder() public {
        (uint256 loanId, uint256 b) = _borrowingInGrace(0, true, false);
        address holder = _borrower(loanId);
        _fundReserve(holder, b, 0, usdc, 10_000e18);
        _postByAnyone(loanId);
        uint256 lot = IERC20(weth).balanceOf(_vaultOf(loanId));
        uint256 money = IERC20(usdc).balanceOf(_vaultOf(loanId));
        vm.mockCallRevert(
            address(diamond), abi.encodeWithSelector(RepayPeriodicFacet.bookInterestPayment.selector), bytes("refused")
        );
        vm.recordLogs();
        StandingInstructionFacet(address(diamond)).runPayments(b);
        assertTrue(_sawEvent(StandingInstructionFacet.StandingInstructionAttemptFailed.selector), "it failed, by name");
        assertTrue(GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId).byAnyone, "the order stands");
        assertEq(IERC20(weth).balanceOf(_vaultOf(loanId)), lot, "the lot is where it was");
        assertEq(IERC20(usdc).balanceOf(_vaultOf(loanId)), money, "so is the reserve");
    }

    /// @notice A top-up skipped because the loan cannot be moved into the
    ///         owner's vault leaves the order standing too.
    function test_byAnyone_topUpNotConsolidated_keepsTheOrder() public {
        (uint256 loanId, uint256 b) = _borrowingInGrace(1.3e18, false, false);
        _fundReserve(_borrower(loanId), b, 1, weth, 100e18);
        _postByAnyone(loanId);
        uint256 before = _collateral(loanId);
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        l.borrower = makeAddr("earlier borrower");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(l.borrower);
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        // While a live listing stands on the borrower's own offer the position
        // is not moved, so the loan stays in the earlier borrower's name.
        bytes32 slot = LibTestStorageSlots.offerPrepayListingOrderHash(uint96(l.offerId));
        vm.store(address(diamond), slot, keccak256("listed"));
        TestMutatorFacet(address(diamond)).setOfferIdToLoanId(l.offerId, loanId);
        // The order's own route on the token gives way to the listing's.
        TestMutatorFacet(address(diamond)).unlockNFTRaw(l.borrowerTokenId);
        TestMutatorFacet(address(diamond)).lockNFTRaw(l.borrowerTokenId, LibPositionNFT.RouteReason.OfferSaleListing);
        _mockHealth(loanId);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit StandingInstructionFacet.StandingInstructionSkipped(loanId, 1, 8, 0, address(this));
        StandingInstructionFacet(address(diamond)).runCollateralTopUp(b);
        assertTrue(GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId).byAnyone, "the order stands");
        assertEq(_collateral(loanId), before, "nothing added");
    }

    function _mockHealth(uint256 loanId) internal {
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId), abi.encode(1.2e18)
        );
    }

    function _assertNoOrder(uint256 loanId) internal {
        assertFalse(GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId).live, "the order is gone");
        vm.expectRevert(abi.encodeWithSelector(SwapToRepayIntentFacet.IntentNoCommit.selector, loanId));
        SwapToRepayIntentFacet(address(diamond)).getIntentCommit(loanId);
    }

    /// @dev An eligible loan in its holder's borrowing, with the standing
    ///      instructions set before the due date, moved into its grace period.
    function _borrowingInGrace(uint64 trigger, bool payInterest, bool repayAtDue)
        internal
        returns (uint256 loanId, uint256 b)
    {
        loanId = _openAllowed();
        if (payInterest) {
            NumeraireConfigFacet(address(diamond)).setPeriodicInterestEnabled(true);
            LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
            l.periodicInterestCadence = LibVaipakam.PeriodicInterestCadence.Monthly;
            l.lastPeriodicInterestSettledAt = uint64(l.startTime);
            TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        }
        address holder = _borrower(loanId);
        vm.startPrank(holder);
        b = BorrowingFacet(address(diamond)).borrowingOf(loanId);
        if (b == 0) b = BorrowingFacet(address(diamond)).openBorrowing(loanId);
        StandingInstructionFacet(address(diamond)).setStandingInstructions(
            b,
            0,
            StandingInstructionFacet.InstructionInput(
                trigger, trigger == 0 ? 0 : 1.6e18, payInterest, repayAtDue, repayAtDue ? 1 hours : 0
            )
        );
        vm.stopPrank();
        (uint256 dueAt,,,,,,) = GraceSaleFacet(address(diamond)).graceSaleWindow(loanId);
        vm.warp(dueAt + 1);
    }

    function _fundReserve(address holder, uint256 b, uint8 kind, address asset, uint256 amount) internal {
        ERC20Mock(asset).mint(holder, amount);
        vm.startPrank(holder);
        IERC20(asset).approve(address(diamond), amount);
        LibTestOfferPost.fundBorrowingReserve(address(diamond), b, 0, kind, amount);
        vm.stopPrank();
    }

    /// @notice The holder's OWN order is not torn down by a repayment: the
    ///         repayment is refused while it is live, as for any live order.
    function test_holdersOwnOrder_repayRefused() public {
        uint256 loanId = _openAllowed();
        uint256 floor = _floor(loanId);
        _postHolder(loanId, _collateral(loanId), floor * 2, floor * 2, address(0));
        address holder = _borrower(loanId);
        ERC20Mock(usdc).mint(holder, 10_000e18);
        vm.prank(holder);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.IntentPending.selector, loanId));
        RepayFacet(address(diamond)).repayLoan(loanId);
    }

    /// @notice The holder cancels either order at any time; nothing moves.
    function test_holderCancels_movesNothing() public {
        uint256 loanId = _inGraceByAnyone();
        address vault = _vaultOf(loanId);
        uint256 before = IERC20(weth).balanceOf(vault);
        vm.prank(_borrower(loanId));
        GraceSaleFacet(address(diamond)).cancelGraceSale(loanId);
        assertEq(IERC20(weth).balanceOf(vault), before, "the vault is untouched");
        assertFalse(GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId).live, "the order is gone");
    }

    // ═════════════════════════════════════════════════════════════════════
    //  One rule for a live order and the step that arrives
    // ═════════════════════════════════════════════════════════════════════

    /// @dev The table written out on its own, so the rule in `LibLiveOrder`
    ///      is not checked against itself.
    function _expectGives(uint8 step, bool byAnyone, bool over, bool paused, bool holderSide)
        internal
        pure
        returns (bool)
    {
        if (over) return true;
        // 1 to 4: full repayment, part repayment, interest, added collateral.
        // 5 to 8: extension, refinance, the two exit runs. The rest: the
        // holder's own other steps.
        if (step >= 9) return false;
        if (byAnyone) return true;
        if (!paused || step >= 5) return false;
        return step == 1 || holderSide;
    }

    /// @notice Every cell of the table, by the step and by the read that
    ///         answers for it.
    function test_everyCell_stepAndReadAgree() public {
        uint256 own = _openAllowed();
        uint256 floor = _floor(own);
        _postHolder(own, _collateral(own), floor * 2, floor * 2, address(0));
        address manager = makeAddr("manager");
        vm.mockCall(
            address(diamond),
            abi.encodeWithSignature("protectionManagerOf(address)", _borrower(own)),
            abi.encode(manager)
        );
        _cells(own, false, manager);

        vm.mockCall(
            address(diamond),
            abi.encodeWithSignature("protectionManagerOf(address)", _borrower(own)),
            abi.encode(address(0))
        );
        uint256 forced = _inGraceByAnyone();
        vm.mockCall(
            address(diamond),
            abi.encodeWithSignature("protectionManagerOf(address)", _borrower(forced)),
            abi.encode(manager)
        );
        _cells(forced, true, manager);
    }

    function _cells(uint256 loanId, bool byAnyone, address manager) internal {
        address[3] memory by = [_borrower(loanId), manager, makeAddr("stranger")];
        uint64 deadline = _read(loanId).deadline;
        for (uint8 when; when < 2; ++when) {
            for (uint8 paused; paused < 2; ++paused) {
                uint256 snap = vm.snapshotState();
                if (paused == 1) AdminFacet(address(diamond)).pause();
                // The order can still fill at its deadline, so it is over one
                // second later.
                vm.warp(uint256(deadline) + when);
                for (uint8 step = 1; step <= uint8(type(LibLiveOrder.OrderEnd).max); ++step) {
                    for (uint256 k; k < 3; ++k) {
                        _cell(loanId, step, by[k], _expectGives(step, byAnyone, when == 1, paused == 1, k < 2));
                    }
                }
                vm.revertToState(snap);
            }
        }
    }

    function _cell(uint256 loanId, uint8 step, address by, bool gives) internal {
        LibLiveOrder.OrderEnd e = LibLiveOrder.OrderEnd(step);
        assertEq(GraceSaleFacet(address(diamond)).orderStopsStep(loanId, e, by), !gives, "the read");
        uint256 snap = vm.snapshotState();
        if (!gives) vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.IntentPending.selector, loanId));
        vm.prank(address(diamond));
        GraceSaleFacet(address(diamond)).endOrderForStep(loanId, e, by);
        if (gives) {
            assertFalse(GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId).live, "the order is gone");
            assertFalse(GraceSaleFacet(address(diamond)).orderStopsStep(loanId, e, by), "nothing left to stop it");
        }
        vm.revertToState(snap);
    }

    /// @notice The rule's host is for the platform's own steps.
    function test_endOrderForStep_refusesOutsiders() public {
        uint256 loanId = _inGraceByAnyone();
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        GraceSaleFacet(address(diamond)).endOrderForStep(loanId, LibLiveOrder.OrderEnd.RepaidInFull, address(this));
    }

    /// @notice While the platform is paused nothing can take the holder's own
    ///         order down by hand, so a full repayment by anyone does; the
    ///         order taken down can't be filled after the pause.
    function test_paused_holdersOrder_fullRepayByAnyone_takesItDown() public {
        uint256 loanId = _openAllowed();
        SwapToRepayIntentFacet.FusionOrderRead memory r = _commitSwap(loanId);
        bytes32 orderHash = lopFill.hashOrder(_orderOf(r));
        AdminFacet(address(diamond)).pause();
        address payer = makeAddr("payer");
        ERC20Mock(usdc).mint(payer, 10_000e18);
        vm.startPrank(payer);
        IERC20(usdc).approve(address(diamond), type(uint256).max);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit GraceSaleFacet.SwapToRepayIntentEndedByStep(loanId, orderHash, LibLiveOrder.OrderEnd.RepaidInFull, payer);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Repaid), "repaid while paused");

        AdminFacet(address(diamond)).unpause();
        _fund(r.takerAmount);
        vm.expectRevert();
        _fillRead(r);
        assertEq(IERC20(weth).balanceOf(taker), 0, "nothing was sold");
    }

    /// @notice In a pause the holder may also pay in part or add collateral
    ///         over their own order; another payer still waits.
    function test_paused_holdersOrder_partRepayAndCollateral_holderOnly() public {
        uint256 loanId = _openAllowed();
        uint256 floor = _floor(loanId);
        _postHolder(loanId, _collateral(loanId), floor * 2, floor * 2, address(0));
        address holder = _borrower(loanId);
        uint256 part = LoanFacet(address(diamond)).getLoanDetails(loanId).principal / 4;
        AdminFacet(address(diamond)).pause();
        address other = makeAddr("payer");
        ERC20Mock(usdc).mint(other, 10_000e18);
        ERC20Mock(usdc).mint(holder, 10_000e18);
        ERC20Mock(weth).mint(holder, 1e18);

        vm.startPrank(other);
        IERC20(usdc).approve(address(diamond), type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.IntentPending.selector, loanId));
        RepayFacet(address(diamond)).repayPartial(loanId, part);
        vm.stopPrank();

        uint256 snap = vm.snapshotState();
        vm.prank(holder);
        RepayFacet(address(diamond)).repayPartial(loanId, part);
        _assertNoOrder(loanId);
        vm.revertToState(snap);

        vm.startPrank(holder);
        IERC20(weth).approve(address(diamond), 1e18);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, 1e18);
        vm.stopPrank();
        _assertNoOrder(loanId);
    }

    /// @notice The holder's own order holds a repayment back until its
    ///         deadline, and not one second longer.
    function test_holdersOrder_repayWaitsForTheDeadlineOnly() public {
        uint256 loanId = _openAllowed();
        SwapToRepayIntentFacet.FusionOrderRead memory r = _commitSwap(loanId);
        address holder = _borrower(loanId);
        ERC20Mock(usdc).mint(holder, 10_000e18);
        vm.warp(r.deadline);
        vm.prank(holder);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.IntentPending.selector, loanId));
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.warp(uint256(r.deadline) + 1);
        vm.prank(holder);
        RepayFacet(address(diamond)).repayLoan(loanId);
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Repaid), "repaid once the order is over");
    }

    /// @notice The record names who paid, not the platform, also when the
    ///         repayment is made from the holder's vault.
    function test_vaultPaidRepayment_namesThePayer() public {
        uint256 loanId = _inGraceByAnyone();
        address holder = _borrower(loanId);
        bytes32 orderHash = lopFill.hashOrder(_orderOf(_read(loanId)));
        ERC20Mock(usdc).mint(holder, 10_000e18);
        vm.startPrank(holder);
        IERC20(usdc).approve(address(diamond), type(uint256).max);
        VaultDepositoryFacet(address(diamond)).depositToVault(0, usdc, 0, 10_000e18);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit GraceSaleFacet.GraceSaleOrderEnded(loanId, orderHash, LibLiveOrder.OrderEnd.RepaidInFull, holder);
        VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);
        vm.stopPrank();
    }

    /// @notice And a standing payment names the holder whose instruction ran,
    ///         not the runner.
    function test_standingPayment_namesTheHolder() public {
        (uint256 loanId, uint256 b) = _borrowingInGrace(0, true, false);
        address holder = _borrower(loanId);
        _fundReserve(holder, b, 0, usdc, 10_000e18);
        _postByAnyone(loanId);
        bytes32 orderHash = lopFill.hashOrder(_orderOf(_read(loanId)));
        vm.expectEmit(true, true, true, true, address(diamond));
        emit GraceSaleFacet.GraceSaleOrderEnded(loanId, orderHash, LibLiveOrder.OrderEnd.InterestPaid, holder);
        vm.prank(makeAddr("runner"));
        StandingInstructionFacet(address(diamond)).runPayments(b);
    }

    /// @notice A repayment that fails leaves the order as it was.
    function test_failedRepayment_keepsTheOrder() public {
        uint256 loanId = _inGraceByAnyone();
        address payer = makeAddr("penniless");
        vm.prank(payer);
        vm.expectRevert();
        RepayFacet(address(diamond)).repayLoan(loanId);
        assertTrue(GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId).byAnyone, "the order stands");
    }

    /// @notice The two coded limits: each at the limit and one above.
    function test_orderTimeSettings_codedLimits() public {
        IntentConfigFacet cfg = IntentConfigFacet(address(diamond));
        cfg.setIntentAuctionSecondsBounds(60, 1 hours);
        vm.expectRevert(
            abi.encodeWithSelector(
                IntentConfigFacet.IntentAuctionSecondsBoundsInvalid.selector, uint32(60), uint32(1 hours + 1)
            )
        );
        cfg.setIntentAuctionSecondsBounds(60, 1 hours + 1);
        cfg.setIntentCancelGraceSeconds(24 hours);
        vm.expectRevert(
            abi.encodeWithSelector(
                IntentConfigFacet.IntentCancelGraceTooLong.selector, uint32(24 hours + 1), uint32(24 hours)
            )
        );
        cfg.setIntentCancelGraceSeconds(24 hours + 1);
    }

    // ═════════════════════════════════════════════════════════════════════
    //  One price answer, the pledge's cover, and outages at the fill
    // ═════════════════════════════════════════════════════════════════════

    function _mockOutage(uint256 from, uint256 windowEnd) internal {
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(IPriceGuard.sequencerOutageWindow.selector),
            abi.encode(from, windowEnd)
        );
    }

    /// @notice While the sources disagree an order by anyone is not sold: the
    ///         price read, both amount reads and the fill refuse by name; it
    ///         fills again once the price is agreed.
    function test_byAnyone_doubtedPrice_nothingSells_untilAgreed() public {
        uint256 loanId = _inGraceByAnyone();
        SwapToRepayIntentFacet.FusionOrderRead memory r = _read(loanId);
        IOrderMixin.Order memory none;
        bytes32 orderHash = lopFill.hashOrder(_orderOf(r));
        GraceSaleQuoteFacet q = GraceSaleQuoteFacet(address(diamond));
        uint256 ask = q.getGraceSale(loanId).priceNow;
        _fund(ask * 2);

        _mockStatus(weth, OracleFacet.PriceStatus.Divergent);
        bytes memory refusal =
            abi.encodeWithSelector(LibGraceSale.GraceSalePriceDistrusted.selector, loanId, weth, false);
        assertTrue(q.getGraceSale(loanId).priceWaits, "the view says it waits");
        vm.expectRevert(refusal);
        q.graceSalePriceNow(loanId);
        vm.expectRevert(refusal);
        q.getTakingAmount(none, "", orderHash, taker, r.makerAmount, r.makerAmount, "");
        vm.expectRevert(refusal);
        q.getMakingAmount(none, "", orderHash, taker, ask, r.makerAmount, "");
        vm.expectRevert(refusal);
        GraceSaleFacet(address(diamond)).requireIntentFillAllowed(loanId, taker, ask * 2);
        vm.expectRevert();
        _fillRead(r);

        // Its sources agree again, at the price they had.
        (uint256 p, uint8 d) = OracleFacet(address(diamond)).getAssetPrice(weth);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, weth),
            abi.encode(OracleFacet.PriceStatus.Priced, p, d)
        );
        assertFalse(q.getGraceSale(loanId).priceWaits, "agreed again");
        _fillRead(r);
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Repaid), "it sells again");
    }

    /// @notice The holder's own order asks the holder's price, whatever the
    ///         sources say.
    function test_holdersOrder_doubtedPrice_changesNothing() public {
        uint256 loanId = _openAllowed();
        uint256 floor = _floor(loanId);
        _postHolder(loanId, _collateral(loanId), floor * 2, floor * 2, address(0));
        _mockStatus(weth, OracleFacet.PriceStatus.Divergent);
        GraceSaleQuoteFacet.GraceSaleView memory v = GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId);
        assertFalse(v.priceWaits, "it does not wait");
        assertEq(v.priceNow, floor * 2, "the holder's price");
        _fillGrace(loanId, v.priceNow);
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Repaid), "sold");
    }

    /// @notice A loan agreed without a price sells its whole lot at the debt
    ///         floor.
    function test_byAnyone_unpricedByAgreement_sellsAtTheDebtFloor() public {
        uint256 loanId = _inGrace();
        _makeInKind(loanId);
        _checkpoints();
        _mockStatus(weth, OracleFacet.PriceStatus.Unavailable);
        _postByAnyoneNoCheckpoint(loanId);
        GraceSaleQuoteFacet.GraceSaleView memory v = GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId);
        assertFalse(v.priceWaits, "nothing to wait for");
        assertEq(v.guardedBound, 0, "no bound");
        assertEq(v.priceNow, v.floorNow, "the debt floor");
        _fillGrace(loanId, v.priceNow);
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Repaid), "sold");
    }

    /// @notice The tolerance an order by anyone gets is the forced sale's: the
    ///         whole pledge is held against the debt, not the lot on sale.
    function test_byAnyone_toleranceReadsTheWholePledge() public {
        // The pledge has close-out depth: a floor below the widest exists.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveCloseOutLiquidityTier.selector, weth),
            abi.encode(uint8(2))
        );
        uint256 loanId = _inGraceByAnyone();
        GraceSaleQuoteFacet.GraceSaleView memory v = GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId);
        uint256 debt = LoanFacet(address(diamond)).getLoanDetails(loanId).principal;
        assertLt(v.lot, _collateral(loanId), "fixture-live: part of the pledge is on sale");
        assertLt(v.lot * 100, debt * 110, "fixture-live: the lot alone covers less than 110%");
        SaleFloorFacet.SaleFloor memory f = SaleFloorFacet(address(diamond)).saleFloorBps(loanId, debt);
        assertEq(uint8(f.reason), uint8(SaleFloorFacet.FloorReason.Tight), "fixture-live: a calm, covered loan");
        // Both assets are worth the same here, so the lot is its own value.
        uint256 tight = v.lot - (v.lot * f.bps) / 10_000;
        assertApproxEqAbs(v.guardedBound, tight, 2, "the tier's own tolerance, not the widest");
    }

    /// @notice No order of any kind fills inside an outage's recovery window,
    ///         nor while the network's state can't be read; it fills after.
    function test_everyOrderKind_waitsTheOutageOut() public {
        uint256 swap = _openKind(++_seed, 0);
        SwapToRepayIntentFacet.FusionOrderRead memory r = _commitSwap(swap);
        _fund(r.takerAmount);
        _outageThenFill(swap, r);

        uint256 own = _openAllowed();
        uint256 floor = _floor(own);
        _postHolder(own, _collateral(own), floor * 2, floor * 2, address(0));
        _fund(floor * 2);
        _outageThenFill(own, _read(own));
    }

    function _outageThenFill(uint256 loanId, SwapToRepayIntentFacet.FusionOrderRead memory r) internal {
        bytes memory refusal = abi.encodeWithSelector(GraceSaleFacet.IntentFillDuringOutage.selector, loanId);
        uint256 t = vm.getBlockTimestamp();
        address guard = LibTestPriceGuard.guardOf(address(diamond));
        _mockOutage(t - 1, t + 1);
        vm.expectRevert(refusal);
        _fillRead(r);
        vm.mockCallRevert(guard, abi.encodeWithSelector(IPriceGuard.sequencerOutageWindow.selector), "unread");
        vm.expectRevert(refusal);
        _fillRead(r);
        _mockOutage(t - 1, t);
        vm.mockCall(guard, abi.encodeWithSelector(IPriceGuard.sequencerHealthy.selector), abi.encode(false));
        vm.expectRevert(refusal);
        _fillRead(r);
        vm.mockCall(guard, abi.encodeWithSelector(IPriceGuard.sequencerHealthy.selector), abi.encode(true));
        // The window's end itself is outside it.
        _fillRead(r);
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Repaid), "it fills after the window");
        _mockOutage(0, 0);
    }

    // ═════════════════════════════════════════════════════════════════════
    //  Helpers
    // ═════════════════════════════════════════════════════════════════════

    /// @dev A forward WETH-collateral loan whose terms allow a sale before default.
    function _openAllowed() internal returns (uint256 loanId) {
        loanId = _openKind(++_seed, 0);
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        l.allowsPrepayListing = true;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
    }

    function _inGraceByAnyone() internal returns (uint256 loanId) {
        loanId = _openAllowed();
        (uint256 dueAt,,,,,,) = GraceSaleFacet(address(diamond)).graceSaleWindow(loanId);
        vm.warp(dueAt + 1);
        _postByAnyone(loanId);
        assertTrue(GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId).byAnyone, "fixture-live: an order by anyone");
    }

    function _openKind(uint256 seed, uint8 kind) internal returns (uint256 id) {
        uint256 before = handler.loanIds().length;
        // The first loan opens a day back, so its holder's one-day wait is over
        // at the fixture's own time. A later one opens now: value has already
        // left a vault, and the counted outflow never runs back in time.
        if (before == 0) vm.warp(vm.getBlockTimestamp() - 1 days);
        handler.openLoan(seed, 1_000e18 + (seed % 7) * 100e18, kind);
        uint256[] memory ids = handler.loanIds();
        assertEq(ids.length, before + 1, "fixture-live: a loan opened");
        id = ids[ids.length - 1];
        vm.warp(vm.getBlockTimestamp() + 1 days);
    }

    /// @dev Record the hourly price checkpoints of the last two hours at the
    ///      prices now, so the pair reads calm.
    function _checkpoints() internal {
        uint256 t = vm.getBlockTimestamp();
        address[] memory assets = new address[](2);
        assets[0] = weth;
        assets[1] = usdc;
        vm.warp(t - 2 hours);
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(assets);
        vm.warp(t - 1 hours);
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(assets);
        vm.warp(t);
    }

    /// @dev Mark the loan as opened illiquid with both parties' consent, so a
    ///      default would move the collateral in kind.
    function _makeInKind(uint256 loanId) internal {
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        l.collateralLiquidity = LibVaipakam.LiquidityStatus.Illiquid;
        l.riskAndTermsConsentFromBoth = true;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
    }

    /// @dev An eligible loan, moved into its grace period.
    function _inGrace() internal returns (uint256 loanId) {
        loanId = _openAllowed();
        (uint256 dueAt,,,,,,) = GraceSaleFacet(address(diamond)).graceSaleWindow(loanId);
        vm.warp(dueAt + 1);
    }

    function _mockStatus(address asset, OracleFacet.PriceStatus st) internal {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, asset),
            abi.encode(st, uint256(0), uint8(0))
        );
    }

    function _postHolder(uint256 loanId, uint256 lot, uint256 start, uint256 low, address named) internal {
        GraceSaleFacet.HolderOrder memory p = _holderOrder(loanId, lot, start, low, named);
        vm.prank(_borrower(loanId));
        GraceSaleFacet(address(diamond)).postGraceSale(loanId, p);
    }

    function _holderOrder(uint256 loanId, uint256 lot, uint256 start, uint256 low, address named)
        internal
        returns (GraceSaleFacet.HolderOrder memory p)
    {
        bytes memory ext = GraceSaleFacet(address(diamond)).graceSaleExtension();
        uint64 deadline = uint64(vm.getBlockTimestamp() + SALE_SECONDS);
        (, uint256 graceEnd,,,,,) = GraceSaleFacet(address(diamond)).graceSaleWindow(loanId);
        if (deadline >= graceEnd) deadline = uint64(graceEnd - 1);
        uint256 nonce = _nextNonce++;
        p = GraceSaleFacet.HolderOrder({
            lot: lot,
            startPrice: start,
            minPrice: low,
            deadline: deadline,
            namedTaker: named,
            salt: (uint256(keccak256(abi.encode(loanId, nonce))) << 160) | uint256(uint160(uint256(keccak256(ext)))),
            makerTraits: TRAIT_FLAGS | (uint256(deadline) << 80) | (nonce << NONCE_SHIFT)
                | (uint256(uint160(named)) & ((1 << 80) - 1)),
            extension: ext
        });
    }

    function _postByAnyone(uint256 loanId) internal {
        _checkpoints();
        _postByAnyoneNoCheckpoint(loanId);
    }

    function _postByAnyoneNoCheckpoint(uint256 loanId) internal {
        (uint256 salt, uint256 traits, bytes memory ext) = _anyoneArgs(loanId);
        vm.prank(makeAddr("anyPoster"));
        GraceSaleFacet(address(diamond)).postGraceSaleByAnyone(loanId, salt, traits, ext);
    }

    function _anyoneArgs(uint256 loanId) internal returns (uint256 salt, uint256 traits, bytes memory ext) {
        ext = GraceSaleFacet(address(diamond)).graceSaleExtension();
        (,, uint64 deadline,,,,) = GraceSaleFacet(address(diamond)).graceSaleWindow(loanId);
        uint256 nonce = _nextNonce++;
        salt = (uint256(keccak256(abi.encode(loanId, nonce))) << 160) | uint256(uint160(uint256(keccak256(ext))));
        traits = TRAIT_FLAGS | (uint256(deadline) << 80) | (nonce << NONCE_SHIFT);
    }

    /// @dev Fund the taker and fill the live grace order whole.
    function _fillGrace(uint256 loanId, uint256 pay) internal {
        _fund(pay);
        _fillGraceNoFund(loanId, pay);
    }

    function _fillGraceNoFund(uint256 loanId, uint256) internal {
        _fillRead(SwapToRepayIntentFacet(address(diamond)).getIntentCommit(loanId));
    }

    /// @dev The fill alone (no read in between), so an `expectRevert` before it sees the fill.
    function _fillRead(SwapToRepayIntentFacet.FusionOrderRead memory r) internal {
        IOrderMixin.Order memory o = _orderOf(r);
        vm.prank(taker);
        lopFill.fillContractOrderParsed(o, "", r.makerAmount, taker, r.extension, "");
    }

    function _read(uint256 loanId) internal view returns (SwapToRepayIntentFacet.FusionOrderRead memory) {
        return SwapToRepayIntentFacet(address(diamond)).getIntentCommit(loanId);
    }

    function _commitSwap(uint256 loanId) internal returns (SwapToRepayIntentFacet.FusionOrderRead memory) {
        SwapToRepayIntentFacet f = SwapToRepayIntentFacet(address(diamond));
        (, uint256 minTaker) = f.previewSwapToRepayIntentLot(loanId);
        bytes memory extension = f.canonicalExtension();
        uint64 deadline = uint64(vm.getBlockTimestamp() + 300);
        uint256 nonce = _nextNonce++;
        SwapToRepayIntentFacet.FusionOrderParams memory params = SwapToRepayIntentFacet.FusionOrderParams({
            takerAmount: minTaker + minTaker / 10 + 1,
            deadline: deadline,
            salt: (uint256(keccak256(abi.encode(loanId, nonce))) << 160) | uint256(uint160(uint256(keccak256(extension)))),
            makerTraits: TRAIT_FLAGS | (uint256(deadline) << 80) | (nonce << NONCE_SHIFT),
            extension: extension
        });
        vm.prank(_borrower(loanId));
        f.commitSwapToRepayIntent(loanId, params);
        return f.getIntentCommit(loanId);
    }

    function _orderOf(SwapToRepayIntentFacet.FusionOrderRead memory r) internal pure returns (IOrderMixin.Order memory) {
        return IOrderMixin.Order({
            salt: r.salt,
            maker: LopAddress.wrap(uint256(uint160(r.maker))),
            receiver: LopAddress.wrap(uint256(uint160(r.receiver))),
            makerAsset: LopAddress.wrap(uint256(uint160(r.makerAsset))),
            takerAsset: LopAddress.wrap(uint256(uint160(r.takerAsset))),
            makingAmount: r.makerAmount,
            takingAmount: r.takerAmount,
            makerTraits: MakerTraits.wrap(r.makerTraits)
        });
    }

    function _makeOdd(address token) internal returns (OddCallbackERC20 odd) {
        vm.etch(token, address(new OddCallbackERC20()).code);
        odd = OddCallbackERC20(token);
    }

    function _workingRoute() internal view returns (LibSwap.AdapterCall[] memory route) {
        route = new LibSwap.AdapterCall[](1);
        route[0] = LibSwap.AdapterCall({adapterIdx: workingAdapterIdx, data: bytes("")});
    }

    function _assertNoRecord(uint256 loanId) internal view {
        GraceSaleQuoteFacet.GraceSaleView memory v = GraceSaleQuoteFacet(address(diamond)).getGraceSale(loanId);
        assertFalse(v.live, "no grace record");
        assertFalse(v.byAnyone, "no by-anyone flag");
    }

    function _postedHash() internal returns (bytes32) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length > 2 && logs[i].topics[0] == GraceSaleFacet.GraceSaleOrderPosted.selector) {
                return logs[i].topics[2];
            }
        }
        revert("no posting");
    }

    function _sawEvent(bytes32 topic0) internal returns (bool) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length > 0 && logs[i].topics[0] == topic0) return true;
        }
        return false;
    }

    function _floor(uint256 loanId) internal view returns (uint256 f) {
        (,,,,, f,) = GraceSaleFacet(address(diamond)).graceSaleWindow(loanId);
    }

    function _fund(uint256 amount) internal {
        ERC20Mock(usdc).mint(taker, amount);
    }

    function _borrower(uint256 loanId) internal view returns (address) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId).borrower;
    }

    function _collateral(uint256 loanId) internal view returns (uint256) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId).collateralAmount;
    }

    function _vaultOf(uint256 loanId) internal view returns (address) {
        return VaultFactoryFacet(address(diamond)).getUserVaultAddress(_borrower(loanId));
    }

    function _status(uint256 loanId) internal view returns (LibVaipakam.LoanStatus) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId).status;
    }

    /// @notice With the collateral all sold, or worth nothing, there is no lot
    ///         for an order by anyone: the plan and the posting refuse it by
    ///         name, and the default is left to close the loan.
    function test_byAnyone_nothingToSell_refusedByName() public {
        uint256 loanId = _inGrace();
        _checkpoints();
        (,, uint64 deadline,,,,) = GraceSaleFacet(address(diamond)).graceSaleWindow(loanId);
        (uint256 salt, uint256 traits, bytes memory ext) = _anyoneArgs(loanId);
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        l.collateralAmount = 0;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        bytes memory refusal =
            abi.encodeWithSelector(GraceSaleQuoteFacet.GraceSaleNothingToSell.selector, loanId, uint256(0));
        vm.expectRevert(refusal);
        GraceSaleQuoteFacet(address(diamond)).planGraceSaleByAnyone(loanId, deadline);
        vm.expectRevert(refusal);
        GraceSaleFacet(address(diamond)).postGraceSaleByAnyone(loanId, salt, traits, ext);
    }
}
