// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LenderExitBase} from "./LenderExitTableTest.t.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {FeeLevelsFacet} from "../src/facets/FeeLevelsFacet.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {ForcedSalePreviewFacet} from "../src/facets/ForcedSalePreviewFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {SaleAdmissionFacet} from "../src/facets/SaleAdmissionFacet.sol";
import {PriceRecordFacet} from "../src/facets/PriceRecordFacet.sol";
import {LibLoanFees} from "../src/libraries/LibLoanFees.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestFees} from "./helpers/LibTestFees.sol";
import {Vm} from "forge-std/Vm.sol";

/**
 * @title  SoldLoanFeesTest
 * @notice The fees a loan carries (PLT-133, PLT-134). They are recorded when
 *         it opens; nothing raises them, and only a sale lowers them, to the
 *         lower of the loan's own figure and the one in force. One table over
 *         every way a lender position is sold ({LenderExitBase.Exit}), so a
 *         new way is covered by its row there. A test network's rise waits an
 *         hour, which these loans live through.
 */
contract SoldLoanFeesTest is LenderExitBase {
    uint256 internal constant WAIT = 1 hours;

    uint256 internal loanId;

    function setUp() public override {
        super.setUp();
        _slots(PRINCIPAL);
        loanId = _lend(lender, PRINCIPAL);
        _days(5);
    }

    // ─── The rule ────────────────────────────────────────────────────────

    /// Nothing changed since the loan opened: every way of selling leaves its
    /// figures, and says nothing.
    function test_everySale_noChange_noRecord() public {
        LibLoanFees.Figures memory own = _own(loanId);
        assertEq(own.interestShareBps, 1000, "recorded at the opening");
        assertEq(own.handlingFeeBps, 200);
        assertEq(own.rewardBaseBps, 600);
        assertEq(own.rewardMostBps, 300);
        assertEq(own.rewardAssetCapBps, 0, "the asset has no limit of its own");
        _sellEachWay(own, own);
    }

    /// Every figure cut: the sold loan takes them all, in one record naming
    /// the old and the new.
    function test_everySale_afterACut_takesTheLower() public {
        LibLoanFees.Figures memory own = _own(loanId);
        _setAll(800, 100, 500, 200, 150);
        _same(_own(loanId), own, "a cut alone changes no open loan");
        _sellEachWay(own, LibLoanFees.Figures(800, 100, 500, 200, 150));
    }

    /// Every figure raised and in force: the sold loan keeps its own.
    function test_everySale_afterARise_keepsItsOwn() public {
        LibLoanFees.Figures memory own = _own(loanId);
        _setAll(1500, 300, 1000, 400, 0);
        _sellEachWay(own, own);
    }

    /// One figure down and the others up: each is taken on its own.
    function test_everySale_eachFigureOnItsOwn() public {
        LibLoanFees.Figures memory own = _own(loanId);
        _setAll(1500, 100, 1000, 200, 0);
        _sellEachWay(own, LibLoanFees.Figures(1000, 100, 600, 200, 0));
    }

    /// A rise that is announced and not in force counts for nothing, however
    /// near its date is; one second after it counts, and still raises nothing.
    function test_everySale_aroundTheDateOfARise() public {
        // Cut first, so that the figure in force is below the loan's own. The
        // clock stands at the start of an hour; this hour's checkpoint keeps
        // the pair calm on both sides of the date.
        address[] memory pair = new address[](2);
        (pair[0], pair[1]) = (mockERC20, mockCollateralERC20);
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(pair);
        vm.startPrank(owner);
        FeeLevelsFacet(address(diamond)).setTreasuryFeeBps(700);
        FeeLevelsFacet(address(diamond)).setTreasuryFeeBps(900);
        vm.stopPrank();
        uint256 at = vm.getBlockTimestamp() + WAIT;
        LibLoanFees.Figures memory own = _own(loanId);
        LibLoanFees.Figures memory next = _own(loanId);

        vm.warp(at - 1);
        next.interestShareBps = 700;
        (,, uint256 most) = SaleAdmissionFacet(address(diamond)).saleFees(loanId);
        assertEq(most, 900, "the most it can be if the sale comes after the date");
        _sellEachWay(own, next);

        vm.warp(at + 1);
        next.interestShareBps = 900;
        (,, most) = SaleAdmissionFacet(address(diamond)).saleFees(loanId);
        assertEq(most, 900, "nothing waits any more");
        _sellEachWay(own, next);
    }

    /// Two sales with a cut between them: each lowers from what it finds.
    function test_twoSales_aCutBetween() public {
        LibLoanFees.Figures memory first = _own(loanId);
        _setAll(900, 200, 600, 300, 250);
        this.runExit(Exit.SlotAtFaceValue, loanId, lender, lender2, 0);
        LibLoanFees.Figures memory second = _own(loanId);
        _same(second, LibLoanFees.Figures(900, 200, 600, 300, 250), "after the first sale");
        assertLt(second.interestShareBps, first.interestShareBps);

        _setAll(600, 150, 600, 300, 0);
        uint256 offerId = _prepare(Exit.DirectSale, loanId, lender2);
        this.runExit(Exit.DirectSale, loanId, lender2, address(0), offerId);
        // The asset's limit was taken away since: "none" is never the lower.
        _same(_own(loanId), LibLoanFees.Figures(600, 150, 600, 300, 250), "after the second");
    }

    /// The asset's own limit, not set on one side: not set means no limit,
    /// never zero.
    function test_assetLimit_notSetIsNeverTheLower() public {
        // Not set on the loan, 200 today.
        assertEq(_own(loanId).rewardAssetCapBps, 0);
        _setAssetLimit(200);
        (, LibLoanFees.Figures memory a,) = SaleAdmissionFacet(address(diamond)).saleFees(loanId);
        assertEq(a.rewardAssetCapBps, 200);
        this.runExit(Exit.SlotAtFaceValue, loanId, lender, lender2, 0);
        assertEq(_own(loanId).rewardAssetCapBps, 200, "today's limit");
        // 200 on the loan, not set today.
        _setAssetLimit(0);
        uint256 offerId = _prepare(Exit.DirectSale, loanId, lender2);
        this.runExit(Exit.DirectSale, loanId, lender2, address(0), offerId);
        assertEq(_own(loanId).rewardAssetCapBps, 200, "the loan's own");
    }

    /// Moving the position to another wallet is not a sale: no figure moves.
    function test_aPlainMoveLowersNothing() public {
        LibLoanFees.Figures memory own = _own(loanId);
        _setAll(500, 100, 500, 200, 150);
        uint256 tokenId = _loan(loanId).lenderTokenId;
        LibTestPositionNFT.move(address(diamond), tokenId, buyer);
        assertEq(LibTestPositionNFT.core(address(diamond)).ownerOf(tokenId), buyer, "moved");
        _same(_own(loanId), own, "its own figures");
    }

    // ─── What the parties pay and get ────────────────────────────────────

    /// The borrower owes the same before and after the sale, to the wei, in
    /// the quote and in what leaves their wallet.
    function test_everySale_theBorrowerOwesTheSame() public {
        _setAll(500, 100, 500, 200, 0);
        uint256 state = vm.snapshotState();
        for (uint256 i; i < EXITS; ++i) {
            Exit e = Exit(i);
            uint256 offerId = _prepare(e, loanId, lender);
            uint256 ready = vm.snapshotState();
            uint256 due = _due();
            uint256 paidUnsold = _repayAll();
            vm.revertToState(ready);
            this.runExit(e, loanId, lender, lender2, offerId);
            assertEq(_due(), due, "the quote");
            assertEq(_repayAll(), paidUnsold, "the payment");
            vm.revertToState(state);
        }
    }

    /// One loan, one share: after a sale the lower share covers all interest
    /// not yet paid, the part the seller earned included.
    function test_everySale_theSellersUnpaidInterestTakesTheNewShare() public {
        address treasury = AdminFacet(address(diamond)).getTreasury();
        uint256 state = vm.snapshotState();
        for (uint256 i; i < EXITS; ++i) {
            Exit e = Exit(i);
            uint256 offerId = _prepare(e, loanId, lender);
            // Unsold, the cut reaches nothing: the loan pays its own 10%.
            _setShare(500);
            uint256 ready = vm.snapshotState();
            uint256 had = ERC20(mockERC20).balanceOf(treasury);
            uint256 interest = _repayAll() - PRINCIPAL;
            assertApproxEqAbs(ERC20(mockERC20).balanceOf(treasury) - had, interest / 10, 1, "unsold: its own share");

            vm.revertToState(ready);
            this.runExit(e, loanId, lender, lender2, offerId);
            had = ERC20(mockERC20).balanceOf(treasury);
            _repayAll();
            assertApproxEqAbs(ERC20(mockERC20).balanceOf(treasury) - had, interest / 20, 1, "sold: today's share of all of it");
            vm.revertToState(state);
        }
    }

    /// A forced sale of the sold loan is sized with its lowered figures: the
    /// handling fee and the most the caller can be paid.
    function test_everySale_theForcedSaleUsesTheNewFigures() public {
        LibVaipakam.Loan memory loan = _loan(loanId);
        uint256 end = uint256(loan.startTime) + uint256(loan.durationDays) * 1 days + 30 days;
        _setAll(1000, 100, 500, 200, 150);
        uint256 state = vm.snapshotState();
        for (uint256 i; i <= EXITS; ++i) {
            bool sold = i < EXITS;
            if (sold) this.runExit(Exit(i), loanId, lender, lender2, _prepare(Exit(i), loanId, lender));
            vm.warp(end);
            ForcedSaleFacet.ForcedSalePlan memory p = ForcedSalePreviewFacet(address(diamond)).previewForcedSale(
                loanId, ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault
            );
            assertGt(p.debt, PRINCIPAL, "past its grace, so a sale is due");
            // Unsold: 2% handling, at most 3% for the caller. Sold: 1%, and
            // the asset's own 1.5%.
            assertApproxEqAbs(p.need, p.debt + (p.debt * (sold ? 250 : 500)) / 10_000, 2, "what the sale must raise");
            vm.revertToState(state);
        }
    }

    /// Interest paid before the sale was divided at the old share and stays so:
    /// the sale moves nothing to or from the treasury.
    function test_whatWasPaidBeforeTheSaleIsNotTouched() public {
        address treasury = AdminFacet(address(diamond)).getTreasury();
        vm.prank(taker);
        RepayFacet(address(diamond)).repayPartial(loanId, PRINCIPAL / 4);
        uint256 had = ERC20(mockERC20).balanceOf(treasury);
        _setShare(500);
        uint256 offerId = _prepare(Exit.DirectSale, loanId, lender);
        this.runExit(Exit.DirectSale, loanId, lender, address(0), offerId);
        assertEq(ERC20(mockERC20).balanceOf(treasury), had, "the sale divides nothing again");
    }

    // ─── Working ─────────────────────────────────────────────────────────

    /// @dev Sells the loan each way from the same state. The buyer's read
    ///      says `next` beforehand, the loan carries it afterwards, and one
    ///      record tells it, or none when nothing changed.
    function _sellEachWay(LibLoanFees.Figures memory own, LibLoanFees.Figures memory next) internal {
        uint256 state = vm.snapshotState();
        for (uint256 i; i < EXITS; ++i) {
            Exit e = Exit(i);
            uint256 offerId = _prepare(e, loanId, lender);
            (LibLoanFees.Figures memory told, LibLoanFees.Figures memory after_,) =
                SaleAdmissionFacet(address(diamond)).saleFees(loanId);
            _same(told, own, "read before the sale: its own");
            _same(after_, next, "read before the sale: after it");
            vm.recordLogs();
            this.runExit(e, loanId, lender, lender2, offerId);
            _assertRecord(vm.getRecordedLogs(), own, next);
            _same(_own(loanId), next, "after the sale");
            vm.revertToState(state);
        }
    }

    function _assertRecord(Vm.Log[] memory logs, LibLoanFees.Figures memory own, LibLoanFees.Figures memory next)
        internal
        view
    {
        uint256 seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != LibLoanFees.LoanFeesLoweredAtSale.selector) continue;
            ++seen;
            assertEq(uint256(logs[i].topics[1]), loanId);
            assertEq(logs[i].data, abi.encode(own, next), "the old and the new figures");
        }
        bool changed = keccak256(abi.encode(own)) != keccak256(abi.encode(next));
        assertEq(seen, changed ? 1 : 0, "one record of a change, none without one");
    }

    function _own(uint256 id) internal view returns (LibLoanFees.Figures memory own) {
        (own,,) = SaleAdmissionFacet(address(diamond)).saleFees(id);
    }

    function _same(LibLoanFees.Figures memory a, LibLoanFees.Figures memory b, string memory why) internal pure {
        assertEq(a.interestShareBps, b.interestShareBps, why);
        assertEq(a.handlingFeeBps, b.handlingFeeBps, why);
        assertEq(a.rewardBaseBps, b.rewardBaseBps, why);
        assertEq(a.rewardMostBps, b.rewardMostBps, why);
        assertEq(a.rewardAssetCapBps, b.rewardAssetCapBps, why);
    }

    /// @dev Today's figures, in force at once.
    function _setAll(uint16 share, uint16 handling, uint16 base, uint16 most, uint16 assetLimit) internal {
        _setShare(share);
        vm.prank(owner);
        LibTestFees.setLiquidationHandlingFeeBps(address(diamond), handling);
        vm.prank(owner);
        LibTestFees.setCallerReward(address(diamond), base, most);
        _setAssetLimit(assetLimit);
    }

    function _setShare(uint16 bps) internal {
        vm.prank(owner);
        LibTestFees.setTreasuryFeeBps(address(diamond), bps);
    }

    function _setAssetLimit(uint16 bps) internal {
        vm.prank(owner);
        LibTestFees.setAssetRewardCapBps(address(diamond), mockCollateralERC20, bps);
    }

    function _due() internal view returns (uint256) {
        return RepayFacet(address(diamond)).calculateRepaymentAmount(loanId);
    }

    /// @dev The borrower repays in full. Returns what left their wallet.
    function _repayAll() internal returns (uint256 paid) {
        deal(mockERC20, taker, 2 * PRINCIPAL);
        vm.startPrank(taker);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        paid = 2 * PRINCIPAL - ERC20(mockERC20).balanceOf(taker);
    }
}
