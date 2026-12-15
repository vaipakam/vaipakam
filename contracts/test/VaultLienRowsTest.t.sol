// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {RepayFacetTest} from "./RepayFacetTest.t.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {VaultLedger} from "../src/vault/VaultLedger.sol";
import {LibVaultLienRows} from "../src/vault/LibVaultLienRows.sol";
import {LibVaultLienTypes as LT} from "../src/vault/LibVaultLienTypes.sol";
import {LibVaultCommitmentTypes as T} from "../src/vault/LibVaultCommitmentTypes.sol";
import {VaultCommitments} from "../src/vault/VaultCommitments.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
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

    function _signedTerms() internal pure returns (LT.Lien memory t) {
        t.ownToken = 2;
        t.otherToken = 1;
        t.principalOwed = 1000;
        t.feesAllowed = 7;
        t.lateFeeCap = 30;
        t.earliestTake = 1_000_000;
        t.termSecs = 30 days;
        t.highestRateBps = 500;
        t.ltvBps = 6600;
        t.fullTermMin = true;
    }

    function test_collateralTerms_recordedStatedAndCeilinged() public {
        helperOfferLoan();
        VaipakamVaultImplementation v = _vaultOf(borrower);
        bytes32 k = LT.key(LT.COLLATERAL, 1);
        LT.Lien memory t = _signedTerms();
        vm.expectEmit(true, false, false, true, address(v));
        emit VaultLedger.CollateralLienTerms(k, 1000, 500, 30 days, true, 30, 7, 1_000_000);
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.setCollateralTerms, (1, t)));
        LT.Lien memory r = _row(borrower, LT.COLLATERAL, 1);
        assertEq(r.principalOwed, 1000);
        assertEq(r.highestRateBps, 500);
        assertEq(r.amount, 1500, "the terms leave the amount alone");

        uint256 ceiling = abi.decode(v.ledger(abi.encodeCall(VaultLedger.ceilingOf, (uint256(1)))), (uint256));
        assertEq(ceiling, LT.ceiling(r, block.timestamp), "the view is the one ceiling rule");
        assertGe(ceiling, 1000 + 7 + 30, "never below principal, fees and the late-fee cap");
        assertEq(abi.decode(v.ledger(abi.encodeCall(VaultLedger.ceilingOf, (uint256(99)))), (uint256)), 0, "no lien, no ceiling");

        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.LienMissing.selector, LT.key(LT.COLLATERAL, 99)));
        v.ledger(abi.encodeCall(VaultLedger.setCollateralTerms, (99, t)));
    }

    function test_principalOwed_movesAndStampsTheBound() public {
        helperOfferLoan();
        VaipakamVaultImplementation v = _vaultOf(borrower);
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.setCollateralTerms, (1, _signedTerms())));
        vm.warp(block.timestamp + 10 days);
        bytes32 k = LT.key(LT.COLLATERAL, 1);
        vm.expectEmit(true, false, false, false, address(v));
        emit VaultLedger.LienPrincipalOwed(k, 400, 0);
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.setPrincipalOwed, (1, 400)));
        LT.Lien memory r = _row(borrower, LT.COLLATERAL, 1);
        assertEq(r.principalOwed, 400);
        assertEq(r.stampedAt, block.timestamp, "stamped now");
        assertGt(r.interestBound, 0, "ten days of interest at the old principal are kept in the bound");

        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.LienMissing.selector, LT.key(LT.COLLATERAL, 99)));
        v.ledger(abi.encodeCall(VaultLedger.setPrincipalOwed, (99, 1)));
    }

    function test_lienRekey_movesTheWholeRow() public {
        helperOfferLoan();
        VaipakamVaultImplementation v = _vaultOf(borrower);
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.setCollateralTerms, (1, _signedTerms())));
        bytes32 from = LT.key(LT.COLLATERAL, 1);
        bytes32 to = LT.key(LT.COLLATERAL, 7);
        vm.expectEmit(true, false, false, true, address(v));
        emit LibVaultLienRows.LienChanged(from, LT.COLLATERAL, 1, mockCollateralERC20, 0, 0);
        vm.expectEmit(true, false, false, true, address(v));
        emit LibVaultLienRows.LienChanged(to, LT.COLLATERAL, 7, mockCollateralERC20, 0, 1500);
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienRekey, (LT.COLLATERAL, 1, 7)));
        assertEq(_row(borrower, LT.COLLATERAL, 1).class_, LT.NONE, "the old key is gone");
        LT.Lien memory r = _row(borrower, LT.COLLATERAL, 7);
        assertEq(r.amount, 1500);
        assertEq(r.principalOwed, 1000, "terms travel with the row");
        assertEq(_liened(borrower, mockCollateralERC20), 1500, "the liened figure does not move");

        vm.startPrank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.LienMissing.selector, from));
        v.ledger(abi.encodeCall(VaultLedger.lienRekey, (LT.COLLATERAL, 1, 8)));
        vm.stopPrank();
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
