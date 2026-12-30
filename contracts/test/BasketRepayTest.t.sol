// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {BasketLiveLoanBase} from "./helpers/BasketLiveLoanBase.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../src/libraries/LibLoanCollateral.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {PrecloseFacet} from "../src/facets/PrecloseFacet.sol";
import {VaultRepayFacet} from "../src/facets/VaultRepayFacet.sol";
import {VaultAssetRepayFacet} from "../src/facets/VaultAssetRepayFacet.sol";
import {BorrowingFacet} from "../src/facets/BorrowingFacet.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {EncumbranceMutateFacet} from "../src/facets/EncumbranceMutateFacet.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {BasketInKindFacet} from "../src/facets/BasketInKindFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {PositionWorthFacet} from "../src/facets/PositionWorthFacet.sol";
import {VaipakamNFTMetadataFacet} from "../src/facets/VaipakamNFTMetadataFacet.sol";
import {AutoLifecycleFacet} from "../src/facets/AutoLifecycleFacet.sol";
import {AutoLifecycleSettingsFacet} from "../src/facets/AutoLifecycleSettingsFacet.sol";
import {LenderCashOutFacet} from "../src/facets/LenderCashOutFacet.sol";
import {RepayPeriodicFacet} from "../src/facets/RepayPeriodicFacet.sol";
import {NumeraireValueFacet} from "../src/facets/NumeraireValueFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {IBasketHealth} from "../src/interfaces/IBasketHealth.sol";
import {IBasketSaleEvents} from "../src/interfaces/IBasketSaleEvents.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title BasketRepayTest
/// @notice #4537 — repaying a basket loan in the lending asset, against the
///         real basket lien: in full (wallet, own vault, payment reserve on
///         the due date), in part (wallet, own vault) and by preclose. A
///         repayment that ends the loan returns every leg in kind to the
///         borrower position holder's vault, free to use; a part repayment
///         leaves every leg as it was.
contract BasketRepayTest is BasketLiveLoanBase {
    uint8 internal constant PAYMENT = 0;

    /// @dev The loan ended by repayment and both legs are `to`'s to use.
    function _assertClosedAndReturned(address to, uint256 a0, uint256 b0) internal view {
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Repaid), "repaid");
        assertEq(_own(to, tokA) - a0, PLEDGED_A, "leg A free in the holder's vault");
        assertEq(_own(to, tokB) - b0, PLEDGED_B, "leg B free in the holder's vault");
        assertEq(_legs()[0].amount, 0, "leg A record empty");
        assertEq(_legs()[1].amount, 0, "leg B record empty");
    }

    function _expectReturned(address to) internal {
        vm.expectEmit(true, true, true, true, address(diamond));
        emit IBasketSaleEvents.BasketLegReturned(LOAN, tokA, PLEDGED_A, PLEDGED_A, to);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit IBasketSaleEvents.BasketLegReturned(LOAN, tokB, PLEDGED_B, PLEDGED_B, to);
    }

    // ─── In full ──────────────────────────────────────────────────────────

    /// @notice Paid from the wallet: the lender is owed the whole due, every
    ///         leg is returned and stated, and the lender's claim settles the
    ///         loan with nothing left for the borrower side to claim.
    function test_full_fromWallet_returnsEveryLeg() public {
        _later(30 days);
        uint256 due = _due();
        _walletMoney(borrower, due);
        uint256 w0 = IERC20(mockERC20).balanceOf(borrower);
        uint256 a0 = _own(borrower, tokA);
        uint256 b0 = _own(borrower, tokB);

        _expectReturned(borrower);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(LOAN);

        _assertClosedAndReturned(borrower, a0, b0);
        assertEq(w0 - IERC20(mockERC20).balanceOf(borrower), due, "the wallet paid exactly the due");

        uint256 l0 = _own(lender, mockERC20);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN);
        assertGt(_own(lender, mockERC20) - l0, 1000 ether, "the lender claims principal and interest");
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Settled), "nothing left on the borrower side");
    }

    /// @notice Paid from the payer's own vault balance, same outcome.
    function test_full_fromVault_returnsEveryLeg() public {
        _later(30 days);
        _vaultMoney(borrower, _due());
        uint256 a0 = _own(borrower, tokA);
        uint256 b0 = _own(borrower, tokB);
        vm.prank(borrower);
        VaultRepayFacet(address(diamond)).repayLoanFromVault(LOAN);
        _assertClosedAndReturned(borrower, a0, b0);
    }

    /// @dev A borrowing opened on the loan with `fund` in its payment reserve
    ///      and the two payment instructions set as given.
    function _reserve(uint256 fund, bool payInterest, bool repayAtDue) internal returns (uint256 b) {
        vm.prank(borrower);
        b = BorrowingFacet(address(diamond)).openBorrowing(LOAN);
        _walletMoney(borrower, fund);
        vm.startPrank(borrower);
        LibTestOfferPost.fundBorrowingReserve(address(diamond), b, 0, PAYMENT, fund);
        StandingInstructionFacet(address(diamond)).setStandingInstructions(
            b, 0, StandingInstructionFacet.InstructionInput(0, 0, payInterest, repayAtDue, 0)
        );
        vm.stopPrank();
    }

    /// @notice Paid from the payment reserve on the due date.
    function test_full_fromPaymentReserve_onTheDueDate() public {
        uint256 b = _reserve(1100 ether, false, true);
        _later(90 days);
        uint256 a0 = _own(borrower, tokA);
        uint256 b0 = _own(borrower, tokB);
        vm.prank(makeAddr("basket-repay-runner"));
        StandingInstructionFacet(address(diamond)).runPayments(b);
        _assertClosedAndReturned(borrower, a0, b0);
    }

    /// @notice The period's interest paid from the payment reserve: the period
    ///         closes, no leg is touched and no principal moves.
    function test_interest_fromPaymentReserve() public {
        uint256 b = _reserve(50 ether, true, false);
        uint64 t0 = _loan().lastPeriodicInterestSettledAt;
        _later(30 days);
        (,,,,, uint256 shortfall,) = RepayPeriodicFacet(address(diamond)).previewPeriodicSettle(LOAN);
        assertGt(shortfall, 0, "a period's interest is due");
        vm.prank(makeAddr("basket-repay-runner"));
        StandingInstructionFacet(address(diamond)).runPayments(b);
        LibVaipakam.Loan memory l = _loan();
        assertEq(l.lastPeriodicInterestSettledAt, t0 + 30 days, "the period closed");
        assertEq(l.interestSettled, shortfall, "the interest counts as settled");
        assertEq(l.principal, 1000 ether, "no principal moved");
        assertEq(_legs()[0].amount, PLEDGED_A, "leg A untouched");
        assertEq(_legs()[1].amount, PLEDGED_B, "leg B untouched");
    }

    /// @notice Anyone may repay; the legs go to the borrower position's
    ///         holder, never to the payer.
    function test_full_byAnotherPayer_legsGoToThePositionHolder() public {
        address helper = makeAddr("basket-repay-helper");
        address holder = makeAddr("basket-repay-holder");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(holder);
        LibTestPositionNFT.move(address(diamond), _loan().borrowerTokenId, holder);
        _later(2 days);
        _walletMoney(helper, _due());
        uint256 a0 = _own(holder, tokA);
        uint256 b0 = _own(holder, tokB);
        vm.prank(helper);
        RepayFacet(address(diamond)).repayLoan(LOAN);
        _assertClosedAndReturned(holder, a0, b0);
        assertEq(IERC20(tokA).balanceOf(helper), 0, "nothing to the payer");
        assertEq(IERC20(tokB).balanceOf(helper), 0, "nothing to the payer");
    }

    /// @notice VLT-034 — the borrower position's holder has no vault yet: the
    ///         repayment completes, every leg waits under its lien, and the
    ///         holder's own claim opens the vault and releases them.
    function test_full_holderWithoutVault_legsHeld_thenClaimed() public {
        address helper = makeAddr("basket-repay-helper");
        address holder = makeAddr("basket-repay-holder");
        LibTestPositionNFT.move(address(diamond), _loan().borrowerTokenId, holder);
        _later(2 days);
        _walletMoney(helper, _due());
        vm.prank(helper);
        RepayFacet(address(diamond)).repayLoan(LOAN);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Repaid), "the repayment completed");
        assertEq(VaultFactoryFacet(address(diamond)).getUserVaultAddress(holder), address(0), "no vault was made for it");
        (, uint256[] memory held) = BasketInKindFacet(address(diamond)).getBasketRestHeld(LOAN);
        assertEq(held[0], PLEDGED_A, "leg A held");
        assertEq(held[1], PLEDGED_B, "leg B held");

        vm.prank(holder);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN);
        assertEq(_own(holder, tokA), PLEDGED_A, "leg A released");
        assertEq(_own(holder, tokB), PLEDGED_B, "leg B released");
    }

    /// @notice No leg is priced, so a leg whose price is gone never stops a
    ///         full or a part repayment.
    function test_repay_needsNoLegPrice() public {
        _later(10 days);
        _retireFeed(tokB);
        _walletMoney(borrower, 2_000 ether);
        vm.startPrank(borrower);
        RepayFacet(address(diamond)).repayPartial(LOAN, 200 ether);
        assertEq(_loan().principal, 800 ether, "part repaid");
        RepayFacet(address(diamond)).repayLoan(LOAN);
        vm.stopPrank();
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Repaid));
    }

    /// @notice A flagged position holder: the repayment completes, the legs
    ///         stay held under the lien, and the holder's claim releases them
    ///         once the flag clears.
    function test_full_flaggedHolder_legsHeld_claimAfterClear() public {
        _later(10 days);
        address helper = makeAddr("basket-repay-helper");
        _walletMoney(helper, _due());
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(borrower, true);
        uint256 a0 = _own(borrower, tokA);
        uint256 b0 = _own(borrower, tokB);

        vm.prank(helper);
        RepayFacet(address(diamond)).repayLoan(LOAN);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Repaid), "the repayment completed");
        (, uint256[] memory held) = BasketInKindFacet(address(diamond)).getBasketRestHeld(LOAN);
        assertEq(held[0], PLEDGED_A, "leg A held");
        assertEq(held[1], PLEDGED_B, "leg B held");
        assertEq(_own(borrower, tokA), a0, "nothing released");

        vm.prank(borrower);
        vm.expectRevert();
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN);

        m.setFlagged(borrower, false);
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN);
        assertEq(_own(borrower, tokA) - a0, PLEDGED_A, "leg A released");
        assertEq(_own(borrower, tokB) - b0, PLEDGED_B, "leg B released");
    }

    // ─── In part ──────────────────────────────────────────────────────────

    /// @notice A part repayment, from the wallet then from the vault: the
    ///         principal falls, health rises, every leg stays as it was.
    function test_part_walletThenVault_legsUntouched() public {
        _later(10 days);
        (uint256 hf0,,) = IBasketHealth(address(diamond)).basketHealthFactor(LOAN);
        _walletMoney(borrower, 400 ether);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(LOAN, 300 ether);
        assertEq(_loan().principal, 700 ether);
        (uint256 hf1,,) = IBasketHealth(address(diamond)).basketHealthFactor(LOAN);
        assertGt(hf1, hf0, "health rises");

        _vaultMoney(borrower, 300 ether);
        vm.prank(borrower);
        VaultRepayFacet(address(diamond)).repayPartialFromVault(LOAN, 200 ether);
        assertEq(_loan().principal, 500 ether);
        (uint256 hf2,,) = IBasketHealth(address(diamond)).basketHealthFactor(LOAN);
        assertGt(hf2, hf1, "health rises again");

        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Active));
        assertEq(_legs()[0].amount, PLEDGED_A, "leg A untouched");
        assertEq(_legs()[1].amount, PLEDGED_B, "leg B untouched");
    }

    // ─── Preclose ─────────────────────────────────────────────────────────

    /// @notice The holder's early close returns every leg.
    function test_preclose_returnsEveryLeg() public {
        _later(10 days);
        _walletMoney(borrower, 1_100 ether);
        uint256 a0 = _own(borrower, tokA);
        uint256 b0 = _own(borrower, tokB);
        _expectReturned(borrower);
        vm.prank(borrower);
        PrecloseFacet(address(diamond)).precloseDirect(LOAN);
        _assertClosedAndReturned(borrower, a0, b0);
    }

    // ─── Refusals and the report ──────────────────────────────────────────

    /// @notice Repaying by selling a vault asset stays refused on a basket,
    ///         by its own name, and the preview says the same.
    function test_repayWithVaultAsset_refused() public {
        address other = address(new ERC20Mock("Other", "OTH", 18));
        bytes memory why = abi.encodeWithSelector(
            LibLoanCollateral.BasketNotSupported.selector, VaultAssetRepayFacet.repayWithVaultAsset.selector
        );
        VaultAssetRepayFacet.SaleRepay memory r = VaultAssetRepayFacet.SaleRepay({
            loanId: LOAN,
            payAsset: other,
            sellAmount: 1 ether,
            minOut: 1,
            full: true,
            partialAmount: 0,
            acceptUnpriced: true,
            validUntil: uint64(vm.getBlockTimestamp() + 1 hours)
        });
        LibSwap.AdapterCall[] memory none = new LibSwap.AdapterCall[](0);
        vm.prank(borrower);
        vm.expectRevert(why);
        VaultAssetRepayFacet(address(diamond)).repayWithVaultAsset(r, none);
        assertEq(
            VaultAssetRepayFacet(address(diamond))
                .previewRepayWithVaultAsset(LOAN, borrower, other, 1 ether, 1, true, 0).refusal,
            why,
            "the preview agrees"
        );
    }

    /// @notice The collateral return is the Diamond's own step.
    function test_returnBorrowerCollateral_onlyTheDiamond() public {
        vm.expectRevert(EncumbranceMutateFacet.OnlyDiamondInternal.selector);
        EncumbranceMutateFacet(address(diamond)).returnBorrowerCollateral(LOAN);
    }

    /// @notice The build reports everything an open basket loan needs: the
    ///         seven steps, the reserve's payments, the public reads and the sale range
    ///         of a later asset (BasketSaleRangeTest).
    function test_routesCarried() public view {
        assertEq(BasketFacet(address(diamond)).basketRoutesCarried(), (1 << 10) - 1);
    }

    // ─── Settings a basket can never run ──────────────────────────────────

    /// @notice The extension limits of both sides and the lender's sale
    ///         instruction are refused where they are set.
    function test_settingsThatCannotRun_refused() public {
        uint64 end = uint64(vm.getBlockTimestamp() + 300 days);
        vm.prank(borrower);
        vm.expectRevert(_refused(AutoLifecycleSettingsFacet.setAutoExtendBorrowerCaps.selector));
        AutoLifecycleSettingsFacet(address(diamond)).setAutoExtendBorrowerCaps(0, LOAN, true, 0, 900, end, 0);
        vm.prank(lender);
        vm.expectRevert(_refused(AutoLifecycleSettingsFacet.setAutoExtendLenderCaps.selector));
        AutoLifecycleSettingsFacet(address(diamond)).setAutoExtendLenderCaps(LOAN, true, 0, 900, end);
        vm.prank(lender);
        vm.expectRevert(_refused(LenderCashOutFacet.setSaleInstruction.selector));
        LenderCashOutFacet(address(diamond)).setSaleInstruction(
            LOAN, LibVaipakam.SaleInstructionKind.FaceValue, 0, 0, uint64(vm.getBlockTimestamp() + 1 days)
        );
        // The extension itself, and its preview, give the same refusal.
        bytes memory why = _refused(AutoLifecycleFacet.extendLoanInPlace.selector);
        (,, bytes memory previewed) = AutoLifecycleFacet(address(diamond)).previewExtension(LOAN, borrower);
        assertEq(previewed, why, "the preview states it");
        vm.expectRevert(why);
        AutoLifecycleFacet(address(diamond)).extendLoanInPlace(LOAN);
        // Turning a limit off stays open.
        vm.prank(lender);
        AutoLifecycleSettingsFacet(address(diamond)).setAutoExtendLenderCaps(LOAN, false, 0, 0, 0);
    }

    function _refused(bytes4 entry) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(LibLoanCollateral.BasketNotSupported.selector, entry);
    }

    // ─── The reads ────────────────────────────────────────────────────────

    function _value(address asset, uint256 amount) internal view returns (uint256) {
        return NumeraireValueFacet(address(diamond)).getNumeraireValue(asset, amount, false);
    }

    // Eleven public reads failed while a basket loan was open; each has its
    // own test (the launch list's ninth bit stands for all of them).

    function _legsValue() internal view returns (uint256) {
        return _value(tokA, PLEDGED_A) + _value(tokB, PLEDGED_B);
    }

    /// @notice The network's total counts every leg, and no NFT.
    function test_reads_protocolTVL() public view {
        (, uint256 tvl, uint256 nfts,) = MetricsFacet(address(diamond)).getProtocolTVL();
        assertEq(tvl, _legsValue());
        assertEq(nfts, 0, "a basket is no NFT");
    }

    /// @notice The network's health counts every leg.
    function test_reads_protocolHealth() public view {
        (, uint256 coll,,,,) = MetricsFacet(address(diamond)).getProtocolHealth();
        assertEq(coll, _legsValue());
    }

    /// @notice The average loan-to-value states the basket's ratio.
    function test_reads_loanSummary() public view {
        (,, uint256 ltv,,) = MetricsFacet(address(diamond)).getLoanSummary();
        (,, uint256 debt) = IBasketHealth(address(diamond)).basketHealthFactor(LOAN);
        assertEq(ltv, (debt * 10_000) / _legsValue());
    }

    /// @notice The vault totals answer, and count no NFT for a basket.
    function test_reads_vaultStats() public view {
        (uint256 inVault,,,) = MetricsFacet(address(diamond)).getVaultStats();
        assertEq(inVault, 0, "no NFT held");
    }

    /// @notice The treasury figures answer.
    function test_reads_treasuryMetrics() public view {
        MetricsFacet(address(diamond)).getTreasuryMetrics();
    }

    /// @notice A wallet's summary counts every leg and the basket's health.
    function test_reads_userSummary() public view {
        (uint256 mine,, uint256 hf, uint256 n,,) = MetricsFacet(address(diamond)).getUserSummary(borrower);
        (uint256 want,,) = IBasketHealth(address(diamond)).basketHealthFactor(LOAN);
        assertEq(mine, _legsValue(), "the wallet's collateral");
        assertEq(hf, want, "the wallet's lowest health");
        assertEq(n, 1);
    }

    /// @notice A wallet's NFT list answers, with none for a basket.
    function test_reads_userNFTsInVault() public view {
        assertEq(MetricsFacet(address(diamond)).getUserNFTsInVault(borrower).length, 0);
    }

    /// @notice An asset with no market is listed once, as a leg.
    function test_reads_illiquidLegListed() public {
        mockOracleLiquidity(tokB, LibVaipakam.LiquidityStatus.Illiquid);
        address[] memory out = OracleFacet(address(diamond)).getIlliquidAssets();
        bool found;
        for (uint256 i; i < out.length; ++i) {
            found = found || out[i] == tokB;
        }
        assertTrue(found, "the leg is listed");
    }

    /// @notice The position's worth states each leg, its value and its tier,
    ///         and the whole basket's value and health.
    function test_reads_positionWorth_statesEachLeg() public {
        uint256 token = _loan().borrowerTokenId;
        PositionWorthFacet.PositionWorth memory w = PositionWorthFacet(address(diamond)).positionWorth(token);
        assertEq(uint8(w.collateralKind), uint8(LibVaipakam.CollateralKind.Basket));
        assertEq(w.collateralAsset, address(0), "no single asset is named");
        assertEq(w.collateralLegs.length, 2);
        assertEq(w.collateralLegs[0].asset, tokA);
        assertEq(w.collateralLegs[0].amount, PLEDGED_A);
        assertEq(w.collateralLegs[0].value, _value(tokA, PLEDGED_A));
        assertEq(w.collateralLegs[1].asset, tokB);
        assertTrue(w.valueKnown && w.riskKnown);
        assertEq(w.collateralValue, w.collateralLegs[0].value + w.collateralLegs[1].value);
        (uint256 hf,,) = IBasketHealth(address(diamond)).basketHealthFactor(LOAN);
        assertEq(w.healthFactor, hf);

        // One leg with no price: its value and the whole basket's are unknown.
        _later(1 days);
        _retireFeed(tokB);
        w = PositionWorthFacet(address(diamond)).positionWorth(token);
        assertTrue(w.collateralLegs[0].valueKnown, "leg A is known");
        assertFalse(w.collateralLegs[1].valueKnown, "leg B is not");
        assertFalse(w.valueKnown, "so the basket's value is not");
        assertFalse(w.riskKnown, "nor its health");
    }

    /// @notice The position's summary states each leg while the loan is open,
    ///         and still answers once it is repaid.
    function test_reads_positionSummary() public {
        uint256 token = _loan().borrowerTokenId;
        PositionWorthFacet.NFTPositionSummary memory v =
            PositionWorthFacet(address(diamond)).getNFTPositionSummary(token);
        assertEq(uint8(v.collateralKind), uint8(LibVaipakam.CollateralKind.Basket));
        assertEq(v.collateralAsset, address(0), "no single asset is named");
        assertEq(v.collateralLegs.length, 2);
        assertEq(v.collateralLegs[0].asset, tokA);
        assertEq(v.collateralLegs[0].amount, PLEDGED_A);
        assertEq(v.collateralLegs[1].asset, tokB);
        assertEq(v.collateralLegs[1].symbol, "BLB");
        assertEq(v.collateralLegs[1].decimals, 18);

        _repayWhole();
        v = PositionWorthFacet(address(diamond)).getNFTPositionSummary(token);
        assertEq(v.collateralLegs.length, 2, "the assets stay stated");
        assertEq(v.collateralLegs[0].amount, 0, "nothing is left on the loan");
    }

    /// @notice The position's picture and description render while the loan
    ///         is open and once it is repaid.
    function test_reads_tokenURI() public {
        uint256 token = _loan().borrowerTokenId;
        assertGt(bytes(VaipakamNFTMetadataFacet(address(diamond)).tokenURI(token)).length, 0);
        _repayWhole();
        assertGt(bytes(VaipakamNFTMetadataFacet(address(diamond)).tokenURI(token)).length, 0);
    }

    function _repayWhole() internal {
        _later(1 days);
        _walletMoney(borrower, _due());
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(LOAN);
    }
}
