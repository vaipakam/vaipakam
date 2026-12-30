// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LenderExitBase} from "../LenderExitTableTest.t.sol";
import {MarketLedgerFacet} from "../../src/facets/MarketLedgerFacet.sol";
import {RepayFacet} from "../../src/facets/RepayFacet.sol";
import {ClaimFacet} from "../../src/facets/ClaimFacet.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";

/**
 * @title  SlotLivePrincipalInvariant
 * @notice A slot's live principal always equals the outstanding principal of
 *         the open loans it holds, whatever order loans are opened, repaid in
 *         part or in full, and handed on through every lender exit.
 * @dev    The actions are this contract's own `act*` functions. A step the
 *         platform refuses (a term that no longer fits, no room) is counted as
 *         refused and changes nothing; {test_everyActionRuns} holds that each
 *         action does run.
 */
contract SlotLivePrincipalInvariant is LenderExitBase {
    uint256 internal constant EXPOSURE = 100_000 ether;
    uint256 internal constant MAX_LOANS = 12;

    uint256[] internal loans;
    uint256[EXITS] internal exitsRun;
    uint256 internal opened;
    uint256 internal partRepaid;
    uint256 internal closed;

    function setUp() public override {
        super.setUp();
        _slots(EXPOSURE);
        bytes4[] memory acts = new bytes4[](5);
        acts[0] = this.actOpen.selector;
        acts[1] = this.actRepayPart.selector;
        acts[2] = this.actRepayWhole.selector;
        acts[3] = this.actExit.selector;
        acts[4] = this.actDays.selector;
        targetContract(address(this));
        targetSelector(FuzzSelector({addr: address(this), selectors: acts}));
    }

    // ─── Actions ─────────────────────────────────────────────────────────

    function actOpen(uint256 who, uint256 amount) external {
        if (loans.length == MAX_LOANS) return;
        amount = bound(amount, MIN_FILL, 10 * PRINCIPAL);
        try this.openLoan(who % 2 == 0 ? lender : lender2, amount) returns (uint256 id) {
            loans.push(id);
            ++opened;
        } catch {}
    }

    function openLoan(address from, uint256 amount) external returns (uint256) {
        require(msg.sender == address(this), "test only");
        return _lend(from, amount);
    }

    function actRepayPart(uint256 which, uint256 share) external {
        (uint256 id, LibVaipakam.Loan memory l) = _pick(which);
        if (id == 0) return;
        share = bound(share, 1, 90);
        vm.prank(taker);
        try RepayFacet(address(diamond)).repayPartial(id, l.principal * share / 100) {
            ++partRepaid;
        } catch {}
    }

    function actRepayWhole(uint256 which) external {
        (uint256 id,) = _pick(which);
        if (id == 0) return;
        vm.prank(taker);
        try RepayFacet(address(diamond)).repayLoan(id) {
            ++closed;
        } catch {}
    }

    /// @dev The holder leaves by one of the exits: to a buyer, or to the slot
    ///      of the other lender. Money held for the position is claimed first
    ///      half of the time.
    function actExit(uint256 which, uint256 exit, bool claimFirst) external {
        (uint256 id, LibVaipakam.Loan memory l) = _pick(which);
        if (id == 0) return;
        if (claimFirst) {
            vm.prank(l.lender);
            try ClaimFacet(address(diamond)).claimHeldForLender(id) {} catch {}
        }
        exit = exit % EXITS;
        try this.leave(Exit(exit), id, l.lender, l.lender == lender2 ? lender : lender2) {
            ++exitsRun[exit];
        } catch {}
    }

    function leave(Exit e, uint256 id, address seller, address to) external {
        require(msg.sender == address(this), "test only");
        uint256 offerId = _prepare(e, id, seller);
        this.runExit(e, id, seller, to, offerId);
    }

    function actDays(uint256 n) external {
        _days(bound(n, 1, 4));
    }

    function _pick(uint256 which) private view returns (uint256 id, LibVaipakam.Loan memory l) {
        if (loans.length == 0) return (0, l);
        id = loans[which % loans.length];
        l = _loan(id);
        if (l.status != LibVaipakam.LoanStatus.Active) id = 0;
    }

    // ─── The rule ────────────────────────────────────────────────────────

    function invariant_liveIsWhatTheSlotHolds() public view {
        _assertLive();
    }

    function _assertLive() private view {
        uint256 first = _outstanding(lender);
        uint256 second = _outstanding(lender2);
        assertEq(_live(lender), first, "the first lender's slot");
        assertEq(_live(lender2), second, "the second lender's slot");
        (, uint256 fromSlots,) = MarketLedgerFacet(address(diamond)).getPairLedger(mockERC20, mockCollateralERC20);
        assertEq(fromSlots, first + second, "lent from slots is their sum");
    }

    /// @dev What `who`'s slot holds, counted loan by loan.
    function _outstanding(address who) private view returns (uint256 sum) {
        for (uint256 i; i < loans.length; ++i) {
            LibVaipakam.Loan memory l = _loan(loans[i]);
            bool open =
                l.status == LibVaipakam.LoanStatus.Active || l.status == LibVaipakam.LoanStatus.FallbackPending;
            if (!open || l.lender != who) continue;
            if (MarketLedgerFacet(address(diamond)).getLoanLentRecord(loans[i]).fromSlot) sum += l.principal;
        }
    }

    /// @dev The run above proves nothing about an action that never succeeds,
    ///      so each one is run once here and must.
    function test_everyActionRuns() public {
        for (uint256 i; i < EXITS; ++i) {
            this.actOpen(0, 2 * PRINCIPAL);
        }
        assertEq(opened, EXITS, "opened");
        this.actDays(3);
        this.actRepayPart(0, 30);
        assertEq(partRepaid, 1, "repaid in part");
        _assertLive();
        for (uint256 i; i < EXITS; ++i) {
            this.actExit(i, i, true);
            assertEq(exitsRun[i], 1, "every exit");
            _assertLive();
        }
        this.actRepayWhole(1);
        assertEq(closed, 1, "repaid whole");
        _assertLive();
    }
}
