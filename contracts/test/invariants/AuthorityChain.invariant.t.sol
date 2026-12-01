// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test, console2} from "forge-std/Test.sol";
import {InvariantBase} from "./InvariantBase.sol";
import {AuthorityHandler} from "./AuthorityHandler.sol";

/**
 * @title AuthorityChainInvariant
 * @notice #3568: the authority chain across ordinary loan activity. The
 *         handler interleaves loans (offers, accepts, repayments, defaults,
 *         claims) with account replacement, operator approvals, recovery of
 *         retired positions and each side's own per-loan settings, and checks
 *         after every step that:
 *
 *         1. a retired key never receives value, directly or through a
 *            position it used to hold;
 *         2. a position held by an account when it was retired is only ever
 *            held by that account's replacement (or still by the retired
 *            account, waiting for recovery) — never moved by the old key,
 *            an operator it approved, or anyone it approves afterwards;
 *         3. a side's own settings change only when that side's current
 *            manager writes them: the lender's per-loan extend caps, the
 *            borrower's per-loan refinance caps, and the borrower's extend
 *            limits, which live on the borrowing (Borrowing A, #4139).
 *
 *         The per-loan keeper setting is tracked too ({keeperViolation}), but
 *         reported rather than asserted: today it is one value both sides
 *         write, the gap the #3353 mandate work closes. The assertion moves
 *         into this suite when that lands.
 */
contract AuthorityChainInvariant is Test {
    InvariantBase internal base;
    AuthorityHandler internal handler;

    function setUp() public {
        base = new InvariantBase();
        base.deploy();
        handler = new AuthorityHandler(base);
        targetContract(address(handler));
    }

    /// @notice A retired key's wallet never gains USDC or WETH.
    function invariant_RetiredKeyReceivesNothing() public view {
        assertEq(handler.valueViolation(), "", handler.valueViolation());
    }

    /// @notice A retired account's positions stay with it or its replacement.
    function invariant_RetiredPositionsStayInTheAccount() public view {
        assertEq(handler.positionViolation(), "", handler.positionViolation());
    }

    /// @notice Only a side's own manager changes that side's per-loan caps.
    function invariant_PerLoanCapsBelongToTheirSide() public view {
        assertEq(handler.capViolation(), "", handler.capViolation());
    }

    /// @notice #4139 — the shrunk sequence that reported "extend caps of loan
    ///         1 changed by another party": the borrower side sets its limits
    ///         through loan 1, then a repayment. The limits live on the
    ///         borrowing (Borrowing A), so the record is the borrowing's, and
    ///         a loan leaving it is not a change of the limits.
    function test_BorrowerLimitsRecordedPerBorrowing_4139() public {
        handler.createLenderOffer(
            281199995916974122508933985809619674095766232300083601172221397678457,
            2309833361172267164696305667,
            2563267235500090936013832713319077,
            2299320539039654064146205148443189194,
            4691818506562473122248599892519034221647659587788349075659233
        );
        handler.createLenderOffer(
            917490003,
            20,
            97766300625955461529508142708923978497744387517768913108259184263785261420497,
            23785,
            88897303475825872585798695363712513892177974236863465492364917255199249772032
        );
        handler.createLenderOffer(
            77757022857977479946787069499838348636966505357,
            3350456843029723937239611757892728,
            390915270553543875922224887052483040370056697068035104197042503592,
            1718780445887562981421909907882407736967033351913079110,
            103647359446924456750528019405819572790592292309662775152398115549051
        );
        handler.acceptLenderOffer(0, 71062901908139110297670657625023604388511790695);
        handler.acceptLenderOffer(100000, 19);
        handler.acceptLenderOffer(7500, 11155111);
        handler.createLenderOffer(
            100757258433772243734510119693623105992622834514991449845,
            2410484025133860300658458304386,
            72240792844956828828158228762979422803488811245951921089126042745008316,
            2843390856928289197001516432553688112907657164,
            2614576825031
        );
        handler.acceptLenderOffer(21600, 41);
        handler.sideSetsExtendCaps(130, 91, false, 52, 18);
        assertEq(handler.ghostBorrowingsLength(), 1, "the borrower's write is recorded on its borrowing");
        handler.repay(27549083568674386921622631621468664081393570460490);
        assertEq(handler.capViolation(), "", handler.capViolation());
    }

    /// @notice Coverage and the known #3353 gap, logged once per run.
    function afterInvariant() public view {
        console2.log("retired keys", handler.retiredKeysLength());
        console2.log("retire calls", handler.callCount("retire"));
        console2.log("old-key moves", handler.callCount("oldKeyMovesPosition"));
        console2.log("recoveries", handler.callCount("recover"));
        console2.log("cap writes", handler.callCount("sideSetsExtendCaps") + handler.callCount("borrowerSetsRefinanceCaps"));
        console2.log("counterparty cap attempts", handler.callCount("counterpartySetsCaps"));
        console2.log("borrowings with borrower limits set", handler.ghostBorrowingsLength());
        if (bytes(handler.keeperViolation()).length != 0) {
            console2.log("KNOWN GAP (#3353):", handler.keeperViolation());
        }
    }
}
