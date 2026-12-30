// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestAccessLevel} from "./helpers/LibTestAccessLevel.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {ILastSale} from "../src/interfaces/ILastSale.sol";
import {LastSaleFacet} from "../src/facets/LastSaleFacet.sol";
import {ILastSale} from "../src/interfaces/ILastSale.sol";
import {IPriceSilence} from "../src/interfaces/IPriceSilence.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {RefuseTreasury} from "./helpers/RefuseTreasury.sol";
import {InstantMarketBase} from "./InstantMarketTest.t.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {InstantMarketFacet} from "../src/facets/InstantMarketFacet.sol";
import {InstantFillFacet} from "../src/facets/InstantFillFacet.sol";
import {LenderAdvanceFacet} from "../src/facets/LenderAdvanceFacet.sol";
import {LenderAdvanceRuleFacet} from "../src/facets/LenderAdvanceRuleFacet.sol";
import {LenderSideFacet} from "../src/facets/LenderSideFacet.sol";
import {LenderCashOutFacet} from "../src/facets/LenderCashOutFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimPartsFacet} from "../src/facets/ClaimPartsFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {FeeLevelsFacet} from "../src/facets/FeeLevelsFacet.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {InstantTakeoverFacet} from "../src/facets/InstantTakeoverFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibAdvance} from "../src/libraries/LibAdvance.sol";
import {LibEncumbrance} from "../src/libraries/LibEncumbrance.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LibTestCalmPair} from "./helpers/LibTestCalmPair.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {TreasuryFacet} from "../src/facets/TreasuryFacet.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {LibLenderSide} from "../src/libraries/LibLenderSide.sol";
import {LibInKindRate} from "../src/libraries/LibInKindRate.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {SellerClaimFacet} from "../src/facets/SellerClaimFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {RateLinkFacet} from "../src/facets/RateLinkFacet.sol";
import {OracleAdminFacet} from "../src/facets/OracleAdminFacet.sol";
import {RegistryKeys} from "../src/governance/RegistryKeys.sol";
import {MockProtocolRegistry} from "./mocks/MockProtocolRegistry.sol";
import {MockRateReferenceLink} from "./mocks/MockRateReferenceLink.sol";
import {LibReadyBalance} from "../src/libraries/LibReadyBalance.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {PositionWorthFacet} from "../src/facets/PositionWorthFacet.sol";
import {LibIntentFill} from "../src/libraries/LibIntentFill.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {NumeraireValueFacet} from "../src/facets/NumeraireValueFacet.sol";
import {LibFallback} from "../src/libraries/LibFallback.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {LibPriceGuard} from "../src/libraries/LibPriceGuard.sol";
import {Vm} from "forge-std/Vm.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {FallbackMatchLegFacet} from "../src/facets/FallbackMatchLegFacet.sol";
import {DiamondReentrancyGuard} from "../src/libraries/LibReentrancyGuard.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {SaleExitVerdictFacet} from "../src/facets/SaleExitVerdictFacet.sol";
import {LibAdvancePayAuth} from "../src/libraries/LibAdvancePayAuth.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {SettlementLegFacet} from "../src/facets/SettlementLegFacet.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {VaultLedger} from "../src/vault/VaultLedger.sol";
import {LibVaultLienTypes as LT} from "../src/vault/LibVaultLienTypes.sol";

/// @dev Test-only: drives the fallback's two final-claim steps through the one
///      writer library, as ClaimFacet does before and after the one retry.
contract LenderSideHarnessFacet is DiamondReentrancyGuard {
    function harnessRowInKind(uint256 loanId, address asset, uint256 amount) external {
        LibVaipakam.ClaimInfo storage row = LibVaipakam.storageSlot().lenderClaims[loanId];
        row.asset = asset;
        row.assetType = LibVaipakam.AssetType.ERC20;
        row.amount = amount;
    }

    function harnessSetFinalAmount(uint256 loanId, uint256 amount) external returns (uint256) {
        return LibLenderSide.setFinalAmount(LibVaipakam.storageSlot(), loanId, amount);
    }

    function harnessSettleInKind(uint256 loanId, uint256 amount) external returns (uint256) {
        return LibLenderSide.settleFinalInKind(LibVaipakam.storageSlot(), loanId, amount);
    }

    /// @dev The rate the fallback's entry records for the loan's end.
    function harnessRecordRate(uint256 loanId, address asset, uint256 num, uint256 den) external {
        LibInKindRate.record(LibVaipakam.storageSlot(), loanId, asset, LibFallback.Rate({num: num, den: den}));
    }

    /// @dev A lender leg parked in `payer`'s vault (0 clears it).
    function harnessParkLeg(uint256 loanId, address payer) external {
        LibVaipakam.storageSlot().parkedLenderLeg[loanId].payer = payer;
    }

    /// @dev The loan's terms allow a part repayment.
    function harnessAllowPartial(uint256 loanId) external {
        LibVaipakam.storageSlot().loans[loanId].allowsPartialRepay = true;
    }

    /// @dev Reserve `amount` of `asset` in the stored lender's vault for the
    ///      holder's claim, as the claim's own writer does.
    function harnessReserveProceeds(uint256 loanId, address asset, uint256 amount) external {
        LibEncumbrance.setLenderProceeds(
            loanId, LibVaipakam.storageSlot().loans[loanId].lender, asset, amount
        );
    }

    /// @dev The holder's reservation on `loanId`'s proceeds.
    function harnessReserved(uint256 loanId) external view returns (uint256) {
        return LibVaipakam.storageSlot().lenderProceedsEncumbered[loanId];
    }

    /// @dev An open seller claim on `loanId`, as a sale records one.
    function harnessSellerClaim(uint256 loanId, address seller, uint256 grossOwed) external {
        LibVaipakam.storageSlot().sellerInterestClaims[loanId].push(
            LibVaipakam.SellerInterestClaim({seller: seller, grossOwed: grossOwed})
        );
    }

    /// @dev The match's self-call to the fallback leg host, made under the
    ///      Diamond guard the match holds.
    function harnessSettleMatchLeg(uint256 loanId, FallbackMatchLegFacet.MatchLeg calldata leg) external nonReentrant {
        FallbackMatchLegFacet(address(this)).settleMatchLeg(loanId, 0, leg);
    }

    /// @dev The loan waits in the fallback.
    function harnessFallbackPending(uint256 loanId) external {
        LibVaipakam.storageSlot().loans[loanId].status = LibVaipakam.LoanStatus.FallbackPending;
    }

    /// @dev The loan ended in a default.
    function harnessDefaulted(uint256 loanId) external {
        LibVaipakam.storageSlot().loans[loanId].status = LibVaipakam.LoanStatus.Defaulted;
    }
}

/**
 * @title  LenderAdvanceTest
 * @notice Lender cash-out (#3760, LenderCashOutDesign §6, tests §10.4–§10.9,
 *         §10.13–§10.14): a lender position borrows against itself from
 *         another lender's Auto-lend slot, and every arrival for the
 *         position pays the advance first.
 */
/// @dev #3760 test names: pokes the advance rule's inputs no public entry
///      can set (a firm due date's absence, a slot's lend-until and a floor
///      above the advance's rate range).
contract AdvanceRuleHarnessFacet {
    function harnessAutoExtendLender(uint256 loanId, bool enabled) external {
        LibVaipakam.storageSlot().autoExtendLenderCaps[loanId].enabled = enabled;
    }

    function harnessSlotLendUntil(address owner, address lend, address coll, uint8 slot, uint64 until) external {
        LibVaipakam.storageSlot().lenderIntent[owner][lend][coll][slot].lendUntil = until;
    }

    function harnessSlotMinRate(address owner, address lend, address coll, uint8 slot, uint256 rate) external {
        LibVaipakam.storageSlot().lenderIntent[owner][lend][coll][slot].minRateBps = rate;
    }

    function harnessSlotTerms(
        address owner, address lend, address coll, uint8 slot, bool byTime, uint32 longestDays, uint16 maxLtvBps
    ) external {
        LibVaipakam.LenderIntent storage intent = LibVaipakam.storageSlot().lenderIntent[owner][lend][coll][slot];
        intent.acceptsProRata = byTime;
        intent.maxDurationDays = longestDays;
        intent.maxInitLtvBps = maxLtvBps;
    }

    function harnessHeldWaiting(uint256 loanId, uint256 count) external {
        LibVaipakam.storageSlot().parkedHeldCount[loanId] = count;
    }
}

/// @dev The advance's single-use payout authorization, driven directly.
contract AdvancePayAuthProbe {
    function consumeWithout(uint256 loanId, uint8 direction, uint256 amount) external {
        LibAdvancePayAuth.consume(loanId, direction, amount);
    }

    function consumeAfter(uint256 loanId, uint8 direction, uint256 authorized, uint256 amount) external {
        LibAdvancePayAuth.authorize(loanId, direction, authorized);
        LibAdvancePayAuth.consume(loanId, direction, amount);
    }
}

contract LenderAdvanceTest is InstantMarketBase {
    uint256 internal constant PRINCIPAL = 1000 ether;
    uint16 internal constant LOAN_RATE = 500;
    uint16 internal constant ADVANCE_RATE = 800;
    bool private harnessCut;

    uint256 internal loanId;
    uint256 internal tokenId;

    /// @dev `lender`'s slot lends PRINCIPAL to `taker`; `lender2` funds a slot
    ///      on the same pair and consents to advance on loans.
    function _open() internal {
        LibTestAccessLevel.mockFirst(address(diamond), mockERC20, mockCollateralERC20);
        vm.prank(owner);
        LenderAdvanceFacet(address(diamond)).setAdvancesEnabled(true);

        _slot(lender, LOAN_RATE, PRINCIPAL, true);
        _slot(lender2, ADVANCE_RATE, PRINCIPAL, false);
        vm.prank(lender2);
        LenderAdvanceFacet(address(diamond)).setAdvanceSlot(mockERC20, mockCollateralERC20, 0, true, 0);
        _age();
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(lender);
        (, InstantMarketFacet.InstantFill[] memory fills) = _borrow(_req(PRINCIPAL, 2000 ether, 700, PRINCIPAL), srcs);
        loanId = fills[0].loanId;
        tokenId = _loan(loanId).lenderTokenId;
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector), abi.encode(MAX_INIT_LTV_BPS)
        );
        // Past the new token's transfer wait, with fresh price checkpoints.
        vm.roll(block.number + 1);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
    }

    function _take(uint256 amount) internal returns (uint256 received) {
        vm.prank(lender);
        received = LenderAdvanceFacet(address(diamond)).takeAdvance(
            tokenId, lender2, 0, amount, ADVANCE_RATE, 0, uint64(vm.getBlockTimestamp() + 1 hours)
        );
    }

    function _advance() internal view returns (LibVaipakam.Advance memory a, uint256 interestNow) {
        return LenderSideFacet(address(diamond)).getAdvance(loanId);
    }

    // ─── §10.4 Taking an advance ─────────────────────────────────────────

    /// @dev The fee is taken from the amount, the rest lands in the holder's
    ///      vault, the slot's capital pays it and the position is locked.
    function test_takeAdvancePaysTheHolderAndLocks() public {
        _open();
        uint256 amount = 500 ether;
        LenderAdvanceFacet.AdvancePreview memory p =
            LenderAdvanceRuleFacet(address(diamond)).previewAdvance(tokenId, lender, lender2, 0, amount);
        assertEq(p.refusals.length, 0, "preview open");
        uint256 holderBefore = _vaultBal(lender, mockERC20);
        uint256 slotBefore = _vaultBal(lender2, mockERC20);

        uint256 received = _take(amount);

        assertEq(received, p.received, "preview and take agree");
        assertEq(received + p.fee, amount, "fee taken from the amount");
        assertEq(_vaultBal(lender, mockERC20) - holderBefore, received, "holder's vault received it");
        assertEq(slotBefore - _vaultBal(lender2, mockERC20), amount, "slot capital paid the amount");
        (LibVaipakam.Advance memory a,) = _advance();
        assertTrue(a.open, "open");
        assertEq(a.principalOwed, amount, "owes the gross amount");
        assertEq(a.rateBps, ADVANCE_RATE, "the slot's rate");
        assertEq(a.slotOwner, lender2);
    }

    /// @dev The fee is a loan's own fee on the amount, for the days left to
    ///      the loan's due date: it falls as the days pass.
    function test_openingFee_isForTheDaysLeft() public {
        _open();
        uint256 amount = 500 ether;
        uint256 last = type(uint256).max;
        for (uint256 i; i < 3; ++i) {
            (uint256 due,,,) = LoanClockFacet(address(diamond)).getLoanDeadlines(loanId);
            uint256 left = (due - vm.getBlockTimestamp() + 1 days - 1) / 1 days;
            (uint256 fee,,) = FeeLevelsFacet(address(diamond)).quoteLoanInitiationFee(amount, left);
            LenderAdvanceFacet.AdvancePreview memory p =
                LenderAdvanceRuleFacet(address(diamond)).previewAdvance(tokenId, lender, lender2, 0, amount);
            assertGt(p.fee, 0, "a fee");
            assertEq(p.fee, fee, "a loan's own fee for the days left");
            assertLt(p.fee, last, "fewer days, less fee");
            last = p.fee;
            vm.warp(vm.getBlockTimestamp() + 5 days);
        }
    }

    /// @dev #3396 second treasury-legs ruling — the advance's opening fee,
    ///      refused by the treasury, stays in the slot owner's vault for it,
    ///      and the advance opens.
    function test_openingFee_treasuryRefuses_parksWithSlotOwner() public {
        _open();
        uint256 amount = 500 ether;
        LenderAdvanceFacet.AdvancePreview memory p =
            LenderAdvanceRuleFacet(address(diamond)).previewAdvance(tokenId, lender, lender2, 0, amount);
        assertGt(p.fee, 0, "the fixture charges a fee");
        RefuseTreasury.refuse(address(diamond));
        _take(amount);
        vm.clearMockedCalls();
        (LibVaipakam.Advance memory a,) = _advance();
        assertTrue(a.open, "open");
        assertEq(RefuseTreasury.parked(address(diamond), lender2, mockERC20), p.fee, "the fee parked");
    }

    /// @dev #3396 second treasury-legs ruling — the treasury's cut of an
    ///      advance payment, refused, stays in the custody vault for it, and
    ///      the payment goes through.
    function test_paymentCut_treasuryRefuses_parksInCustody() public {
        _open();
        _take(300 ether);
        vm.warp(vm.getBlockTimestamp() + 10 days);
        (, uint256 interest) = _advance();
        RefuseTreasury.refuse(address(diamond));
        vm.prank(lender);
        LenderSideFacet(address(diamond)).repayAdvance(loanId, interest + 100 ether);
        vm.clearMockedCalls();
        (LibVaipakam.Advance memory a,) = _advance();
        assertEq(a.principalOwed, 200 ether, "the payment went through");
        assertGt(RefuseTreasury.parked(address(diamond), lender, mockERC20), 0, "the cut parked in the custody vault");
    }

    function test_refusedWhileSwitchOff() public {
        _open();
        vm.prank(owner);
        LenderAdvanceFacet(address(diamond)).setAdvancesEnabled(false);
        vm.expectRevert(LenderAdvanceFacet.AdvancesDisabled.selector);
        _take(500 ether);
    }

    function test_refusedAboveTheSlotCeiling() public {
        _open();
        // The default share is 70% of the principal, less the advance's
        // interest to the grace end: 700 is over it.
        vm.expectPartialRevert(LenderAdvanceFacet.AdvanceAboveCeiling.selector);
        _take(700 ether);
    }

    function test_refusedForANonHolder() public {
        _open();
        vm.prank(lender2);
        vm.expectRevert();
        LenderAdvanceFacet(address(diamond)).takeAdvance(
            tokenId, lender2, 0, 100 ether, ADVANCE_RATE, 0, uint64(vm.getBlockTimestamp() + 1 hours)
        );
    }

    function test_refusedAboveTheHoldersRate() public {
        _open();
        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(LenderAdvanceFacet.AdvanceRateAboveMax.selector, ADVANCE_RATE, ADVANCE_RATE - 1)
        );
        LenderAdvanceFacet(address(diamond)).takeAdvance(
            tokenId, lender2, 0, 100 ether, ADVANCE_RATE - 1, 0, uint64(vm.getBlockTimestamp() + 1 hours)
        );
    }

    function test_oneAdvancePerPosition() public {
        _open();
        _take(200 ether);
        vm.expectRevert(abi.encodeWithSelector(LibAdvance.AdvanceLocksPosition.selector, loanId));
        _take(100 ether);
    }

    // ─── §10.8 The lock ──────────────────────────────────────────────────

    function test_lockBlocksTransfer() public {
        _open();
        _take(200 ether);
        address core = address(LibTestPositionNFT.core(address(diamond)));
        vm.prank(lender);
        vm.expectRevert();
        LibTestPositionNFT.core(address(diamond)).transferFrom(lender, lender2, tokenId);
        assertEq(ERC20(mockERC20).balanceOf(core), 0, "nothing moved");
    }

    function test_cashOptionsNamesTheAdvanceAsTheOpenRoute() public {
        _open();
        _take(200 ether);
        LenderCashOutFacet.CashOptions memory o =
            LenderCashOutFacet(address(diamond)).cashOptions(tokenId, lender, 0);
        assertEq(uint8(o.openRoute), uint8(LenderCashOutFacet.OpenRoute.Advance), "advance stands");
        assertFalse(o.sellNow.open, "no sale while it stands");
        assertFalse(o.sellAtMyPrice.open, "no listing while it stands");
        assertFalse(o.borrowAgainstIt.open, "no second advance");
    }

    // ─── §10.6–§10.7 Interest and the holder's repayment ────────────────

    /// @dev Interest is by time on what is owed; a part repayment pays the
    ///      interest first and the advance stays open; the rest closes it.
    function test_holderRepaysInPartThenInFull() public {
        _open();
        uint256 amount = 300 ether;
        _take(amount);
        vm.warp(vm.getBlockTimestamp() + 10 days);
        (, uint256 interest) = _advance();
        uint256 expected = (amount * ADVANCE_RATE * 10 days) / (365 days * 10_000);
        assertApproxEqAbs(interest, expected, 1, "interest by time on what is owed");

        uint256 slotBefore = _vaultBal(lender2, mockERC20);
        vm.prank(lender);
        LenderSideFacet(address(diamond)).repayAdvance(loanId, interest + 100 ether);
        (LibVaipakam.Advance memory a, uint256 interestAfter) = _advance();
        assertTrue(a.open, "still open");
        assertEq(a.principalOwed, amount - 100 ether, "interest first, then principal");
        assertEq(interestAfter, 0, "interest paid");
        assertGt(_vaultBal(lender2, mockERC20), slotBefore, "slot owner paid");

        // The holder needs the rest free in the vault.
        ERC20Mock(mockERC20).mint(lender, amount);
        vm.prank(lender);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(lender);
        VaultDepositoryFacet(address(diamond)).depositToVault(uint8(LibVaipakam.AssetType.ERC20), mockERC20, 0, amount);
        vm.prank(lender);
        LenderSideFacet(address(diamond)).repayAdvance(loanId, type(uint256).max);
        (a,) = _advance();
        assertFalse(a.open, "closed");
        LenderCashOutFacet.CashOptions memory o =
            LenderCashOutFacet(address(diamond)).cashOptions(tokenId, lender, 0);
        assertEq(uint8(o.openRoute), uint8(LenderCashOutFacet.OpenRoute.None), "the lock lifted");
    }

    /// @dev #3379 B3 part 2c-3b — the holder's vault, whose lending balance
    ///      funded the loan, counts the advance as principal back, and the
    ///      part the holder repays from their own money as owed again.
    function test_advance_isBookedInTheFundingVault() public {
        _open();
        LT.Funded memory f = _funded();
        assertEq(f.drew, PRINCIPAL, "the holder's slot funded the loan");
        assertEq(f.advanced, 0);
        _take(300 ether);
        assertEq(_funded().advanced, 300 ether, "the advance is principal back");

        vm.warp(vm.getBlockTimestamp() + 10 days);
        (, uint256 interest) = _advance();
        vm.prank(lender);
        LenderSideFacet(address(diamond)).repayAdvance(loanId, interest + 100 ether);
        assertEq(_funded().advanced, 200 ether, "interest changes nothing; principal repaid is owed again");
        assertEq(_funded().renewed, 0);
    }

    /// @dev #3379 B3 part 2c-3b — the advance is owed to the slot owner's
    ///      lending balance until it is paid, by the holder or by the loan.
    function test_advance_isOwedToTheSlotOwnersBalance() public {
        _open();
        assertEq(_owedOut(lender2), 0);
        _take(300 ether);
        assertEq(_owedOut(lender2), 300 ether, "out with the holder");

        (, uint256 interest) = _advance();
        vm.prank(lender);
        LenderSideFacet(address(diamond)).repayAdvance(loanId, interest + 100 ether);
        assertEq(_owedOut(lender2), 200 ether, "the holder paid part");

        vm.warp(vm.getBlockTimestamp() + 10 days);
        vm.prank(taker);
        RepayFacet(address(diamond)).repayLoan(loanId);
        assertEq(_owedOut(lender2), 0, "the loan paid the rest");
    }

    /// @dev #3379 B3 part 2c-3b — a part repayment that pays the advance
    ///      first is still the loan's principal arriving for the lender side:
    ///      the funding vault counts all of it as back, and nets the advance,
    ///      so none of it can be renewed as the holder's principal.
    function test_advance_partRepaymentArrivesWhole() public {
        _open();
        _take(300 ether);
        _harness();
        LenderSideHarnessFacet(address(diamond)).harnessAllowPartial(loanId);
        _fundTaker(2000 ether);
        vm.prank(taker);
        RepayFacet(address(diamond)).repayPartial(loanId, 200 ether);
        LT.Funded memory f = _funded();
        assertEq(f.back, 200 ether, "all of it arrived");
        assertEq(f.advanced, 300 ether, "the advance is already principal back");
        assertEq(f.renewed, 0);
    }

    function _owedOut(address who) internal returns (uint256) {
        address v = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(who);
        return abi.decode(
            VaipakamVaultImplementation(v).ledger(abi.encodeCall(VaultLedger.owedOutOf, (mockERC20))), (uint256)
        );
    }

    function _funded() internal returns (LT.Funded memory) {
        address v = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        return abi.decode(
            VaipakamVaultImplementation(v).ledger(abi.encodeCall(VaultLedger.fundedOf, (loanId))), (LT.Funded)
        );
    }

    /// @dev A second advance on the same loan starts a fresh record; the
    ///      first one's figures stay readable from state, summed in
    ///      {LenderSideFacet.getPastAdvances}, not only in its events.
    function test_secondAdvanceKeepsTheFirstOnesFigures() public {
        _open();
        uint256 amount = 300 ether;
        _take(amount);
        vm.warp(vm.getBlockTimestamp() + 10 days);
        (, uint256 interest) = _advance();
        assertGt(interest, 0, "interest accrued");
        ERC20Mock(mockERC20).mint(lender, amount + interest);
        vm.prank(lender);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(lender);
        VaultDepositoryFacet(address(diamond)).depositToVault(
            uint8(LibVaipakam.AssetType.ERC20), mockERC20, 0, amount + interest
        );
        vm.prank(lender);
        LenderSideFacet(address(diamond)).repayAdvance(loanId, type(uint256).max);
        (LibVaipakam.Advance memory first,) = _advance();
        assertFalse(first.open, "first closed");
        LibVaipakam.AdvancePast memory none = LenderSideFacet(address(diamond)).getPastAdvances(loanId);
        assertEq(none.count, 0, "nothing past while the first is the latest");

        vm.roll(block.number + 1);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
        _take(100 ether);

        (LibVaipakam.Advance memory second,) = _advance();
        assertTrue(second.open, "second open");
        assertEq(second.advanced, 100 ether, "fresh record");
        assertEq(second.interestPaid, 0, "fresh interest");
        LibVaipakam.AdvancePast memory past = LenderSideFacet(address(diamond)).getPastAdvances(loanId);
        assertEq(past.count, 1, "one earlier advance");
        assertEq(past.advanced, amount, "its principal kept");
        assertEq(past.interestPaid, first.interestPaid, "its interest kept");
        assertEq(past.shortfall, first.shortfall, "its shortfall kept");
    }

    // ─── §10.5 / §10.9 The order of payment at the loan's end ───────────

    /// @dev The borrower repays in full: the advance and its interest come
    ///      first, set aside in the holder's vault and moved to the slot
    ///      owner by anyone; interest stopped at the repayment; the holder's
    ///      claim gets the rest.
    function test_finalRepaymentPaysTheAdvanceFirst() public {
        _open();
        uint256 amount = 300 ether;
        _take(amount);
        vm.warp(vm.getBlockTimestamp() + 10 days);
        vm.prank(taker);
        RepayFacet(address(diamond)).repayLoan(loanId);

        (LibVaipakam.Advance memory a, uint256 interestAtRepay) = _advance();
        assertGt(a.setAside, 0, "set aside as it arrived");
        // Interest stops when the money arrives, whenever it is moved.
        vm.warp(vm.getBlockTimestamp() + 30 days);
        (LibVaipakam.Advance memory later, uint256 interestLater) = _advance();
        assertEq(later.setAside, a.setAside, "unchanged");
        assertEq(interestLater, interestAtRepay, "no interest after the arrival");

        uint256 slotBefore = _vaultBal(lender2, mockERC20);
        vm.prank(makeAddr("anyone"));
        LenderSideFacet(address(diamond)).payAdvance(loanId);
        uint256 toSlot = _vaultBal(lender2, mockERC20) - slotBefore;
        assertGt(toSlot, amount, "principal and interest, less the treasury's cut");
        assertLe(toSlot, a.setAside, "no more than was set aside");

        uint256 holderBefore = _vaultBal(lender, mockERC20);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        (a,) = _advance();
        assertFalse(a.open, "closed at the claim");
        assertEq(a.shortfall, 0, "nothing short");
        // The holder's claim is what the loan paid less what the advance took.
        assertGe(_vaultBal(lender, mockERC20), holderBefore, "holder keeps the rest");
    }

    /// @dev #3803: a slot-owner payout that fails inside the holder's claim
    ///      rolls back alone; the claim goes ahead and the set-aside waits.
    function test_failedPayoutNeverHoldsTheHoldersClaim() public {
        _open();
        _take(300 ether);
        vm.warp(vm.getBlockTimestamp() + 10 days);
        vm.prank(taker);
        RepayFacet(address(diamond)).repayLoan(loanId);
        (LibVaipakam.Advance memory a,) = _advance();
        uint256 setAside = a.setAside;
        assertGt(setAside, 0, "set aside as it arrived");

        vm.mockCallRevert(
            address(diamond), abi.encodeCall(LenderSideFacet.payOutAtTake, (loanId)), bytes("payout down")
        );
        uint256 holderBefore = _vaultBal(lender, mockERC20);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit LenderSideFacet.AdvancePayoutDeferred(loanId, lender2, bytes("payout down"));
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertGe(_vaultBal(lender, mockERC20), holderBefore, "the holder's claim went ahead");
        (a,) = _advance();
        assertEq(a.setAside, setAside, "still set aside for the slot owner");

        vm.clearMockedCalls();
        uint256 slotBefore = _vaultBal(lender2, mockERC20);
        vm.prank(makeAddr("anyone"));
        LenderSideFacet(address(diamond)).payAdvance(loanId);
        assertGt(_vaultBal(lender2, mockERC20) - slotBefore, 0, "paid later");
        (a,) = _advance();
        assertEq(a.setAside, 0, "nothing left set aside");
    }

    /// @dev A payout that fails for want of gas never defers: a named gas
    ///      refusal under it reverts the holder's step by name.
    function test_payoutStarvedByName_revertsTheStep() public {
        _open();
        _take(300 ether);
        vm.warp(vm.getBlockTimestamp() + 10 days);
        vm.prank(taker);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.mockCallRevert(
            address(diamond),
            abi.encodeCall(LenderSideFacet.payOutAtTake, (loanId)),
            abi.encodeWithSignature("PriceReadOutOfGas()")
        );
        vm.prank(lender);
        vm.expectRevert(LenderSideFacet.AdvancePayoutOutOfGas.selector);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
    }

    /// @dev A payout that simply runs out never defers either: at the least
    ///      gas the holder's step succeeds with, the payout ran, and no gas
    ///      figure produces a deferral.
    function test_payoutStarvedRaw_neverDefers() public {
        _open();
        _take(300 ether);
        vm.warp(vm.getBlockTimestamp() + 10 days);
        vm.prank(taker);
        RepayFacet(address(diamond)).repayLoan(loanId);
        bytes memory data = abi.encodeCall(ClaimFacet.claimAsLender, (loanId));

        uint256 lo = 50_000;
        uint256 hi = 5_000_000;
        while (hi - lo > 1_000) {
            uint256 mid = (lo + hi) / 2;
            uint256 snap = vm.snapshotState();
            vm.prank(lender);
            (bool ok,) = address(diamond).call{gas: mid}(data);
            vm.revertToState(snap);
            if (ok) hi = mid;
            else lo = mid;
        }
        for (uint256 g = hi > 20_000 ? hi - 20_000 : 0; g <= hi + 20_000; g += 500) {
            uint256 snap = vm.snapshotState();
            vm.recordLogs();
            vm.prank(lender);
            (bool ok,) = address(diamond).call{gas: g}(data);
            Vm.Log[] memory logs = vm.getRecordedLogs();
            if (ok) {
                for (uint256 i; i < logs.length; ++i) {
                    assertTrue(
                        logs[i].topics[0] != LenderSideFacet.AdvancePayoutDeferred.selector,
                        "a gas figure must not defer the payout"
                    );
                }
                (LibVaipakam.Advance memory a,) = _advance();
                assertEq(a.setAside, 0, "the payout ran with the step");
            }
            vm.revertToState(snap);
        }
    }

    /// @dev §10.14: switching advances off refuses new ones; an open one runs
    ///      to its end.
    function test_switchOffLetsAnOpenAdvanceRun() public {
        _open();
        _take(200 ether);
        vm.prank(owner);
        LenderAdvanceFacet(address(diamond)).setAdvancesEnabled(false);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        vm.prank(taker);
        RepayFacet(address(diamond)).repayLoan(loanId);
        LenderSideFacet(address(diamond)).payAdvance(loanId);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        (LibVaipakam.Advance memory a,) = _advance();
        assertFalse(a.open, "ran to its end");
    }

    // ─── §10.12 / §10.13 Never in a borrower's way; everything adds up ──

    /// @dev A flagged slot owner does not stop the borrower repaying: the
    ///      advance's part is set aside for them and held, and only moves once
    ///      they are cleared.
    function test_flaggedSlotOwnerNeverBlocksTheRepayment() public {
        _open();
        _take(300 ether);
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(lender2, true);
        vm.warp(vm.getBlockTimestamp() + 5 days);

        vm.prank(taker);
        RepayFacet(address(diamond)).repayLoan(loanId);
        (LibVaipakam.Advance memory a,) = _advance();
        assertGt(a.setAside, 0, "booked for the flagged slot owner");

        vm.expectRevert(abi.encodeWithSelector(LibAdvance.AdvancePayeeFlagged.selector, loanId, lender2));
        LenderSideFacet(address(diamond)).payAdvance(loanId);

        m.setFlagged(lender2, false);
        LenderSideFacet(address(diamond)).payAdvance(loanId);
        (a,) = _advance();
        assertEq(a.setAside, 0, "moved once cleared");
    }

    /// @dev What the loan paid its lender side is split exactly between the
    ///      slot owner, the treasury's cut of the advance's interest and the
    ///      holder; nothing stays in the Diamond.
    function test_everythingAddsUp() public {
        _open();
        uint256 amount = 300 ether;
        uint256 received = _take(amount);
        vm.warp(vm.getBlockTimestamp() + 10 days);

        uint256 holderStart = _vaultBal(lender, mockERC20);
        uint256 slotStart = _vaultBal(lender2, mockERC20);
        uint256 diamondStart = ERC20(mockERC20).balanceOf(address(diamond));
        uint256 treasuryStart = TreasuryFacet(address(diamond)).getTreasuryBalance(mockERC20);
        vm.prank(taker);
        RepayFacet(address(diamond)).repayLoan(loanId);
        uint256 arrived = _vaultBal(lender, mockERC20) - holderStart;

        LenderSideFacet(address(diamond)).payAdvance(loanId);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        (LibVaipakam.Advance memory a,) = _advance();
        assertFalse(a.open, "closed");

        uint256 toSlot = _vaultBal(lender2, mockERC20) - slotStart;
        uint256 interest = a.interestPaid;
        assertEq(toSlot + (interest - (toSlot - amount)), amount + interest, "principal and interest booked");
        assertGe(toSlot, amount, "the advance came back whole");
        uint256 cut = amount + interest - toSlot;
        assertLe(cut, interest, "the treasury's cut is from the interest only");
        // The holder kept what arrived less what the advance took.
        uint256 holderNow = _vaultBal(lender, mockERC20);
        assertEq(holderNow + amount + interest, holderStart + arrived, "holder: arrival less the advance");
        // The test Diamond is its own treasury: what it gained is exactly the
        // treasury's booked accruals (the loan's cut and the advance's), no
        // user money.
        assertEq(
            ERC20(mockERC20).balanceOf(address(diamond)) - diamondStart,
            TreasuryFacet(address(diamond)).getTreasuryBalance(mockERC20) - treasuryStart,
            "nothing but treasury fees rests in the Diamond"
        );
        received; // the advance's proceeds were in the holder's vault before the repayment
    }

    /// @notice A last sale's money pays the advance first, whole; every unit
    ///         the buyer paid is the treasury's, the slot owner's, the
    ///         holder's or the borrower's side's.
    function test_lastSalePaysTheAdvanceFirst() public {
        vm.warp(vm.getBlockTimestamp() + 365 days); // room for a record that began before the loan
        _open();
        uint256 amount = 300 ether;
        _take(amount);
        (,,, uint256 graceEnd) = LoanClockFacet(address(diamond)).getLoanDeadlines(loanId);
        vm.warp(graceEnd + 1);
        IPriceSilence.SilenceRecord memory rec = IPriceSilence.SilenceRecord({
            recordedAt: uint64(graceEnd - 33 days),
            confirmedAt: uint64(graceEnd - 5 days),
            countedFor: 33 days,
            waitFor: 30 days,
            saleFor: 72 hours,
            source: address(0x50CE),
            ended: true,
            halvings: 10
        });
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(IPriceSilence.silenceRecord.selector, mockCollateralERC20),
            abi.encode(rec)
        );
        LastSaleFacet sale = LastSaleFacet(address(diamond));
        sale.startLastSale(loanId);
        vm.warp(vm.getBlockTimestamp() + 48 hours);

        uint256 price = ILastSale(address(diamond)).lastSale(loanId).priceNow;
        address buyer = makeAddr("lastSaleBuyer");
        ERC20Mock(mockERC20).mint(buyer, price);
        uint256 before = _allMoney();
        vm.startPrank(buyer);
        ERC20(mockERC20).approve(address(diamond), price);
        sale.buyAtLastSale(loanId, price, new uint256[](1));
        vm.stopPrank();
        assertEq(_allMoney() - before, price, "every unit is somebody's");

        (LibVaipakam.Advance memory a,) = _advance();
        assertGe(a.setAside, amount, "set aside for the advance as it arrived");
        LenderSideFacet(address(diamond)).payAdvance(loanId);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        (a,) = _advance();
        assertFalse(a.open, "closed");
        assertEq(a.shortfall, 0, "paid whole");
        assertEq(_allMoney() - before, price, "the claims move money, and lose none");
    }

    /// @dev The lending asset with everybody a last sale can pay: the test
    ///      Diamond is its own treasury.
    function _allMoney() internal view returns (uint256) {
        return ERC20(mockERC20).balanceOf(address(diamond)) + _vaultBal(lender, mockERC20)
            + _vaultBal(lender2, mockERC20) + _vaultBal(taker, mockERC20);
    }

    // ─── §6.4 / §6.6 A moved holder, and a flagged slot owner ───────────

    function _moveHolder() internal returns (address moved) {
        moved = _newParty("movedHolder");
        // The replacement move of a retired account carries the position to
        // its new wallet with the advance attached; the stored lender (the
        // advance's custody) stays where it was.
        LibTestPositionNFT.mockHolder(address(diamond), tokenId, moved);
    }

    /// @dev A holder who is not the stored lender repays while the slot owner
    ///      is flagged: the payment is set aside in the holder's own vault,
    ///      interest stops on it, and it is paid from there once the flag
    ///      clears. No refusal.
    function test_flaggedSlotOwnerHolderElsewhereRepays() public {
        _open();
        uint256 amount = 300 ether;
        _take(amount);
        address moved = _moveHolder();
        vm.prank(moved);
        VaultDepositoryFacet(address(diamond)).depositToVault(uint8(LibVaipakam.AssetType.ERC20), mockERC20, 0, 400 ether);
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(lender2, true);
        vm.warp(vm.getBlockTimestamp() + 5 days);

        vm.prank(moved);
        uint256 paid = LenderSideFacet(address(diamond)).repayAdvance(loanId, type(uint256).max);
        (LibVaipakam.Advance memory a, uint256 interest) = _advance();
        assertFalse(a.open, "paid in full");
        assertEq(a.heldElsewhere, paid, "held in the paying holder's vault");
        assertEq(a.setAside, 0, "nothing in the stored lender's vault");
        vm.warp(vm.getBlockTimestamp() + 30 days);
        (, interest) = _advance();
        assertEq(interest, 0, "no interest on money that has arrived");

        vm.expectRevert(abi.encodeWithSelector(LibAdvance.AdvancePayeeFlagged.selector, loanId, lender2));
        LenderSideFacet(address(diamond)).payAdvance(loanId);
        m.setFlagged(lender2, false);
        uint256 movedBefore = _vaultBal(moved, mockERC20);
        uint256 slotBefore = _vaultBal(lender2, mockERC20);
        LenderSideFacet(address(diamond)).payAdvance(loanId);
        (a,) = _advance();
        assertEq(a.heldElsewhere, 0, "paid out");
        assertEq(movedBefore - _vaultBal(moved, mockERC20), paid, "from the holder's vault");
        assertGe(_vaultBal(lender2, mockERC20) - slotBefore, amount, "the slot owner got the advance back");
    }

    /// @dev A holder moved by a recovery move still claims what is left after
    ///      the advance.
    function test_movedHolderClaimsWhatIsLeft() public {
        _open();
        _take(200 ether);
        address moved = _moveHolder();
        vm.warp(vm.getBlockTimestamp() + 5 days);
        vm.prank(taker);
        RepayFacet(address(diamond)).repayLoan(loanId);
        LenderSideFacet(address(diamond)).payAdvance(loanId);

        uint256 movedBefore = _vaultBal(moved, mockERC20);
        uint256 storedBefore = _vaultBal(lender, mockERC20);
        vm.prank(moved);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        uint256 got = _vaultBal(moved, mockERC20) - movedBefore;
        assertGt(got, PRINCIPAL - 200 ether, "the rest of the repayment");
        assertEq(storedBefore - _vaultBal(lender, mockERC20), got, "paid out of the stored lender's vault");
        (LibVaipakam.Advance memory a,) = _advance();
        assertFalse(a.open, "closed");
    }

    // ─── §6.6 / §10.10 The fallback's in-kind split (design ruling 2) ───

    function _harness() internal {
        if (harnessCut) return;
        harnessCut = true;
        LenderSideHarnessFacet h = new LenderSideHarnessFacet();
        bytes4[] memory sel = new bytes4[](12);
        sel[11] = h.harnessDefaulted.selector;
        sel[10] = h.harnessRecordRate.selector;
        sel[0] = h.harnessRowInKind.selector;
        sel[1] = h.harnessSetFinalAmount.selector;
        sel[2] = h.harnessSettleInKind.selector;
        sel[3] = h.harnessParkLeg.selector;
        sel[4] = h.harnessAllowPartial.selector;
        sel[5] = h.harnessReserveProceeds.selector;
        sel[6] = h.harnessReserved.selector;
        sel[7] = h.harnessSellerClaim.selector;
        sel[8] = h.harnessFallbackPending.selector;
        sel[9] = h.harnessSettleMatchLeg.selector;
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        cuts[0] = IDiamondCut.FacetCut({facetAddress: address(h), action: IDiamondCut.FacetCutAction.Add, functionSelectors: sel});
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
    }

    function _fallback(uint256 rateNum, uint256 rateDen, uint256 slice) internal {
        _harness();
        TestMutatorFacet(address(diamond)).setFallbackSnapshotRaw(
            loanId,
            LibVaipakam.FallbackSnapshot({
                lenderCollateral: slice,
                treasuryCollateral: 0,
                borrowerCollateral: 0,
                lenderPrincipalDue: 0,
                treasuryPrincipalDue: 0,
                active: true,
                lenderBonusDue: 0
            })
        );
        LenderSideHarnessFacet(address(diamond)).harnessRecordRate(loanId, mockCollateralERC20, rateNum, rateDen);
        LenderSideHarnessFacet(address(diamond)).harnessRowInKind(loanId, mockCollateralERC20, slice);
    }

    /// @dev The rate this loan's end in kind is divided at, as recorded.
    function _rate() internal view returns (bool recorded, uint256 num, uint256 den) {
        return LenderSideFacet(address(diamond)).getInKindRate(loanId, mockCollateralERC20);
    }

    /// @dev Before the one retry nothing is split: the row is recorded and
    ///      the advance stays open.
    function test_inKindNothingSplitBeforeTheRetry() public {
        _open();
        _take(300 ether);
        _fallback(2, 1, 2000 ether);
        LenderSideHarnessFacet(address(diamond)).harnessSetFinalAmount(loanId, 1900 ether);
        (LibVaipakam.Advance memory a,) = _advance();
        assertTrue(a.open, "still open");
        assertEq(a.inKindSetAside, 0, "nothing split");
    }

    /// @dev After a failed retry the split is at the fallback's own stored
    ///      rate: the advance takes collateral worth what it is owed.
    function test_inKindSplitAtTheStoredRate() public {
        _open();
        _take(300 ether);
        vm.warp(vm.getBlockTimestamp() + 3 days);
        (LibVaipakam.Advance memory before, uint256 interest) = _advance();
        uint256 owed = before.principalOwed + interest;
        _fallback(2, 1, 2000 ether);
        uint256 kept = LenderSideHarnessFacet(address(diamond)).harnessSettleInKind(loanId, 2000 ether);
        (LibVaipakam.Advance memory a,) = _advance();
        assertFalse(a.open, "closed by the split");
        assertEq(a.inKindSetAside, owed * 2, "collateral worth what is owed, at 2 per 1");
        assertEq(a.inKindInterest, interest * 2, "the interest part, interest first");
        assertEq(kept, 2000 ether - owed * 2, "the holder keeps the rest");
        assertEq(a.shortfall, 0, "nothing short");
    }

    /// @dev W4 review — the fallback's in-kind end parks a refused lender
    ///      slice (the dated finish) and closes the snapshot in the same step;
    ///      the slice's later release splits at the fallback's recorded rate,
    ///      never at one read then (LenderCashOutDesign §6.6).
    function test_parkedFallbackSliceKeepsTheFallbacksRate() public {
        _open();
        _take(300 ether);
        vm.warp(vm.getBlockTimestamp() + 3 days);
        (LibVaipakam.Advance memory before, uint256 interest) = _advance();
        uint256 owed = before.principalOwed + interest;
        _fallback(2, 1, 2000 ether);
        LenderSideHarnessFacet(address(diamond)).harnessParkLeg(loanId, taker);
        LenderSideHarnessFacet(address(diamond)).harnessSettleInKind(loanId, 2000 ether);
        (LibVaipakam.Advance memory a,) = _advance();
        assertFalse(a.open, "the loan has ended, so the advance is closed");
        assertEq(a.inKindSetAside, 0, "nothing split while parked");
        assertEq(a.shortfall, owed, "all of it is stated as short until then");
        _closeSnapshot();

        LenderSideHarnessFacet(address(diamond)).harnessParkLeg(loanId, address(0)); // released
        uint256 kept = LenderSideHarnessFacet(address(diamond)).harnessSetFinalAmount(loanId, 2000 ether);
        (a,) = _advance();
        assertEq(a.shortfall, 0, "covered on arrival");
        assertEq(a.inKindSetAside, owed * 2, "at the fallback's 2 per 1, not the oracle's rate");
        assertEq(kept, 2000 ether - owed * 2);
    }

    /// @dev The same with a fallback that recorded no price: the release
    ///      keeps "no price" and does not read the oracle.
    function test_parkedFallbackSliceKeepsARecordedNoPrice() public {
        _open();
        _take(300 ether);
        _fallback(0, 0, 2000 ether);
        LenderSideHarnessFacet(address(diamond)).harnessParkLeg(loanId, taker);
        LenderSideHarnessFacet(address(diamond)).harnessSettleInKind(loanId, 2000 ether);
        _closeSnapshot();
        LenderSideHarnessFacet(address(diamond)).harnessParkLeg(loanId, address(0));
        LenderSideHarnessFacet(address(diamond)).harnessSetFinalAmount(loanId, 2000 ether);
        (bool recorded, uint256 num, uint256 den) = _rate();
        assertTrue(recorded, "the record stands");
        assertEq(num, 0, "still no price");
        assertEq(den, 0, "still no price");
    }

    function _closeSnapshot() internal {
        TestMutatorFacet(address(diamond)).setFallbackSnapshotRaw(
            loanId,
            LibVaipakam.FallbackSnapshot({
                lenderCollateral: 2000 ether,
                treasuryCollateral: 0,
                borrowerCollateral: 0,
                lenderPrincipalDue: 0,
                treasuryPrincipalDue: 0,
                active: false,
                lenderBonusDue: 0
            })
        );
    }

    /// @dev W4 review (LenderCashOutDesign §6.4) — where the delivered slice
    ///      was reserved whole for the holder (VPFI), the advance's part
    ///      leaves that reservation as it takes its own lien: the holder's
    ///      reservation is what the holder keeps, so the slot owner's payout
    ///      never waits on the holder's claim.
    function test_inKindSplitTakesTheAdvancePartOutOfTheHoldersReservation() public {
        _open();
        _take(300 ether);
        _fallback(2, 1, 2000 ether);
        LenderSideHarnessFacet(address(diamond)).harnessReserveProceeds(loanId, mockCollateralERC20, 2000 ether);
        uint256 kept = LenderSideHarnessFacet(address(diamond)).harnessSettleInKind(loanId, 2000 ether);
        (LibVaipakam.Advance memory a,) = _advance();
        assertGt(a.inKindSetAside, 0, "the advance took its part");
        assertEq(
            LenderSideHarnessFacet(address(diamond)).harnessReserved(loanId), kept, "the holder's part stays reserved"
        );
        assertEq(kept + a.inKindSetAside, 2000 ether, "one reservation per unit");
    }

    /// @dev A match that leaves a FallbackPending loan's row unusable closes
    ///      the loan in kind with no retry to wait for: the advance takes its
    ///      part of the row at the fallback's own rate at once, and the
    ///      holder keeps the rest (LenderCashOutDesign §6.6).
    function test_matchClosingAFallbackInKindSplitsTheAdvance() public {
        _open();
        _take(300 ether);
        vm.warp(vm.getBlockTimestamp() + 3 days);
        (LibVaipakam.Advance memory before, uint256 interest) = _advance();
        uint256 owed = before.principalOwed + interest;
        uint256 row = 1000 ether;
        _fallback(2, 1, row);
        LenderSideHarnessFacet(address(diamond)).harnessFallbackPending(loanId);
        TestMutatorFacet(address(diamond)).setFallbackVaultCustodyRaw(loanId, row);

        LenderSideHarnessFacet(address(diamond)).harnessSettleMatchLeg(
            loanId,
            FallbackMatchLegFacet.MatchLeg({
                principal: 0, interestPaid: 0, owedLeft: PRINCIPAL, full: false, exhausted: true
            })
        );

        (LibVaipakam.Advance memory a,) = _advance();
        assertFalse(a.open, "the advance closes with the loan");
        assertEq(a.inKindSetAside, owed * 2, "collateral worth what is owed, at the fallback's 2 per 1");
        (, uint256 kept,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertEq(kept, row - owed * 2, "the holder keeps the rest of the row");
        (,,,,, bool active) = ClaimViewFacet(address(diamond)).getFallbackSnapshot(loanId);
        assertFalse(active, "the fallback record is retired");
    }

    /// @dev With no price the advance takes the whole slice.
    function test_inKindNoPriceTakesAll() public {
        _open();
        _take(300 ether);
        _fallback(0, 0, 2000 ether);
        uint256 kept = LenderSideHarnessFacet(address(diamond)).harnessSettleInKind(loanId, 2000 ether);
        (LibVaipakam.Advance memory a,) = _advance();
        assertFalse(a.open, "closed");
        assertEq(a.inKindSetAside, 2000 ether, "the whole slice");
        assertEq(kept, 0, "nothing for the holder");
    }

    // ─── The stored lender cannot change while locked ───────────────────

    /// @dev The advance's custody is the stored lender for its whole life:
    ///      no route may migrate the lender position while it is locked.
    function test_takeoverRefusedWhileLocked() public {
        _open();
        _take(200 ether);
        vm.prank(lender);
        vm.expectRevert();
        InstantTakeoverFacet(address(diamond)).takeoverInstant(
            loanId, lender2, 0, uint64(vm.getBlockTimestamp() + 1 hours)
        );
        assertEq(_loan(loanId).lender, lender, "stored lender unchanged");
    }

    // ─── Review round 1 ─────────────────────────────────────────────────

    /// @dev An emergency pause of either asset refuses a new advance.
    function test_refusedWhileAssetPaused() public {
        _open();
        AdminFacet(address(diamond)).pauseAsset(mockCollateralERC20, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.AssetPaused.selector, mockCollateralERC20));
        LenderAdvanceFacet(address(diamond)).takeAdvance(
            tokenId, lender2, 0, 200 ether, ADVANCE_RATE, 0, uint64(vm.getBlockTimestamp() + 1 hours)
        );
    }

    /// @dev A slot owner seen flagged when its money was set aside stays
    ///      unpaid through a later oracle outage.
    function test_flagHeldThroughAnOracleOutage() public {
        _open();
        _take(300 ether);
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(lender2, true);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        vm.prank(taker);
        RepayFacet(address(diamond)).repayLoan(loanId);

        m.setRevertOnRead(true); // the oracle goes dark
        vm.expectRevert(abi.encodeWithSelector(LibAdvance.AdvancePayeeFlagged.selector, loanId, lender2));
        LenderSideFacet(address(diamond)).payAdvance(loanId);

        m.setRevertOnRead(false);
        m.setFlagged(lender2, false);
        LenderSideFacet(address(diamond)).payAdvance(loanId);
        (LibVaipakam.Advance memory a,) = _advance();
        assertEq(a.setAside, 0, "paid once it reads clean");
    }

    /// @dev The holder's own repayment spends free balance: it leaves their
    ///      depository holding.
    function test_holderRepayDebitsTheDepository() public {
        _open();
        _take(300 ether);
        uint256 before = VaultDepositoryFacet(address(diamond)).getDepositoryHolding(lender, mockERC20, 0);
        ERC20Mock(mockERC20).mint(lender, 100 ether);
        vm.prank(lender);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(lender);
        VaultDepositoryFacet(address(diamond)).depositToVault(uint8(LibVaipakam.AssetType.ERC20), mockERC20, 0, 100 ether);
        vm.prank(lender);
        uint256 paid = LenderSideFacet(address(diamond)).repayAdvance(loanId, 100 ether);
        assertEq(paid, 100 ether);
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(lender, mockERC20, 0),
            before,
            "the deposit was spent on the advance"
        );
    }

    /// @dev Interest the advance took from a part repayment paid the holder's
    ///      own advance: the interest ledger counts it paid, not parked.
    function test_divertedInterestCountsAsPaid() public {
        _open();
        _take(300 ether);
        vm.warp(vm.getBlockTimestamp() + 20 days);
        (uint256 earnedBefore,,,,,) = SellerClaimFacet(address(diamond)).getInterestLedger(loanId);
        assertGt(earnedBefore, 0, "the holder earned interest");
        _harness();
        LenderSideHarnessFacet(address(diamond)).harnessAllowPartial(loanId);
        vm.prank(taker);
        RepayFacet(address(diamond)).repayPartial(loanId, 10 ether);
        (LibVaipakam.Advance memory a,) = _advance();
        assertGt(a.setAside, 0, "the advance took the arrival");
        (uint256 earnedAfter,,,,,) = SellerClaimFacet(address(diamond)).getInterestLedger(loanId);
        assertEq(earnedAfter, 0, "paid through the advance, nothing left parked");
    }

    /// @dev A default's in-kind leg parked in the payer's vault is not split
    ///      until it arrives; then it is split once.
    function test_parkedInKindLegSplitOnArrival() public {
        _open();
        _take(300 ether);
        _harness();
        LenderSideHarnessFacet(address(diamond)).harnessRowInKind(loanId, mockCollateralERC20, 2000 ether);
        LenderSideHarnessFacet(address(diamond)).harnessParkLeg(loanId, taker);
        uint256 kept = LenderSideHarnessFacet(address(diamond)).harnessSetFinalAmount(loanId, 2000 ether);
        (LibVaipakam.Advance memory a,) = _advance();
        assertFalse(a.open, "the loan has ended, so the advance is closed");
        assertGe(a.shortfall, 300 ether, "stated as short until the leg arrives");
        assertEq(a.inKindSetAside, 0, "nothing split before it arrives");
        assertEq(kept, 2000 ether);
        (bool recorded, uint256 num, uint256 den) = _rate();
        assertTrue(recorded, "the default's rate is recorded when its claim is written");

        LenderSideHarnessFacet(address(diamond)).harnessParkLeg(loanId, address(0)); // released
        kept = LenderSideHarnessFacet(address(diamond)).harnessSetFinalAmount(loanId, 2000 ether);
        (a,) = _advance();
        assertGt(a.inKindSetAside, 0, "split on arrival");
        assertEq(a.inKindSetAside + kept, 2000 ether, "split once");
        (, uint256 num2, uint256 den2) = _rate();
        assertEq(den2, den, "at the rate recorded at the default");
        assertEq(num2, num, "at the rate recorded at the default");
    }

    /// @dev A default that delivers the collateral directly (no fallback) is
    ///      split at the price read at the default, not as if unpriced; a
    ///      shortfall leaves the interest part interest first.
    function test_directInKindDefaultSplitAtItsRate() public {
        _open();
        _take(300 ether);
        vm.warp(vm.getBlockTimestamp() + 3 days);
        (LibVaipakam.Advance memory before, uint256 interest) = _advance();
        uint256 owed = before.principalOwed + interest;
        _harness();
        LenderSideHarnessFacet(address(diamond)).harnessRowInKind(loanId, mockCollateralERC20, 2000 ether);
        uint256 kept = LenderSideHarnessFacet(address(diamond)).harnessSetFinalAmount(loanId, 2000 ether);
        (LibVaipakam.Advance memory a,) = _advance();
        assertFalse(a.open, "closed by the split");
        (, uint256 num, uint256 den) = _rate();
        assertGt(den, 0, "priced at the default");
        uint256 expected = (owed * num + den - 1) / den;
        assertEq(a.inKindSetAside, expected, "collateral worth what is owed");
        assertEq(kept, 2000 ether - expected, "the holder keeps the rest");
        // The position read names what the claim is in, not only how much.
        PositionWorthFacet.PositionWorth memory w = PositionWorthFacet(address(diamond)).positionWorth(tokenId);
        assertTrue(w.claimKnown, "known once the advance took its part");
        assertEq(w.claimableNow.asset, mockCollateralERC20, "in the collateral after an in-kind end");
        assertEq(uint8(w.claimableNow.assetType), uint8(LibVaipakam.AssetType.ERC20), "an ERC-20");
        assertEq(w.claimableNow.amount, kept, "the holder's part");
    }

    /// @dev The in-kind rate of a direct default is read once, and only a
    ///      read that returned is final. A caller that leaves too little gas
    ///      is refused by name; at no gas limit does the step complete with
    ///      "no price" while the pair is priced, so a permissionless default
    ///      cannot choose to give the advance the whole slice.
    function test_directInKindStarvedRateReadNeverReadsAsUnpriced() public {
        _open();
        _take(300 ether);
        vm.warp(vm.getBlockTimestamp() + 3 days);
        _harness();
        LenderSideHarnessFacet(address(diamond)).harnessRowInKind(loanId, mockCollateralERC20, 2000 ether);
        bytes memory data = abi.encodeCall(LenderSideHarnessFacet.harnessSetFinalAmount, (loanId, 2000 ether));
        bool sawRefusal;
        bool sawSuccess;
        for (uint256 g = 300_000; g <= 4_000_000; g += 50_000) {
            uint256 snap = vm.snapshotState();
            (bool ok,) = address(diamond).call{gas: g}(data);
            if (ok) {
                sawSuccess = true;
                (LibVaipakam.Advance memory a,) = _advance();
                (bool recorded,, uint256 den) = _rate();
                assertTrue(recorded, "read recorded");
                assertGt(den, 0, "a completed step is priced");
                assertLt(a.inKindSetAside, 2000 ether, "never the whole slice while priced");
            } else {
                sawRefusal = true; // reverted whole: nothing recorded
            }
            vm.revertToState(snap);
        }
        assertTrue(sawRefusal && sawSuccess, "the sweep crossed the read's gas need");

        // Just short of the read's need: refused by name.
        uint256 snap2 = vm.snapshotState();
        (bool ok2, bytes memory ret2) = address(diamond).call{gas: 1_250_000}(data);
        assertFalse(ok2, "starved");
        assertEq(bytes4(ret2), LibPriceGuard.PriceReadOutOfGas.selector, "refused by name");
        vm.revertToState(snap2);
        (LibVaipakam.Advance memory after_,) = _advance();
        (bool rec,,) = _rate();
        assertFalse(rec, "nothing recorded");
        assertTrue(after_.open, "the advance stands");
    }

    /// @dev A distrusted price refuses the step that writes the in-kind claim
    ///      (#666); it is never recorded as "no price".
    function test_directInKindDistrustedPriceRefuses() public {
        _open();
        _take(300 ether);
        _harness();
        LenderSideHarnessFacet(address(diamond)).harnessRowInKind(loanId, mockCollateralERC20, 2000 ether);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, mockCollateralERC20),
            abi.encode(OracleFacet.PriceStatus.Divergent, uint256(1e8), uint8(8))
        );
        vm.expectRevert(OracleFacet.OraclePriceDivergence.selector);
        LenderSideHarnessFacet(address(diamond)).harnessSetFinalAmount(loanId, 2000 ether);
    }

    /// @dev A loan priced at opening waits for its price (#5020). For a loan
    ///      agreed as unpriced a genuine "no price" answer is final: the
    ///      advance takes the whole slice, as the rule says, and the read is
    ///      not repeated.
    function test_directInKindUnavailablePriceIsFinal() public {
        _open();
        _take(300 ether);
        _harness();
        LenderSideHarnessFacet(address(diamond)).harnessRowInKind(loanId, mockCollateralERC20, 2000 ether);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, mockCollateralERC20),
            abi.encode(OracleFacet.PriceStatus.Unavailable, uint256(0), uint8(0))
        );
        vm.expectRevert(abi.encodeWithSelector(LibFallback.CloseOutPriceMissing.selector, mockCollateralERC20));
        LenderSideHarnessFacet(address(diamond)).harnessSetFinalAmount(loanId, 2000 ether);

        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        l.collateralLiquidity = LibVaipakam.LiquidityStatus.Illiquid;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        uint256 kept = LenderSideHarnessFacet(address(diamond)).harnessSetFinalAmount(loanId, 2000 ether);
        (LibVaipakam.Advance memory a,) = _advance();
        (bool recorded,, uint256 den) = _rate();
        assertTrue(recorded, "recorded as read");
        assertEq(den, 0, "no price");
        assertEq(a.inKindSetAside, 2000 ether, "the whole slice");
        assertEq(kept, 0, "nothing for the holder");
    }

    /// @dev The holder's own repayment while the slot owner is flagged is set
    ///      aside from free balance: the reservation held for the holder's
    ///      claim is untouched.
    function test_flaggedRepayLeavesTheHoldersReservation() public {
        _open();
        _take(300 ether);
        _harness();
        LenderSideHarnessFacet(address(diamond)).harnessReserveProceeds(loanId, mockERC20, 50 ether);
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(lender2, true);
        vm.prank(lender);
        uint256 paid = LenderSideFacet(address(diamond)).repayAdvance(loanId, 100 ether);
        (LibVaipakam.Advance memory a,) = _advance();
        assertEq(a.setAside, paid, "set aside for the flagged slot owner");
        assertEq(
            LenderSideHarnessFacet(address(diamond)).harnessReserved(loanId), 50 ether, "the claim reservation stands"
        );
    }

    /// @dev A final claim rewritten below what was booked grows the closed
    ///      advance's shortfall by the part it bears, stated by its own event
    ///      (the advance does not close twice), and takes the interest that
    ///      did not arrive back off what counts as paid.
    function test_finalClaimDropRaisesTheShortfallOnce() public {
        _open();
        _take(300 ether);
        vm.warp(vm.getBlockTimestamp() + 10 days);
        vm.prank(taker);
        RepayFacet(address(diamond)).repayLoan(loanId);
        _harness();
        (LibVaipakam.Advance memory before,) = _advance();
        assertFalse(before.open, "closed by the final claim");
        uint256 lower = before.finalToAdvance / 4;
        uint256 expectAdded = before.finalToAdvance - lower;
        vm.recordLogs();
        LenderSideHarnessFacet(address(diamond)).harnessSetFinalAmount(loanId, lower);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool raised;
        for (uint256 i; i < logs.length; ++i) {
            assertTrue(logs[i].topics[0] != LenderSideFacet.AdvanceClosed.selector, "not closed again");
            if (logs[i].topics[0] == LenderSideFacet.AdvanceShortfallRaised.selector) {
                raised = true;
                (uint256 added, uint256 total) = abi.decode(logs[i].data, (uint256, uint256));
                assertEq(added, expectAdded, "the part the advance bears");
                assertEq(total, before.shortfall + expectAdded, "the new total");
            }
        }
        assertTrue(raised, "stated");
        (LibVaipakam.Advance memory a,) = _advance();
        assertEq(a.setAside, before.setAside - expectAdded, "off the set-aside");
        assertLe(a.setAsideInterest, a.setAside, "interest within the set-aside");
        assertEq(
            before.interestPaid - a.interestPaid,
            before.setAsideInterest - a.setAsideInterest,
            "interest that did not arrive is not counted paid"
        );
    }

    /// @dev A holder who locked their position tokens, with protection off,
    ///      is refused the advance, and the refusal read names it (§6.2:
    ///      neither party may be locked).
    function test_holderLockRefusesTheAdvance() public {
        _holderLockRefusesTheAdvance(false);
    }

    /// @dev The same with the vault locked and the platform side not applied.
    function test_holderLockRefusesTheAdvance_vaultLocked() public {
        _holderLockRefusesTheAdvance(true);
    }

    function _holderLockRefusesTheAdvance(bool vaultLock) internal {
        _open();
        LibTestProtection.hold(address(diamond), lender, vaultLock);
        bytes memory locked = abi.encodeWithSelector(
            vaultLock
                ? LibProtectedAccount.ProtectedVaultLocked.selector
                : LibProtectedAccount.PositionNftsLocked.selector,
            lender
        );
        vm.prank(lender);
        vm.expectRevert(locked);
        LenderAdvanceFacet(address(diamond)).takeAdvance(
            tokenId, lender2, 0, 300 ether, ADVANCE_RATE, 0, uint64(vm.getBlockTimestamp() + 1 hours)
        );
        SaleExitVerdictFacet.SaleRefusal[] memory r =
            LenderAdvanceRuleFacet(address(diamond)).advanceRefusals(loanId, lender, 300 ether);
        bool named;
        for (uint256 i; i < r.length; ++i) {
            if (keccak256(r[i].reason) == keccak256(locked)) named = true;
        }
        assertTrue(named, "the refusal read names the lock");
    }

    /// @dev A confirmed flag on the holder still blocks the token while the
    ///      list cannot be read, and the position read says so, as the
    ///      transfer check refuses.
    function test_worthStatesAConfirmedFlagDuringAnOutage() public {
        _open();
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(lender, true);
        ProfileFacet(address(diamond)).refreshSanctionsFlag(lender);
        m.setRevertOnRead(true);
        bytes memory flagged = abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, lender);
        PositionWorthFacet.PositionWorth memory w = PositionWorthFacet(address(diamond)).positionWorth(tokenId);
        bool stated;
        for (uint256 i; i < w.blocks.length; ++i) {
            if (keccak256(w.blocks[i]) == keccak256(flagged)) stated = true;
        }
        assertTrue(stated, "the read matches the transfer check");
    }

    /// @dev Money waiting for a flagged slot owner: every surface that names
    ///      the lock also states it has no end date of its own.
    function test_lockWaitingOnAFlaggedSlotOwnerIsStated() public {
        _open();
        _take(300 ether);
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(lender2, true);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        vm.prank(taker);
        RepayFacet(address(diamond)).repayLoan(loanId);
        (LibVaipakam.Advance memory a,) = _advance();
        assertFalse(a.open, "repaid");
        assertGt(a.setAside, 0, "waiting for the slot owner");
        bytes memory flagged = abi.encodeWithSelector(LibAdvance.AdvancePayeeFlagged.selector, loanId, lender2);
        PositionWorthFacet.PositionWorth memory w = PositionWorthFacet(address(diamond)).positionWorth(tokenId);
        bool stated;
        for (uint256 i; i < w.blocks.length; ++i) {
            if (keccak256(w.blocks[i]) == keccak256(flagged)) stated = true;
        }
        assertTrue(stated, "the position read states the open-ended wait");

        m.setFlagged(lender2, false);
        LenderSideFacet(address(diamond)).payAdvance(loanId);
        w = PositionWorthFacet(address(diamond)).positionWorth(tokenId);
        for (uint256 i; i < w.blocks.length; ++i) {
            assertTrue(keccak256(w.blocks[i]) != keccak256(flagged), "gone once paid");
        }
    }

    /// @dev #3790 K2 — the door is the holder's own: a keeper holding every
    ///      approval a lender may still grant reads both sale routes refused,
    ///      as any other non-holder does. Something held for the position
    ///      closes every takeover, and the position-level read says so with
    ///      the takeover's own refusal.
    function test_cashOptionsRefuseANonHolder() public {
        _open();
        address keeper = makeAddr("cashout-keeper");
        vm.prank(lender);
        ProfileFacet(address(diamond)).setKeeperAccess(true);
        vm.prank(lender);
        ProfileFacet(address(diamond)).approveKeeper(keeper, LibVaipakam.KEEPER_ACTION_ALL);
        vm.prank(lender);
        ProfileFacet(address(diamond)).setLoanKeeperEnabled(loanId, keeper, true);
        LenderCashOutFacet.CashOptions memory o =
            LenderCashOutFacet(address(diamond)).cashOptions(tokenId, keeper, 0);
        assertFalse(o.sellNow.open, "a keeper cannot sell now");
        assertFalse(o.sellAtMyPrice.open, "nor list");
        assertEq(o.sellNow.refusals[0].reason, abi.encodeWithSelector(IVaipakamErrors.NotNFTOwner.selector));
        assertEq(InstantTakeoverFacet(address(diamond)).takeoverPositionRefusal(loanId).length, 0, "takeover open");

        vm.warp(vm.getBlockTimestamp() + 20 days);
        _harness();
        LenderSideHarnessFacet(address(diamond)).harnessAllowPartial(loanId);
        vm.prank(taker);
        RepayFacet(address(diamond)).repayPartial(loanId, 10 ether);
        bytes memory refusal = InstantTakeoverFacet(address(diamond)).takeoverPositionRefusal(loanId);
        assertEq(bytes4(refusal), InstantTakeoverFacet.InstantTakeoverHeld.selector, "held closes the takeover");
    }

    /// @dev A slot with a market link advances at its effective floor (the
    ///      higher of its typed floor and the linked rate), as a loan from it
    ///      would be priced, and refuses by name while the link cannot be used.
    function test_linkedSlotFloorPricesTheAdvance() public {
        _open();
        MockRateReferenceLink ref = new MockRateReferenceLink();
        MockProtocolRegistry(OracleAdminFacet(address(diamond)).getProtocolRegistry()).setPointer(
            RegistryKeys.RATE_REFERENCE, address(ref)
        );
        ref.setTermAverage(5e16);
        ref.setLinked(9e16, 0); // 9% + 1 point margin -> effective floor 10%
        vm.prank(lender2);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 0, PRINCIPAL, ADVANCE_RATE, MAX_INIT_LTV_BPS,
            TERM, MIN_FILL, false, 0, true, true, LibVaipakam.IntentRateTerms(1, 100, false), type(uint64).max
        );
        vm.prank(lender2);
        LenderAdvanceFacet(address(diamond)).setAdvanceSlot(mockERC20, mockCollateralERC20, 0, true, 0);
        _age();

        vm.expectRevert(abi.encodeWithSelector(LenderAdvanceFacet.AdvanceRateAboveMax.selector, 1000, ADVANCE_RATE));
        _take(300 ether);

        ref.setLinked(0, 1); // the reference is unavailable: fail closed
        vm.expectRevert(abi.encodeWithSelector(RateLinkFacet.RateLinkUnavailable.selector, uint8(1)));
        _take(300 ether);
    }

    /// @dev A protected holder's own repayment of an advance is an
    ///      owner-directed spend of existing vault balance: it draws only the
    ///      Ready balance (#3344).
    function test_protectedHolderRepaysFromReadyOnly() public {
        _open();
        _take(300 ether);
        LibTestProtection.enable(address(diamond), lender, 2 days);
        vm.expectRevert(
            abi.encodeWithSelector(LibReadyBalance.ReadyBalanceShort.selector, lender, mockERC20, 0, 10 ether)
        );
        vm.prank(lender);
        LenderSideFacet(address(diamond)).repayAdvance(loanId, 10 ether);
    }

    /// @dev A holder whose own part of the final claim is nothing (the
    ///      advance took all that arrived) still makes the terminal claim:
    ///      it names who the loan's end belongs to, so it never refuses for
    ///      an empty amount.
    function test_holderWithNothingLeftStillClaims() public {
        _open();
        _take(300 ether);
        vm.warp(vm.getBlockTimestamp() + 10 days);
        vm.prank(taker);
        RepayFacet(address(diamond)).repayLoan(loanId);
        (LibVaipakam.Advance memory a,) = _advance();
        assertGt(a.finalToAdvance, 0, "the advance took its part");
        // Less arrived than was booked: exactly the advance's part is left.
        _harness();
        uint256 kept = LenderSideHarnessFacet(address(diamond)).harnessSetFinalAmount(loanId, a.finalToAdvance);
        assertEq(kept, 0, "nothing for the holder");
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        // Claimed: a second claim is refused as already made.
        vm.prank(lender);
        vm.expectRevert();
        ClaimFacet(address(diamond)).claimAsLender(loanId);
    }

    // ─── #3667 part D: the position's worth, and part A ─────────────────

    function _worth(uint256 id) internal view returns (PositionWorthFacet.PositionWorth memory) {
        return PositionWorthFacet(address(diamond)).positionWorth(id);
    }

    /// @dev Every figure is the one the settlement path reads.
    function test_positionWorthStatesTheLoan() public {
        _open();
        PositionWorthFacet.PositionWorth memory w = _worth(tokenId);
        assertEq(w.loanId, loanId, "loan");
        assertTrue(w.isLender, "lender side");
        assertEq(w.holder, lender, "holder");
        assertEq(w.principal, PRINCIPAL, "principal");
        assertTrue(w.owedKnown, "owed known");
        assertEq(w.owedNow, RepayFacet(address(diamond)).calculateRepaymentAmount(loanId), "the repayment figure");
        (,, uint256 due, uint256 grace) = LoanClockFacet(address(diamond)).getLoanDeadlines(loanId);
        assertEq(w.dueAt, due, "due");
        assertEq(w.graceEnd, grace, "grace");
        assertFalse(w.pastDue, "not past due");
        assertTrue(w.claimKnown, "nothing recorded");
        assertEq(w.claimableNow.amount, 0, "nothing claimable yet");
        assertFalse(w.advanceOpen, "no advance");
        assertEq(w.blocks.length, 0, "free to move");

        PositionWorthFacet.PositionWorth memory b = _worth(_loan(loanId).borrowerTokenId);
        assertFalse(b.isLender, "borrower side");
        assertEq(b.holder, taker, "borrower holder");
        assertEq(b.owedNow, w.owedNow, "one figure for both sides");
    }

    /// @dev W4 review — before any terminal row, the open seller claims a
    ///      sale left are stated as owed ahead of the holder.
    function test_positionWorthStatesOpenSellerClaimsOnAnActiveLoan() public {
        _open();
        _harness();
        LenderSideHarnessFacet(address(diamond)).harnessSellerClaim(loanId, makeAddr("seller1"), 7 ether);
        LenderSideHarnessFacet(address(diamond)).harnessSellerClaim(loanId, makeAddr("seller2"), 5 ether);
        PositionWorthFacet.PositionWorth memory w = _worth(tokenId);
        assertEq(w.sellerClaimsAhead, 12 ether, "the open claims, ahead of the holder");
        assertEq(w.claimableNow.amount, 0, "nothing claimable yet");
    }

    /// @dev A price the platform cannot read is unknown, never a guess.
    function test_positionWorthUnknownPrice() public {
        _open();
        vm.mockCallRevert(
            address(diamond), abi.encodeWithSelector(NumeraireValueFacet.getNumeraireValue.selector), "no price"
        );
        PositionWorthFacet.PositionWorth memory w = _worth(tokenId);
        assertFalse(w.valueKnown, "unknown");
        assertEq(w.collateralValue, 0, "no figure");
        assertEq(w.debtValue, 0, "no figure");
    }

    function test_positionWorthNeverMintedToken() public {
        _open();
        vm.expectRevert(abi.encodeWithSelector(PositionWorthFacet.PositionWorthNoToken.selector, 999_999));
        _worth(999_999);
    }

    /// @dev An open advance is stated, with what is owed on it ahead of the
    ///      holder, in the read and in the metadata's summary; and it blocks
    ///      the token as the transfer check does.
    function test_positionWorthStatesTheAdvance() public {
        _open();
        _take(300 ether);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        (LibVaipakam.Advance memory a, uint256 interestNow) = _advance();
        PositionWorthFacet.PositionWorth memory w = _worth(tokenId);
        assertTrue(w.advanceOpen, "open");
        assertEq(w.advanceOwed, a.principalOwed + interestNow, "owed now");
        bool locked;
        for (uint256 i; i < w.blocks.length; ++i) {
            if (keccak256(w.blocks[i]) == keccak256(abi.encodeWithSelector(LibAdvance.AdvanceLocksPosition.selector, loanId))) {
                locked = true;
            }
        }
        assertTrue(locked, "the advance lock is named");
        PositionWorthFacet.NFTPositionSummary memory sm = PositionWorthFacet(address(diamond)).getNFTPositionSummary(tokenId);
        assertTrue(sm.advanceOpen, "summary open");
        assertEq(sm.advanceOwed, w.advanceOwed, "summary owed");
    }

    /// @dev A recorded lender claim the advance has not split yet is never
    ///      reported whole: its holder part is unknown until the split.
    function test_claimNotReportedWholeBeforeTheSplit() public {
        _open();
        _take(300 ether);
        _fallback(2, 1, 2000 ether);
        PositionWorthFacet.PositionWorth memory w = _worth(tokenId);
        assertFalse(w.claimKnown, "unknown until split");
        assertEq(w.claimableNow.amount, 0, "never the whole row");
        PositionWorthFacet.NFTPositionSummary memory sm = PositionWorthFacet(address(diamond)).getNFTPositionSummary(tokenId);
        assertTrue(sm.claimSplitPending, "summary says why");
        assertEq(sm.claimableAmount, 0, "summary never the whole row");
    }

    /// @dev Part A: no vault route takes a position token, and no Auto-lend
    ///      slot names one as its asset.
    function test_positionTokenRefusedAsDepositAndSlotAsset() public {
        _open();
        address record = VaipakamNFTFacet(address(diamond)).positionNFT();
        LibTestPositionNFT.waitOutCooldown(address(diamond), tokenId);
        address vault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(VaipakamNFTFacet.PositionToVault.selector, vault));
        IERC721(record).safeTransferFrom(lender, vault, tokenId);
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.PositionTokenNotAccepted.selector);
        VaultDepositoryFacet(address(diamond)).depositToVault(
            uint8(LibVaipakam.AssetType.ERC20), record, 0, tokenId
        );
        vm.prank(lender2);
        vm.expectRevert(IVaipakamErrors.PositionTokenNotAccepted.selector);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            record, mockCollateralERC20, 1, PRINCIPAL, 500, MAX_INIT_LTV_BPS,
            TERM, MIN_FILL, false, 0, true, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
    }
    // ─── #3760 every refusal and event named (the test gap report) ──────

    function _ruleHarness() internal {
        AdvanceRuleHarnessFacet h = new AdvanceRuleHarnessFacet();
        bytes4[] memory sel = new bytes4[](5);
        sel[3] = h.harnessSlotTerms.selector;
        sel[4] = h.harnessHeldWaiting.selector;
        sel[0] = h.harnessAutoExtendLender.selector;
        sel[1] = h.harnessSlotLendUntil.selector;
        sel[2] = h.harnessSlotMinRate.selector;
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        cuts[0] = IDiamondCut.FacetCut({facetAddress: address(h), action: IDiamondCut.FacetCutAction.Add, functionSelectors: sel});
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
    }

    function _refusals(address slotOwner, uint256 amount) internal view returns (SaleExitVerdictFacet.SaleRefusal[] memory) {
        return LenderAdvanceRuleFacet(address(diamond)).previewAdvance(tokenId, lender, slotOwner, 0, amount).refusals;
    }

    /// @dev The reason `want` is among `rs`, encoded exactly.
    function _hasReason(SaleExitVerdictFacet.SaleRefusal[] memory rs, bytes memory want) internal pure returns (bool) {
        for (uint256 i; i < rs.length; ++i) {
            if (keccak256(rs[i].reason) == keccak256(want)) return true;
        }
        return false;
    }

    /// @dev The reason with selector `sel` is among `rs`.
    function _hasSelector(SaleExitVerdictFacet.SaleRefusal[] memory rs, bytes4 sel) internal pure returns (bool) {
        for (uint256 i; i < rs.length; ++i) {
            if (rs[i].reason.length >= 4 && bytes4(rs[i].reason) == sel) return true;
        }
        return false;
    }

    function _count(Vm.Log[] memory logs, bytes32 topic0) internal pure returns (uint256 n) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length != 0 && logs[i].topics[0] == topic0) ++n;
        }
    }

    function test_refusal_pairNotEligible() public {
        _open();
        // The collateral drops to the second level.
        LibTestAccessLevel.mock(address(diamond), mockCollateralERC20, LibVaipakam.RiskAccessLevel.BroadLiquid);
        assertTrue(
            _hasReason(
                _refusals(lender2, 200 ether),
                abi.encodeWithSelector(
                    LenderAdvanceFacet.AdvancePairNotEligible.selector, mockERC20, mockCollateralERC20
                )
            )
        );
        vm.expectRevert(
            abi.encodeWithSelector(LenderAdvanceFacet.AdvancePairNotEligible.selector, mockERC20, mockCollateralERC20)
        );
        _take(200 ether);
    }

    function test_refusal_needsInterestByTime() public {
        _open();
        LibVaipakam.Loan memory l = _loan(loanId);
        l.useFullTermInterest = true;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        bytes memory want = abi.encodeWithSelector(LenderAdvanceFacet.AdvanceNeedsInterestByTime.selector, loanId);
        assertTrue(_hasReason(_refusals(lender2, 200 ether), want));
        vm.expectRevert(want);
        _take(200 ether);
    }

    function test_refusal_loanPastDue() public {
        _open();
        LibVaipakam.Loan memory l = _loan(loanId);
        vm.warp(l.startTime + uint256(l.durationDays) * 1 days);
        SaleExitVerdictFacet.SaleRefusal[] memory rs = _refusals(lender2, 200 ether);
        assertTrue(_hasSelector(rs, LenderAdvanceFacet.AdvanceLoanPastDue.selector));
        vm.expectPartialRevert(LenderAdvanceFacet.AdvanceLoanPastDue.selector);
        _take(200 ether);
    }

    /// @notice No advance is given while the guard's record that a price source
    ///         of the loan is silent stands, for the collateral and for the
    ///         lending asset, ended or not. Once the record is gone it is.
    function test_refusal_priceSourceSilent() public {
        _open();
        address guard = LibTestPriceGuard.guardOf(address(diamond));
        address[2] memory assets = [mockCollateralERC20, mockERC20];
        IPriceSilence.SilenceRecord memory rec;
        rec.recordedAt = uint64(vm.getBlockTimestamp() - 1 days);
        for (uint256 i; i < 4; ++i) {
            address asset = assets[i % 2];
            rec.ended = i > 1;
            bytes memory read = abi.encodeWithSelector(IPriceSilence.silenceRecord.selector, asset);
            vm.mockCall(guard, read, abi.encode(rec));
            bytes memory want = abi.encodeWithSelector(
                LenderAdvanceFacet.AdvancePriceSourceSilent.selector, loanId, asset, rec.recordedAt
            );
            assertTrue(_hasReason(_refusals(lender2, 200 ether), want), "the preview states it");
            vm.expectRevert(want);
            _take(200 ether);
            IPriceSilence.SilenceRecord memory none;
            vm.mockCall(guard, read, abi.encode(none));
        }
        assertEq(_refusals(lender2, 200 ether).length, 0, "open again");
        _take(200 ether);
    }

    function test_refusal_heldUnclaimed() public {
        _open();
        TestMutatorFacet(address(diamond)).setHeldForLenderRaw(loanId, 5 ether);
        bytes memory want =
            abi.encodeWithSelector(LenderAdvanceFacet.AdvanceHeldUnclaimed.selector, loanId, uint256(5 ether));
        assertTrue(_hasReason(_refusals(lender2, 200 ether), want));
        vm.expectRevert(want);
        _take(200 ether);
    }

    function test_refusal_sellerClaimOpen() public {
        _open();
        _harness();
        LenderSideHarnessFacet(address(diamond)).harnessSellerClaim(loanId, makeAddr("seller"), 1 ether);
        bytes memory want =
            abi.encodeWithSelector(LenderAdvanceFacet.AdvanceSellerClaimOpen.selector, loanId, uint256(1));
        assertTrue(_hasReason(_refusals(lender2, 200 ether), want));
        vm.expectRevert(want);
        _take(200 ether);
    }

    function test_refusal_needsFirmDueDate() public {
        _open();
        _ruleHarness();
        AdvanceRuleHarnessFacet(address(diamond)).harnessAutoExtendLender(loanId, true);
        bytes memory want = abi.encodeWithSelector(LenderAdvanceFacet.AdvanceNeedsFirmDueDate.selector, loanId);
        assertTrue(_hasReason(_refusals(lender2, 200 ether), want));
        vm.expectRevert(want);
        _take(200 ether);
    }

    /// @dev A slot that never consented, and the holder's own slot (the
    ///      same party, and no consent either).
    function test_refusal_slotNoConsentAndSameParty() public {
        _open();
        address stranger = makeAddr("noConsentSlot");
        assertTrue(
            _hasReason(
                _refusals(stranger, 200 ether),
                abi.encodeWithSelector(LenderAdvanceFacet.AdvanceSlotNoConsent.selector, stranger, uint8(0))
            )
        );
        SaleExitVerdictFacet.SaleRefusal[] memory own = _refusals(lender, 200 ether);
        assertTrue(_hasReason(own, abi.encodeWithSelector(LenderAdvanceFacet.AdvanceSameParty.selector, lender)));
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LenderAdvanceFacet.AdvanceSlotNoConsent.selector, stranger, uint8(0)));
        LenderAdvanceFacet(address(diamond)).takeAdvance(
            tokenId, stranger, 0, 200 ether, ADVANCE_RATE, 0, uint64(vm.getBlockTimestamp() + 1 hours)
        );
    }

    function test_refusal_pastLendUntil() public {
        _open();
        _ruleHarness();
        uint64 until = uint64(vm.getBlockTimestamp() + 1 days);
        AdvanceRuleHarnessFacet(address(diamond)).harnessSlotLendUntil(lender2, mockERC20, mockCollateralERC20, 0, until);
        SaleExitVerdictFacet.SaleRefusal[] memory rs = _refusals(lender2, 200 ether);
        assertTrue(_hasSelector(rs, LenderAdvanceFacet.AdvancePastLendUntil.selector));
        vm.expectPartialRevert(LenderAdvanceFacet.AdvancePastLendUntil.selector);
        _take(200 ether);
    }

    // ─── #4530 The slot's own terms ──────────────────────────────────────

    uint32 internal constant LONG = 365;

    /// @dev Set the funding slot's own terms: interest by time, longest term
    ///      in days, LTV limit.
    function _slotTerms(bool byTime, uint32 longestDays, uint16 maxLtvBps) internal {
        AdvanceRuleHarnessFacet(address(diamond)).harnessSlotTerms(
            lender2, mockERC20, mockCollateralERC20, 0, byTime, longestDays, maxLtvBps
        );
    }

    /// @dev One basis point under the loan's LTV is refused by name, on the
    ///      preview and on the advance; at the LTV the advance opens.
    function test_slotLtvLimit_refusedAbove_opensAt() public {
        _open();
        _ruleHarness();
        uint256 ltv = RiskFacet(address(diamond)).calculateLTV(loanId);
        _slotTerms(true, LONG, uint16(ltv - 1));
        bytes memory want = abi.encodeWithSelector(LenderAdvanceFacet.AdvanceLtvAboveSlot.selector, ltv, ltv - 1);
        assertTrue(_hasReason(_refusals(lender2, 200 ether), want), "preview names it");
        vm.expectRevert(want);
        _take(200 ether);

        _slotTerms(true, LONG, uint16(ltv));
        assertEq(_refusals(lender2, 200 ether).length, 0);
        assertGt(_take(200 ether), 0);
    }

    /// @dev A due date later than the slot's longest term from now is refused.
    function test_slotLongestTerm_refusedPast() public {
        _open();
        _ruleHarness();
        _slotTerms(true, 1, MAX_INIT_LTV_BPS);
        (,, uint256 maturity,) = LoanClockFacet(address(diamond)).getLoanDeadlines(loanId);
        bytes memory want = abi.encodeWithSelector(
            LenderAdvanceFacet.AdvanceTermPastSlot.selector, maturity, vm.getBlockTimestamp() + 1 days
        );
        assertTrue(_hasReason(_refusals(lender2, 200 ether), want));
        vm.expectRevert(want);
        _take(200 ether);
    }

    /// @dev A slot that lends for full-term interest only funds no advance.
    function test_slotFullTermOnly_refused() public {
        _open();
        _ruleHarness();
        _slotTerms(false, LONG, MAX_INIT_LTV_BPS);
        bytes memory want = abi.encodeWithSelector(LibIntentFill.LenderIntentFullTermRequired.selector);
        assertTrue(_hasReason(_refusals(lender2, 200 ether), want));
        vm.expectRevert(want);
        _take(200 ether);
    }

    /// @dev Two of the slot's limits fail at once: the preview lists both, and
    ///      the advance reverts with the first one the preview lists.
    function test_twoLimitsFail_sameOrderOnBoth() public {
        _open();
        _ruleHarness();
        _slotTerms(true, 1, 1);
        SaleExitVerdictFacet.SaleRefusal[] memory rs = _refusals(lender2, 200 ether);
        assertEq(rs.length, 2);
        assertEq(bytes4(rs[0].reason), LenderAdvanceFacet.AdvanceTermPastSlot.selector);
        assertEq(bytes4(rs[1].reason), LenderAdvanceFacet.AdvanceLtvAboveSlot.selector);
        vm.expectRevert(rs[0].reason);
        _take(200 ether);
    }

    /// @dev No advance opens while an earlier payment still waits for the
    ///      position's holder in its payer's vault.
    function test_paymentStillWaiting_refused() public {
        _open();
        _ruleHarness();
        AdvanceRuleHarnessFacet(address(diamond)).harnessHeldWaiting(loanId, 1);
        bytes memory want = abi.encodeWithSelector(IVaipakamErrors.HeldLenderLegsParked.selector, loanId, 1);
        assertTrue(_hasReason(_refusals(lender2, 200 ether), want));
        vm.expectRevert(want);
        _take(200 ether);
    }

    /// @dev The advance states since when the lent money had waited: the same
    ///      figure the slot's own read gives.
    function test_advanceStatesHowLongTheMoneyWaited() public {
        _open();
        uint64 since = LendingBalanceFacet(address(diamond)).getSlotWaitingSince(
            lender2, mockERC20, mockCollateralERC20, 0
        );
        assertGt(since, 0);
        vm.recordLogs();
        _take(200 ether);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool found;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != LenderAdvanceFacet.AdvanceTaken.selector) continue;
            (,,,,,, uint64 waitingSince) =
                abi.decode(logs[i].data, (uint8, address, uint256, uint256, uint256, uint256, uint64));
            assertEq(waitingSince, since);
            found = true;
        }
        assertTrue(found, "AdvanceTaken");
    }

    function test_refusal_rateOutOfRange() public {
        _open();
        _ruleHarness();
        uint256 rate = uint256(type(uint16).max) + 1;
        AdvanceRuleHarnessFacet(address(diamond)).harnessSlotMinRate(lender2, mockERC20, mockCollateralERC20, 0, rate);
        assertTrue(
            _hasReason(
                _refusals(lender2, 200 ether),
                abi.encodeWithSelector(LenderAdvanceFacet.AdvanceRateOutOfRange.selector, rate)
            )
        );
    }

    function test_refusal_belowSlotMinimum() public {
        _open();
        bytes memory want =
            abi.encodeWithSelector(LenderAdvanceFacet.AdvanceBelowSlotMinimum.selector, uint256(1 ether), MIN_FILL);
        assertTrue(_hasReason(_refusals(lender2, 1 ether), want));
        vm.expectRevert(want);
        _take(1 ether);
    }

    /// @dev More than the slot may lend and more than its capital: both
    ///      refusals are collected by the preview.
    function test_refusal_exposureExceededAndCapitalShort() public {
        _open();
        uint256 amount = PRINCIPAL + 1 ether;
        SaleExitVerdictFacet.SaleRefusal[] memory rs = _refusals(lender2, amount);
        assertTrue(
            _hasReason(
                rs,
                abi.encodeWithSelector(
                    LenderAdvanceFacet.AdvanceExposureExceeded.selector, uint256(0), amount, PRINCIPAL
                )
            ),
            "exposure"
        );
        assertTrue(
            _hasReason(rs, abi.encodeWithSelector(LenderAdvanceFacet.AdvanceCapitalShort.selector, PRINCIPAL, amount)),
            "capital"
        );
    }

    function test_refusal_receivedBelowLeast() public {
        _open();
        uint256 amount = 200 ether;
        LenderAdvanceFacet.AdvancePreview memory p =
            LenderAdvanceRuleFacet(address(diamond)).previewAdvance(tokenId, lender, lender2, 0, amount);
        assertGt(p.fee, 0, "a fee is taken");
        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(LenderAdvanceFacet.AdvanceReceivedBelowLeast.selector, p.received, amount)
        );
        LenderAdvanceFacet(address(diamond)).takeAdvance(
            tokenId, lender2, 0, amount, ADVANCE_RATE, amount, uint64(vm.getBlockTimestamp() + 1 hours)
        );
    }

    function test_refusal_slotSettings() public {
        _open();
        vm.prank(lender2);
        vm.expectRevert(abi.encodeWithSelector(LenderAdvanceFacet.AdvanceShareOutOfRange.selector, uint16(8501)));
        LenderAdvanceFacet(address(diamond)).setAdvanceSlot(mockERC20, mockCollateralERC20, 0, true, 8501);
        vm.prank(makeAddr("noSlot"));
        vm.expectRevert(LenderAdvanceFacet.AdvanceSlotInactive.selector);
        LenderAdvanceFacet(address(diamond)).setAdvanceSlot(mockERC20, mockCollateralERC20, 0, true, 0);
    }

    function test_events_switchSlotAndTake() public {
        vm.expectEmit(false, false, false, true, address(diamond));
        emit LenderAdvanceFacet.AdvancesEnabledSet(true);
        vm.prank(owner);
        LenderAdvanceFacet(address(diamond)).setAdvancesEnabled(true);

        _open();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LenderAdvanceFacet.AdvanceSlotSet(lender2, mockERC20, mockCollateralERC20, 0, true, 5000);
        vm.prank(lender2);
        LenderAdvanceFacet(address(diamond)).setAdvanceSlot(mockERC20, mockCollateralERC20, 0, true, 5000);
        _age();
        _age();

        uint256 amount = 200 ether;
        LenderAdvanceFacet.AdvancePreview memory p =
            LenderAdvanceRuleFacet(address(diamond)).previewAdvance(tokenId, lender, lender2, 0, amount);
        assertEq(p.refusals.length, 0, "open");
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LenderAdvanceFacet.AdvanceTaken(
            loanId, lender, lender2, 0, mockERC20, amount, p.rateBps, p.fee, p.received,
            LendingBalanceFacet(address(diamond)).getSlotWaitingSince(lender2, mockERC20, mockCollateralERC20, 0)
        );
        _take(amount);
    }

    function test_lenderSide_refusals() public {
        _open();
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LenderSideFacet.AdvanceNotOpen.selector, loanId));
        LenderSideFacet(address(diamond)).repayAdvance(loanId, 1 ether);

        _take(500 ether);
        vm.expectRevert(abi.encodeWithSelector(LenderSideFacet.NothingSetAside.selector, loanId));
        LenderSideFacet(address(diamond)).payAdvance(loanId);

        vm.warp(vm.getBlockTimestamp() + 10 days);
        // The holder's vault holds what the advance paid, less its fee, and
        // the advance now owes more than that.
        vm.prank(lender);
        vm.expectPartialRevert(LenderSideFacet.AdvanceRepayShort.selector);
        LenderSideFacet(address(diamond)).repayAdvance(loanId, type(uint256).max);
    }

    function test_lenderSide_repayAndPayOutEvents() public {
        _open();
        _take(300 ether);
        vm.warp(vm.getBlockTimestamp() + 10 days);
        vm.recordLogs();
        vm.prank(lender);
        LenderSideFacet(address(diamond)).repayAdvance(loanId, 10 ether);
        assertEq(_count(vm.getRecordedLogs(), LenderSideFacet.AdvanceRepaidByHolder.selector), 1, "repaid by holder");

        vm.recordLogs();
        vm.prank(taker);
        RepayFacet(address(diamond)).repayLoan(loanId);
        assertGt(
            _count(vm.getRecordedLogs(), LenderSideFacet.AdvancePaidFromPosition.selector), 0, "paid from position"
        );

        vm.recordLogs();
        vm.prank(makeAddr("anyone"));
        LenderSideFacet(address(diamond)).payAdvance(loanId);
        assertEq(_count(vm.getRecordedLogs(), LenderSideFacet.AdvancePaidOut.selector), 1, "paid out");
    }

    function test_lenderSide_inKindSplitEvent() public {
        _open();
        _take(300 ether);
        _fallback(2, 1, 2000 ether);
        vm.recordLogs();
        LenderSideHarnessFacet(address(diamond)).harnessSettleInKind(loanId, 2000 ether);
        assertGt(_count(vm.getRecordedLogs(), LenderSideFacet.AdvanceInKindSplit.selector), 0, "split stated");
    }

    function test_payAuth_refusesBeyondAuthorization() public {
        AdvancePayAuthProbe probe = new AdvancePayAuthProbe();
        vm.expectRevert(
            abi.encodeWithSelector(
                LibAdvancePayAuth.AdvancePayoutNotAuthorized.selector,
                uint256(7),
                LibAdvancePayAuth.TO_HOLDER,
                uint256(1),
                uint256(0)
            )
        );
        probe.consumeWithout(7, LibAdvancePayAuth.TO_HOLDER, 1);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibAdvancePayAuth.AdvancePayoutNotAuthorized.selector,
                uint256(7),
                LibAdvancePayAuth.REPAYMENT,
                uint256(11),
                uint256(10)
            )
        );
        probe.consumeAfter(7, LibAdvancePayAuth.REPAYMENT, 10, 11);
    }

    // ─── #4405 r1: a parked open-loan payment and the loan's end ─────────

    /// @dev The lender's vault refuses `taker`'s payments while it is on:
    ///      an open-loan payment then parks in the taker's vault (#3396).
    function _refuseTakerPayments() internal {
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(VaultFactoryFacet.vaultDepositERC20From.selector, taker, lender),
            "refused"
        );
    }

    /// @dev Lets the lender's vault take payments again (and restores the
    ///      health read `_open` stubs).
    function _acceptTakerPayments() internal {
        vm.clearMockedCalls();
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector), abi.encode(MAX_INIT_LTV_BPS)
        );
    }

    function _fundTaker(uint256 amount) internal {
        ERC20Mock(mockERC20).mint(taker, amount);
        vm.prank(taker);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
    }

    /// @dev A part repayment of `amount` the lender's vault refuses: it waits
    ///      in the payer's. Payments go through again afterwards.
    function _partWaits(uint256 amount) internal returns (uint256 waiting) {
        _harness();
        LenderSideHarnessFacet(address(diamond)).harnessAllowPartial(loanId);
        _fundTaker(2000 ether);
        _refuseTakerPayments();
        vm.prank(taker);
        RepayFacet(address(diamond)).repayPartial(loanId, amount);
        (LibVaipakam.ParkedLeg memory leg, uint256 open) =
            SettlementLegFacet(address(diamond)).getParkedHeldLeg(loanId, taker);
        assertEq(open, 1, "the part repayment waits");
        waiting = leg.amount;
        assertGt(waiting, 0, "with its amount");
        _acceptTakerPayments();
    }

    function _releaseHeld() internal {
        vm.prank(makeAddr("anyone"));
        SettlementLegFacet(address(diamond)).releaseParkedHeldLeg(loanId, taker);
    }

    function _held() internal view returns (uint256 amount) {
        (, amount,,) = ClaimViewFacet(address(diamond)).getHeldForLender(loanId);
    }

    /// @dev What an advance has been set aside altogether, in the lending
    ///      asset, wherever it sits.
    function _allAside(LibVaipakam.Advance memory a) internal pure returns (uint256) {
        return a.setAside + a.heldElsewhere;
    }

    /// @dev A part repayment waits while an advance is open, and the borrower
    ///      repays the rest. The loan has ended, so the advance closes at once
    ///      with what the final payment left unpaid stated as short, and the
    ///      holder's claim is open; the waiting payment pays that shortfall
    ///      first when it arrives, and only the rest is the holder's. The
    ///      totals are those of both payments arriving together.
    function test_waitingPaymentPaysTheStatedShortfallFirst() public {
        _open();
        uint256 amount = 300 ether;
        _take(amount);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        uint256 waiting = _partWaits(800 ether);
        (LibVaipakam.Advance memory a, uint256 interest) = _advance();
        assertEq(a.setAside, 0, "nothing reached the advance yet");
        uint256 owed = a.principalOwed + interest;

        vm.prank(taker);
        RepayFacet(address(diamond)).repayLoan(loanId);
        (a,) = _advance();
        assertFalse(a.open, "the loan has ended, and the advance with it");
        uint256 atEnd = a.setAside;
        assertGt(atEnd, 0, "the final payment paid the advance first");
        assertGt(a.shortfall, 0, "it did not cover it");
        assertEq(atEnd + a.shortfall, owed, "and the rest is stated");
        assertEq(a.shortfallInterest, 0, "interest was paid first");

        // Nothing in the claim is the holder's yet, and a payment waits.
        vm.expectRevert(abi.encodeWithSelector(ClaimPartsFacet.ClaimPartsRefused.selector, loanId, mockERC20));
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        // Time costs the advance nothing more once the loan has ended.
        vm.warp(vm.getBlockTimestamp() + 40 days);
        uint256 short = a.shortfall;
        vm.expectEmit(true, true, false, true, address(diamond));
        emit LenderSideFacet.AdvancePaidFromPosition(loanId, mockERC20, 0, short, 0, 0);
        _releaseHeld();
        (a,) = _advance();
        assertEq(a.shortfall, 0, "covered");
        assertEq(_held(), waiting - short, "only the rest is the holder's");

        uint256 before = _vaultBal(lender, mockERC20);
        uint256 slotBefore = _vaultBal(lender2, mockERC20);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertGt(_vaultBal(lender2, mockERC20) - slotBefore, short, "the slot owner has it, less the cut");
        assertEq(before - _vaultBal(lender, mockERC20), owed, "what was set aside, and nothing of the holder's");
        // The lender side is done: the borrower's own claim closes the loan.
        vm.prank(_loan(loanId).borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Settled), "nothing waits any more");
    }

    /// @dev The advance closed without covering its interest: the waiting
    ///      payment pays the interest first, and the treasury's cut of that
    ///      interest is taken as if it had been paid in time.
    function test_waitingPaymentPaysShortInterestFirst() public {
        _open();
        _take(300 ether);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        uint256 waiting = _partWaits(800 ether);
        (LibVaipakam.Advance memory a, uint256 interest) = _advance();
        uint256 principal = a.principalOwed;
        LenderSideHarnessFacet(address(diamond)).harnessDefaulted(loanId);
        LenderSideHarnessFacet(address(diamond)).harnessRowInKind(loanId, mockERC20, 0);
        LenderSideHarnessFacet(address(diamond)).harnessSetFinalAmount(loanId, 0);
        (a,) = _advance();
        assertFalse(a.open);
        assertEq(a.shortfall, principal + interest);
        assertEq(a.shortfallInterest, interest);

        vm.expectEmit(true, true, false, true, address(diamond));
        emit LenderSideFacet.AdvancePaidFromPosition(loanId, mockERC20, interest, principal, 0, 0);
        _releaseHeld();
        (a,) = _advance();
        assertEq(a.shortfall, 0);
        assertEq(a.shortfallInterest, 0);
        assertEq(a.interestPaid, interest);
        assertEq(a.setAsideInterest, interest, "the part the treasury's cut is taken on");
        assertEq(_held(), waiting - principal - interest);
    }

    /// @dev The loan ends in kind at a recorded rate with a payment waiting:
    ///      the collateral covers what it is worth, the event states the rest
    ///      as short, and the waiting payment covers exactly that.
    function test_inKindEndWithAPaymentWaiting() public {
        _open();
        _take(300 ether);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        uint256 waiting = _partWaits(800 ether);
        (LibVaipakam.Advance memory a, uint256 interest) = _advance();
        uint256 owed = a.principalOwed + interest;
        _fallback(2, 1, 100 ether);
        LenderSideHarnessFacet(address(diamond)).harnessDefaulted(loanId);
        uint256 kept = LenderSideHarnessFacet(address(diamond)).harnessSettleInKind(loanId, 100 ether);
        (a,) = _advance();
        assertEq(kept, 0, "the collateral pays the advance first");
        assertEq(a.inKindSetAside, 100 ether);
        assertFalse(a.open);
        assertEq(a.shortfall, owed - 50 ether, "100 of collateral at 2 per 1 covers 50");

        _closeSnapshot();
        _releaseHeld();
        (a,) = _advance();
        assertEq(a.shortfall, 0, "the waiting payment covers the rest");
        assertEq(_allAside(a), owed - 50 ether);
        assertEq(_held(), waiting - (owed - 50 ether), "and the holder has what is left");
    }

    /// @dev The same with no price recorded: the whole slice settles the
    ///      advance, so the waiting payment is the holder's whole.
    function test_inKindEndWithoutAPrice_waitingPaymentIsTheHolders() public {
        _open();
        _take(300 ether);
        uint256 waiting = _partWaits(800 ether);
        _fallback(0, 0, 100 ether);
        LenderSideHarnessFacet(address(diamond)).harnessDefaulted(loanId);
        LenderSideHarnessFacet(address(diamond)).harnessSettleInKind(loanId, 100 ether);
        _closeSnapshot();
        _releaseHeld();
        (LibVaipakam.Advance memory a,) = _advance();
        assertEq(a.inKindSetAside, 100 ether);
        assertEq(_allAside(a), 0, "nothing more is owed to it");
        assertEq(_held(), waiting);
    }

    /// @dev A loan still in the fallback has not ended: its claim row is only
    ///      recorded, the advance stays open, and a payment that arrives
    ///      meanwhile pays it as on any open loan, with nothing stated short.
    function test_curedFallbackLeavesTheAdvanceOpen() public {
        _open();
        _take(300 ether);
        uint256 waiting = _partWaits(100 ether);
        _fallback(2, 1, 2000 ether);
        LenderSideHarnessFacet(address(diamond)).harnessFallbackPending(loanId);
        LenderSideHarnessFacet(address(diamond)).harnessSetFinalAmount(loanId, 1900 ether);
        (LibVaipakam.Advance memory a, uint256 interest) = _advance();
        uint256 owed = a.principalOwed + interest;
        assertTrue(a.open, "not ended");
        _releaseHeld();
        (a, interest) = _advance();
        assertTrue(a.open, "part paid, still open");
        assertEq(a.principalOwed + interest, owed - waiting, "all of it paid the advance");
        assertEq(a.shortfall, 0, "nothing written off");
        assertEq(a.inKindSetAside, 0, "nothing split");
    }

    /// @dev The final payment itself waits. The advance closes at the loan's
    ///      end with all of it stated short, and the payment covers it when
    ///      it comes; a slot owner flagged meanwhile is paid only once clear.
    function test_finalPaymentWaits_advanceClosesAndIsPaidOnArrival() public {
        _open();
        _take(300 ether);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        _harness();
        _fundTaker(2000 ether);
        (LibVaipakam.Advance memory a, uint256 interest) = _advance();
        uint256 owed = a.principalOwed + interest;
        _refuseTakerPayments();
        vm.prank(taker);
        RepayFacet(address(diamond)).repayLoan(loanId);
        _acceptTakerPayments();
        assertGt(SettlementLegFacet(address(diamond)).getParkedLenderLeg(loanId).amount, 0, "it waits");
        (a,) = _advance();
        assertFalse(a.open, "the loan has ended");
        assertEq(a.shortfall, owed, "all of it short until the payment comes");
        assertEq(a.setAside, 0);

        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(lender2, true);
        vm.warp(vm.getBlockTimestamp() + 10 days);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        (a,) = _advance();
        assertEq(a.shortfall, 0, "covered on arrival, with no interest after the end");
        assertEq(_allAside(a), owed, "kept for the flagged slot owner");
        vm.expectRevert(abi.encodeWithSelector(LibAdvance.AdvancePayeeFlagged.selector, loanId, lender2));
        LenderSideFacet(address(diamond)).payAdvance(loanId);
        m.setFlagged(lender2, false);
        LenderSideFacet(address(diamond)).payAdvance(loanId);
        (a,) = _advance();
        assertEq(_allAside(a), 0, "paid once clear");
    }

    /// @dev Codex #4405 r1 (2): an interest payment parks, then a seller
    ///      claim opens (a sale recorded after the park turns the parked
    ///      interest into the seller's), and the payment is released. The
    ///      seller is paid first out of what arrived; the holder's held store
    ///      books only the rest, so the interest is never assigned twice.
    function test_releasedInterestPaysTheSellerClaimFirst() public {
        _open();
        _harness();
        LenderSideHarnessFacet(address(diamond)).harnessAllowPartial(loanId);
        _fundTaker(100 ether);
        vm.warp(vm.getBlockTimestamp() + 20 days);

        _refuseTakerPayments();
        vm.prank(taker);
        RepayFacet(address(diamond)).repayPartial(loanId, 10 ether);
        (LibVaipakam.ParkedLeg memory leg,) = SettlementLegFacet(address(diamond)).getParkedHeldLeg(loanId, taker);
        assertGt(leg.interestGross, 0, "the parked payment carries interest");
        assertGt(leg.interestNet, 0, "net of the yield fee");

        address seller = makeAddr("seller");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(seller); // a payment never creates it
        uint256 owed = leg.interestGross / 2;
        LenderSideHarnessFacet(address(diamond)).harnessSellerClaim(loanId, seller, owed);

        _acceptTakerPayments();
        (, uint256 heldBefore,,) = ClaimViewFacet(address(diamond)).getHeldForLender(loanId);
        uint256 arrived = SettlementLegFacet(address(diamond)).releaseParkedHeldLeg(loanId, taker);
        assertEq(arrived, leg.amount, "the whole record arrived");

        uint256 toSeller = _vaultBal(seller, mockERC20);
        assertGt(toSeller, 0, "the seller is paid first");
        assertLe(toSeller, owed, "never more than the seller is owed");
        (,,, LibVaipakam.SellerInterestClaim[] memory open,,) = SellerClaimFacet(address(diamond)).getInterestLedger(loanId);
        assertEq(open.length, 0, "the claim is paid off");
        (, uint256 heldAfter,,) = ClaimViewFacet(address(diamond)).getHeldForLender(loanId);
        assertEq(heldAfter - heldBefore, arrived - toSeller, "the holder's store books only the rest");
    }
}
