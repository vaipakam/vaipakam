// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTiming} from "../src/libraries/LibTiming.sol";
import {Vm} from "forge-std/Vm.sol";
import {InstantMarketBase} from "./InstantMarketTest.t.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {InstantMarketFacet} from "../src/facets/InstantMarketFacet.sol";
import {InstantFillFacet} from "../src/facets/InstantFillFacet.sol";
import {InstantTakeoverFacet} from "../src/facets/InstantTakeoverFacet.sol";
import {LenderCashOutFacet} from "../src/facets/LenderCashOutFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibSlotSale} from "../src/libraries/LibSlotSale.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {FeeOnTransferERC20Mock} from "./mocks/FeeOnTransferERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LibTestCalmPair} from "./helpers/LibTestCalmPair.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibEncumbrance} from "../src/libraries/LibEncumbrance.sol";
import {LibSaleInstruction} from "../src/libraries/LibSaleInstruction.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {EarlyWithdrawalFacet} from "../src/facets/EarlyWithdrawalFacet.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {DiamondReentrancyGuard} from "../src/libraries/LibReentrancyGuard.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {SaleExitVerdictFacet} from "../src/facets/SaleExitVerdictFacet.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title  LenderSlotSaleTest
 * @notice #3667 Part B (SecondaryDebtMarketDesign §5, tests §11.2, §11.3,
 *         §11.7) — a lender sells a loan to an Auto-lend slot that buys
 *         existing loans, at the slot's price, never above par.
 */
/// @dev Runs the preview's simulated fill under the Diamond guard, as
///      {LenderCashOutFacet.previewSellNow} does, and returns its revert data.
contract SimulateProbeFacet is DiamondReentrancyGuard {
    function probeSimulate(uint256 loanId, address seller, LenderCashOutFacet.CashSource calldata src)
        external
        nonReentrant
        returns (bytes memory ret)
    {
        (, ret) = address(this).call(
            abi.encodeCall(LenderCashOutFacet.simulateSellNowFill, (loanId, seller, seller, src, 0, 0))
        );
    }
}

contract LenderSlotSaleTest is InstantMarketBase {
    uint256 internal constant PRINCIPAL = 1000 ether;
    uint256 internal loanId;
    uint256 internal tokenId;

    /// @dev `lender`'s slot lends PRINCIPAL to `taker` at 5%; `lender2` has a
    ///      funded slot at `buyerRate` with the buying consent when `buys`.
    function _open(uint256 buyerRate, bool buys) internal {
        _slot(lender, 500, PRINCIPAL, true);
        vm.prank(lender2);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 0, PRINCIPAL, buyerRate, MAX_INIT_LTV_BPS,
            TERM, MIN_FILL, false, 0, true, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
        ERC20Mock(mockERC20).mint(lender2, PRINCIPAL);
        vm.prank(lender2);
        ERC20(mockERC20).approve(address(diamond), PRINCIPAL);
        vm.prank(lender2);
        LibTestOfferPost.addLendingBalance(address(diamond), mockERC20, PRINCIPAL);
        if (buys) _buys(lender2, true);
        _age();
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(lender);
        (, InstantMarketFacet.InstantFill[] memory fills) = _borrow(_req(PRINCIPAL, 2000 ether, 700, PRINCIPAL), srcs);
        loanId = fills[0].loanId;
        tokenId = _loan(loanId).lenderTokenId;
        vm.mockCall(address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector), abi.encode(MAX_INIT_LTV_BPS));
        vm.warp(vm.getBlockTimestamp() + 5 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
    }

    function _buys(address who, bool consent) internal {
        vm.prank(who);
        LenderCashOutFacet(address(diamond)).setBuyingSlot(mockERC20, mockCollateralERC20, 0, consent, type(uint64).max);
    }

    function _sell(address caller, uint256 least) internal returns (uint256) {
        vm.prank(caller);
        return InstantTakeoverFacet(address(diamond)).sellToSlot(
            loanId, lender2, 0, least, uint64(vm.getBlockTimestamp() + 1 hours)
        );
    }

    function _preview(address caller) internal view returns (bool ok, bytes memory refusal, uint256 price) {
        (ok, refusal, price,,) =
            LenderCashOutFacet(address(diamond)).previewSellToSlot(loanId, caller, lender2, 0);
    }

    /// @dev The holder's AtPrice instruction at `priceBps`, open at once,
    ///      for a day.
    function _instruct(uint16 priceBps) internal {
        vm.prank(lender);
        LenderCashOutFacet(address(diamond)).setSaleInstruction(
            loanId, LibVaipakam.SaleInstructionKind.AtPrice, priceBps, 0, uint64(vm.getBlockTimestamp() + 1 days)
        );
    }

    // ─── The consent ────────────────────────────────────────────────────

    function test_consent_needsADeadlineThatHasNotPassed() public {
        LenderCashOutFacet door = LenderCashOutFacet(address(diamond));
        _slot(lender2, 500, PRINCIPAL, true);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        uint64 past = uint64(vm.getBlockTimestamp() - 1);
        vm.startPrank(lender2);
        vm.expectRevert(LibTiming.DeadlineRequired.selector);
        door.setBuyingSlot(mockERC20, mockCollateralERC20, 0, true, 0);
        vm.expectRevert(abi.encodeWithSelector(LibTiming.DeadlinePassed.selector, uint256(past)));
        door.setBuyingSlot(mockERC20, mockCollateralERC20, 0, true, past);
        vm.stopPrank();
    }

    /// @dev Anyone may sell into a buying slot, so a slot kept for authorized
    ///      solvers can't be one. Taking the consent back stays open.
    function test_consent_refusedForASlotKeptForSolvers() public {
        LenderCashOutFacet door = LenderCashOutFacet(address(diamond));
        vm.startPrank(lender2);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 0, PRINCIPAL, 500, MAX_INIT_LTV_BPS,
            TERM, MIN_FILL, true, 0, true, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
        vm.expectRevert(InstantMarketFacet.InstantSlotSolverOnly.selector);
        door.setBuyingSlot(mockERC20, mockCollateralERC20, 0, true, type(uint64).max);
        door.setBuyingSlot(mockERC20, mockCollateralERC20, 0, false, type(uint64).max);
        vm.stopPrank();
    }

    // ─── The price rule ─────────────────────────────────────────────────

    /// @dev A loan at or above the slot's minimum sells at par: the buyer's
    ///      capital pays the whole principal into the seller's vault, the
    ///      position moves with every term unchanged, and the sale is reported.
    function test_atOrAboveTheMinimumSellsAtPar() public {
        _open(500, true);
        LibVaipakam.Loan memory before = _loan(loanId);
        uint256 sellerBefore = _vaultBal(lender, mockERC20);
        vm.recordLogs();
        uint256 paid = _sell(lender, PRINCIPAL);
        assertEq(paid, PRINCIPAL, "par");
        assertEq(_vaultBal(lender, mockERC20) - sellerBefore, PRINCIPAL, "into the seller's vault");
        LibVaipakam.Loan memory afterLoan = _loan(loanId);
        assertEq(afterLoan.lender, lender2, "position moved");
        assertEq(afterLoan.borrower, taker, "borrower unchanged");
        assertEq(afterLoan.interestRateBps, before.interestRateBps, "rate unchanged");
        assertEq(afterLoan.principal, before.principal, "principal unchanged");
        assertEq(afterLoan.durationDays, before.durationDays, "term unchanged");
        bool seen;
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].topics[0] != InstantTakeoverFacet.LoanSoldToSlot.selector) continue;
            (, uint256 principal, uint256 pricePaid, uint256 earned) =
                abi.decode(logs[i].data, (uint8, uint256, uint256, uint256));
            assertEq(principal, PRINCIPAL);
            assertEq(pricePaid, PRINCIPAL);
            assertGt(earned, 0, "earned interest left as a seller claim");
            seen = true;
        }
        assertTrue(seen, "sale reported");
    }

    /// @dev A loan below the slot's minimum sells at par less the interest
    ///      the slot would miss to the end of the term: the preview and the
    ///      sale agree to the unit, and the buyer's return at that price is at
    ///      least its minimum.
    function test_belowTheMinimumSellsAtTheShortfallPrice() public {
        _open(900, true);
        (bool ok, , uint256 quoted) = _preview(lender);
        assertTrue(ok, "admitted");
        uint256 rem = (uint256(_loan(loanId).startTime) + uint256(TERM) * 1 days) - vm.getBlockTimestamp();
        uint256 missed = PRINCIPAL - quoted;
        // The slot gives up 4% a year over the term left; the discount covers it.
        assertGe(missed * 365 days * 10_000, PRINCIPAL * 400 * rem, "the buyer misses nothing");
        assertLt(quoted, PRINCIPAL, "below par");

        uint256 buyerBefore = _vaultBal(lender2, mockERC20);
        uint256 paid = _sell(lender, quoted);
        assertEq(paid, quoted, "the quote is the fill");
        assertEq(buyerBefore - _vaultBal(lender2, mockERC20), quoted, "the buyer paid the price");
    }

    /// @dev The price is never above par, whatever the rates.
    function testFuzz_priceNeverAbovePar(uint128 principal, uint16 loanRate, uint16 floorRate, uint32 secs)
        public
        pure
    {
        uint256 p = LibSlotSale.price(principal, loanRate, floorRate, secs);
        assertLe(p, principal);
        if (loanRate >= floorRate) assertEq(p, principal);
    }

    /// @dev An early repayment straight after a sale below par leaves the
    ///      buyer with at least what it paid: the whole principal comes back.
    function test_earlyRepaymentNeverLeavesTheBuyerShort() public {
        _open(900, true);
        uint256 paid = _sell(lender, 0);
        uint256 before = _vaultBal(lender2, mockERC20);
        vm.prank(taker);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.prank(lender2);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertGe(_vaultBal(lender2, mockERC20) - before, paid, "at least the price back");
    }

    // ─── Refusals ───────────────────────────────────────────────────────

    /// @dev The takeover consent alone does not buy at a price.
    function test_refusedWithoutTheBuyingConsent() public {
        _open(500, false);
        vm.prank(lender2);
        InstantMarketFacet(address(diamond)).setInstantSlot(
            mockERC20, mockCollateralERC20, 0, false, false, true, true, type(uint64).max
        );
        vm.warp(vm.getBlockTimestamp() + 1 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
        vm.expectRevert(InstantTakeoverFacet.SlotNotBuying.selector);
        _sell(lender, 0);
    }

    /// @dev New slot terms clear the consent.
    function test_newSlotTermsClearTheConsent() public {
        _open(500, true);
        vm.prank(lender2);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 0, PRINCIPAL, 500, MAX_INIT_LTV_BPS,
            TERM, MIN_FILL, false, 0, true, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
        assertFalse(
            LenderCashOutFacet(address(diamond)).getBuyingSlot(lender2, mockERC20, mockCollateralERC20, 0).consent,
            "cleared"
        );
    }

    /// @dev The seller's least binds against what arrived.
    function test_sellersLeastBinds() public {
        _open(900, true);
        (, , uint256 quoted) = _preview(lender);
        vm.expectRevert(abi.encodeWithSelector(InstantTakeoverFacet.SlotSaleBelowLeast.selector, quoted, quoted + 1));
        _sell(lender, quoted + 1);
    }

    /// @dev The price must reach the seller in full: a token that charges on
    ///      the way into the seller's vault refuses the sale, although the
    ///      seller named no least of its own.
    function test_priceThatArrivesShort_refused() public {
        _open(900, true);
        (, , uint256 quoted) = _preview(lender);
        address vault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
        vm.etch(mockERC20, address(new FeeOnTransferERC20Mock("FoT", "FOT", 18)).code);
        FeeOnTransferERC20Mock(mockERC20).setFeeBps(100);
        FeeOnTransferERC20Mock(mockERC20).setChargedReceiver(vault);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.TokenDeliveryShort.selector, mockERC20, quoted, quoted - (quoted * 100) / 10_000
            )
        );
        _sell(lender, 0);
    }

    /// @dev Only the holder sells, unless it left an instruction.
    function test_refusedForAStranger() public {
        _open(500, true);
        (bool ok, , ) = _preview(makeAddr("stranger"));
        assertFalse(ok, "a stranger is refused");
    }

    // ─── The holder's instruction (#3790 K2) ───────────────────────────

    /// @dev Anyone may run the holder's AtPrice instruction, and the holder
    ///      receives EXACTLY its price whoever runs it and whatever least the
    ///      caller passes, even where the slot's own rule would have paid
    ///      more. The instruction is spent with the sale.
    function test_instructionPaysExactlyTheHoldersPriceWhoeverRunsIt() public {
        _open(500, true); // the slot's rule price is par
        _instruct(9_500);
        uint256 holderPrice = (PRINCIPAL * 9_500) / 10_000;
        (bool ok, , uint256 quoted) = _preview(makeAddr("anyone"));
        assertTrue(ok, "anyone may run it");
        assertEq(quoted, holderPrice, "the holder's price, not the slot's par");

        uint256 sellerBefore = _vaultBal(lender, mockERC20);
        uint256 buyerBefore = _vaultBal(lender2, mockERC20);
        uint256 paid = _sell(makeAddr("anyone"), 0);
        assertEq(paid, holderPrice, "exactly P");
        assertEq(_vaultBal(lender, mockERC20) - sellerBefore, holderPrice, "into the holder's vault");
        assertEq(buyerBefore - _vaultBal(lender2, mockERC20), holderPrice, "the buyer paid P, not its rule price");
        assertEq(_loan(loanId).lender, lender2, "moved");
        (LibVaipakam.SaleInstruction memory ins, bool live, ) =
            LenderCashOutFacet(address(diamond)).getSaleInstruction(loanId);
        assertEq(uint8(ins.kind), 0, "spent");
        assertFalse(live);
    }

    /// @dev A different caller and a caller-chosen least change nothing.
    function testFuzz_callerChangesNothing(address caller, uint256 least) public {
        vm.assume(caller != address(0) && caller != lender && caller != lender2 && caller != taker);
        vm.assume(caller != address(diamond));
        _open(500, true);
        _instruct(9_000);
        uint256 paid = _sell(caller, least);
        assertEq(paid, (PRINCIPAL * 9_000) / 10_000, "the holder's price");
    }

    /// @dev A slot whose own rule price is below the holder's price is
    ///      refused: a slot never pays above its rule.
    function test_refusedWhenTheSlotRulePriceIsBelowTheHoldersPrice() public {
        _open(900, true);
        (, , uint256 rulePrice) = _preview(lender);
        assertLt(rulePrice, PRINCIPAL);
        _instruct(10_000);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibSaleInstruction.SaleInstructionPriceAboveSlot.selector, PRINCIPAL, rulePrice
            )
        );
        _sell(makeAddr("anyone"), 0);
    }

    /// @dev The slot's capital is measured against the price it actually
    ///      pays: a slot funded for the holder's instructed price, but not for
    ///      its own higher rule price, buys at the instructed price; one funded
    ///      below the instructed price is refused, naming that price.
    function test_instructionCapitalCheckedAgainstTheHoldersPrice() public {
        _open(500, true); // the slot's rule price is par
        _instruct(9_000);
        uint256 holderPrice = (PRINCIPAL * 9_000) / 10_000;
        // Leave lender2 funded between the instructed price and par.
        vm.prank(lender2);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender2, mockERC20, PRINCIPAL - holderPrice, lender2, PRINCIPAL - holderPrice);
        (bool ok, , uint256 quoted) = _preview(makeAddr("anyone"));
        assertTrue(ok, "funded for the price it pays");
        assertEq(quoted, holderPrice);
        uint256 snap = vm.snapshotState();
        assertEq(_sell(makeAddr("anyone"), 0), holderPrice, "sold at the holder's price");
        vm.revertToState(snap);

        // One wei short of the instructed price: refused with that price.
        vm.prank(lender2);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender2, mockERC20, 1, lender2, 1);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibEncumbrance.LendingBalanceInsufficient.selector, lender2, mockERC20, holderPrice, holderPrice - 1
            )
        );
        _sell(makeAddr("anyone"), 0);
    }

    /// @dev Refused before its earliest time, after its end, and after the
    ///      holder clears it.
    function test_instructionWindowAndClear() public {
        _open(500, true);
        uint64 start = uint64(vm.getBlockTimestamp() + 1 hours);
        uint64 end = uint64(vm.getBlockTimestamp() + 1 days);
        vm.prank(lender);
        LenderCashOutFacet(address(diamond)).setSaleInstruction(
            loanId, LibVaipakam.SaleInstructionKind.AtPrice, 9_000, start, end
        );
        address anyone = makeAddr("anyone");
        vm.expectRevert(abi.encodeWithSelector(LibSaleInstruction.SaleInstructionNotYet.selector, loanId, start));
        _sell(anyone, 0);

        vm.warp(end + 1);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
        vm.expectRevert(abi.encodeWithSelector(LibSaleInstruction.SaleInstructionNotLive.selector, loanId));
        _sell(anyone, 0);

        _instruct(9_000);
        vm.prank(lender);
        LenderCashOutFacet(address(diamond)).clearSaleInstruction(loanId);
        vm.expectRevert(abi.encodeWithSelector(LibSaleInstruction.SaleInstructionNotLive.selector, loanId));
        _sell(anyone, 0);
    }

    /// @dev An instruction lapses when the position moves, even back to the
    ///      same holder: it is bound to the token's transfer count.
    function test_instructionLapsesOnAHolderChange() public {
        _open(500, true);
        _instruct(9_000);
        address other = makeAddr("other-holder");
        LibTestPositionNFT.move(address(diamond), tokenId, other);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
        vm.expectRevert(abi.encodeWithSelector(LibSaleInstruction.SaleInstructionNotLive.selector, loanId));
        _sell(makeAddr("anyone"), 0);

        LibTestPositionNFT.move(address(diamond), tokenId, lender);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
        (, bool live, ) = LenderCashOutFacet(address(diamond)).getSaleInstruction(loanId);
        assertFalse(live, "back with the same holder: still lapsed");
        vm.expectRevert(abi.encodeWithSelector(LibSaleInstruction.SaleInstructionNotLive.selector, loanId));
        _sell(makeAddr("anyone"), 0);
    }

    /// @dev Only the holder sets or clears it, and the terms are bounded.
    function test_instructionIsTheHoldersAlone() public {
        _open(500, true);
        uint64 end = uint64(vm.getBlockTimestamp() + 1 days);
        vm.prank(lender2);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        LenderCashOutFacet(address(diamond)).setSaleInstruction(
            loanId, LibVaipakam.SaleInstructionKind.AtPrice, 9_000, 0, end
        );
        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(LibSaleInstruction.SaleInstructionInvalid.selector, 2, 10_001, 0, end)
        );
        LenderCashOutFacet(address(diamond)).setSaleInstruction(
            loanId, LibVaipakam.SaleInstructionKind.AtPrice, 10_001, 0, end
        );
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LibSaleInstruction.SaleInstructionInvalid.selector, 2, 0, 0, end));
        LenderCashOutFacet(address(diamond)).setSaleInstruction(
            loanId, LibVaipakam.SaleInstructionKind.AtPrice, 0, 0, end
        );
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LibSaleInstruction.SaleInstructionInvalid.selector, 1, 9_000, 0, end));
        LenderCashOutFacet(address(diamond)).setSaleInstruction(
            loanId, LibVaipakam.SaleInstructionKind.FaceValue, 9_000, 0, end
        );
        uint64 nowTs = uint64(vm.getBlockTimestamp());
        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(LibSaleInstruction.SaleInstructionInvalid.selector, 2, 9_000, 0, nowTs)
        );
        LenderCashOutFacet(address(diamond)).setSaleInstruction(
            loanId, LibVaipakam.SaleInstructionKind.AtPrice, 9_000, 0, nowTs
        );
        _instruct(9_000);
        vm.prank(lender2);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        LenderCashOutFacet(address(diamond)).clearSaleInstruction(loanId);
    }

    /// @dev A holder-locked position leaves by no route: no instruction is
    ///      set under the lock, one set before it does not run, and the
    ///      holder's own sale and listing are refused too.
    function test_holderLockStopsEveryRoute() public {
        _open(500, true);
        _instruct(9_000);
        vm.prank(lender);
        LibTestPositionNFT.core(address(diamond)).lock();
        bytes memory locked = abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, lender);

        vm.expectRevert(abi.encodeWithSelector(LibSaleInstruction.SaleInstructionEndedByLock.selector, loanId));
        _sell(makeAddr("anyone"), 0);
        vm.expectRevert(locked);
        _instruct(9_000);
        vm.expectRevert(locked);
        _sell(lender, 0);
        vm.prank(lender);
        vm.expectRevert(locked);
        EarlyWithdrawalFacet(address(diamond)).createLoanSaleOffer(
            loanId, 500, true, 7 days, 0, type(uint256).max, type(uint64).max
        );
    }

    /// @dev #3339, design ruling 2026-11-21 (b) — a protected holder under
    ///      the holder lock (UnderDelay) may sell by hand only at no discount:
    ///      a slot sale below par refuses with the lock's shortfall error, and
    ///      no instruction of either kind may be set, nor one set while Free
    ///      be run.
    function test_underDelayHolder_belowParRefused_noInstruction() public {
        _open(900, true);
        (, , uint256 rulePrice) = _preview(lender);
        assertLt(rulePrice, PRINCIPAL, "the slot pays below par");
        _instruct(9_000); // set while Free
        LibTestProtection.enableWithNfts(address(diamond), lender, 2 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);

        vm.expectPartialRevert(LibProtectedAccount.LockedSaleShortfall.selector);
        _sell(lender, 0);

        bytes memory locked = abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, lender);
        bytes memory ended = abi.encodeWithSelector(LibSaleInstruction.SaleInstructionEndedByLock.selector, loanId);
        vm.expectRevert(ended);
        _sell(makeAddr("anyone"), 0);
        (, bool runnable, bytes memory reason) = LenderCashOutFacet(address(diamond)).getSaleInstruction(loanId);
        assertFalse(runnable, "ended by the lock");
        assertEq(reason, ended, "and the read says why");

        uint64 end = uint64(vm.getBlockTimestamp() + 1 days);
        vm.prank(lender);
        vm.expectRevert(locked);
        LenderCashOutFacet(address(diamond)).setSaleInstruction(
            loanId, LibVaipakam.SaleInstructionKind.AtPrice, 9_000, 0, end
        );
        vm.prank(lender);
        vm.expectRevert(locked);
        LenderCashOutFacet(address(diamond)).setSaleInstruction(
            loanId, LibVaipakam.SaleInstructionKind.FaceValue, 0, 0, end
        );
    }

    /// @dev The same UnderDelay holder's hand sale to a slot paying par goes
    ///      through, with the price in the holder's own vault.
    function test_underDelayHolder_handSaleAtParLandsInTheVault() public {
        _open(500, true);
        (, , uint256 rulePrice) = _preview(lender);
        assertEq(rulePrice, PRINCIPAL, "the slot pays par");
        LibTestProtection.enableWithNfts(address(diamond), lender, 2 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
        uint256 vaultBefore = _vaultBal(lender, mockERC20);
        uint256 walletBefore = ERC20(mockERC20).balanceOf(lender);

        uint256 paid = _sell(lender, 0);
        assertEq(paid, PRINCIPAL, "par");
        assertEq(_vaultBal(lender, mockERC20) - vaultBefore, PRINCIPAL, "into the holder's vault");
        assertEq(ERC20(mockERC20).balanceOf(lender), walletBefore, "nothing to the wallet");
        assertEq(_loan(loanId).lender, lender2, "moved");
    }

    /// @dev Design ruling 2026-11-21 (b, after the security review) — any
    ///      lock ends every instruction set before it, and lifting the lock
    ///      revives nothing; the read says so.
    function test_anyLockEndsTheInstruction() public {
        _open(500, true);
        _instruct(9_000);
        vm.prank(lender);
        LibTestPositionNFT.core(address(diamond)).lock();
        bytes memory ended = abi.encodeWithSelector(LibSaleInstruction.SaleInstructionEndedByLock.selector, loanId);
        (, bool runnable, bytes memory reason) = LenderCashOutFacet(address(diamond)).getSaleInstruction(loanId);
        assertFalse(runnable);
        assertEq(reason, ended);

        vm.prank(lender);
        LibTestPositionNFT.core(address(diamond)).requestUnlock();
        (, runnable, reason) = LenderCashOutFacet(address(diamond)).getSaleInstruction(loanId);
        assertFalse(runnable, "not revived by the lift");
        assertEq(reason, ended);
        vm.expectRevert(ended);
        _sell(makeAddr("anyone"), 0);

        // A new instruction set after the lift runs.
        _instruct(9_000);
        assertEq(_sell(makeAddr("anyone"), 0), (PRINCIPAL * 9_000) / 10_000, "exactly P");
    }

    /// @dev #3900 — pressing LOCK on the holder's protected vault raises the
    ///      vault's lock count but not the token holder-lock epoch, and with
    ///      the tokens not holder-locked the position still reads Free. The
    ///      instruction is stamped with the lock generation (both counts), so
    ///      the vault LOCK ends it all the same.
    function test_vaultLockEndsTheInstruction() public {
        _open(500, true);
        LibTestProtection.enable(address(diamond), lender, 2 days);
        _instruct(9_000);
        (, bool runnable,) = LenderCashOutFacet(address(diamond)).getSaleInstruction(loanId);
        assertTrue(runnable, "live before the lock");

        LibTestProtection.lock(address(diamond), lender, lender);
        bytes memory ended = abi.encodeWithSelector(LibSaleInstruction.SaleInstructionEndedByLock.selector, loanId);
        bytes memory reason;
        (, runnable, reason) = LenderCashOutFacet(address(diamond)).getSaleInstruction(loanId);
        assertFalse(runnable);
        assertEq(reason, ended);
        vm.expectRevert(ended);
        _sell(makeAddr("anyone"), 0);
    }

    /// @dev The end time is at most 90 days after setting.
    function test_instructionLivesAtMostNinetyDays() public {
        _open(500, true);
        uint64 tooFar = uint64(vm.getBlockTimestamp() + LibSaleInstruction.MAX_LIFETIME + 1);
        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibSaleInstruction.SaleInstructionInvalid.selector,
                uint8(LibVaipakam.SaleInstructionKind.AtPrice), uint16(9_000), uint64(0), tooFar
            )
        );
        LenderCashOutFacet(address(diamond)).setSaleInstruction(
            loanId, LibVaipakam.SaleInstructionKind.AtPrice, 9_000, 0, tooFar
        );
        vm.prank(lender);
        LenderCashOutFacet(address(diamond)).setSaleInstruction(
            loanId, LibVaipakam.SaleInstructionKind.AtPrice, 9_000, 0, tooFar - 1
        );
    }

    // ─── Sell now (the door) ────────────────────────────────────────────

    /// @dev The buying slot is a "sell now" source: the door's preview and
    ///      its fill agree, and the door names the kind for the holder.
    function test_sellNowThroughABuyingSlot() public {
        _open(900, true);
        LenderCashOutFacet.CashOptions memory o =
            LenderCashOutFacet(address(diamond)).cashOptions(tokenId, lender, 0);
        bool named;
        for (uint256 k; k < o.sourceKinds.length; ++k) {
            if (o.sourceKinds[k] == LenderCashOutFacet.SourceKind.BuyingSlot) named = true;
        }
        assertTrue(named, "buying slots offered");

        LenderCashOutFacet.CashSource[] memory srcs = new LenderCashOutFacet.CashSource[](1);
        srcs[0] = LenderCashOutFacet.CashSource(LenderCashOutFacet.SourceKind.BuyingSlot, lender2, 0, 0);
        LenderCashOutFacet.SourceOutcome[] memory pre =
            LenderCashOutFacet(address(diamond)).previewSellNow(tokenId, lender, srcs, 0);
        assertTrue(pre[0].filled, "the preview fills");
        vm.prank(lender);
        (uint256 received,) = LenderCashOutFacet(address(diamond)).sellNow(
            tokenId, srcs, pre[0].received, 0, uint64(vm.getBlockTimestamp() + 1 hours)
        );
        assertEq(received, pre[0].received, "the preview is the fill");
        assertEq(_loan(loanId).lender, lender2, "moved");
    }
    // ─── #3760 the door's refusals and events named (test gap report) ──

    function _buyingSrc(address owner_) internal pure returns (LenderCashOutFacet.CashSource memory) {
        return LenderCashOutFacet.CashSource(LenderCashOutFacet.SourceKind.BuyingSlot, owner_, 0, 0);
    }

    function test_sellNow_doorRefusals() public {
        _open(900, true);
        LenderCashOutFacet.CashSource[] memory one = new LenderCashOutFacet.CashSource[](1);
        one[0] = _buyingSrc(lender2);
        uint64 until = uint64(vm.getBlockTimestamp() + 1 hours);

        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LenderCashOutFacet.NotLenderPosition.selector, tokenId + 999));
        LenderCashOutFacet(address(diamond)).sellNow(tokenId + 999, one, 0, 0, until);

        LenderCashOutFacet.CashSource[] memory none = new LenderCashOutFacet.CashSource[](0);
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LenderCashOutFacet.SellNowSourceCount.selector, uint256(0)));
        LenderCashOutFacet(address(diamond)).sellNow(tokenId, none, 0, 0, until);
        LenderCashOutFacet.CashSource[] memory nine = new LenderCashOutFacet.CashSource[](9);
        for (uint256 i; i < 9; ++i) nine[i] = _buyingSrc(lender2);
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LenderCashOutFacet.SellNowSourceCount.selector, uint256(9)));
        LenderCashOutFacet(address(diamond)).sellNow(tokenId, nine, 0, 0, until);

        // Someone else may not sell the holder's position through the door.
        LenderCashOutFacet.SourceOutcome[] memory pre =
            LenderCashOutFacet(address(diamond)).previewSellNow(tokenId, lender2, one, 0);
        assertFalse(pre[0].filled);
        assertEq(
            keccak256(pre[0].reason),
            keccak256(
                abi.encodeWithSelector(
                    LenderCashOutFacet.SourceNeedsHolder.selector, LenderCashOutFacet.SourceKind.BuyingSlot
                )
            )
        );

        // Asking more than any source pays: every fill unwinds, nothing sold.
        uint256 least = PRINCIPAL * 10;
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LenderCashOutFacet.SellNowBelowLeast.selector, uint256(0), least));
        LenderCashOutFacet(address(diamond)).sellNow(tokenId, one, least, 0, until);
    }

    /// @dev The preview's simulated fill always reverts with what it moved.
    function test_sellNow_simulatedFillCarriesTheAmount() public {
        _open(900, true);
        SimulateProbeFacet probe = new SimulateProbeFacet();
        bytes4[] memory sel = new bytes4[](1);
        sel[0] = probe.probeSimulate.selector;
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(probe), action: IDiamondCut.FacetCutAction.Add, functionSelectors: sel
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
        bytes memory ret = SimulateProbeFacet(address(diamond)).probeSimulate(loanId, lender, _buyingSrc(lender2));
        assertEq(ret.length, 36, "one word carried");
        assertEq(bytes4(ret), LenderCashOutFacet.SellNowSimulated.selector, "the simulated fill");
        LenderCashOutFacet.CashSource[] memory one = new LenderCashOutFacet.CashSource[](1);
        one[0] = _buyingSrc(lender2);
        LenderCashOutFacet.SourceOutcome[] memory pre =
            LenderCashOutFacet(address(diamond)).previewSellNow(tokenId, lender, one, 0);
        uint256 carried;
        assembly ("memory-safe") {
            carried := mload(add(ret, 36))
        }
        assertEq(carried, pre[0].received, "it carries what the preview reports");
    }

    function test_sellNow_skipThenFillEvents() public {
        _open(900, true);
        LenderCashOutFacet.CashSource[] memory two = new LenderCashOutFacet.CashSource[](2);
        two[0] = _buyingSrc(makeAddr("noBuyingSlot"));
        two[1] = _buyingSrc(lender2);
        vm.recordLogs();
        vm.prank(lender);
        (uint256 received,) =
            LenderCashOutFacet(address(diamond)).sellNow(tokenId, two, 0, 0, uint64(vm.getBlockTimestamp() + 1 hours));
        assertGt(received, 0);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 skipped;
        uint256 filled;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == LenderCashOutFacet.SellNowSourceSkipped.selector) ++skipped;
            if (logs[i].topics[0] == LenderCashOutFacet.SellNowFilled.selector) {
                ++filled;
                (LenderCashOutFacet.SourceKind kind, uint256 index, uint256 got,) =
                    abi.decode(logs[i].data, (LenderCashOutFacet.SourceKind, uint256, uint256, uint256));
                assertEq(uint8(kind), uint8(LenderCashOutFacet.SourceKind.BuyingSlot));
                assertEq(index, 1, "the second source took it");
                assertEq(got, received);
            }
        }
        assertEq(skipped, 1, "the first source is reported skipped");
        assertEq(filled, 1, "the sale is reported");
    }

    // ─── What the indexer reads, and the refusals no route showed ──────

    /// @dev Giving and withdrawing the buying consent each say so, with the
    ///      slot and the consent as set.
    function test_buyingSlotConsent_isAnnounced() public {
        _slot(lender2, 500, PRINCIPAL, true);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LenderCashOutFacet.BuyingSlotSet(lender2, mockERC20, mockCollateralERC20, 0, true);
        _buys(lender2, true);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LenderCashOutFacet.BuyingSlotSet(lender2, mockERC20, mockCollateralERC20, 0, false);
        _buys(lender2, false);
        assertFalse(
            LenderCashOutFacet(address(diamond)).getBuyingSlot(lender2, mockERC20, mockCollateralERC20, 0).consent,
            "withdrawn"
        );
    }

    /// @dev Setting and clearing a sale instruction each say so, naming the
    ///      loan, the holder and the terms as set.
    function test_saleInstruction_setAndClear_areAnnounced() public {
        _open(500, true);
        uint64 start = uint64(vm.getBlockTimestamp() + 1 hours);
        uint64 end = uint64(vm.getBlockTimestamp() + 1 days);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit LenderCashOutFacet.SaleInstructionSet(
            loanId, lender, LibVaipakam.SaleInstructionKind.AtPrice, 9_000, start, end
        );
        vm.prank(lender);
        LenderCashOutFacet(address(diamond)).setSaleInstruction(
            loanId, LibVaipakam.SaleInstructionKind.AtPrice, 9_000, start, end
        );
        vm.expectEmit(true, true, false, true, address(diamond));
        emit LenderCashOutFacet.SaleInstructionCleared(loanId, lender);
        vm.prank(lender);
        LenderCashOutFacet(address(diamond)).clearSaleInstruction(loanId);
    }

    /// @dev A position sells whole: asking the door for any other amount than
    ///      the whole principal refuses both sale choices by name, with the
    ///      amount asked and the principal; 0 and the whole principal do not.
    function test_cashOptions_partSaleRefusedOnBothSaleChoices() public {
        _open(500, true);
        uint256 part = PRINCIPAL / 2;
        LenderCashOutFacet.CashOptions memory o =
            LenderCashOutFacet(address(diamond)).cashOptions(tokenId, lender, part);
        bytes memory sellsWhole =
            abi.encodeWithSelector(LenderCashOutFacet.PositionSellsWhole.selector, part, PRINCIPAL);
        assertFalse(o.sellNow.open, "sell now refused for a part");
        assertFalse(o.sellAtMyPrice.open, "listing refused for a part");
        assertTrue(_names(o.sellNow.refusals, sellsWhole), "sell now names the rule");
        assertTrue(_names(o.sellAtMyPrice.refusals, sellsWhole), "listing names the rule");

        o = LenderCashOutFacet(address(diamond)).cashOptions(tokenId, lender, PRINCIPAL);
        assertFalse(_names(o.sellNow.refusals, sellsWhole), "the whole principal is no part");
        o = LenderCashOutFacet(address(diamond)).cashOptions(tokenId, lender, 0);
        assertFalse(_names(o.sellNow.refusals, sellsWhole), "0 means all of it");
    }

    /// @dev A loan outside the slot-sale shape (here: interest for the full
    ///      term) is refused by name at the position read, in the preview and
    ///      in the sale itself, before any slot is consulted.
    function test_slotSale_refusesALoanOutsideItsShape() public {
        _open(500, true);
        LibVaipakam.Loan memory l = _loan(loanId);
        l.useFullTermInterest = true;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        bytes memory refused =
            abi.encodeWithSelector(InstantTakeoverFacet.SlotSaleLoanNotEligible.selector, loanId);
        assertEq(InstantTakeoverFacet(address(diamond)).slotSalePositionRefusal(loanId), refused, "the read");
        (bool ok, bytes memory refusal,) = _preview(lender);
        assertFalse(ok, "the preview refuses");
        assertEq(refusal, refused, "by the same error");
        vm.expectRevert(refused);
        _sell(lender, 0);
    }

    /// @dev The holder's lock count rises on every lock, also of a holder
    ///      already locked, and not on the lift: an instruction stamped with it ends at the next
    ///      lock and stays ended after the lift.
    function test_lockEpoch_risesOnEveryLock() public {
        _open(500, true);
        uint256 e0 = LibTestPositionNFT.core(address(diamond)).lockEpochOf(lender);
        vm.prank(lender);
        LibTestPositionNFT.core(address(diamond)).lock();
        assertEq(LibTestPositionNFT.core(address(diamond)).lockEpochOf(lender), e0 + 1, "one lock, one step");
        vm.prank(lender);
        LibTestPositionNFT.core(address(diamond)).lock();
        assertEq(LibTestPositionNFT.core(address(diamond)).lockEpochOf(lender), e0 + 2, "locking again is a lock");
        vm.prank(lender);
        LibTestPositionNFT.core(address(diamond)).requestUnlock();
        assertEq(LibTestPositionNFT.core(address(diamond)).lockEpochOf(lender), e0 + 2, "the lift adds none");
        vm.prank(lender);
        LibTestPositionNFT.core(address(diamond)).lock();
        assertEq(LibTestPositionNFT.core(address(diamond)).lockEpochOf(lender), e0 + 3, "the next lock steps");
        assertEq(LibTestPositionNFT.core(address(diamond)).lockEpochOf(makeAddr("never-locked")), 0, "none");
    }

    function _names(SaleExitVerdictFacet.SaleRefusal[] memory rs, bytes memory reason) internal pure returns (bool) {
        for (uint256 i; i < rs.length; ++i) {
            if (keccak256(rs[i].reason) == keccak256(reason)) return true;
        }
        return false;
    }
}
