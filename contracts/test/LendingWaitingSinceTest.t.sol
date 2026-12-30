// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {InstantMarketBase} from "./InstantMarketTest.t.sol";
import {InstantMarketFacet} from "../src/facets/InstantMarketFacet.sol";
import {InstantFillFacet} from "../src/facets/InstantFillFacet.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {LibLendingBalance} from "../src/libraries/LibLendingBalance.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {Vm} from "forge-std/Vm.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title  LendingWaitingSinceTest
 * @notice #4163 step 1 — how long a lender's lending balance has waited to
 *         lend: money that arrives moves the time forward in proportion
 *         (rounded up), a draw or a withdrawal leaves it as it is, and every
 *         slot fill states the later of it and the slot's terms time.
 */
contract LendingWaitingSinceTest is InstantMarketBase {
    function _approveAll(address who) internal {
        vm.prank(who);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
    }

    function _add(address who, uint256 amount) internal {
        vm.prank(who);
        LibTestOfferPost.addLendingBalance(address(diamond), mockERC20, amount);
    }

    function _since(address who) internal view returns (uint64) {
        return LendingBalanceFacet(address(diamond)).getLendingWaitingSince(who, mockERC20);
    }

    /// @dev The fill event's waiting-since for `loanId`, read from the logs.
    function _fillWaiting(Vm.Log[] memory logs, address who) internal pure returns (uint64 w, uint256 n) {
        bytes32 topic = LibLendingBalance.SlotFillWaitingSince.selector;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == topic && address(uint160(uint256(logs[i].topics[2]))) == who) {
                (,,, w) = abi.decode(logs[i].data, (address, address, uint8, uint64));
                ++n;
            }
        }
    }

    function test_neverFunded_readsZero() public view {
        assertEq(_since(lender), 0);
    }

    /// @dev First money: now. Later money: the amount-weighted average of the
    ///      arrival times, rounded up; the event states it.
    function test_arrival_movesForwardInProportion() public {
        _approveAll(lender);
        uint256 t0 = vm.getBlockTimestamp();
        _add(lender, 100 ether);
        assertEq(_since(lender), t0, "first money waits from now");

        vm.warp(t0 + 100);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit LibLendingBalance.LendingBalanceWaitingSince(lender, mockERC20, 300 ether, 400 ether, uint64(t0 + 75));
        _add(lender, 300 ether);
        assertEq(_since(lender), t0 + 75, "weighted by amount");

        // Rounded up: (400·(t0+75) + 1·(t0+175)) / 401 has a remainder.
        vm.warp(t0 + 175);
        _add(lender, 1);
        assertEq(_since(lender), t0 + 76, "rounded up, never earlier than the exact average");
    }

    /// @dev A withdrawal leaves the time; money after an empty balance starts
    ///      again from now.
    function test_withdraw_leavesIt_emptyRestarts() public {
        _approveAll(lender);
        uint256 t0 = vm.getBlockTimestamp();
        _add(lender, 100 ether);
        vm.warp(t0 + 50);
        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, 40 ether, lender, 40 ether);
        assertEq(_since(lender), t0, "a withdrawal does not move it");

        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, 60 ether, lender, 60 ether);
        vm.warp(t0 + 500);
        _add(lender, 10 ether);
        assertEq(_since(lender), t0 + 500, "an empty balance starts again from now");
    }

    /// @dev A part fill draws the balance and leaves the remaining money's
    ///      place; the fill event states the balance's time when it is later
    ///      than the slot's terms.
    function test_partFill_keepsPlace_andStatesIt() public {
        _slot(lender, 500, 1000 ether, true); // terms and money at the same moment
        uint64 w0 = _since(lender);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        _approveAll(lender);
        _add(lender, 1000 ether); // later money moves it forward by half
        uint64 w1 = _since(lender);
        assertEq(w1, w0 + 30 minutes, "moved forward by half the gap");
        _age();
        uint64 viewed = _slotSince(lender);

        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(lender);
        vm.recordLogs();
        _borrow(_req(500 ether, 1000 ether, 700, 500 ether), srcs);
        (uint64 stated, uint256 n) = _fillWaiting(vm.getRecordedLogs(), lender);
        assertEq(n, 1, "one fill, one statement");
        assertEq(stated, w1, "the balance's time, later than the terms'");
        assertEq(viewed, stated, "the slot view states what the fill states");
        assertEq(_since(lender), w1, "the draw leaves the remaining money's place");
    }

    /// @dev Re-set terms count from the later time: the fill states the
    ///      slot's terms time when the money waited longer.
    function test_resetTerms_countFromTheLaterTime() public {
        _slot(lender, 500, 1000 ether, true);
        uint64 w = _since(lender);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 0, 1000 ether, 450, MAX_INIT_LTV_BPS,
            TERM, MIN_FILL, false, 0, true, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
        uint64 termsAt = uint64(vm.getBlockTimestamp());
        vm.prank(lender);
        InstantMarketFacet(address(diamond)).setInstantSlot(
            mockERC20, mockCollateralERC20, 0, true, true, true, true, type(uint64).max
        );
        _age();
        assertEq(_slotSince(lender), termsAt, "the slot view: the later of the two");

        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(lender);
        vm.recordLogs();
        _borrow(_req(500 ether, 1000 ether, 700, 500 ether), srcs);
        (uint64 stated,) = _fillWaiting(vm.getRecordedLogs(), lender);
        assertGt(termsAt, w, "terms re-set after the money arrived");
        assertEq(stated, termsAt, "the later of the two");
        assertEq(_since(lender), w, "the balance's own time is unchanged");
    }

    function _slotSince(address who) internal view returns (uint64) {
        return LendingBalanceFacet(address(diamond)).getSlotWaitingSince(who, mockERC20, mockCollateralERC20, 0);
    }
}
