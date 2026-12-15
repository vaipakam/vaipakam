// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {LegalFacet} from "../src/facets/LegalFacet.sol";
import {LibTerms} from "../src/libraries/LibTerms.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {AutoLifecycleFacet} from "../src/facets/AutoLifecycleFacet.sol";
import {AutoLifecycleSettingsFacet} from "../src/facets/AutoLifecycleSettingsFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {ProtectedAccountFacet} from "../src/facets/ProtectedAccountFacet.sol";
import {LibBorrowing} from "../src/libraries/LibBorrowing.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title ProtectedLoanAuthorityTest
 * @notice Protected account mode on a live loan:
 *         - once a replacement retires a holder, the old wallet loses its
 *           authority over the position (an in-place extension, the
 *           extension consent) and the controller takes it over, while the
 *           retired wallet's earlier consent stops counting;
 *         - a payment a borrower makes from their own wallet to a protected
 *           lender lands in the lender's vault, credited to its depository
 *           record, and never in the lender's wallet.
 */
contract ProtectedLoanAuthorityTest is SetupTest {
    uint256 internal constant PRINCIPAL = 1000 ether;
    uint256 internal constant COLLATERAL = 2000 ether;
    uint32 internal constant DELAY = 2 days;

    function setUp() public {
        setupHelper();
        AdminFacet(address(diamond)).setAutoExtendEnabled(true);
    }

    function _f() internal view returns (AutoLifecycleFacet) {
        return AutoLifecycleFacet(address(diamond));
    }

    /// @dev The consent and caps surface (#3410: AutoLifecycleSettingsFacet).
    function _s() internal view returns (AutoLifecycleSettingsFacet) {
        return AutoLifecycleSettingsFacet(address(diamond));
    }

    function _pa() internal view returns (ProtectedAccountFacet) {
        return ProtectedAccountFacet(address(diamond));
    }

    function _openLoan(bool partialRepay) internal returns (uint256 loanId) {
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOraclePrice(mockERC20, 1e8, 8);
        mockOracleLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOraclePrice(mockCollateralERC20, 1e8, 8);
        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        address borrowerVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
        vm.prank(lender);
        ERC20(mockERC20).approve(lenderVault, type(uint256).max);
        vm.prank(borrower);
        ERC20(mockCollateralERC20).approve(borrowerVault, type(uint256).max);
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: 500,
                collateralAsset: mockCollateralERC20,
                collateralAmount: COLLATERAL,
                durationDays: 30,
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
                interestRateBpsMax: 500,
                collateralAmountMax: COLLATERAL,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: false,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000
            }),
            type(uint64).max
        );
        loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);
    }

    /// @dev The holder hands its own account to `nominee` after the delay.
    function _retire(address holder, address nominee) internal {
        LibTestProtection.enable(address(diamond), holder, DELAY);
        LibTestProtection.propose(address(diamond), holder, holder, nominee);
        vm.warp(block.timestamp + DELAY);
        LibTestProtection.finalizeReplacement(address(diamond), holder);
    }

    /// A replacement moves the authority over a held position to the
    /// controller: the retired wallet can neither extend the loan nor give
    /// extension consent, the consent it gave before stops counting, and the
    /// controller gives it afresh (a raise, so it waits the delay) and extends.
    function testRetiredBorrowerLosesExtensionAuthorityToTheController() public {
        uint256 loanId = _openLoan(false);
        uint64 farExpiry = uint64(block.timestamp + 400 days);
        vm.prank(borrower);
        _s().setAutoExtendBorrowerCaps(0, loanId, true, 0, 1000, farExpiry, type(uint256).max);
        vm.prank(lender);
        _s().setAutoExtendLenderCaps(loanId, true, 0, 1000, farExpiry);
        ERC20Mock(mockERC20).mint(borrower, 10 ether);
        vm.startPrank(borrower);
        ERC20(mockERC20).approve(address(diamond), 10 ether);
        StandingInstructionFacet(address(diamond)).fundBorrowingReserve(0, loanId, 0, 10 ether);
        vm.stopPrank();

        address nominee = makeAddr("borrowerController");
        _retire(borrower, nominee);

        // The retired wallet's consent no longer counts, and it cannot
        // consent again.
        assertFalse(_s().getAutoExtendBorrowerCaps(loanId).enabled, "old consent voided");
        // The old wallet cannot consent again.
        vm.prank(borrower);
        vm.expectPartialRevert(LibBorrowing.BorrowingNotOwner.selector);
        _s().setAutoExtendBorrowerCaps(0, loanId, true, 0, 1000, farExpiry, type(uint256).max);

        // The controller consents. Switching the limits on is a raise, so on
        // the protected account it waits out the delay (#3681 Borrowing A).
        vm.prank(nominee);
        _s().setAutoExtendBorrowerCaps(0, loanId, true, 0, 1000, farExpiry, type(uint256).max);
        assertFalse(_s().getAutoExtendBorrowerCaps(loanId).enabled, "a raise waits the delay");
        (uint64 opensAt,, ) = _f().getAutoExtendWindow(loanId);
        vm.warp(opensAt > block.timestamp + DELAY ? opensAt : block.timestamp + DELAY);
        assertTrue(_s().getAutoExtendBorrowerCaps(loanId).enabled, "controller consent counts");

        // The old wallet cannot extend: its run is an automated one (#3934
        // K3) for a replaced account, which an automated run skips.
        vm.prank(borrower);
        vm.expectRevert(AutoLifecycleFacet.BothSideAutoExtendRequired.selector);
        _f().extendLoanInPlace(loanId);

        // The controller extends; the charge comes from the account's reserve.
        uint256 startBefore = LoanFacet(address(diamond)).getLoanDetails(loanId).startTime;
        vm.prank(nominee);
        _f().extendLoanInPlace(loanId);
        assertGt(LoanFacet(address(diamond)).getLoanDetails(loanId).startTime, startBefore, "extended");
    }

    /// PLT-070 / VLT-455: on a protected account the wallet asked for the
    /// Terms is the one that acts, its manager. After a replacement, a
    /// renewal is refused naming the controller while it is not current,
    /// even though the account's first wallet is; nothing changed, and the
    /// renewal runs once the controller accepts.
    /// @custom:spec PLT-070 functional not-current-owner
    function testRenewalAsksTheControllersTerms() public {
        uint256 loanId = _openLoan(false);
        uint64 farExpiry = uint64(block.timestamp + 400 days);
        vm.prank(lender);
        _s().setAutoExtendLenderCaps(loanId, true, 0, 1000, farExpiry);
        ERC20Mock(mockERC20).mint(borrower, 10 ether);
        vm.startPrank(borrower);
        ERC20(mockERC20).approve(address(diamond), 10 ether);
        StandingInstructionFacet(address(diamond)).fundBorrowingReserve(0, loanId, 0, 10 ether);
        vm.stopPrank();

        address nominee = makeAddr("borrowerController");
        _retire(borrower, nominee);
        vm.prank(nominee);
        _s().setAutoExtendBorrowerCaps(0, loanId, true, 0, 1000, farExpiry, type(uint256).max);
        uint256 readyAt = block.timestamp + DELAY;
        (uint64 opensAt,, ) = _f().getAutoExtendWindow(loanId);
        vm.warp(opensAt > readyAt ? opensAt : readyAt);

        // Terms version 1 comes into force; the account's first wallet and the
        // lender accept it, the controller does not.
        bytes32 h1 = keccak256("Vaipakam ToS v1");
        LegalFacet(address(diamond)).announceTos(1, h1, uint64(block.timestamp));
        vm.prank(borrower);
        LegalFacet(address(diamond)).acceptTerms(1, h1);
        vm.prank(lender);
        LegalFacet(address(diamond)).acceptTerms(1, h1);

        LibVaipakam.Loan memory before = LoanFacet(address(diamond)).getLoanDetails(loanId);
        address bVault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(borrower);
        uint256 reserveBefore = ERC20(mockERC20).balanceOf(bVault);

        vm.prank(nominee);
        vm.expectRevert(abi.encodeWithSelector(LibTerms.TermsNotAccepted.selector, nominee, uint32(1)));
        _f().extendLoanInPlace(loanId, 500, 30);

        LibVaipakam.Loan memory afterL = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(afterL.startTime, before.startTime, "no new term started");
        assertEq(afterL.durationDays, before.durationDays, "the term is the same");
        assertEq(ERC20(mockERC20).balanceOf(bVault), reserveBefore, "nothing charged");

        vm.prank(nominee);
        LegalFacet(address(diamond)).acceptTerms(1, h1);
        vm.prank(nominee);
        _f().extendLoanInPlace(loanId, 500, 30);
        assertGt(LoanFacet(address(diamond)).getLoanDetails(loanId).startTime, before.startTime, "renews once current");
    }

    /// A partial repayment the borrower pays from their wallet to a protected
    /// lender is credited to the lender's vault, never paid to its wallet.
    function testPartialRepaymentToAProtectedLenderLandsInItsVault() public {
        uint256 loanId = _openLoan(true);
        LibTestProtection.enable(address(diamond), lender, DELAY);
        vm.warp(block.timestamp + 10 days);

        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        uint256 walletBefore = ERC20(mockERC20).balanceOf(lender);
        uint256 vaultBefore = ERC20(mockERC20).balanceOf(lenderVault);
        uint256 heldBefore =
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(lender, mockERC20, 0);

        vm.startPrank(borrower);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayPartial(loanId, PRINCIPAL / 2);
        vm.stopPrank();

        uint256 arrived = ERC20(mockERC20).balanceOf(lenderVault) - vaultBefore;
        assertGt(arrived, PRINCIPAL / 2 - 1, "principal and interest reached the vault");
        assertEq(ERC20(mockERC20).balanceOf(lender), walletBefore, "nothing paid to the wallet");
        // #3629 — the payment is held for the lender position; the holder's
        // claim makes it the lender's own holding.
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimHeldForLender(loanId);
        assertEq(ERC20(mockERC20).balanceOf(lender), walletBefore, "the claim pays no wallet either");
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(lender, mockERC20, 0) - heldBefore,
            arrived,
            "the whole payment is the lender's to withdraw through the delay"
        );
    }

    /// A retired wallet funds nothing: a deposit it made would be its
    /// controller's to withdraw, so it is refused.
    function testRetiredWalletCannotDepositIntoTheAccount() public {
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
        address nominee = makeAddr("depositController");
        _retire(borrower, nominee);
        ERC20Mock(mockERC20).mint(borrower, 1 ether);
        vm.startPrank(borrower);
        ERC20(mockERC20).approve(address(diamond), 1 ether);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.NotAccountManager.selector, borrower, borrower));
        VaultDepositoryFacet(address(diamond)).depositToVault(uint8(LibVaipakam.AssetType.ERC20), mockERC20, 0, 1 ether);
        vm.stopPrank();
    }
}
