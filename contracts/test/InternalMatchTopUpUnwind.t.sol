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
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {FallbackCustodyFacet} from "../src/facets/FallbackCustodyFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

/**
 * @title InternalMatchTopUpUnwind.t.sol
 * @notice #591 (#585 Part B) — the internal-match top-up-aware unwind.
 *
 *         A `FallbackPending` loan that received an `AddCollateral`
 *         top-up has its collateral SPLIT, both parts in
 *         `loan.borrower`'s vault under ONE active collateral lien
 *         (#1566 S2b; before it the first part sat in the Diamond):
 *           - `snapshotTotal` (the original collateral) is the fallback
 *             custody row (`fallbackVaultCustody`), and
 *           - the `topUp` is the lien in excess of that row.
 *         `loan.collateralAmount == snapshotTotal + topUp == lien`.
 *
 *         Pre-#591 such loans were EXCLUDED from internal match (the
 *         draw would over-run the fallback custody, taking collateral
 *         belonging to OTHER fallback loans). #591 replaces the
 *         exclusion with top-up-aware accounting: the match sizes the
 *         leg's contribution against the custody row only (`_matchable`)
 *         and the top-up stays with the CURRENT borrower-position holder
 *         via `borrowerClaims` + `claimAsBorrower`.
 *
 *         This suite seeds a faithful topped-up loan (the vault holds
 *         `snapshotTotal + topUp` under one lien; the custody row is
 *         `snapshotTotal`) and exercises the matrix: full match, partial
 *         match, zero-residual, transferred borrower position, and the
 *         custody invariant.
 */
contract InternalMatchTopUpUnwindTest is SetupTest {
    uint256 internal constant LOAN_A = 6001; // topped-up FallbackPending leg
    uint256 internal constant LOAN_B = 6002; // opposing counterparty
    uint256 internal constant LOAN_D = 6003; // unrelated fallback loan (custody-invariant test)

    address internal matcher;
    address internal borrowerB;
    address internal lenderB;
    address internal borrowerD;
    address internal lenderD;

    function setUp() public {
        setupHelper();
        matcher = makeAddr("matcher");
        borrowerB = makeAddr("borrowerB");
        lenderB = makeAddr("lenderB");
        borrowerD = makeAddr("borrowerD");
        lenderD = makeAddr("lenderD");

        vm.prank(owner);
        ConfigFacet(address(diamond)).setInternalMatchEnabled(true);
        // These cells are sized at a 1% per-leg fee: pin it, so each figure
        // stays the rate it states. The 1.5% default (#4131) is pinned by
        // InternalMatchConfigTest and exercised by FallbackCustodyTest and
        // FallbackPartialLegCureTest.
        vm.prank(owner);
        ConfigFacet(address(diamond)).setInternalMatchConfig(0, 100);
    }

    // ─────────────────────────── fixtures ───────────────────────────

    /// @dev Seed an Active loan struct + fund the borrower's vault with
    ///      the collateral (mirrors InternalMatchExecution's `_seedLoan`).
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
        l.collateralAssetType = LibVaipakam.AssetType.ERC20;
        l.principalLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        l.collateralLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        l.liquidationLtvBpsAtInit = 8_500;
        // #3819 — inside its term, so the match charges no late fee: these
        // suites test the match's mechanics, the late fee has its own.
        l.startTime = uint64(block.timestamp);
        l.durationDays = 30;
        // #691 — distinct position-NFT ids + `ownerOf`→stored-owner mocks so the
        // #658 eager-consolidation hook resolves `ownerOf` on an Active match
        // leg (holder == stored ⇒ no-op). FallbackPending legs are skipped by
        // the primitive before any `ownerOf`, so they need nothing here.
        l.borrowerTokenId = id * 2;
        l.lenderTokenId = id * 2 + 1;
        TestMutatorFacet(address(diamond)).scaffoldActiveLoan(id, l);
        LibTestPositionNFT.mockHolder(address(diamond), id * 2, borrower_);
        LibTestPositionNFT.mockHolder(address(diamond), id * 2 + 1, lender_);

        address bVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower_);
        ERC20Mock(collateral).mint(bVault, collateralAmt);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(
            borrower_, collateral, collateralAmt
        );
    }

    /// @dev Move an Active loan into FallbackPending with the WHOLE
    ///      `collateralAmt` as the fallback custody (no top-up), through the
    ///      REAL producer with this cell's split (#1566 S2b;
    ///      `SetupTest._enterFallbackViaProducerAtSplit`, which asserts the
    ///      producer computed it). Mirrors InternalMatchExecution's
    ///      `_moveToFallbackPending`.
    function _moveToFallbackPending(
        uint256 loanId,
        address borrower_,
        address collateral,
        uint256 collateralAmt,
        uint256 lenderEntitlement,
        uint256 treasuryEntitlement
    ) internal {
        LibVaipakam.Loan memory l = _getLoan(loanId);
        assertEq(l.borrower, borrower_, "fixture: the stored borrower");
        assertEq(l.collateralAsset, collateral, "fixture: the collateral asset");
        assertEq(l.collateralAmount, collateralAmt, "fixture: the producer takes the whole collateral");
        _enterFallbackViaProducerAtSplit(loanId, lenderEntitlement, treasuryEntitlement);
    }

    /// @dev Seed a topped-up FallbackPending loan through the REAL flows
    ///      (#1566 S2b; slices 2-3 brief (i)): an Active loan of
    ///      `snapshotTotal` collateral enters the fallback through the
    ///      producer with this cell's lender / treasury split
    ///      (`SetupTest._enterFallbackViaProducerAtSplit`), then the borrower
    ///      tops it up by `topUp` through the real `addCollateral`, which does
    ///      not cure it (`SetupTest._topUpFallbackViaAddCollateral`). The
    ///      result, all of it written by production code:
    ///        - `loan.collateralAmount == snapshotTotal + topUp`,
    ///        - `loan.borrower`'s vault holds all of it, protocol-tracked,
    ///          under ONE collateral lien of `snapshotTotal + topUp`,
    ///        - the fallback custody row is `snapshotTotal` (credited by its
    ///          `Entered` move), and the snapshot and both claim rows
    ///          describe only that row, so the top-up is the lien in excess
    ///          of the row,
    ///        - status is FallbackPending.
    ///      `principalAmt` is the loan's outstanding principal.
    function _seedToppedUpFallback(
        uint256 id,
        address lender_,
        address borrower_,
        address principal,
        uint256 principalAmt,
        address collateral,
        uint256 snapshotTotal,
        uint256 topUp,
        uint256 lenderEntitlement,
        uint256 treasuryEntitlement
    ) internal {
        _seedLoan(id, lender_, borrower_, principal, principalAmt, collateral, snapshotTotal);
        _enterFallbackViaProducerAtSplit(id, lenderEntitlement, treasuryEntitlement);
        if (topUp > 0) _topUpFallbackViaAddCollateral(id, topUp);
    }

    /// @dev RAW scaffold for the one shape no real flow leaves behind: a
    ///      FallbackPending loan whose fallback custody row is EMPTY while a
    ///      vault-held top-up of `topUp` is still live. A match that empties
    ///      the row of a topped-up loan terminalizes it
    ///      (`RiskMatchLiquidationFacet._settleFallbackOrTransitionPostMatch`,
    ///      #591 / Codex #605 round 2), so neither the producer nor any
    ///      consumer leaves this state; the two cells built on it pin the
    ///      defence in depth (an empty row is never matched, and the scan
    ///      never surfaces it). Built in the #1566 S2b shape: the borrower's
    ///      vault holds the top-up, protocol-tracked, under the loan's only
    ///      lien (a fresh loan, so the raw lien setter's aggregate is exact);
    ///      the snapshot is active and empty; the custody row stays zero,
    ///      which with a zero snapshot total does not read as a legacy
    ///      Diamond-held row.
    function _seedExhaustedToppedUpFallbackRaw(
        uint256 id,
        address lender_,
        address borrower_,
        address principal,
        uint256 principalAmt,
        address collateral,
        uint256 topUp
    ) internal {
        LibVaipakam.Loan memory l;
        l.id = id;
        l.status = LibVaipakam.LoanStatus.FallbackPending;
        l.lender = lender_;
        l.borrower = borrower_;
        l.principalAsset = principal;
        l.principal = principalAmt;
        l.collateralAsset = collateral;
        l.collateralAmount = topUp;
        l.collateralAssetType = LibVaipakam.AssetType.ERC20;
        l.principalLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        l.collateralLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        l.liquidationLtvBpsAtInit = 8_500;
        // #3819 — inside its term, so the match charges no late fee: these
        // suites test the match's mechanics, the late fee has its own.
        l.startTime = uint64(block.timestamp);
        l.durationDays = 30;
        TestMutatorFacet(address(diamond)).scaffoldActiveLoan(id, l);

        address bVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower_);
        ERC20Mock(collateral).mint(bVault, topUp);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(borrower_, collateral, topUp);
        TestMutatorFacet(address(diamond)).setLoanCollateralLienRaw(
            id, borrower_, collateral, 0, topUp, LibVaipakam.AssetType.ERC20
        );
        assertEq(
            TestMutatorFacet(address(diamond)).getEncumberedRaw(borrower_, collateral, 0),
            topUp,
            "fixture: the aggregate is the one lien, nothing counted twice"
        );
        LibVaipakam.FallbackSnapshot memory snap;
        snap.active = true;
        TestMutatorFacet(address(diamond)).setFallbackSnapshotRaw(id, snap);
        (uint256 row, uint256 legacy) = FallbackCustodyFacet(address(diamond)).getFallbackCustody(id);
        assertEq(row, 0, "fixture: an empty custody row");
        assertEq(legacy, 0, "fixture: which does not read as Diamond-held");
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

    function _mockBorrowerNftHolder(uint256 loanId, address holder) internal {
        uint256 tokenId = _getLoan(loanId).borrowerTokenId;
        LibTestPositionNFT.mockHolder(address(diamond), tokenId, holder);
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

    // ──────────────────── 1. topped-up FULL match ───────────────────

    /// @notice §5.1 — a topped-up FallbackPending loan that is FULLY
    ///         matched: the custody row is consumed by the match, the
    ///         loan transitions to InternalMatched, and the top-up + the
    ///         row residual are claimable (via `claimAsBorrower`) by
    ///         the current borrower-position holder. Lender proceeds are
    ///         routed per #585 (lenderClaims).
    function test_toppedUp_fullMatch_residualToBorrowerHolder() public {
        // A: 600 principal X, collateral = an 800 custody row + a 200
        //    top-up (= 1000 total Y); the producer's lender due is 760.
        //    B: 800 Y debt, 800 X collateral.
        // Design ruling 2026-12-01: a leg pays what a cure would pay, so A
        //    owes 600 (no interest has accrued; the snapshot's bonus is for
        //    the close-out in kind only). Match value 600: leg X clears A's
        //    600 out of 606 of B's X (6 to the matcher); leg Y clears 600 of
        //    B's debt out of 606 of A's custody row, never the top-up.
        _seedToppedUpFallback(LOAN_A, lender, borrower, mockERC20, 600, mockCollateralERC20, 800, 200, 760, 20);
        // B owes more than A's 600 and covers it plus the fee, so the match
        // value is what A owes and A is cleared whole.
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 800, mockERC20, 800);
        _mockLtv(LOAN_B, 9_000);

        address aVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
        uint256 diamondYBefore = IERC20(mockCollateralERC20).balanceOf(address(diamond));
        uint256 vaultYBefore = IERC20(mockCollateralERC20).balanceOf(aVault);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        LibVaipakam.Loan memory a = _getLoan(LOAN_A);
        // A fully matched.
        assertEq(uint8(a.status), uint8(LibVaipakam.LoanStatus.InternalMatched), "A InternalMatched");
        assertEq(a.principal, 0, "A principal cleared");
        // collateralAmount after = 1000 - 606 = 394 residual
        // (= row residual 194 + topUp 200).
        assertEq(a.collateralAmount, 394, "A collateral residual = row residual + topUp");

        // #1566 S2b: only the 606 left the borrower's vault (to B's lender
        // and the matcher), drawn from the custody row; the 394 residual never
        // moved, and the Diamond was never a waypoint.
        assertEq(
            IERC20(mockCollateralERC20).balanceOf(address(diamond)),
            diamondYBefore,
            "the Diamond is never a waypoint"
        );
        assertEq(
            vaultYBefore - IERC20(mockCollateralERC20).balanceOf(aVault),
            606,
            "only the matched 606 left the borrower's vault"
        );
        (uint256 rowAfter, ) = FallbackCustodyFacet(address(diamond)).getFallbackCustody(LOAN_A);
        assertEq(rowAfter, 0, "the custody row returned to the pledge");

        // Borrower residual claim covers the WHOLE residual (394).
        (, uint256 borrowerClaimAmt, ) =
            ClaimViewFacet(address(diamond)).getClaimableAmount(LOAN_A, false);
        assertEq(borrowerClaimAmt, 394, "borrowerClaims = full residual");

        // The lien is exactly the whole residual (194 row residual + 200
        // top-up): the match decremented it by the 606 that left.
        (uint256 lienAmt, bool released) =
            TestMutatorFacet(address(diamond)).getLoanCollateralLienAmount(LOAN_A);
        assertEq(lienAmt, 394, "the lien is exactly the whole residual");
        assertFalse(released, "lien not released at match");

        // The CURRENT borrower-position holder (transferred away) claims the
        // residual via claimAsBorrower; both the top-up (already in vault)
        // and the custody-row residual (already in the vault; returned to the pledge at match) are paid out.
        address newHolder = makeAddr("newHolder");
        _mockBorrowerNftHolder(LOAN_A, newHolder);
        uint256 holderYBefore = _owned(newHolder, address(mockCollateralERC20));
        vm.prank(newHolder);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN_A);
        assertEq(
            _owned(newHolder, address(mockCollateralERC20)) - holderYBefore,
            394,
            "current holder receives the full residual (top-up + row residual)"
        );
    }

    /// @notice #591 (Codex #605 round-2 P1) — a topped-up FallbackPending loan
    ///         partially matched such that the match consumes the ENTIRE Diamond
    ///         portion while principal remains. The vault top-up must NOT be
    ///         stranded: the loan resolves terminally (InternalMatched), the
    ///         top-up is recorded as a borrowerClaims and recovered by the
    ///         CURRENT holder, and the remaining principal is written off.
    function test_toppedUp_partialMatch_exhaustsDiamond_topUpStillClaimable() public {
        // A: principal 900 (X); collateral = an 808 custody row (Y) + a 200
        //    top-up (Y); the producer's lender due is 918 (2% bonus).
        // B: principal 900 (Y), collateral 900 (X).
        // #3819 — A's row is the binding limit: its value net of the 1%
        //    fee is 800, the match value. Leg Y clears 800 of B's debt out
        //    of all 808 of A's row; leg X clears 800 of A's debt (all of it
        //    principal; a leg never pays the bonus) out of B's X, and 100 of A's
        //    principal remains with no row left.
        _seedToppedUpFallback(LOAN_A, lender, borrower, mockERC20, 900, mockCollateralERC20, 808, 200, 760, 20);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 900, mockERC20, 900);
        _mockLtv(LOAN_B, 9_000);

        address aVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
        uint256 diamondYBefore = IERC20(mockCollateralERC20).balanceOf(address(diamond));
        uint256 vaultYBefore = IERC20(mockCollateralERC20).balanceOf(aVault);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        LibVaipakam.Loan memory a = _getLoan(LOAN_A);
        // Custody row fully consumed (808) -> terminal resolution, not stuck FallbackPending.
        assertEq(uint8(a.status), uint8(LibVaipakam.LoanStatus.InternalMatched), "A resolved terminally");
        assertEq(a.principal, 0, "remaining principal written off (lender fallback shortfall)");
        assertEq(a.collateralAmount, 200, "only the top-up remains");

        // #1566 S2b: exactly the 808 custody row left the borrower's vault, all
        // matched out; the top-up never moved and the Diamond was no waypoint.
        assertEq(
            IERC20(mockCollateralERC20).balanceOf(address(diamond)),
            diamondYBefore,
            "the Diamond is never a waypoint"
        );
        assertEq(
            vaultYBefore - IERC20(mockCollateralERC20).balanceOf(aVault),
            808,
            "only the 808 custody row left the borrower's vault"
        );

        // Top-up is NOT stranded — recorded as a borrower claim.
        (, uint256 borrowerClaimAmt, ) = ClaimViewFacet(address(diamond)).getClaimableAmount(LOAN_A, false);
        assertEq(borrowerClaimAmt, 200, "top-up recorded as borrower claim");

        // Current (transferred-away) holder recovers the top-up.
        address newHolder = makeAddr("newHolderExhaust");
        _mockBorrowerNftHolder(LOAN_A, newHolder);
        uint256 holderBefore = _owned(newHolder, address(mockCollateralERC20));
        vm.prank(newHolder);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN_A);
        assertEq(
            _owned(newHolder, address(mockCollateralERC20)) - holderBefore,
            200,
            "current holder recovers the top-up (not stranded)"
        );
    }

    // ──────────────────── 2. topped-up PARTIAL match ────────────────

    /// @notice Section 5.2 -- a topped-up FallbackPending loan PARTIALLY
    ///         matched: stays FallbackPending, the snapshot is scaled on the
    ///         custody ROW (not the full collateralAmount), and the top-up's
    ///         share of the lien (the lien in excess of the row) is left intact.
    function test_toppedUp_partialMatch_snapshotScaledOnTheCustodyRow() public {
        // A: 10_000 principal X, collateral = an 8_000 custody row + a 2_000
        //    top-up, all in the borrower's vault under one 10_000 lien.
        //    Snapshot: lender 6_800 / treasury 200 / borrower 1_000 (= 8_000);
        //    the producer's lender due is 10_200 (2% bonus).
        // B: 3_000 Y debt, 3_030 X collateral (Active).
        // #3819 — match value 3_000 (B's debt): leg Y clears B's 3_000 out
        //   of 3_030 of A's row (30 to the matcher); leg X clears 3_000 of
        //   A's debt, all of it principal (no interest has accrued; a leg
        //   never pays the fallback bonus, design ruling 2026-12-01).
        _seedToppedUpFallback(LOAN_A, lender, borrower, mockERC20, 10_000, mockCollateralERC20, 8_000, 2_000, 6_800, 200);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 3_000, mockERC20, 3_030);
        _mockLtv(LOAN_B, 9_000);

        (uint256 lienBefore, ) = TestMutatorFacet(address(diamond)).getLoanCollateralLienAmount(LOAN_A);
        (uint256 rowBefore, ) = FallbackCustodyFacet(address(diamond)).getFallbackCustody(LOAN_A);
        assertEq(rowBefore, 8_000, "precondition: the custody row");
        assertEq(lienBefore - rowBefore, 2_000, "precondition: the top-up is the lien in excess of the row");

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        LibVaipakam.Loan memory a = _getLoan(LOAN_A);
        assertEq(uint8(a.status), uint8(LibVaipakam.LoanStatus.FallbackPending), "A stays FallbackPending");
        assertEq(a.principal, 7_000, "A principal reduced by 3_000");
        // collateralAmount = 10_000 - 3_030 = 6_970 (= row 4_970 + topUp 2_000).
        assertEq(a.collateralAmount, 6_970, "A collateral residual");

        // Snapshot rescaled to the custody row (#3819, lender first): the
        // due left is the 7_000 principal plus the 200 bonus rescaled to it
        // (140, for the close-out in kind only), so the lender slice is
        // 6_800 * 7_140 / 10_200 = 4_760 (rounded up); the treasury's
        // follows the row; the borrower
        // slice takes the remainder (#1566 S2b, K5) so the total equals the
        // row exactly.
        (
            uint256 lenderCollat,
            uint256 treasuryCollat,
            uint256 borrowerCollat,
            ,
            ,
            bool active,
        ) = ClaimViewFacet(address(diamond)).getFallbackSnapshot(LOAN_A);
        assertTrue(active, "snapshot stays active");
        assertEq(lenderCollat, 4_760, "lenderCollateral follows the due 7140/10200");
        (uint256 rowAfter, ) = FallbackCustodyFacet(address(diamond)).getFallbackCustody(LOAN_A);
        assertEq(rowAfter, 4_970, "the row dropped by the 3_030 consumed");
        assertEq(lenderCollat + treasuryCollat + borrowerCollat, rowAfter, "the snapshot totals the row");

        // The top-up's share of the lien is UNTOUCHED: the lien dropped by
        // exactly the 3_030 consumed from the row.
        (uint256 lienAfter, bool released) =
            TestMutatorFacet(address(diamond)).getLoanCollateralLienAmount(LOAN_A);
        assertEq(lienAfter - rowAfter, 2_000, "top-up share of the lien intact");
        assertEq(lienBefore - lienAfter, 3_030, "the lien dropped by the consumed row only");
        assertFalse(released, "lien not released");
    }

    // ─────────────────── 3. topped-up ZERO-residual ─────────────────

    /// @notice §5.3 — the custody row is EXACTLY consumed by the
    ///         match: the loan settles (InternalMatched) and only the
    ///         top-up remains, returned to the borrower holder.
    function test_toppedUp_zeroDiamondResidual_topUpAloneReturned() public {
        // A: 600 principal X, collateral = a 606 custody row + a 200 top-up.
        //    Snapshot: lender 600 / treasury 6 / borrower 0 (= 606); the
        //    lender due is 600.
        // B: 600 Y debt, 606 X collateral.
        // #3819 — match value 600: leg Y clears B's 600 out of all 606 of
        //   A's row (6 to the matcher) → row 0; leg X clears A's 600.
        _seedToppedUpFallback(LOAN_A, lender, borrower, mockERC20, 600, mockCollateralERC20, 606, 200, 600, 6);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 600, mockERC20, 606);
        _mockLtv(LOAN_B, 9_000);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        LibVaipakam.Loan memory a = _getLoan(LOAN_A);
        assertEq(uint8(a.status), uint8(LibVaipakam.LoanStatus.InternalMatched), "A InternalMatched");
        assertEq(a.principal, 0, "A principal cleared");
        // Residual = row(0) + topUp(200) = 200.
        assertEq(a.collateralAmount, 200, "only the top-up remains");

        (, uint256 borrowerClaimAmt, ) =
            ClaimViewFacet(address(diamond)).getClaimableAmount(LOAN_A, false);
        assertEq(borrowerClaimAmt, 200, "borrowerClaims = top-up only");

        // #1566 S2b: the match decremented the lien by the 606 consumed from
        // the row, so it is exactly the 200 top-up.
        (uint256 lienAmt, bool released) =
            TestMutatorFacet(address(diamond)).getLoanCollateralLienAmount(LOAN_A);
        assertEq(lienAmt, 200, "lien still the top-up");
        assertFalse(released, "lien not released at match");

        // The borrower holder claims the 200 top-up out of their vault.
        address newHolder = makeAddr("newHolder3");
        _mockBorrowerNftHolder(LOAN_A, newHolder);
        uint256 holderYBefore = _owned(newHolder, address(mockCollateralERC20));
        vm.prank(newHolder);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN_A);
        assertEq(
            _owned(newHolder, address(mockCollateralERC20)) - holderYBefore,
            200,
            "holder receives the top-up"
        );
    }

    // ─────────────── 4. transferred borrower position ───────────────

    /// @notice §5.4 — the top-up always pays the CURRENT borrower-position
    ///         NFT holder, never a stale `loan.borrower`. The stored
    ///         borrower (transferred away) is blocked from withdrawing the
    ///         liened residual.
    function test_toppedUp_fullMatch_transferredPositionPaysNewHolder() public {
        _seedToppedUpFallback(LOAN_A, lender, borrower, mockERC20, 600, mockCollateralERC20, 800, 200, 760, 20);
        // B owes more than A's 600 and covers it plus the fee, so the match
        // value is what A owes and A is cleared whole.
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 800, mockERC20, 800);
        _mockLtv(LOAN_B, 9_000);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        // Stored `loan.borrower` (position transferred away) cannot drain the
        // liened residual.
        vm.prank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(
                VaultOutflowFacet.WithdrawWouldUnderflowLien.selector,
                borrower, mockCollateralERC20, uint256(0), uint256(1), uint256(0)
            )
        );
        LibTestOutflow.withdrawERC20(address(diamond), borrower, mockCollateralERC20, borrower, 1);

        // Current holder claims the full residual.
        address newHolder = makeAddr("newHolder4");
        _mockBorrowerNftHolder(LOAN_A, newHolder);
        uint256 holderYBefore = _owned(newHolder, address(mockCollateralERC20));
        vm.prank(newHolder);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN_A);
        assertEq(
            _owned(newHolder, address(mockCollateralERC20)) - holderYBefore,
            394,
            "new holder receives the residual, not the stale borrower"
        );
    }

    // ─────────────────── 5. custody invariant ───────────────────────

    /// @notice Section 5.5 -- a topped-up match settling alongside ANOTHER
    ///         fallback loan holding the same collateral asset never touches
    ///         that loan's custody. #1566 S2b: each loan's custody rests in its
    ///         own borrower's vault (none in the Diamond), so the match draws
    ///         only the matched loan's custody row, from that loan's vault.
    function test_toppedUp_match_doesNotUnderrunOtherFallbackCustody() public {
        // Unrelated fallback loan D holds a 5_000 Y custody row in its
        // borrower's vault.
        _seedLoan(LOAN_D, lenderD, borrowerD, mockERC20, 5_000, mockCollateralERC20, 5_000);
        _moveToFallbackPending(LOAN_D, borrowerD, mockCollateralERC20, 5_000, 4_800, 100);

        // Topped-up A: an 800 custody row + a 200 top-up of the SAME asset (Y).
        _seedToppedUpFallback(LOAN_A, lender, borrower, mockERC20, 600, mockCollateralERC20, 800, 200, 760, 20);
        // B owes more than A's 600 and covers it plus the fee, so the match
        // value is what A owes and A is cleared whole.
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 800, mockERC20, 800);
        _mockLtv(LOAN_B, 9_000);

        address dVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrowerD);
        address aVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
        uint256 diamondYBefore = IERC20(mockCollateralERC20).balanceOf(address(diamond));
        uint256 dVaultBefore = IERC20(mockCollateralERC20).balanceOf(dVault);
        uint256 aVaultBefore = IERC20(mockCollateralERC20).balanceOf(aVault);
        (uint256 dRowBefore, ) = FallbackCustodyFacet(address(diamond)).getFallbackCustody(LOAN_D);
        assertEq(dVaultBefore, 5_000, "D's custody is in D's borrower vault");
        assertEq(dRowBefore, 5_000, "as D's custody row");

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        // Only A's matched 606 left A's vault; D's custody is untouched.
        (uint256 dRowAfter, ) = FallbackCustodyFacet(address(diamond)).getFallbackCustody(LOAN_D);
        assertEq(IERC20(mockCollateralERC20).balanceOf(dVault), dVaultBefore, "D's vault untouched");
        assertEq(dRowAfter, dRowBefore, "D's custody row untouched");
        assertEq(
            aVaultBefore - IERC20(mockCollateralERC20).balanceOf(aVault),
            606,
            "only A's matched 606 left A's vault"
        );
        assertEq(
            IERC20(mockCollateralERC20).balanceOf(address(diamond)),
            diamondYBefore,
            "the Diamond is never a waypoint"
        );
    }

    // ──────────── direct-trigger eligibility (former exclusion) ──────

    /// @notice §5.6 / #591 — the direct trigger no longer reverts
    ///         `InternalMatchFallbackTopUpUnsupported` for a topped-up
    ///         FallbackPending leg; it matches successfully.
    function test_toppedUp_directTrigger_matchesInsteadOfReverting() public {
        _seedToppedUpFallback(LOAN_A, lender, borrower, mockERC20, 600, mockCollateralERC20, 800, 200, 760, 20);
        // B owes more than A's 600 and covers it plus the fee, so the match
        // value is what A owes and A is cleared whole.
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 800, mockERC20, 800);
        _mockLtv(LOAN_B, 9_000);

        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        assertEq(
            uint8(_getLoan(LOAN_A).status),
            uint8(LibVaipakam.LoanStatus.InternalMatched),
            "topped-up leg now matches instead of reverting"
        );
    }

    /// @notice §5.6 / #591 — a topped-up FallbackPending candidate is now
    ///         SURFACED by `hasInternalMatchCandidate` (no longer filtered).
    function test_toppedUp_candidate_surfacedByScan() public {
        _seedLoan(LOAN_A, lender, borrower, mockERC20, 1_000, mockCollateralERC20, 1_000);
        _mockLtv(LOAN_A, 9_000);
        // Topped-up opposing FallbackPending candidate B.
        _seedToppedUpFallback(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 600, mockERC20, 800, 200, 760, 20);

        (bool found, uint256 cid) =
            MetricsFacet(address(diamond)).hasInternalMatchCandidate(LOAN_A);
        assertTrue(found, "topped-up FallbackPending candidate is now surfaced");
        assertEq(cid, LOAN_B, "candidate is B");
    }

    // ───── #591 Codex #605 P1 — exhausted custody row is non-matchable ─────

    /// @notice A topped-up FallbackPending leg whose fallback custody
    ///         row is fully exhausted (snapshotTotal == 0; only the vault
    ///         top-up remains, so `collateralAmount > 0` but the matchable
    ///         custody row is 0) must be rejected by the direct trigger
    ///         BEFORE any funds move — otherwise it would receive a one-sided
    ///         match draining the counterparty.
    function test_toppedUp_exhaustedDiamond_directTrigger_reverts() public {
        // A: principal 600, snapshotTotal 0 + topUp 500 = 500 collateral, all vault.
        //    _matchable(A) == row == 0.
        // Raw: no real flow leaves an empty custody row beside a live top-up
        // (see _seedExhaustedToppedUpFallbackRaw).
        _seedExhaustedToppedUpFallbackRaw(LOAN_A, lender, borrower, mockERC20, 600, mockCollateralERC20, 500);
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 600, mockERC20, 600);
        _mockLtv(LOAN_B, 9_000);

        uint256 bCollatBefore = _getLoan(LOAN_B).collateralAmount;

        vm.prank(matcher);
        vm.expectRevert(
            abi.encodeWithSelector(
                RiskMatchLiquidationFacet.InternalMatchNoMatchableCollateral.selector, LOAN_A
            )
        );
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);

        // Counterparty untouched — the revert rolled back before any transfer.
        assertEq(_getLoan(LOAN_B).collateralAmount, bCollatBefore, "counterparty not drained");
    }

    /// @notice An exhausted-Diamond topped-up FallbackPending loan must NOT be
    ///         surfaced as a match candidate (so it can't drain a scanning
    ///         counterparty via auto-dispatch). It is filtered WHILE scanning.
    function test_toppedUp_exhaustedDiamond_notSurfacedByScan() public {
        // B (the scanning loan) is a viable Active leg looking for a partner.
        _seedLoan(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 600, mockERC20, 600);
        _mockLtv(LOAN_B, 9_000);
        // A is the exhausted-Diamond topped-up FallbackPending candidate.
        // Raw: no real flow leaves an empty custody row beside a live top-up
        // (see _seedExhaustedToppedUpFallbackRaw).
        _seedExhaustedToppedUpFallbackRaw(LOAN_A, lender, borrower, mockERC20, 600, mockCollateralERC20, 500);

        (bool found, uint256 cid) =
            MetricsFacet(address(diamond)).hasInternalMatchCandidate(LOAN_B);
        assertTrue(!found || cid != LOAN_A, "exhausted-Diamond leg must not be a candidate");
    }
}
