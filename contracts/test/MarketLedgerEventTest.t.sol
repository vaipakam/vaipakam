// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {MarketLedgerBase} from "./MarketLedgerTest.t.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {MarketLedgerFacet} from "../src/facets/MarketLedgerFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {defaultAdapterCalls} from "./helpers/AdapterCallHelpers.sol";
import {defaultQuote} from "./helpers/ForcedSaleQuote.sol";

/**
 * @title  MarketLedgerEventTest
 * @notice `MarketLedgerFacet.SlotLedgerSet`: every step that writes an
 *         Auto-lend slot's reserved capital or live principal is followed, in
 *         the same transaction, by the event carrying the stored figures, the
 *         loan that moved (or 0) and the slot's key. Covered steps: set, fund,
 *         fill, partial repayment, full repayment, claim, withdraw, roll and a
 *         time-based default. The event adds no figure and moves no funds: the
 *         figures it states are read back from `getSlotLedger`.
 */
contract MarketLedgerEventTest is MarketLedgerBase {
    bytes32 internal constant TOPIC =
        keccak256("SlotLedgerSet(address,address,address,uint8,uint256,uint256,uint256)");

    struct Seen {
        uint256 count;
        uint8 slot;
        uint256 loanId;
        uint256 live;
        uint256 capital;
    }

    /// @dev The last `SlotLedgerSet` for the test slot among the recorded
    ///      logs, and how many there were. Only the Diamond's logs count.
    function _last() internal returns (Seen memory s) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            Vm.Log memory l = logs[i];
            if (l.emitter != address(diamond) || l.topics.length != 4 || l.topics[0] != TOPIC) continue;
            if (
                l.topics[1] != bytes32(uint256(uint160(lender)))
                    || l.topics[2] != bytes32(uint256(uint160(mockERC20)))
                    || l.topics[3] != bytes32(uint256(uint160(mockCollateralERC20)))
            ) continue;
            s.count++;
            (s.slot, s.loanId, s.live, s.capital) = abi.decode(l.data, (uint8, uint256, uint256, uint256));
        }
    }

    /// @dev The step emitted the event at least once, and its last one states
    ///      the stored live principal and reserved capital and names `loanId`.
    function _assertStated(uint256 loanId, string memory step) internal {
        Seen memory s = _last();
        assertGt(s.count, 0, string.concat(step, ": SlotLedgerSet emitted"));
        (, , uint256 live, uint256 capital) =
            MarketLedgerFacet(address(diamond)).getSlotLedger(lender, mockERC20, mockCollateralERC20, 0);
        assertEq(s.slot, 0, string.concat(step, ": slot"));
        assertEq(s.loanId, loanId, string.concat(step, ": loan id"));
        assertEq(s.live, live, string.concat(step, ": live == stored"));
        assertEq(s.capital, capital, string.concat(step, ": capital == stored"));
    }

    function test_setFundFillRepayClaimWithdraw() public {
        vm.recordLogs();
        _set(mockCollateralERC20, 0, 1500 ether, true);
        _assertStated(0, "set");

        vm.recordLogs();
        _fund(2000 ether);
        _assertStated(0, "fund");

        address b = _newBorrower("ev-b");
        uint256 cp = _postBorrower(b, true);
        vm.recordLogs();
        uint256 loanId = _fill(cp);
        _assertStated(loanId, "fill");
        (, , uint256 live, uint256 capital) =
            MarketLedgerFacet(address(diamond)).getSlotLedger(lender, mockERC20, mockCollateralERC20, 0);
        assertEq(live, PRINCIPAL, "fill: the loan's principal is live");
        assertEq(capital, 1000 ether, "fill: the capital it drew left the slot");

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
        _assertStated(loanId, "claim");

        vm.recordLogs();
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).withdrawLenderIntentCapital(
            lender, mockERC20, mockCollateralERC20, 0, 300 ether
        );
        _assertStated(0, "withdraw");
    }

    function test_rollStatesTheReLienedCapital() public {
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
        vm.warp(block.timestamp + uint256(MAX_DURATION) * 1 days + LibVaipakam.gracePeriod(MAX_DURATION) + 1);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidity.selector, mockCollateralERC20),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid)
        );
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.recordLogs();
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        vm.clearMockedCalls();
        _assertStated(loanId, "default");
        Seen memory s;
        (, , s.live, ) =
            MarketLedgerFacet(address(diamond)).getSlotLedger(lender, mockERC20, mockCollateralERC20, 0);
        assertEq(s.live, 0, "a defaulted loan is not outstanding");
    }
}
