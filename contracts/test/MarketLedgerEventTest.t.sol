// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {MarketLedgerBase} from "./MarketLedgerTest.t.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {MarketLedgerFacet} from "../src/facets/MarketLedgerFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibGraceSchedule} from "../src/libraries/LibGraceSchedule.sol";
import {defaultAdapterCalls} from "./helpers/AdapterCallHelpers.sol";
import {defaultQuote} from "./helpers/ForcedSaleQuote.sol";

/**
 * @title  MarketLedgerEventTest
 * @notice The two ledger events (#3811). `SlotLedgerSet` follows every step
 *         that writes an Auto-lend slot's live principal or terms, in the same
 *         transaction, with the stored live principal, the loan that moved (or
 *         0) and the slot's key. `LendingBalanceSet` follows every step that
 *         reconciles a lender's share of Available, with the stored lending
 *         balance and open room. Covered steps: set, fund, fill, partial
 *         repayment, full repayment, claim, withdraw, roll and a time-based
 *         default. The events add no figure and move no funds: the figures
 *         they state are read back from `getSlotLedger` / `getLenderLedger`.
 */
contract MarketLedgerEventTest is MarketLedgerBase {
    bytes32 internal constant TOPIC = keccak256("SlotLedgerSet(address,address,address,uint8,uint256,uint256)");
    bytes32 internal constant BALANCE_TOPIC = keccak256("LendingBalanceSet(address,address,uint256,uint256)");

    struct Seen {
        uint256 count;
        uint8 slot;
        uint256 loanId;
        uint256 live;
        uint256 balanceCount;
        uint256 balance;
        uint256 openRoom;
    }

    /// @dev The last `SlotLedgerSet` for the test slot and the last
    ///      `LendingBalanceSet` for the lender among the recorded logs, and how
    ///      many of each there were. Only the Diamond's logs count.
    function _last() internal returns (Seen memory s) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 who = bytes32(uint256(uint160(lender)));
        bytes32 asset = bytes32(uint256(uint160(mockERC20)));
        for (uint256 i; i < logs.length; ++i) {
            Vm.Log memory l = logs[i];
            if (l.emitter != address(diamond) || l.topics.length < 3) continue;
            if (l.topics[1] != who || l.topics[2] != asset) continue;
            if (l.topics[0] == TOPIC && l.topics.length == 4) {
                if (l.topics[3] != bytes32(uint256(uint160(mockCollateralERC20)))) continue;
                s.count++;
                (s.slot, s.loanId, s.live) = abi.decode(l.data, (uint8, uint256, uint256));
            } else if (l.topics[0] == BALANCE_TOPIC && l.topics.length == 3) {
                s.balanceCount++;
                (s.balance, s.openRoom) = abi.decode(l.data, (uint256, uint256));
            }
        }
    }

    function _assertBalance(Seen memory s, string memory step) internal view {
        assertGt(s.balanceCount, 0, string.concat(step, ": LendingBalanceSet emitted"));
        (uint256 balance, uint256 openRoom, , ) =
            MarketLedgerFacet(address(diamond)).getLenderLedger(lender, mockERC20);
        assertEq(s.balance, balance, string.concat(step, ": balance == stored"));
        assertEq(s.openRoom, openRoom, string.concat(step, ": open room == stored"));
    }

    /// @dev The step emitted both events, the slot event's last one states
    ///      the stored live principal and names `loanId`, and the balance
    ///      event's last one states the stored balance and open room.
    function _assertStated(uint256 loanId, string memory step) internal {
        Seen memory s = _last();
        assertGt(s.count, 0, string.concat(step, ": SlotLedgerSet emitted"));
        (, , uint256 live) =
            MarketLedgerFacet(address(diamond)).getSlotLedger(lender, mockERC20, mockCollateralERC20, 0);
        assertEq(s.slot, 0, string.concat(step, ": slot"));
        assertEq(s.loanId, loanId, string.concat(step, ": loan id"));
        assertEq(s.live, live, string.concat(step, ": live == stored"));
        _assertBalance(s, step);
    }

    /// @dev A balance-only step: `LendingBalanceSet` states the stored figures
    ///      and no slot event is emitted.
    function _assertBalanceOnly(string memory step) internal {
        Seen memory s = _last();
        assertEq(s.count, 0, string.concat(step, ": no slot moved"));
        _assertBalance(s, step);
    }

    function test_setFundFillRepayClaimWithdraw() public {
        vm.recordLogs();
        _set(mockCollateralERC20, 0, 1500 ether, true);
        _assertStated(0, "set");

        vm.recordLogs();
        _fund(2000 ether);
        _assertBalanceOnly("fund");

        address b = _newBorrower("ev-b");
        uint256 cp = _postBorrower(b, true);
        vm.recordLogs();
        uint256 loanId = _fill(cp);
        _assertStated(loanId, "fill");
        (, , uint256 live) =
            MarketLedgerFacet(address(diamond)).getSlotLedger(lender, mockERC20, mockCollateralERC20, 0);
        assertEq(live, PRINCIPAL, "fill: the loan's principal is live");
        assertEq(
            LendingBalanceFacet(address(diamond)).getLendingBalance(lender, mockERC20),
            1000 ether,
            "fill: the fill drew the balance"
        );

        vm.warp(block.timestamp + 1 days);
        vm.recordLogs();
        vm.prank(b);
        RepayFacet(address(diamond)).repayPartial(loanId, 400 ether);
        _assertStated(loanId, "partial repay");

        vm.recordLogs();
        vm.prank(b);
        RepayFacet(address(diamond)).repayLoan(loanId);
        _assertStated(loanId, "full repay");

        vm.recordLogs();
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        Seen memory c = _last();
        if (c.count != 0) assertEq(c.loanId, loanId, "claim: names its loan");
        if (c.balanceCount != 0) _assertBalance(c, "claim");

        vm.recordLogs();
        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, 300 ether, lender, 300 ether);
        _assertBalanceOnly("withdraw");
    }

    function test_rollStatesTheReturnedBalance() public {
        _set(mockCollateralERC20, 0, 5000 ether, false);
        _fund(PRINCIPAL);
        address b = _newBorrower("ev-r");
        uint256 loanId = _fill(_postBorrower(b, false));
        vm.recordLogs();
        vm.prank(b);
        RepayFacet(address(diamond)).repayLoan(loanId);
        _assertStated(loanId, "repay");
        vm.recordLogs();
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
        _assertStated(loanId, "roll");
    }

    function test_defaultStatesTheLoanLeavingLive() public {
        _set(mockCollateralERC20, 0, 5000 ether, false);
        _fund(2000 ether);
        uint256 loanId = _fill(_postBorrower(_newBorrower("ev-d"), false));
        vm.warp(block.timestamp + uint256(MAX_DURATION) * 1 days + LibGraceSchedule.period(MAX_DURATION, 0) + 1);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidity.selector, mockCollateralERC20),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.liquidityAnswer.selector, mockCollateralERC20),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid, address(0))
        );
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.recordLogs();
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        vm.clearMockedCalls();
        _assertStated(loanId, "default");
        Seen memory s;
        (, , s.live) =
            MarketLedgerFacet(address(diamond)).getSlotLedger(lender, mockERC20, mockCollateralERC20, 0);
        assertEq(s.live, 0, "a defaulted loan is not outstanding");
    }
}
