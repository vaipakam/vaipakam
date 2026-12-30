// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestCalmPair} from "./helpers/LibTestCalmPair.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferMatchIntentFacet} from "../src/facets/OfferMatchIntentFacet.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {SettlementLegFacet} from "../src/facets/SettlementLegFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {WeirdERC20Mock} from "./mocks/WeirdERC20Mock.sol";
import {FeeOnTransferERC20Mock} from "./mocks/FeeOnTransferERC20Mock.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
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
        return VaipakamVaultImplementation(VaultFactoryFacet(address(diamond)).getOrCreateUserVault(who));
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

    /// @dev Renews `amount` of what `loanId` returned under terms that do not
    ///      renew interest: exactly `principal` is set aside, and the rest is
    ///      stated as interest left free.
    function _renewSplit(uint256 loanId, uint256 amount, uint256 finalPrincipal, bool closes, uint256 principal)
        internal
    {
        VaipakamVaultImplementation v = _vault(lender);
        // What the loan returned, free in the vault.
        ERC20Mock(mockERC20).mint(lender, amount);
        vm.prank(lender);
        ERC20(mockERC20).approve(address(diamond), amount);
        vm.prank(address(diamond));
        VaultFactoryFacet(address(diamond)).vaultDepositERC20(lender, mockERC20, amount);
        uint256 row = _row();
        vm.expectEmit(true, true, false, true, address(v));
        emit VaultLedger.LienInterestLeft(_key(), loanId, amount - principal);
        vm.prank(address(diamond));
        bytes memory set = v.ledger(
            abi.encodeCall(VaultLedger.lienRenew, (mockERC20, loanId, amount, finalPrincipal, closes))
        );
        assertEq(abi.decode(set, (uint256)), principal, "only the principal is set aside");
        assertEq(_row(), row + principal);
    }

    /// @dev What the lender may withdraw or spend from their own vault.
    function _free() internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(lender, mockERC20, 0);
    }

    function _lendingBalance() internal view returns (uint256) {
        return LendingBalanceFacet(address(diamond)).getLendingBalance(lender, mockERC20);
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

    /// @dev With interest not renewed, the roll lends the principal again and
    ///      leaves the interest free in the lender's own vault, stated once by
    ///      the vault and once by the Diamond's roll event.
    function test_roll_withoutInterest_lendsThePrincipalAndLeavesTheInterestFree() public {
        uint256 loanId = _fillAndRepay(type(uint256).max, false, type(uint64).max);
        uint256 row = _row();
        (, uint256 paid,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        uint256 free = _free();
        uint256 interest = paid - PRINCIPAL;
        assertGt(interest, 0);
        vm.expectEmit(true, true, false, true, address(_vault(lender)));
        emit VaultLedger.LienInterestLeft(_key(), loanId, interest);
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
        assertEq(_row(), row + PRINCIPAL, "only the principal is set aside again");
        assertEq(_lendingBalance(), row + PRINCIPAL, "the platform's figure agrees");
        assertEq(_free(), free + interest, "the interest is the lender's to withdraw");
        vm.prank(lender);
        VaultDepositoryFacet(address(diamond)).withdrawFromVault(lender, 0, mockERC20, 0, interest, lender, interest);
        assertEq(_free(), free, "and it withdraws");
        assertEq(_owedOut(), 0);
        assertEq(_funded(loanId).key, bytes32(0), "record closed");
    }

    /// @dev The same split on a payment put back while the loan runs, then
    ///      the ceiling counts only what was set aside.
    function test_recommit_withoutInterest_lendsThePrincipalOnly() public {
        partialRepay = true;
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        (uint256 loanId, address b) = _fill();
        vm.warp(vm.getBlockTimestamp() + 5 days);
        vm.prank(b);
        RepayFacet(address(diamond)).repayPartial(loanId, 100 ether);
        uint256 row = _row();
        uint256 free = _free();
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).recommitHeldToIntent(loanId);
        assertEq(_row(), row + 100 ether);
        assertEq(_lendingBalance(), row + 100 ether);
        assertGt(_free(), free, "the interest held beside it is the lender's to withdraw");
        assertEq(_funded(loanId).renewed, 100 ether);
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
        v.ledger(abi.encodeCall(VaultLedger.lienRenew, (mockERC20, loanId, 1 ether, 0, false)));
    }

    /// @dev After half the principal is repaid, only that half counts as
    ///      principal; one unit more is interest, left free.
    function test_renew_principalBoundedByWhatWasRepaid() public {
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        (uint256 loanId,) = _fill();
        _arrive(loanId, PRINCIPAL / 2);
        _renewSplit(loanId, PRINCIPAL / 2 + 1, 0, false, PRINCIPAL / 2);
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
        _arrive(loanId, 100 ether);
        vm.expectEmit(true, true, false, true, address(v));
        emit VaultLedger.LienReturnPaid(k, loanId, 100 ether);
        vm.prank(address(diamond));
        v.ledger(
            abi.encodeCall(VaultLedger.lienReturnPaid, (mockERC20, loanId, 110 ether))
        );
        assertEq(_funded(loanId).renewed, 100 ether, "the repaid principal is accounted for");
        assertEq(_owedOut(), owedBefore - 100 ether, "and no longer owed to the row");

        _renewSplit(loanId, PRINCIPAL - 100 ether + 1, PRINCIPAL - 100 ether, true, PRINCIPAL - 100 ether);
    }

    /// @dev A return with no principal in it (interest only) books nothing.
    function test_returnPaid_interestOnlyBooksNothing() public {
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        (uint256 loanId,) = _fill();
        VaipakamVaultImplementation v = _vault(lender);
        uint256 owedBefore = _owedOut();
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienReturnPaid, (mockERC20, loanId, 5 ether)));
        assertEq(_funded(loanId).renewed, 0);
        assertEq(_owedOut(), owedBefore);
    }

    /// @dev A loan the vault holds no record of is left as it is.
    function test_returnPaid_noRecordIsANoOp() public {
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        VaipakamVaultImplementation v = _vault(lender);
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienReturnPaid, (mockERC20, 777, 5 ether)));
        assertEq(_funded(777).key, bytes32(0));
    }

    /// @dev End to end: the lender claims a partial repayment mid-loan; the
    ///      vault counts its principal as back, so the final roll cannot
    ///      renew that principal a second time, and a row whose terms do not
    ///      renew interest leaves the interest free.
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
        uint256 row = _row();
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
        assertEq(_row(), row + PRINCIPAL - 400 ether, "the claimed principal is not lent again");
        assertEq(_owedOut(), 0);
    }

    // ─── Principal is counted when it arrives, not when the debt falls ─

    /// @dev States `amount` of the loan's principal as arrived, as the
    ///      Diamond's booking of an arrival does.
    function _arrive(uint256 loanId, uint256 amount) internal {
        VaipakamVaultImplementation v = _vault(lender);
        uint256 position = _funded(loanId).position;
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienPrincipalBack, (mockERC20, loanId, position, amount)));
    }

    /// @dev Past the loan's principal nothing more counts; a loan with no
    ///      record is left as it is.
    function test_arrival_cappedAtTheLoansPrincipal() public {
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        (uint256 loanId,) = _fill();
        _arrive(loanId, 600 ether);
        _arrive(loanId, 600 ether);
        assertEq(_funded(loanId).back, PRINCIPAL);
        _arrive(777, 1 ether);
        assertEq(_funded(777).back, 0);
    }

    /// @dev Codex #4900 r8: 100 of principal is repaid but the token refuses
    ///      the lender's vault, so it waits with the payer; a second payment
    ///      of 10 principal and its interest arrives. Only the 10 is
    ///      principal back, so a row whose terms do not renew interest
    ///      sets aside the 10 and no more. Once released, the 100 counts too.
    function test_parkedRepayment_countsOnlyWhenReleased() public {
        partialRepay = true;
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        (uint256 loanId, address b) = _fill();
        address lVault = address(_vault(lender));
        vm.etch(mockERC20, address(new WeirdERC20Mock("Weird", "WRD", 18)).code);

        WeirdERC20Mock(mockERC20).setFrozen(lVault, true);
        vm.prank(b);
        RepayFacet(address(diamond)).repayPartial(loanId, 100 ether);
        WeirdERC20Mock(mockERC20).setFrozen(lVault, false);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).principal, PRINCIPAL - 100 ether, "the debt fell");
        assertEq(_funded(loanId).back, 0, "but nothing arrived");

        vm.warp(vm.getBlockTimestamp() + 5 days);
        vm.prank(b);
        RepayFacet(address(diamond)).repayPartial(loanId, 10 ether);
        assertEq(_funded(loanId).back, 10 ether, "only the delivered principal");

        // The re-commit sets aside the 10 only, never the parked 100: the
        // interest beside it stays free, as the owner's terms say.
        uint256 owedBefore = _owedOut();
        uint256 row = _row();
        vm.prank(lender);
        uint256 setAside = LenderIntentFacet(address(diamond)).recommitHeldToIntent(loanId);
        assertEq(setAside, 10 ether, "the call returns what was set aside");
        assertEq(_row(), row + 10 ether);
        assertEq(_funded(loanId).renewed, 10 ether);
        assertEq(_owedOut(), owedBefore - 10 ether);

        SettlementLegFacet(address(diamond)).releaseParkedHeldLeg(loanId, b);
        assertEq(_funded(loanId).back, 110 ether, "the released principal arrived");
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).recommitHeldToIntent(loanId);
        assertEq(_funded(loanId).renewed, 110 ether, "and renews as principal");
        assertEq(_owedOut(), owedBefore - 110 ether);
    }

    /// @dev The seam every sale of collateral, reserve or vault payment
    ///      crosses (a partial liquidation, a basket reduction, a swap-to-repay,
    ///      a periodic sale): what it delivers is stated, its interest is not.
    function test_saleProceeds_stateTheirPrincipal() public {
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        (uint256 loanId, address b) = _fill();
        _residentLeg(loanId, b, 205 ether, 200 ether, 5 ether);
        assertEq(_funded(loanId).back, 200 ether);
        _residentLeg(loanId, b, 7 ether, 0, 7 ether);
        assertEq(_funded(loanId).back, 200 ether, "interest alone is no principal");
    }

    /// @dev A token that takes a cut on the way: the interest counts first,
    ///      so what went missing is missing principal.
    function test_shortArrival_countsAgainstThePrincipal() public {
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        (uint256 loanId, address b) = _fill();
        address lVault = address(_vault(lender));
        FeeOnTransferERC20Mock impl = new FeeOnTransferERC20Mock("Fee", "FEE", 18);
        vm.etch(mockERC20, address(impl).code);
        FeeOnTransferERC20Mock(mockERC20).setFeeBps(1_000);
        uint256 before = ERC20(mockERC20).balanceOf(lVault);
        _residentLeg(loanId, b, 105 ether, 100 ether, 5 ether);
        uint256 arrived = ERC20(mockERC20).balanceOf(lVault) - before;
        assertLt(arrived, 105 ether, "the token took its cut");
        assertEq(_funded(loanId).back, arrived - 5 ether);
    }

    function _residentLeg(uint256 loanId, address b, uint256 amount, uint256 principal, uint256 interest) internal {
        ERC20Mock(mockERC20).mint(address(diamond), amount);
        LibVaipakam.LegTerms memory t = LibVaipakam.LegTerms(
            loanId,
            LoanFacet(address(diamond)).getLoanDetails(loanId).lenderTokenId,
            LibVaipakam.LegPurpose.Repayment,
            mockERC20,
            amount,
            principal
        );
        vm.prank(address(diamond));
        SettlementLegFacet(address(diamond)).holdLenderResidentOrPark(t, b, interest, interest);
    }

    /// @dev Codex #4900: 100 of principal waits with the payer when the loan
    ///      is sold and the same owner buys it back for 900. That purchase
    ///      paid for what was still owed, so the 100 repays nothing it
    ///      funded: released, it states nothing back. A payment made to the
    ///      new position counts, also in a record that already holds the
    ///      older one.
    function test_parkedBeforeASale_neverCountsForALaterPurchase() public {
        partialRepay = true;
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        (uint256 loanId, address b) = _fill();
        address lVault = address(_vault(lender));
        vm.etch(mockERC20, address(new WeirdERC20Mock("Weird", "WRD", 18)).code);
        _repayFrozen(loanId, b, lVault, 100 ether);

        _fund(900 ether, type(uint256).max, false, type(uint64).max);
        this.sellAndBuyBack(loanId, 900 ether);
        assertEq(_funded(loanId).drew, 900 ether, "a new record for the new purchase");
        _repayFrozen(loanId, b, lVault, 50 ether);

        LibVaipakam.ParkedLeg memory p = _parked(loanId, b);
        assertEq(p.principalPart, 150 ether, "both payments wait in one record");
        assertEq(p.positionPrincipal, 50 ether, "only the later one is for this position");
        SettlementLegFacet(address(diamond)).releaseParkedHeldLeg(loanId, b);
        assertEq(_funded(loanId).back, 50 ether, "the earlier position's 100 is not counted");
    }

    /// @dev The same with nothing paid to the new position: nothing counts.
    function test_parkedBeforeASale_aloneStatesNothing() public {
        partialRepay = true;
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        (uint256 loanId, address b) = _fill();
        address lVault = address(_vault(lender));
        vm.etch(mockERC20, address(new WeirdERC20Mock("Weird", "WRD", 18)).code);
        _repayFrozen(loanId, b, lVault, 100 ether);
        _fund(900 ether, type(uint256).max, false, type(uint64).max);
        this.sellAndBuyBack(loanId, 900 ether);
        SettlementLegFacet(address(diamond)).releaseParkedHeldLeg(loanId, b);
        assertEq(_funded(loanId).back, 0);
    }

    /// @dev Sold and bought back inside one transaction: a new position, so
    ///      the ended record does not come back; the new draw is recorded.
    ///      What the row's loans owe it is the new draw alone.
    function test_soldAndBoughtBackInOneTransaction_opensANewRecord() public {
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        (uint256 loanId,) = _fill();
        _arrive(loanId, 100 ether);
        _fund(900 ether, type(uint256).max, false, type(uint64).max);
        uint256 first = _funded(loanId).position;
        this.sellAndBuyBack(loanId, 900 ether);
        LT.Funded memory f = _funded(loanId);
        assertEq(f.drew, 900 ether);
        assertEq(f.back, 0, "nothing has arrived for it yet");
        assertTrue(f.position != first, "named by its own position");
        assertEq(_owedOut(), 900 ether);
    }

    /// @dev Codex #4900: the owner takes 100 out of the lending balance, then
    ///      the slot buys 1,000 of principal for 900 in the same transaction.
    ///      The record is the purchase's 900 alone, so a repayment of 100
    ///      returns 90 of principal and the 10 of discount stays interest.
    function test_purchaseAfterAWithdrawal_recordsOnlyItsOwnDraw() public {
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        this.withdrawThenBuy(100 ether, 900 ether, PRINCIPAL);
        assertEq(_funded(777).drew, 900 ether);
        assertEq(_owedOut(), 900 ether);
        _arrive(777, 100 ether);
        _renewSplit(777, 100 ether, 0, false, 90 ether);
    }

    function withdrawThenBuy(uint256 withdrawn, uint256 paid, uint256 face) external {
        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, withdrawn, lender, withdrawn);
        VaipakamVaultImplementation v = _vault(lender);
        vm.startPrank(address(diamond));
        v.ledger(
            abi.encodeCall(
                VaultLedger.lienAdjust, (LT.LENDING_MANDATE, uint256(uint160(mockERC20)), mockERC20, 0, paid, false)
            )
        );
        // The Diamond states the principal bought, not the price.
        v.ledger(abi.encodeCall(VaultLedger.lienFunded, (mockERC20, 777, 1, face, face)));
        vm.stopPrank();
    }

    /// @dev What a sale of the slot's loan and a purchase back leave: the
    ///      first record ended, a new lender position token on the loan, and
    ///      `paid` drawn from the row and recorded for it. One call, as the
    ///      vault's notes are transient.
    function sellAndBuyBack(uint256 loanId, uint256 paid) external {
        VaipakamVaultImplementation v = _vault(lender);
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        l.lenderTokenId += 1_000;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        vm.startPrank(address(diamond));
        VaipakamNFTFacet(address(diamond)).mintNFT(
            lender, l.lenderTokenId, l.offerId, loanId, true, LibVaipakam.LoanPositionStatus.LoanInitiated
        );
        v.ledger(abi.encodeCall(VaultLedger.lienFundingClosed, (loanId)));
        v.ledger(
            abi.encodeCall(
                VaultLedger.lienAdjust, (LT.LENDING_MANDATE, uint256(uint160(mockERC20)), mockERC20, 0, paid, false)
            )
        );
        v.ledger(
            abi.encodeCall(VaultLedger.lienFunded, (mockERC20, loanId, l.lenderTokenId, paid, l.principal))
        );
        vm.stopPrank();
    }

    /// @dev `b` repays `amount` while the token refuses the lender's vault,
    ///      so the payment waits with `b`.
    function _repayFrozen(uint256 loanId, address b, address lVault, uint256 amount) private {
        WeirdERC20Mock(mockERC20).setFrozen(lVault, true);
        vm.prank(b);
        RepayFacet(address(diamond)).repayPartial(loanId, amount);
        WeirdERC20Mock(mockERC20).setFrozen(lVault, false);
    }

    function _parked(uint256 loanId, address b) private view returns (LibVaipakam.ParkedLeg memory p) {
        (p,) = SettlementLegFacet(address(diamond)).getParkedHeldLeg(loanId, b);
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
        v.ledger(abi.encodeCall(VaultLedger.lienFunded, (mockERC20, 777, 1, paid, face)));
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
        uint256 owedBefore = _owedOut();
        _arrive(777, 100 ether);

        _renewSplit(777, 90 ether + 1, 0, false, 90 ether);
        assertEq(_funded(777).renewed, 90 ether, "its share of what was paid");
        assertEq(_owedOut(), owedBefore - 90 ether);
    }

    /// @dev The same share when the return is claimed instead of renewed.
    function test_belowPar_claimBooksItsShareOfWhatWasPaid() public {
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        this.buyBelowPar(900 ether, PRINCIPAL);
        VaipakamVaultImplementation v = _vault(lender);
        uint256 owedBefore = _owedOut();
        _arrive(777, 100 ether);
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienReturnPaid, (mockERC20, 777, 100 ether)));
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

        _renewSplit(loanId, 910 ether, PRINCIPAL, true, 900 ether);
    }

    /// @dev Codex #4900 r13: the advance's own interest is a cost of the
    ///      loan's interest. 110 of principal and 1 of interest arrive and
    ///      clear an advance of 100 with 10 of its interest, so 1 is held; a
    ///      later 20 of interest makes it 21. The loan's interest was 21 and
    ///      the advance's 10: the 11 earned stay free, and the 10 of
    ///      principal the holder kept is renewed whole, never more.
    function test_advance_itsInterestIsPaidFromTheLoansInterest() public {
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        (uint256 loanId,) = _fill();
        VaipakamVaultImplementation v = _vault(lender);
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienAdvance, (mockERC20, loanId, 100 ether, true)));
        _arrive(loanId, 110 ether);
        _renewSplit(loanId, 21 ether, 0, false, 10 ether);
        // Nothing of that principal is left to count again.
        bytes32 k = _key();
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.StandingWidenRefused.selector, k, uint8(8)));
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienRenew, (mockERC20, loanId, 1 ether, 0, false)));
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
        v.ledger(abi.encodeCall(VaultLedger.lienRenew, (mockERC20, loanId, 1100 ether, PRINCIPAL, true)));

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

    /// @dev Reason 9: what a renewal names must be free in the vault. The
    ///      keeper reports this one and leaves every other to the owner.
    function test_renew_refusedWhenNotFree() public {
        _fund(PRINCIPAL, type(uint256).max, false, type(uint64).max);
        (uint256 loanId,) = _fill();
        _arrive(loanId, PRINCIPAL);
        assertLt(_free(), PRINCIPAL, "stated as back, but not there to take");
        VaipakamVaultImplementation v = _vault(lender);
        bytes32 k = _key();
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.StandingWidenRefused.selector, k, uint8(9)));
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienRenew, (mockERC20, loanId, PRINCIPAL, 0, false)));
    }

    function test_funded_recordsNothingWithoutADraw() public {
        _fund(PRINCIPAL, type(uint256).max, true, type(uint64).max);
        VaipakamVaultImplementation v = _vault(lender);
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.lienFunded, (mockERC20, 777, 1, PRINCIPAL, PRINCIPAL)));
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
