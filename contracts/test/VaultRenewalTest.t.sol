// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestCalmPair} from "./helpers/LibTestCalmPair.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferMatchIntentFacet} from "../src/facets/OfferMatchIntentFacet.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {VaultLedger} from "../src/vault/VaultLedger.sol";
import {LibVaultLienTypes as LT} from "../src/vault/LibVaultLienTypes.sol";
import {LibVaultLienRows} from "../src/vault/LibVaultLienRows.sol";

/**
 * @title  VaultRenewalTest
 * @notice #3379 B3 part 2c-3b — a lending balance renews what its loans
 *         return only as the vault allows: the vault records each loan the
 *         balance funded, from what the row gave up for it, and widens the
 *         row again only within the renewal terms its owner signed (the
 *         ceiling on the row plus what its loans owe, interest only where
 *         allowed, before the end date, never after a lock).
 */
contract VaultRenewalTest is SetupTest {
    address internal solver;

    uint256 internal constant PRINCIPAL = 1000 ether;
    uint256 internal constant MAX_EXPOSURE = 10_000 ether;
    uint256 internal constant MIN_RATE_BPS = 500;
    uint16 internal constant MAX_INIT_LTV_BPS = 5000;
    uint32 internal constant MAX_DURATION = 30;
    uint256 internal constant MIN_FILL = 100 ether;

    /// @dev Whether the borrower's offer allows partial repayment.
    bool internal partialRepay;

    function setUp() public {
        setupHelper();
        solver = makeAddr("intentSolver");
        vm.startPrank(owner);
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        vm.stopPrank();
        vm.prank(owner);
        LenderIntentFacet(address(diamond)).setLenderIntentEnabled(true);
        LibTestCalmPair.checkpoint(address(diamond), mockCollateralERC20, mockERC20);
    }

    function _setIntent() internal {
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 0, MAX_EXPOSURE, MIN_RATE_BPS,
            MAX_INIT_LTV_BPS, MAX_DURATION, MIN_FILL, false, 0, partialRepay, true,
            LibVaipakam.IntentRateTerms(0, 0, false),
            type(uint64).max
        );
        LibTestTiming.waitOutIntentAge(address(diamond), lender, mockERC20, mockCollateralERC20);
    }

    function _fund(uint256 amount, uint256 ceiling, bool interest, uint64 until) internal {
        ERC20Mock(mockERC20).mint(lender, amount);
        vm.prank(lender);
        ERC20(mockERC20).approve(address(diamond), amount);
        vm.prank(lender);
        LibTestOfferPost.addLendingBalance(address(diamond), mockERC20, amount, ceiling, interest, until);
    }

    function _fill() internal returns (uint256 loanId, address b) {
        _setIntent();
        b = _newBorrower("renewB");
        uint256 cp = _postBorrower(b);
        vm.prank(solver);
        loanId = OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    function _fillAndRepay(uint256 ceiling, bool interest, uint64 until) internal returns (uint256 loanId) {
        _fund(PRINCIPAL, ceiling, interest, until);
        address b;
        (loanId, b) = _fill();
        vm.prank(b);
        RepayFacet(address(diamond)).repayLoan(loanId);
    }

    function _vault(address who) internal returns (VaipakamVaultImplementation) {
        return VaipakamVaultImplementation(OfferCreateFacet(address(diamond)).getUserVault(who));
    }

    function _funded(uint256 loanId) internal returns (LT.Funded memory) {
        return abi.decode(_vault(lender).ledger(abi.encodeCall(VaultLedger.fundedOf, (loanId))), (LT.Funded));
    }

    function _owedOut() internal returns (uint256) {
        return abi.decode(_vault(lender).ledger(abi.encodeCall(VaultLedger.owedOutOf, (mockERC20))), (uint256));
    }

    function _row() internal returns (uint256) {
        return abi.decode(
            _vault(lender).ledger(abi.encodeCall(VaultLedger.lienOf, (LT.LENDING_MANDATE, uint256(uint160(mockERC20))))),
            (LT.Lien)
        ).amount;
    }

    function _key() internal view returns (bytes32) {
        return LT.key(LT.LENDING_MANDATE, uint256(uint160(mockERC20)));
    }

    function _newBorrower(string memory name) internal returns (address b) {
        b = makeAddr(name);
        ERC20Mock(mockERC20).mint(b, 1_000_000 ether);
        ERC20Mock(mockCollateralERC20).mint(b, 1_000_000 ether);
        vm.prank(b);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(b);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.prank(b);
        ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(b, LibVaipakam.KYCTier.Tier2);
    }

    function _postBorrower(address creator) internal returns (uint256 offerId) {
        vm.prank(creator);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: MIN_RATE_BPS,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 2 * PRINCIPAL,
                durationDays: MAX_DURATION,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: partialRepay,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: PRINCIPAL,
                interestRateBpsMax: MIN_RATE_BPS + 100,
                collateralAmountMax: 2 * PRINCIPAL,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                dueBy: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: !partialRepay,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000
            }),
            type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), offerId); // #3443
    }

    // ─── The funding record ─────────────────────────────────────────────

    function test_fill_recordsWhatTheRowGaveUp() public {
        _fund(PRINCIPAL, type(uint256).max, true, type(uint64).max);
        (uint256 loanId,) = _fill();
        LT.Funded memory f = _funded(loanId);
        assertEq(f.key, _key(), "the lending balance row funded it");
        assertEq(f.drew, PRINCIPAL, "what left the row for the loan");
        assertEq(f.renewed, 0);
        assertEq(_owedOut(), PRINCIPAL, "the row's loans owe it the principal");
    }

    function test_claimWithoutRenewal_endsTheRecord() public {
        uint256 loanId = _fillAndRepay(type(uint256).max, true, type(uint64).max);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertEq(_funded(loanId).key, bytes32(0), "record ended");
        assertEq(_owedOut(), 0, "nothing owed to the row any more");
    }

    // ─── Renewals within the owner's terms ──────────────────────────────

    function test_roll_renewsWithinTheTerms_andEndsTheRecord() public {
        uint256 loanId = _fillAndRepay(type(uint256).max, true, type(uint64).max);
        assertEq(_row(), 0, "the fill drew the row");
        vm.recordLogs();
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
        uint256 row = _row();
        assertGt(row, PRINCIPAL, "principal and interest set aside again");
        assertEq(_funded(loanId).key, bytes32(0), "the roll ended the record");
        assertEq(_owedOut(), 0);
    }

    function test_roll_refusedWithoutRenewalTerms() public {
        uint256 loanId = _fillAndRepay(0, false, 0);
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.StandingWidenRefused.selector, _key(), uint8(2)));
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
    }

    function test_roll_refusedPastTheCeiling() public {
        uint256 loanId = _fillAndRepay(PRINCIPAL, true, type(uint64).max);
        // Principal plus interest would pass the ceiling the owner signed.
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.StandingWidenRefused.selector, _key(), uint8(6)));
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
    }

    function test_roll_refusesInterestTheTermsDoNotRenew() public {
        uint256 loanId = _fillAndRepay(type(uint256).max, false, type(uint64).max);
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.StandingWidenRefused.selector, _key(), uint8(8)));
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
    }

    function test_roll_refusedPastTheEndDate() public {
        uint64 until = uint64(block.timestamp + 10 days);
        uint256 loanId = _fillAndRepay(type(uint256).max, true, until);
        vm.warp(uint256(until) + 1);
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.StandingWidenRefused.selector, _key(), uint8(2)));
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
    }

    function test_roll_refusedAfterALock() public {
        uint256 loanId = _fillAndRepay(type(uint256).max, true, type(uint64).max);
        LibTestProtection.enable(address(diamond), lender, 2 days);
        LibTestProtection.lock(address(diamond), lender, lender);
        vm.expectRevert();
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
    }

    // ─── Principal is what the loan no longer owes ──────────────────────

    /// @dev A return while the whole principal is still out is interest,
    ///      and terms that do not renew interest refuse it.
    function test_renew_returnBeforeAnyPrincipalIsBackIsInterest() public {
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        (uint256 loanId,) = _fill();
        VaipakamVaultImplementation v = _vault(lender);
        bytes32 k = _key();
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.StandingWidenRefused.selector, k, uint8(8)));
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienRenew, (mockERC20, loanId, 1 ether, PRINCIPAL, false)));
    }

    /// @dev After half the principal is repaid, only that half counts as
    ///      principal; one unit more is interest.
    function test_renew_principalBoundedByWhatWasRepaid() public {
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        (uint256 loanId,) = _fill();
        VaipakamVaultImplementation v = _vault(lender);
        bytes32 k = _key();
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.StandingWidenRefused.selector, k, uint8(8)));
        vm.prank(address(diamond));
        v.ledger(
            abi.encodeCall(VaultLedger.lienRenew, (mockERC20, loanId, PRINCIPAL / 2 + 1, PRINCIPAL / 2, false))
        );
    }

    // ─── Principal paid out is not principal again ─────────────────────

    /// @dev Principal a return paid out (not renewed) counts as back: a
    ///      later last return can renew only the principal still owed, and
    ///      the rest is interest the owner's terms must allow.
    function test_returnPaid_principalPaidOutIsNotRenewedAgain() public {
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        (uint256 loanId,) = _fill();
        VaipakamVaultImplementation v = _vault(lender);
        bytes32 k = _key();
        uint256 owedBefore = _owedOut();
        vm.expectEmit(true, true, false, true, address(v));
        emit VaultLedger.LienReturnPaid(k, loanId, 100 ether);
        vm.prank(address(diamond));
        v.ledger(
            abi.encodeCall(VaultLedger.lienReturnPaid, (mockERC20, loanId, 110 ether, PRINCIPAL - 100 ether))
        );
        assertEq(_funded(loanId).renewed, 100 ether, "the repaid principal is accounted for");
        assertEq(_owedOut(), owedBefore - 100 ether, "and no longer owed to the row");

        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.StandingWidenRefused.selector, k, uint8(8)));
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienRenew, (mockERC20, loanId, PRINCIPAL - 100 ether + 1, 0, true)));
    }

    /// @dev A return with no principal in it (interest only) books nothing.
    function test_returnPaid_interestOnlyBooksNothing() public {
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        (uint256 loanId,) = _fill();
        VaipakamVaultImplementation v = _vault(lender);
        uint256 owedBefore = _owedOut();
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienReturnPaid, (mockERC20, loanId, 5 ether, PRINCIPAL)));
        assertEq(_funded(loanId).renewed, 0);
        assertEq(_owedOut(), owedBefore);
    }

    /// @dev A loan the vault holds no record of is left as it is.
    function test_returnPaid_noRecordIsANoOp() public {
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        VaipakamVaultImplementation v = _vault(lender);
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienReturnPaid, (mockERC20, 777, 5 ether, 0)));
        assertEq(_funded(777).key, bytes32(0));
    }

    /// @dev End to end: the lender claims a partial repayment mid-loan; the
    ///      vault counts its principal as back, so the final roll cannot
    ///      renew that principal a second time, and a row whose terms do not
    ///      renew interest refuses the roll.
    function test_claimMidLoan_thenRollCannotRenewTheClaimedPrincipal() public {
        partialRepay = true;
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        (uint256 loanId, address b) = _fill();
        uint256 owedBefore = _owedOut();
        vm.warp(vm.getBlockTimestamp() + 5 days);
        vm.prank(b);
        RepayFacet(address(diamond)).repayPartial(loanId, 400 ether);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimHeldForLender(loanId);
        assertEq(_funded(loanId).renewed, 400 ether, "the claimed principal is back");
        assertEq(_owedOut(), owedBefore - 400 ether, "and no longer owed to the row");

        // The last return carries interest on what is still out.
        vm.warp(vm.getBlockTimestamp() + 5 days);
        vm.prank(b);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.StandingWidenRefused.selector, _key(), uint8(8)));
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
    }

    // ─── A loan bought below par ───────────────────────────────────────

    /// @dev Records loan 777 as bought for `paid` against `face` of
    ///      principal: the row gives up `paid` and the vault records it, in
    ///      one call (the draw note is transient).
    function buyBelowPar(uint256 paid, uint256 face) external {
        VaipakamVaultImplementation v = _vault(lender);
        vm.startPrank(address(diamond));
        v.ledger(
            abi.encodeCall(
                VaultLedger.lienAdjust, (LT.LENDING_MANDATE, uint256(uint160(mockERC20)), mockERC20, 0, paid, false)
            )
        );
        v.ledger(abi.encodeCall(VaultLedger.lienFunded, (mockERC20, 777, paid, face)));
        vm.stopPrank();
    }

    /// @dev Bought 1,000 of principal for 900: a repayment of 100 principal
    ///      returns 90 of what the row paid; the other 10 is the discount,
    ///      interest the owner's terms must allow.
    function test_belowPar_repaidPrincipalReturnsItsShareOfWhatWasPaid() public {
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        this.buyBelowPar(900 ether, PRINCIPAL);
        LT.Funded memory f = _funded(777);
        assertEq(f.drew, 900 ether);
        assertEq(f.face, PRINCIPAL);
        VaipakamVaultImplementation v = _vault(lender);
        bytes32 k = _key();
        uint256 owedBefore = _owedOut();

        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.StandingWidenRefused.selector, k, uint8(8)));
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienRenew, (mockERC20, 777, 90 ether + 1, PRINCIPAL - 100 ether, false)));

        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienRenew, (mockERC20, 777, 90 ether, PRINCIPAL - 100 ether, false)));
        assertEq(_funded(777).renewed, 90 ether, "its share of what was paid");
        assertEq(_owedOut(), owedBefore - 90 ether);
    }

    /// @dev The same share when the return is claimed instead of renewed.
    function test_belowPar_claimBooksItsShareOfWhatWasPaid() public {
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        this.buyBelowPar(900 ether, PRINCIPAL);
        VaipakamVaultImplementation v = _vault(lender);
        uint256 owedBefore = _owedOut();
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienReturnPaid, (mockERC20, 777, 100 ether, PRINCIPAL - 100 ether)));
        assertEq(_funded(777).renewed, 90 ether);
        assertEq(_owedOut(), owedBefore - 90 ether, "the funding exposure falls by what was paid back");
    }

    // ─── An advance against the position ───────────────────────────────

    /// @dev An advance of 100 of the loan's principal is principal back to
    ///      the holder: the last return of 900 principal and 10 interest
    ///      renews only the 900, and terms without interest refuse the 10.
    function test_advance_takenPrincipalIsNotRenewedAgain() public {
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        (uint256 loanId,) = _fill();
        VaipakamVaultImplementation v = _vault(lender);
        bytes32 k = _key();
        uint256 owedBefore = _owedOut();
        vm.expectEmit(true, true, false, true, address(v));
        emit VaultLedger.LienAdvanceBooked(k, loanId, 100 ether, true);
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienAdvance, (mockERC20, loanId, 100 ether, true)));
        assertEq(_funded(loanId).advanced, 100 ether);
        assertEq(_owedOut(), owedBefore - 100 ether);

        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.StandingWidenRefused.selector, k, uint8(8)));
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienRenew, (mockERC20, loanId, 910 ether, 0, true)));
    }

    /// @dev The holder's own repayment of the advance gives the principal
    ///      back to renew, never more than was booked.
    function test_advance_repaidByTheHolderIsRenewableAgain() public {
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        (uint256 loanId,) = _fill();
        VaipakamVaultImplementation v = _vault(lender);
        uint256 owedBefore = _owedOut();
        vm.startPrank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienAdvance, (mockERC20, loanId, 100 ether, true)));
        v.ledger(abi.encodeCall(VaultLedger.lienAdvance, (mockERC20, loanId, 500 ether, false)));
        vm.stopPrank();
        assertEq(_funded(loanId).advanced, 0, "never below zero");
        assertEq(_owedOut(), owedBefore, "owed to the row again");
    }

    // ─── An advance the row funds ─────────────────────────────────────

    /// @dev Fund an advance of `amount` on loan 888 from the row, in one call
    ///      (the draw note is transient).
    function giveAdvance(uint256 amount) external {
        VaipakamVaultImplementation v = _vault(lender);
        vm.startPrank(address(diamond));
        v.ledger(
            abi.encodeCall(
                VaultLedger.lienAdjust, (LT.LENDING_MANDATE, uint256(uint160(mockERC20)), mockERC20, 0, amount, false)
            )
        );
        v.ledger(abi.encodeCall(VaultLedger.lienAdvanceOwed, (mockERC20, 888, 0, amount)));
        vm.stopPrank();
    }

    /// @dev The row signed for at most 2,000 in all: with 1,000 lent and
    ///      1,000 out as an advance, a roll of 1,100 would make 2,100.
    function test_advanceOwed_countsTowardTheCeiling() public {
        _fund(2 * PRINCIPAL, 2 * PRINCIPAL, true, type(uint64).max);
        (uint256 loanId,) = _fill();
        this.giveAdvance(PRINCIPAL);
        assertEq(_owedOut(), 2 * PRINCIPAL, "the loan and the advance are both out");
        VaipakamVaultImplementation v = _vault(lender);
        bytes32 k = _key();

        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.StandingWidenRefused.selector, k, uint8(6)));
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienRenew, (mockERC20, loanId, 1100 ether, 0, true)));

        // Paid in part, then more than is left: never below what loans owe.
        vm.startPrank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienAdvanceOwed, (mockERC20, 888, 400 ether, 0)));
        vm.stopPrank();
        assertEq(_owedOut(), 2 * PRINCIPAL - 400 ether);
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienAdvanceOwed, (mockERC20, 888, 5000 ether, 0)));
        assertEq(_owedOut(), PRINCIPAL, "only the loan is out");
    }

    /// @dev An advance the row gave nothing for in this transaction records
    ///      nothing.
    function test_advanceOwed_recordsNothingWithoutADraw() public {
        _fund(PRINCIPAL, type(uint256).max, true, type(uint64).max);
        VaipakamVaultImplementation v = _vault(lender);
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienAdvanceOwed, (mockERC20, 888, 0, PRINCIPAL)));
        assertEq(_owedOut(), 0);
    }

    // ─── Only the Diamond, only a recorded loan ─────────────────────────

    function test_renew_refusedForALoanTheRowDidNotFund() public {
        _fund(PRINCIPAL, type(uint256).max, true, type(uint64).max);
        VaipakamVaultImplementation v = _vault(lender);
        bytes32 k = _key();
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.StandingWidenRefused.selector, k, uint8(10)));
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienRenew, (mockERC20, 777, 1 ether, 0, false)));
    }

    function test_funded_recordsNothingWithoutADraw() public {
        _fund(PRINCIPAL, type(uint256).max, true, type(uint64).max);
        VaipakamVaultImplementation v = _vault(lender);
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienFunded, (mockERC20, 777, PRINCIPAL, PRINCIPAL)));
        assertEq(_funded(777).key, bytes32(0), "no draw in this transaction, no record");
        assertEq(_owedOut(), 0);
    }

    function test_renewEntries_onlyTheDiamond() public {
        _fund(PRINCIPAL, type(uint256).max, true, type(uint64).max);
        VaipakamVaultImplementation v = _vault(lender);
        vm.expectRevert(abi.encodeWithSelector(VaultLedger.LedgerNotDiamond.selector, lender));
        vm.prank(lender);
        v.ledger(abi.encodeCall(VaultLedger.lienRenew, (mockERC20, 1, 1 ether, 0, false)));
    }
}
