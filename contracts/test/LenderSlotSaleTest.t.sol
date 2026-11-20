// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {InstantMarketBase} from "./InstantMarketTest.t.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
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
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LibTestCalmPair} from "./helpers/LibTestCalmPair.sol";

/**
 * @title  LenderSlotSaleTest
 * @notice #3667 Part B (SecondaryDebtMarketDesign §5, tests §11.2, §11.3,
 *         §11.7) — a lender sells a loan to an Auto-lend slot that buys
 *         existing loans, at the slot's price, never above par.
 */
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
        LenderIntentFacet(address(diamond)).fundLenderIntent(mockERC20, mockCollateralERC20, 0, PRINCIPAL);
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
        LenderCashOutFacet(address(diamond)).setBuyingSlot(mockERC20, mockCollateralERC20, 0, consent);
    }

    function _sell(address caller, uint256 least) internal returns (uint256) {
        vm.prank(caller);
        return InstantTakeoverFacet(address(diamond)).sellToSlot(
            loanId, lender2, 0, least, uint64(vm.getBlockTimestamp() + 1 hours)
        );
    }

    function _preview(address caller) internal view returns (bool ok, bytes memory refusal, uint256 price) {
        return InstantTakeoverFacet(address(diamond)).previewSellToSlot(loanId, caller, lender2, 0);
    }

    function _keeper() internal returns (address keeper) {
        keeper = makeAddr("slot-sale-keeper");
        vm.prank(lender);
        ProfileFacet(address(diamond)).setKeeperAccess(true);
        vm.prank(lender);
        ProfileFacet(address(diamond)).approveKeeper(keeper, LibVaipakam.KEEPER_ACTION_INIT_EARLY_WITHDRAW);
        vm.prank(lender);
        ProfileFacet(address(diamond)).setLoanKeeperEnabled(loanId, keeper, true);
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

    /// @dev Only the holder (or its mandated keeper) sells.
    function test_refusedForAStranger() public {
        _open(500, true);
        (bool ok, , ) = _preview(makeAddr("stranger"));
        assertFalse(ok, "a stranger is refused");
    }

    // ─── The keeper and the holder's floor (§11.7) ─────────────────────

    /// @dev A keeper under the mandate cannot sell without the holder's floor,
    ///      nor below it; at or above it the sale goes ahead and uses it up.
    function test_keeperSellsOnlyAtOrAboveTheHoldersFloor() public {
        _open(900, true);
        address keeper = _keeper();
        (, , uint256 price) = _preview(lender);
        vm.expectRevert(
            abi.encodeWithSelector(
                InstantTakeoverFacet.SlotSaleKeeperFloor.selector, loanId, price, type(uint256).max
            )
        );
        _sell(keeper, 0);

        uint64 until = uint64(vm.getBlockTimestamp() + 1 days);
        vm.prank(lender);
        LenderCashOutFacet(address(diamond)).setSlotSaleFloor(loanId, 10_000, until);
        vm.expectRevert(
            abi.encodeWithSelector(InstantTakeoverFacet.SlotSaleKeeperFloor.selector, loanId, price, PRINCIPAL)
        );
        _sell(keeper, 0);

        vm.prank(lender);
        LenderCashOutFacet(address(diamond)).setSlotSaleFloor(loanId, 9_900, until);
        uint256 paid = _sell(keeper, 0);
        assertEq(paid, price, "sold at the slot's price");
        assertEq(_loan(loanId).lender, lender2, "moved");
        assertEq(LenderCashOutFacet(address(diamond)).getSlotSaleFloor(loanId).floorBps, 0, "used up");
    }

    /// @dev Only the holder sets the floor, and a floor lapses with the holder.
    function test_floorIsTheHoldersAlone() public {
        _open(500, true);
        vm.expectRevert(abi.encodeWithSelector(LenderCashOutFacet.SlotSaleFloorNotHolder.selector, lender2));
        vm.prank(lender2);
        LenderCashOutFacet(address(diamond)).setSlotSaleFloor(loanId, 9_000, uint64(vm.getBlockTimestamp() + 1));
        vm.expectRevert(abi.encodeWithSelector(LenderCashOutFacet.SlotSaleFloorInvalid.selector, 10_001, 0));
        vm.prank(lender);
        LenderCashOutFacet(address(diamond)).setSlotSaleFloor(loanId, 10_001, 0);
        vm.prank(lender);
        LenderCashOutFacet(address(diamond)).setSlotSaleFloor(loanId, 9_000, uint64(vm.getBlockTimestamp() + 1 days));
        assertEq(
            InstantTakeoverFacet(address(diamond)).keeperSlotSaleFloor(loanId, lender), 900 ether, "the holder's floor"
        );
        assertEq(
            InstantTakeoverFacet(address(diamond)).keeperSlotSaleFloor(loanId, lender2),
            type(uint256).max,
            "nothing for another holder"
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

    /// @dev A mandated keeper with the holder's floor may name a buying slot.
    function test_cashOptionsOffersABuyingSlotToAKeeperWithAFloor() public {
        _open(900, true);
        address keeper = _keeper();
        vm.prank(owner);
        InstantMarketFacet(address(diamond)).setInstantMarketEnabled(false);
        LenderCashOutFacet.CashOptions memory o =
            LenderCashOutFacet(address(diamond)).cashOptions(tokenId, keeper, 0);
        assertFalse(o.sellNow.open, "no floor, no takeover: closed");
        vm.prank(lender);
        LenderCashOutFacet(address(diamond)).setSlotSaleFloor(loanId, 9_000, uint64(vm.getBlockTimestamp() + 1 days));
        o = LenderCashOutFacet(address(diamond)).cashOptions(tokenId, keeper, 0);
        assertTrue(o.sellNow.open, "a floor opens it");
        assertEq(o.sourceKinds.length, 1);
        assertEq(uint8(o.sourceKinds[0]), uint8(LenderCashOutFacet.SourceKind.BuyingSlot));
    }
}
