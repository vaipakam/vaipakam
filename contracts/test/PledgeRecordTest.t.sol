// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferPreviewFacet} from "../src/facets/OfferPreviewFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {MatchPreviewFacet} from "../src/facets/MatchPreviewFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {CollateralLienFacet} from "../src/facets/CollateralLienFacet.sol";
import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibOfferMatch} from "../src/libraries/LibOfferMatch.sol";
import {LibPledgeRecord} from "../src/libraries/LibPledgeRecord.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTestExposure} from "./helpers/LibTestExposure.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title PledgeRecordTest
 * @notice #4399 — the pledged total's short state on the real Diamond.
 *         A release larger than the total is never refused: the total stops
 *         at zero, the asset is marked short and new exposure in it stops
 *         (PRC-635, PRC-636). Only a correction ends the stop: a count anyone
 *         may run in steps, which folds lien changes behind its cursor, or
 *         governance's step, never below the live liens (PRC-637, PRC-638).
 * @dev A fault is simulated by lowering the total by hand
 *      (`LibTestExposure.setPledged`) under live liens; the release that then
 *      takes more than the total is a real repayment.
 */
contract PledgeRecordTest is SetupTest {
    uint256 internal constant PRINCIPAL = 1000 ether;
    uint256 internal constant COLLATERAL = 2000 ether;
    uint256 internal constant TOP_UP = 100 ether;

    function setUp() public {
        setupHelper();
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOraclePrice(mockERC20, 1e8, 8);
        mockOracleLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOraclePrice(mockCollateralERC20, 1e8, 8);
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    function _cc() internal view returns (CollateralConcentrationFacet) {
        return CollateralConcentrationFacet(address(diamond));
    }

    function _params(LibVaipakam.OfferType kind) internal view returns (LibVaipakam.CreateOfferParams memory) {
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: kind,
            lendingAsset: mockERC20,
            amount: PRINCIPAL,
            interestRateBps: 500,
            collateralAsset: mockCollateralERC20,
            collateralAmount: COLLATERAL,
            durationDays: 30,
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
            amountMax: PRINCIPAL,
            interestRateBpsMax: 500,
            collateralAmountMax: COLLATERAL,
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
        });
    }

    function _prepareVaults() internal {
        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        address borrowerVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
        vm.startPrank(lender);
        ERC20(mockERC20).approve(lenderVault, type(uint256).max);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.stopPrank();
        vm.startPrank(borrower);
        ERC20(mockCollateralERC20).approve(borrowerVault, type(uint256).max);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.stopPrank();
    }

    function _postLenderOffer() internal returns (uint256 offerId) {
        _prepareVaults();
        vm.prank(lender);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), _params(LibVaipakam.OfferType.Lender), type(uint64).max);
        LibTestTiming.waitOutTermsAge(address(diamond), offerId);
    }

    function _openLoan() internal returns (uint256 loanId) {
        loanId = _signAndAcceptOffer(borrower, borrowerPk, _postLenderOffer());
    }

    function _pledged() internal view returns (uint256) {
        return _cc().getExposure(mockCollateralERC20).pledged;
    }

    function _isShort() internal view returns (bool) {
        (, LibVaipakam.PledgeRecord memory r) = _cc().getPledgeRecord(mockCollateralERC20);
        return r.short;
    }

    /// @dev Repays and claims: the lien is released at the borrower's claim.
    function _repay(uint256 loanId) internal {
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);
        _claim(loanId);
    }

    function _claim(uint256 loanId) internal {
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
    }

    function _topUp(uint256 loanId, uint256 amount) internal {
        vm.prank(borrower);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, amount);
    }

    function _countLogs(Vm.Log[] memory logs, bytes32 sig) internal view returns (uint256 n) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(diamond) && logs[i].topics.length != 0 && logs[i].topics[0] == sig) ++n;
        }
    }

    /// @dev Two loans open (ids 1, 2); then a fault leaves the total one
    ///      unit short of loan 1's lien alone, and loan 1's repayment takes
    ///      more than it holds.
    function _shortWithLoanTwoLive() internal returns (uint256 a, uint256 b) {
        a = _openLoan();
        b = _openLoan();
        LibTestExposure.setPledged(address(diamond), mockCollateralERC20, COLLATERAL - 1);
        _repay(a);
        assertTrue(_isShort(), "short after the release");
        assertEq(_pledged(), 0, "the total stopped at zero");
    }

    // ─── PRC-635 ──────────────────────────────────────────────────────────

    function test_StepSelector_IsTheHosts() public pure {
        assertEq(LibPledgeRecord.STEP_SELECTOR, CollateralLienFacet.pledgeRecordStep.selector);
    }

    /// @custom:statement PRC-635
    function test_Step_OnlyTheDiamond() public {
        vm.expectRevert();
        CollateralLienFacet(address(diamond)).pledgeRecordStep(1, 1, 0, mockCollateralERC20, 1);
    }

    /// @custom:statement PRC-635
    function test_Release_LargerThanTotal_NeverRefused_MarksShort() public {
        uint256 loanId = _openLoan();
        LibTestExposure.setPledged(address(diamond), mockCollateralERC20, COLLATERAL - 1);
        uint256 vaultBefore =
            ERC20(mockCollateralERC20).balanceOf(VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower));
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit LibPledgeRecord.PledgedAmountShort(mockCollateralERC20, COLLATERAL - 1, COLLATERAL);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit LibPledgeRecord.PledgeStopStarted(mockCollateralERC20);
        _claim(loanId);
        assertEq(_pledged(), 0);
        assertTrue(_isShort());
        (, LibVaipakam.PledgeRecord memory r) = _cc().getPledgeRecord(mockCollateralERC20);
        assertEq(r.shortSince, block.timestamp, "the stop is dated");
        assertGe(
            ERC20(mockCollateralERC20).balanceOf(VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower)),
            vaultBefore,
            "the collateral was not held"
        );
    }

    /// @custom:statement PRC-635
    function test_Release_SecondWhileShort_RaisesShortNotASecondStart() public {
        (, uint256 b) = _shortWithLoanTwoLive();
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(b);
        vm.recordLogs();
        _claim(b);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(_countLogs(logs, LibPledgeRecord.PledgedAmountShort.selector), 1, "every short release says so");
        assertEq(_countLogs(logs, LibPledgeRecord.PledgeStopStarted.selector), 0, "the stop started once");
        assertTrue(_isShort());
    }

    // ─── PRC-636 ──────────────────────────────────────────────────────────

    /// @custom:statement PRC-636
    function test_Short_NewLoanRefusedByName_PreviewsSaySo() public {
        _shortWithLoanTwoLive();
        uint256 offerId = _postLenderOffer();
        assertEq(
            uint8(OfferPreviewFacet(address(diamond)).previewAccept(offerId, borrower).errorCode),
            uint8(OfferAcceptFacet.AcceptError.PledgeRecordShort),
            "the accept preview names the stop"
        );
        CollateralConcentrationFacet.Exposure memory e = _cc().getExposure(mockCollateralERC20);
        assertTrue(e.short, "the reading says new loans are stopped");
        assertEq(e.roomAmount, 0, "read as at its limit");
        CollateralConcentrationFacet.Concentration memory c = _cc().getConcentration(mockCollateralERC20);
        assertTrue(c.short);
        assertEq(c.level, LibVaipakam.CONCENTRATION_HIGH, "the High response");
        (bool admitted, uint256 room, bool short) = _cc().previewOpeningExposure(0, mockERC20, mockCollateralERC20, 1);
        assertFalse(admitted);
        assertEq(room, 0);
        assertTrue(short);
        (admitted,,) = _cc().previewOpeningExposure(0, mockERC20, mockCollateralERC20, 0);
        assertTrue(admitted, "a step that adds nothing is not refused for it");

        LibAcceptTerms.AcceptTerms memory t =
            LibAcceptTestSigner.buildTerms(address(diamond), borrower, offerId, true, 0);
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, borrowerPk);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.PledgeRecordShort.selector, mockCollateralERC20));
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, sig);
    }

    /// @custom:statement PRC-636
    function test_Short_MatchRefusedByName_PreviewSaysSo() public {
        _shortWithLoanTwoLive();
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        uint256 lo = _postLenderOffer();
        vm.prank(borrower);
        uint256 bo =
            LibTestOfferPost.poster().createOffer(address(diamond), _params(LibVaipakam.OfferType.Borrower), type(uint64).max);
        LibTestTiming.waitOutTermsAge(address(diamond), bo);
        LibTestTiming.waitOutTermsAge(address(diamond), lo);
        LibOfferMatch.MatchResult memory r =
            MatchPreviewFacet(address(diamond)).previewMatch(lo, bo, address(this), address(this));
        assertEq(uint8(r.errorCode), uint8(LibOfferMatch.MatchError.PledgeRecordShort), "the match preview says why");
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.PledgeRecordShort.selector, mockCollateralERC20));
        OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
    }

    /// @custom:statement PRC-636
    function test_Short_TopUpAndRepaymentNeverRefused() public {
        (, uint256 b) = _shortWithLoanTwoLive();
        _topUp(b, TOP_UP);
        assertEq(_pledged(), TOP_UP, "a top-up adds to the total while short");
        _repay(b);
        assertEq(_pledged(), 0);
        assertTrue(_isShort(), "only a correction ends the stop");
    }

    // ─── PRC-637 / PRC-638 ────────────────────────────────────────────────

    /// @custom:statement PRC-637
    function test_Count_ByAnyone_InSteps_EndsTheStop_ThenNewLoansOpen() public {
        (, uint256 b) = _shortWithLoanTwoLive();
        address anyone = makeAddr("anyone");
        vm.prank(anyone);
        (bool finished, uint64 cursor) = _cc().countPledged(mockCollateralERC20, 1);
        assertFalse(finished, "one loan id per step");
        assertEq(cursor, 2);
        assertTrue(_isShort(), "an unfinished count sets nothing");
        assertEq(_pledged(), 0);
        // A lien change ahead of the cursor is counted when the cursor reaches it.
        _topUp(b, TOP_UP);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit LibPledgeRecord.PledgedAmountCorrected(mockCollateralERC20, TOP_UP, COLLATERAL + TOP_UP, false);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit LibPledgeRecord.PledgeStopEnded(mockCollateralERC20);
        vm.prank(anyone);
        (finished, cursor) = _cc().countPledged(mockCollateralERC20, 5);
        assertTrue(finished);
        assertEq(cursor, 0);
        assertEq(_pledged(), COLLATERAL + TOP_UP, "the live liens");
        assertFalse(_isShort());
        _openLoan();
        assertEq(_pledged(), 2 * COLLATERAL + TOP_UP, "new loans open again");
    }

    /// @custom:statement PRC-637
    /// @custom:statement PRC-638
    function test_Count_LienChangesBehindTheCursor_FoldedIn() public {
        uint256 a = _openLoan();
        uint256 b = _openLoan();
        (bool finished,) = _cc().countPledged(mockCollateralERC20, 1); // loan 1 counted
        assertFalse(finished);
        _topUp(a, TOP_UP); // behind the cursor: moves the running total
        _repay(a); // ended behind the cursor
        _topUp(b, TOP_UP); // ahead of it
        (finished,) = _cc().countPledged(mockCollateralERC20, 10);
        assertTrue(finished);
        assertEq(_pledged(), COLLATERAL + TOP_UP, "loan 2's lien alone");
    }

    /// @custom:statement PRC-637
    function test_Count_NotShort_FindsMoreLessAndTheSame_StartsNoStop() public {
        _openLoan();
        // Finds the same: nothing changes and no event.
        vm.recordLogs();
        _cc().countPledged(mockCollateralERC20, 10);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(_countLogs(logs, LibPledgeRecord.PledgedAmountCorrected.selector), 0);
        assertEq(_pledged(), COLLATERAL);
        // Finds less (the total overstated).
        LibTestExposure.setPledged(address(diamond), mockCollateralERC20, COLLATERAL + 7);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit LibPledgeRecord.PledgedAmountCorrected(mockCollateralERC20, COLLATERAL + 7, COLLATERAL, false);
        _cc().countPledged(mockCollateralERC20, 10);
        // Finds more (understated, not short).
        LibTestExposure.setPledged(address(diamond), mockCollateralERC20, COLLATERAL - 7);
        vm.recordLogs();
        _cc().countPledged(mockCollateralERC20, 10);
        logs = vm.getRecordedLogs();
        assertEq(_countLogs(logs, LibPledgeRecord.PledgedAmountCorrected.selector), 1);
        assertEq(_countLogs(logs, LibPledgeRecord.PledgeStopStarted.selector), 0, "starts no stop");
        assertEq(_countLogs(logs, LibPledgeRecord.PledgeStopEnded.selector), 0);
        assertEq(_pledged(), COLLATERAL);
        assertFalse(_isShort());
    }

    /// @custom:statement PRC-637
    function test_Count_ZeroStep_Refused() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector, bytes32("countPledgedMaxLoans"), 0, 1, type(uint256).max
            )
        );
        _cc().countPledged(mockCollateralERC20, 0);
    }

    /// @custom:statement PRC-637
    /// @custom:statement PRC-638
    function test_Governance_NeverBelowTheLiens_AtThemEndsTheStop() public {
        _shortWithLoanTwoLive();
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.PledgeBelowLiens.selector, mockCollateralERC20, COLLATERAL - 1, COLLATERAL)
        );
        _cc().setPledgedAmount(mockCollateralERC20, COLLATERAL - 1);

        vm.prank(makeAddr("anyone"));
        vm.expectRevert();
        _cc().setPledgedAmount(mockCollateralERC20, COLLATERAL);

        // A running count is cleared by governance's step.
        _cc().countPledged(mockCollateralERC20, 1);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit LibPledgeRecord.PledgedAmountCorrected(mockCollateralERC20, 0, COLLATERAL, true);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit LibPledgeRecord.PledgeStopEnded(mockCollateralERC20);
        _cc().setPledgedAmount(mockCollateralERC20, COLLATERAL);
        (uint256 pledged, LibVaipakam.PledgeRecord memory r) = _cc().getPledgeRecord(mockCollateralERC20);
        assertEq(pledged, COLLATERAL);
        assertFalse(r.short);
        assertFalse(r.counting, "the running count is cleared");
    }
}
