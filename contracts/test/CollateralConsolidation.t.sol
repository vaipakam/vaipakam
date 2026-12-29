// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";

import {SetupTest} from "./SetupTest.t.sol";
import {ConsolidationFacet} from "../src/facets/ConsolidationFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC4907Mock} from "./mocks/ERC4907Mock.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

/**
 * @title CollateralConsolidation.t.sol
 * @notice #594 PR-1 — exercises {LibConsolidation} via the standalone
 *         {ConsolidationFacet} entry points: a transferred borrower position is
 *         consolidated into the current NFT-holder's vault (collateral moved +
 *         lien re-keyed + anchor re-pointed), the no-op fast paths, the excluded
 *         states, and the holder/sanctions gates. Eager-path wiring lands in
 *         PR-2/PR-3; here we drive the primitive directly.
 *
 *         Loans are direct-seeded via {TestMutatorFacet} (bypassing the offer /
 *         accept / HF≥1.5 flow) and the position-NFT `ownerOf` is mocked to the
 *         transferred holder, mirroring the `InternalMatchExecution` harness.
 */
contract CollateralConsolidationTest is SetupTest {
    uint256 internal constant LOAN = 7001;

    address internal lenderA;
    address internal borrowerOrig;
    address internal holder;
    ERC20Mock internal collat;
    ERC20Mock internal principal;

    uint256 internal constant COLL_AMT = 1_000e18;

    function setUp() public {
        setupHelper();
        lenderA = makeAddr("lenderA");
        borrowerOrig = makeAddr("borrowerOrig");
        holder = makeAddr("holder");
        collat = new ERC20Mock("Collateral", "COLL", 18);
        principal = new ERC20Mock("Principal", "PRN", 18);
    }

    // ─── scaffold ───────────────────────────────────────────────────────────

    /// @dev Seed an Active ERC-20 loan, fund the original borrower's vault with
    ///      the collateral, mirror the protocol-tracked counter, and create the
    ///      collateral lien + aggregate keyed under the original borrower.
    function _seedBorrowerLoan() internal {
        LibVaipakam.Loan memory l;
        l.id = LOAN;
        l.status = LibVaipakam.LoanStatus.Active;
        l.lender = lenderA;
        l.borrower = borrowerOrig;
        l.borrowerTokenId = LOAN; // mock ownerOf(LOAN)
        l.lenderTokenId = LOAN + 1;
        l.principalAsset = address(principal);
        l.principal = 500e18;
        l.collateralAsset = address(collat);
        l.collateralAmount = COLL_AMT;
        l.collateralAssetType = LibVaipakam.AssetType.ERC20;
        l.assetType = LibVaipakam.AssetType.ERC20;
        l.principalLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        l.collateralLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        l.liquidationLtvBpsAtInit = 8_500;
        TestMutatorFacet(address(diamond)).scaffoldActiveLoan(LOAN, l);

        address bVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(
            borrowerOrig
        );
        collat.mint(bVault, COLL_AMT);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(
            borrowerOrig, address(collat), COLL_AMT
        );
        TestMutatorFacet(address(diamond)).setLoanCollateralLienRaw(
            LOAN, borrowerOrig, address(collat), 0, COLL_AMT, LibVaipakam.AssetType.ERC20
        );
        TestMutatorFacet(address(diamond)).setEncumberedRaw(
            borrowerOrig, address(collat), 0, COLL_AMT
        );
    }

    /// @dev Mock `ownerOf(borrowerTokenId)` → `who` (the transferred holder).
    function _mockBorrowerHolder(address who) internal {
        LibTestPositionNFT.mockHolder(address(diamond), LOAN, who);
    }

    function _getLoan() internal view returns (LibVaipakam.Loan memory) {
        return LoanFacet(address(diamond)).getLoanDetails(LOAN);
    }

    function _enc(address user) internal view returns (uint256) {
        return MetricsFacet(address(diamond)).getEncumbered(user, address(collat), 0);
    }

    function _tracked(address user) internal view returns (uint256) {
        return VaultFactoryFacet(address(diamond)).getTrackedHolding(
            user, address(collat), 0
        );
    }

    // ─── tests ──────────────────────────────────────────────────────────────

    /// Test 1 — borrower NFT transferred, then standalone consolidation:
    /// collateral physically moves to the holder's vault, lien aggregate
    /// conserved (old → 0, new → amount), `loan.borrower == holder`.
    function test_StandaloneBorrower_MovesCollateralAndReanchors() public {
        _seedBorrowerLoan();
        _mockBorrowerHolder(holder);

        vm.prank(holder);
        ConsolidationFacet(address(diamond)).consolidateCollateralToHolder(LOAN);

        assertEq(_getLoan().borrower, holder, "anchor re-pointed to holder");

        address hVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(holder);
        assertEq(collat.balanceOf(hVault), COLL_AMT, "collateral physically in holder vault");
        assertEq(_tracked(holder), COLL_AMT, "tracked balance moved to holder");
        assertEq(_tracked(borrowerOrig), 0, "tracked balance left original vault");

        // Lien aggregate conserved.
        assertEq(_enc(borrowerOrig), 0, "old encumbered zeroed");
        assertEq(_enc(holder), COLL_AMT, "new encumbered == amount");
    }

    /// Test 3 — no-op fast path: a non-transferred loan (holder == stored)
    /// consolidates to a no-op (no asset move, no revert).
    function test_NoOpFastPath_NotTransferred() public {
        _seedBorrowerLoan();
        _mockBorrowerHolder(borrowerOrig); // current == stored

        vm.prank(borrowerOrig);
        ConsolidationFacet(address(diamond)).consolidateCollateralToHolder(LOAN);

        // Nothing moved.
        assertEq(_getLoan().borrower, borrowerOrig, "anchor unchanged");
        assertEq(_tracked(borrowerOrig), COLL_AMT, "collateral stays put");
        assertEq(_enc(borrowerOrig), COLL_AMT, "lien stays put");
    }

    /// Test 6 — FallbackPending is excluded entirely → ConsolidationNotAllowed.
    function test_FallbackPending_Reverts() public {
        _seedBorrowerLoan();
        TestMutatorFacet(address(diamond)).scaffoldLoanStatusChange(
            LOAN, LibVaipakam.LoanStatus.Active, LibVaipakam.LoanStatus.FallbackPending
        );
        _mockBorrowerHolder(holder);

        vm.prank(holder);
        vm.expectRevert(IVaipakamErrors.ConsolidationNotAllowed.selector);
        ConsolidationFacet(address(diamond)).consolidateCollateralToHolder(LOAN);
    }

    /// Test (auth) — a non-holder caller reverts NotNFTOwner.
    function test_NonHolderCaller_Reverts() public {
        _seedBorrowerLoan();
        _mockBorrowerHolder(holder);

        vm.prank(makeAddr("randomCaller"));
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        ConsolidationFacet(address(diamond)).consolidateCollateralToHolder(LOAN);
    }

    /// Test 10 — double consolidation is idempotent (second call is a no-op).
    function test_DoubleConsolidation_Idempotent() public {
        _seedBorrowerLoan();
        _mockBorrowerHolder(holder);

        vm.prank(holder);
        ConsolidationFacet(address(diamond)).consolidateCollateralToHolder(LOAN);
        // After the first, the anchor is the holder; ownerOf is still the holder,
        // so the second call hits the AlreadyConsolidated no-op (no revert).
        vm.prank(holder);
        ConsolidationFacet(address(diamond)).consolidateCollateralToHolder(LOAN);

        assertEq(_getLoan().borrower, holder, "still anchored to holder");
        assertEq(_enc(holder), COLL_AMT, "lien unchanged on second call");
    }

    /// Test 9 — ERC-721 collateral moves via the Diamond-mediated two-leg move
    /// (arming the ReceiverFacet pin): the NFT ends up in the holder's vault,
    /// the lien re-keys, the anchor re-points, and the tracked row for the
    /// token moves with it.
    function test_ERC721Collateral_TwoLegMoveViaReceiver() public {
        ERC4907Mock nft = new ERC4907Mock("NFT", "NFT");
        uint256 tokenId = 42;

        LibVaipakam.Loan memory l;
        l.id = LOAN;
        l.status = LibVaipakam.LoanStatus.Active;
        l.lender = lenderA;
        l.borrower = borrowerOrig;
        l.borrowerTokenId = LOAN;
        l.lenderTokenId = LOAN + 1;
        l.principalAsset = address(principal);
        l.principal = 500e18;
        l.collateralAsset = address(nft);
        l.collateralTokenId = tokenId;
        l.collateralAssetType = LibVaipakam.AssetType.ERC721;
        l.assetType = LibVaipakam.AssetType.ERC20;
        l.principalLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        l.collateralLiquidity = LibVaipakam.LiquidityStatus.Illiquid;
        TestMutatorFacet(address(diamond)).scaffoldActiveLoan(LOAN, l);

        address bVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(
            borrowerOrig
        );
        nft.mint(bVault, tokenId);
        // The mint bypasses the deposit chokepoint, so seed its tracked row
        // (an NFT the ledger does not record is not movable until adopted).
        TestMutatorFacet(address(diamond)).setTrackedHoldingRaw(borrowerOrig, address(nft), tokenId, 1);
        TestMutatorFacet(address(diamond)).setLoanCollateralLienRaw(
            LOAN, borrowerOrig, address(nft), tokenId, 1, LibVaipakam.AssetType.ERC721
        );
        TestMutatorFacet(address(diamond)).setEncumberedRaw(
            borrowerOrig, address(nft), tokenId, 1
        );

        _mockBorrowerHolder(holder);
        address hVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(holder);

        vm.prank(holder);
        ConsolidationFacet(address(diamond)).consolidateCollateralToHolder(LOAN);

        // NFT physically ended up in the holder's vault (two-leg move worked).
        assertEq(nft.ownerOf(tokenId), hVault, "NFT moved to holder vault");
        assertEq(_getLoan().borrower, holder, "anchor re-pointed");
        // Lien re-keyed (keyed by tokenId for NFTs).
        assertEq(
            MetricsFacet(address(diamond)).getEncumbered(borrowerOrig, address(nft), tokenId),
            0, "old NFT lien zeroed"
        );
        assertEq(
            MetricsFacet(address(diamond)).getEncumbered(holder, address(nft), tokenId),
            1, "new NFT lien == 1"
        );
        // The tracked row moved with the token.
        assertEq(
            VaultFactoryFacet(address(diamond)).getTrackedHolding(borrowerOrig, address(nft), tokenId),
            0, "old tracked row zeroed"
        );
        assertEq(
            VaultFactoryFacet(address(diamond)).getTrackedHolding(holder, address(nft), tokenId),
            1, "holder tracked row == 1"
        );
        // The pin was consumed — the Diamond is no longer armed to accept NFTs.
        // (A follow-up call with the flag cleared would revert UnexpectedNFTReceipt.)
    }

    /// Test 8 — a sanctioned current holder reverts on the Tier-1 standalone
    /// path (SanctionedAddress), before any move.
    function test_SanctionedHolder_Reverts() public {
        _seedBorrowerLoan();
        _mockBorrowerHolder(holder);

        MockSanctionsList oracle = new MockSanctionsList();
        oracle.setFlagged(holder, true);
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(oracle));

        vm.prank(holder);
        vm.expectRevert(
            abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, holder)
        );
        ConsolidationFacet(address(diamond)).consolidateCollateralToHolder(LOAN);
    }

    /// #659 P1 — a STORED (departed) owner flagged AFTER transferring the
    /// position must NOT brick consolidation. The asset is pushed OUT of their
    /// vault to the already-sanctions-checked clean holder, so the from-side
    /// Tier-1 gate in `getOrCreateUserVault(stored)` is bypassed for that one
    /// move. Without the fix this reverts `SanctionedAddress(borrowerOrig)` and
    /// strands the close-out (the downstream claim would hit the same gate).
    function test_SanctionedStoredOwner_MoveStillSucceeds() public {
        _seedBorrowerLoan();
        _mockBorrowerHolder(holder);

        MockSanctionsList oracle = new MockSanctionsList();
        oracle.setFlagged(borrowerOrig, true); // departed owner flagged post-transfer
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(oracle));

        // Holder (clean) consolidates; collateral physically moves despite the
        // stored owner now being flagged.
        vm.prank(holder);
        ConsolidationFacet(address(diamond)).consolidateCollateralToHolder(LOAN);

        assertEq(_getLoan().borrower, holder, "borrower anchor re-pointed");
        assertEq(_tracked(holder), COLL_AMT, "collateral moved to clean holder");
        assertEq(_tracked(borrowerOrig), 0, "flagged departed vault drained");
        // The bypass window must be closed again after the move: a normal
        // resolution of the still-flagged party reverts under the Tier-1 gate.
        vm.expectRevert(
            abi.encodeWithSelector(
                LibVaipakam.SanctionedAddress.selector,
                borrowerOrig
            )
        );
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrowerOrig);
    }

    /// Test 16 — a live borrower-side prepay listing excludes BORROWER
    /// consolidation (side-scoped, D-3 principle 1) → ConsolidationNotAllowed.
    function test_PrepayListing_BorrowerExcluded() public {
        _seedBorrowerLoan();
        TestMutatorFacet(address(diamond)).setPrepayListingOrderHash(
            LOAN, keccak256("live-listing")
        );
        _mockBorrowerHolder(holder);

        vm.prank(holder);
        vm.expectRevert(IVaipakamErrors.ConsolidationNotAllowed.selector);
        ConsolidationFacet(address(diamond)).consolidateCollateralToHolder(LOAN);
    }

    /// Test 23 — lender side, no held-payment reservation (the
    /// common active-transfer case): consolidation succeeds as anchor-only (no
    /// collateral move, no assert on the absent lien).
    function test_LenderSide_AnchorOnly_NoReservation() public {
        _seedBorrowerLoan();
        // Transfer the LENDER position NFT (lenderTokenId == LOAN + 1).
        LibTestPositionNFT.mockHolder(address(diamond), LOAN + 1, holder);

        vm.prank(holder);
        ConsolidationFacet(address(diamond)).consolidatePrincipalToHolder(LOAN);

        assertEq(_getLoan().lender, holder, "lender anchor re-pointed");
        // Borrower side untouched; collateral stays in the original vault.
        assertEq(_getLoan().borrower, borrowerOrig, "borrower anchor unchanged");
        assertEq(_tracked(borrowerOrig), COLL_AMT, "collateral untouched on lender consolidation");
    }

    /// #655 Msj — an NFT-rental loan (assetType != ERC20) is excluded entirely
    /// (out of #594 scope) → ConsolidationNotAllowed, no asset moved.
    function test_NftRental_Excluded() public {
        _seedBorrowerLoan();
        // Flip the loan into a rental: the LENT asset is an NFT.
        LibVaipakam.Loan memory l = _getLoan();
        l.assetType = LibVaipakam.AssetType.ERC721;
        TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
        _mockBorrowerHolder(holder);

        vm.prank(holder);
        vm.expectRevert(IVaipakamErrors.ConsolidationNotAllowed.selector);
        ConsolidationFacet(address(diamond)).consolidateCollateralToHolder(LOAN);
        assertEq(_tracked(borrowerOrig), COLL_AMT, "collateral untouched on excluded rental");
    }

    /// @dev Payments held for the lender side move with the position into the
    ///      holder's vault, in every asset, and stay reserved there.
    function test_HeldForLender_MovesWithItsReservation() public {
        _seedBorrowerLoan();
        address asset = address(new ERC20Mock("Owed", "OWED", 18));
        LibVaipakam.Loan memory l = _getLoan();
        l.principalAsset = asset;
        TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
        uint256 held = 100e18;
        address v = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(l.lender);
        deal(asset, v, held);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(l.lender, asset, held);
        TestMutatorFacet(address(diamond)).setHeldForLenderRaw(LOAN, held);
        TestMutatorFacet(address(diamond)).setHeldForLenderEncumberedRaw(LOAN, asset, held);
        TestMutatorFacet(address(diamond)).setEncumberedRaw(l.lender, asset, 0, held);

        LibTestPositionNFT.mockHolder(address(diamond), LOAN + 1, holder);
        vm.prank(holder);
        ConsolidationFacet(address(diamond)).consolidatePrincipalToHolder(LOAN);
        assertEq(_getLoan().lender, holder, "the lender side follows the token");
        assertEq(TestMutatorFacet(address(diamond)).getEncumberedRaw(l.lender, asset, 0), 0, "released there");
        assertEq(TestMutatorFacet(address(diamond)).getEncumberedRaw(holder, asset, 0), held, "reserved here");
        assertEq(TestMutatorFacet(address(diamond)).getHeldForLenderEncumberedRaw(LOAN), held);
    }

    /// #655 Msl — re-anchoring to a holder ALREADY indexed for the loan must not
    /// duplicate the userLoanIds entry.
    function test_AppendIndex_NoDuplicate() public {
        _seedBorrowerLoan();
        _mockBorrowerHolder(holder);
        // Pre-index the loan for the holder (simulate a prior indexing).
        TestMutatorFacet(address(diamond)).pushUserLoanIdRaw(holder, LOAN);

        vm.prank(holder);
        ConsolidationFacet(address(diamond)).consolidateCollateralToHolder(LOAN);

        // Exactly one entry for the holder (dup-protected).
        assertEq(
            MetricsFacet(address(diamond)).getUserLoanCount(holder), 1,
            "no duplicate loan index"
        );
    }

    /// A position that goes to a holder, back, and to the holder again leaves
    /// one entry in each wallet's list.
    function test_ThereAndBack_ListsTheLoanOnce() public {
        _seedBorrowerLoan();
        address[3] memory stops = [holder, borrowerOrig, holder];
        for (uint256 i; i < stops.length; ++i) {
            _mockBorrowerHolder(stops[i]);
            vm.prank(stops[i]);
            ConsolidationFacet(address(diamond)).consolidateCollateralToHolder(LOAN);
            assertEq(_getLoan().borrower, stops[i]);
        }
        assertEq(MetricsFacet(address(diamond)).getUserLoanCount(holder), 1);
        assertEq(MetricsFacet(address(diamond)).getUserLoanCount(borrowerOrig), 1);
    }

    /// Test 17 — terminal loan with the (mock-burned) NFT takes the no-op path
    /// (status-gated before ownerOf), does NOT revert.
    function test_Terminal_NoOp() public {
        _seedBorrowerLoan();
        TestMutatorFacet(address(diamond)).scaffoldLoanStatusChange(
            LOAN, LibVaipakam.LoanStatus.Active, LibVaipakam.LoanStatus.Settled
        );
        // No ownerOf mock — a terminal loan must not resolve the holder.
        vm.prank(holder);
        ConsolidationFacet(address(diamond)).consolidateCollateralToHolder(LOAN);
        // Benign no-op: nothing moved, no revert.
        assertEq(_getLoan().borrower, borrowerOrig, "anchor unchanged on terminal");
    }

    /// A token that refuses the holder's vault leaves the borrower side whole
    /// where it was, for a step that must go on. The holder's own request
    /// names the refusal instead.
    function test_RefusedVault_SideStaysWhole() public {
        _seedBorrowerLoan();
        _mockBorrowerHolder(holder);
        LibTestPositionNFT.mockHolder(address(diamond), LOAN + 1, lenderA);
        address hVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(holder);
        vm.mockCallRevert(address(collat), abi.encodeCall(collat.transfer, (hVault, COLL_AMT)), "refused");

        vm.prank(address(diamond));
        ConsolidationFacet(address(diamond)).eagerConsolidateBothSides(LOAN);
        assertEq(_getLoan().borrower, borrowerOrig, "the side stays");
        assertEq(_enc(borrowerOrig), COLL_AMT, "with its lien");
        assertEq(_enc(holder), 0);
        assertEq(_tracked(borrowerOrig), COLL_AMT, "and its collateral");
        assertEq(MetricsFacet(address(diamond)).getUserLoanCount(holder), 0, "nothing is left half done");

        vm.prank(holder);
        vm.expectRevert();
        ConsolidationFacet(address(diamond)).consolidateCollateralToHolder(LOAN);
    }

    /// The lender side follows the same rule with the money held for it.
    function test_RefusedVault_LenderSideStaysWhole() public {
        _seedBorrowerLoan();
        uint256 held = 100e18;
        address lVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lenderA);
        principal.mint(lVault, held);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(lenderA, address(principal), held);
        TestMutatorFacet(address(diamond)).setHeldForLenderRaw(LOAN, held);
        TestMutatorFacet(address(diamond)).setHeldForLenderEncumberedRaw(LOAN, address(principal), held);
        TestMutatorFacet(address(diamond)).setEncumberedRaw(lenderA, address(principal), 0, held);
        _mockBorrowerHolder(borrowerOrig);
        LibTestPositionNFT.mockHolder(address(diamond), LOAN + 1, holder);
        address hVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(holder);
        vm.mockCallRevert(address(principal), abi.encodeCall(principal.transfer, (hVault, held)), "refused");

        vm.prank(address(diamond));
        ConsolidationFacet(address(diamond)).consolidateSideOrStay(LOAN, true);
        assertEq(_getLoan().lender, lenderA, "the side stays");
        assertEq(TestMutatorFacet(address(diamond)).getHeldForLenderEncumberedRaw(LOAN), held, "reserved there");
    }

    /// A failure that is no token's refusal still stops the step.
    function test_OtherFailure_StopsTheStep() public {
        _seedBorrowerLoan();
        _mockBorrowerHolder(holder);
        address bVault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(borrowerOrig);
        deal(address(collat), bVault, COLL_AMT - 1);
        vm.prank(address(diamond));
        vm.expectRevert();
        ConsolidationFacet(address(diamond)).eagerConsolidateBothSides(LOAN);
    }

    /// #658 — the eager cross-facet entry points are internal-only (callable
    /// solely via the Diamond's own `address(this)` cross-facet call from a
    /// close-out host). A direct external call must revert OnlyDiamondInternal,
    /// so no external actor can drive a Tier-2 (skip-not-block) consolidation
    /// that bypasses the holder/sanctions gate the standalone entries enforce.
    function test_EagerEntries_InternalOnly() public {
        _seedBorrowerLoan();
        vm.expectRevert(ConsolidationFacet.OnlyDiamondInternal.selector);
        ConsolidationFacet(address(diamond)).eagerConsolidateToHolder(LOAN, false);

        vm.expectRevert(ConsolidationFacet.OnlyDiamondInternal.selector);
        ConsolidationFacet(address(diamond)).eagerConsolidateBothSides(LOAN);

        vm.expectRevert(ConsolidationFacet.OnlyDiamondInternal.selector);
        ConsolidationFacet(address(diamond)).consolidateSideOrStay(LOAN, false);
    }
}
