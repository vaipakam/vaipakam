// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {RepayFacetTest} from "./RepayFacetTest.t.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {VaultLedger} from "../src/vault/VaultLedger.sol";
import {VaultLoanLiens} from "../src/vault/VaultLoanLiens.sol";
import {LibVaultLienRows} from "../src/vault/LibVaultLienRows.sol";
import {LibVaultLienTypes as LT} from "../src/vault/LibVaultLienTypes.sol";
import {LibVaultCommitmentTypes as T} from "../src/vault/LibVaultCommitmentTypes.sol";
import {VaultCommitments} from "../src/vault/VaultCommitments.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {LibEncumbrance} from "../src/libraries/LibEncumbrance.sol";
import {CollateralLienFacet} from "../src/facets/CollateralLienFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";

/**
 * @title  VaultLienRowsTest
 * @notice #3379 Stage B3 part 2b — each vault keeps one row per lien it backs,
 *         and the liened figure moves with the rows: an offer's principal row
 *         opens at posting and leaves at the fill, the loan's collateral row
 *         opens at the fill and leaves at the repayment, and the vault refuses
 *         a change that does not match its row.
 */
contract VaultLienRowsTest is RepayFacetTest {
    function _vaultOf(address who) internal returns (VaipakamVaultImplementation) {
        return VaipakamVaultImplementation(VaultFactoryFacet(address(diamond)).getOrCreateUserVault(who));
    }

    function _row(address who, uint8 cls, uint256 ref) internal returns (LT.Lien memory) {
        return abi.decode(_vaultOf(who).ledger(abi.encodeCall(VaultLedger.lienOf, (cls, ref))), (LT.Lien));
    }

    function _liened(address who, address asset) internal returns (uint256 l) {
        (, l,) = abi.decode(
            _vaultOf(who).ledger(abi.encodeCall(VaultLedger.figures, (asset, uint256(0)))), (uint256, uint256, uint256)
        );
    }

    function test_rowsFollowTheLoan_offerToRepay() public {
        helperOfferLoan();
        // The lender offer (id 1) filled whole: its principal row is gone.
        assertEq(_row(lender, LT.OFFER_PRINCIPAL, 1).amount, 0, "offer principal row closed at the fill");
        // The loan's collateral row is the loan's collateral.
        LT.Lien memory c = _row(borrower, LT.COLLATERAL, 1);
        assertEq(c.class_, LT.COLLATERAL);
        assertEq(c.asset, mockCollateralERC20);
        assertEq(c.amount, 1500, "collateral row = the loan's collateral");
        assertEq(_liened(borrower, mockCollateralERC20), 1500, "the liened figure is the row");

        vm.warp(block.timestamp + 15 days);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(1);
        // The collateral stays liened until the borrower side claims it.
        assertEq(_row(borrower, LT.COLLATERAL, 1).amount, 1500, "held for the claim");
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(1);
        assertEq(_row(borrower, LT.COLLATERAL, 1).class_, LT.NONE, "the claim releases the row");
        assertEq(_liened(borrower, mockCollateralERC20), 0);
    }

    function test_vaultRefusesAMismatchedChange() public {
        helperOfferLoan();
        VaipakamVaultImplementation v = _vaultOf(borrower);
        vm.startPrank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(LibVaultLienRows.LienMismatch.selector, LT.key(LT.COLLATERAL, 1), mockERC20, uint256(0))
        );
        v.ledger(abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 1, mockERC20, 0, 1, false)));
        vm.expectRevert(
            abi.encodeWithSelector(LibVaultLienRows.LienUnderflow.selector, LT.key(LT.COLLATERAL, 1), uint256(1501), uint256(1500))
        );
        v.ledger(abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 1, mockCollateralERC20, 0, 1501, false)));
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.LienMissing.selector, LT.key(LT.COLLATERAL, 99)));
        v.ledger(abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 99, mockCollateralERC20, 0, 1, false)));
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.LienClassUnknown.selector, uint8(9)));
        v.ledger(abi.encodeCall(VaultLedger.lienAdjust, (9, 1, mockCollateralERC20, 0, 1, true)));
        vm.stopPrank();
    }

    function test_onlyTheDiamondWritesRows() public {
        helperOfferLoan();
        VaipakamVaultImplementation v = _vaultOf(borrower);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(VaultLedger.LedgerNotDiamond.selector, borrower));
        v.ledger(abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 1, mockCollateralERC20, 0, 1500, false)));
    }

    function test_postingOpensItsRowUnderTheOwnersCommitment() public {
        vm.recordLogs();
        helperOfferLoan();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        address lenderVault = address(_vaultOf(lender));
        bytes32 k = LT.key(LT.OFFER_PRINCIPAL, 1);
        bool seen;
        for (uint256 i; i < logs.length; ++i) {
            if (
                logs[i].emitter == lenderVault && logs[i].topics[0] == LibVaultLienRows.LienCommitted.selector
                    && logs[i].topics[1] == k
            ) {
                assertTrue(logs[i].topics[2] != bytes32(0), "the row names the commitment it opened under");
                seen = true;
            }
        }
        assertTrue(seen, "the offer's principal row opened under the lender's commitment");
    }

    // ── #3379 B3 part 2c-2 — an accept's collateral row opens under the
    //    acceptor's commitment ───────────────────────────────────────────

    function test_acceptOpensTheCollateralRowUnderTheAcceptorsCommitment() public {
        vm.recordLogs();
        helperOfferLoan();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        address borrowerVault = address(_vaultOf(borrower));
        bytes32 k = LT.key(LT.COLLATERAL, 1);
        bytes32 held;
        bytes32 committed;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != borrowerVault) continue;
            if (logs[i].topics[0] == LibVaultLienRows.LienHeld.selector && held == bytes32(0)) {
                held = logs[i].topics[1];
                (uint8 cls, address asset,, uint256 amount) = abi.decode(logs[i].data, (uint8, address, uint256, uint256));
                assertEq(cls, LT.COLLATERAL);
                assertEq(asset, mockCollateralERC20);
                assertEq(amount, 1500, "the accept holds exactly the collateral it names");
            }
            if (logs[i].topics[0] == LibVaultLienRows.LienCommitted.selector && logs[i].topics[1] == k) {
                committed = logs[i].topics[2];
            }
        }
        assertTrue(held != bytes32(0), "the accept held its collateral");
        assertEq(committed, held, "the loan's collateral row opened under the acceptor's commitment");
        assertEq(_row(borrower, LT.COLLATERAL, 1).commitment, held, "the row records it");
    }

    /// @dev One top-level call, so the hold (transient) lives through it:
    ///      the owner authorizes an `Accept`, the Diamond uses it, then opens
    ///      a collateral row with `amount`.
    function heldThenOpen(uint256 amount, uint256 secondHoldNonce) external {
        VaipakamVaultImplementation v = _vaultOf(borrower);
        bytes memory t = abi.encodePacked(
            abi.encode(uint256(7), block.timestamp + 1 days, mockCollateralERC20, uint256(0), uint256(1500)),
            new bytes(T.ACCEPT_FIELDS * 32)
        );
        bytes32 h = T.structHash(T.KIND_ACCEPT, t);
        vm.prank(borrower);
        VaultCommitments(address(v)).authorize(h);
        vm.prank(address(diamond));
        VaultCommitments(address(v)).openCommitted(T.KIND_ACCEPT, t, LT.NONE, 0, T.PROOF_CALL, "");
        if (secondHoldNonce != 0) {
            bytes memory t2 = abi.encodePacked(
                abi.encode(secondHoldNonce, block.timestamp + 1 days, mockCollateralERC20, uint256(0), uint256(1)),
                new bytes(T.ACCEPT_FIELDS * 32)
            );
            vm.prank(borrower);
            VaultCommitments(address(v)).authorize(T.structHash(T.KIND_ACCEPT, t2));
            vm.prank(address(diamond));
            VaultCommitments(address(v)).openCommitted(T.KIND_ACCEPT, t2, LT.NONE, 0, T.PROOF_CALL, "");
        }
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 42, mockCollateralERC20, 0, amount, true)));
    }

    function _seedFree() internal {
        VaipakamVaultImplementation v = _vaultOf(borrower);
        ERC20Mock(mockCollateralERC20).mint(address(v), 1500);
        vm.prank(address(diamond));
        v.ledger(
            abi.encodeCall(VaultLedger.adjust, (uint8(0), mockCollateralERC20, uint256(0), uint256(1500), true))
        );
    }

    function test_heldAccept_opensOnlyWhatItNames() public {
        _seedFree();
        bytes memory t = abi.encodePacked(
            abi.encode(uint256(7), block.timestamp + 1 days, mockCollateralERC20, uint256(0), uint256(1500)),
            new bytes(T.ACCEPT_FIELDS * 32)
        );
        bytes32 h = T.structHash(T.KIND_ACCEPT, t);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibVaultLienRows.CommitmentHeldMismatch.selector, h, mockCollateralERC20, uint256(0), uint256(1500)
            )
        );
        this.heldThenOpen(1499, 0);
        this.heldThenOpen(1500, 0);
        LT.Lien memory r = _row(borrower, LT.COLLATERAL, 42);
        assertEq(r.amount, 1500);
        assertEq(r.commitment, h, "the row opened under the held commitment");
    }

    function test_heldAccept_refusesASecondHoldAndUnfreeCollateral() public {
        bytes memory t = abi.encodePacked(
            abi.encode(uint256(7), block.timestamp + 1 days, mockCollateralERC20, uint256(0), uint256(1500)),
            new bytes(T.ACCEPT_FIELDS * 32)
        );
        bytes32 h = T.structHash(T.KIND_ACCEPT, t);
        // Nothing free in the vault yet: the held row cannot open.
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.CommitmentNotFree.selector, h, uint256(0), uint256(1500)));
        this.heldThenOpen(1500, 0);
        _seedFree();
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.CommitmentHeldAlready.selector, h));
        this.heldThenOpen(1500, 8);
    }

    // ── #3379 B3 part 2c-3c — the accepted commitment's collateral row
    //    records the loan terms it signs, and the Diamond's statement of the
    //    loan must agree with them ───────────────────────────────────────

    /// @dev An `Accept`'s terms with its header and the four signed loan
    ///      fields set (amount, rate, days, full-term); the rest zero.
    function _acceptTerms(uint256 nonce, uint256 principal, uint256 rate, uint256 days_, bool fullTerm)
        internal
        view
        returns (bytes memory t)
    {
        uint256[] memory body = new uint256[](T.ACCEPT_FIELDS);
        // Fields after the five header fields: amount 5, interestRateBps 7,
        // durationDays 8, useFullTermInterest 16.
        body[5] = principal;
        body[7] = rate;
        body[8] = days_;
        body[16] = fullTerm ? 1 : 0;
        bytes memory b;
        for (uint256 i; i < body.length; ++i) {
            b = bytes.concat(b, bytes32(body[i]));
        }
        t = bytes.concat(
            abi.encode(nonce, block.timestamp + 1 days, mockCollateralERC20, uint256(0), uint256(1500)), b
        );
    }

    /// @dev The Diamond's statement of the loan the signed terms of
    ///      {_acceptTerms}(.., 1000, 500, 30, false) back, opened now.
    function _statedLoan() internal view returns (LT.Lien memory t) {
        t.ownToken = 2;
        t.otherToken = 1;
        t.principalOwed = 1000;
        t.lateFeeCap = 50;
        t.earliestTake = uint64(block.timestamp + 30 days);
        t.termSecs = 30 days;
        t.highestRateBps = 500;
    }

    /// @dev One top-level call: the owner authorizes an `Accept` signing
    ///      `signedTerms`, the Diamond uses it, opens collateral row 42 under
    ///      the hold, then states the loan as `stated`.
    function heldOpenThenState(bytes memory signedTerms, LT.Lien memory stated) external {
        VaipakamVaultImplementation v = _vaultOf(borrower);
        vm.prank(borrower);
        VaultCommitments(address(v)).authorize(T.structHash(T.KIND_ACCEPT, signedTerms));
        vm.prank(address(diamond));
        VaultCommitments(address(v)).openCommitted(T.KIND_ACCEPT, signedTerms, LT.NONE, 0, T.PROOF_CALL, "");
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 42, mockCollateralERC20, 0, 1500, true)));
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLoanLiens.setCollateralTerms, (42, stated)));
    }

    function _expectDiffer(uint8 field, uint256 held, uint256 stated) internal {
        vm.expectRevert(
            abi.encodeWithSelector(
                VaultLoanLiens.CollateralTermsDiffer.selector, LT.key(LT.COLLATERAL, 42), field, held, stated
            )
        );
    }

    /// @notice An accepted loan's collateral row records what the borrower
    ///         signed and the loan the Diamond opened, once.
    function test_stateTermsSelector_pinnedToItsHost() public pure {
        assertEq(LibEncumbrance.STATE_COLLATERAL_TERMS_SELECTOR, CollateralLienFacet.stateCollateralTerms.selector);
    }

    function test_acceptRow_recordsTheSignedLoanOnce() public {
        helperOfferLoan();
        VaipakamVaultImplementation v = _vaultOf(borrower);
        LT.Lien memory r = _row(borrower, LT.COLLATERAL, 1);
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(1);
        assertEq(r.termsFrom, LT.TERMS_SIGNED, "the row opened under the signed accept");
        assertEq(r.ownToken, loan.borrowerTokenId, "the borrower's position token");
        assertTrue(r.ownToken != 0);
        assertEq(r.otherToken, loan.lenderTokenId, "the lender's position token");
        assertEq(r.principalOwed, 1000);
        assertEq(r.highestRateBps, 500);
        assertEq(r.termSecs, 30 days);
        assertFalse(r.fullTermMin);
        assertEq(r.lateFeeCap, 50, "5% of the principal lent");
        assertEq(r.feesAllowed, 0);
        assertEq(r.earliestTake, uint256(loan.startTime) + 30 days, "not before maturity");
        assertEq(r.amount, 1500, "the terms leave the amount alone");

        uint256 ceiling = abi.decode(v.ledger(abi.encodeCall(VaultLoanLiens.ceilingOf, (uint256(1)))), (uint256));
        assertEq(ceiling, LT.ceiling(r, block.timestamp), "the view is the one ceiling rule");
        assertGe(ceiling, 1000 + 50, "never below principal and the late-fee cap");
        assertEq(abi.decode(v.ledger(abi.encodeCall(VaultLoanLiens.ceilingOf, (uint256(99)))), (uint256)), 0, "no lien, no ceiling");

        vm.startPrank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(VaultLoanLiens.CollateralTermsSetAlready.selector, LT.key(LT.COLLATERAL, 1)));
        v.ledger(abi.encodeCall(VaultLoanLiens.setCollateralTerms, (1, _statedLoan())));
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.LienMissing.selector, LT.key(LT.COLLATERAL, 99)));
        v.ledger(abi.encodeCall(VaultLoanLiens.setCollateralTerms, (99, _statedLoan())));
        vm.stopPrank();
        assertEq(VaultLedger(v.LEDGER()).COLLATERAL_TERMS_RULE(), 1);
        assertEq(VaultLedger(v.LEDGER()).RENEWAL_TERMS_RULE(), 1);
    }

    /// @notice A statement that is not the loan the owner signed is refused,
    ///         field by field; a ranged fill that lends less, at a rate under
    ///         the signed limit, is recorded with the signed rate kept.
    function test_signedRow_refusesAnotherLoan() public {
        _seedFree();
        bytes memory signed = _acceptTerms(7, 1000, 500, 30, false);
        LT.Lien memory t = _statedLoan();

        t.principalOwed = 1001;
        _expectDiffer(1, 1000, 1001);
        this.heldOpenThenState(signed, t);
        t = _statedLoan();
        t.highestRateBps = 501;
        _expectDiffer(2, 500, 501);
        this.heldOpenThenState(signed, t);
        t = _statedLoan();
        t.termSecs = 31 days;
        _expectDiffer(3, 30 days, 31 days);
        this.heldOpenThenState(signed, t);
        t = _statedLoan();
        t.fullTermMin = true;
        _expectDiffer(4, 0, 1);
        this.heldOpenThenState(signed, t);
        t = _statedLoan();
        t.feesAllowed = 1;
        _expectDiffer(6, 0, 1);
        this.heldOpenThenState(signed, t);
        t = _statedLoan();
        t.earliestTake = uint64(block.timestamp + 30 days - 1);
        _expectDiffer(7, block.timestamp + 30 days, block.timestamp + 30 days - 1);
        this.heldOpenThenState(signed, t);
        t = _statedLoan();
        t.lateFeeCap = 51;
        _expectDiffer(5, 50, 51);
        this.heldOpenThenState(signed, t);
        t = _statedLoan();
        t.ltvBps = 10_001;
        _expectDiffer(8, 10_000, 10_001);
        this.heldOpenThenState(signed, t);
        t = _statedLoan();
        t.ownToken = 0;
        _expectDiffer(9, 0, 0);
        this.heldOpenThenState(signed, t);
        t = _statedLoan();
        t.interestBound = 1;
        _expectDiffer(10, 0, 1);
        this.heldOpenThenState(signed, t);

        t = _statedLoan();
        t.principalOwed = 800;
        t.lateFeeCap = 40;
        t.highestRateBps = 450;
        this.heldOpenThenState(signed, t);
        LT.Lien memory r = _row(borrower, LT.COLLATERAL, 42);
        assertEq(r.termsFrom, LT.TERMS_SIGNED);
        assertEq(r.principalOwed, 800, "the principal lent");
        assertEq(r.highestRateBps, 500, "the signed rate stays the highest the loan may reach");
        assertEq(r.ownToken, 2);
    }

    /// @notice The signed loan fields are read from the accepted terms, and
    ///         a rate or term too large for the row is refused as malformed.
    function test_heldAccept_signsTheLoanTermsOnTheRow() public {
        _seedFree();
        bytes memory signed = _acceptTerms(9, 2000, 700, 90, true);
        LT.Lien memory t = _statedLoan();
        t.principalOwed = 2000;
        t.lateFeeCap = 100;
        t.highestRateBps = 700;
        t.termSecs = 90 days;
        t.fullTermMin = true;
        t.earliestTake = uint64(block.timestamp + 90 days);
        vm.expectEmit(true, false, false, true, address(_vaultOf(borrower)));
        emit LibVaultLienRows.LienSignedTerms(LT.key(LT.COLLATERAL, 42), 2000, 700, 90 days, true);
        this.heldOpenThenState(signed, t);
        LT.Lien memory r = _row(borrower, LT.COLLATERAL, 42);
        assertEq(r.termSecs, 90 days);
        assertTrue(r.fullTermMin);
        assertEq(r.highestRateBps, 700);

        bytes memory tooLong = _acceptTerms(10, 1, 1, uint256(type(uint32).max), false);
        vm.expectRevert(
            abi.encodeWithSelector(T.CommitmentTermsMalformed.selector, T.KIND_ACCEPT, tooLong.length)
        );
        this.heldOpenThenState(tooLong, t);
    }

    /// @notice A collateral row opened without an owner commitment takes the
    ///         Diamond's statement alone (until every opening is bound), still bounded: the
    ///         late-fee cap, the loan-to-value limit and the position token.
    function test_statedRow_takesTheDiamondsTermsBounded() public {
        _seedFree();
        VaipakamVaultImplementation v = _vaultOf(borrower);
        vm.startPrank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 42, mockCollateralERC20, 0, 1500, true)));
        LT.Lien memory t = _statedLoan();
        t.lateFeeCap = 51;
        _expectDiffer(5, 50, 51);
        v.ledger(abi.encodeCall(VaultLoanLiens.setCollateralTerms, (42, t)));
        t = _statedLoan();
        t.highestRateBps = 900;
        t.earliestTake = 0;
        t.interestBound = 7;
        t.ltvBps = 6500;
        // Every figure the row records, as the event states them.
        vm.expectEmit(true, false, false, true, address(v));
        emit VaultLoanLiens.CollateralLienTerms(LT.key(LT.COLLATERAL, 42), 1000, 900, 30 days, false, 50, 0, 0, 7, 6500);
        v.ledger(abi.encodeCall(VaultLoanLiens.setCollateralTerms, (42, t)));
        vm.stopPrank();
        LT.Lien memory r = _row(borrower, LT.COLLATERAL, 42);
        assertEq(r.termsFrom, LT.TERMS_STATED);
        assertEq(r.highestRateBps, 900, "the Diamond's word alone");
        assertEq(r.interestBound, 7, "interest already owed is carried on an unsigned row");
        assertEq(r.ltvBps, 6500);
        assertEq(r.commitment, bytes32(0), "a statement never names a commitment");
    }

    // ─── #3379 B3 part 3: the lien record rule ───────────────────────────

    function _one(uint256 x) internal pure returns (uint256[] memory a) {
        a = new uint256[](1);
        a[0] = x;
    }

    /// @dev One ledger call as the Diamond.
    function _asDiamond(VaipakamVaultImplementation v, bytes memory data) internal returns (bytes memory) {
        vm.prank(address(diamond));
        return v.ledger(data);
    }

    /// @notice PAY: the row follows its loan's principal and the lender side's
    ///         token; a missing row, or one with no terms, is left as it is.
    function test_lienFollow_principalStampsTheBound_tokenAloneDoesNot() public {
        helperOfferLoan();
        VaipakamVaultImplementation v = _vaultOf(borrower);
        bytes32 k = LT.key(LT.COLLATERAL, 1);
        LT.Lien memory before = _row(borrower, LT.COLLATERAL, 1);
        vm.warp(block.timestamp + 10 days);

        vm.expectEmit(true, false, false, true, address(v));
        emit VaultLoanLiens.LienOtherToken(k, 77);
        _asDiamond(v, abi.encodeCall(VaultLoanLiens.lienFollow, (1, 1000, 77)));
        LT.Lien memory r = _row(borrower, LT.COLLATERAL, 1);
        assertEq(r.otherToken, 77);
        assertEq(r.stampedAt, before.stampedAt, "a token change stamps nothing");
        assertEq(r.interestBound, 0);

        vm.expectEmit(true, false, false, false, address(v));
        emit VaultLoanLiens.LienPrincipalOwed(k, 400, 0);
        _asDiamond(v, abi.encodeCall(VaultLoanLiens.lienFollow, (1, 400, 77)));
        r = _row(borrower, LT.COLLATERAL, 1);
        assertEq(r.principalOwed, 400);
        assertEq(r.stampedAt, block.timestamp, "stamped now");
        assertGt(r.interestBound, 0, "ten days of interest at the old principal are kept in the bound");

        _asDiamond(v, abi.encodeCall(VaultLoanLiens.lienFollow, (99, 1, 1)));
        assertEq(_row(borrower, LT.COLLATERAL, 99).class_, LT.NONE, "no row appears for a loan with no lien");
        _asDiamond(v, abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 98, mockCollateralERC20, 0, 5, true)));
        _asDiamond(v, abi.encodeCall(VaultLoanLiens.lienFollow, (98, 1, 1)));
        assertEq(_row(borrower, LT.COLLATERAL, 98).principalOwed, 0, "terms come first");
    }

    /// @notice REPLACE: the amount stands under a new row that carries nothing
    ///         of the old loan.
    function test_lienReplace_carriesTheAmountOnly() public {
        helperOfferLoan();
        VaipakamVaultImplementation v = _vaultOf(borrower);
        bytes32 from = LT.key(LT.COLLATERAL, 1);
        bytes32 to = LT.key(LT.COLLATERAL, 7);
        vm.warp(block.timestamp + 3 days);
        vm.expectEmit(true, true, false, true, address(v));
        emit VaultLoanLiens.LienReplaced(from, to);
        _asDiamond(v, abi.encodeCall(VaultLoanLiens.lienReplace, (1, 7)));
        assertEq(_row(borrower, LT.COLLATERAL, 1).class_, LT.NONE, "the old row ended");
        LT.Lien memory r = _row(borrower, LT.COLLATERAL, 7);
        assertEq(r.class_, LT.COLLATERAL);
        assertEq(r.asset, mockCollateralERC20);
        assertEq(r.amount, 1500);
        assertEq(r.openedAt, block.timestamp, "opened now");
        assertEq(r.principalOwed, 0, "no term of the old loan");
        assertEq(r.ownToken, 0, "nor its token");
        assertEq(r.commitment, bytes32(0), "nor its authorization");
        assertEq(r.termsFrom, LT.TERMS_NONE);
        assertEq(_liened(borrower, mockCollateralERC20), 1500, "the liened figure does not move");
        // The new loan's terms can now be stated.
        LT.Lien memory t = _statedLoan();
        _asDiamond(v, abi.encodeCall(VaultLoanLiens.setCollateralTerms, (7, t)));
        assertEq(_row(borrower, LT.COLLATERAL, 7).principalOwed, 1000);

        vm.startPrank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.LienMissing.selector, from));
        v.ledger(abi.encodeCall(VaultLoanLiens.lienReplace, (1, 8)));
        v.ledger(abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 9, mockCollateralERC20, 0, 1, true)));
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.LienExists.selector, LT.key(LT.COLLATERAL, 9)));
        v.ledger(abi.encodeCall(VaultLoanLiens.lienReplace, (7, 9)));
        vm.stopPrank();
    }

    /// @notice MOVE: the vault's own row stands in the other vault, every
    ///         field, the interest bound and its time included.
    function test_lienMove_carriesTheWholeRow() public {
        helperOfferLoan();
        VaipakamVaultImplementation a = _vaultOf(borrower);
        VaipakamVaultImplementation b = _vaultOf(lender);
        vm.warp(block.timestamp + 4 days);
        _asDiamond(a, abi.encodeCall(VaultLoanLiens.lienFollow, (1, 600, 5)));
        LT.Lien memory was = _row(borrower, LT.COLLATERAL, 1);
        assertGt(was.interestBound, 0);
        vm.warp(block.timestamp + 2 days);

        bytes memory row = abi.decode(_asDiamond(a, abi.encodeCall(VaultLoanLiens.lienMoveOut, (1))), (bytes));
        assertEq(_row(borrower, LT.COLLATERAL, 1).class_, LT.NONE, "gone from the first vault");
        assertEq(_liened(borrower, mockCollateralERC20), 0);
        vm.expectEmit(true, true, false, true, address(b));
        emit VaultLoanLiens.LienMovedIn(LT.key(LT.COLLATERAL, 1), address(a));
        _asDiamond(b, abi.encodeCall(VaultLoanLiens.lienMoveIn, (1, address(a), row)));
        assertEq(abi.encode(_row(lender, LT.COLLATERAL, 1)), abi.encode(was), "the same row, field for field");
        assertEq(_liened(lender, mockCollateralERC20), 1500);

        // A vault that already holds a lien for the loan refuses it.
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.LienExists.selector, LT.key(LT.COLLATERAL, 1)));
        b.ledger(abi.encodeCall(VaultLoanLiens.lienMoveIn, (1, address(a), row)));

        // Nothing to move is nothing, and only a collateral row moves in.
        assertEq(abi.decode(_asDiamond(a, abi.encodeCall(VaultLoanLiens.lienMoveOut, (1))), (bytes)).length, 0);
        LT.Lien memory other;
        other.class_ = LT.RESERVE;
        bytes memory bad = abi.encode(other, new LT.Leg[](0));
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.LienClassUnknown.selector, LT.RESERVE));
        b.ledger(abi.encodeCall(VaultLoanLiens.lienMoveIn, (2, address(a), bad)));
    }

    /// @notice A full draw keeps the row, so collateral that comes back stands
    ///         under the same terms; END alone deletes it, and only when the
    ///         Diamond names what is left.
    function test_fullDrawKeepsTheRow_onlyTheEndDeletesIt() public {
        helperOfferLoan();
        VaipakamVaultImplementation v = _vaultOf(borrower);
        bytes32 k = LT.key(LT.COLLATERAL, 1);
        LT.Lien memory was = _row(borrower, LT.COLLATERAL, 1);
        _asDiamond(v, abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 1, mockCollateralERC20, 0, 1500, false)));
        LT.Lien memory r = _row(borrower, LT.COLLATERAL, 1);
        assertEq(r.class_, LT.COLLATERAL, "the row stands with nothing under it");
        assertEq(r.amount, 0);
        assertEq(_liened(borrower, mockCollateralERC20), 0);
        _asDiamond(v, abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 1, mockCollateralERC20, 0, 1500, true)));
        assertEq(abi.encode(_row(borrower, LT.COLLATERAL, 1)), abi.encode(was), "back under the same row");

        vm.startPrank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(VaultLoanLiens.LienEndMismatch.selector, k, 0, 1500, 1499));
        v.ledger(abi.encodeCall(VaultLoanLiens.lienEnd, (1, _one(1499))));
        vm.expectRevert(abi.encodeWithSelector(VaultLoanLiens.LienEndMismatch.selector, k, 0, 0, 0));
        v.ledger(abi.encodeCall(VaultLoanLiens.lienEnd, (1, new uint256[](2))));
        vm.expectEmit(true, false, false, true, address(v));
        emit VaultLoanLiens.LienEnded(k);
        v.ledger(abi.encodeCall(VaultLoanLiens.lienEnd, (1, _one(1500))));
        // A row that is not there: naming nothing is fine, naming something is not.
        v.ledger(abi.encodeCall(VaultLoanLiens.lienEnd, (1, _one(0))));
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.LienMissing.selector, k));
        v.ledger(abi.encodeCall(VaultLoanLiens.lienEnd, (1, _one(1))));
        vm.stopPrank();
        assertEq(_row(borrower, LT.COLLATERAL, 1).class_, LT.NONE);
        assertEq(_liened(borrower, mockCollateralERC20), 0);
    }

    /// @notice New terms on the same loan: tokens and commitment stay, the
    ///         principal never rises, and interest owed is the lower figure.
    function test_restate_keepsTheLoanAndLowersOnly() public {
        helperOfferLoan();
        VaipakamVaultImplementation v = _vaultOf(borrower);
        bytes32 k = LT.key(LT.COLLATERAL, 1);
        LT.Lien memory was = _row(borrower, LT.COLLATERAL, 1);
        vm.warp(block.timestamp + 10 days);
        uint256 bound = was.interestBound + LT.segmentInterest(was, block.timestamp);
        assertGt(bound, 0);
        LT.Lien memory t = _statedLoan();
        t.ownToken = was.ownToken;
        t.otherToken = was.otherToken;
        t.termSecs = 60 days;
        t.highestRateBps = 800;
        t.interestBound = bound + 100;

        vm.startPrank(address(diamond));
        t.ownToken += 1;
        vm.expectRevert(abi.encodeWithSelector(VaultLoanLiens.CollateralTermsDiffer.selector, k, 9, was.ownToken, t.ownToken));
        v.ledger(abi.encodeCall(VaultLoanLiens.restateCollateralTerms, (1, t)));
        t.ownToken = was.ownToken;
        t.otherToken += 1;
        vm.expectRevert(abi.encodeWithSelector(VaultLoanLiens.CollateralTermsDiffer.selector, k, 11, was.otherToken, t.otherToken));
        v.ledger(abi.encodeCall(VaultLoanLiens.restateCollateralTerms, (1, t)));
        t.otherToken = was.otherToken;
        t.principalOwed = 1001;
        vm.expectRevert(abi.encodeWithSelector(VaultLoanLiens.CollateralTermsDiffer.selector, k, 1, 1000, 1001));
        v.ledger(abi.encodeCall(VaultLoanLiens.restateCollateralTerms, (1, t)));
        t.principalOwed = 1000;
        v.ledger(abi.encodeCall(VaultLoanLiens.restateCollateralTerms, (1, t)));
        LT.Lien memory r = _row(borrower, LT.COLLATERAL, 1);
        assertEq(r.interestBound, bound, "a statement cannot raise what is owed");
        assertEq(r.highestRateBps, 800);
        assertEq(r.termSecs, 60 days);
        assertEq(r.termsFrom, LT.TERMS_STATED);
        assertEq(r.commitment, was.commitment, "the owner's commitment stays");
        assertEq(r.amount, 1500);
        t.interestBound = 0;
        v.ledger(abi.encodeCall(VaultLoanLiens.restateCollateralTerms, (1, t)));
        assertEq(_row(borrower, LT.COLLATERAL, 1).interestBound, 0, "it can lower it");
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.LienMissing.selector, LT.key(LT.COLLATERAL, 99)));
        v.ledger(abi.encodeCall(VaultLoanLiens.restateCollateralTerms, (99, t)));
        vm.stopPrank();
    }

    /// @notice Every step is the vault's Diamond's alone, and the code refuses
    ///         a call that does not come through a vault.
    function test_loanLiens_onlyTheDiamondThroughAVault() public {
        VaipakamVaultImplementation v = _vaultOf(borrower);
        bytes[7] memory calls = [
            abi.encodeCall(VaultLoanLiens.lienEnd, (1, _one(0))),
            abi.encodeCall(VaultLoanLiens.lienMoveOut, (1)),
            abi.encodeCall(VaultLoanLiens.lienMoveIn, (1, address(v), "")),
            abi.encodeCall(VaultLoanLiens.lienReplace, (1, 2)),
            abi.encodeCall(VaultLoanLiens.lienFollow, (1, 1, 1)),
            abi.encodeCall(VaultLoanLiens.setCollateralTerms, (1, _statedLoan())),
            abi.encodeCall(VaultLoanLiens.restateCollateralTerms, (1, _statedLoan()))
        ];
        address code = VaultLedger(v.LEDGER()).LOAN_LIENS();
        for (uint256 i; i < calls.length; ++i) {
            vm.prank(borrower);
            vm.expectRevert(abi.encodeWithSelector(VaultLoanLiens.LedgerNotDiamond.selector, borrower));
            v.ledger(calls[i]);
            vm.prank(address(diamond));
            (bool ok, bytes memory ret) = code.call(calls[i]);
            assertFalse(ok);
            assertEq(bytes4(ret), VaultLoanLiens.NotDelegateCall.selector);
        }
    }

    /// @notice The row owes what the loan owes, through a real part repayment.
    function test_partRepaid_rowOwesWhatTheLoanOwes() public {
        helperOfferLoan();
        vm.warp(block.timestamp + 5 days);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(1, 300);
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(1);
        LT.Lien memory r = _row(borrower, LT.COLLATERAL, 1);
        assertLt(loan.principal, 1000);
        assertEq(r.principalOwed, loan.principal);
        assertEq(r.otherToken, loan.lenderTokenId);
        assertEq(r.stampedAt, block.timestamp);
    }

    // ─── #4537 part B: a basket's lien ───────────────────────────────────

    function _legs2() internal view returns (LT.Leg[] memory g) {
        g = new LT.Leg[](2);
        g[0] = LT.Leg({asset: mockCollateralERC20, amount: 500, ltvBps: 7000});
        g[1] = LT.Leg({asset: mockERC20, amount: 300, ltvBps: 6000});
    }

    function _basketLegs(address who, uint8 cls, uint256 ref) internal returns (LT.Leg[] memory) {
        return abi.decode(_vaultOf(who).ledger(abi.encodeCall(VaultLedger.basketLegsOf, (cls, ref))), (LT.Leg[]));
    }

    function _openBasket(uint8 cls, uint256 ref, LT.Leg[] memory g) internal {
        VaipakamVaultImplementation v = _vaultOf(borrower);
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienOpenBasket, (cls, ref, g)));
    }

    /// @notice One lien names every leg; each leg's amount sits in its own
    ///         asset's liened figure, and the row itself names no asset.
    function test_basketLien_opensEachLegInItsAssetsFigure() public {
        VaipakamVaultImplementation v = _vaultOf(borrower);
        LT.Leg[] memory g = _legs2();
        address[] memory assets = new address[](2);
        uint256[] memory amounts = new uint256[](2);
        uint16[] memory ltvs = new uint16[](2);
        (assets[0], assets[1]) = (mockCollateralERC20, mockERC20);
        (amounts[0], amounts[1]) = (500, 300);
        (ltvs[0], ltvs[1]) = (7000, 6000);
        vm.expectEmit(true, false, false, true, address(v));
        emit LibVaultLienRows.BasketLienOpened(LT.key(LT.COLLATERAL, 42), LT.COLLATERAL, 42, assets, amounts, ltvs);
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienOpenBasket, (LT.COLLATERAL, 42, g)));
        LT.Lien memory r = _row(borrower, LT.COLLATERAL, 42);
        assertEq(r.class_, LT.COLLATERAL);
        assertEq(r.asset, address(0), "a basket's row names no single asset");
        assertEq(r.amount, 0, "its legs carry the amounts");
        LT.Leg[] memory got = _basketLegs(borrower, LT.COLLATERAL, 42);
        assertEq(got.length, 2);
        assertEq(got[0].asset, mockCollateralERC20);
        assertEq(got[0].amount, 500);
        assertEq(got[0].ltvBps, 7000);
        assertEq(got[1].asset, mockERC20);
        assertEq(got[1].amount, 300);
        assertEq(got[1].ltvBps, 6000);
        assertEq(_liened(borrower, mockCollateralERC20), 500);
        assertEq(_liened(borrower, mockERC20), 300);
        assertEq(_basketLegs(borrower, LT.COLLATERAL, 43).length, 0, "no basket, no legs");

        // Three legs is the most.
        LT.Leg[] memory g3 = new LT.Leg[](3);
        g3[0] = g[0];
        g3[1] = g[1];
        g3[2] = LT.Leg({asset: address(new ERC20Mock("T3", "T3", 18)), amount: 1, ltvBps: 0});
        _openBasket(LT.OFFER_PRINCIPAL, 9, g3);
        assertEq(_basketLegs(borrower, LT.OFFER_PRINCIPAL, 9).length, 3, "a borrower offer's set-aside may be a basket");
        assertEq(_liened(borrower, mockCollateralERC20), 1000, "both liens counted in the asset's figure");
    }

    function _expectBasketInvalid(bytes32 k, uint8 reason) internal {
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.BasketLienLegsInvalid.selector, k, reason));
    }

    /// @notice Every malformed opening is refused by name.
    function test_basketLien_refusesBadOpenings() public {
        VaipakamVaultImplementation v = _vaultOf(borrower);
        bytes32 k = LT.key(LT.COLLATERAL, 42);
        LT.Leg[] memory g = _legs2();
        vm.startPrank(address(diamond));

        LT.Leg[] memory one = new LT.Leg[](1);
        one[0] = g[0];
        _expectBasketInvalid(k, 1);
        v.ledger(abi.encodeCall(VaultLedger.lienOpenBasket, (LT.COLLATERAL, 42, one)));

        LT.Leg[] memory four = new LT.Leg[](4);
        for (uint256 i; i < 4; ++i) four[i] = LT.Leg({asset: address(uint160(0x1000 + i)), amount: 1, ltvBps: 0});
        _expectBasketInvalid(k, 1);
        v.ledger(abi.encodeCall(VaultLedger.lienOpenBasket, (LT.COLLATERAL, 42, four)));

        LT.Leg[] memory twice = _legs2();
        twice[1].asset = twice[0].asset;
        _expectBasketInvalid(k, 2);
        v.ledger(abi.encodeCall(VaultLedger.lienOpenBasket, (LT.COLLATERAL, 42, twice)));

        LT.Leg[] memory zeroAsset = _legs2();
        zeroAsset[1].asset = address(0);
        _expectBasketInvalid(k, 3);
        v.ledger(abi.encodeCall(VaultLedger.lienOpenBasket, (LT.COLLATERAL, 42, zeroAsset)));

        LT.Leg[] memory zeroAmount = _legs2();
        zeroAmount[0].amount = 0;
        zeroAmount[1].amount = 0;
        _expectBasketInvalid(k, 4);
        v.ledger(abi.encodeCall(VaultLedger.lienOpenBasket, (LT.COLLATERAL, 42, zeroAmount)));
        // One leg at zero keeps its asset named (a moved lien whose leg was
        // drawn to zero opens so).
        zeroAmount[1].amount = 5;
        v.ledger(abi.encodeCall(VaultLedger.lienOpenBasket, (LT.COLLATERAL, 45, zeroAmount)));

        _expectBasketInvalid(LT.key(LT.LENDING_MANDATE, 42), 5);
        v.ledger(abi.encodeCall(VaultLedger.lienOpenBasket, (LT.LENDING_MANDATE, 42, g)));

        // A key already holding a lien, single or basket, refuses.
        v.ledger(abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 42, mockCollateralERC20, 0, 1, true)));
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.LienExists.selector, k));
        v.ledger(abi.encodeCall(VaultLedger.lienOpenBasket, (LT.COLLATERAL, 42, g)));
        v.ledger(abi.encodeCall(VaultLedger.lienOpenBasket, (LT.COLLATERAL, 43, g)));
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.LienExists.selector, LT.key(LT.COLLATERAL, 43)));
        v.ledger(abi.encodeCall(VaultLedger.lienOpenBasket, (LT.COLLATERAL, 43, g)));
        vm.stopPrank();
        assertEq(_basketLegs(borrower, LT.COLLATERAL, 45).length, 2, "a zero leg stays named");

        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(VaultLedger.LedgerNotDiamond.selector, borrower));
        v.ledger(abi.encodeCall(VaultLedger.lienOpenBasket, (LT.COLLATERAL, 44, g)));
    }

    /// @notice A leg moves by its asset alone; an asset the lien does not name
    ///         is refused; the lien stands with every leg at zero until it is
    ///         ended by name, one figure for each leg.
    function test_basketLien_legsMoveByAsset_andEndTogether() public {
        VaipakamVaultImplementation v = _vaultOf(borrower);
        bytes32 k = LT.key(LT.COLLATERAL, 42);
        _openBasket(LT.COLLATERAL, 42, _legs2());
        vm.startPrank(address(diamond));

        vm.expectEmit(true, false, false, true, address(v));
        emit LibVaultLienRows.LienChanged(k, LT.COLLATERAL, 42, mockCollateralERC20, 0, 380);
        v.ledger(abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 42, mockCollateralERC20, 0, 120, false)));
        v.ledger(abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 42, mockERC20, 0, 50, true)));
        assertEq(_liened(borrower, mockCollateralERC20), 380);
        assertEq(_liened(borrower, mockERC20), 350);

        address other = address(new ERC20Mock("T4", "T4", 18));
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.LienMismatch.selector, k, other, uint256(0)));
        v.ledger(abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 42, other, 0, 1, true)));
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.LienMismatch.selector, k, mockERC20, uint256(1)));
        v.ledger(abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 42, mockERC20, 1, 1, true)));
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.LienUnderflow.selector, k, uint256(351), uint256(350)));
        v.ledger(abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 42, mockERC20, 0, 351, false)));

        // One leg at zero stays named; the lien stands.
        v.ledger(abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 42, mockERC20, 0, 350, false)));
        assertEq(_row(borrower, LT.COLLATERAL, 42).class_, LT.COLLATERAL, "the lien stands while a leg holds");
        LT.Leg[] memory got = _basketLegs(borrower, LT.COLLATERAL, 42);
        assertEq(got.length, 2, "a leg at zero stays named");
        assertEq(got[1].amount, 0);
        v.ledger(abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 42, mockERC20, 0, 10, true)));
        assertEq(_basketLegs(borrower, LT.COLLATERAL, 42)[1].amount, 10, "a zero leg may rise again");

        v.ledger(abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 42, mockERC20, 0, 10, false)));
        v.ledger(abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 42, mockCollateralERC20, 0, 380, false)));
        assertEq(_row(borrower, LT.COLLATERAL, 42).class_, LT.COLLATERAL, "every leg at zero, and the lien stands");
        v.ledger(abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 42, mockERC20, 0, 4, true)));
        uint256[] memory left = new uint256[](2);
        vm.expectRevert(abi.encodeWithSelector(VaultLoanLiens.LienEndMismatch.selector, k, 1, 4, 0));
        v.ledger(abi.encodeCall(VaultLoanLiens.lienEnd, (42, left)));
        vm.expectRevert(abi.encodeWithSelector(VaultLoanLiens.LienEndMismatch.selector, k, 2, 0, 0));
        v.ledger(abi.encodeCall(VaultLoanLiens.lienEnd, (42, _one(4))));
        left[1] = 4;
        v.ledger(abi.encodeCall(VaultLoanLiens.lienEnd, (42, left)));
        vm.stopPrank();
        assertEq(_row(borrower, LT.COLLATERAL, 42).class_, LT.NONE, "ended by name");
        assertEq(_basketLegs(borrower, LT.COLLATERAL, 42).length, 0, "and its legs");
        assertEq(_liened(borrower, mockCollateralERC20), 0);
        assertEq(_liened(borrower, mockERC20), 0);
    }

    /// @notice A replacement and a move both carry every leg, its limit too.
    function test_basketLien_replaceAndMoveCarryEveryLeg() public {
        VaipakamVaultImplementation v = _vaultOf(borrower);
        VaipakamVaultImplementation w = _vaultOf(lender);
        _openBasket(LT.COLLATERAL, 42, _legs2());
        _asDiamond(v, abi.encodeCall(VaultLoanLiens.lienReplace, (42, 7)));
        assertEq(_basketLegs(borrower, LT.COLLATERAL, 42).length, 0, "the old key keeps no legs");
        assertEq(abi.encode(_basketLegs(borrower, LT.COLLATERAL, 7)), abi.encode(_legs2()));
        assertEq(_liened(borrower, mockCollateralERC20), 500, "the liened figures do not move");
        assertEq(_liened(borrower, mockERC20), 300);

        // A leg drawn to zero travels too, still named.
        _asDiamond(v, abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 7, mockERC20, 0, 300, false)));
        bytes memory row = abi.decode(_asDiamond(v, abi.encodeCall(VaultLoanLiens.lienMoveOut, (7))), (bytes));
        _asDiamond(w, abi.encodeCall(VaultLoanLiens.lienMoveIn, (7, address(v), row)));
        assertEq(_basketLegs(borrower, LT.COLLATERAL, 7).length, 0);
        assertEq(_liened(borrower, mockCollateralERC20), 0);
        LT.Leg[] memory got = _basketLegs(lender, LT.COLLATERAL, 7);
        assertEq(got.length, 2);
        assertEq(got[0].amount, 500);
        assertEq(got[1].amount, 0);
        assertEq(got[1].ltvBps, 6000);
        assertEq(_liened(lender, mockCollateralERC20), 500);
    }

    /// @dev One top-level call, so the hold lives through it: an owner's
    ///      accept commitment waits for the next collateral lien, then the
    ///      Diamond opens a basket's.
    function heldThenOpenBasket() external {
        VaipakamVaultImplementation v = _vaultOf(borrower);
        bytes memory t = abi.encodePacked(
            abi.encode(uint256(7), block.timestamp + 1 days, mockCollateralERC20, uint256(0), uint256(1500)),
            new bytes(T.ACCEPT_FIELDS * 32)
        );
        vm.prank(borrower);
        VaultCommitments(address(v)).authorize(T.structHash(T.KIND_ACCEPT, t));
        vm.prank(address(diamond));
        VaultCommitments(address(v)).openCommitted(T.KIND_ACCEPT, t, LT.NONE, 0, T.PROOF_CALL, "");
        _openBasket(LT.COLLATERAL, 42, _legs2());
    }

    /// @notice A commitment that names one asset never opens a basket's lien.
    function test_basketLien_refusedWhileAHoldWaits() public {
        _seedFree();
        bytes memory t = abi.encodePacked(
            abi.encode(uint256(7), block.timestamp + 1 days, mockCollateralERC20, uint256(0), uint256(1500)),
            new bytes(T.ACCEPT_FIELDS * 32)
        );
        vm.expectRevert(
            abi.encodeWithSelector(LibVaultLienRows.BasketWhileHeld.selector, T.structHash(T.KIND_ACCEPT, t))
        );
        this.heldThenOpenBasket();
    }

    // ── #4537 part B: a basket acceptance held in the vault ─────────────

    /// @dev Free balances for both legs of {_legs2}.
    function _seedFreeBasket() internal {
        VaipakamVaultImplementation v = _vaultOf(borrower);
        ERC20Mock(mockCollateralERC20).mint(address(v), 500);
        ERC20Mock(mockERC20).mint(address(v), 300);
        vm.startPrank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.adjust, (uint8(0), mockCollateralERC20, uint256(0), uint256(500), true)));
        v.ledger(abi.encodeCall(VaultLedger.adjust, (uint8(0), mockERC20, uint256(0), uint256(300), true)));
        vm.stopPrank();
    }

    /// @dev A `BasketAccept` whose acceptor borrows (offer type 0, ERC-20
    ///      loan), signing principal 1000 at 500 bps over 30 days, holding
    ///      `a` and `b` (amounts `x`, `y`).
    function _basketAcceptTerms(address a, uint256 x, address b, uint256 y) internal view returns (bytes memory t) {
        bytes memory accept = new bytes(T.ACCEPT_FIELDS * 32);
        // Accept field words after the header: amount 5, rate 7, days 8.
        assembly {
            let base := add(accept, 0x20)
            mstore(add(base, mul(5, 0x20)), 1000)
            mstore(add(base, mul(7, 0x20)), 500)
            mstore(add(base, mul(8, 0x20)), 30)
        }
        t = abi.encodePacked(
            abi.encode(uint256(9), block.timestamp + 1 days, address(0), uint256(0), uint256(0)),
            accept,
            abi.encode(a, x, uint256(0), uint256(0)),
            abi.encode(b, y, uint256(0), uint256(0)),
            abi.encode(address(0), uint256(0), uint256(0), uint256(0))
        );
    }

    /// @dev One top-level call: the owner's basket acceptance is held, then
    ///      the Diamond opens the loan's basket lien with `g`.
    function heldBasketThenOpen(bytes memory t, LT.Leg[] memory g) external {
        VaipakamVaultImplementation v = _vaultOf(borrower);
        vm.prank(borrower);
        VaultCommitments(address(v)).authorize(T.structHash(T.KIND_BASKET_ACCEPT, t));
        vm.prank(address(diamond));
        VaultCommitments(address(v)).openCommitted(T.KIND_BASKET_ACCEPT, t, LT.NONE, 0, T.PROOF_CALL, "");
        _openBasket(LT.COLLATERAL, 42, g);
    }

    /// @notice The basket lien opens under the held acceptance, legs in any
    ///         order, and records the loan terms it signed.
    function test_basketAccept_heldLegsOpenTheLienUnderIt() public {
        _seedFreeBasket();
        bytes memory t = _basketAcceptTerms(mockERC20, 300, mockCollateralERC20, 500);
        bytes32 h = T.structHash(T.KIND_BASKET_ACCEPT, t);
        address vault = address(_vaultOf(borrower));
        vm.expectEmit(true, false, false, true, vault);
        emit LibVaultLienRows.LienHeld(h, LT.COLLATERAL, mockERC20, 0, 300);
        vm.expectEmit(true, false, false, true, vault);
        emit LibVaultLienRows.LienHeld(h, LT.COLLATERAL, mockCollateralERC20, 0, 500);
        this.heldBasketThenOpen(t, _legs2());
        LT.Lien memory r = _row(borrower, LT.COLLATERAL, 42);
        assertEq(r.commitment, h, "the lien stands under the acceptance");
        assertEq(r.termsFrom, LT.TERMS_SIGNED, "with the terms its owner signed");
        assertEq(r.principalOwed, 1000);
        assertEq(r.highestRateBps, 500);
        assertEq(r.termSecs, 30 days);
        assertEq(_liened(borrower, mockCollateralERC20), 500);
        assertEq(_liened(borrower, mockERC20), 300);
    }

    /// @notice A basket lien naming other amounts than the acceptance holds
    ///         is refused.
    function test_basketAccept_lienOtherThanHeldRefused() public {
        _seedFreeBasket();
        bytes memory t = _basketAcceptTerms(mockCollateralERC20, 500, mockERC20, 299);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibVaultLienRows.BasketHeldMismatch.selector,
                T.structHash(T.KIND_BASKET_ACCEPT, t),
                mockERC20,
                uint256(300)
            )
        );
        this.heldBasketThenOpen(t, _legs2());
    }

    /// @notice A held leg the free balance does not cover is refused.
    function test_basketAccept_legNotFreeRefused() public {
        _seedFree(); // 1500 of the first asset, none of the second
        bytes memory t = _basketAcceptTerms(mockCollateralERC20, 500, mockERC20, 300);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibVaultLienRows.CommitmentNotFree.selector,
                T.structHash(T.KIND_BASKET_ACCEPT, t),
                uint256(0),
                uint256(300)
            )
        );
        this.heldBasketThenOpen(t, _legs2());
    }

    /// @dev One top-level call: a held basket acceptance, then a single
    ///      collateral lien.
    function heldBasketThenSingle(bytes memory t) external {
        VaipakamVaultImplementation v = _vaultOf(borrower);
        vm.prank(borrower);
        VaultCommitments(address(v)).authorize(T.structHash(T.KIND_BASKET_ACCEPT, t));
        vm.startPrank(address(diamond));
        VaultCommitments(address(v)).openCommitted(T.KIND_BASKET_ACCEPT, t, LT.NONE, 0, T.PROOF_CALL, "");
        v.ledger(abi.encodeCall(VaultLedger.lienAdjust, (LT.COLLATERAL, 42, mockCollateralERC20, 0, 500, true)));
        vm.stopPrank();
    }

    /// @notice A held basket never opens a single-asset collateral lien.
    function test_basketAccept_heldBasketRefusesASingleLien() public {
        _seedFreeBasket();
        bytes memory t = _basketAcceptTerms(mockCollateralERC20, 500, mockERC20, 300);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibVaultLienRows.CommitmentHeldMismatch.selector,
                T.structHash(T.KIND_BASKET_ACCEPT, t),
                address(0),
                uint256(0),
                uint256(0)
            )
        );
        this.heldBasketThenSingle(t);
    }

    /// @notice A lender acceptor's basket acceptance holds nothing, and a
    ///         used slot after an empty one is malformed.
    function test_basketAccept_lenderHoldsNothingAndGapsRefused() public {
        bytes memory t = _basketAcceptTerms(mockCollateralERC20, 500, mockERC20, 300);
        // offerType word (7) = 1: a borrower's offer, so the acceptor lends.
        assembly {
            mstore(add(add(t, 0x20), mul(7, 0x20)), 1)
        }
        vm.recordLogs();
        this.authorizeAndOpen(t);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            assertTrue(logs[i].topics[0] != LibVaultLienRows.LienHeld.selector, "a lender holds nothing");
        }

        bytes memory gap = abi.encodePacked(
            abi.encode(uint256(10), block.timestamp + 1 days, address(0), uint256(0), uint256(0)),
            new bytes(T.ACCEPT_FIELDS * 32),
            abi.encode(mockCollateralERC20, uint256(500), uint256(0), uint256(0)),
            abi.encode(address(0), uint256(0), uint256(0), uint256(0)),
            abi.encode(mockERC20, uint256(300), uint256(0), uint256(0))
        );
        vm.expectRevert(
            abi.encodeWithSelector(T.CommitmentTermsMalformed.selector, T.KIND_BASKET_ACCEPT, gap.length)
        );
        this.authorizeAndOpen(gap);
    }

    /// @dev One top-level call: the owner authorizes a basket acceptance in
    ///      its vault, and the Diamond uses it.
    function authorizeAndOpen(bytes memory t) external {
        VaipakamVaultImplementation v = _vaultOf(borrower);
        vm.prank(borrower);
        VaultCommitments(address(v)).authorize(T.structHash(T.KIND_BASKET_ACCEPT, t));
        vm.prank(address(diamond));
        VaultCommitments(address(v)).openCommitted(T.KIND_BASKET_ACCEPT, t, LT.NONE, 0, T.PROOF_CALL, "");
    }

    /// @notice A basket acceptance is never proven by a Permit2 pull.
    function test_basketAccept_permitProofRefused() public {
        VaipakamVaultImplementation v = _vaultOf(borrower);
        bytes memory t = _basketAcceptTerms(mockCollateralERC20, 500, mockERC20, 300);
        vm.expectRevert(
            abi.encodeWithSelector(
                VaultCommitments.CommitmentNotProven.selector, T.structHash(T.KIND_BASKET_ACCEPT, t), T.PROOF_PERMIT
            )
        );
        vm.prank(address(diamond));
        VaultCommitments(address(v)).openCommitted(T.KIND_BASKET_ACCEPT, t, LT.NONE, 0, T.PROOF_PERMIT, hex"00");
    }
}

/**
 * @title  VaultLienCeilingTest
 * @notice #3379 Stage B3 part 2b — the computed ceiling (ruled 2026-11-20) is
 *         never below what a loan owes, at any moment and across part
 *         repayments, including a default run months after a long pause. The
 *         debt here is the platform's rule written out independently: simple
 *         interest per second on the principal outstanding at the loan's rate,
 *         plus a late fee no larger than the cap, plus the fees.
 */
contract VaultLienCeilingTest is Test {
    function _lien(uint256 principal, uint32 rateBps, uint32 termSecs, bool fullTerm)
        internal
        view
        returns (LT.Lien memory l)
    {
        l.class_ = LT.COLLATERAL;
        l.principalOwed = principal;
        l.highestRateBps = rateBps;
        l.termSecs = termSecs;
        l.fullTermMin = fullTerm;
        l.lateFeeCap = (principal * 500) / 10_000;
        l.feesAllowed = 7;
        l.openedAt = uint64(block.timestamp);
        l.stampedAt = uint64(block.timestamp);
    }

    function testFuzz_ceilingCoversTheDebt(
        uint96 principal,
        uint16 rateBps,
        uint32 firstLeg,
        uint32 lateBy,
        uint8 repaidPct
    ) public {
        principal = uint96(bound(principal, 1e6, 1e30));
        rateBps = uint16(bound(rateBps, 1, 10_000));
        firstLeg = uint32(bound(firstLeg, 0, 400 days));
        lateBy = uint32(bound(lateBy, 0, 3 * 365 days));
        repaidPct = uint8(bound(repaidPct, 0, 99));
        uint32 term = 30 days;
        LT.Lien memory l = _lien(principal, rateBps, term, false);
        uint256 start = block.timestamp;

        // Debt accrued over the first leg at the loan's own rate.
        uint256 owedInterest = (uint256(principal) * rateBps * firstLeg) / (10_000 * 365 days);
        vm.warp(start + firstLeg);
        // A part repayment of principal, stamped on the lien.
        uint256 repaid = (uint256(principal) * repaidPct) / 100;
        uint256 left = uint256(principal) - repaid;
        LT.restamp(l, left, block.timestamp);
        // A long pause and a late default: real time runs on.
        vm.warp(block.timestamp + lateBy);
        owedInterest += (left * rateBps * lateBy) / (10_000 * 365 days);
        uint256 lateFee = (uint256(principal) * 500) / 10_000; // the most the late fee can be
        uint256 owed = left + owedInterest + lateFee + 7;
        assertGe(LT.ceiling(l, block.timestamp), owed, "ceiling below the debt");
    }

    function test_fullTermMinimum_boundsAtLeastTheWholeTerm() public {
        LT.Lien memory l = _lien(1e18, 1000, 90 days, true);
        // Repaid on day one: a full-term loan owes the whole term's interest.
        vm.warp(block.timestamp + 1 days);
        uint256 termInterest = (1e18 * 1000 * uint256(90 days)) / (10_000 * 365 days);
        assertGe(LT.ceiling(l, block.timestamp), 1e18 + termInterest + l.lateFeeCap + 7);
    }

    function test_otherClasses_haveNoCeiling() public pure {
        LT.Lien memory l;
        l.class_ = LT.OFFER_PRINCIPAL;
        l.principalOwed = 1e18;
        assertEq(LT.ceiling(l, 1e9), 0);
    }
}
