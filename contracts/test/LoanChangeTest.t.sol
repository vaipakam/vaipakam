// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestLienRecord} from "./helpers/LibTestLienRecord.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {BasketLiveLoanBase} from "./helpers/BasketLiveLoanBase.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {PositionNFT} from "../src/PositionNFT.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {LibTestGuard} from "./helpers/LibTestGuard.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {EarlyWithdrawalFacet} from "../src/facets/EarlyWithdrawalFacet.sol";
import {SaleExitVerdictFacet} from "../src/facets/SaleExitVerdictFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {InteractionRewardsFacet} from "../src/facets/InteractionRewardsFacet.sol";
import {InteractionRewardsLensFacet} from "../src/facets/InteractionRewardsLensFacet.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {defaultAdapterCalls} from "./helpers/AdapterCallHelpers.sol";
import {defaultQuote} from "./helpers/ForcedSaleQuote.sol";
import {LoanChangeFacet} from "../src/facets/LoanChangeFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {LoanTermsFacet} from "../src/facets/LoanTermsFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibLoanConsent} from "../src/libraries/LibLoanConsent.sol";
import {LibLoanTerms} from "../src/libraries/LibLoanTerms.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibGraceSchedule} from "../src/libraries/LibGraceSchedule.sol";
import {LibTestGrace} from "./helpers/LibTestGrace.sol";
import {LibVaultCommitmentTypes as T} from "../src/vault/LibVaultCommitmentTypes.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title  LoanChangeTest
/// @notice #4192 — an open loan's rate, due date or both change when its two
///         sides agree to the same new terms, and only then.
contract LoanChangeTest is SetupTest {
    LoanChangeFacet internal change;
    uint256 internal loanId;
    uint256 internal constant ANY = type(uint256).max;

    function setUp() public {
        setupHelper();
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        mockOraclePrice(mockCollateralERC20, 1_000 * 1e8, 8);
        change = LoanChangeFacet(address(diamond));
        loanId = _open(false);
        _fund(borrower, 500 ether);
        // Past the wait of a newly held position.
        vm.warp(vm.getBlockTimestamp() + 1 days);
    }

    // ─── Helpers ──────────────────────────────────────────────────────

    function _open(bool fullTerm) internal returns (uint256) {
        LibVaipakam.CreateOfferParams memory p;
        p.offerType = LibVaipakam.OfferType.Lender;
        p.lendingAsset = mockERC20;
        p.amount = 1000 ether;
        p.amountMax = 1000 ether;
        p.interestRateBps = 1200;
        p.interestRateBpsMax = 1200;
        p.collateralAsset = mockCollateralERC20;
        p.collateralAmount = 5000 ether;
        p.collateralAmountMax = 5000 ether;
        p.durationDays = 90;
        p.creatorRiskAndTermsConsent = true;
        p.prepayAsset = mockERC20;
        p.allowsPartialRepay = true;
        p.fillMode = LibVaipakam.FillMode.Partial;
        p.maxLiqDiscountBps = 10_000;
        p.useFullTermInterest = fullTerm;
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        return _signAndAcceptOffer(borrower, borrowerPk, offerId);
    }

    function _loan() internal view returns (LibVaipakam.Loan memory) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId);
    }

    function _own(address who) internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(who, mockERC20, 0);
    }

    function _fund(address who, uint256 amount) internal {
        ERC20Mock(mockERC20).mint(who, amount);
        vm.startPrank(who);
        IERC20(mockERC20).approve(address(diamond), amount);
        VaultDepositoryFacet(address(diamond)).depositToVault(uint8(LibVaipakam.AssetType.ERC20), mockERC20, 0, amount);
        vm.stopPrank();
    }

    function _terms(uint256 rate, uint256 addedDays) internal view returns (LoanChangeFacet.LoanChangeTerms memory) {
        (,,,, bytes32 mark) = change.getLoanChange(loanId);
        return LoanChangeFacet.LoanChangeTerms(rate, addedDays, mark);
    }

    function _limits(uint256 maxPayment) internal view returns (LoanChangeFacet.LoanChangeLimits memory) {
        return LoanChangeFacet.LoanChangeLimits(uint64(vm.getBlockTimestamp() + 14 days), maxPayment, false);
    }

    function _proof(address owner, uint256 pk, bool side, LoanChangeFacet.LoanChangeTerms memory t, LoanChangeFacet.LoanChangeLimits memory l)
        internal
        returns (T.VaultProof memory)
    {
        return LibTestOfferPost.signedLoanChange(
            address(diamond),
            owner,
            pk,
            abi.encode(
                loanId,
                side,
                t.rateBps,
                t.addedDays,
                t.loanMark,
                l.until,
                l.maxPayment,
                l.rateFarFromAverageAcknowledged
            )
        );
    }

    function _agree(bool side, uint256 rate, uint256 addedDays, uint256 maxPayment) internal returns (bool) {
        return _agree(side, _terms(rate, addedDays), _limits(maxPayment), "");
    }

    function _agree(
        bool side,
        LoanChangeFacet.LoanChangeTerms memory t,
        LoanChangeFacet.LoanChangeLimits memory l,
        bytes memory err
    ) internal returns (bool) {
        (address who, uint256 pk) = side ? (lender, lenderPk) : (borrower, borrowerPk);
        T.VaultProof memory p = _proof(who, pk, side, t, l);
        vm.prank(who);
        if (err.length != 0) vm.expectRevert(err);
        return change.agreeLoanChange(loanId, side, t, l, p);
    }

    /// @dev The preview and an agreement of the borrower's refuse alike.
    function _refused(uint256 rate, uint256 addedDays, bytes memory err) internal {
        assertEq(change.previewLoanChange(loanId, rate, addedDays).refusal, err, "preview");
        _agree(false, _terms(rate, addedDays), _limits(ANY), err);
    }

    function _standing(bool side) internal view returns (LibLoanConsent.Standing st) {
        LibLoanConsent.Standing b;
        LibLoanConsent.Standing l;
        (, b,, l,) = change.getLoanChange(loanId);
        return side ? l : b;
    }

    function _assertUnchanged() internal view {
        assertEq(_loan().interestRateBps, 1200);
        assertEq(_loan().durationDays, 90);
    }

    // ─── The change ───────────────────────────────────────────────────

    /// One agreement changes nothing; the second to the same terms makes the
    /// change, whichever side comes first, and pays what the preview said.
    function test_bothSides_changeRateAndDate() public {
        vm.warp(vm.getBlockTimestamp() + 29 days);
        LoanChangeFacet.LoanChangePreview memory p = change.previewLoanChange(loanId, 900, 30);
        assertEq(p.refusal, "");
        assertGt(p.interest, 0);
        assertEq(p.lateFee, 0);
        assertGt(p.extensionFee, 0);
        assertEq(p.maturityAfter, p.maturityBefore + 30 days);
        assertGe(p.graceEndAfter, p.graceEndBefore);
        uint256 snap = vm.snapshotState();
        for (uint256 i; i < 2; ++i) {
            bool first = i == 0;
            (uint64 start, uint256 own, uint256 lenderOwn) = (_loan().startTime, _own(borrower), _own(lender));
            assertFalse(_agree(first, 900, 30, ANY));
            _assertUnchanged();
            assertEq(_own(borrower), own);
            assertTrue(_agree(!first, 900, 30, ANY));
            assertEq(_loan().interestRateBps, 900);
            assertEq(_loan().durationDays, 120);
            assertEq(_loan().startTime, start);
            LibTestLienRecord.follows(address(diamond), loanId);
            assertEq(own - _own(borrower), p.interest + p.lateFee + p.extensionFee);
            assertGt(_own(lender) + 1, lenderOwn);
            assertEq(uint8(_standing(true)), uint8(LibLoanConsent.Standing.None));
            assertEq(uint8(_standing(false)), uint8(LibLoanConsent.Standing.None));
            // Nothing is owed twice: only the principal at this moment.
            assertEq(RepayFacet(address(diamond)).calculateRepaymentAmount(loanId), 1000 ether);
            vm.revertToState(snap);
            snap = vm.snapshotState();
        }
    }

    /// What the preview says is owed at a due date is what a repayment asks
    /// for at that moment: on the terms as they stand, and on the new ones.
    function test_preview_owedAtTheDueDates() public {
        vm.warp(vm.getBlockTimestamp() + 9 days);
        LoanChangeFacet.LoanChangePreview memory p = change.previewLoanChange(loanId, 900, 30);
        uint256 snap = vm.snapshotState();
        vm.warp(p.maturityBefore);
        assertEq(RepayFacet(address(diamond)).calculateRepaymentAmount(loanId), p.owedAtDueBefore, "before");
        vm.revertToState(snap);
        _agree(true, 900, 30, 0);
        assertTrue(_agree(false, 900, 30, ANY));
        vm.warp(p.maturityAfter);
        assertEq(RepayFacet(address(diamond)).calculateRepaymentAmount(loanId), p.owedAtDueAfter, "after");
    }

    /// The lender's share the preview names is what reaches the lender's
    /// vault, on time and late.
    function test_preview_lenderShare() public {
        for (uint256 i; i < 2; ++i) {
            uint256 snap = vm.snapshotState();
            LoanChangeFacet.LoanChangePreview memory p = change.previewLoanChange(loanId, 900, 30);
            vm.warp(i == 0 ? vm.getBlockTimestamp() + 9 days : p.maturityBefore + 1 days);
            p = change.previewLoanChange(loanId, 900, 30);
            assertEq(p.earlierSellersShare, 0);
            assertLt(p.lenderShare, p.interest + p.lateFee);
            address vault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
            uint256 before = IERC20(mockERC20).balanceOf(vault);
            _agree(true, 900, 30, 0);
            assertTrue(_agree(false, 900, 30, ANY));
            assertEq(IERC20(mockERC20).balanceOf(vault) - before, p.lenderShare);
            vm.revertToState(snap);
        }
    }

    /// What the preview says the borrower's vault can pay is enough to the
    /// unit, and one unit less is not. A newly held position pays from its
    /// free balance only after the wait.
    function test_preview_whatTheBorrowerCanPay() public {
        vm.warp(vm.getBlockTimestamp() + 10 days);
        LoanChangeFacet.LoanChangePreview memory p = change.previewLoanChange(loanId, 900, 30);
        assertEq(p.reserveForIt, 0);
        assertEq(p.freeForIt, _own(borrower));
        assertEq(p.freeOpensAt, 0);
        uint256 pay = p.interest + p.lateFee + p.extensionFee;
        vm.startPrank(borrower);
        VaultDepositoryFacet(address(diamond)).withdrawFromVault(
            borrower, uint8(LibVaipakam.AssetType.ERC20), mockERC20, 0, p.freeForIt - pay, borrower, p.freeForIt - pay
        );
        vm.stopPrank();
        assertEq(change.previewLoanChange(loanId, 900, 30).freeForIt, pay);
        assertTrue(!_agree(true, 900, 30, 0) && _agree(false, 900, 30, ANY));

        address next = makeAddr("next");
        LibTestPositionNFT.move(address(diamond), _loan().borrowerTokenId, next);
        p = change.previewLoanChange(loanId, 800, 0);
        assertGt(p.freeOpensAt, vm.getBlockTimestamp());
        vm.warp(p.freeOpensAt);
        assertEq(change.previewLoanChange(loanId, 800, 0).freeOpensAt, 0);
    }

    /// The preview reports a locked account of either side, as an agreement
    /// and a run refuse it.
    function test_preview_lockedAccount() public {
        address[2] memory sides = [lender, borrower];
        for (uint256 i; i < 2; ++i) {
            uint256 snap = vm.snapshotState();
            PositionNFT core = LibTestPositionNFT.core(address(diamond));
            vm.prank(sides[i]);
            core.lock();
            assertEq(
                change.previewLoanChange(loanId, 900, 30).refusal,
                abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, sides[i])
            );
            vm.revertToState(snap);
        }
    }

    /// A change never lowers the loan's health: what is owed right after it is
    /// not more than right before it, and the figures the loan opened with
    /// stay.
    function test_change_neverLowersHealth() public {
        vm.warp(vm.getBlockTimestamp() + 20 days);
        LibVaipakam.Loan memory l = _loan();
        uint256 health = RiskFacet(address(diamond)).calculateHealthFactor(loanId);
        _agree(true, 5000, 60, 0);
        assertTrue(_agree(false, 5000, 60, ANY));
        assertGe(RiskFacet(address(diamond)).calculateHealthFactor(loanId), health);
        assertEq(_loan().liquidationLtvBpsAtInit, l.liquidationLtvBpsAtInit);
        assertEq(_loan().collateralAmount, l.collateralAmount);
        assertEq(_loan().principal, l.principal);
    }

    /// The rate alone: the due date stays to the second and no opening fee is
    /// charged. A day alone: the rate stays.
    function test_rateOnly_andDaysOnly() public {
        LoanChangeFacet.LoanChangePreview memory p = change.previewLoanChange(loanId, 700, 0);
        assertEq(p.extensionFee, 0);
        assertEq(p.maturityAfter, p.maturityBefore);
        assertEq(p.graceEndAfter, p.graceEndBefore);
        _agree(true, 700, 0, 0);
        assertTrue(_agree(false, 700, 0, ANY));
        assertEq(_loan().interestRateBps, 700);
        assertEq(_loan().durationDays, 90);
        assertEq(change.previewLoanChange(loanId, 700, 1).maturityBefore, p.maturityBefore);

        _agree(false, 700, 1, ANY);
        assertTrue(_agree(true, 700, 1, 0));
        assertEq(_loan().interestRateBps, 700);
        assertEq(_loan().durationDays, 91);
    }

    /// Terms that differ in one field never meet, in either order.
    function test_differentTerms_changeNothing() public {
        _agree(true, 900, 30, 0);
        assertFalse(_agree(false, 901, 30, ANY));
        assertFalse(_agree(false, 900, 31, ANY));
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LoanChangeFacet.LoanChangeTermsDiffer.selector, loanId));
        change.runLoanChange(loanId);
        _assertUnchanged();
        assertTrue(_agree(false, 900, 30, ANY));
    }

    /// The borrower's side names the most that may leave its vault: exactly
    /// the payment passes, one unit less does not.
    function test_ceiling_toTheUnit() public {
        vm.warp(vm.getBlockTimestamp() + 10 days);
        LoanChangeFacet.LoanChangePreview memory p = change.previewLoanChange(loanId, 900, 30);
        uint256 pay = p.interest + p.lateFee + p.extensionFee;
        _agree(true, 900, 30, 0);
        _agree(
            false,
            _terms(900, 30),
            _limits(pay - 1),
            abi.encodeWithSelector(LoanChangeFacet.LoanChangeAboveCeiling.selector, pay, pay - 1)
        );
        _assertUnchanged();
        assertTrue(_agree(false, 900, 30, pay));
    }

    /// Late, within the grace period: the interest and the late fee to this
    /// moment are paid, and the loan is on time again until its new due date.
    function test_late_paysTheLateFeeOnce() public {
        LoanChangeFacet.LoanChangePreview memory p = change.previewLoanChange(loanId, 1200, 0);
        vm.warp(p.maturityBefore + 1 days);
        p = change.previewLoanChange(loanId, 1000, 20);
        assertGt(p.lateFee, 0);
        _agree(true, 1000, 20, 0);
        assertTrue(_agree(false, 1000, 20, ANY));
        assertEq(change.previewLoanChange(loanId, 900, 0).lateFee, 0);
        assertEq(RepayFacet(address(diamond)).calculateRepaymentAmount(loanId), 1000 ether);
        vm.warp(p.maturityAfter);
        assertEq(change.previewLoanChange(loanId, 900, 0).lateFee, 0);
    }

    // ─── What a change does to the loan's VPFI reward entries ─────────

    /// @dev A loan opened while the reward clock runs, two days into it.
    function _openWithRewards() internal {
        InteractionRewardsFacet(address(diamond)).setInteractionLaunchTimestamp(vm.getBlockTimestamp());
        vm.warp(vm.getBlockTimestamp() + 2 days);
        loanId = _open(false);
        vm.warp(vm.getBlockTimestamp() + 1 days);
    }

    function _today() internal view returns (uint256 day) {
        (day,) = InteractionRewardsLensFacet(address(diamond)).getInteractionCurrentDay();
    }

    /// @dev This loan's entries of one side, oldest first.
    function _entries(address who) internal view returns (LibVaipakam.RewardEntry[] memory out) {
        LibVaipakam.RewardEntry[] memory all = InteractionRewardsLensFacet(address(diamond)).getUserRewardEntries(who);
        uint256 n;
        for (uint256 i; i < all.length; ++i) if (all[i].loanId == loanId) ++n;
        out = new LibVaipakam.RewardEntry[](n);
        n = 0;
        for (uint256 i; i < all.length; ++i) if (all[i].loanId == loanId) out[n++] = all[i];
    }

    /// @dev The old entry kept, the new one from today for the days left.
    function _assertContinued(address who, uint256 at, uint256 oldEnd, uint256 daysLeft) internal view {
        LibVaipakam.RewardEntry[] memory e = _entries(who);
        assertEq(e.length, at + 1, "one entry for the new term");
        assertTrue(e[at - 1].closed, "the old term's entry is closed");
        assertFalse(e[at - 1].forfeited, "and keeps what it earned");
        assertEq(e[at - 1].endDay, oldEnd, "up to its own last day");
        assertFalse(e[at].closed);
        assertEq(e[at].startDay, _today(), "the new term earns from today");
        assertEq(e[at].endDay, _today() + daysLeft, "for the days it has left");
        assertGe(e[at].startDay, e[at - 1].endDay, "no day counted twice");
    }

    function _extendAt(uint256 at, uint256 days_) internal {
        vm.warp(at);
        _agree(true, 1000, days_, 0);
        assertTrue(_agree(false, 1000, days_, ANY));
    }

    function _maturity() internal view returns (uint256) {
        return change.previewLoanChange(loanId, 900, 0).maturityBefore;
    }

    function _default() internal {
        (,,, uint256 graceEnd) = LoanClockFacet(address(diamond)).getLoanDeadlines(loanId);
        vm.warp(graceEnd + 1);
        uint256 quote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, quote, defaultAdapterCalls());
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted));
    }

    /// Added days late in the grace period: both sides keep the old term's
    /// reward and earn on the new term, as after a late repayment. The late
    /// days earn nothing.
    function test_rewards_extendedInGrace_bothSidesContinue() public {
        _openWithRewards();
        uint256 end = _entries(borrower)[0].endDay;
        _extendAt(_maturity() + 2 days, 20);
        assertGt(_today(), end, "a late day lies between");
        _assertContinued(borrower, 1, end, 18);
        _assertContinued(lender, 1, end, 18);
    }

    /// The same rule on the due date, in the last moment of grace, and for two
    /// extensions in a row.
    function test_rewards_extendedOnTheDueDate_andInTheLastMomentOfGrace() public {
        _openWithRewards();
        _extendAt(_maturity(), 20);
        _assertContinued(borrower, 1, _today(), 20);

        uint256 end = _entries(borrower)[1].endDay;
        (,,, uint256 graceEnd) = LoanClockFacet(address(diamond)).getLoanDeadlines(loanId);
        uint256 due = _maturity();
        _extendAt(graceEnd, 20);
        uint256 left = (due + 20 days - graceEnd + 1 days - 1) / 1 days;
        _assertContinued(borrower, 2, end, left);
        _assertContinued(lender, 2, end, left);
    }

    /// A default after a late extension forfeits the new term's borrower
    /// reward alone; the old term's was already earned.
    function test_rewards_defaultAfterALateExtension_forfeitsTheNewTermOnly() public {
        _openWithRewards();
        _extendAt(_maturity() + 1 days, 20);
        _default();
        LibVaipakam.RewardEntry[] memory e = _entries(borrower);
        assertEq(e.length, 2);
        assertFalse(e[0].forfeited, "the old term's reward stays");
        assertTrue(e[1].closed && e[1].forfeited, "the new term's is forfeited");
    }

    /// A refused change of a late loan leaves the reward entries as they are;
    /// one with enough days, then a repayment, keeps what both terms earned.
    function test_rewards_lateChange_refusedOrOnTimeAgain() public {
        _openWithRewards();
        uint256 due = _maturity();
        vm.warp(due + 1 days);
        _refusedLate(1000, 0, due, 2);
        assertEq(_entries(borrower).length, 1);
        assertFalse(_entries(borrower)[0].closed);

        _extendAt(due + 1 days, 20);
        uint256 owed = RepayFacet(address(diamond)).calculateRepaymentAmount(loanId);
        ERC20Mock(mockERC20).mint(borrower, owed);
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), owed);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        LibVaipakam.RewardEntry[] memory e = _entries(borrower);
        assertEq(e.length, 2);
        assertTrue(e[0].closed && e[1].closed);
        assertFalse(e[0].forfeited || e[1].forfeited, "neither term is forfeited");
    }

    // ─── A late loan is on time again after a change ──────────────────

    function _refusedLate(uint256 rate, uint256 addedDays, uint256 newDue, uint256 moreDays) private {
        assertEq(change.previewLoanChange(loanId, rate, addedDays).owedAtDueAfter, 0);
        bytes memory err = abi.encodeWithSelector(LibLoanTerms.TermsLeaveLoanLate.selector, loanId, newDue, moreDays);
        _refused(rate, addedDays, err);
        _agree(true, _terms(rate, addedDays), _limits(0), err);
    }

    /// The refusal says how many days are missing, and that many are enough.
    function test_late_saysHowManyDaysAreMissing() public {
        uint256 due = _maturity();
        uint256 own = _own(borrower);
        vm.warp(due + 12 hours);
        _refusedLate(900, 0, due, 1);
        vm.warp(due + 1 days);
        _refusedLate(900, 0, due, 2);
        vm.warp(due + 3 days + 12 hours);
        _refusedLate(1200, 3, due + 3 days, 1);
        assertEq(_own(borrower), own, "nothing was paid");
        _agree(true, 900, 4, 0);
        assertTrue(_agree(false, 900, 4, ANY));
        assertEq(_maturity(), due + 4 days);
    }

    /// A due date exactly now is not ahead. One second is enough, and a
    /// repayment in the same second asks for the principal alone.
    function test_late_theLineToTheSecond() public {
        uint256 due = _maturity();
        vm.warp(due);
        _refusedLate(900, 0, due, 1);
        vm.warp(due + 2 days);
        _refusedLate(900, 2, due + 2 days, 1);
        vm.warp(due + 2 days - 1);
        _agree(true, 900, 2, 0);
        assertTrue(_agree(false, 900, 2, ANY));
        assertEq(RepayFacet(address(diamond)).calculateRepaymentAmount(loanId), 1000 ether);
    }

    /// Over the change of a late loan and the repayment after it, the borrower
    /// pays what the loan owed before, the late fee once, and the opening fee
    /// for the days added.
    function testFuzz_late_oneLateFeeInAll(uint256 late, uint256 extra) public {
        LoanChangeFacet.LoanChangePreview memory p = change.previewLoanChange(loanId, 1000, 1);
        late = bound(late, 1, p.graceEndBefore - p.maturityBefore);
        uint256 days_ = late / 1 days + 1 + bound(extra, 0, 20);
        vm.warp(p.maturityBefore + late);
        uint256 owed = RepayFacet(address(diamond)).calculateRepaymentAmount(loanId);
        p = change.previewLoanChange(loanId, 1000, days_);
        assertEq(p.refusal.length, 0);
        assertEq(owed, 1000 ether + p.interest + p.lateFee, "one late fee before");
        uint256 own = _own(borrower);
        _agree(true, 1000, days_, 0);
        assertTrue(_agree(false, 1000, days_, ANY));
        uint256 paid = own - _own(borrower);
        assertEq(
            paid + RepayFacet(address(diamond)).calculateRepaymentAmount(loanId), owed + p.extensionFee, "and one in all"
        );
    }

    /// Late again after the change: a new fee counts from the new due date.
    function test_late_againAfterTheChange() public {
        uint256 due = _maturity();
        vm.warp(due + 1 days);
        uint256 dayLate = change.previewLoanChange(loanId, 1000, 5).lateFee;
        vm.warp(due + 2 days);
        assertGt(change.previewLoanChange(loanId, 1000, 5).lateFee, dayLate);
        _agree(true, 1000, 5, 0);
        assertTrue(_agree(false, 1000, 5, ANY));
        vm.warp(due + 5 days);
        assertEq(change.previewLoanChange(loanId, 900, 1).lateFee, 0);
        vm.warp(due + 6 days);
        assertEq(change.previewLoanChange(loanId, 900, 2).lateFee, dayLate, "one day's fee");
    }

    /// On time when both sides agreed, late once a protected account's wait is
    /// over: the run is refused, nothing moves, and each side can withdraw.
    function test_late_whenTheWaitIsOver_refusedAtTheRun() public {
        LibTestProtection.enable(address(diamond), lender, 2 days);
        uint256 due = _maturity();
        vm.warp(due - 1 days);
        _agree(false, 900, 0, ANY);
        assertFalse(_agree(true, 900, 0, 0));
        vm.warp(due + 1 days);
        uint256 own = _own(borrower);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibLoanTerms.TermsLeaveLoanLate.selector, loanId, due, 2));
        change.runLoanChange(loanId);
        assertEq(_own(borrower), own);
        _assertUnchanged();
        vm.prank(borrower);
        change.withdrawLoanChange(loanId, false);
        vm.prank(lender);
        change.withdrawLoanChange(loanId, true);
    }

    /// The line follows the due date with the time credited for a pause,
    /// before that date and after it.
    function test_late_theDueDateCountsAPause() public {
        uint256 due = _maturity();
        _pauseBetween(due - 1 days, due + 1 days);
        assertEq(_maturity(), due + 2 days);
        assertEq(change.previewLoanChange(loanId, 900, 0).refusal.length, 0, "on time still");
        _pauseBetween(due + 2 days + 1 hours, due + 3 days);
        _refusedLate(900, 0, due + 3 days - 1 hours, 1);
    }

    function _pauseBetween(uint256 from, uint256 to) private {
        vm.warp(from);
        AdminFacet(address(diamond)).pause();
        vm.warp(to);
        AdminFacet(address(diamond)).unpause();
    }

    /// The host that takes the late fee keeps the rule itself, whichever step
    /// calls it.
    function test_late_theHostRefusesToo() public {
        uint256 due = _maturity();
        vm.warp(due + 1 days);
        LibLoanTerms.Change memory c = LibLoanTerms.Change({
            loanId: loanId,
            caller: borrower,
            borrowerHolder: borrower,
            lenderHolder: lender,
            rateBps: 900,
            durationDays: _loan().durationDays,
            startsNow: false,
            maxExtensionFee: ANY,
            byAgreement: true
        });
        // The guard its caller, a guarded entry, holds.
        LibTestGuard.hold(address(diamond));
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(LibLoanTerms.TermsLeaveLoanLate.selector, loanId, due, 2));
        LoanTermsFacet(address(diamond)).changeTerms(c);
    }

    function test_pastGrace_refused() public {
        vm.warp(change.previewLoanChange(loanId, 900, 1).graceEndBefore + 1);
        _refused(900, 30, abi.encodeWithSelector(LibLoanTerms.ExtensionGraceExpired.selector));
    }

    /// The interest of every day is charged once over any order of changes.
    function test_interest_onceOverSeveralChanges() public {
        uint256 start = _loan().startTime;
        uint256 paid;
        uint256[3] memory rates = [uint256(900), 1500, 1200];
        uint256 rate = 1200;
        uint256 expected;
        uint256 last = start;
        for (uint256 i; i < 3; ++i) {
            vm.warp(vm.getBlockTimestamp() + 7 days);
            expected += 1000 ether * rate * (vm.getBlockTimestamp() - last) / 10_000 / 365 days;
            last = vm.getBlockTimestamp();
            paid += change.previewLoanChange(loanId, rates[i], 0).interest;
            _agree(true, rates[i], 0, 0);
            assertTrue(_agree(false, rates[i], 0, ANY));
            rate = rates[i];
        }
        assertApproxEqAbs(paid, expected, 5);
    }

    // ─── How an agreement ends ────────────────────────────────────────

    function test_ends_withTime() public {
        _agree(true, 900, 30, 0);
        vm.warp(vm.getBlockTimestamp() + 14 days);
        assertEq(uint8(_standing(true)), uint8(LibLoanConsent.Standing.Counts));
        vm.warp(vm.getBlockTimestamp() + 1);
        assertEq(uint8(_standing(true)), uint8(LibLoanConsent.Standing.Ended));
        assertFalse(_agree(false, 900, 30, ANY));
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LoanChangeFacet.LoanChangeNotAgreed.selector, loanId, true, LibLoanConsent.Standing.Ended
            )
        );
        change.runLoanChange(loanId);
    }

    /// Either position moving, money leaving the loan and a lock end it.
    function test_ends_withTheLoanOrTheAccount() public {
        _agree(true, 900, 30, 0);
        uint256 snap = vm.snapshotState();
        vm.roll(block.number + 1);
        LibTestPositionNFT.move(address(diamond), _loan().borrowerTokenId, makeAddr("next"));
        assertEq(uint8(_standing(true)), uint8(LibLoanConsent.Standing.Ended));
        vm.revertToState(snap);
        snap = vm.snapshotState();
        vm.startPrank(borrower);
        ERC20Mock(mockERC20).mint(borrower, 200 ether);
        IERC20(mockERC20).approve(address(diamond), 200 ether);
        RepayFacet(address(diamond)).repayPartial(loanId, 100 ether);
        vm.stopPrank();
        assertEq(uint8(_standing(true)), uint8(LibLoanConsent.Standing.Ended));
        vm.revertToState(snap);
        PositionNFT core = LibTestPositionNFT.core(address(diamond));
        vm.prank(lender);
        core.lock();
        assertEq(uint8(_standing(true)), uint8(LibLoanConsent.Standing.Ended));
    }

    /// Terms that name an earlier state of the loan are refused.
    function test_staleTerms_refused() public {
        LoanChangeFacet.LoanChangeTerms memory t = _terms(900, 30);
        _agree(true, 800, 0, 0);
        _agree(false, 800, 0, ANY);
        (,,,, bytes32 now_) = change.getLoanChange(loanId);
        assertTrue(now_ != t.loanMark);
        _agree(
            false,
            t,
            _limits(ANY),
            abi.encodeWithSelector(LoanChangeFacet.LoanChangeLoanMoved.selector, loanId, t.loanMark, now_)
        );
    }

    /// A side takes its agreement back at any time, a pause included; the
    /// other side can't.
    function test_withdraw() public {
        _agree(true, 900, 30, 0);
        AdminFacet(address(diamond)).pause();
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LoanChangeFacet.NotLoanChangeSide.selector, loanId, borrower));
        change.withdrawLoanChange(loanId, true);
        vm.prank(lender);
        change.withdrawLoanChange(loanId, true);
        assertEq(uint8(_standing(true)), uint8(LibLoanConsent.Standing.None));
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LoanChangeFacet.LoanChangeNoneToWithdraw.selector, loanId, true));
        change.withdrawLoanChange(loanId, true);
        AdminFacet(address(diamond)).unpause();
        assertFalse(_agree(false, 900, 30, ANY));
    }

    // ─── A protected account ──────────────────────────────────────────

    /// Terms worse for a protected account's side wait its delay; better ones
    /// count at once. Either side completes the change after the wait.
    function test_protected_worseWaits_betterDoesNot() public {
        LibTestProtection.enable(address(diamond), lender, 2 days);
        LoanChangeFacet.LoanChangePreview memory p = change.previewLoanChange(loanId, 900, 0);
        assertEq(p.lenderWait, 2 days);
        assertEq(p.borrowerWait, 0);
        assertEq(change.previewLoanChange(loanId, 1300, 0).lenderWait, 0);
        assertEq(change.previewLoanChange(loanId, 1300, 1).lenderWait, 2 days);

        _agree(false, 900, 0, ANY);
        assertFalse(_agree(true, 900, 0, 0));
        assertEq(uint8(_standing(true)), uint8(LibLoanConsent.Standing.Waiting));
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LoanChangeFacet.LoanChangeNotAgreed.selector, loanId, true, LibLoanConsent.Standing.Waiting
            )
        );
        change.runLoanChange(loanId);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        vm.prank(makeAddr("stranger"));
        vm.expectRevert();
        change.runLoanChange(loanId);
        vm.prank(borrower);
        change.runLoanChange(loanId);
        assertEq(_loan().interestRateBps, 900);
    }

    /// An agreement that could not count before its last moment is refused.
    function test_protected_untilBeforeTheWait_refused() public {
        LibTestProtection.enable(address(diamond), lender, 2 days);
        LoanChangeFacet.LoanChangeLimits memory l = _limits(0);
        l.until = uint64(vm.getBlockTimestamp() + 2 days - 1);
        _agree(
            true,
            _terms(900, 0),
            l,
            abi.encodeWithSelector(
                LoanChangeFacet.LoanChangeUntilRefused.selector,
                l.until,
                vm.getBlockTimestamp() + 2 days,
                vm.getBlockTimestamp() + 14 days
            )
        );
    }

    // ─── Refusals ─────────────────────────────────────────────────────

    function test_refusals_ofTheTerms() public {
        _refused(1200, 0, abi.encodeWithSelector(LoanChangeFacet.LoanChangeNothing.selector, loanId));
        uint256 max = LibVaipakam.MAX_INTEREST_BPS;
        _refused(max + 1, 0, abi.encodeWithSelector(LoanChangeFacet.LoanChangeRateTooHigh.selector, max + 1, max));
        // 89 days are left of the loan's 90.
        uint256 longest = LibVaipakam.MAX_OFFER_DURATION_DAYS_DEFAULT;
        _refused(
            1200,
            longest - 88,
            abi.encodeWithSelector(LoanChangeFacet.LoanChangeTermTooLong.selector, longest + 1, longest)
        );
        _refused(1200, ANY, abi.encodeWithSelector(LoanChangeFacet.LoanChangeTermTooLong.selector, ANY, longest));
        LoanChangeFacet.LoanChangeLimits memory l = _limits(ANY);
        l.until += 1;
        _agree(
            false,
            _terms(900, 0),
            l,
            abi.encodeWithSelector(
                LoanChangeFacet.LoanChangeUntilRefused.selector, l.until, vm.getBlockTimestamp(), l.until - 1
            )
        );
    }

    /// The lender's standing sale listing and the borrower's standing offset
    /// request each stand in the way until they are ended.
    function test_refusals_ofAStandingOffer() public {
        TestMutatorFacet m = TestMutatorFacet(address(diamond));
        m.setLoanToOffsetOfferIdRaw(loanId, 77);
        _refused(900, 0, abi.encodeWithSelector(LoanChangeFacet.LoanChangeBlockedByOffer.selector, loanId, 77));
    }

    /// Only the wallet that manages a side agrees for it.
    function test_onlyTheSide() public {
        LoanChangeFacet.LoanChangeTerms memory t = _terms(900, 0);
        LoanChangeFacet.LoanChangeLimits memory l = _limits(ANY);
        T.VaultProof memory p = _proof(borrower, borrowerPk, true, t, l);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LoanChangeFacet.NotLoanChangeSide.selector, loanId, borrower));
        change.agreeLoanChange(loanId, true, t, l, p);
        // A signature for other terms proves nothing.
        p = _proof(borrower, borrowerPk, false, t, l);
        l.maxPayment = 1;
        vm.prank(borrower);
        vm.expectRevert();
        change.agreeLoanChange(loanId, false, t, l, p);
    }

    /// A flagged side, a paused asset and a pause of the platform.
    function test_refusals_ofThePlatform() public {
        MockSanctionsList list = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
        list.setFlagged(lender, true);
        _refused(900, 0, abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, lender));
        list.setFlagged(lender, false);
        AdminFacet(address(diamond)).pauseAsset(mockERC20, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
        _refused(900, 0, abi.encodeWithSelector(IVaipakamErrors.AssetPaused.selector, mockERC20));
        AdminFacet(address(diamond)).unpauseAsset(mockERC20, keccak256("lift notice"));
        AdminFacet(address(diamond)).pause();
        _agree(false, _terms(900, 0), _limits(ANY), abi.encodeWithSelector(LibPausable.EnforcedPause.selector));
    }

    /// A listed loan keeps the terms its buyer reads: the listing ends first.
    function test_listedLoan_isNotChanged() public {
        vm.prank(lender);
        EarlyWithdrawalFacet(address(diamond)).createLoanSaleOffer(loanId, 1200, true, 1 days, 0, ANY, type(uint64).max);
        uint256 offerId = SaleExitVerdictFacet(address(diamond)).getLoanSaleOffer(loanId);
        assertGt(offerId, 0, "listed");
        _refused(900, 30, abi.encodeWithSelector(LoanChangeFacet.LoanChangeBlockedByOffer.selector, loanId, offerId));
    }

    /// The step that gives a loan new terms answers only the Diamond.
    function test_host_answersOnlyTheDiamond() public {
        LibLoanTerms.Change memory c;
        c.loanId = loanId;
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        LoanTermsFacet(address(diamond)).changeTerms(c);
    }

    // ─── The loan's own grace schedule ────────────────────────────────

    /// @dev A new due date agreed under another schedule still earns the
    ///      grace of the schedule the loan opened with.
    function test_graceSchedule_agreedChange_keepsTheLoansOwn() public {
        LibTestGrace.set(address(diamond), owner, true);
        LoanChangeFacet.LoanChangePreview memory p = change.previewLoanChange(loanId, 1000, 10);
        assertEq(p.graceEndAfter, p.maturityAfter + LibGraceSchedule.period(100, 0), "stated beforehand");
        _agree(true, 1000, 10, 0);
        assertTrue(_agree(false, 1000, 10, ANY));
        (,, uint256 due, uint256 end) = LoanClockFacet(address(diamond)).getLoanDeadlines(loanId);
        assertEq(due, p.maturityAfter);
        assertEq(end, p.graceEndAfter);
    }

    /// @dev A default waits for the loan's own grace end, and not for the
    ///      longer grace of a schedule set since; a repayment in the last
    ///      second of it still closes the loan.
    function test_graceSchedule_defaultAndRepaymentOnTheLoansOwn() public {
        (,,, uint256 end) = LoanClockFacet(address(diamond)).getLoanDeadlines(loanId);

        LibTestGrace.set(address(diamond), owner, false);
        vm.warp(end - 1);
        uint256 snap = vm.snapshotState();
        ERC20Mock(mockERC20).mint(borrower, 2000 ether);
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Repaid), "repaid in the last second");
        vm.revertToState(snap);

        assertFalse(_defaultable(), "a second early");
        LibTestGrace.set(address(diamond), owner, true);
        vm.warp(end + 1);
        assertTrue(_defaultable(), "from the loan's own end");
    }

    function _defaultable() private returns (bool ok) {
        uint256 snap = vm.snapshotState();
        uint256 quote = defaultQuote(address(diamond), loanId);
        try DefaultedFacet(address(diamond)).triggerDefault(loanId, quote, defaultAdapterCalls()) {
            ok = true;
        } catch (bytes memory reason) {
            assertEq(bytes4(reason), DefaultedFacet.NotDefaultedYet.selector);
        }
        vm.revertToState(snap);
    }
}

/// @title  LoanChangeBasketTest
/// @notice #4192 — a loan that holds a basket changes its terms as any other.
contract LoanChangeBasketTest is BasketLiveLoanBase {
    function test_basket_changesToo() public {
        LoanChangeFacet change = LoanChangeFacet(address(diamond));
        _vaultMoney(borrower, 100 ether);
        _later(1 days);
        LibVaipakam.Loan memory l = _loan();
        uint256 rate = l.interestRateBps;
        // A loan that pays its interest on a schedule keeps its terms.
        LoanChangeFacet.LoanChangePreview memory p = change.previewLoanChange(LOAN, rate - 1, 3);
        assertEq(p.refusal, abi.encodeWithSelector(LibLoanTerms.PeriodicCadenceMustSettleFirst.selector));
        l.periodicInterestCadence = LibVaipakam.PeriodicInterestCadence.None;
        TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
        p = change.previewLoanChange(LOAN, rate - 1, 3);
        assertEq(p.refusal, "");
        _agree(change, true, rate - 1);
        _agree(change, false, rate - 1);
        assertEq(_loan().interestRateBps, rate - 1);
        LibTestLienRecord.followsBasket(address(diamond), LOAN);
        assertEq(_legs()[0].amount, PLEDGED_A);
        assertEq(_legs()[1].amount, PLEDGED_B);
    }

    function _agree(LoanChangeFacet change, bool side, uint256 rate) internal {
        (,,,, bytes32 mark) = change.getLoanChange(LOAN);
        LoanChangeFacet.LoanChangeTerms memory t = LoanChangeFacet.LoanChangeTerms(rate, 3, mark);
        LoanChangeFacet.LoanChangeLimits memory l =
            LoanChangeFacet.LoanChangeLimits(uint64(vm.getBlockTimestamp() + 1 days), type(uint256).max, false);
        (address who, uint256 pk) = side ? (lender, lenderPk) : (borrower, borrowerPk);
        T.VaultProof memory p = LibTestOfferPost.signedLoanChange(
            address(diamond),
            who,
            pk,
            abi.encode(LOAN, side, t.rateBps, t.addedDays, t.loanMark, l.until, l.maxPayment, false)
        );
        vm.prank(who);
        change.agreeLoanChange(LOAN, side, t, l, p);
    }
}
