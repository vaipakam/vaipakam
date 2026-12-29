// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibBorrowing} from "../src/libraries/LibBorrowing.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {BorrowingFacet} from "../src/facets/BorrowingFacet.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {MulticallFacet} from "../src/facets/MulticallFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/// @title GroupOpenedLoansTest
/// @notice #4786 (VLT-169): the loans one transaction opens for a holder join
///         one borrowing in that same transaction, through
///         `BorrowingFacet.groupOpenedLoans` as the last item of the
///         borrower's own `multicall`. Transient storage does not survive a
///         test's top-level calls, so every grouped flow is one `multicall`.
contract GroupOpenedLoansTest is SetupTest {
    function setUp() public {
        setupHelper();
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        mockOraclePrice(mockCollateralERC20, 1_000 * 1e8, 8);
    }

    // ─── Helpers ──────────────────────────────────────────────────────

    function _bf() internal view returns (BorrowingFacet) {
        return BorrowingFacet(address(diamond));
    }

    function _offer(address lendAsset, address collAsset) internal returns (uint256 offerId) {
        vm.prank(lender);
        offerId = LibTestOfferPost.poster().createOffer(
            address(diamond),
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: lendAsset,
                amount: 1000 ether,
                interestRateBps: 1200,
                collateralAsset: collAsset,
                collateralAmount: 5000 ether,
                durationDays: 30,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: lendAsset,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: 1000 ether,
                interestRateBpsMax: 1200,
                collateralAmountMax: 5000 ether,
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
    }

    function _offer() internal returns (uint256) {
        return _offer(mockERC20, mockCollateralERC20);
    }

    /// @dev The borrower's signed accept of `offerId`, as one multicall item.
    function _acceptItem(uint256 offerId) internal returns (MulticallFacet.Call memory c) {
        LibAcceptTerms.AcceptTerms memory t =
            LibAcceptTestSigner.buildTerms(address(diamond), borrower, offerId, true, 0);
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, borrowerPk);
        c = MulticallFacet.Call(abi.encodeCall(OfferAcceptFacet.acceptOffer, (offerId, t, sig)), false);
    }

    function _item(bytes memory data) internal pure returns (MulticallFacet.Call memory) {
        return MulticallFacet.Call(data, false);
    }

    function _groupItem() internal view returns (MulticallFacet.Call memory) {
        return _item(abi.encodeCall(BorrowingFacet.groupOpenedLoans, (borrower)));
    }

    function _run(MulticallFacet.Call[] memory calls) internal returns (MulticallFacet.Result[] memory r) {
        vm.prank(borrower);
        r = MulticallFacet(address(diamond)).multicall(calls);
    }

    function _loanOf(MulticallFacet.Result memory r) internal pure returns (uint256) {
        return abi.decode(r.returnData, (uint256));
    }

    function _accepted(uint256 offerId) internal returns (uint256) {
        return _signAndAcceptOffer(borrower, borrowerPk, offerId);
    }

    // ─── Grouping ─────────────────────────────────────────────────────

    /// Two accepts and the entry, with no borrowing opened in the
    /// transaction: both loans join one fresh borrowing with defaults.
    function test_twoAccepts_joinAFreshBorrowing() public {
        uint256 o1 = _offer();
        uint256 o2 = _offer();
        MulticallFacet.Call[] memory calls = new MulticallFacet.Call[](3);
        calls[0] = _acceptItem(o1);
        calls[1] = _acceptItem(o2);
        calls[2] = _groupItem();
        MulticallFacet.Result[] memory r = _run(calls);

        uint256 l1 = _loanOf(r[0]);
        uint256 l2 = _loanOf(r[1]);
        uint256 b = abi.decode(r[2].returnData, (uint256));
        assertGt(b, 0);
        assertEq(_bf().borrowingOf(l1), b);
        assertEq(_bf().borrowingOf(l2), b);
        BorrowingFacet.BorrowingView memory v = _bf().getBorrowing(b);
        assertEq(v.owner, borrower);
        assertEq(v.countedLoans.length, 2);
    }

    /// A borrowing the transaction itself opened is the one the loans join.
    function test_joinsTheBorrowingThisTransactionOpened() public {
        uint256 o1 = _offer();
        uint256 o2 = _offer();
        MulticallFacet.Call[] memory calls = new MulticallFacet.Call[](4);
        calls[0] = _acceptItem(o1);
        // The first loan's id is the next one the counter issues.
        uint256 firstLoan = _nextLoanId();
        calls[1] = _item(abi.encodeCall(BorrowingFacet.openBorrowing, (firstLoan)));
        calls[2] = _acceptItem(o2);
        calls[3] = _groupItem();
        MulticallFacet.Result[] memory r = _run(calls);

        uint256 opened = abi.decode(r[1].returnData, (uint256));
        uint256 b = abi.decode(r[3].returnData, (uint256));
        assertEq(b, opened, "the transaction's own borrowing");
        assertEq(_bf().borrowingOf(_loanOf(r[2])), b);
        assertEq(_bf().getBorrowing(b).countedLoans.length, 2);
    }

    /// The entry is idempotent inside the transaction: a second call finds
    /// every loan already in the borrowing and adds nothing.
    function test_secondCallInTheSameTransaction_addsNothing() public {
        uint256 o1 = _offer();
        MulticallFacet.Call[] memory calls = new MulticallFacet.Call[](3);
        calls[0] = _acceptItem(o1);
        calls[1] = _groupItem();
        calls[2] = _groupItem();
        MulticallFacet.Result[] memory r = _run(calls);
        assertEq(abi.decode(r[1].returnData, (uint256)), abi.decode(r[2].returnData, (uint256)));
    }

    // ─── Refusals ─────────────────────────────────────────────────────

    /// Nothing opened for the holder in this transaction (a later
    /// transaction sees nothing of an earlier one's record).
    function test_refuses_nothingOpened() public {
        _accepted(_offer());
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(BorrowingFacet.GroupNothingOpened.selector, borrower));
        _bf().groupOpenedLoans(borrower);
    }

    function test_refuses_anyoneButTheHoldersManager() public {
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.NotAccountManager.selector, borrower, lender));
        _bf().groupOpenedLoans(borrower);
    }

    function test_refuses_twoBorrowingsOpened() public {
        uint256 o1 = _offer();
        uint256 o2 = _offer();
        uint256 l1 = _nextLoanId();
        MulticallFacet.Call[] memory calls = new MulticallFacet.Call[](5);
        calls[0] = _acceptItem(o1);
        calls[1] = _item(abi.encodeCall(BorrowingFacet.openBorrowing, (l1)));
        calls[2] = _acceptItem(o2);
        calls[3] = _item(abi.encodeCall(BorrowingFacet.openBorrowing, (l1 + 1)));
        calls[4] = _groupItem();
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(BorrowingFacet.GroupManyBorrowingsOpened.selector, borrower, 2));
        MulticallFacet(address(diamond)).multicall(calls);
    }

    /// A loan the transaction opened but gathered into a borrowing an
    /// earlier transaction opened is never moved out of it.
    function test_refuses_loanInAnEarlierBorrowing() public {
        uint256 earlierLoan = _accepted(_offer());
        vm.prank(borrower);
        uint256 earlier = _bf().openBorrowing(earlierLoan);

        uint256 o = _offer();
        uint256 l = _nextLoanId();
        MulticallFacet.Call[] memory calls = new MulticallFacet.Call[](3);
        calls[0] = _acceptItem(o);
        calls[1] = _item(abi.encodeCall(BorrowingFacet.gather, (earlier, l)));
        calls[2] = _groupItem();
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(BorrowingFacet.GroupLoanInEarlierBorrowing.selector, l, earlier)
        );
        MulticallFacet(address(diamond)).multicall(calls);
    }

    function test_refuses_loansOnTwoPairs() public {
        uint256 o1 = _offer();
        uint256 o2 = _offer(mockCollateralERC20, mockERC20);
        uint256 l1 = _nextLoanId();
        MulticallFacet.Call[] memory calls = new MulticallFacet.Call[](3);
        calls[0] = _acceptItem(o1);
        calls[1] = _acceptItem(o2);
        calls[2] = _groupItem();
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(BorrowingFacet.GroupPairMismatch.selector, l1 + 1));
        MulticallFacet(address(diamond)).multicall(calls);
    }

    /// The borrowing's most loans holds for the grouping as for any add.
    function test_refuses_pastTheMostLoans() public {
        vm.prank(owner);
        _bf().setBorrowingConfig(1);
        uint256 o1 = _offer();
        uint256 o2 = _offer();
        MulticallFacet.Call[] memory calls = new MulticallFacet.Call[](3);
        calls[0] = _acceptItem(o1);
        calls[1] = _acceptItem(o2);
        calls[2] = _groupItem();
        vm.prank(borrower);
        vm.expectPartialRevert(LibBorrowing.BorrowingFull.selector);
        MulticallFacet(address(diamond)).multicall(calls);
    }

    /// The route is all or nothing: a refused grouping undoes the accepts,
    /// so no loan opens and the offers stay on the book.
    function test_refusedGrouping_undoesTheWholeRoute() public {
        vm.prank(owner);
        _bf().setBorrowingConfig(1);
        uint256 o1 = _offer();
        uint256 o2 = _offer();
        uint256 before = _nextLoanId();
        MulticallFacet.Call[] memory calls = new MulticallFacet.Call[](3);
        calls[0] = _acceptItem(o1);
        calls[1] = _acceptItem(o2);
        calls[2] = _groupItem();
        vm.prank(borrower);
        vm.expectRevert();
        MulticallFacet(address(diamond)).multicall(calls);
        assertEq(_nextLoanId(), before, "no loan opened");
    }

    /// While the holder's positions are locked, no loan joins a borrowing
    /// that has an instruction on, though this transaction opened both.
    function test_refuses_underALock_whenAnInstructionIsOn() public {
        this.lockedFlow(_offer(), _offer());
    }

    /// @dev One call from the test, so all its steps share one transaction.
    function lockedFlow(uint256 o1, uint256 o2) external {
        uint256 l1 = _accepted(o1);
        vm.prank(borrower);
        uint256 b = _bf().openBorrowing(l1);
        vm.prank(borrower);
        StandingInstructionFacet(address(diamond)).setStandingInstructions(
            b, 0, StandingInstructionFacet.InstructionInput(0, 0, false, true, 0)
        );
        uint256 l2 = _accepted(o2);
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).lock();
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrower));
        _bf().groupOpenedLoans(borrower);
        assertEq(_bf().borrowingOf(l2), 0);
    }

    // ─── Reads ────────────────────────────────────────────────────────

    function _nextLoanId() internal view returns (uint256) {
        (uint256 loans,) = MetricsFacet(address(diamond)).getGlobalCounts();
        return loans + 1;
    }
}
