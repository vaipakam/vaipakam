// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {OracleAdminFacet} from "../src/facets/OracleAdminFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RiskDiscountedLiquidationFacet} from "../src/facets/RiskDiscountedLiquidationFacet.sol";
import {RiskSplitLiquidationFacet} from "../src/facets/RiskSplitLiquidationFacet.sol";
import {RiskMatchLiquidationFacet} from "../src/facets/RiskMatchLiquidationFacet.sol";
import {BasketLiquidationFacet} from "../src/facets/BasketLiquidationFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {BasketLiquidationFacet} from "../src/facets/BasketLiquidationFacet.sol";
import {BasketExitFacet} from "../src/facets/BasketExitFacet.sol";
import {ExitInstructionFacet} from "../src/facets/ExitInstructionFacet.sol";
import {ForcedSalePreviewFacet} from "../src/facets/ForcedSalePreviewFacet.sol";
import {StandingInstructionStepFacet} from "../src/facets/StandingInstructionStepFacet.sol";
import {HelperTest} from "./HelperTest.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {LibReentrancyGuard} from "../src/libraries/LibReentrancyGuard.sol";
import {LibCloseOutRead} from "../src/libraries/LibCloseOutRead.sol";
import {LibFallback} from "../src/libraries/LibFallback.sol";
import {MisbehavingPriceSource} from "./mocks/MisbehavingPriceSource.sol";
import {MockPythNewest} from "./mocks/MockPythNewest.sol";

/**
 * @notice Stands in for a guarded entry on the Diamond: cut in under any
 *         selector, it takes the reentrancy guard as a real entry does and
 *         reads the price of the asset named in the first argument word.
 *         The second word picks the read: 0 the strict price, 1 the status,
 *         2 the fallback split's rate (both legs the same asset).
 */
contract EntryProbeFacet {
    fallback(bytes calldata data) external returns (bytes memory out) {
        LibReentrancyGuard._enter();
        (address asset, uint256 mode) = abi.decode(data[4:68], (address, uint256));
        if (mode == 0) {
            (uint256 p, uint8 d) = OracleFacet(address(this)).getAssetPrice(asset);
            out = abi.encode(uint256(0), p, uint256(d));
        } else if (mode == 1) {
            (OracleFacet.PriceStatus st, uint256 p, uint8 d) = OracleFacet(address(this)).getAssetPriceStatus(asset);
            out = abi.encode(uint256(st), p, uint256(d));
        } else {
            (bool priced, LibFallback.Rate memory r) = LibFallback.tryOracleRate(address(this), asset, asset);
            out = abi.encode(priced ? 1 : 0, r.num, r.den);
        }
        LibReentrancyGuard._exit();
    }
}

/**
 * @title  CloseOutCrossCheckTest
 * @notice The close-outs' announced silence (#4009, rule set B, approved
 *         2026-12-03) through the Diamond: only a liquidation, a time-based
 *         default and the fallback split inside them read the guard's
 *         close-out answer, and only when the ordinary read refused for want
 *         of a reading. Every other entry, and a read outside any entry,
 *         stays refused; a missing reading stays a distrusted price in the
 *         status sorter, never a missing one.
 */
contract CloseOutCrossCheckTest is Test {
    VaipakamDiamond internal diamond;
    PriceGuard internal g;
    MisbehavingPriceSource internal registry;
    MisbehavingPriceSource internal feed;
    MockPythNewest internal pyth;
    EntryProbeFacet internal probe;
    address internal asset;

    address internal constant USD = LibTestPriceGuard.USD;
    bytes32 internal constant ID = bytes32("ASSET/USD");
    int256 internal constant PRICE = 100e8;

    /// @dev An entry that is no close-out: a new borrowing stands in.
    bytes4 internal constant ORDINARY = bytes4(keccak256("probeOrdinaryEntry(address,uint256)"));

    function setUp() public {
        vm.warp(10_000_000);
        address owner = address(this);
        DiamondCutFacet cutFacet = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        diamond = new VaipakamDiamond(owner, address(cutFacet));
        HelperTest h = new HelperTest();
        probe = new EntryProbeFacet();

        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](5);
        cuts[0] = _cut(ArtifactDeploy.deploy(type(OracleFacet).name), h.getOracleFacetSelectors());
        cuts[1] = _cut(ArtifactDeploy.deploy(type(AdminFacet).name), h.getAdminFacetSelectors());
        cuts[2] = _cut(ArtifactDeploy.deploy(type(AccessControlFacet).name), h.getAccessControlFacetSelectors());
        cuts[3] = _cut(ArtifactDeploy.deploy(type(OracleAdminFacet).name), h.getOracleAdminFacetSelectors());
        bytes4[] memory entries = new bytes4[](13);
        entries[0] = LibCloseOutRead.TRIGGER_LIQUIDATION;
        entries[1] = LibCloseOutRead.TRIGGER_LIQUIDATION_DISCOUNTED;
        entries[2] = LibCloseOutRead.TRIGGER_LIQUIDATION_SPLIT;
        entries[3] = LibCloseOutRead.TRIGGER_INTERNAL_MATCH_LIQUIDATION;
        entries[4] = LibCloseOutRead.TRIGGER_DEFAULT;
        entries[5] = ORDINARY;
        entries[6] = LibCloseOutRead.TRIGGER_BASKET_LIQUIDATION;
        entries[7] = LibCloseOutRead.TRIGGER_BASKET_DEFAULT;
        entries[8] = LibCloseOutRead.RUN_EXIT;
        entries[9] = LibCloseOutRead.RUN_REDUCE;
        entries[10] = LibCloseOutRead.TOP_UP_LOAN;
        entries[11] = LibCloseOutRead.RUN_BASKET_EXIT;
        entries[12] = LibCloseOutRead.RUN_BASKET_REDUCE;
        cuts[4] = _cut(address(probe), entries);
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
        AccessControlFacet(address(diamond)).initializeAccessControl();
        AdminFacet(address(diamond)).unpause();

        LibTestPriceGuard.installWith(
            address(diamond), owner, LibTestPriceGuard.identity(USD, LibTestPriceGuard.ETH)
        );
        g = PriceGuard(LibTestPriceGuard.guardOf(address(diamond)));

        asset = address(new ERC20Mock("Asset", "AST", 18));
        registry = new MisbehavingPriceSource(0, 0, 8);
        feed = new MisbehavingPriceSource(PRICE, block.timestamp - 70 minutes, 8);
        registry.setFeed(asset, USD, address(feed));
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.FeedRegistry, address(registry));
        pyth = new MockPythNewest();
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.PythOracle, address(pyth));
        LibTestPriceGuard.setOn(g, PriceGuardState.Kind.CrossCheckFeed, bytes32(uint256(uint160(asset))), ID);
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    function _cut(address facet, bytes4[] memory sels) internal pure returns (IDiamondCut.FacetCut memory) {
        return IDiamondCut.FacetCut({facetAddress: facet, action: IDiamondCut.FacetCutAction.Add, functionSelectors: sels});
    }

    function _needed() internal view returns (bytes memory) {
        return abi.encodeWithSelector(IPriceGuard.CrossCheckReadingNeeded.selector, asset, ID);
    }

    /// @dev Enters the Diamond under `sel` and reads in `mode`.
    function _enter(bytes4 sel, uint256 mode) internal returns (bool ok, bytes memory ret) {
        (ok, ret) = address(diamond).call(abi.encodePacked(sel, abi.encode(asset, mode)));
    }

    /// @dev Announces the silence and waits one full wait past it.
    function _announceAndWait() internal {
        g.noteCrossCheckWait(asset);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        _oldPrimary();
    }

    /// @dev The primary answered 70 minutes ago: past the general limit,
    ///      inside its own feed's update window.
    function _oldPrimary() internal {
        feed.setRound(PRICE, vm.getBlockTimestamp() - 70 minutes);
    }

    function _assertPriced(bytes4 sel, uint256 mode) internal {
        (bool ok, bytes memory ret) = _enter(sel, mode);
        assertTrue(ok, "the close-out reads the primary");
        (uint256 a, uint256 b,) = abi.decode(ret, (uint256, uint256, uint256));
        if (mode == 0) assertEq(b, uint256(PRICE), "the primary's price");
        if (mode == 1) assertEq(a, uint256(OracleFacet.PriceStatus.Priced), "priced in the close-out");
        if (mode == 2) assertEq(a, 1, "the split is priced");
    }

    function _assertRefusedNeeded(bytes4 sel) internal {
        (bool ok, bytes memory ret) = _enter(sel, 0);
        assertFalse(ok, "refused");
        assertEq(ret, _needed(), "for want of a reading");
    }

    // ─── Before any announcement ─────────────────────────────────────────

    function test_NoAnnouncement_EveryEntryRefused_StatusDistrusted() public {
        _assertRefusedNeeded(LibCloseOutRead.TRIGGER_DEFAULT);
        _assertRefusedNeeded(LibCloseOutRead.TRIGGER_LIQUIDATION);
        _assertRefusedNeeded(ORDINARY);
        (bool ok, bytes memory ret) = _enter(LibCloseOutRead.TRIGGER_DEFAULT, 1);
        assertTrue(ok);
        (uint256 st,,) = abi.decode(ret, (uint256, uint256, uint256));
        assertEq(st, uint256(OracleFacet.PriceStatus.Divergent), "a distrusted price, never a missing one");
        vm.expectRevert(_needed());
        OracleFacet(address(diamond)).getAssetPrice(asset);
    }

    // ─── After one full wait ─────────────────────────────────────────────

    /// @custom:spec PRC-113 functional
    function test_AfterTheWait_EveryCloseOutEntryReadsThePrimary() public {
        _announceAndWait();
        _assertPriced(LibCloseOutRead.TRIGGER_LIQUIDATION, 0);
        _assertPriced(LibCloseOutRead.TRIGGER_LIQUIDATION_DISCOUNTED, 0);
        _assertPriced(LibCloseOutRead.TRIGGER_LIQUIDATION_SPLIT, 0);
        _assertPriced(LibCloseOutRead.TRIGGER_INTERNAL_MATCH_LIQUIDATION, 0);
        _assertPriced(LibCloseOutRead.TRIGGER_DEFAULT, 0);
        _assertPriced(LibCloseOutRead.TRIGGER_BASKET_LIQUIDATION, 0);
        _assertPriced(LibCloseOutRead.TRIGGER_BASKET_DEFAULT, 0);
    }

    /// @notice The borrower's own protection reads the same answer.
    function test_AfterTheWait_EveryOwnProtectionEntryReadsThePrimary() public {
        _assertRefusedNeeded(LibCloseOutRead.RUN_EXIT);
        _announceAndWait();
        _assertPriced(LibCloseOutRead.RUN_EXIT, 0);
        _assertPriced(LibCloseOutRead.RUN_REDUCE, 0);
        _assertPriced(LibCloseOutRead.TOP_UP_LOAN, 0);
        _assertPriced(LibCloseOutRead.RUN_BASKET_EXIT, 0);
        _assertPriced(LibCloseOutRead.RUN_BASKET_REDUCE, 0);
    }

    /// @custom:spec PRC-113 functional
    function test_AfterTheWait_DefaultStatusAndFallbackSplitArePriced() public {
        _announceAndWait();
        _assertPriced(LibCloseOutRead.TRIGGER_DEFAULT, 1);
        _assertPriced(LibCloseOutRead.TRIGGER_DEFAULT, 2);
        _assertPriced(LibCloseOutRead.TRIGGER_LIQUIDATION, 2);
        _assertPriced(LibCloseOutRead.TRIGGER_BASKET_DEFAULT, 1);
        _assertPriced(LibCloseOutRead.TRIGGER_BASKET_DEFAULT, 2);
        _assertPriced(LibCloseOutRead.TRIGGER_BASKET_LIQUIDATION, 2);
    }

    /// @custom:spec PRC-113 extra
    function test_AfterTheWait_ANewBorrowingNeverProceeds() public {
        _announceAndWait();
        _assertRefusedNeeded(ORDINARY);
        (bool ok, bytes memory ret) = _enter(ORDINARY, 1);
        assertTrue(ok);
        (uint256 st,,) = abi.decode(ret, (uint256, uint256, uint256));
        assertEq(st, uint256(OracleFacet.PriceStatus.Divergent), "still distrusted outside a close-out");
        vm.expectRevert(_needed());
        OracleFacet(address(diamond)).getAssetPrice(asset);
    }

    /// @custom:spec PRC-113 functional
    function test_BeforeTheWait_CloseOutRefused() public {
        g.noteCrossCheckWait(asset);
        vm.warp(vm.getBlockTimestamp() + 1 hours - 1);
        _oldPrimary();
        _assertRefusedNeeded(LibCloseOutRead.TRIGGER_DEFAULT);
    }

    /// @custom:spec PRC-113 functional
    function test_AfterTwoWaits_CloseOutRefusedAgain() public {
        g.noteCrossCheckWait(asset);
        vm.warp(vm.getBlockTimestamp() + 2 hours + 1);
        _oldPrimary();
        _assertRefusedNeeded(LibCloseOutRead.TRIGGER_DEFAULT);
        _assertRefusedNeeded(LibCloseOutRead.TRIGGER_LIQUIDATION);
    }

    /// @custom:spec PRC-113 functional
    function test_AReadingAfterTheNotice_VoidsIt() public {
        g.noteCrossCheckWait(asset);
        // A reading that would confirm, but too old to count by the time the
        // wait has passed: it still voids the silence.
        pyth.push(ID, int64(PRICE), 0, -8, vm.getBlockTimestamp());
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        _oldPrimary();
        _assertRefusedNeeded(LibCloseOutRead.TRIGGER_DEFAULT);
    }

    /// @notice A divergence is never let through by the wait: the close-out
    ///         is refused by the divergence itself.
    function test_Divergence_CloseOutStillRefused() public {
        _announceAndWait();
        pyth.push(ID, int64(120e8), 0, -8, vm.getBlockTimestamp());
        (bool ok, bytes memory ret) = _enter(LibCloseOutRead.TRIGGER_DEFAULT, 0);
        assertFalse(ok);
        assertEq(bytes4(ret), IPriceGuard.OracleCrossCheckDivergence.selector, "refused by the divergence");
    }

    // ─── The entry selectors are the facets' own ─────────────────────────

    function test_CloseOutEntrySelectors_AreTheFacetsOwn() public pure {
        assertEq(LibCloseOutRead.TRIGGER_LIQUIDATION, RiskFacet.triggerLiquidation.selector);
        assertEq(
            LibCloseOutRead.TRIGGER_LIQUIDATION_DISCOUNTED,
            RiskDiscountedLiquidationFacet.triggerLiquidationDiscounted.selector
        );
        assertEq(LibCloseOutRead.TRIGGER_LIQUIDATION_SPLIT, RiskSplitLiquidationFacet.triggerLiquidationSplit.selector);
        assertEq(
            LibCloseOutRead.TRIGGER_INTERNAL_MATCH_LIQUIDATION,
            RiskMatchLiquidationFacet.triggerInternalMatchLiquidation.selector
        );
        assertEq(LibCloseOutRead.TRIGGER_DEFAULT, DefaultedFacet.triggerDefault.selector);
        assertEq(LibCloseOutRead.TRIGGER_BASKET_LIQUIDATION, BasketLiquidationFacet.triggerBasketLiquidation.selector);
        assertEq(LibCloseOutRead.TRIGGER_BASKET_DEFAULT, BasketLiquidationFacet.triggerBasketDefault.selector);
        assertEq(LibCloseOutRead.PREVIEW_AS_CLOSE_OUT, ForcedSalePreviewFacet.previewAsCloseOut.selector);
        assertEq(LibCloseOutRead.RUN_EXIT, ExitInstructionFacet.runExit.selector);
        assertEq(LibCloseOutRead.RUN_REDUCE, ExitInstructionFacet.runReduce.selector);
        assertEq(LibCloseOutRead.TOP_UP_LOAN, StandingInstructionStepFacet.topUpLoan.selector);
        assertEq(LibCloseOutRead.RUN_BASKET_EXIT, BasketExitFacet.runBasketExit.selector);
        assertEq(LibCloseOutRead.RUN_BASKET_REDUCE, BasketExitFacet.runBasketReduce.selector);
    }
}
