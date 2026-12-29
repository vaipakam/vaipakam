// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestAccessLevel} from "./helpers/LibTestAccessLevel.sol";
import {LibTestOutflowLimit} from "./helpers/LibTestOutflowLimit.sol";
import {OutflowLimitFacet} from "../src/facets/OutflowLimitFacet.sol";
import {LibTestLienRecord} from "./helpers/LibTestLienRecord.sol";
import {LibAssetKind} from "../src/libraries/LibAssetKind.sol";
import {LibTestExposure} from "./helpers/LibTestExposure.sol";
import {Vm} from "forge-std/Vm.sol";
import {LibTestSlotFill} from "./helpers/LibTestSlotFill.sol";
import {InstantMarketBase} from "./InstantMarketTest.t.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {InstantMarketFacet} from "../src/facets/InstantMarketFacet.sol";
import {InstantFillFacet} from "../src/facets/InstantFillFacet.sol";
import {MarketLedgerFacet} from "../src/facets/MarketLedgerFacet.sol";
import {BorrowingFacet} from "../src/facets/BorrowingFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {CollateralSwapFacet} from "../src/facets/CollateralSwapFacet.sol";
import {PriceRecordFacet} from "../src/facets/PriceRecordFacet.sol";
import {LibLoanOnTime} from "../src/libraries/LibLoanOnTime.sol";
import {CollateralSwapCheckFacet} from "../src/facets/CollateralSwapCheckFacet.sol";
import {VaultOutflowFacet} from "../src/facets/VaultOutflowFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibCollateralStamp} from "../src/libraries/LibCollateralStamp.sol";
import {LibFallbackGate} from "../src/libraries/LibFallbackGate.sol";
import {ForcedSalePreviewFacet} from "../src/facets/ForcedSalePreviewFacet.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibIntentFill} from "../src/libraries/LibIntentFill.sol";
import {LibTiming} from "../src/libraries/LibTiming.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {MockSwapAdapter} from "./mocks/MockSwapAdapter.sol";
import {PartialFillSwapAdapter} from "./mocks/PartialFillSwapAdapter.sol";
import {LibTestCalmPair} from "./helpers/LibTestCalmPair.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {RefinanceFacet} from "../src/facets/RefinanceFacet.sol";
import {LibAdvance} from "../src/libraries/LibAdvance.sol";
import {VaultLedger} from "../src/vault/VaultLedger.sol";
import {LibVaultLienTypes as LT} from "../src/vault/LibVaultLienTypes.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";

/// @dev Test-only writes for loan states no short flow reaches, cut into the
///      test Diamond by {CollateralSwapTest._hooks}.
contract CollateralSwapTestHooks {
    function setCommitHash(uint256 loanId, bytes32 h) external {
        LibVaipakam.SwapToRepayIntentCommit storage c = LibVaipakam.storageSlot().intentCommits[loanId];
        c.orderHash = h;
        // Still running: a finished order gives way to the step.
        c.deadline = h == bytes32(0) ? 0 : type(uint64).max;
    }

    function setCollateralLiquidity(uint256 loanId, LibVaipakam.LiquidityStatus status) external {
        LibVaipakam.storageSlot().loans[loanId].collateralLiquidity = status;
    }

    function setFullTerm(uint256 loanId) external {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        loan.useFullTermInterest = true;
        loan.allowsPartialRepay = false;
    }

    function openAdvance(uint256 loanId) external {
        LibVaipakam.storageSlot().advances[loanId].open = true;
    }

    function recordFailedSale(uint256 loanId) external {
        LibFallbackGate.recordFailure(loanId);
    }
}

/**
 * @title  CollateralSwapTest
 * @notice #4191 — swap the whole collateral of an open loan for an asset the
 *         lender's slot agreed to, checked after as a new loan.
 */
contract CollateralSwapTest is InstantMarketBase {
    uint256 internal constant PRINCIPAL = 1000 ether;
    uint256 internal constant COLLATERAL = 2000 ether;

    address internal newColl;
    MockSwapAdapter internal adapter;
    uint256 internal adapterIdx;

    function setUp() public override {
        super.setUp();
        newColl = address(new ERC20Mock("NewCollateral", "NEW", 18));
        mockOracleLiquidity(newColl, LibVaipakam.LiquidityStatus.Liquid);
        mockOraclePrice(newColl, 1e8, 8);
        LibTestAccessLevel.mockForTier(address(diamond), newColl, 3);
        vm.mockCall(
            address(diamond), abi.encodeWithSignature("getEffectiveLiquidityTier(address)", newColl), abi.encode(uint8(3))
        );
        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(newColl, 8000);

        adapter = new MockSwapAdapter("swap");
        ERC20Mock(newColl).mint(address(adapter), 1_000_000 ether);
        AdminFacet(address(diamond)).addSwapAdapter(address(adapter));
        adapterIdx = AdminFacet(address(diamond)).getSwapAdapters().length - 1;
    }

    // ─── Helpers ─────────────────────────────────────────────────────

    /// @dev `lender`'s slot lends PRINCIPAL to `taker`; the loan is taken out
    ///      of its borrowing; `lender` holds a slot on (lending asset, newColl)
    ///      with the swap-in consent, both aged.
    function _open(bool consent) internal returns (uint256 loanId) {
        _slot(lender, 500, PRINCIPAL, true);
        _age();
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(lender);
        (, InstantMarketFacet.InstantFill[] memory fills) = _borrow(_req(PRINCIPAL, COLLATERAL, 700, PRINCIPAL), srcs);
        loanId = fills[0].loanId;
        vm.prank(taker);
        BorrowingFacet(address(diamond)).separate(loanId);
        _newPairSlot(lender, 500, consent);
        _ageBoth();
        _mockLtv(MAX_INIT_LTV_BPS);
    }

    function _newPairSlot(address who, uint256 rateBps, bool consent) internal {
        _newPairSlotSized(who, rateBps, PRINCIPAL, consent);
    }

    function _newPairSlotSized(address who, uint256 rateBps, uint256 maxExposure, bool consent) internal {
        vm.prank(who);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, newColl, 0, maxExposure, rateBps, MAX_INIT_LTV_BPS,
            TERM, MIN_FILL, false, 0, true, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
        if (consent) {
            vm.prank(who);
            CollateralSwapCheckFacet(address(diamond)).setSwapInSlot(mockERC20, newColl, 0, true);
        }
    }

    function _ageBoth() internal {
        vm.warp(vm.getBlockTimestamp() + 1 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, newColl);
    }

    function _mockLtv(uint256 ltv) internal {
        vm.mockCall(address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector), abi.encode(ltv));
    }

    CollateralSwapTestHooks internal hooksImpl;

    /// @dev The test-only write facet, cut once.
    function _hooks() internal returns (CollateralSwapTestHooks h) {
        h = CollateralSwapTestHooks(address(diamond));
        if (address(hooksImpl) != address(0)) return h;
        hooksImpl = new CollateralSwapTestHooks();
        bytes4[] memory sels = new bytes4[](5);
        sels[0] = CollateralSwapTestHooks.setCommitHash.selector;
        sels[1] = CollateralSwapTestHooks.openAdvance.selector;
        sels[2] = CollateralSwapTestHooks.setCollateralLiquidity.selector;
        sels[3] = CollateralSwapTestHooks.setFullTerm.selector;
        sels[4] = CollateralSwapTestHooks.recordFailedSale.selector;
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(hooksImpl), action: IDiamondCut.FacetCutAction.Add, functionSelectors: sels
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
    }

    function _calls() internal view returns (LibSwap.AdapterCall[] memory calls) {
        calls = new LibSwap.AdapterCall[](1);
        calls[0] = LibSwap.AdapterCall({adapterIdx: adapterIdx, data: ""});
    }

    /// @dev #4475 — a bound of none on the re-stamp.
    function _none() internal pure returns (LibCollateralStamp.Bound memory b) {
        b.maxLiqDiscountBps = 10_000;
    }

    function _swap(address caller, uint256 loanId) internal {
        vm.prank(caller);
        CollateralSwapFacet(address(diamond)).swapCollateral(
            loanId, newColl, 0, 0, _none(), _calls(), uint64(vm.getBlockTimestamp() + 1 hours)
        );
    }

    function _expectSwapRevert(address caller, uint256 loanId, bytes memory err) internal {
        LibSwap.AdapterCall[] memory calls = _calls();
        uint64 until = uint64(vm.getBlockTimestamp() + 1 hours);
        vm.prank(caller);
        vm.expectRevert(err);
        CollateralSwapFacet(address(diamond)).swapCollateral(loanId, newColl, 0, 0, _none(), calls, until);
    }

    // ─── The swap ────────────────────────────────────────────────────

    /// @dev The whole collateral is sold, the output sits in the same vault
    ///      as the loan's collateral, the lien and the pledged totals move to
    ///      the new asset, the pair-keyed ledger moves with the loan, and
    ///      every other term is unchanged.
    function test_swapsTheWholeCollateral() public {
        uint256 loanId = _open(true);
        LibVaipakam.Loan memory before = _loan(loanId);
        assertEq(before.collateralAmount, COLLATERAL);
        adapter.setOutputMultiplierBps(9_900);

        uint256 oldPledged = CollateralConcentrationFacet(address(diamond)).getConcentration(mockCollateralERC20).pledged;
        uint256 newPledgedBefore = CollateralConcentrationFacet(address(diamond)).getConcentration(newColl).pledged;
        uint256 vaultOldBefore = _vaultBal(taker, mockCollateralERC20);

        vm.recordLogs();
        _swap(taker, loanId);

        uint256 out = (COLLATERAL * 9_900) / 10_000;
        LibVaipakam.Loan memory afterLoan = _loan(loanId);
        assertEq(afterLoan.collateralAsset, newColl, "asset replaced");
        assertEq(afterLoan.collateralAmount, out, "the whole output is the collateral");
        assertEq(afterLoan.principal, before.principal, "principal unchanged");
        assertEq(afterLoan.interestRateBps, before.interestRateBps, "rate unchanged");
        assertEq(afterLoan.startTime, before.startTime, "start unchanged");
        assertEq(afterLoan.durationDays, before.durationDays, "term unchanged");
        assertEq(afterLoan.lender, before.lender, "lender unchanged");
        assertEq(afterLoan.borrower, before.borrower, "borrower unchanged");
        assertEq(uint8(afterLoan.collateralLiquidity), uint8(LibVaipakam.LiquidityStatus.Liquid), "stamped liquid");
        assertGt(afterLoan.liquidationLtvBpsAtInit, 0, "liquidation stamp re-taken");
        assertGt(afterLoan.initLtvCapBpsAtInit, 0, "cap stamp re-taken");
        LibTestLienRecord.follows(address(diamond), loanId);

        assertEq(vaultOldBefore - _vaultBal(taker, mockCollateralERC20), COLLATERAL, "old collateral left the vault");
        assertEq(_vaultBal(taker, newColl), out, "new collateral in the same vault");

        assertEq(
            CollateralConcentrationFacet(address(diamond)).getConcentration(mockCollateralERC20).pledged,
            oldPledged - COLLATERAL,
            "old asset no longer pledged"
        );
        assertEq(
            CollateralConcentrationFacet(address(diamond)).getConcentration(newColl).pledged - newPledgedBefore,
            out,
            "new asset pledged"
        );

        (uint256 oldLent,,) = MarketLedgerFacet(address(diamond)).getPairLedger(mockERC20, mockCollateralERC20);
        (uint256 newLent, uint256 newFromSlots, uint256 newInstant) =
            MarketLedgerFacet(address(diamond)).getPairLedger(mockERC20, newColl);
        assertEq(oldLent, 0, "old pair holds nothing");
        assertEq(newLent, PRINCIPAL, "new pair holds the loan");
        assertEq(newFromSlots, PRINCIPAL, "still slot-lent");
        assertEq(newInstant, PRINCIPAL, "still instant");

        bool seen;
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].topics[0] != CollateralSwapFacet.CollateralSwapped.selector) continue;
            assertEq(uint256(logs[i].topics[1]), loanId);
            assertEq(address(uint160(uint256(logs[i].topics[2]))), taker, "actor");
            assertEq(address(uint160(uint256(logs[i].topics[3]))), lender, "consenting lender");
            (address vaultOwner, address oldAsset, uint256 oldAmount, address na, uint256 newAmount, uint8 slot,) =
                abi.decode(logs[i].data, (address, address, uint256, address, uint256, uint8, uint256));
            assertEq(vaultOwner, taker);
            assertEq(oldAsset, mockCollateralERC20);
            assertEq(oldAmount, COLLATERAL);
            assertEq(na, newColl);
            assertEq(newAmount, out);
            assertEq(slot, 0);
            seen = true;
        }
        assertTrue(seen, "event emitted");
    }

    // ─── The lender's agreement ──────────────────────────────────────

    function test_endsTheRecordOfFailedSales() public {
        uint256 loanId = _open(true);
        _hooks().recordFailedSale(loanId);
        (uint256 fails,,) = ForcedSalePreviewFacet(address(diamond)).getFallbackGate(loanId);
        assertEq(fails, 1, "a failed sale of the old collateral stands");
        _swap(taker, loanId);
        (fails,,) = ForcedSalePreviewFacet(address(diamond)).getFallbackGate(loanId);
        assertEq(fails, 0, "it says nothing about the new collateral");
    }

    /// @dev Without the slot's consent the swap is refused.
    function test_refusedWithoutTheSwapInConsent() public {
        uint256 loanId = _open(false);
        _expectSwapRevert(
            taker,
            loanId,
            abi.encodeWithSelector(CollateralSwapCheckFacet.SwapInNotOffered.selector, lender, newColl, uint8(0))
        );
    }

    function test_refusedWhileTheConsentIsFresh() public {
        uint256 loanId = _open(false);
        vm.prank(lender);
        CollateralSwapCheckFacet(address(diamond)).setSwapInSlot(mockERC20, newColl, 0, true);
        LibSwap.AdapterCall[] memory calls = _calls();
        uint64 until = uint64(vm.getBlockTimestamp() + 1 hours);
        vm.prank(taker);
        vm.expectPartialRevert(LibTiming.IntentTermsTooFresh.selector);
        CollateralSwapFacet(address(diamond)).swapCollateral(loanId, newColl, 0, 0, _none(), calls, until);
    }

    function test_settingTheSlotAgainClearsTheConsent() public {
        _open(true);
        assertTrue(CollateralSwapCheckFacet(address(diamond)).getSwapInSlot(lender, mockERC20, newColl, 0).consent);
        _newPairSlot(lender, 500, false);
        assertFalse(
            CollateralSwapCheckFacet(address(diamond)).getSwapInSlot(lender, mockERC20, newColl, 0).consent,
            "new terms need a new consent"
        );
    }

    function test_consentRefusedWithoutAnActiveSlot() public {
        vm.prank(lender2);
        vm.expectRevert(LibIntentFill.LenderIntentInactive.selector);
        CollateralSwapCheckFacet(address(diamond)).setSwapInSlot(mockERC20, newColl, 0, true);
    }

    function test_refusedWhenTheLoanRateIsBelowTheSlot() public {
        uint256 loanId = _open(false);
        _newPairSlot(lender, 900, true);
        _ageBoth();
        _expectSwapRevert(
            taker,
            loanId,
            abi.encodeWithSelector(CollateralSwapCheckFacet.SwapInRateBelowSlot.selector, uint256(500), uint256(900))
        );
    }

    function test_refusedWhenTheLtvIsAboveTheSlot() public {
        uint256 loanId = _open(true);
        _mockLtv(MAX_INIT_LTV_BPS + 1);
        _expectSwapRevert(
            taker,
            loanId,
            abi.encodeWithSelector(
                CollateralSwapCheckFacet.SwapInLtvAboveSlot.selector, uint256(MAX_INIT_LTV_BPS + 1), uint256(MAX_INIT_LTV_BPS)
            )
        );
    }

    // ─── The new-loan check ──────────────────────────────────────────

    /// @dev A swap is no rescue: a loan that would not pass the opening check
    ///      afterwards is refused, and the sale with it.
    function test_refusedWhenTheNewLoanCheckFails() public {
        uint256 loanId = _open(true);
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector), abi.encode(uint256(1e18))
        );
        uint256 vaultBefore = _vaultBal(taker, mockCollateralERC20);
        LibSwap.AdapterCall[] memory calls = _calls();
        uint64 until = uint64(vm.getBlockTimestamp() + 1 hours);
        vm.prank(taker);
        vm.expectRevert();
        CollateralSwapFacet(address(diamond)).swapCollateral(loanId, newColl, 0, 0, _none(), calls, until);
        assertEq(_vaultBal(taker, mockCollateralERC20), vaultBefore, "nothing sold");
        assertEq(_loan(loanId).collateralAsset, mockCollateralERC20, "loan unchanged");
    }

    /// @dev #4164 (PRC-540) — the swap pledges the collateral in the new
    ///      asset as an opening would, so a new asset whose exposure limit
    ///      is full refuses it, and nothing is sold.
    function test_refusedWhenTheNewAssetsExposureLimitIsFull() public {
        uint256 loanId = _open(true);
        LibTestExposure.setPledged(address(diamond), newColl, 1e30);
        uint256 vaultBefore = _vaultBal(taker, mockCollateralERC20);
        LibSwap.AdapterCall[] memory calls = _calls();
        uint64 until = uint64(vm.getBlockTimestamp() + 1 hours);
        vm.prank(taker);
        vm.expectPartialRevert(IVaipakamErrors.ExposureLimitReached.selector);
        CollateralSwapFacet(address(diamond)).swapCollateral(loanId, newColl, 0, 0, _none(), calls, until);
        assertEq(_vaultBal(taker, mockCollateralERC20), vaultBefore, "nothing sold");
        assertEq(_loan(loanId).collateralAsset, mockCollateralERC20, "loan unchanged");
    }

    /// @dev PRC-540 / PRC-541 — the swap counts in full against the new
    ///      asset: one unit inside the room is admitted.
    function test_admittedOneUnitInsideTheNewAssetsRoom() public {
        uint256 loanId = _open(true);
        uint256 limitAmount = CollateralConcentrationFacet(address(diamond)).getExposure(newColl).limitAmount;
        // The mock adapter delivers 1:1, so the swap pledges COLLATERAL of
        // newColl; leave room for it and one unit more.
        LibTestExposure.setPledged(address(diamond), newColl, limitAmount - COLLATERAL - 1);
        assertEq(CollateralConcentrationFacet(address(diamond)).getExposure(newColl).roomAmount, COLLATERAL + 1);
        // An asset this near its limit is at the highest concentration level,
        // where the loan-to-value cap is lower.
        _mockLtv(3000);
        _swap(taker, loanId);
        assertEq(_loan(loanId).collateralAsset, newColl, "swapped");
        assertEq(CollateralConcentrationFacet(address(diamond)).getExposure(newColl).roomAmount, 1, "counted in full");
    }

    /// @dev PRC-636 — a swap INTO an asset whose pledged record is short is
    ///      refused by name, and the sale is undone with it.
    function test_refusedIntoAnAssetWhoseRecordIsShort() public {
        uint256 loanId = _open(true);
        LibTestExposure.setShort(address(diamond), newColl);
        uint256 vaultBefore = _vaultBal(taker, mockCollateralERC20);
        LibSwap.AdapterCall[] memory calls = _calls();
        uint64 until = uint64(vm.getBlockTimestamp() + 1 hours);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.PledgeRecordShort.selector, newColl));
        CollateralSwapFacet(address(diamond)).swapCollateral(loanId, newColl, 0, 0, _none(), calls, until);
        assertEq(_vaultBal(taker, mockCollateralERC20), vaultBefore, "nothing sold");
        assertEq(_loan(loanId).collateralAsset, mockCollateralERC20, "loan unchanged");
    }

    /// @dev PRC-636 — a swap OUT OF an asset whose pledged record is short
    ///      goes through: on that side it is a release, which never refuses.
    function test_admittedOutOfAnAssetWhoseRecordIsShort() public {
        uint256 loanId = _open(true);
        LibTestExposure.setShort(address(diamond), mockCollateralERC20);
        _swap(taker, loanId);
        assertEq(_loan(loanId).collateralAsset, newColl, "swapped out of the short asset");
    }

    /// @dev PRC-540 / PRC-636 — the preview names the exposure refusal the
    ///      step would raise: a full limit, then a short record.
    function test_previewNamesTheExposureRefusal() public {
        uint256 loanId = _open(true);
        LibTestExposure.setPledged(address(diamond), newColl, 1e30);
        CollateralSwapCheckFacet.SwapCollateralPreview memory p =
            CollateralSwapCheckFacet(address(diamond)).previewSwapCollateral(loanId, taker, newColl, 0);
        assertEq(
            p.refusal,
            abi.encodeWithSelector(IVaipakamErrors.ExposureLimitReached.selector, newColl, uint256(0), COLLATERAL),
            "full limit named"
        );
        LibTestExposure.setPledged(address(diamond), newColl, 0);
        LibTestExposure.setShort(address(diamond), newColl);
        p = CollateralSwapCheckFacet(address(diamond)).previewSwapCollateral(loanId, taker, newColl, 0);
        assertEq(p.refusal, abi.encodeWithSelector(IVaipakamErrors.PledgeRecordShort.selector, newColl), "short named");
        assertEq(_loan(loanId).collateralAsset, mockCollateralERC20, "the run unwound");
    }

    // ─── The loan's refusals ─────────────────────────────────────────

    function test_refusedWhileTheLoanCountsInABorrowing() public {
        _slot(lender, 500, PRINCIPAL, true);
        _age();
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(lender);
        (uint256 groupId, InstantMarketFacet.InstantFill[] memory fills) =
            _borrow(_req(PRINCIPAL, COLLATERAL, 700, PRINCIPAL), srcs);
        _newPairSlot(lender, 500, true);
        _ageBoth();
        _expectSwapRevert(
            taker,
            fills[0].loanId,
            abi.encodeWithSelector(CollateralSwapCheckFacet.CollateralSwapInBorrowing.selector, fills[0].loanId, groupId)
        );
    }

    function test_refusedPastTheDueDate() public {
        uint256 loanId = _open(true);
        vm.warp(vm.getBlockTimestamp() + uint256(TERM) * 1 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, newColl);
        LibSwap.AdapterCall[] memory calls = _calls();
        uint64 until = uint64(vm.getBlockTimestamp() + 1 hours);
        vm.prank(taker);
        vm.expectPartialRevert(LibLoanOnTime.LoanPastDue.selector);
        CollateralSwapFacet(address(diamond)).swapCollateral(loanId, newColl, 0, 0, _none(), calls, until);
    }

    function test_refusesTheSameOrALendingAsset() public {
        uint256 loanId = _open(true);
        LibSwap.AdapterCall[] memory calls = _calls();
        uint64 until = uint64(vm.getBlockTimestamp() + 1 hours);
        vm.prank(taker);
        vm.expectRevert(
            abi.encodeWithSelector(CollateralSwapCheckFacet.CollateralSwapAssetRefused.selector, mockCollateralERC20)
        );
        CollateralSwapFacet(address(diamond)).swapCollateral(loanId, mockCollateralERC20, 0, 0, _none(), calls, until);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(CollateralSwapCheckFacet.CollateralSwapAssetRefused.selector, mockERC20));
        CollateralSwapFacet(address(diamond)).swapCollateral(loanId, mockERC20, 0, 0, _none(), calls, until);
    }

    function test_refusesAnIlliquidNewAsset() public {
        uint256 loanId = _open(true);
        mockOracleLiquidity(newColl, LibVaipakam.LiquidityStatus.Illiquid);
        _expectSwapRevert(
            taker, loanId, abi.encodeWithSelector(CollateralSwapCheckFacet.CollateralSwapAssetRefused.selector, newColl)
        );
    }

    /// @dev PLT-110: an asset that answers as an NFT never replaces the
    ///      collateral, liquid or not; the preview says so too.
    function test_refusesANewAssetThatAnswersAsAnNft() public {
        uint256 loanId = _open(true);
        vm.mockCall(newColl, abi.encodeWithSignature("supportsInterface(bytes4)", bytes4(0x80ac58cd)), abi.encode(true));
        _expectSwapRevert(
            taker, loanId, abi.encodeWithSelector(LibAssetKind.AssetNotOfStatedKind.selector, newColl, uint8(0))
        );
    }

    function test_refusedForAStranger() public {
        uint256 loanId = _open(true);
        _expectSwapRevert(makeAddr("stranger"), loanId, abi.encodeWithSelector(IVaipakamErrors.NotNFTOwner.selector));
    }

    /// @dev The preview asks the same who-may-ask rule as the step, for the
    ///      caller it is asked about: a caller who does not manage the
    ///      borrower position gets the step's own refusal.
    function test_previewReportsAStrangersRefusal() public {
        uint256 loanId = _open(true);
        CollateralSwapCheckFacet.SwapCollateralPreview memory p = CollateralSwapCheckFacet(address(diamond))
            .previewSwapCollateral(loanId, makeAddr("stranger"), newColl, 0);
        assertEq(p.refusal, abi.encodeWithSelector(IVaipakamErrors.NotNFTOwner.selector), "the step's own refusal");
    }

    /// @dev The slot reads the loan's own lifecycle terms: a full-term loan
    ///      fits a slot that does not accept pro-rata loans, and a pro-rata
    ///      loan does not.
    function _newPairSlotFullTermOnly() internal {
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, newColl, 0, PRINCIPAL, 500, MAX_INIT_LTV_BPS,
            TERM, MIN_FILL, false, 0, false, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
        vm.prank(lender);
        CollateralSwapCheckFacet(address(diamond)).setSwapInSlot(mockERC20, newColl, 0, true);
        _ageBoth();
    }

    function test_fullTermLoanSwapsIntoAFullTermOnlySlot() public {
        uint256 loanId = _open(false);
        _hooks().setFullTerm(loanId);
        _newPairSlotFullTermOnly();
        _swap(taker, loanId);
        assertEq(_loan(loanId).collateralAsset, newColl, "swapped");
    }

    function test_proRataLoanRefusedByAFullTermOnlySlot() public {
        uint256 loanId = _open(false);
        _newPairSlotFullTermOnly();
        _expectSwapRevert(taker, loanId, abi.encodeWithSelector(LibIntentFill.LenderIntentFullTermRequired.selector));
    }

    /// @dev The consenting slot's smallest loan applies as on every fill:
    ///      a loan whose outstanding principal is below it is refused.
    function test_refusedBelowTheSlotsSmallestLoan() public {
        uint256 loanId = _open(false);
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, newColl, 0, 2 * PRINCIPAL, 500, MAX_INIT_LTV_BPS,
            TERM, PRINCIPAL + 1, false, 0, true, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
        vm.prank(lender);
        CollateralSwapCheckFacet(address(diamond)).setSwapInSlot(mockERC20, newColl, 0, true);
        _ageBoth();
        _expectSwapRevert(taker, loanId, abi.encodeWithSelector(LibIntentFill.LenderIntentFillBelowMin.selector));
    }

    /// @dev A route that sells half the collateral at twice the output per
    ///      unit, so only the whole-collateral rule can refuse it.
    function _addPartialRoute() private returns (uint256 index) {
        PartialFillSwapAdapter partialAdapter = new PartialFillSwapAdapter();
        partialAdapter.setSpendBps(5_000);
        partialAdapter.setOutputPerInputBps(20_000);
        ERC20Mock(newColl).mint(address(partialAdapter), 1_000_000 ether);
        AdminFacet(address(diamond)).addSwapAdapter(address(partialAdapter));
        return AdminFacet(address(diamond)).getSwapAdapters().length - 1;
    }

    /// @dev One loan holds one collateral asset: a route that sells only
    ///      part is a failed route.
    function test_refusesAPartialSale() public {
        uint256 loanId = _open(true);
        LibSwap.AdapterCall[] memory calls = new LibSwap.AdapterCall[](1);
        calls[0] = LibSwap.AdapterCall({adapterIdx: _addPartialRoute(), data: ""});
        uint64 until = uint64(vm.getBlockTimestamp() + 1 hours);
        vm.prank(taker);
        vm.expectRevert(CollateralSwapFacet.CollateralSwapAllRoutesFailed.selector);
        CollateralSwapFacet(address(diamond)).swapCollateral(loanId, newColl, 0, 0, _none(), calls, until);
        assertEq(_loan(loanId).collateralAsset, mockCollateralERC20, "loan unchanged");
    }

    /// @dev Three routes: a switched-off one leaves a record with its reason,
    ///      one that sells half is passed over, and the third sells all of it.
    function test_theNextRouteIsTriedAfterASkippedAndAPartialOne() public {
        uint256 loanId = _open(true);
        address off = address(new MockSwapAdapter("off"));
        AdminFacet(address(diamond)).addSwapAdapter(off);
        uint256 offIndex = AdminFacet(address(diamond)).getSwapAdapters().length - 1;
        AdminFacet(address(diamond)).setSwapAdapterDisabled(off, true);

        LibSwap.AdapterCall[] memory whole = _calls();
        LibSwap.AdapterCall[] memory calls = new LibSwap.AdapterCall[](3);
        calls[0] = LibSwap.AdapterCall({adapterIdx: offIndex, data: ""});
        calls[1] = LibSwap.AdapterCall({adapterIdx: _addPartialRoute(), data: ""});
        calls[2] = whole[0];
        uint64 until = uint64(vm.getBlockTimestamp() + 1 hours);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit LibSwap.SwapAdapterSkipped(loanId, offIndex, off, LibSwap.SwapVenuePaused.selector);
        vm.expectEmit(true, true, false, false, address(diamond));
        emit LibSwap.SwapAdapterAttempted(loanId, calls[1].adapterIdx, address(0), false);
        vm.prank(taker);
        CollateralSwapFacet(address(diamond)).swapCollateral(loanId, newColl, 0, 0, _none(), calls, until);
        assertEq(_loan(loanId).collateralAsset, newColl, "swapped through the third route");
    }

    function test_refusesAnOutputBelowTheFloor() public {
        uint256 loanId = _open(true);
        // Expected out 1:1, the slippage cap allows a few percent: half is
        // below any floor.
        adapter.setOutputMultiplierBps(5_000);
        _expectSwapRevert(taker, loanId, abi.encodeWithSelector(CollateralSwapFacet.CollateralSwapAllRoutesFailed.selector));
    }

    // ─── The slot record moves with the loan ─────────────────────────

    /// @dev A loan a slot holds leaves the old pair's slot and joins the
    ///      consenting slot: the old slot's live figure falls to zero, the
    ///      new slot's rises by the principal, the pair
    ///      ledger follows the loan, and the slot figure and Lent agree.
    function test_slotHeldLoanMovesToTheConsentingSlot() public {
        uint256 loanId = _open(true);
        (,, uint256 oldLiveBefore) = MarketLedgerFacet(address(diamond)).getSlotLedger(lender, mockERC20, mockCollateralERC20, 0);
        assertEq(oldLiveBefore, PRINCIPAL, "held by the old slot");

        vm.recordLogs();
        _swap(taker, loanId);
        assertEq(LibTestSlotFill.statedFor(vm.getRecordedLogs(), loanId), 0, "no slot lent: no waiting time is stated");

        (,, uint256 oldLive) = MarketLedgerFacet(address(diamond)).getSlotLedger(lender, mockERC20, mockCollateralERC20, 0);
        (,, uint256 newLive) = MarketLedgerFacet(address(diamond)).getSlotLedger(lender, mockERC20, newColl, 0);
        assertEq(oldLive, 0, "the old slot no longer holds it");
        assertEq(newLive, PRINCIPAL, "the consenting slot holds it");
        (, uint256 fromSlots,) = MarketLedgerFacet(address(diamond)).getPairLedger(mockERC20, newColl);
        assertEq(fromSlots, newLive, "Lent from slots on the pair matches the slot figure");
    }

    /// @dev #3379 B3 2c-3b — the move between slots keeps the vault's
    ///      record of what the loan drew from the lending balance, so its
    ///      returns can still renew within the owner's terms.
    function test_slotMoveKeepsTheVaultFundingRecord() public {
        _slotMoveKeepsTheRecord(0);
    }

    /// @dev Codex #4900: the same after an unrelated draw on the lending
    ///      balance in the same transaction (the owner withdraws, then
    ///      swaps). That draw funded nothing, so it never becomes the record.
    function test_slotMoveKeepsTheRecordAfterAnUnrelatedWithdrawal() public {
        _slotMoveKeepsTheRecord(1 ether);
    }

    /// @dev One transaction: the lender takes `amount` of their lending
    ///      balance out, then the borrower's collateral is swapped.
    function withdrawThenSwap(uint256 loanId, uint256 amount) external {
        if (amount != 0) {
            vm.prank(lender);
            LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, amount, lender, amount);
        }
        _swap(taker, loanId);
    }

    function _slotMoveKeepsTheRecord(uint256 withdrawn) private {
        uint256 loanId = _open(true);
        if (withdrawn != 0) {
            ERC20Mock(mockERC20).mint(lender, withdrawn);
            vm.prank(lender);
            ERC20(mockERC20).approve(address(diamond), withdrawn);
            vm.prank(lender);
            LibTestOfferPost.addLendingBalance(
                address(diamond), mockERC20, withdrawn, type(uint256).max, false, type(uint64).max
            );
        }
        VaipakamVaultImplementation v =
            VaipakamVaultImplementation(VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender));
        uint256 position = _loan(loanId).lenderTokenId;
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienPrincipalBack, (mockERC20, loanId, position, 7 ether)));
        LT.Funded memory before = abi.decode(v.ledger(abi.encodeCall(VaultLedger.fundedOf, (loanId))), (LT.Funded));
        uint256 owedBefore = abi.decode(v.ledger(abi.encodeCall(VaultLedger.owedOutOf, (mockERC20))), (uint256));
        assertEq(before.drew, PRINCIPAL, "the fill recorded its draw");

        this.withdrawThenSwap(loanId, withdrawn);

        LT.Funded memory afterMove = abi.decode(v.ledger(abi.encodeCall(VaultLedger.fundedOf, (loanId))), (LT.Funded));
        assertEq(afterMove.key, before.key, "record kept");
        assertEq(afterMove.drew, before.drew, "what it drew unchanged");
        assertEq(afterMove.renewed, before.renewed);
        assertEq(afterMove.back, 7 ether, "and what arrived back");
        assertEq(
            abi.decode(v.ledger(abi.encodeCall(VaultLedger.owedOutOf, (mockERC20))), (uint256)),
            owedBefore,
            "what the row's loans owe it unchanged"
        );
    }

    /// @dev The consenting slot's exposure limit counts the loan it takes.
    function test_refusedWhenTheLoanDoesNotFitTheSlotsExposure() public {
        uint256 loanId = _open(false);
        _newPairSlotSized(lender, 500, PRINCIPAL - 1, true);
        _ageBoth();
        _expectSwapRevert(taker, loanId, abi.encodeWithSelector(LibIntentFill.LenderIntentExposureExceeded.selector));
    }

    // ─── Paused assets ───────────────────────────────────────────────

    function test_refusedWhenAnyAssetIsPaused() public {
        uint256 loanId = _open(true);
        address[3] memory assets = [newColl, mockCollateralERC20, mockERC20];
        for (uint256 i; i < 3; i++) {
            AdminFacet(address(diamond)).pauseAsset(assets[i], LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
            _expectSwapRevert(taker, loanId, abi.encodeWithSelector(IVaipakamErrors.AssetPaused.selector, assets[i]));
            AdminFacet(address(diamond)).unpauseAsset(assets[i], keccak256("lift"));
        }
        _swap(taker, loanId);
    }

    // ─── A loan already in another step ──────────────────────────────

    function test_refusedForEachBusyReason() public {
        uint256 loanId = _open(true);
        TestMutatorFacet m = TestMutatorFacet(address(diamond));
        CollateralSwapTestHooks h = _hooks();

        m.setLoanToOffsetOfferIdRaw(loanId, 77);
        _expectBusy(loanId, 1);
        m.setLoanToOffsetOfferIdRaw(loanId, 0);

        m.setPrepayListingOrderHash(loanId, keccak256("listing"));
        _expectBusy(loanId, 2);
        m.setPrepayListingOrderHash(loanId, bytes32(0));

        h.setCommitHash(loanId, keccak256("commit"));
        _expectBusy(loanId, 3);
        h.setCommitHash(loanId, bytes32(0));

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RefinanceFacet.getRefinanceRequest.selector, loanId),
            abi.encode(uint256(77), true)
        );
        _expectBusy(loanId, 4);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RefinanceFacet.getRefinanceRequest.selector, loanId),
            abi.encode(uint256(0), false)
        );

        m.setLoanToSaleOfferIdRaw(loanId, 77);
        _expectBusy(loanId, 5);
        m.setLoanToSaleOfferIdRaw(loanId, 0);
    }

    function _expectBusy(uint256 loanId, uint8 reason) internal {
        _expectSwapRevert(
            taker, loanId, abi.encodeWithSelector(CollateralSwapCheckFacet.CollateralSwapLoanBusy.selector, loanId, reason)
        );
    }

    function test_refusedWhileAnAdvanceIsOpen() public {
        uint256 loanId = _open(true);
        _hooks().openAdvance(loanId);
        _expectSwapRevert(taker, loanId, abi.encodeWithSelector(LibAdvance.AdvanceLocksPosition.selector, loanId));
    }

    // ─── Protected and flagged parties ───────────────────────────────

    function test_refusedForAHolderUnderTheLock() public {
        _refusedForAHolderUnderTheLock(false);
    }

    /// @dev The same with the vault locked and the platform side not applied.
    function test_refusedForAHolderUnderTheLock_vaultLocked() public {
        _refusedForAHolderUnderTheLock(true);
    }

    function _refusedForAHolderUnderTheLock(bool vaultLock) internal {
        uint256 loanId = _open(true);
        LibTestProtection.hold(address(diamond), taker, vaultLock);
        _expectSwapRevert(taker, loanId, abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, taker));
    }

    /// @dev #4211 — a collateral swap is the holder's own choice to sell the
    ///      collateral, so it moves under the holder-sale reason: while the
    ///      borrower side is newly held (inside the withdrawal delay), the
    ///      holder-step guard refuses it, and nothing is parked or sold.
    function test_refusedWhileTheBorrowerSideIsNewlyHeld() public {
        uint256 loanId = _open(true);
        LibTestOutflowLimit.setDelay(address(diamond), 72 hours);
        (uint8 code, uint256 at) = VaultOutflowFacet(address(diamond)).holderStepBlocker(loanId, taker);
        assertGt(at, vm.getBlockTimestamp(), "inside the delay");
        assertTrue(code != 0, "the guard reports a blocker");
        _expectSwapRevert(
            taker, loanId, abi.encodeWithSelector(IVaipakamErrors.BorrowerSideNewlyHeld.selector, loanId, at)
        );
        assertEq(_loan(loanId).collateralAsset, mockCollateralERC20, "nothing sold");
    }

    /// @dev #4211 — the wait counts from the borrower side's receipt. The
    ///      side reaches `buyer` by `how`: 0 a sale (a market operator the
    ///      holder approved moves it), 1 a hand-over (the holder's own
    ///      transfer). An instant before the wait ends the swap is refused,
    ///      and the preview names the same refusal; at the end it runs.
    function _swapAcrossTheWait(uint8 how) internal {
        uint256 loanId = _open(true);
        uint256 tokenId = _loan(loanId).borrowerTokenId;
        address buyer = makeAddr("buyer");
        if (how == 0) {
            address market = makeAddr("market");
            LibTestPositionNFT.waitOutCooldown(address(diamond), tokenId);
            vm.prank(taker);
            LibTestPositionNFT.core(address(diamond)).approve(market, tokenId);
            vm.prank(market);
            LibTestPositionNFT.core(address(diamond)).transferFrom(taker, buyer, tokenId);
        } else {
            LibTestPositionNFT.move(address(diamond), tokenId, buyer);
        }
        uint256 received = vm.getBlockTimestamp();
        assertEq(LibTestPositionNFT.core(address(diamond)).heldSince(tokenId), received, "held from the receipt");
        (, uint256 at) = VaultOutflowFacet(address(diamond)).holderStepBlocker(loanId, buyer);
        assertGt(at, received, "a wait from the receipt");

        _calmAt(at - 1);
        bytes memory refusal = abi.encodeWithSelector(IVaipakamErrors.BorrowerSideNewlyHeld.selector, loanId, at);
        assertEq(
            CollateralSwapCheckFacet(address(diamond)).previewSwapCollateral(loanId, buyer, newColl, 0).refusal,
            refusal,
            "the preview names the wait"
        );
        _expectSwapRevert(buyer, loanId, refusal);

        _calmAt(at);
        assertEq(
            CollateralSwapCheckFacet(address(diamond)).previewSwapCollateral(loanId, buyer, newColl, 0).refusal,
            "",
            "the preview clears with the wait"
        );
        _swap(buyer, loanId);
        assertEq(_loan(loanId).collateralAsset, newColl, "swapped once the wait is over");
        assertEq(_loan(loanId).borrower, buyer, "in the new holder's vault");
    }

    /// @dev Land the clock exactly on `t` with both pairs calm: a checkpoint
    ///      in each of the two whole hours before `t`'s hour (one already
    ///      passed is taken as written by an earlier call), then `t` itself.
    ///      (LibTestCalmPair moves the clock past its own hour, so it cannot
    ///      land on a chosen instant.)
    function _calmAt(uint256 t) internal {
        uint256 hourStart = (t / 1 hours) * 1 hours;
        address[] memory assets = new address[](3);
        (assets[0], assets[1], assets[2]) = (mockERC20, mockCollateralERC20, newColl);
        for (uint256 back = 2; back >= 1; --back) {
            uint256 h = hourStart - back * 1 hours;
            uint256 now_ = vm.getBlockTimestamp();
            if (now_ >= h + 1 hours) continue; // that hour's checkpoint is already written
            if (now_ < h) vm.warp(h);
            PriceRecordFacet(address(diamond)).checkpointHourlyPrices(assets);
        }
        vm.warp(t);
    }

    /// @custom:spec VLT-157 extra
    function test_waitAfterASale_refusedAnInstantBefore_runsAtTheEnd() public {
        _swapAcrossTheWait(0);
    }

    /// @custom:spec VLT-157 extra
    function test_waitAfterAHandOver_refusedAnInstantBefore_runsAtTheEnd() public {
        _swapAcrossTheWait(1);
    }

    /// @dev Under the holder's lock the swap is refused and the preview
    ///      names the lock; past the wait, so the lock alone refuses.
    /// @custom:spec VLT-422 extra
    function test_previewNamesTheLock() public {
        _previewNamesTheLock(false);
    }

    /// @dev The same with the vault locked and the platform side not applied.
    function test_previewNamesTheLock_vaultLocked() public {
        _previewNamesTheLock(true);
    }

    function _previewNamesTheLock(bool vaultLock) internal {
        uint256 loanId = _open(true);
        (, uint256 at) = VaultOutflowFacet(address(diamond)).holderStepBlocker(loanId, taker);
        _calmAt(at + 3 hours);
        LibTestProtection.hold(address(diamond), taker, vaultLock);
        bytes memory refusal = abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, taker);
        assertEq(
            CollateralSwapCheckFacet(address(diamond)).previewSwapCollateral(loanId, taker, newColl, 0).refusal,
            refusal,
            "the preview names the lock"
        );
        _expectSwapRevert(taker, loanId, refusal);
    }

    /// @dev Inside the wait on the holder's own loan: the preview names the
    ///      same refusal the step raises.
    /// @custom:spec VLT-157 extra
    function test_previewNamesTheWait() public {
        uint256 loanId = _open(true);
        LibTestOutflowLimit.setDelay(address(diamond), 72 hours);
        (, uint256 at) = VaultOutflowFacet(address(diamond)).holderStepBlocker(loanId, taker);
        assertGt(at, vm.getBlockTimestamp(), "inside the delay");
        assertEq(
            CollateralSwapCheckFacet(address(diamond)).previewSwapCollateral(loanId, taker, newColl, 0).refusal,
            abi.encodeWithSelector(IVaipakamErrors.BorrowerSideNewlyHeld.selector, loanId, at),
            "the preview names the wait"
        );
    }

    function test_refusedForAFlaggedCallerOrLender() public {
        uint256 loanId = _open(true);
        MockSanctionsList list = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));

        list.setFlagged(taker, true);
        _expectSwapRevert(taker, loanId, abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, taker));
        list.setFlagged(taker, false);

        list.setFlagged(lender, true);
        _expectSwapRevert(taker, loanId, abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, lender));
        list.setFlagged(lender, false);

        // PLT-065: the swap changes the lender's exposure, so an unreadable
        // screen refuses it rather than passing it.
        list.setRevertOnRead(true);
        _expectSwapRevert(taker, loanId, abi.encodeWithSelector(IVaipakamErrors.SanctionsOracleUnavailable.selector));
    }

    // ─── A period due ────────────────────────────────────────────────

    function test_refusedWhileAPeriodIsDue() public {
        uint256 loanId = _open(true);
        LibVaipakam.Loan memory l = _loan(loanId);
        l.periodicInterestCadence = LibVaipakam.PeriodicInterestCadence.Monthly;
        l.lastPeriodicInterestSettledAt = uint64(l.startTime);
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        // The period ends with the term: at the due date itself, not past it.
        vm.warp(l.startTime + 30 days);
        LibSwap.AdapterCall[] memory calls = _calls();
        uint64 until = uint64(vm.getBlockTimestamp() + 1 hours);
        vm.prank(taker);
        vm.expectPartialRevert(LibLoanOnTime.LoanInterestDue.selector);
        CollateralSwapFacet(address(diamond)).swapCollateral(loanId, newColl, 0, 0, _none(), calls, until);
    }

    // ─── The re-stamp ────────────────────────────────────────────────

    /// @dev The discount tier is re-read on the new asset: a new asset with
    ///      no close-out tier clears the old asset's stamp.
    function test_restampClearsTheDiscountTier() public {
        uint256 loanId = _open(true);
        LibVaipakam.Loan memory l = _loan(loanId);
        l.liqDiscountTierAtInit = 2;
        l.liqDiscountBpsAtInit = 300;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getCloseOutLiquidityTier.selector, newColl),
            abi.encode(uint8(0))
        );
        _swap(taker, loanId);
        LibVaipakam.Loan memory afterLoan = _loan(loanId);
        assertEq(afterLoan.liqDiscountTierAtInit, 0, "tier cleared");
        assertEq(afterLoan.liqDiscountBpsAtInit, 0, "discount cleared");
    }

    /// @dev PRC-535 (owner-account review): a loan that opened without the
    ///      discounted route does not gain it on a swap to an asset that has
    ///      a tier; the route stays closed for the loan's life.
    function test_restampKeepsAClosedRouteClosed() public {
        uint256 loanId = _open(true);
        LibVaipakam.Loan memory l = _loan(loanId);
        l.liqDiscountTierAtInit = 0;
        l.liqDiscountBpsAtInit = 0;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveCloseOutLiquidityTier.selector, newColl),
            abi.encode(uint8(3))
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, newColl),
            abi.encode(uint8(3))
        );
        _swap(taker, loanId);
        assertEq(_loan(loanId).liqDiscountTierAtInit, 0, "still closed");
    }

    // ─── The preview ─────────────────────────────────────────────────

    function test_previewStatesTheFiguresAndNoRefusal() public {
        uint256 loanId = _open(true);
        CollateralSwapCheckFacet.SwapCollateralPreview memory p =
            CollateralSwapCheckFacet(address(diamond)).previewSwapCollateral(loanId, taker, newColl, 0);
        assertEq(p.refusal.length, 0, "no refusal");
        assertEq(p.expectedOut, COLLATERAL, "1:1 expected");
        assertLt(p.minOut, p.expectedOut, "floor below expected");
        assertEq(p.ltvBpsAfter, MAX_INIT_LTV_BPS, "ltv read on the run");
        assertGt(p.hfAfter, 0, "health factor read");
        assertGt(p.capBps, 0, "cap read");
        assertGt(p.hfFloor, 0, "floor stated");
        assertEq(p.slotMaxLtvBps, MAX_INIT_LTV_BPS, "slot ceiling stated");
        // The run unwound.
        assertEq(_loan(loanId).collateralAsset, mockCollateralERC20, "nothing changed");
    }

    function test_previewReturnsTheStepsRefusal() public {
        uint256 loanId = _open(false);
        CollateralSwapCheckFacet.SwapCollateralPreview memory p =
            CollateralSwapCheckFacet(address(diamond)).previewSwapCollateral(loanId, taker, newColl, 0);
        assertEq(
            p.refusal,
            abi.encodeWithSelector(CollateralSwapCheckFacet.SwapInNotOffered.selector, lender, newColl, uint8(0)),
            "the step's own refusal"
        );
    }

    function test_previewReturnsTheCheckAfter() public {
        uint256 loanId = _open(true);
        _mockLtv(MAX_INIT_LTV_BPS + 1);
        CollateralSwapCheckFacet.SwapCollateralPreview memory p =
            CollateralSwapCheckFacet(address(diamond)).previewSwapCollateral(loanId, taker, newColl, 0);
        assertEq(
            p.refusal,
            abi.encodeWithSelector(
                CollateralSwapCheckFacet.SwapInLtvAboveSlot.selector, uint256(MAX_INIT_LTV_BPS + 1), uint256(MAX_INIT_LTV_BPS)
            )
        );
        assertEq(p.ltvBpsAfter, MAX_INIT_LTV_BPS + 1);
    }

    function test_checksAreDiamondOnly() public {
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        CollateralSwapCheckFacet(address(diamond)).requireSwapOpen(1, taker, newColl, 0);
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        CollateralSwapCheckFacet(address(diamond)).requireSwapAdmissible(1, 0);
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        CollateralSwapFacet(address(diamond)).simulateSwapCollateral(1, taker, newColl, 0, 0);
    }

    // ─── Test-gap fills (#4191) ──────────────────────────────────────

    /// @dev Giving and withdrawing the swap-in consent is announced.
    function test_swapInConsentIsAnnounced() public {
        _slot(lender, 500, PRINCIPAL, true);
        _age();
        _newPairSlot(lender, 500, false);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit CollateralSwapCheckFacet.SwapInSlotSet(lender, mockERC20, newColl, 0, true);
        vm.prank(lender);
        CollateralSwapCheckFacet(address(diamond)).setSwapInSlot(mockERC20, newColl, 0, true);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit CollateralSwapCheckFacet.SwapInSlotSet(lender, mockERC20, newColl, 0, false);
        vm.prank(lender);
        CollateralSwapCheckFacet(address(diamond)).setSwapInSlot(mockERC20, newColl, 0, false);
    }

    /// @dev Only an ERC-20 loan on ERC-20 collateral with both legs liquid
    ///      may swap its collateral.
    function test_refusesALoanOfAnotherShape() public {
        uint256 loanId = _open(true);
        _hooks().setCollateralLiquidity(loanId, LibVaipakam.LiquidityStatus.Illiquid);
        _expectSwapRevert(
            taker, loanId, abi.encodeWithSelector(CollateralSwapCheckFacet.CollateralSwapLoanShape.selector, loanId)
        );
    }

    /// @dev A loan that runs past the consenting slot's longest term is
    ///      refused, with its maturity.
    function test_refusedWhenTheLoanRunsPastTheSlotsTerm() public {
        uint256 loanId = _open(false);
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, newColl, 0, PRINCIPAL, 500, MAX_INIT_LTV_BPS,
            1, MIN_FILL, false, 0, true, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
        vm.prank(lender);
        CollateralSwapCheckFacet(address(diamond)).setSwapInSlot(mockERC20, newColl, 0, true);
        _ageBoth();
        uint256 maturity = _loan(loanId).startTime + uint256(_loan(loanId).durationDays) * 1 days;
        _expectSwapRevert(
            taker, loanId, abi.encodeWithSelector(CollateralSwapCheckFacet.SwapInTermPastSlot.selector, maturity)
        );
    }

    /// @dev The preview's run always unwinds with what it found.
    function test_simulatedRunAlwaysUnwinds() public {
        uint256 loanId = _open(true);
        vm.prank(address(diamond));
        vm.expectPartialRevert(CollateralSwapFacet.CollateralSwapSimulated.selector);
        CollateralSwapFacet(address(diamond)).simulateSwapCollateral(loanId, taker, newColl, 0, COLLATERAL);
    }

    // ─── #4475 — the borrower's bound on the re-stamp ─────────────────

    function _swapWithin(uint256 loanId, LibCollateralStamp.Bound memory b) internal {
        vm.prank(taker);
        CollateralSwapFacet(address(diamond)).swapCollateral(
            loanId, newColl, 0, 0, b, _calls(), uint64(vm.getBlockTimestamp() + 1 hours)
        );
    }

    /// @dev At the bound the preview showed, the swap goes through and
    ///      records exactly those figures.
    function test_4475_swapAtTheBoundRestamps() public {
        uint256 loanId = _open(true);
        (uint16 line, uint16 discount) = CollateralConcentrationFacet(address(diamond)).getOpeningStamp(newColl, mockERC20);
        _swapWithin(loanId, LibCollateralStamp.Bound(line, discount));
        assertEq(_loan(loanId).liquidationLtvBpsAtInit, line, "line as previewed");
        assertEq(_loan(loanId).liqDiscountBpsAtInit, discount, "discount as previewed");
    }

    /// @dev One step above the new asset's line, the swap is refused with
    ///      the figures, and nothing moves.
    function test_4475_swapLineOneStepBelowTheBoundIsRefused() public {
        uint256 loanId = _open(true);
        (uint16 line, uint16 discount) = CollateralConcentrationFacet(address(diamond)).getOpeningStamp(newColl, mockERC20);
        LibSwap.AdapterCall[] memory calls = _calls();
        uint64 until = uint64(vm.getBlockTimestamp() + 1 hours);
        vm.prank(taker);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibCollateralStamp.OpeningStampBelowBound.selector, line, line + 1, discount, discount
            )
        );
        CollateralSwapFacet(address(diamond)).swapCollateral(
            loanId, newColl, 0, 0, LibCollateralStamp.Bound(line + 1, discount), calls, until
        );
    }

    /// @dev The default (zero discount ceiling) fails closed only where the
    ///      new asset has a discount; with none it meets any ceiling.
    function test_4475_swapZeroCeilingMeetsANewAssetWithNoDiscount() public {
        uint256 loanId = _open(true);
        (uint16 line, uint16 discount) = CollateralConcentrationFacet(address(diamond)).getOpeningStamp(newColl, mockERC20);
        if (discount == 0) {
            _swapWithin(loanId, LibCollateralStamp.Bound(line, 0));
            assertEq(_loan(loanId).liqDiscountBpsAtInit, 0, "no discount stamped");
        } else {
            LibSwap.AdapterCall[] memory calls = _calls();
            uint64 until = uint64(vm.getBlockTimestamp() + 1 hours);
            vm.prank(taker);
            vm.expectRevert(
                abi.encodeWithSelector(LibCollateralStamp.OpeningStampBelowBound.selector, line, line, discount, 0)
            );
            CollateralSwapFacet(address(diamond)).swapCollateral(
                loanId, newColl, 0, 0, LibCollateralStamp.Bound(line, 0), calls, until
            );
        }
    }

    /// @dev The swap preview reports the figures the swap would record.
    function test_4475_swapPreviewReportsTheRestamp() public {
        uint256 loanId = _open(true);
        CollateralSwapCheckFacet.SwapCollateralPreview memory p =
            CollateralSwapCheckFacet(address(diamond)).previewSwapCollateral(loanId, taker, newColl, 0);
        (uint16 line, uint16 discount) = CollateralConcentrationFacet(address(diamond)).getOpeningStamp(newColl, mockERC20);
        assertEq(p.liquidationLtvBpsAfter, line, "line after");
        assertEq(p.liqDiscountBpsAfter, discount, "discount after");
    }
}
