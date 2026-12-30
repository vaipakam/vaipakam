// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {LibTestGuard} from "./helpers/LibTestGuard.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ConsolidationFacet} from "../src/facets/ConsolidationFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";

/**
 * @title  SanctionsActiveLenderFreezeTest
 * @notice #998 S10 (#1006) Class B — guardrail for the ACTIVE-loan inline
 *         lender-share pay-or-freeze hosts (`EncumbranceMutateFacet
 *         .freezeOrPayActiveLender{Resident,FromPayer,FromVault}`, the servicing
 *         paths in `RepayPeriodicFacet` / `RepayFacet`).
 *
 *         Per SanctionsTerminalizationRegister.md §3.3 (Class B), each inline
 *         payout path must, for a registry-flagged current holder:
 *           (a) FIRST-OBSERVATION (oracle up, fresh flag) — REGISTER the holder
 *               in `sanctionsConfirmedFlagged` AND park the share into the STORED
 *               `loan.lender`'s vault + `heldForLender` + encumbrance + marker;
 *           (b) OUTAGE (holder previously registered, oracle down) — park (never
 *               pay), holder EOA unchanged, claimable lane credited.
 *         A clean / never-confirmed holder is paid inline exactly as before.
 *
 *         The three variants differ only in the funds source (Diamond-resident,
 *         payer-`approve`, party-vault) and share `_parkActiveLenderShare`, so
 *         the resident variant carries the full scenario matrix and the payer /
 *         vault variants pin the funds-flow-specific freeze + inline-pay.
 */
contract SanctionsActiveLenderFreezeTest is SetupTest {
    uint256 internal constant LOAN_ID = 7777;
    uint256 internal constant LENDER_TOK = 0xB0B;
    uint256 internal constant AMOUNT = 1_000 ether;

    address internal storedLender = makeAddr("s10b-stored-lender");
    address internal holder = makeAddr("s10b-current-holder");
    address internal payer = makeAddr("s10b-payer");
    address internal cleanTransferee = makeAddr("s10b-clean-transferee");

    function setUp() public {
        setupHelper();
    }

    function _installOracle() internal returns (MockSanctionsList m) {
        m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
    }

    /// @dev Scaffold an Active ERC-20 loan whose current lender-position holder
    ///      (the intended inline payee) is `holder`, and whose STORED lender (the
    ///      park destination) is a distinct `storedLender`.
    function _scaffoldActiveLoan() internal {
        // Every loan's lender has a vault: it was opened from there.
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(storedLender);
        LibVaipakam.Loan memory l;
        l.id = LOAN_ID;
        l.lender = storedLender;
        l.borrower = borrower;
        l.status = LibVaipakam.LoanStatus.Active;
        l.lenderTokenId = LENDER_TOK;
        l.principalAsset = mockERC20;
        TestMutatorFacet(address(diamond)).setLoan(LOAN_ID, l);
        TestMutatorFacet(address(diamond)).mintNFTRaw(holder, LENDER_TOK);
    }

    function _lenderVaultBal() internal view returns (uint256) {
        address v = TestMutatorFacet(address(diamond)).getUserVaipakamVaultRaw(storedLender);
        if (v == address(0)) return 0;
        return ERC20Mock(mockERC20).balanceOf(v);
    }

    /// @dev Assert every Class B park side effect for a frozen holder: the share
    ///      is in the STORED lender's vault, credited to `heldForLender`, reserved
    ///      via the encumbrance, marked fail-closed, the holder is registered, and
    ///      the holder's own EOA received NOTHING (value did not leave to them).
    function _assertParked() internal {
        assertEq(ERC20Mock(mockERC20).balanceOf(holder), 0, "holder EOA must be untouched");
        assertEq(_lenderVaultBal(), AMOUNT, "share parked into stored lender vault");
        assertEq(
            TestMutatorFacet(address(diamond)).getHeldForLenderRaw(LOAN_ID),
            AMOUNT,
            "heldForLender credited"
        );
        assertEq(
            TestMutatorFacet(address(diamond)).getHeldForLenderEncumberedRaw(LOAN_ID),
            AMOUNT,
            "reserved via the DEDICATED active-held ledger"
        );
        assertEq(
            TestMutatorFacet(address(diamond)).getLenderProceedsEncumberedRaw(LOAN_ID),
            0,
            "the single-asset TERMINAL ledger is left untouched by an active park"
        );
        assertEq(
            TestMutatorFacet(address(diamond)).getEncumberedRaw(storedLender, mockERC20, 0),
            AMOUNT,
            "reservation ticks the stored lender's asset-keyed aggregate"
        );
        assertEq(
            TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(LOAN_ID, true),
            holder,
            "fail-closed marker keyed to the frozen holder"
        );
        assertTrue(
            ProfileFacet(address(diamond)).isSanctionsConfirmedFlagged(holder),
            "holder registered in confirmed-flagged registry"
        );
    }

    /// @dev #3629 — a clean holder's share is held exactly like a frozen
    ///      one's, minus the fail-closed marker: nothing reaches a wallet.
    function _assertHeldClean() internal view {
        assertEq(ERC20Mock(mockERC20).balanceOf(holder), 0, "no wallet payment");
        assertEq(_lenderVaultBal(), AMOUNT, "held in the stored lender's vault");
        assertEq(TestMutatorFacet(address(diamond)).getHeldForLenderRaw(LOAN_ID), AMOUNT, "heldForLender credited");
        assertEq(
            TestMutatorFacet(address(diamond)).getHeldForLenderEncumberedRaw(LOAN_ID),
            AMOUNT,
            "reserved via the active-held ledger"
        );
        assertEq(
            TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(LOAN_ID, true),
            address(0),
            "no marker for a clean holder"
        );
    }

    // ─── Resident variant (Diamond-held proceeds; periodic auto-liquidate) ────

    function test_resident_cleanHolder_held() public {
        _installOracle(); // oracle set but holder never flagged
        _scaffoldActiveLoan();
        ERC20Mock(mockERC20).mint(address(diamond), AMOUNT);

        TestMutatorFacet(address(diamond)).callHoldActiveLenderResident(
            LOAN_ID, mockERC20, AMOUNT, 0, 0
        );

        _assertHeldClean();
    }

    function test_resident_firstObservationFlagged_frozenAndRegistered() public {
        MockSanctionsList m = _installOracle();
        _scaffoldActiveLoan();
        m.setFlagged(holder, true); // oracle UP, fresh flag, holder NOT pre-registered
        assertFalse(
            ProfileFacet(address(diamond)).isSanctionsConfirmedFlagged(holder),
            "precondition: not yet registered"
        );
        ERC20Mock(mockERC20).mint(address(diamond), AMOUNT);

        TestMutatorFacet(address(diamond)).callHoldActiveLenderResident(
            LOAN_ID, mockERC20, AMOUNT, 0, 0
        );

        _assertParked();
    }

    function test_resident_registeredDuringOutage_frozen() public {
        MockSanctionsList m = _installOracle();
        _scaffoldActiveLoan();
        m.setFlagged(holder, true);
        ProfileFacet(address(diamond)).refreshSanctionsFlag(holder); // register while up
        m.setRevertOnRead(true); // now an outage — fail-open screen would pay
        ERC20Mock(mockERC20).mint(address(diamond), AMOUNT);

        TestMutatorFacet(address(diamond)).callHoldActiveLenderResident(
            LOAN_ID, mockERC20, AMOUNT, 0, 0
        );

        _assertParked(); // registry keeps it fail-CLOSED through the outage
    }

    // ─── FromPayer variant (payer `approve`; ERC-20 partial repay) ────────────

    function test_fromPayer_cleanHolder_held() public {
        _installOracle();
        _scaffoldActiveLoan();
        ERC20Mock(mockERC20).mint(payer, AMOUNT);
        vm.prank(payer);
        ERC20Mock(mockERC20).approve(address(diamond), AMOUNT);

        TestMutatorFacet(address(diamond)).callHoldActiveLenderFromPayer(
            LOAN_ID, payer, mockERC20, AMOUNT, 0, 0
        );

        assertEq(ERC20Mock(mockERC20).balanceOf(payer), 0, "payer funded the hold");
        _assertHeldClean();
    }

    function test_fromPayer_firstObservationFlagged_frozen() public {
        MockSanctionsList m = _installOracle();
        _scaffoldActiveLoan();
        m.setFlagged(holder, true);
        ERC20Mock(mockERC20).mint(payer, AMOUNT);
        vm.prank(payer);
        ERC20Mock(mockERC20).approve(address(diamond), AMOUNT);

        TestMutatorFacet(address(diamond)).callHoldActiveLenderFromPayer(
            LOAN_ID, payer, mockERC20, AMOUNT, 0, 0
        );

        assertEq(ERC20Mock(mockERC20).balanceOf(payer), 0, "payer funded the park");
        _assertParked();
    }

    // ─── FromVault variant (party vault; NFT-rental prepay) ───────────────────

    function test_fromVault_cleanHolder_held() public {
        _installOracle();
        _scaffoldActiveLoan();
        _fundActorVault(borrower, mockERC20, AMOUNT);

        // The fixture calls the vault-moving host directly; it stands in for
        // the guarded action that reaches it in production (#3432).
        LibTestGuard.hold(address(diamond));
        TestMutatorFacet(address(diamond)).callHoldActiveLenderFromVault(
            LOAN_ID, borrower, mockERC20, AMOUNT
        );
        LibTestGuard.release(address(diamond));

        _assertHeldClean();
    }

    function test_fromVault_firstObservationFlagged_frozen() public {
        MockSanctionsList m = _installOracle();
        _scaffoldActiveLoan();
        m.setFlagged(holder, true);
        _fundActorVault(borrower, mockERC20, AMOUNT);

        // The fixture calls the vault-moving host directly; it stands in for
        // the guarded action that reaches it in production (#3432).
        LibTestGuard.hold(address(diamond));
        TestMutatorFacet(address(diamond)).callHoldActiveLenderFromVault(
            LOAN_ID, borrower, mockERC20, AMOUNT
        );
        LibTestGuard.release(address(diamond));

        _assertParked();
    }

    /// A frozen park must never mint a NEW vault for the flagged current holder —
    /// the value lands in the STORED lender's vault, which is where the eventual
    /// `claimAsLender` folds `heldForLender` from once the holder de-lists.
    function test_frozenPark_doesNotCreateHolderVault() public {
        MockSanctionsList m = _installOracle();
        _scaffoldActiveLoan();
        m.setFlagged(holder, true);
        ERC20Mock(mockERC20).mint(address(diamond), AMOUNT);

        TestMutatorFacet(address(diamond)).callHoldActiveLenderResident(
            LOAN_ID, mockERC20, AMOUNT, 0, 0
        );

        assertEq(
            TestMutatorFacet(address(diamond)).getUserVaipakamVaultRaw(holder),
            address(0),
            "no vault minted for the flagged holder"
        );
    }

    /// #3629 — a payment held while the holder was flagged is claimable mid-loan
    ///         only once the holder reads clean; it then reaches the holder's
    ///         vault and the reservation and marker are gone.
    /// @custom:spec PLT-062 functional
    function test_claimHeldForLender_frozenHolder_paidOnceClear() public {
        MockSanctionsList m = _installOracle();
        _scaffoldActiveLoan();
        m.setFlagged(holder, true);
        ERC20Mock(mockERC20).mint(address(diamond), AMOUNT);
        TestMutatorFacet(address(diamond)).callHoldActiveLenderResident(LOAN_ID, mockERC20, AMOUNT, 0, 0);

        vm.prank(holder);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, holder));
        ClaimFacet(address(diamond)).claimHeldForLender(LOAN_ID);

        m.setFlagged(holder, false);
        uint256 owned0 = _owned(holder, mockERC20);
        vm.prank(holder);
        ClaimFacet(address(diamond)).claimHeldForLender(LOAN_ID);
        assertEq(_owned(holder, mockERC20) - owned0, AMOUNT, "paid into the holder's vault");
        assertEq(TestMutatorFacet(address(diamond)).getHeldForLenderRaw(LOAN_ID), 0, "nothing held");
        assertEq(TestMutatorFacet(address(diamond)).getHeldForLenderEncumberedRaw(LOAN_ID), 0, "reservation released");
        assertEq(
            TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(LOAN_ID, true),
            address(0),
            "marker cleared"
        );
    }

    // ─── The freeze ends with the wallet it names ─────────────────────

    /// @dev Money frozen for `holder` on an open loan whose lender token names
    ///      the loan, and enough time for the token to move again.
    function _frozenForHolder() internal returns (MockSanctionsList m) {
        m = _installOracle();
        _scaffoldActiveLoan();
        vm.prank(address(diamond));
        VaipakamNFTFacet(address(diamond)).updateNFTStatus(
            LENDER_TOK, LOAN_ID, LibVaipakam.LoanPositionStatus.LoanInitiated
        );
        m.setFlagged(holder, true);
        ERC20Mock(mockERC20).mint(address(diamond), AMOUNT);
        TestMutatorFacet(address(diamond)).callHoldActiveLenderResident(LOAN_ID, mockERC20, AMOUNT, 0, 0);
        assertEq(TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(LOAN_ID, true), holder);
        vm.roll(vm.getBlockNumber() + 10);
        vm.warp(vm.getBlockTimestamp() + 2 days);
    }

    function _giveAway() internal {
        vm.prank(holder);
        LibTestPositionNFT.core(address(diamond)).transferFrom(holder, cleanTransferee, LENDER_TOK);
    }

    function _newHolderCollects() internal {
        assertEq(TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(LOAN_ID, true), address(0), "ended");
        vm.prank(cleanTransferee);
        ClaimFacet(address(diamond)).claimHeldForLender(LOAN_ID);
        assertEq(TestMutatorFacet(address(diamond)).getHeldForLenderRaw(LOAN_ID), 0, "collected");
    }

    /// The first holder reads clean and gives the position away. Listed again,
    /// it is no longer the position's holder, so nothing waits for it.
    /// @custom:spec PLT-064 functional
    function test_move_newHolderCollects_whenTheOldOneIsListedAgain() public {
        MockSanctionsList m = _frozenForHolder();
        m.setFlagged(holder, false);
        _giveAway();
        m.setFlagged(holder, true);
        _newHolderCollects();
    }

    /// The same when the list can't be read afterwards.
    /// @custom:spec PLT-064 functional
    function test_move_newHolderCollects_whenTheListIsSilent() public {
        MockSanctionsList m = _frozenForHolder();
        m.setFlagged(holder, false);
        _giveAway();
        m.setRevertOnRead(true);
        _newHolderCollects();
    }

    /// The new holder is asked about itself.
    function test_move_aListedNewHolderIsRefused() public {
        MockSanctionsList m = _frozenForHolder();
        m.setFlagged(holder, false);
        _giveAway();
        m.setFlagged(cleanTransferee, true);
        vm.prank(cleanTransferee);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, cleanTransferee));
        ClaimFacet(address(diamond)).claimHeldForLender(LOAN_ID);
    }

    /// A wallet still listed, or last read as listed, moves nothing, and its
    /// freeze stays.
    function test_move_refusedWhileListed_theFreezeStays() public {
        MockSanctionsList m = _frozenForHolder();
        for (uint256 i; i < 2; ++i) {
            if (i == 1) m.setRevertOnRead(true);
            vm.prank(holder);
            vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, holder));
            LibTestPositionNFT.core(address(diamond)).transferFrom(holder, cleanTransferee, LENDER_TOK);
            assertEq(TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(LOAN_ID, true), holder, "stays");
        }
    }

    /// Only the outgoing holder's own freeze ends: one that names another
    /// wallet stays, and so does any while no list is set.
    function test_move_anotherWalletsFreezeStays() public {
        MockSanctionsList m = _frozenForHolder();
        m.setFlagged(holder, false);
        TestMutatorFacet(address(diamond)).setSanctionsFrozenClaimant(LOAN_ID, true, payer);
        uint256 state = vm.snapshotState();
        _giveAway();
        assertEq(TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(LOAN_ID, true), payer);

        vm.revertToState(state);
        TestMutatorFacet(address(diamond)).setSanctionsFrozenClaimant(LOAN_ID, true, holder);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(0));
        _giveAway();
        assertEq(TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(LOAN_ID, true), holder);
    }

    /// The borrower's side, by a transfer and by the retired token a handover
    /// leaves behind; the lender's side is not touched.
    function test_move_theBorrowersFreezeEndsToo() public {
        MockSanctionsList m = _frozenForHolder();
        uint256 tok = 0xB0C;
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(LOAN_ID);
        l.borrowerTokenId = tok;
        TestMutatorFacet(address(diamond)).setLoan(LOAN_ID, l);
        TestMutatorFacet(address(diamond)).mintNFTRaw(borrower, tok);
        vm.prank(address(diamond));
        VaipakamNFTFacet(address(diamond)).updateNFTStatus(tok, LOAN_ID, LibVaipakam.LoanPositionStatus.LoanInitiated);
        TestMutatorFacet(address(diamond)).setSanctionsFrozenClaimant(LOAN_ID, false, borrower);
        m.setFlagged(borrower, true);
        ProfileFacet(address(diamond)).refreshSanctionsFlag(borrower);
        vm.roll(vm.getBlockNumber() + 10);
        vm.warp(vm.getBlockTimestamp() + 2 days);

        // Retired while the wallet is still on record as listed: it stays.
        uint256 state = vm.snapshotState();
        vm.prank(address(diamond));
        VaipakamNFTFacet(address(diamond)).retirePosition(tok);
        assertEq(TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(LOAN_ID, false), borrower, "stays");
        vm.revertToState(state);

        m.setFlagged(borrower, false);
        state = vm.snapshotState();
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).transferFrom(borrower, cleanTransferee, tok);
        assertEq(TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(LOAN_ID, false), address(0), "moved");
        assertEq(TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(LOAN_ID, true), holder, "other side");
        vm.revertToState(state);

        ProfileFacet(address(diamond)).refreshSanctionsFlag(borrower);
        vm.prank(address(diamond));
        VaipakamNFTFacet(address(diamond)).retirePosition(tok);
        assertEq(TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(LOAN_ID, false), address(0), "retired");
    }

    // ─── Dedicated-ledger regressions (fresh-round P1/P2 fixes) ───────────────

    /// F1 (P1) — a Class B active park (payment asset) and a later in-kind
    /// terminal reservation (collateral asset) must COEXIST on one loan. The
    /// dedicated active-held ledger is separate from the single-asset terminal
    /// `lenderProceedsEncumbered` ledger, so the terminal reserve does NOT trip the
    /// single-asset assert (which would revert the in-kind default and brick the
    /// loan). Both reservations land in their own asset-keyed aggregate.
    function test_activePark_thenInKindTerminalReserve_doesNotBrick() public {
        MockSanctionsList m = _installOracle();
        _scaffoldActiveLoan();
        m.setFlagged(holder, true);
        ERC20Mock(mockERC20).mint(address(diamond), AMOUNT);

        // Class B park reserves the PAYMENT asset via the dedicated ledger.
        TestMutatorFacet(address(diamond)).callHoldActiveLenderResident(
            LOAN_ID, mockERC20, AMOUNT, 0, 0
        );

        // A later in-kind default reserves the COLLATERAL asset through the
        // final claim's own ledger.
        TestMutatorFacet(address(diamond)).callSetLenderProceeds(
            LOAN_ID, storedLender, mockCollateralERC20, 500 ether
        );

        assertEq(
            TestMutatorFacet(address(diamond)).getHeldForLenderEncumberedRaw(LOAN_ID),
            AMOUNT,
            "active-held reservation intact (payment asset)"
        );
        assertEq(
            TestMutatorFacet(address(diamond)).getLenderProceedsEncumberedRaw(LOAN_ID),
            500 ether,
            "terminal reservation recorded (collateral asset) with no assert revert"
        );
        // Both aggregates ticked independently.
        assertEq(
            TestMutatorFacet(address(diamond)).getEncumberedRaw(storedLender, mockERC20, 0),
            AMOUNT,
            "payment-asset aggregate"
        );
        assertEq(
            TestMutatorFacet(address(diamond)).getEncumberedRaw(storedLender, mockCollateralERC20, 0),
            500 ether,
            "collateral-asset aggregate"
        );
    }

    /// F3 (P2) — when the lender position migrates (consolidation / sale), the
    /// active-held reservation must follow the held to the new holder: the
    /// aggregate moves old → new while the per-loan record stays put, so a later
    /// `releaseActiveHeld(loanId, loan.lender)` (now the new holder) unwinds the
    /// right bucket. Covers EVERY asset, not just VPFI.
    function test_activeHeldReservation_migratesToNewHolder() public {
        MockSanctionsList m = _installOracle();
        _scaffoldActiveLoan();
        m.setFlagged(holder, true);
        ERC20Mock(mockERC20).mint(address(diamond), AMOUNT);
        TestMutatorFacet(address(diamond)).callHoldActiveLenderResident(
            LOAN_ID, mockERC20, AMOUNT, 0, 0
        );
        assertEq(
            TestMutatorFacet(address(diamond)).getEncumberedRaw(storedLender, mockERC20, 0),
            AMOUNT,
            "precondition: reserved on the stored lender"
        );

        // Simulate the reservation half of a consolidation/sale migration.
        // The real callers (the listed sale's settlement, the direct sale,
        // the takeover) always move the reservation to a holder that has a
        // vault, and the vault ledger refuses one that has none
        // (LedgerVaultMissing), so the fixture's transferee gets its vault
        // first.
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(cleanTransferee);
        TestMutatorFacet(address(diamond)).callMigrateActiveHeld(LOAN_ID, cleanTransferee);

        assertEq(
            TestMutatorFacet(address(diamond)).getEncumberedRaw(storedLender, mockERC20, 0),
            0,
            "old lender no longer over-locked"
        );
        assertEq(
            TestMutatorFacet(address(diamond)).getEncumberedRaw(cleanTransferee, mockERC20, 0),
            AMOUNT,
            "reservation followed the held to the new holder"
        );
        assertEq(
            TestMutatorFacet(address(diamond)).getHeldForLenderEncumberedRaw(LOAN_ID),
            AMOUNT,
            "per-loan record unchanged (loan-keyed)"
        );
    }

    /// #2364 — a VPFI lender share parked by an active Class B freeze is FULLY
    /// reserved, but only through the dedicated active-held ledger
    /// (`heldForLenderEncumbered`); the terminal `lenderProceedsEncumbered`
    /// ledger stays zero. The consolidation guard used to read only the
    /// terminal ledger, so it classed this held amount as unreserved and
    /// refused the holder's consolidation (`ConsolidationNotAllowed`) even
    /// after the holder was delisted. It now reads both ledgers
    /// (`LibEncumbrance.vpfiReservedOnSide`), so the clean holder consolidates
    /// and the held VPFI, its reservation and the anchor all move together.
    function test_activeVpfiPark_delistedHolderCanConsolidate() public {
        MockSanctionsList m = _installOracle();
        TestMutatorFacet(address(diamond)).setVpfiTokenRaw(mockERC20); // principal is VPFI
        _scaffoldActiveLoan();
        m.setFlagged(holder, true);
        ERC20Mock(mockERC20).mint(address(diamond), AMOUNT);
        TestMutatorFacet(address(diamond)).callHoldActiveLenderResident(
            LOAN_ID, mockERC20, AMOUNT, 0, 0
        );
        assertEq(
            TestMutatorFacet(address(diamond)).getLenderProceedsEncumberedRaw(LOAN_ID),
            0,
            "precondition: nothing in the terminal ledger"
        );
        assertEq(
            TestMutatorFacet(address(diamond)).getHeldForLenderEncumberedRaw(LOAN_ID),
            AMOUNT,
            "precondition: fully reserved through the active-held ledger"
        );

        m.setFlagged(holder, false); // delisted: now an ordinary clean holder
        vm.prank(holder);
        ConsolidationFacet(address(diamond)).consolidatePrincipalToHolder(LOAN_ID);

        assertEq(
            LoanFacet(address(diamond)).getLoanDetails(LOAN_ID).lender,
            holder,
            "lender side re-anchored to the holder"
        );
        address holderVault = TestMutatorFacet(address(diamond)).getUserVaipakamVaultRaw(holder);
        assertEq(ERC20Mock(mockERC20).balanceOf(holderVault), AMOUNT, "held VPFI moved to the holder's vault");
        assertEq(_lenderVaultBal(), 0, "nothing left in the departed lender's vault");
        assertEq(
            TestMutatorFacet(address(diamond)).getEncumberedRaw(holder, mockERC20, 0),
            AMOUNT,
            "the reservation followed the funds"
        );
        assertEq(
            TestMutatorFacet(address(diamond)).getEncumberedRaw(storedLender, mockERC20, 0),
            0,
            "the departed lender is no longer reserved"
        );
    }
}
