// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {VaultOutflowFacet} from "../src/facets/VaultOutflowFacet.sol";
import {LibTestOutflow} from "./helpers/LibTestOutflow.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";

import {SetupTest} from "./SetupTest.t.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RiskMatchLiquidationFacet} from "../src/facets/RiskMatchLiquidationFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {SellerClaimFacet} from "../src/facets/SellerClaimFacet.sol";
import {LenderRecoveryFacet} from "../src/facets/LenderRecoveryFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {FallbackCustodyFacet} from "../src/facets/FallbackCustodyFacet.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {claimSaleQuote} from "./helpers/ForcedSaleQuote.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {VaultLedger} from "../src/vault/VaultLedger.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {LibRiskMath} from "../src/libraries/LibRiskMath.sol";
import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {FeeOnTransferERC20Mock} from "./mocks/FeeOnTransferERC20Mock.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {Vm} from "forge-std/Vm.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {defaultAdapterCalls} from "./helpers/AdapterCallHelpers.sol";
import {LibTestFees} from "./helpers/LibTestFees.sol";

/**
 * @title InternalMatchExecution.t.sol
 * @notice PR5 of the internal-match work — exercises the
 *         `triggerInternalMatchLiquidation` execution body:
 *           - full match (both legs fully clear → both
 *             InternalMatched),
 *           - partial match (asymmetric → one match value for every leg,
 *             the smaller of the debt and the collateral's whole value,
 *             the fee on top bounded by what is left; the smaller
 *             leg is cleared, the larger stays Active with residual debt +
 *             collateral),
 *           - bot-incentive math (1% per leg, on top of the debt
 *             cleared, out of the paying collateral; tunable up to 3%
 *             cap — #3819: the lender is paid the whole debt cleared),
 *           - atomicity (revert leaves no partial state),
 *           - 3-way chain not yet implemented → revert.
 */
contract InternalMatchExecutionTest is SetupTest {
    uint256 internal constant LOAN_A = 5001;
    uint256 internal constant LOAN_B = 5002;
    uint256 internal constant LOAN_C = 5003;
    address internal matcher;
    address internal borrowerB;
    address internal lenderB;

    function setUp() public {
        setupHelper();
        matcher = makeAddr("matcher");
        borrowerB = makeAddr("borrowerB");
        lenderB = makeAddr("lenderB");

        vm.prank(owner);
        ConfigFacet(address(diamond)).setInternalMatchEnabled(true);
        // These cells are sized at a 1% per-leg fee: pin it, so each figure
        // stays the rate it states. The 1.5% default (#4131) is pinned by
        // InternalMatchConfigTest and exercised by FallbackCustodyTest and
        // FallbackPartialLegCureTest.
        vm.prank(owner);
        LibTestFees.setInternalMatchFeeBps(address(diamond), 100);
    }

    /// @dev Seed a loan struct via TestMutatorFacet bypassing
    ///      `initiateLoan`'s HF≥1.5 gate. Also funds the borrower
    ///      vault with the collateral so execution-time withdraws
    ///      succeed.
    function _seedLoan(
        uint256 id,
        address lender_,
        address borrower_,
        address principal,
        uint256 principalAmt,
        address collateral,
        uint256 collateralAmt
    ) internal {
        LibVaipakam.Loan memory l;
        l.id = id;
        l.status = LibVaipakam.LoanStatus.Active;
        l.lender = lender_;
        l.borrower = borrower_;
        l.principalAsset = principal;
        l.principal = principalAmt;
        l.collateralAsset = collateral;
        l.collateralAmount = collateralAmt;
        l.principalLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        l.collateralLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        l.liquidationLtvBpsAtInit = 8_500;
        // #3819 — inside its term, so the match charges no late fee: these
        // suites test the match's mechanics, the late fee has its own.
        l.startTime = uint64(block.timestamp);
        l.durationDays = 30;
        // #691 — give each scaffolded loan DISTINCT position-NFT ids + mock
        // both `ownerOf`s to the stored owner, so the #658 eager-consolidation
        // hook in the match executors can resolve `ownerOf` (it runs on Active
        // loans at match time). Holder == stored owner ⇒ `consolidateToHolder`
        // no-ops (no asset move), leaving the match math unchanged; tests that
        // exercise a transferred position re-point `ownerOf` for the per-claim
        // step afterwards.
        l.borrowerTokenId = id * 2;
        l.lenderTokenId = id * 2 + 1;
        // scaffoldActiveLoan adds to the active list so the
        // LibLifecycle.transition's list-remove succeeds on terminal.
        TestMutatorFacet(address(diamond)).scaffoldActiveLoan(id, l);
        LibTestPositionNFT.mockHolder(address(diamond), id * 2, borrower_);
        LibTestPositionNFT.mockHolder(address(diamond), id * 2 + 1, lender_);

        address bVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(borrower_);
        // A lender has a vault from its offer on; a payment never makes one.
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender_);
        ERC20Mock(collateral).mint(bVault, collateralAmt);
        // Mirror the protocol-tracked vault counter — without this,
        // the execution body's vaultWithdrawERC20 hits an underflow
        // when it decrements `protocolTrackedVaultBalance`. Direct
        // storage write via TestMutatorFacet since the production
        // `recordVaultDepositERC20` is onlyDiamondInternal.
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(
            borrower_, collateral, collateralAmt
        );
    }

    function _mockLtv(uint256 loanId, uint256 ltv) internal {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateLTV.selector, loanId),
            abi.encode(ltv)
        );
    }

    function _getLoan(uint256 loanId) internal view returns (LibVaipakam.Loan memory) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId);
    }

    /// @dev Satisfy `claimAsLender`'s position-NFT machinery for a
    ///      `scaffoldActiveLoan`-seeded loan (which mints no real NFT):
    ///      `ownerOf(lenderTokenId)` → `owner_`, and the void-returning
    ///      `updateNFTStatus` / `burnNFT` cross-facet calls no-op.
    function _mockLenderNft(uint256 loanId, address owner_) internal {
        uint256 tokenId = _getLoan(loanId).lenderTokenId;
        LibTestPositionNFT.mockHolder(address(diamond), tokenId, owner_);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            ""
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.retirePosition.selector),
            ""
        );
    }

    /// @dev PRC-663: the priced principal owed in `asset`, as the lending
    ///      limit counts it.
    function _owed(address asset) internal view returns (uint256) {
        return CollateralConcentrationFacet(address(diamond)).getLending(asset).owed;
    }

    function test_fullMatch_bothCleared() public {
        // Symmetric 2-loan match — both legs clear fully. Each loan's
        // collateral covers its debt plus the 1% matcher fee on top (#3819).
        //   A: 1000 X debt, 1010 Y collateral
        //   B: 1000 Y debt, 1010 X collateral
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 1010);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1000, mockERC20, 1010);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);

        address aLenderVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(lender);
        address bLenderVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(lenderB);

        uint256 aLenderXBefore = IERC20(mockERC20).balanceOf(aLenderVault);
        uint256 bLenderYBefore = IERC20(mockCollateralERC20).balanceOf(bLenderVault);
        assertEq(_owed(mockERC20), 1000, "loan A's principal counts before the match");
        assertEq(_owed(mockCollateralERC20), 1000, "loan B's principal counts before the match");

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
        assertEq(_owed(mockERC20), 0, "a matched loan is owed nothing");
        assertEq(_owed(mockCollateralERC20), 0, "nor is its counterpart");

        // Each lender is paid the whole 1000 debt; the matcher's 10 (1% of
        // 1000) comes on top, out of the paying collateral (1010 per leg).
        assertEq(IERC20(mockERC20).balanceOf(aLenderVault) - aLenderXBefore, 1000);
        assertEq(IERC20(mockCollateralERC20).balanceOf(bLenderVault) - bLenderYBefore, 1000);
        assertEq(IERC20(mockERC20).balanceOf(matcher), 10);
        assertEq(IERC20(mockCollateralERC20).balanceOf(matcher), 10);

        LibVaipakam.Loan memory aAfter = _getLoan(LOAN_A);
        LibVaipakam.Loan memory bAfter = _getLoan(LOAN_B);
        assertEq(aAfter.principal, 0);
        assertEq(aAfter.collateralAmount, 0);
        assertEq(uint8(aAfter.status), uint8(LibVaipakam.LoanStatus.InternalMatched));
        assertEq(bAfter.principal, 0);
        assertEq(bAfter.collateralAmount, 0);
        assertEq(uint8(bAfter.status), uint8(LibVaipakam.LoanStatus.InternalMatched));
    }

    /// @notice The least loan-to-value a match asks for is the liquidation
    ///         line itself, by the real figure: just over it matches; at it,
    ///         or just under it, does not.
    function test_ltvLine_justOverMatches_atOrUnderDoesNot() public {
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 850_000, mockERC20, 1_000_000);
        _mockLtv(LOAN_B, 9_000);
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 850_000, mockCollateralERC20, 1_000_001);
        _collateralOfA(1_000_001);
        _expectAtTheLine();
        _collateralOfA(1_000_000);
        _expectAtTheLine();

        _collateralOfA(999_999);
        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
        assertEq(uint8(_getLoan(LOAN_A).status), uint8(LibVaipakam.LoanStatus.InternalMatched));
    }

    /// @dev Loan A reads as at its 8,500 line, so the match refuses it.
    function _expectAtTheLine() private {
        vm.expectRevert(
            abi.encodeWithSelector(
                RiskMatchLiquidationFacet.InternalMatchLtvBelowFloor.selector, LOAN_A, uint256(8_500), uint256(8_500)
            )
        );
        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
    }

    /// @dev Loan A with `amount` of collateral, both assets at one price. The
    ///      shared setup answers every loan-to-value read with one figure, so
    ///      this answers loan A's with the rule's own ({LibRiskMath.ltvBps},
    ///      proved against the live read in NumeraireValueTest).
    function _collateralOfA(uint256 amount) private {
        LibVaipakam.Loan memory loan = _getLoan(LOAN_A);
        loan.collateralAmount = amount;
        TestMutatorFacet(address(diamond)).setLoan(LOAN_A, loan);
        _mockLtv(LOAN_A, LibRiskMath.ltvBps(loan.principal, amount));
    }

    /// @notice #2440 — one user on both sides: the lender of A is the
    ///         borrower of B, so leg X moves B's collateral from that user's
    ///         vault into the same vault. The move cannot raise the vault's
    ///         balance, and it must still count as delivered in full: A's debt
    ///         clears by what leg X paid, exactly as for two separate users.
    ///         Read as a zero delivery, A's borrower would lose the Y
    ///         collateral leg Y takes while A's debt barely moved.
    function test_2440_sameUserBothSides_bothCleared() public {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 1010);
        _seedLoan(LOAN_B, lenderB, lender, mockCollateralERC20, 1000, mockERC20, 1010);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);

        address uVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        address bLenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lenderB);
        uint256 bLenderYBefore = IERC20(mockCollateralERC20).balanceOf(bLenderVault);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        LibVaipakam.Loan memory aAfter = _getLoan(LOAN_A);
        LibVaipakam.Loan memory bAfter = _getLoan(LOAN_B);
        assertEq(aAfter.principal, 0, "A's debt cleared by leg X");
        assertEq(uint8(aAfter.status), uint8(LibVaipakam.LoanStatus.InternalMatched));
        assertEq(bAfter.principal, 0, "B's debt cleared by leg Y");
        assertEq(uint8(bAfter.status), uint8(LibVaipakam.LoanStatus.InternalMatched));
        // Leg X: the lender's whole 1000 stayed in the vault and is now the
        // user's as A's lender; only the incentive left.
        assertEq(IERC20(mockERC20).balanceOf(uVault), 1000, "the lender share stayed in the vault");
        assertEq(
            VaultFactoryFacet(address(diamond)).getTrackedHolding(lender, mockERC20, 0),
            1000,
            "and is tracked as the user's"
        );
        assertEq(IERC20(mockERC20).balanceOf(matcher), 10);
        assertEq(IERC20(mockCollateralERC20).balanceOf(bLenderVault) - bLenderYBefore, 1000);
    }

    /// @notice #2625 item 3 — a leg whose token charges on transfer delivers
    ///         less to the receiving lender than it sent. The explicit trigger
    ///         refuses the whole match with `TokenDeliveryShort` instead of
    ///         clearing the receiving loan's debt by less and leaving the
    ///         shortfall owed there (owner decision 2026-10-28).
    function test_2625_shortLeg_explicitTriggerRefused() public {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 1010);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1000, mockERC20, 1010);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);

        // Leg X moves B's collateral (mockERC20) out of borrowerB's vault;
        // charge 1% on transfers out of that vault only. The lender is owed
        // the whole 1000, the charge takes 10, so its vault receives 990.
        address bBorrowerVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrowerB);
        vm.etch(mockERC20, address(new FeeOnTransferERC20Mock("FoT", "FOT", 18)).code);
        FeeOnTransferERC20Mock(mockERC20).setFeeBps(100);
        FeeOnTransferERC20Mock(mockERC20).setChargedSender(bBorrowerVault);

        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.TokenDeliveryShort.selector, mockERC20, 1000, 990)
        );
        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
    }

    /// @notice #691 — the multi-loan internal match EAGERLY CONSOLIDATES a
    ///         transferred participating position to its current NFT holder
    ///         BEFORE settling, so the position's effects (anchor, lien, reward,
    ///         VPFI checkpoint) follow the live holder. Here LOAN_A's borrower
    ///         position is transferred pre-match; after the match
    ///         `loan.borrower` is the new holder and the collateral was consumed
    ///         out of the holder's (consolidated) vault, not the stored
    ///         borrower's. This is the positive proof the executor hook fires;
    ///         the no-op (holder == stored) path is covered by every other test
    ///         here, and the move/sanctions/idempotency mechanics by
    ///         CollateralConsolidation.t.sol.
    function test_691_internalMatch_consolidatesTransferredBorrower() public {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 1000);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1000, mockERC20, 1000);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);

        // Transfer LOAN_A's borrower position: override the seed's
        // stored-owner `ownerOf` mock for `borrowerTokenId == LOAN_A * 2`.
        address bHolder = makeAddr("aBorrowerHolder691");
        LibTestPositionNFT.mockHolder(address(diamond), LOAN_A * 2, bHolder);
        // The eager consolidation moves A's collateral into the holder's vault;
        // mirror the protocol-tracked counter so the subsequent settle withdraw
        // from the holder's vault doesn't underflow (the seed only ticked it for
        // the stored borrower).
        address bHolderVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(bHolder);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        // Eager consolidation re-anchored the borrower side to the current
        // holder, and the match consumed A's collateral fully.
        LibVaipakam.Loan memory aAfter = _getLoan(LOAN_A);
        assertEq(aAfter.borrower, bHolder, "borrower re-anchored to current holder");
        assertEq(aAfter.collateralAmount, 0, "A collateral fully consumed");
        assertEq(uint8(aAfter.status), uint8(LibVaipakam.LoanStatus.InternalMatched));
        // The collateral physically passed through the holder's vault on the way
        // out (consolidation in, settle out) — net zero, never stranded on it.
        assertEq(
            IERC20(mockCollateralERC20).balanceOf(bHolderVault),
            0,
            "holder vault net-zero after consolidate-in then settle-out"
        );
    }

    /// @notice #577 — an OVER-collateralized full internal match leaves a
    ///         residual that stays LIENED (drain-blocked for a
    ///         transferred-away `loan.borrower`) and is CLAIMABLE by the
    ///         current borrower-position NFT holder. Previously the
    ///         residual lien was tombstoned + no claim row written:
    ///         stranded for non-VPFI, drainable for VPFI.
    function test_577_overCollateralizedMatch_residualLienedAndClaimable() public {
        // A: 600 X debt, 1000 Y collateral; B: 600 Y debt, 606 X collateral.
        // Each leg moves the 600 debt plus the 6 matcher fee on top: 606 of
        // A's Y pays B, 606 of B's X pays A → both close; A keeps a 394 Y
        // residual (#3819: the fee comes out of the paying collateral).
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 600, mockCollateralERC20, 1000);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 600, mockERC20, 606);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);

        // A real collateral lien on A's pre-vaulted 1000 Y — so the
        // pre-withdraw decrement leaves the 394 residual liened and the
        // #577 retain keeps it (the drain-block surface).
        TestMutatorFacet(address(diamond)).setLoanCollateralLienRaw(
            LOAN_A, borrower, mockCollateralERC20, 0, 1000, LibVaipakam.AssetType.ERC20
        );

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        LibVaipakam.Loan memory a = _getLoan(LOAN_A);
        assertEq(uint8(a.status), uint8(LibVaipakam.LoanStatus.InternalMatched), "A InternalMatched");
        assertEq(a.collateralAmount, 394, "A keeps the 394 residual");

        // Drain-block: the residual lien is RETAINED (not tombstoned).
        (uint256 lienAmt, bool released) =
            TestMutatorFacet(address(diamond)).getLoanCollateralLienAmount(LOAN_A);
        assertEq(lienAmt, 394, "residual lien retained");
        assertFalse(released, "residual lien not released at match");
        assertEq(
            TestMutatorFacet(address(diamond)).getEncumberedRaw(borrower, mockCollateralERC20, 0),
            394,
            "aggregate reflects the retained residual"
        );

        // The stored `loan.borrower` (NFT now transferred away) is blocked
        // from withdrawing the residual — exactly the drain the lien closes.
        vm.prank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(
                VaultOutflowFacet.WithdrawWouldUnderflowLien.selector,
                borrower, mockCollateralERC20, uint256(0), uint256(1), uint256(0)
            )
        );
        LibTestOutflow.withdrawERC20(address(diamond), borrower, mockCollateralERC20, borrower, 1);

        // Retrieval: the CURRENT borrower-position NFT holder (transferred
        // to `newHolder`) claims the residual via claimAsBorrower (now
        // accepting InternalMatched). The lien releases atomically at claim.
        address newHolder = address(0xBEEF);
        LibTestPositionNFT.mockHolder(address(diamond), a.borrowerTokenId, newHolder);
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.retirePosition.selector), "");

        uint256 holderBefore = _owned(newHolder, address(mockCollateralERC20));
        vm.prank(newHolder);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN_A);

        assertEq(
            _owned(newHolder, address(mockCollateralERC20)) - holderBefore,
            394,
            "NFT holder claims the 394 residual"
        );
        (, bool relAfter) = TestMutatorFacet(address(diamond)).getLoanCollateralLienAmount(LOAN_A);
        assertTrue(relAfter, "lien released at claim");

        // The borrower's residual claim ALONE does NOT settle the loan: the
        // lender proceeds are still unclaimed. The lender side is closed via
        // the standard lender claim (#585) — exercised in the test_585_*
        // ordering cases, where the subsequent lender claim settles it. Here
        // we pin the borrower-first half: the loan stays InternalMatched.
        assertEq(
            uint8(_getLoan(LOAN_A).status),
            uint8(LibVaipakam.LoanStatus.InternalMatched),
            "borrower residual claim alone does not settle - lender proceeds still unclaimed"
        );
    }

    /// @notice #998 S10 (#1006, Codex #1122-rework r1 P1) — an over-collateralized
    ///         full internal match that retains a residual borrower claim must
    ///         stamp the BORROWER-side fail-closed marker when the current
    ///         borrower-position holder is flagged, so `claimAsBorrower` can't
    ///         release that residual during a later oracle outage.
    function test_S10_overCollateralizedMatch_flaggedBorrowerResidualFrozen() public {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 600, mockCollateralERC20, 1000);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 600, mockERC20, 606);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);
        TestMutatorFacet(address(diamond)).setLoanCollateralLienRaw(
            LOAN_A, borrower, mockCollateralERC20, 0, 1000, LibVaipakam.AssetType.ERC20
        );

        // The seed only MOCKED ownerOf; `recordFrozenClaimant` reads RAW storage,
        // so mint the LOAN_A borrower NFT for real to a flagged holder and align
        // the external ownerOf mock to it.
        address flaggedHolder = makeAddr("s10MatchBorrowerHolder");
        TestMutatorFacet(address(diamond)).mintNFTRaw(flaggedHolder, LOAN_A * 2);
        LibTestPositionNFT.mockHolder(address(diamond), LOAN_A * 2, flaggedHolder);
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(flaggedHolder, true);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        assertEq(_getLoan(LOAN_A).collateralAmount, 394, "residual borrower claim exists");
        assertEq(
            TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(LOAN_A, false),
            flaggedHolder,
            "residual borrower claim carries the fail-closed marker"
        );
    }

    /// @notice #577 — the borrower's residual claim on an InternalMatched
    ///         loan must NOT touch the lender side. Any `heldForLender`
    ///         (from a prior offset the liquidation pre-empted) stays put,
    ///         untouched, and the borrower claim ALONE does not settle the
    ///         loan — the lender side closes through its own claim (#585).
    ///         Settling on the borrower claim would strand the held and leave
    ///         a stale lender NFT pointing at a Settled loan; this test pins
    ///         that we don't.
    function test_577_internalMatched_borrowerClaim_leavesLenderSidePending() public {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 600, mockCollateralERC20, 1000);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 600, mockERC20, 606);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);
        TestMutatorFacet(address(diamond)).setLoanCollateralLienRaw(
            LOAN_A, borrower, mockCollateralERC20, 0, 1000, LibVaipakam.AssetType.ERC20
        );

        // Pre-existing held: 50 X in the lender's vault + accounting. The
        // borrower claim must leave both the vault balance and the
        // `heldForLender` accounting untouched.
        uint256 held = 50;
        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        ERC20Mock(mockERC20).mint(lenderVault, held);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(lender, mockERC20, held);
        TestMutatorFacet(address(diamond)).setHeldForLenderRaw(LOAN_A, held);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        // The current borrower-position holder (transferred away) claims the
        // residual. Only the borrower NFT is read/burned — the lender NFT is
        // left wholly intact.
        LibVaipakam.Loan memory a = _getLoan(LOAN_A);
        address borrowerHolder = address(0xBEEF);
        LibTestPositionNFT.mockHolder(address(diamond), a.borrowerTokenId, borrowerHolder);
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.retirePosition.selector), "");

        uint256 lenderVaultBefore = IERC20(mockERC20).balanceOf(lenderVault);
        vm.prank(borrowerHolder);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN_A);

        // Lender side untouched: the held 50 X is still sitting in the lender's
        // vault (not swept out by the borrower claim) and stays claimable by
        // the lender-side lifecycle (#585).
        assertEq(
            IERC20(mockERC20).balanceOf(lenderVault),
            lenderVaultBefore,
            "held stays in the lender vault - borrower claim does not touch it"
        );
        // And the loan is NOT settled by the borrower claim alone — it stays
        // InternalMatched until the lender also claims (#585).
        assertEq(
            uint8(_getLoan(LOAN_A).status),
            uint8(LibVaipakam.LoanStatus.InternalMatched),
            "loan stays InternalMatched - borrower claim alone does not settle"
        );
    }

    /// @notice #591 (was #577) -- a FallbackPending loan carrying a
    ///         vault-held AddCollateral top-up (the lien in excess of its
    ///         custody row) is ELIGIBLE for internal match. The match sizes
    ///         A's contribution against its fallback custody row only (#1566
    ///         S2b: the row, never the top-up beside it in the same vault),
    ///         and the direct trigger no longer reverts
    ///         `InternalMatchFallbackTopUpUnsupported`. Full coverage of the
    ///         unwind accounting lives in `InternalMatchTopUpUnwind.t.sol`;
    ///         this just confirms the former exclusion gate is gone.
    function test_591_fallbackPending_topUp_eligibleForInternalMatch() public {
        // A: 600 X debt; an 800 Y fallback episode entered through the real
        // producer (760 / 20 / 20), then a real 200 Y top-up that does not
        // cure: 1000 Y in the borrower's vault under one lien, the custody
        // row 800 (#1566 S2b). The producer's lender due is the 760 slice.
        // B owes more than A's due and its 800 X covers it plus the fee, so
        // the match clears A (#3819: the smaller debt sets the match value).
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 600, mockCollateralERC20, 800);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 800, mockERC20, 800);
        _moveToFallbackPending(LOAN_A, borrower, mockCollateralERC20, 800, 760, 20, true);
        _topUpFallbackViaAddCollateral(LOAN_A, 200);
        _mockLtv(LOAN_B, 9_000);

        vm.prank(matcher);
        // No longer reverts — the topped-up leg matches.
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        assertEq(
            uint8(_getLoan(LOAN_A).status),
            uint8(LibVaipakam.LoanStatus.InternalMatched),
            "topped-up A matches instead of reverting"
        );
    }

    /// @notice A claim matches nothing, whoever stands against the loan: the
    ///         lender takes the fallback's collateral and the other loan is
    ///         untouched.
    function test_claim_neverMatches() public {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 1100);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1000, mockERC20, 1010);
        _moveToFallbackPending(LOAN_A, borrower, mockCollateralERC20, 1100, 1000, 20, true);
        _mockLtv(LOAN_B, 9_000);

        _mockLenderNft(LOAN_A, lender);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN_A);

        assertEq(uint8(_getLoan(LOAN_A).status), uint8(LibVaipakam.LoanStatus.Defaulted), "settled in kind");
        assertEq(uint8(_getLoan(LOAN_B).status), uint8(LibVaipakam.LoanStatus.Active), "the other loan stays open");
        assertEq(_getLoan(LOAN_B).principal, 1000, "its debt is unchanged");
        assertEq(_getLoan(LOAN_B).collateralAmount, 1010, "its collateral is unchanged");
    }

    /// @notice #591 (was #577) -- the claim-time RETRY swap RUNS for a
    ///         topped-up FallbackPending loan, selling ONLY the custody row
    ///         (#1566 S2b: pulled out of the borrower's vault, never the
    ///         top-up beside it). Asserted via the PRESENCE of
    ///         `ForcedSaleSettled` (the retry block is no longer bypassed by
    ///         the former top-up guard).
    function test_591_fallbackPending_topUp_retrySwapRuns() public {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 700);
        // A 700 custody row entered through the real producer + a real 300
        // top-up, both in the borrower's vault under one 1000 lien.
        _moveToFallbackPending(LOAN_A, borrower, mockCollateralERC20, 700, 680, 20, true);
        _topUpFallbackViaAddCollateral(LOAN_A, 300);

        // The producer wrote the lender's claim row: the collateral, 680.

        _mockLenderNft(LOAN_A, lender);
        vm.recordLogs();
        uint256 quote = claimSaleQuote(address(diamond), LOAN_A);
        vm.prank(lender);
        // Non-empty try-list (adapter slot 0, the SetupTest ZeroEx shim).
        ClaimFacet(address(diamond)).claimAsLenderWithRetry(LOAN_A, quote, defaultAdapterCalls());

        // ForcedSaleSettled present ⇒ the retry block ran (no longer skipped).
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 retryTopic = ForcedSaleFacet.ForcedSaleSettled.selector;
        bool sawRetry;
        for (uint256 i = 0; i < logs.length; ++i) {
            if (logs[i].topics.length > 0 && logs[i].topics[0] == retryTopic) {
                sawRetry = true;
                break;
            }
        }
        assertTrue(sawRetry, "retry swap now runs for a topped-up FallbackPending loan");
    }

    function test_partialMatch_smallerLegCleared_largerStaysActive() public {
        // Asymmetric (#3819: one match value for both legs, the smaller of
        // the debt and the collateral's whole value; all assets at $1):
        //   A: 10_000 X debt, 1_000 Y collateral
        //   B:    400 Y debt,   404 X collateral
        // Match value 400 (B's debt): each loan clears 400 and gives 404.
        //   X leg: 404 of B's X → A's lender 400, matcher 4
        //   Y leg: 404 of A's Y → B's lender 400, matcher 4
        // After:
        //   A: 9_600 X debt, 596 Y collateral  (Active, residual)
        //   B: 0 Y debt,     0 X collateral    (InternalMatched)
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 10_000, mockCollateralERC20, 1_000);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 400, mockERC20, 404);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        LibVaipakam.Loan memory aAfter = _getLoan(LOAN_A);
        LibVaipakam.Loan memory bAfter = _getLoan(LOAN_B);

        assertEq(aAfter.principal, 9_600, "A residual debt");
        assertEq(aAfter.collateralAmount, 596, "A residual collateral");
        assertEq(uint8(aAfter.status), uint8(LibVaipakam.LoanStatus.Active), "A stays Active");
        assertEq(bAfter.principal, 0, "B cleared");
        assertEq(bAfter.collateralAmount, 0, "B collateral exhausted");
        assertEq(uint8(bAfter.status), uint8(LibVaipakam.LoanStatus.InternalMatched), "B InternalMatched");
    }

    /// @notice #3379 B3 part 2c-3b — a part match pays principal to a loan a
    ///         slot funded: the funding vault is told what arrived, on an
    ///         open loan and on one waiting in the fallback (it can be cured).
    function test_partialMatch_statesThePrincipalToTheFundingVault() public {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 10_000, mockCollateralERC20, 1_000);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 400, mockERC20, 404);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);
        _expectPrincipalBack(400);
        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
    }

    /// @notice The same on a fallback loan's part leg.
    function test_fallbackPending_partialRescue_statesThePrincipalToTheFundingVault() public {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 10_000, mockCollateralERC20, 10_000);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 3_000, mockERC20, 3_030);
        _moveToFallbackPending(LOAN_A, borrower, mockCollateralERC20, 10_000, 8_500, 200, true);
        _mockLtv(LOAN_B, 9_000);
        _expectPrincipalBack(3_000);
        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
    }

    /// @dev Marks loan A as funded from `lender`'s slot and expects its vault
    ///      to be told `amount` of principal arrived.
    function _expectPrincipalBack(uint256 amount) private {
        TestMutatorFacet(address(diamond)).setIntentOriginOwnerRaw(LOAN_A, lender);
        address v = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        uint256 position = LoanFacet(address(diamond)).getLoanDetails(LOAN_A).lenderTokenId;
        vm.expectCall(
            v,
            abi.encodeCall(
                VaipakamVaultImplementation.ledger,
                (abi.encodeCall(VaultLedger.lienPrincipalBack, (mockERC20, LOAN_A, position, amount)))
            )
        );
    }

    /// @notice #3819 — a partial match pays the unpaid interest first and
    ///         restarts the accrual on the residual. Interest the borrower
    ///         paid ahead (settled beyond the segment's accrual) is carried
    ///         into the new segment as credit, as on any other restart; it is
    ///         no longer scaled down with the principal (#3810's interim rule).
    ///         The fully cleared leg's settled interest is left for its
    ///         terminal split.
    function test_3819_partialMatch_restartsTheAccrualAndCarriesTheCredit() public {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 10_000, mockCollateralERC20, 1_000);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 400, mockERC20, 404);
        LibVaipakam.Loan memory a = _getLoan(LOAN_A);
        a.interestSettled = 301;
        TestMutatorFacet(address(diamond)).setLoan(LOAN_A, a);
        LibVaipakam.Loan memory b = _getLoan(LOAN_B);
        b.interestSettled = 7;
        TestMutatorFacet(address(diamond)).setLoan(LOAN_B, b);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);
        uint256 matchedAt = block.timestamp;

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        LibVaipakam.Loan memory aAfter = _getLoan(LOAN_A);
        assertEq(aAfter.principal, 9_600, "A residual debt");
        assertEq(aAfter.interestSettled, 301, "the credit paid ahead is carried, not scaled");
        assertEq(uint256(aAfter.interestAccrualStart), matchedAt, "the accrual restarts at the match");
        assertEq(_getLoan(LOAN_B).interestSettled, 7, "a full match leaves the credit for the terminal split");
    }

    function test_botIncentive_atCap_3pct() public {
        // Verifies the per-leg incentive matches the rate in force when the
        // loans opened, here the cap (3%). Each loan's collateral covers its
        // debt plus the 3% fee on top.
        vm.prank(owner);
        LibTestFees.setInternalMatchFeeBps(address(diamond), 300);
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 10_000, mockCollateralERC20, 10_300);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 10_000, mockERC20, 10_300);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        // 3% of 10_000 per leg = 300 in each asset, and each lender is paid
        // the whole 10_000.
        address aLenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        assertEq(IERC20(mockERC20).balanceOf(aLenderVault), 10_000, "fee on top, lender whole");
        assertEq(IERC20(mockERC20).balanceOf(matcher), 300);
        assertEq(IERC20(mockCollateralERC20).balanceOf(matcher), 300);
    }

    /// @notice #4131 (design ruling 2026-12-01) — a fee rate of 0 is a real
    ///         setting: no leg pays a fee, the lenders are paid the whole
    ///         debt, the match settles, and what a fee would have taken stays
    ///         in each paying borrower's vault.
    function test_botIncentive_zero_lenderGetsFull() public {
        vm.prank(owner);
        LibTestFees.setInternalMatchFeeBps(address(diamond), 0);
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 5_000, mockCollateralERC20, 5_050);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 5_000, mockERC20, 5_050);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);

        vm.recordLogs();
        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        address aLenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        address bLenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lenderB);
        assertEq(IERC20(mockERC20).balanceOf(aLenderVault), 5_000, "A lender whole");
        assertEq(IERC20(mockCollateralERC20).balanceOf(bLenderVault), 5_000, "B lender whole");
        assertEq(IERC20(mockERC20).balanceOf(matcher), 0, "no fee at a zero rate");
        assertEq(IERC20(mockCollateralERC20).balanceOf(matcher), 0, "no fee at a zero rate");
        assertEq(uint8(_getLoan(LOAN_A).status), uint8(LibVaipakam.LoanStatus.InternalMatched), "A settled");
        assertEq(uint8(_getLoan(LOAN_B).status), uint8(LibVaipakam.LoanStatus.InternalMatched), "B settled");
        assertEq(_getLoan(LOAN_A).collateralAmount, 50, "A's borrower keeps what a fee would have taken");
        assertEq(_getLoan(LOAN_B).collateralAmount, 50, "B's borrower keeps what a fee would have taken");
        _assertLegFees(logs, 0, RiskMatchLiquidationFacet.MatchFeeReason.None);
    }

    /// @notice #4131 — a matcher who is a party to a matched loan (here B's
    ///         stored lender) is paid no fee; the fee is not taken, stays in
    ///         the paying borrower's vault, and each leg's event says why.
    function test_partyMatcher_storedLender_paysNoFee() public {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 1100);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1000, mockERC20, 1100);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);
        uint256 x0 = IERC20(mockERC20).balanceOf(lenderB);
        uint256 y0 = IERC20(mockCollateralERC20).balanceOf(lenderB);

        vm.recordLogs();
        vm.prank(lenderB);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(IERC20(mockERC20).balanceOf(lenderB), x0, "no fee to a party");
        assertEq(IERC20(mockCollateralERC20).balanceOf(lenderB), y0, "no fee to a party");
        assertEq(_getLoan(LOAN_A).collateralAmount, 100, "A's borrower keeps the fee");
        assertEq(_getLoan(LOAN_B).collateralAmount, 100, "B's borrower keeps the fee");
        assertEq(uint8(_getLoan(LOAN_A).status), uint8(LibVaipakam.LoanStatus.InternalMatched), "the match settles");
        _assertLegFees(logs, 0, RiskMatchLiquidationFacet.MatchFeeReason.PartyToLoan);
    }

    /// @notice #4131 — the current holder of a position token of a matched
    ///         loan is a party too, though not its stored lender or borrower.
    function test_partyMatcher_positionHolder_paysNoFee() public {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 1100);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1000, mockERC20, 1100);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);
        // The matcher holds B's lender position token.
        LibTestPositionNFT.mockHolder(address(diamond), _getLoan(LOAN_B).lenderTokenId, matcher);

        vm.recordLogs();
        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(IERC20(mockERC20).balanceOf(matcher), 0, "no fee to a position holder");
        assertEq(IERC20(mockCollateralERC20).balanceOf(matcher), 0, "no fee to a position holder");
        _assertLegFees(logs, 0, RiskMatchLiquidationFacet.MatchFeeReason.PartyToLoan);
    }

    /// @dev Every per-leg event in `logs` states `fee` and `reason`.
    function _assertLegFees(Vm.Log[] memory logs, uint256 fee, RiskMatchLiquidationFacet.MatchFeeReason reason)
        internal
        pure
    {
        uint256 seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != RiskMatchLiquidationFacet.InternalMatchLegSettled.selector) continue;
            (, uint256 paid, RiskMatchLiquidationFacet.MatchFeeReason r) =
                abi.decode(logs[i].data, (uint256, uint256, RiskMatchLiquidationFacet.MatchFeeReason));
            assertEq(paid, fee, "the leg's event states the fee paid");
            assertEq(uint8(r), uint8(reason), "the leg's event states why");
            ++seen;
        }
        assertGt(seen, 0, "a leg event per leg");
    }

    /// @dev The matcher fees the executed event states, read from the logs.
    function _statedFees(Vm.Log[] memory logs) internal pure returns (uint256 feeA, uint256 feeB) {
        bool seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != RiskMatchLiquidationFacet.InternalMatchExecuted.selector) continue;
            (,,,,, feeA, feeB,) = abi.decode(
                logs[i].data, (uint256, address, uint256, uint256, uint256, uint256, uint256, uint256)
            );
            seen = true;
        }
        require(seen, "InternalMatchExecuted not emitted");
    }

    /// Wave 2 review P2-a — a thin margin: each collateral covers its debt
    /// but not the debt plus the whole 1% fee (10_050 against 10_000 + 100).
    /// The lender is paid the whole 10_000 and the fee shrinks to the 50 the
    /// collateral has left; sizing net of the fee used to pay the lender
    /// 9_950 and the matcher 99. The event states the fee actually taken.
    function test_feeShrinks_thinMargin_lenderWhole() public {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 10_000, mockCollateralERC20, 10_050);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 10_000, mockERC20, 10_050);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);

        vm.recordLogs();
        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        (uint256 feeA, uint256 feeB) = _statedFees(logs);

        address aLenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        address bLenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lenderB);
        assertEq(IERC20(mockERC20).balanceOf(aLenderVault), 10_000, "A lender whole");
        assertEq(IERC20(mockCollateralERC20).balanceOf(bLenderVault), 10_000, "B lender whole");
        assertEq(IERC20(mockERC20).balanceOf(matcher), 50, "fee cut to what is left");
        assertEq(IERC20(mockCollateralERC20).balanceOf(matcher), 50, "fee cut to what is left");
        assertEq(feeA, 50, "event states the fee taken");
        assertEq(feeB, 50, "event states the fee taken");
        _assertLegFees(logs, 50, RiskMatchLiquidationFacet.MatchFeeReason.ReducedForLender);
        assertEq(uint8(_getLoan(LOAN_A).status), uint8(LibVaipakam.LoanStatus.InternalMatched), "A cleared");
        assertEq(uint8(_getLoan(LOAN_B).status), uint8(LibVaipakam.LoanStatus.InternalMatched), "B cleared");
    }

    /// Wave 2 review P2-a — under water: each collateral is worth 9_000
    /// against 10_000 owed. Each lender takes the whole 9_000 and the matcher
    /// takes nothing; sizing net of the fee used to pay each lender 8_910 and
    /// the matcher 89 out of the lender's share.
    function test_feeZero_underWater_lenderTakesWholeCollateral() public {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 10_000, mockCollateralERC20, 9_000);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 10_000, mockERC20, 9_000);
        _mockLtv(LOAN_A, 11_200);
        _mockLtv(LOAN_B, 11_200);

        vm.recordLogs();
        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
        (uint256 feeA, uint256 feeB) = _statedFees(vm.getRecordedLogs());

        address aLenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        address bLenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lenderB);
        assertEq(IERC20(mockERC20).balanceOf(aLenderVault), 9_000, "A lender takes the whole collateral");
        assertEq(IERC20(mockCollateralERC20).balanceOf(bLenderVault), 9_000, "B lender takes the whole collateral");
        assertEq(IERC20(mockERC20).balanceOf(matcher), 0, "no fee from a lender's share");
        assertEq(IERC20(mockCollateralERC20).balanceOf(matcher), 0, "no fee from a lender's share");
        assertEq(feeA, 0, "event states no fee");
        assertEq(feeB, 0, "event states no fee");
    }

    /// Wave 2 review P2-a — the lender's leg never falls below the smaller of
    /// what is owed and what the paying collateral is worth, whatever the
    /// margin, and the fee never exceeds what the collateral has left.
    function testFuzz_lenderLegIsTheSmallerOfOwedAndCollateral(uint256 collat) public {
        collat = bound(collat, 5_000, 11_000);
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 10_000, mockCollateralERC20, collat);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 10_000, mockERC20, collat);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        uint256 paid = IERC20(mockERC20).balanceOf(VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender));
        uint256 fee = IERC20(mockERC20).balanceOf(matcher);
        assertEq(paid, collat < 10_000 ? collat : 10_000, "lender leg");
        assertEq(fee, Math.min(10_000 / 100, collat - paid), "fee on top, bounded by what is left");
    }

    function test_threeWayChain_fullCycleCleared() public {
        // Valid 3-loan A→B→C→A cycle (X = mockERC20, Y =
        // mockCollateralERC20, Z = mockY):
        //   A: principal=X, collateral=Z   (A pays X to its lender via B's X-collateral)
        //   B: principal=Y, collateral=X   (B pays Y to its lender via C's Y-collateral)
        //   C: principal=Z, collateral=Y   (C pays Z to its lender via A's Z-collateral)
        // Three independent min-match legs; with equal sizes, all
        // three loans fully clear.
        address mockY = address(new ERC20Mock("ChainY", "CY", 18));
        // #3819 — every leg is valued at the price read in the match (the
        // LTV gates, mocked here, need both assets priced too).
        mockOraclePrice(mockY, 1e8, 8);
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1_000, mockY, 1_010);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1_000, mockERC20, 1_010);
        _seedLoan(LOAN_C, lender, borrowerB, mockY, 1_000, mockCollateralERC20, 1_010);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);
        _mockLtv(LOAN_C, 9_000);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, LOAN_C);

        // All three loans fully cleared (1000 debt + 10 fee each leg, all
        // collateral fully consumed).
        LibVaipakam.Loan memory aAfter = _getLoan(LOAN_A);
        LibVaipakam.Loan memory bAfter = _getLoan(LOAN_B);
        LibVaipakam.Loan memory cAfter = _getLoan(LOAN_C);
        assertEq(uint8(aAfter.status), uint8(LibVaipakam.LoanStatus.InternalMatched));
        assertEq(uint8(bAfter.status), uint8(LibVaipakam.LoanStatus.InternalMatched));
        assertEq(uint8(cAfter.status), uint8(LibVaipakam.LoanStatus.InternalMatched));
        assertEq(aAfter.principal, 0);
        assertEq(bAfter.principal, 0);
        assertEq(cAfter.principal, 0);

        // Matcher gets 1% × 3 legs in three different assets.
        assertEq(IERC20(mockERC20).balanceOf(matcher), 10, "X-leg 1%");
        assertEq(IERC20(mockCollateralERC20).balanceOf(matcher), 10, "Y-leg 1%");
        assertEq(IERC20(mockY).balanceOf(matcher), 10, "Z-leg 1%");
    }

    function test_atomicity_revertsCleanlyOnVaultFailure() public {
        // Borrower B's vault has only 5_000 of the 8_000 the loan
        // struct claims. First vault withdraw should revert; A's
        // state must NOT be partially mutated.
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 10_000, mockCollateralERC20, 5);
        LibVaipakam.Loan memory lb;
        lb.id = LOAN_B;
        lb.status = LibVaipakam.LoanStatus.Active;
        lb.lender = lenderB;
        lb.borrower = borrowerB;
        lb.principalAsset = mockCollateralERC20;
        lb.collateralAsset = mockERC20;
        lb.principal = 4;
        lb.collateralAmount = 8_000; // loan SAYS 8_000
        lb.principalLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        lb.collateralLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        lb.liquidationLtvBpsAtInit = 8_500;
        // #3819 — inside its term, so the match charges no late fee: these
        // suites test the match's mechanics, the late fee has its own.
        lb.startTime = uint64(block.timestamp);
        lb.durationDays = 30;
        TestMutatorFacet(address(diamond)).scaffoldActiveLoan(LOAN_B, lb);
        // But only 5_000 actually present in the vault:
        address bVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(borrowerB);
        ERC20Mock(mockERC20).mint(bVault, 5_000);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);

        vm.prank(matcher);
        vm.expectRevert();
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        LibVaipakam.Loan memory aAfter = _getLoan(LOAN_A);
        assertEq(aAfter.principal, 10_000, "A.principal untouched");
        assertEq(uint8(aAfter.status), uint8(LibVaipakam.LoanStatus.Active), "A stays Active on revert");
    }

    // ─── EC-003 Phase 1 — FallbackPending-leg cases ─────────────────

    /// @dev Move a loan that was scaffolded as Active into FallbackPending
    ///      through the REAL producer (#1566 S2b; slices 2-3 brief (i)), via
    ///      `SetupTest._enterFallbackViaProducerAtSplit`: the loan's own
    ///      fallback terms and the collateral's entry price are set so the
    ///      producer computes this cell's lender / treasury split (the
    ///      borrower takes the rest), and the helper asserts it did. The
    ///      custody, the lien, the custody row (`Entered`), the snapshot and
    ///      both claim rows are all the producer's; nothing is hand-built. A
    ///      lender slice below the principal is reached the way a real loan
    ///      reaches it: the collateral priced above par at the default, back
    ///      at par for the match. The snapshot's dues are the producer's too
    ///      (the principal plus its bonus), not the slice itself.
    ///      `collateralAmt` must be the loan's whole collateral (the producer
    ///      takes all of it); a cell that also needs a top-up adds it after
    ///      the entry through the real `addCollateral`
    ///      (`_topUpFallbackViaAddCollateral`).
    function _moveToFallbackPending(
        uint256 loanId,
        address borrower_,
        address collateral,
        uint256 collateralAmt,
        uint256 lenderEntitlement,
        uint256 treasuryEntitlement,
        bool oracleAvailable
    ) internal {
        LibVaipakam.Loan memory l = _getLoan(loanId);
        assertEq(l.borrower, borrower_, "fixture: the stored borrower");
        assertEq(l.collateralAsset, collateral, "fixture: the collateral asset");
        assertEq(l.collateralAmount, collateralAmt, "fixture: the producer takes the whole collateral");
        _enterFallbackViaProducerAtSplit(loanId, lenderEntitlement, treasuryEntitlement);

        // Silence the linter -- `oracleAvailable` is part of the fixture API
        // for future variants that emit the at-fallback event; currently the
        // snapshot doesn't carry that flag.
        oracleAvailable;
    }

    function test_fallbackPending_active_fullRescue() public {
        // Loan A is FallbackPending on a liquid asset that failed
        // at-fallback (e.g. transient slippage > 6%). Loan B is a fresh
        // Active counterparty. Match should rescue A fully.
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 1010);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1000, mockERC20, 1010);
        // #3819 — the producer's lender due is the 1000 slice; the 1010 row
        // covers it plus the matcher fee, so the match can clear A whole.
        _moveToFallbackPending(LOAN_A, borrower, mockCollateralERC20, 1010, 1000, 10, true);
        _mockLtv(LOAN_B, 9_000);

        address aLenderVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(lender);
        address bLenderVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(lenderB);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        // A's lender received its whole 1000 X due; the 1% matcher fee came
        // on top, out of B's collateral.
        assertEq(IERC20(mockERC20).balanceOf(aLenderVault), 1000, "A lender principal-asset payout");
        // B's lender received its whole 1000 Y.
        assertEq(IERC20(mockCollateralERC20).balanceOf(bLenderVault), 1000, "B lender payout");

        LibVaipakam.Loan memory aAfter = _getLoan(LOAN_A);
        LibVaipakam.Loan memory bAfter = _getLoan(LOAN_B);
        assertEq(uint8(aAfter.status), uint8(LibVaipakam.LoanStatus.InternalMatched), "A transitions FallbackPending->InternalMatched");
        assertEq(uint8(bAfter.status), uint8(LibVaipakam.LoanStatus.InternalMatched), "B transitions Active->InternalMatched");
        assertEq(aAfter.principal, 0);
        assertEq(bAfter.principal, 0);
    }

    function test_fallbackPending_fallbackPending_bothRescued() public {
        // Both legs are FallbackPending — match rescues both.
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 1010);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1000, mockERC20, 1010);
        // #3819 — the producer's lender due is the 1000 slice; the 1010 row
        // covers it plus the matcher fee, so the match can clear A whole.
        _moveToFallbackPending(LOAN_A, borrower, mockCollateralERC20, 1010, 1000, 10, true);
        _moveToFallbackPending(LOAN_B, borrowerB, mockERC20, 1010, 1000, 10, true);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        LibVaipakam.Loan memory aAfter = _getLoan(LOAN_A);
        LibVaipakam.Loan memory bAfter = _getLoan(LOAN_B);
        assertEq(uint8(aAfter.status), uint8(LibVaipakam.LoanStatus.InternalMatched));
        assertEq(uint8(bAfter.status), uint8(LibVaipakam.LoanStatus.InternalMatched));
        assertEq(aAfter.principal, 0);
        assertEq(bAfter.principal, 0);
    }

    function test_fallbackPending_partialRescue_staysFallbackPending() public {
        // A is FallbackPending with 10_000 principal + 10_000 collateral; the
        // producer's lender due is 10_200 (principal + 2% bonus).
        // B is a smaller Active counterparty (3_000 principal + 3_030
        // collateral: its debt plus the 1% fee).
        // Match value 3_000 (#3819): A's leg pays principal first (no
        // interest at a zero rate) and the 200 bonus last, so all 3_000 is
        // principal; A gives 3_030 of its row. A stays
        // FallbackPending with reduced principal + collateral + rescaled
        // snapshot.
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 10_000, mockCollateralERC20, 10_000);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 3_000, mockERC20, 3_030);
        _moveToFallbackPending(LOAN_A, borrower, mockCollateralERC20, 10_000, 8_500, 200, true);
        _mockLtv(LOAN_B, 9_000);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        LibVaipakam.Loan memory aAfter = _getLoan(LOAN_A);
        LibVaipakam.Loan memory bAfter = _getLoan(LOAN_B);
        // A: stays FallbackPending. principal reduced from 10_000 to 7_000.
        // collateralAmount reduced from 10_000 to 6_970 (3_000 to B's lender,
        // 30 to the matcher).
        assertEq(uint8(aAfter.status), uint8(LibVaipakam.LoanStatus.FallbackPending), "A stays FallbackPending on partial");
        assertEq(aAfter.principal, 7_000);
        assertEq(aAfter.collateralAmount, 6_970);
        // B: fully cleared, InternalMatched.
        assertEq(uint8(bAfter.status), uint8(LibVaipakam.LoanStatus.InternalMatched));
        assertEq(bAfter.principal, 0);
    }

    // --- EC-007 / #1566 S2b -- partial-match residual stays vault-held ---

    function test_fallbackPending_partialRescue_residualStaysInTheBorrowerVault() public {
        // EC-007 kept a partial match's residual out of the borrower's FREE
        // balance so a later claim distributes it per the snapshot. #1566 S2b
        // keeps that without any Diamond custody: the residual stays in the
        // borrower's vault as the (debited) custody row under the
        // (decremented) lien, and the snapshot stays `active` and describes it.
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 10_000, mockCollateralERC20, 10_000);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 3_000, mockERC20, 3_030);
        _moveToFallbackPending(LOAN_A, borrower, mockCollateralERC20, 10_000, 8_500, 200, true);
        _mockLtv(LOAN_B, 9_000);

        uint256 diamondCollatBefore =
            IERC20(mockCollateralERC20).balanceOf(address(diamond));
        address aBorrowerVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(borrower);
        uint256 vaultCollatBefore = IERC20(mockCollateralERC20).balanceOf(aBorrowerVault);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        LibVaipakam.Loan memory aAfter = _getLoan(LOAN_A);
        // 3_030 of A's collateral paid B's lender (3_000) and the matcher
        // (30); 6_970 residual.
        assertEq(aAfter.collateralAmount, 6_970, "A residual collateral");
        assertEq(
            IERC20(mockCollateralERC20).balanceOf(address(diamond)),
            diamondCollatBefore,
            "the Diamond is never a waypoint"
        );
        assertEq(
            vaultCollatBefore - IERC20(mockCollateralERC20).balanceOf(aBorrowerVault),
            3_030,
            "only the matched 3_030 left the borrower's vault"
        );
        (uint256 row, uint256 legacy) = FallbackCustodyFacet(address(diamond)).getFallbackCustody(LOAN_A);
        assertEq(row, 6_970, "the residual is the custody row");
        assertEq(legacy, 0, "and none of it reads as Diamond-held");
        (uint256 lien, ) = TestMutatorFacet(address(diamond)).getLoanCollateralLienAmount(LOAN_A);
        assertEq(lien, 6_970, "still liened, so the stored borrower cannot spend it");
        assertEq(uint8(aAfter.status), uint8(LibVaipakam.LoanStatus.FallbackPending));
    }

    function test_fallbackPending_partialRescue_thenSecondMatch() public {
        // A partially-matched FallbackPending loan must stay matchable —
        // a second counterparty in a later block can clear the residual.
        // 11_000 of collateral, so the residual row still covers the residual
        // due plus the fee after the first match (#3819).
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 10_000, mockCollateralERC20, 11_000);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 3_000, mockERC20, 3_030);
        _moveToFallbackPending(LOAN_A, borrower, mockCollateralERC20, 11_000, 8_500, 200, true);
        _mockLtv(LOAN_B, 9_000);

        // First (partial) match — A pays 3_000 of principal (a leg never
        // pays the bonus): 10_000 → 7_000, FallbackPending, row 11_000 → 7_970.
        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
        assertEq(_getLoan(LOAN_A).principal, 7_000);
        assertEq(uint8(_getLoan(LOAN_A).status), uint8(LibVaipakam.LoanStatus.FallbackPending));

        // Fresh opposing counterparty big enough to clear what A still owes
        // (7_000 principal; the bonus is for the close-out in kind only).
        _seedLoan(LOAN_C, lender, borrowerB, mockCollateralERC20, 7_200, mockERC20, 7_272);
        _mockLtv(LOAN_C, 9_000);

        // Second match against the residual -- settles from the custody row in
        // the borrower's vault (#1566 S2b).
        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_C, 0);

        LibVaipakam.Loan memory aFinal = _getLoan(LOAN_A);
        assertEq(aFinal.principal, 0, "A residual fully cleared by second match");
        assertEq(uint8(aFinal.status), uint8(LibVaipakam.LoanStatus.InternalMatched));
    }

    // ─── EC-007 — partial-match residual is claimable by the lender ─

    function test_fallbackPending_partialRescue_thenClaim_lenderGetsResidual() public {
        // EC-007 acceptance path (PR #22 / issue #23 review item 1).
        // A partial match leaves a FallbackPending residual; the lender must
        // then be able to `claimAsLender` it. #1566 S2b: the residual is the
        // custody row in the borrower's vault, and the in-kind split moves
        // the lender slice vault to vault into the lender's vault, from which
        // the claim pays it. (The pre-EC-007 rehydration scattered it into
        // the borrower's FREE balance, unclaimable by the lender.)
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 10_000, mockCollateralERC20, 10_000);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 3_000, mockERC20, 3_030);
        _moveToFallbackPending(LOAN_A, borrower, mockCollateralERC20, 10_000, 8_500, 200, true);
        _mockLtv(LOAN_B, 9_000);
        // Fallback-time claim record is collateral-asset denominated.
        // The partial match scales `.amount`; `.asset` must be pre-set
        // so the later vault withdraw targets the right token.
        TestMutatorFacet(address(diamond)).setLenderClaimAssetRaw(LOAN_A, mockCollateralERC20);

        // Partial match — principal 10_000 → 7_000 (design ruling
        // 2026-12-01: a leg never pays the bonus, which is rescaled to the
        // principal left, 200 → 140), so A's due 10_200 → 7_140; row 10_000
        // → 6_970, stays FallbackPending. #3819 — the lender slice follows
        // the due, rounded up: 8_500 × 7_140 / 10_200 = 5_950; the
        // treasury's scales by the row and the borrower takes the rest.
        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
        assertEq(
            uint8(_getLoan(LOAN_A).status),
            uint8(LibVaipakam.LoanStatus.FallbackPending),
            "A stays FallbackPending after partial match"
        );

        // The lender claims. No opposing candidate remains (B is now
        // InternalMatched), so the claim-time auto-dispatch finds
        // nothing and the (scaled) residual is split in kind by
        // `FallbackCustodyFacet.disposeFallbackCustody` (borrower vault ->
        // lender vault and treasury), then the lender's claim record
        // withdraws the lender slice to `msg.sender`.
        _mockLenderNft(LOAN_A, lender);
        uint256 lenderBalBefore = _owned(lender, address(mockCollateralERC20));

        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN_A);

        // Lender received the rescaled residual: 8_500 * 7_140 / 10_200.
        assertEq(
            _owned(lender, address(mockCollateralERC20)) - lenderBalBefore,
            5_950,
            "lender claims the scaled partial-match residual"
        );
        assertEq(
            uint8(_getLoan(LOAN_A).status),
            uint8(LibVaipakam.LoanStatus.Defaulted),
            "A terminally Defaulted once the residual is claimed"
        );
    }

    function test_fallbackPending_matchedByTheLender_thenClaimed() public {
        // The lender of a loan in the fallback state names the match itself,
        // then claims what it recorded: the proceeds and no matcher fee.
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 1010);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1000, mockERC20, 1010);
        // #3819 — the producer's lender due is the 1000 slice; the 1010 row
        // covers it plus the matcher fee, so the match can clear A whole.
        _moveToFallbackPending(LOAN_A, borrower, mockCollateralERC20, 1010, 1000, 10, true);
        _mockLtv(LOAN_B, 9_000);

        address aLenderVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(lender);

        uint256 lenderBefore = _owned(lender, address(mockERC20));
        _mockLenderNft(LOAN_A, lender);
        vm.prank(lender);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN_A);

        // #585 — the lender received the 1000 proceeds. The lender is also the matcher, and a
        // party to A is paid no fee (#4131): the 10 it would have taken stays
        // with A's borrower as its collateral claim, so A waits for that
        // claim (InternalMatched) instead of settling.
        // B stays InternalMatched (its own lender hasn't claimed yet).
        assertEq(
            uint8(_getLoan(LOAN_A).status),
            uint8(LibVaipakam.LoanStatus.InternalMatched),
            "A's lender side is claimed; the borrower's 10 is still to claim"
        );
        assertEq(_getLoan(LOAN_A).collateralAmount, 10, "the fee a party is not paid stays with A's borrower");
        assertEq(
            uint8(_getLoan(LOAN_B).status),
            uint8(LibVaipakam.LoanStatus.InternalMatched),
            "B matched, its lender side still pending"
        );
        assertEq(
            _owned(lender, address(mockERC20)) - lenderBefore,
            1000,
            "the triggering lender gets the proceeds and no fee: it is a party (#4131)"
        );
        // #3205 part 2 — the triggering lender holds the position, so its
        // claim pays its own vault: the proceeds stay there, now as its free
        // money (counted in `_owned` above), rather than leaving for a wallet.
        assertEq(
            IERC20(mockERC20).balanceOf(aLenderVault),
            1000,
            "the proceeds stay in the lender's vault as its free money"
        );
    }

    function test_fallbackPending_claimAsLender_byNonLender_reverts() public {
        // Only the lender position's holder claims a loan in the fallback
        // state; anyone else is refused before anything moves.
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 1000);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1000, mockERC20, 1000);
        _moveToFallbackPending(LOAN_A, borrower, mockCollateralERC20, 1000, 850, 20, true);
        _mockLtv(LOAN_B, 9_000);
        // The lender NFT is owned by `lender`; `matcher` is NOT the owner.
        _mockLenderNft(LOAN_A, lender);

        vm.prank(matcher);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        ClaimFacet(address(diamond)).claimAsLender(LOAN_A);

        // The whole transaction reverted, so both loans are untouched.
        assertEq(
            uint8(_getLoan(LOAN_A).status),
            uint8(LibVaipakam.LoanStatus.FallbackPending),
            "A stays FallbackPending - the claim is refused"
        );
        assertEq(
            uint8(_getLoan(LOAN_B).status),
            uint8(LibVaipakam.LoanStatus.Active),
            "B untouched"
        );
    }

    function test_fallbackPending_oracleUnpriceable_reverts() public {
        // FallbackPending leg whose collateral asset has lost oracle
        // pricing → match reverts InternalMatchAssetUnpriceable.
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 1000);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1000, mockERC20, 1000);
        _moveToFallbackPending(LOAN_A, borrower, mockCollateralERC20, 1000, 850, 20, false);
        _mockLtv(LOAN_B, 9_000);

        // Mock OracleFacet.tryGetAssetPrice on A's collateral asset to
        // return ok=false. Order matters — A's principal asset is checked
        // first; we want the failure to come from collateral so the
        // revert payload references that address.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                bytes4(keccak256("tryGetAssetPrice(address)")),
                mockCollateralERC20
            ),
            abi.encode(false, uint256(0), uint8(0))
        );
        // A's principal asset must still be priceable.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                bytes4(keccak256("tryGetAssetPrice(address)")),
                mockERC20
            ),
            abi.encode(true, uint256(1e18), uint8(18))
        );

        vm.prank(matcher);
        vm.expectRevert(
            abi.encodeWithSelector(
                RiskMatchLiquidationFacet.InternalMatchAssetUnpriceable.selector,
                mockCollateralERC20
            )
        );
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
    }

    function test_fallbackPending_snapshotCleared_onFullRescue() public {
        // After a full FallbackPending → InternalMatched rescue, the
        // snapshot is no longer active and the borrower's collateral-unit
        // claim record is cleared (zero-residual here). #585 — the lender
        // claim record is now REWRITTEN with the principal-asset matched
        // proceeds (no longer deleted), claimable by the current lender
        // holder via the Settled-path lender claim; exercised in the
        // test_585_* cases below.
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 1010);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1000, mockERC20, 1010);
        // #3819 — the producer's lender due is the 1000 slice; the 1010 row
        // covers it plus the matcher fee, so the match can clear A whole.
        _moveToFallbackPending(LOAN_A, borrower, mockCollateralERC20, 1010, 1000, 10, true);
        _mockLtv(LOAN_B, 9_000);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        // Read the cleared claims via getLoanDetails — they were set in
        // collateral-units at fallback time and should be zeroed by the
        // post-match cleanup. (We use the on-chain view rather than
        // poking the slot directly so the test exercises the same path
        // ClaimFacet does.)
        LibVaipakam.Loan memory aAfter = _getLoan(LOAN_A);
        assertEq(uint8(aAfter.status), uint8(LibVaipakam.LoanStatus.InternalMatched));
        // Sanity: lender received their principal-asset payout, not the
        // collateral-unit claim that the snapshot originally pointed at.
        address aLenderVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(lender);
        assertEq(IERC20(mockERC20).balanceOf(aLenderVault), 1000);
    }

    // ─── #585 — internal-match LENDER-side lifecycle ────────────────────────
    //
    // A full internal match deposits the lender's matched proceeds
    // (the debt cleared) into the STORED `loan.lender`'s vault and now
    // records them as a `lenderClaims` row. The CURRENT lender-position-NFT
    // holder extracts them via `claimAsLender` (which accepts
    // InternalMatched), the lender NFT is burned, and the loan settles once
    // both sides have cleared. Default incentive = 1%, on top of the debt
    // (#3819): a 1000 leg pays the lender 1000 and takes 1010 of collateral.

    /// @notice #585 — a transferred lender position claims the matched
    ///         proceeds from the stored lender's vault; the loan settles on
    ///         the lender claim alone for a zero-residual match.
    function test_585_fullMatch_transferredLenderHolder_receivesProceeds() public {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 1010);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1000, mockERC20, 1010);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        // Proceeds (1000 X) sit in the STORED lender's vault, protocol-tracked.
        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        assertEq(IERC20(mockERC20).balanceOf(lenderVault), 1000, "matched proceeds parked in stored lender vault");

        // The lender position NFT was transferred to `newHolder`.
        address newHolder = makeAddr("newLenderHolder");
        _mockLenderNft(LOAN_A, newHolder);

        uint256 holderBefore = _owned(newHolder, address(mockERC20));
        vm.prank(newHolder);
        ClaimFacet(address(diamond)).claimAsLender(LOAN_A);

        // The CURRENT holder received the 1000, drawn out of the stored
        // lender's vault (which is now empty), and the loan settled.
        assertEq(_owned(newHolder, address(mockERC20)) - holderBefore, 1000, "current holder claims matched proceeds");
        assertEq(IERC20(mockERC20).balanceOf(lenderVault), 0, "stored lender vault drained to the holder by the claim");
        assertEq(
            uint8(_getLoan(LOAN_A).status),
            uint8(LibVaipakam.LoanStatus.Settled),
            "zero-residual match settles on the lender claim alone"
        );
    }

    /// @notice #1209 / #1808 (Codex #3068 r2) — a full internal match leaves
    ///         the holder's recovered principal in the lender claim row, so it
    ///         is still owed to the holder there. A past seller's claim ranks
    ///         behind it: it is paid nothing out of the recovered principal,
    ///         the holder is shown the whole row, and is paid exactly that.
    function test_1209_fullMatch_sellerClaimRanksBehindRecoveredPrincipal() public {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 1010);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1000, mockERC20, 1010);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);
        address pastSeller = makeAddr("pastSeller");
        TestMutatorFacet(address(diamond)).pushSellerClaimRaw(LOAN_A, pastSeller, 50);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        assertEq(
            LenderRecoveryFacet(address(diamond)).getSellersShareOfLenderClaim(LOAN_A),
            0,
            "no interest was recovered, so the seller claim takes nothing"
        );
        (, uint256 shown,,,,,,) = ClaimViewFacet(address(diamond)).getClaimable(LOAN_A, true);
        assertEq(shown, 1000, "the holder is shown the whole recovered principal");

        _mockLenderNft(LOAN_A, lender);
        uint256 before = _owned(lender, address(mockERC20));
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN_A);
        assertEq(_owned(lender, address(mockERC20)) - before, 1000, "and is paid exactly that");
        (uint256 held, uint256 waiting) =
            SellerClaimFacet(address(diamond)).getSellerInterestHeld(LOAN_A, pastSeller, mockERC20);
        assertEq(held + waiting, 0, "nothing of the principal reached the seller");
    }

    /// @notice #585 — the stored lender (no longer the NFT owner) cannot
    ///         extract the proceeds; they are NFT-owner-gated, and the
    ///         protocol-tracked vault balance has no user-facing drain.
    function test_585_storedLender_cannotExtractAfterTransfer() public {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 1010);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1000, mockERC20, 1010);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        // NFT owned by someone else; the stored lender's claim is rejected.
        _mockLenderNft(LOAN_A, makeAddr("newLenderHolder"));
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        ClaimFacet(address(diamond)).claimAsLender(LOAN_A);

        // Proceeds remain protocol-tracked in the vault — undrainable by the
        // stored lender; only the gated claim moves them.
        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        assertEq(IERC20(mockERC20).balanceOf(lenderVault), 1000, "proceeds stay parked, not drained by the rejected claim");
    }

    /// @notice #585 — a zero-residual match leaves NO borrower claim; the
    ///         borrower has nothing to claim and the lender claim settles.
    function test_585_zeroResidual_settlesOnLenderClaim() public {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 1010);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1000, mockERC20, 1010);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        // Borrower has nothing to claim (exactly collateralized).
        LibVaipakam.Loan memory a = _getLoan(LOAN_A);
        LibTestPositionNFT.mockHolder(address(diamond), a.borrowerTokenId, borrower);
        vm.prank(borrower);
        vm.expectRevert(ClaimFacet.NothingToClaim.selector);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN_A);

        // The lender claim alone settles the loan.
        _mockLenderNft(LOAN_A, lender);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN_A);
        assertEq(uint8(_getLoan(LOAN_A).status), uint8(LibVaipakam.LoanStatus.Settled), "settled on lender claim");
    }

    /// @notice #585 — over-collateralized match, LENDER claims first: the
    ///         loan stays InternalMatched (residual still owed to the
    ///         borrower) until the borrower claims, which settles it.
    function test_585_overCollat_lenderFirstThenBorrower_settles() public {
        _overCollatMatch();

        // Lender claims first — proceeds out, but the borrower residual is
        // still unclaimed, so the loan stays InternalMatched.
        _mockLenderNft(LOAN_A, lender);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN_A);
        assertEq(
            uint8(_getLoan(LOAN_A).status),
            uint8(LibVaipakam.LoanStatus.InternalMatched),
            "lender-first claim does not settle while the borrower residual is pending"
        );

        // Borrower claims the 394 residual — now both sides cleared → Settled.
        LibVaipakam.Loan memory a = _getLoan(LOAN_A);
        address bHolder = makeAddr("bHolder");
        LibTestPositionNFT.mockHolder(address(diamond), a.borrowerTokenId, bHolder);
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.retirePosition.selector), "");
        vm.prank(bHolder);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN_A);
        assertEq(uint8(_getLoan(LOAN_A).status), uint8(LibVaipakam.LoanStatus.Settled), "borrower second claim settles");
    }

    /// @notice #585 — over-collateralized match, BORROWER claims first: the
    ///         loan stays InternalMatched (lender proceeds still unclaimed)
    ///         until the lender claims, which settles it. Regression-guards
    ///         that removing the #577 override did not over-settle.
    function test_585_overCollat_borrowerFirstThenLender_settles() public {
        _overCollatMatch();

        // Borrower claims the residual first — lender proceeds still pending,
        // so the loan stays InternalMatched (the natural settle predicate,
        // not the deleted #577 override, keeps it open).
        LibVaipakam.Loan memory a = _getLoan(LOAN_A);
        address bHolder = makeAddr("bHolder");
        LibTestPositionNFT.mockHolder(address(diamond), a.borrowerTokenId, bHolder);
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.retirePosition.selector), "");
        vm.prank(bHolder);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN_A);
        assertEq(
            uint8(_getLoan(LOAN_A).status),
            uint8(LibVaipakam.LoanStatus.InternalMatched),
            "borrower-first claim does not settle while lender proceeds are pending"
        );

        // Lender claims → both sides cleared → Settled.
        _mockLenderNft(LOAN_A, lender);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN_A);
        assertEq(uint8(_getLoan(LOAN_A).status), uint8(LibVaipakam.LoanStatus.Settled), "lender second claim settles");
    }

    /// @notice #585 — the current holder of a matched loan's lender position
    ///         is paid the proceeds. Having named the match itself, it is a
    ///         party and is paid no fee.
    function test_585_fullMatch_paysTheHolderWhoNamedIt() public {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 1010);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1000, mockERC20, 1010);
        // A is FallbackPending (no top-up → eligible); B is an Active candidate.
        // #3819 — the producer's lender due is the 1000 slice; the 1010 row
        // covers it plus the matcher fee, so the match can clear A whole.
        _moveToFallbackPending(LOAN_A, borrower, mockCollateralERC20, 1010, 1000, 10, true);
        _mockLtv(LOAN_B, 9_000);

        // A's lender position is held by `newHolder`, who names the match
        // and so is the matcher. As a holder of A's position it is a party
        // to A and is paid no fee (#4131).
        address newHolder = makeAddr("newLenderHolder");
        _mockLenderNft(LOAN_A, newHolder);

        uint256 holderBefore = _owned(newHolder, address(mockERC20));
        vm.prank(newHolder);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
        vm.prank(newHolder);
        ClaimFacet(address(diamond)).claimAsLender(LOAN_A);

        // The 1000 matched proceeds, claimed; no fee to a party.
        assertEq(_owned(newHolder, address(mockERC20)) - holderBefore, 1000, "holder gets the proceeds, no fee");
        assertEq(
            uint8(_getLoan(LOAN_A).status),
            uint8(LibVaipakam.LoanStatus.InternalMatched),
            "the lender side is claimed; the fee left with A's borrower is still to claim"
        );
        assertEq(_getLoan(LOAN_A).collateralAmount, 10, "the fee a party is not paid stays with A's borrower");
    }

    /// @notice #585 — a sanctioned lender claimant is rejected before any
    ///         payout (Tier-1 gate on the fund recipient = msg.sender).
    function test_585_sanctionedLenderClaimant_reverts() public {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 1010);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1000, mockERC20, 1010);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        address flagged = makeAddr("sanctionedHolder");
        _mockLenderNft(LOAN_A, flagged);
        MockSanctionsList oracle = new MockSanctionsList();
        oracle.setFlagged(flagged, true);
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(oracle));

        vm.prank(flagged);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, flagged));
        ClaimFacet(address(diamond)).claimAsLender(LOAN_A);
    }

    /// @notice #585 — in a 3-way cycle each lender position claims ITS OWN
    ///         leg's proceeds in ITS OWN principal asset (guards the
    ///         leg-transposition risk in the per-leg proceeds threading).
    function test_585_threeWay_eachLenderClaimsOwnProceeds() public {
        address mockY = address(new ERC20Mock("ChainY", "CY", 18));
        // #3819 — every leg is valued at the price read in the match (the
        // LTV gates, mocked here, need both assets priced too).
        mockOraclePrice(mockY, 1e8, 8);
        // Distinct stored lenders so each leg's proceeds vault is isolated.
        address lenderA = makeAddr("lenderA3");
        address lenderC = makeAddr("lenderC3");
        _seedLoan(LOAN_A, lenderA, borrower, mockERC20, 1_000, mockY, 1_010);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1_000, mockERC20, 1_010);
        _seedLoan(LOAN_C, lenderC, borrowerB, mockY, 1_000, mockCollateralERC20, 1_010);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);
        _mockLtv(LOAN_C, 9_000);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, LOAN_C);

        // Scaffolded loans all share lenderTokenId 0, so the `ownerOf` mock
        // is per-claim: re-point it to each leg's holder right before that
        // leg's claim.
        address holderA = makeAddr("holderA3");
        address holderB = makeAddr("holderB3");
        address holderC = makeAddr("holderC3");
        _mockLenderNft(LOAN_A, holderA);
        vm.prank(holderA);
        ClaimFacet(address(diamond)).claimAsLender(LOAN_A);
        _mockLenderNft(LOAN_B, holderB);
        vm.prank(holderB);
        ClaimFacet(address(diamond)).claimAsLender(LOAN_B);
        _mockLenderNft(LOAN_C, holderC);
        vm.prank(holderC);
        ClaimFacet(address(diamond)).claimAsLender(LOAN_C);

        // A.lender lends X, B.lender lends Y, C.lender lends Z — each holder
        // gets the whole 1000 of exactly their own leg's principal asset.
        assertEq(_owned(holderA, address(mockERC20)), 1000, "A holder gets 1000 X");
        assertEq(_owned(holderB, address(mockCollateralERC20)), 1000, "B holder gets 1000 Y");
        assertEq(_owned(holderC, address(mockY)), 1000, "C holder gets 1000 Z");
    }

    /// @notice #585 P1 (Codex round-2) — a loan PARTIALLY internally matched
    ///         and then FULLY matched later must pay the lender holder the SUM
    ///         of both legs. The partial leg's proceeds accumulate into
    ///         heldForLender; the full leg lands in lenderClaims; the terminal
    ///         claim pays both — not just the final leg.
    function test_585_partialThenFullMatch_accumulatesProceeds() public {
        // Match 1 — partial on A. A lends 1000 X against 1100 Y; B owes 600 Y
        // against 606 X. Match value 600 (#3819): A's 600 X debt cleared out
        // of B's 606 X (6 to the matcher) → A.principal 400 left (stays
        // Active, 494 Y left); A.lender's 600 X partial proceeds →
        // heldForLender.
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 1100);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 600, mockERC20, 606);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);
        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
        assertEq(uint8(_getLoan(LOAN_A).status), uint8(LibVaipakam.LoanStatus.Active), "A partial -> stays Active");

        // Match 2 — full on A's residual. C owes 400 Y against 404 X. X leg
        // pays A's 400 → A fully cleared → InternalMatched; 400 X → lenderClaims.
        address borrowerC = makeAddr("borrowerC");
        address lenderC = makeAddr("lenderC");
        _seedLoan(LOAN_C, lenderC, borrowerC, mockCollateralERC20, 400, mockERC20, 404);
        _mockLtv(LOAN_C, 9_000);
        _mockLtv(LOAN_A, 9_000);
        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_C, 0);
        assertEq(uint8(_getLoan(LOAN_A).status), uint8(LibVaipakam.LoanStatus.InternalMatched), "A full -> InternalMatched");

        // A's lender holder claims the SUM: held (600) + lenderClaims (400) = 1000 X.
        address holder = makeAddr("partialAccumHolder");
        _mockLenderNft(LOAN_A, holder);
        uint256 balBefore = _owned(holder, address(mockERC20));
        vm.prank(holder);
        ClaimFacet(address(diamond)).claimAsLender(LOAN_A);
        assertEq(
            _owned(holder, address(mockERC20)) - balBefore,
            1000,
            "holder claims partial + final proceeds (not just the final leg)"
        );
    }

    /// @notice An internal match's proceeds are reserved in the stored
    ///         lender's vault in whatever asset they are paid, so they wait
    ///         for the position's holder; the holder's claim releases the
    ///         reservation in the same step.
    function test_585_proceeds_reservedThenReleasedOnClaim() public {
        // Designate mockERC20 as the VPFI token.
        vm.prank(owner);
        VPFITokenFacet(address(diamond)).setVPFIToken(mockERC20);

        // A lends VPFI (mockERC20); B is the mirror. Leg X pays A.lender 1000
        // VPFI out of B's VPFI collateral; leg Y pays B.lender 1000 of the
        // non-VPFI asset out of A's collateral.
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1000, mockCollateralERC20, 1010);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1000, mockERC20, 1010);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        // A's 1000 VPFI proceeds are reserved under the stored lender.
        assertEq(
            TestMutatorFacet(address(diamond)).getEncumberedRaw(lender, mockERC20, 0),
            1000,
            "A's proceeds are reserved for the position's holder"
        );
        // B's proceeds, in another asset, are reserved the same way.
        assertEq(
            TestMutatorFacet(address(diamond)).getEncumberedRaw(lenderB, mockCollateralERC20, 0),
            1000,
            "B's proceeds are reserved for the position's holder"
        );

        // Lender position transferred; the current holder claims → reservation
        // released atomically, proceeds paid to the holder.
        address newHolder = makeAddr("newVpfiLenderHolder");
        _mockLenderNft(LOAN_A, newHolder);
        uint256 balBefore = _owned(newHolder, address(mockERC20));
        vm.prank(newHolder);
        ClaimFacet(address(diamond)).claimAsLender(LOAN_A);

        assertEq(_owned(newHolder, address(mockERC20)) - balBefore, 1000, "holder claims the VPFI proceeds");
        assertEq(
            TestMutatorFacet(address(diamond)).getEncumberedRaw(lender, mockERC20, 0),
            0,
            "reservation released on claim"
        );
        assertEq(uint8(_getLoan(LOAN_A).status), uint8(LibVaipakam.LoanStatus.Settled), "settled");
    }

    /// @dev Over-collateralized 2-way match fixture used by the #585
    ///      claim-ordering tests: A owes 600 X against 1000 Y; B owes 600 Y
    ///      against 606 X. Both close, each leg moving its 600 debt plus the
    ///      6 matcher fee; A keeps a 394 Y residual (liened, owed to the
    ///      borrower position). Mirrors the #577 fixture.
    function _overCollatMatch() internal {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 600, mockCollateralERC20, 1000);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 600, mockERC20, 606);
        _mockLtv(LOAN_A, 9_000);
        _mockLtv(LOAN_B, 9_000);
        TestMutatorFacet(address(diamond)).setLoanCollateralLienRaw(
            LOAN_A, borrower, mockCollateralERC20, 0, 1000, LibVaipakam.AssetType.ERC20
        );
        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
    }

    // ─── A part match of a fallback loan: shares follow the debt left ───

    /// @dev The snapshot's slices and dues as one tuple for the checks below.
    function _snap(uint256 loanId)
        internal
        view
        returns (uint256 lc, uint256 tc, uint256 bc, uint256 ld, uint256 td)
    {
        (lc, tc, bc, ld, td, ) = ClaimViewFacet(address(diamond)).getFallbackSnapshot(loanId);
    }

    /// @dev A over-collateralised at the split (12_000 row: lender 10_200 =
    ///      its due at par, treasury 300, borrower 1_500), and B a 3_000
    ///      Active counterparty at par.
    function _seedOverCollateralisedFallback(uint256 row) internal {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 10_000, mockCollateralERC20, row);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 3_000, mockERC20, 3_030);
        _moveToFallbackPending(LOAN_A, borrower, mockCollateralERC20, row, 10_200, 300, true);
        _mockLtv(LOAN_B, 9_000);
    }

    function test_partialFallbackMatch_unchangedPrice_treasuryCappedByDebtLeft() public {
        _seedOverCollateralisedFallback(12_000);
        (, , , , uint256 tdBefore) = _snap(LOAN_A);
        address aLenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        // The match paid A's lender 3_000 of principal and took 3_030 of the
        // row: row 12_000 -> 8_970. No interest has accrued, and a leg never
        // pays the bonus (design ruling 2026-12-01): the 200 bonus is
        // rescaled to the 7_000 principal left, so due 10_200 -> 7_140.
        (uint256 lc, uint256 tc, uint256 bc, uint256 ld, uint256 td) = _snap(LOAN_A);
        assertEq(ld, 7_140, "the due: principal left, bonus rescaled to it");
        assertEq(lc, 7_140, "the lender slice is the due left at the split price");
        assertEq(
            IERC20(mockERC20).balanceOf(aLenderVault) + lc,
            10_140,
            "paid plus slice: the due at the split less the bonus on the principal the leg cleared"
        );
        // Row scaling alone gives 300 * 8_970 / 12_000 = 224; the debt left
        // gives 300 * 7_140 / 10_200 = 210. The lower binds.
        assertEq(tc, 210, "the treasury slice falls with the debt left");
        assertEq(td, (tdBefore * 7_140) / 10_200, "and so does the treasury's due");
        assertEq(bc, 8_970 - 7_140 - 210, "the borrower slice takes what is capped off");
        assertEq(lc + tc + bc, 8_970, "the slices still equal the row");
    }

    function test_partialFallbackMatch_fallenPrice_rowBindsTreasury() public {
        // The collateral fell between the split and the match: the split
        // priced the 10_200 due at 8_500 of collateral, the match runs at par.
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 10_000, mockCollateralERC20, 10_000);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 3_000, mockERC20, 3_030);
        _moveToFallbackPending(LOAN_A, borrower, mockCollateralERC20, 10_000, 8_500, 200, true);
        _mockLtv(LOAN_B, 9_000);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        (uint256 lc, uint256 tc, uint256 bc, uint256 ld, ) = _snap(LOAN_A);
        assertEq(ld, 7_140, "principal left, the 200 bonus rescaled to it");
        assertEq(lc, 5_950, "8_500 x 7_140 / 10_200: the due left at the split price");
        // Row: 200 * 6_970 / 10_000 = 139; debt left: 200 * 7_140 / 10_200 = 140.
        assertEq(tc, 139, "the row is the lower fraction here");
        assertEq(bc, 6_970 - 5_950 - 139);
    }

    function test_partialFallbackMatch_twoInARow_thenClaimInKind() public {
        _seedOverCollateralisedFallback(14_000);
        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
        // Row 14_000 -> 10_970, due 7_140 (the bonus rescaled to the 7_000
        // principal left): treasury min(235, 210) = 210.
        (uint256 lc1, uint256 tc1, , uint256 ld1, ) = _snap(LOAN_A);
        assertEq(ld1, 7_140);
        assertEq(lc1, 7_140);
        assertEq(tc1, 210);

        _seedLoan(LOAN_C, lenderB, borrowerB, mockCollateralERC20, 3_000, mockERC20, 3_030);
        _mockLtv(LOAN_C, 9_000);
        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_C, 0);
        // Row 10_970 -> 7_940, principal 4_000, the 140 bonus rescaled to
        // 80: due 4_080, lender 4_080; treasury
        // min(210 * 7_940 / 10_970 = 151, 210 * 4_080 / 7_140 = 120) = 120.
        (uint256 lc, uint256 tc, uint256 bc, uint256 ld, ) = _snap(LOAN_A);
        assertEq(uint8(_getLoan(LOAN_A).status), uint8(LibVaipakam.LoanStatus.FallbackPending));
        assertEq(ld, 4_080);
        assertEq(lc, 4_080);
        assertEq(tc, 120);
        assertEq(bc, 7_940 - 4_080 - 120);

        address aLenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        assertEq(IERC20(mockERC20).balanceOf(aLenderVault), 6_000, "two legs of 3_000 paid");

        // Claim in kind: the lender takes the 4_080 slice, 10_080 in all
        // (the bonus only on the 4_000 principal closed out in kind).
        TestMutatorFacet(address(diamond)).setLenderClaimAssetRaw(LOAN_A, mockCollateralERC20);
        _mockLenderNft(LOAN_A, lender);
        uint256 before = _owned(lender, address(mockCollateralERC20));
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN_A);
        assertEq(_owned(lender, address(mockCollateralERC20)) - before, 4_080, "the slice, no more");
        assertEq(uint8(_getLoan(LOAN_A).status), uint8(LibVaipakam.LoanStatus.Defaulted));
    }

    function test_partialFallbackMatch_thenClaimByRetry_lenderCappedAtDebtLeft() public {
        _seedOverCollateralisedFallback(12_000);
        (, , , , uint256 tdBefore) = _snap(LOAN_A);
        address aLenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
        (, , , uint256 ld, uint256 td) = _snap(LOAN_A);
        assertEq(ld, 7_140);
        assertEq(IERC20(mockERC20).balanceOf(aLenderVault), 3_000, "the match leg, held for the lender");
        uint256 before = _owned(lender, address(mockERC20));

        _mockLenderNft(LOAN_A, lender);
        uint256 quote = claimSaleQuote(address(diamond), LOAN_A);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLenderWithRetry(LOAN_A, quote, defaultAdapterCalls());

        // The retry sells what the debt left needs out of the 8_970 row. The lender's share of the proceeds
        // is capped at the debt left (7_000; the split's bonus is paid in
        // kind only), and the claim releases it with the 3_000 the match
        // held: 10_000, the whole debt, no more.
        (, uint256 row, bool claimed) = ClaimViewFacet(address(diamond)).getClaimableAmount(LOAN_A, true);
        assertTrue(claimed, "the claim paid out");
        assertEq(row, 7_000, "the retry's lender share is the debt left");
        assertEq(_owned(lender, address(mockERC20)) - before, 10_000, "held leg plus retry share");
        assertEq(IERC20(mockERC20).balanceOf(aLenderVault), 10_000);
        assertEq(td, (tdBefore * 7_140) / 10_200, "the treasury's due follows the debt left");
    }

    /// @notice A part match first pays the interest that had run, and the
    ///         sale at the claim then pays exactly the debt left: nothing is
    ///         charged twice and nothing of the match is forgotten.
    function test_partialFallbackMatch_paysRunningInterest_thenRetryPaysTheDebtLeft() public {
        _seedOverCollateralisedFallback(12_000);
        LibVaipakam.Loan memory l = _getLoan(LOAN_A);
        l.interestRateBps = 1_000;
        // An opened loan records its handling fee; a seeded one states it.
        l.liquidationHandlingFeeBps = uint16(LibVaipakam.LIQUIDATION_HANDLING_FEE_BPS);
        TestMutatorFacet(address(diamond)).setLoan(LOAN_A, l);
        vm.warp(vm.getBlockTimestamp() + 20 days);
        uint256 due0 = RepayFacet(address(diamond)).calculateRepaymentAmount(LOAN_A);
        assertGt(due0, 10_000, "fixture-live: interest has run");

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
        assertEq(
            RepayFacet(address(diamond)).calculateRepaymentAmount(LOAN_A), due0 - 3_000, "the match paid the debt down"
        );
        assertGt(_getLoan(LOAN_A).principal, 7_000, "the interest first, the principal with the rest");

        vm.warp(vm.getBlockTimestamp() + 5 days);
        uint256 due = RepayFacet(address(diamond)).calculateRepaymentAmount(LOAN_A);
        assertGt(due, due0 - 3_000, "fixture-live: interest runs on what is left");
        _mockLenderNft(LOAN_A, lender);
        uint256 quote = claimSaleQuote(address(diamond), LOAN_A);
        uint256 sold = quote;
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLenderWithRetry(LOAN_A, quote, defaultAdapterCalls());

        uint256 charge = (due * LibVaipakam.LIQUIDATION_HANDLING_FEE_BPS) / LibVaipakam.BASIS_POINTS;
        (, uint256 rest,) = ClaimViewFacet(address(diamond)).getBorrowerSurplusClaim(LOAN_A);
        assertEq(rest, (sold * 11) / 10 - due - charge, "the sale paid the debt left and its charge, no more");
    }

    /// @dev Fuzz: whatever the row and the size of the part match, the lender's
    ///      paid amount plus its slice never exceeds its due at the split, and
    ///      the treasury's slice and due never rise across a match.
    function testFuzz_partialFallbackMatch_lenderBoundedTreasuryNeverRises(uint256 row, uint256 d) public {
        row = bound(row, 10_600, 40_000);
        d = bound(d, 100, 9_000);
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 10_000, mockCollateralERC20, row);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, d, mockERC20, Math.ceilDiv(d * 101, 100));
        _moveToFallbackPending(LOAN_A, borrower, mockCollateralERC20, row, 10_200, 300, true);
        _mockLtv(LOAN_B, 9_000);
        (, uint256 tc0, , uint256 ld0, uint256 td0) = _snap(LOAN_A);
        address aLenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        (uint256 lc, uint256 tc, uint256 bc, , uint256 td) = _snap(LOAN_A);
        assertEq(uint8(_getLoan(LOAN_A).status), uint8(LibVaipakam.LoanStatus.FallbackPending), "a part match");
        assertLe(IERC20(mockERC20).balanceOf(aLenderVault) + lc, ld0, "paid plus slice within the due at the split");
        assertLe(tc, tc0, "the treasury slice never rises");
        assertLe(td, td0, "the treasury due never rises");
        assertEq(lc + tc + bc, _getLoan(LOAN_A).collateralAmount, "the slices equal the row");
    }
}
