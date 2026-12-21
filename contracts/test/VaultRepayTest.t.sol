// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibOwnSpend} from "../src/libraries/LibOwnSpend.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {PrecloseFacet} from "../src/facets/PrecloseFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {VaultRepayFacet} from "../src/facets/VaultRepayFacet.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {ConsolidationFacet} from "../src/facets/ConsolidationFacet.sol";
import {VaultOutflowFacet} from "../src/facets/VaultOutflowFacet.sol";
import {SwapToRepayFacet} from "../src/facets/SwapToRepayFacet.sol";
import {SwapToRepayPartialFacet} from "../src/facets/SwapToRepayPartialFacet.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibHolderStepGuard} from "../src/libraries/LibHolderStepGuard.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {VaultOutflowTypes, OutflowReason} from "../src/vault/VaultOutflowTypes.sol";
import {LibListingEscrow} from "../src/libraries/LibListingEscrow.sol";
import {LibWithdrawalDelay} from "../src/libraries/LibWithdrawalDelay.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {LibTestGuard} from "./helpers/LibTestGuard.sol";
import {ReadyBalanceFacet} from "../src/facets/ReadyBalanceFacet.sol";
import {LibReadyBalance} from "../src/libraries/LibReadyBalance.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {StandingInstructionPlanFacet} from "../src/facets/StandingInstructionPlanFacet.sol";
import {LibBorrowing} from "../src/libraries/LibBorrowing.sol";
import {LibVaultCommitmentTypes} from "../src/vault/LibVaultCommitmentTypes.sol";

/// @title VaultRepayTest
/// @notice #4211 — repaying a loan (in full or in part) and adding
///         collateral from the payer's OWN vault balance. The repayment is
///         the ordinary one with the vault as the source: the same loan state
///         as a wallet repayment, no wallet outflow, and nothing but the
///         payer's own withdrawable balance can pay.
contract VaultRepayTest is SetupTest {
    uint256 internal loanId;

    function setUp() public {
        setupHelper();
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        mockOraclePrice(mockCollateralERC20, 1_000 * 1e8, 8);
        loanId = _createLoan();
        // Past the withdrawal delay from the loan's opening, so the holder
        // may repay from the vault; the wait has its own tests below.
        vm.warp(block.timestamp + 1 days);
    }

    // ─── Helpers ──────────────────────────────────────────────────────

    function _createLoan() internal returns (uint256 id) {
        _createLoanOf(mockERC20, mockCollateralERC20);
        id = 1;
    }

    /// @dev A loan of 1000 `lending` against 5000 `collateral`, accepted by
    ///      the borrower; returns nothing (ids are counted by the caller).
    function _createLoanOf(address lending, address collateral) internal {
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: lending,
                amount: 1000 ether,
                interestRateBps: 1200,
                collateralAsset: collateral,
                collateralAmount: 5000 ether,
                durationDays: 90,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: lending,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: true,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: 1000 ether,
                interestRateBpsMax: 1200,
                collateralAmountMax: 5000 ether,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: false,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );
        _signAndAcceptOffer(borrower, borrowerPk, offerId);
    }

    function _loan() internal view returns (LibVaipakam.Loan memory) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId);
    }

    function _vault(address who) internal view returns (address) {
        return VaultFactoryFacet(address(diamond)).getUserVaultAddress(who);
    }

    /// @dev Puts `amount` of `asset` into `who`'s vault as their own money.
    function _addToVault(address who, address asset, uint256 amount) internal {
        ERC20Mock(asset).mint(who, amount);
        vm.startPrank(who);
        IERC20(asset).approve(address(diamond), amount);
        VaultDepositoryFacet(address(diamond)).depositToVault(
            uint8(LibVaipakam.AssetType.ERC20), asset, 0, amount
        );
        vm.stopPrank();
    }

    /// @dev The borrower's own recorded vault balance of `asset`. The loan's
    ///      principal is paid into the borrower's vault at acceptance, so the
    ///      borrower starts with it there.
    function _own(address who, address asset) internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(who, asset, 0);
    }

    function _due() internal view returns (uint256) {
        return RepayFacet(address(diamond)).calculateRepaymentAmount(loanId);
    }

    // ─── Full repayment ───────────────────────────────────────────────

    /// @dev The vault-paid repayment leaves the loan and the lender exactly
    ///      as the wallet repayment does, and moves nothing from the wallet.
    /// @custom:spec VLT-156 extra
    function test_fullFromVault_sameOutcomeAsWallet() public {
        vm.warp(block.timestamp + 30 days);
        uint256 due = _due();
        address lenderVault = _vault(lender);
        address treasury = treasury_();

        uint256 snap = vm.snapshotState();
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        LibVaipakam.LoanStatus walletStatus = _loan().status;
        uint256 walletLender = IERC20(mockERC20).balanceOf(lenderVault);
        uint256 walletTreasury = IERC20(mockERC20).balanceOf(treasury);
        vm.revertToState(snap);

        uint256 own0 = _own(borrower, mockERC20);
        _addToVault(borrower, mockERC20, due);
        uint256 walletBefore = IERC20(mockERC20).balanceOf(borrower);
        vm.expectEmit(true, true, false, false, address(diamond));
        emit VaultRepayFacet.RepaymentPaidFromVault(loanId, borrower, mockERC20, due, 0, true, false, false);
        vm.prank(borrower);
        VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);

        assertEq(uint8(_loan().status), uint8(walletStatus), "same loan status");
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Repaid), "repaid");
        assertEq(IERC20(mockERC20).balanceOf(lenderVault), walletLender, "lender paid the same");
        assertEq(IERC20(mockERC20).balanceOf(treasury), walletTreasury, "treasury paid the same");
        assertEq(IERC20(mockERC20).balanceOf(borrower), walletBefore, "no wallet outflow");
        assertEq(_own(borrower, mockERC20), own0, "the vault paid exactly the amount due");
    }

    /// @dev Tokens sent straight to the vault are not the payer's own
    ///      recorded balance, so they cannot pay.
    function test_fullFromVault_untrackedBalanceCannotPay() public {
        vm.warp(block.timestamp + 30 days);
        uint256 due = _due();
        uint256 own0 = _own(borrower, mockERC20);
        assertLt(own0, due, "the principal alone does not cover the due");
        ERC20Mock(mockERC20).mint(_vault(borrower), due);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(LibOwnSpend.VaultOwnBalanceShort.selector, borrower, mockERC20, own0, due)
        );
        VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);
    }

    /// @dev A short own balance is refused whole; nothing is half paid.
    function test_fullFromVault_shortBalanceRefused() public {
        vm.warp(block.timestamp + 30 days);
        uint256 due = _due();
        _addToVault(borrower, mockERC20, due - 1 - _own(borrower, mockERC20));
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(LibOwnSpend.VaultOwnBalanceShort.selector, borrower, mockERC20, due - 1, due)
        );
        VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Active), "still active");
    }

    /// @dev The lender side may not repay from its vault: only the borrower
    ///      side's holder pays from a vault.
    function test_fullFromVault_lenderSideRefused() public {
        _addToVault(lender, mockERC20, _due());
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);
    }

    /// @dev Someone who does not hold the borrower side may not pay from
    ///      their vault, in full or in part; they may still pay from a
    ///      wallet.
    /// @custom:spec VLT-156 extra
    function test_fromVault_otherPayerRefused_walletStaysOpen() public {
        address friend = makeAddr("friend");
        _addToVault(friend, mockERC20, _due());
        vm.prank(friend);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);
        vm.prank(friend);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        VaultRepayFacet(address(diamond)).repayPartialFromVault(loanId, 200 ether);

        ERC20Mock(mockERC20).mint(friend, _due());
        vm.startPrank(friend);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Repaid), "repaid from the wallet");
    }

    // ─── The wait after taking the borrower side ──────────────────────

    /// @dev A loan opened now may not be repaid from the vault until the
    ///      withdrawal delay has passed; the refusal names the time.
    function test_wait_fromLoanOpening() public {
        uint256 id2 = _createSecondLoan();
        uint256 opensAt = _opensAt(id2);
        assertEq(opensAt, block.timestamp + 24 hours, "the default delay from the opening");
        _addToVault(borrower, mockERC20, 3000 ether);

        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.BorrowerSideNewlyHeld.selector, id2, opensAt));
        VaultRepayFacet(address(diamond)).repayLoanFromVault(id2);

        vm.warp(opensAt - 1);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.BorrowerSideNewlyHeld.selector, id2, opensAt));
        VaultRepayFacet(address(diamond)).repayPartialFromVault(id2, 200 ether);

        vm.warp(opensAt);
        vm.prank(borrower);
        VaultRepayFacet(address(diamond)).repayLoanFromVault(id2);
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(id2).status),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "open at the time named"
        );
    }

    /// @dev Taking the borrower side by transfer starts the wait again for
    ///      the new holder, counted from the receipt.
    function test_wait_restartsOnReceipt() public {
        address newHolder = makeAddr("newHolder");
        LibTestPositionNFT.move(address(diamond), _loan().borrowerTokenId, newHolder);
        uint256 received = block.timestamp;
        assertEq(
            _opensAt(loanId),
            received + 24 hours,
            "counted from the receipt"
        );
        vm.prank(newHolder);
        ConsolidationFacet(address(diamond)).consolidateCollateralToHolder(loanId);
        assertEq(_loan().borrower, newHolder, "consolidated to the new holder");

        _addToVault(newHolder, mockERC20, _due() + 100 ether);
        vm.prank(newHolder);
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.BorrowerSideNewlyHeld.selector, loanId, received + 24 hours)
        );
        VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);

        vm.warp(received + 24 hours);
        vm.prank(newHolder);
        VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Repaid), "repaid after the wait");
    }

    /// @dev The holder of a moved side whose collateral was not consolidated
    ///      to them may not repay from their vault (nothing moves between
    ///      vaults); the wallet stays open.
    /// @custom:spec VLT-156 extra
    function test_fromVault_collateralInAnotherVaultRefused() public {
        address newHolder = makeAddr("newHolder");
        LibTestPositionNFT.move(address(diamond), _loan().borrowerTokenId, newHolder);
        vm.prank(newHolder);
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.CollateralNotInCallersVault.selector, loanId, borrower)
        );
        VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);
    }

    // ─── A locked account ─────────────────────────────────────────────

    /// @dev While the account is locked, nothing is paid or added from its
    ///      vault for a loan (the lock's own refusal); the wallet steps stay
    ///      open.
    function test_locked_refusesBothVaultSteps_walletStaysOpen() public {
        _addToVault(borrower, mockERC20, _due());
        _addToVault(borrower, mockCollateralERC20, 100 ether);
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).lock();

        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrower));
        AddCollateralFacet(address(diamond)).addCollateralFromVault(loanId, 100 ether);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrower));
        VaultRepayFacet(address(diamond)).repayPartialFromVault(loanId, 200 ether);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrower));
        VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);

        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Repaid), "repaid from the wallet");
    }

    /// @dev The binding is consumed: a later ordinary call by the Diamond's
    ///      callers is not read as vault-paid.
    function test_bindingDoesNotOutliveTheCall() public {
        _addToVault(borrower, mockERC20, _due());
        vm.prank(borrower);
        VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);
        uint256 id2 = _createSecondLoan();
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        uint256 walletBefore = IERC20(mockERC20).balanceOf(borrower);
        RepayFacet(address(diamond)).repayLoan(id2);
        vm.stopPrank();
        assertLt(IERC20(mockERC20).balanceOf(borrower), walletBefore, "the wallet paid the second loan");
    }

    /// @dev When a holder step on `id` opens, by the policy host's read.
    function _opensAt(uint256 id) internal view returns (uint256 at) {
        (, at) = VaultOutflowFacet(address(diamond)).holderStepBlocker(id, LoanFacet(address(diamond)).getLoanDetails(id).borrower);
    }

    // ─── The same guard on the holder's collateral sale ───────────────

    /// @dev Swap-to-repay (full and part) sells the collateral at the
    ///      holder's choice: the outflow policy's one guard refuses it while
    ///      the side is newly held, before anything leaves the vault.
    function test_swapToRepay_fullAndPartial_waitWhileNewlyHeld() public {
        uint256 id2 = _createSecondLoan();
        uint256 opensAt = _opensAt(id2);
        (uint8 code,) = VaultOutflowFacet(address(diamond)).holderStepBlocker(id2, borrower);
        assertEq(code, LibHolderStepGuard.NEWLY_HELD, "newly held");
        uint256 collateral = LoanFacet(address(diamond)).getLoanDetails(id2).collateralAmount;
        LibSwap.AdapterCall[] memory none = new LibSwap.AdapterCall[](0);

        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.BorrowerSideNewlyHeld.selector, id2, opensAt));
        SwapToRepayFacet(address(diamond)).swapToRepayFull(id2, none, collateral, type(uint64).max);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.BorrowerSideNewlyHeld.selector, id2, opensAt));
        SwapToRepayPartialFacet(address(diamond)).swapToRepayPartial(id2, 100 ether, none, type(uint64).max);
        assertEq(
            LoanFacet(address(diamond)).getLoanDetails(id2).collateralAmount, collateral, "nothing left the vault"
        );
    }

    /// @dev The read states a lock first, whatever the time.
    function test_blocker_reportsTheLock() public {
        (uint8 code,) = VaultOutflowFacet(address(diamond)).holderStepBlocker(loanId, borrower);
        assertEq(code, LibHolderStepGuard.OPEN, "open after the delay");
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).lock();
        (code,) = VaultOutflowFacet(address(diamond)).holderStepBlocker(loanId, borrower);
        assertEq(code, LibHolderStepGuard.LOCKED, "locked");
    }

    /// @dev The delay in force is the account's own where protected mode
    ///      sets one, counted from the loan's opening.
    function test_wait_usesTheAccountsOwnDelay() public {
        uint256 id2 = _createSecondLoan();
        uint256 opened = block.timestamp;
        LibTestProtection.enable(address(diamond), borrower, 3 days);
        assertEq(_opensAt(id2), opened + 3 days, "the account's own delay");
    }

    function _createSecondLoan() internal returns (uint256) {
        _createLoan();
        return 2;
    }

    // ─── Part repayment ───────────────────────────────────────────────

    /// @custom:spec VLT-156 extra
    function test_partialFromVault_reducesPrincipalLikeWallet() public {
        vm.warp(block.timestamp + 20 days);
        uint256 part = 200 ether;

        uint256 snap = vm.snapshotState();
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        uint256 w0 = IERC20(mockERC20).balanceOf(borrower);
        RepayFacet(address(diamond)).repayPartial(loanId, part);
        uint256 paid = w0 - IERC20(mockERC20).balanceOf(borrower);
        vm.stopPrank();
        uint256 walletPrincipal = _loan().principal;
        vm.revertToState(snap);

        uint256 own0 = _own(borrower, mockERC20);
        uint256 walletBefore = IERC20(mockERC20).balanceOf(borrower);
        vm.prank(borrower);
        VaultRepayFacet(address(diamond)).repayPartialFromVault(loanId, part);

        assertEq(_loan().principal, walletPrincipal, "same principal left");
        assertEq(_loan().principal, 800 ether, "part applied");
        assertEq(IERC20(mockERC20).balanceOf(borrower), walletBefore, "no wallet outflow");
        assertEq(own0 - _own(borrower, mockERC20), paid, "the vault paid exactly the wallet figure");
    }

    function test_partialFromVault_shortBalanceRefused() public {
        assertLt(_own(borrower, mockERC20), 999 ether, "own balance below the part");
        vm.prank(borrower);
        vm.expectPartialRevert(LibOwnSpend.VaultOwnBalanceShort.selector);
        VaultRepayFacet(address(diamond)).repayPartialFromVault(loanId, 999 ether);
        assertEq(_loan().principal, 1000 ether, "nothing applied");
    }

    /// @dev A payment reserve the holder funded for this loan is not free
    ///      balance: with it covering the due and the free balance short, the
    ///      vault repayment is refused whole and the reserve stays reserved.
    /// @custom:spec VLT-156 extra
    function test_fullFromVault_reserveWouldCover_refused() public {
        vm.warp(block.timestamp + 30 days);
        uint256 due = _due();
        uint256 own0 = _own(borrower, mockERC20);
        assertLt(own0, due, "the free balance alone does not cover the due");
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), due);
        LibTestOfferPost.fundBorrowingReserve(address(diamond), 0, loanId, 0, due);
        vm.stopPrank();
        assertEq(_own(borrower, mockERC20), own0, "the reserve is not free balance");

        uint256 vaultBefore = IERC20(mockERC20).balanceOf(_vault(borrower));
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(LibOwnSpend.VaultOwnBalanceShort.selector, borrower, mockERC20, own0, due)
        );
        VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Active), "still active");
        assertEq(IERC20(mockERC20).balanceOf(_vault(borrower)), vaultBefore, "nothing left the vault");
        assertEq(_own(borrower, mockERC20), own0, "free balance unchanged");
    }

    /// @dev Another loan's collateral in the same asset, held in the same
    ///      vault under its lien, is not free balance: it would cover the due,
    ///      and the vault repayment is still refused whole.
    /// @custom:spec VLT-156 extra
    function test_fullFromVault_otherLoansCollateralWouldCover_refused() public {
        // Loan 2: the borrower pledges the lending asset of loan 1.
        _createLoanOf(mockCollateralERC20, mockERC20);
        vm.warp(block.timestamp + 30 days);
        uint256 due = _due();
        uint256 own0 = _own(borrower, mockERC20);
        uint256 pledged = LoanFacet(address(diamond)).getLoanDetails(2).collateralAmount;
        assertLt(own0, due, "the free balance alone does not cover the due");
        assertGe(own0 + pledged, due, "the pledged collateral would cover it");

        uint256 vaultBefore = IERC20(mockERC20).balanceOf(_vault(borrower));
        assertGe(vaultBefore, due, "the vault holds enough of the asset");
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(LibOwnSpend.VaultOwnBalanceShort.selector, borrower, mockERC20, own0, due)
        );
        VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Active), "still active");
        assertEq(IERC20(mockERC20).balanceOf(_vault(borrower)), vaultBefore, "nothing left the vault");
        assertEq(LoanFacet(address(diamond)).getLoanDetails(2).collateralAmount, pledged, "lien untouched");
    }

    /// @dev A token that refuses the delivery to the lender's side refuses
    ///      the whole repayment: nothing is half paid and the free balance is
    ///      unchanged.
    /// @custom:spec VLT-156 extra
    function test_fullFromVault_tokenRefusesDelivery_nothingMoves() public {
        vm.warp(block.timestamp + 30 days);
        uint256 due = _due();
        _addToVault(borrower, mockERC20, due);
        uint256 own0 = _own(borrower, mockERC20);
        uint256 vaultBefore = IERC20(mockERC20).balanceOf(_vault(borrower));
        uint256 lenderBefore = IERC20(mockERC20).balanceOf(_vault(lender));

        vm.mockCallRevert(mockERC20, abi.encodeWithSelector(IERC20.transfer.selector), bytes("refused"));
        vm.prank(borrower);
        vm.expectRevert();
        VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);
        vm.clearMockedCalls();

        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Active), "still active");
        assertEq(_own(borrower, mockERC20), own0, "free balance unchanged");
        assertEq(IERC20(mockERC20).balanceOf(_vault(borrower)), vaultBefore, "nothing left the vault");
        assertEq(IERC20(mockERC20).balanceOf(_vault(lender)), lenderBefore, "nothing reached the lender");
    }

    // ─── Add collateral from the vault ────────────────────────────────

    function test_addCollateralFromVault_movesOwnBalanceUnderTheLien() public {
        uint256 before = _loan().collateralAmount;
        _addToVault(borrower, mockCollateralERC20, 500 ether);
        uint256 walletBefore = IERC20(mockCollateralERC20).balanceOf(borrower);
        uint256 vaultBefore = IERC20(mockCollateralERC20).balanceOf(_vault(borrower));

        vm.expectEmit(true, true, false, true, address(diamond));
        emit AddCollateralFacet.CollateralAddedFromVault(loanId, borrower, 500 ether);
        vm.prank(borrower);
        AddCollateralFacet(address(diamond)).addCollateralFromVault(loanId, 500 ether);

        assertEq(_loan().collateralAmount, before + 500 ether, "collateral grew");
        assertEq(IERC20(mockCollateralERC20).balanceOf(borrower), walletBefore, "no wallet outflow");
        assertEq(IERC20(mockCollateralERC20).balanceOf(_vault(borrower)), vaultBefore, "stayed in the vault");
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, mockCollateralERC20, 0),
            0,
            "no longer the owner's own balance"
        );
    }

    /// @dev A top-up larger than the free balance is refused whole: nothing
    ///      joins the lien and the free balance stays.
    /// @custom:spec VLT-158 extra
    function test_addCollateralFromVault_largerThanFreeBalance_refused() public {
        uint256 before = _loan().collateralAmount;
        _addToVault(borrower, mockCollateralERC20, 100 ether);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibOwnSpend.VaultOwnBalanceShort.selector, borrower, mockCollateralERC20, 100 ether, 100 ether + 1
            )
        );
        AddCollateralFacet(address(diamond)).addCollateralFromVault(loanId, 100 ether + 1);
        assertEq(_loan().collateralAmount, before, "nothing joined the lien");
        assertEq(_own(borrower, mockCollateralERC20), 100 ether, "free balance unchanged");
    }

    /// @dev A protected account adds only from its Ready balance: a top-up
    ///      within Ready joins the lien and spends Ready; one above Ready is
    ///      refused although the free balance would cover it.
    /// @custom:spec VLT-158 extra
    function test_addCollateralFromVault_protected_onlyFromReady() public {
        _addToVault(borrower, mockCollateralERC20, 500 ether); // Protected, not Ready
        LibTestProtection.enable(address(diamond), borrower, 3 days);
        vm.startPrank(borrower);
        IERC20(mockCollateralERC20).approve(address(diamond), 300 ether);
        ReadyBalanceFacet(address(diamond)).depositToReady(mockCollateralERC20, 300 ether);
        vm.stopPrank();
        uint256 before = _loan().collateralAmount;
        assertEq(_own(borrower, mockCollateralERC20), 800 ether, "free balance 800");
        assertEq(
            ReadyBalanceFacet(address(diamond)).readySpendable(borrower, mockCollateralERC20), 300 ether, "Ready 300"
        );

        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibReadyBalance.ReadyBalanceShort.selector, borrower, mockCollateralERC20, 300 ether, 301 ether
            )
        );
        AddCollateralFacet(address(diamond)).addCollateralFromVault(loanId, 301 ether);
        assertEq(_loan().collateralAmount, before, "nothing joined above Ready");

        vm.prank(borrower);
        AddCollateralFacet(address(diamond)).addCollateralFromVault(loanId, 300 ether);
        assertEq(_loan().collateralAmount, before + 300 ether, "the Ready amount joined the lien");
        assertEq(ReadyBalanceFacet(address(diamond)).readySpendable(borrower, mockCollateralERC20), 0, "Ready spent");
        assertEq(_own(borrower, mockCollateralERC20), 500 ether, "the Protected part stays free");
    }

    /// @dev The loan's existing collateral is not the borrower's own balance,
    ///      so it cannot be pledged a second time.
    function test_addCollateralFromVault_existingCollateralCannotPay() public {
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibOwnSpend.VaultOwnBalanceShort.selector, borrower, mockCollateralERC20, 0, 100 ether
            )
        );
        AddCollateralFacet(address(diamond)).addCollateralFromVault(loanId, 100 ether);
    }

    /// @dev Only the borrower position's holder may top up, as from a
    ///      wallet; another party's vault balance never joins the loan.
    function test_addCollateralFromVault_nonHolderRefused() public {
        address friend = makeAddr("friend");
        _addToVault(friend, mockCollateralERC20, 100 ether);
        vm.prank(friend);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        AddCollateralFacet(address(diamond)).addCollateralFromVault(loanId, 100 ether);
    }

    /// @dev While FallbackPending the borrower side is not consolidated, so a
    ///      new holder's vault does not hold the loan's collateral: a top-up
    ///      from that vault is refused rather than moved between vaults.
    /// @custom:spec VLT-158 extra
    function test_addCollateralFromVault_collateralInAnotherVaultRefused() public {
        _enterFallbackViaProducer(loanId);
        address newHolder = makeAddr("newHolder");
        LibTestPositionNFT.mockHolder(address(diamond), _loan().borrowerTokenId, newHolder);
        _addToVault(newHolder, mockCollateralERC20, 100 ether);
        vm.prank(newHolder);
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.CollateralNotInCallersVault.selector, loanId, borrower)
        );
        AddCollateralFacet(address(diamond)).addCollateralFromVault(loanId, 100 ether);
    }

    // ─── Rentals ──────────────────────────────────────────────────────

    function _createRental() internal returns (uint256) {
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockNft721,
                amount: 10,
                interestRateBps: 500,
                collateralAsset: address(0),
                collateralAmount: 0,
                durationDays: 30,
                assetType: LibVaipakam.AssetType.ERC721,
                tokenId: 1,
                quantity: 1,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: true,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: 10,
                interestRateBpsMax: 500,
                collateralAmountMax: 0,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: false,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );
        _signAndAcceptOffer(borrower, borrowerPk, offerId);
        return 2;
    }

    /// @dev Rent paid AHEAD from the prepayment (`repayPartial(days)`) is a
    ///      route of the holder's choosing with no exemption, end to end: it
    ///      pays the lender's side from the borrower's vault, so it waits
    ///      while the side is newly held, and a lock refuses it after the
    ///      wait (#4211 Amendment 3, deny by default).
    function test_rentPaidAhead_waitsWhileNewlyHeld_refusedUnderLock() public {
        uint256 rental = _createRental();
        bytes memory newlyHeld = _newlyHeld(rental);
        vm.prank(borrower);
        vm.expectRevert(newlyHeld);
        RepayFacet(address(diamond)).repayPartial(rental, 1);

        vm.warp(_opensAt(rental));
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).lock();
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrower));
        RepayFacet(address(diamond)).repayPartial(rental, 1);
    }

    /// @dev A rental's RETURN is servicing (#4211 design ruling): it pays only
    ///      the rent owed then and leaves the rest of the prepayment in the
    ///      vault, so it never waits, even in the acceptance block, and a lock
    ///      never refuses it.
    function test_rentalReturn_neverWaits_evenUnderLock() public {
        uint256 rental = _createRental();
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).lock();
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(rental);
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(rental).status),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "returned at once, under the lock"
        );
    }

    /// @dev The early return (`precloseDirect` on a rental) is servicing too:
    ///      it charges the rest of the term and refunds the remainder, so it
    ///      never waits and a lock never refuses it (#4211 design ruling).
    function test_rentalEarlyReturn_neverWaits_evenUnderLock() public {
        uint256 rental = _createRental();
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).lock();
        vm.prank(borrower);
        PrecloseFacet(address(diamond)).precloseDirect(rental);
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(rental).status),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "returned early at once, under the lock"
        );
    }

    /// @dev A rental is settled from the renter's prepayment, so neither
    ///      vault-paid repayment accepts one.
    function test_rental_refusedByBothEntries() public {
        uint256 rental = _createRental();
        assertEq(uint8(LoanFacet(address(diamond)).getLoanDetails(rental).assetType), uint8(LibVaipakam.AssetType.ERC721));

        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(VaultRepayFacet.VaultRepayNeedsErc20Loan.selector, rental));
        VaultRepayFacet(address(diamond)).repayLoanFromVault(rental);

        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(VaultRepayFacet.VaultRepayNeedsErc20Loan.selector, rental));
        VaultRepayFacet(address(diamond)).repayPartialFromVault(rental, 1);
    }

    // ─── The movement's shape (#4211 Amendment 3) ─────────────────────
    // The guard judges what a movement IS, not which route sent it. These
    // drive the policy host directly, as the Diamond's own routes do.

    /// @dev Calls the policy's scalar entry as the Diamond would; returns the
    ///      revert data (empty on success).
    function _hostOutflow(
        address user,
        VaultOutflowTypes.OutflowClass class_,
        uint256 ref,
        uint256 positionToken,
        uint8 reason
    ) internal returns (bytes memory err) {
        LibTestGuard.hold(address(diamond));
        vm.prank(address(diamond));
        (bool ok, bytes memory ret) = address(diamond).call(
            abi.encodeCall(
                VaultOutflowFacet.vaultOutflowArgs,
                (user, 0, mockERC20, 0, 1 ether, address(0), uint8(class_), ref, positionToken, reason)
            )
        );
        LibTestGuard.release(address(diamond));
        if (!ok) err = ret;
    }

    function _hostGrant(address user, address asset, uint256 tokenId, VaultOutflowTypes.GrantClass class_, uint256 ref)
        internal
        returns (bytes memory err)
    {
        VaultOutflowTypes.Grant memory g = VaultOutflowTypes.Grant({
            kind: VaultOutflowTypes.AssetKind.ERC721,
            asset: asset,
            tokenId: tokenId,
            amount: 1,
            spender: makeAddr("conduit"),
            class_: class_,
            ref: ref
        });
        LibTestGuard.hold(address(diamond));
        vm.prank(address(diamond));
        (bool ok, bytes memory ret) = address(diamond).call(abi.encodeCall(VaultOutflowFacet.vaultGrant, (borrower, g)));
        LibTestGuard.release(address(diamond));
        if (!ok) err = ret;
    }

    function _newlyHeld(uint256 id) internal view returns (bytes memory) {
        return abi.encodeWithSelector(IVaipakamErrors.BorrowerSideNewlyHeld.selector, id, _opensAt(id));
    }

    function _isNewlyHeld(bytes memory err) internal pure returns (bool) {
        return err.length >= 4 && bytes4(err) == IVaipakamErrors.BorrowerSideNewlyHeld.selector;
    }

    /// @dev A route with no exemption (a repayment leg with no lien released
    ///      for it) waits while the side is newly held, and is refused under a
    ///      lock after the wait: deny by default.
    function test_shape_nonExemptMovement_waitsAndRefusedUnderLock() public {
        uint256 id2 = _createSecondLoan();
        _addToVault(borrower, mockERC20, 10 ether);
        bytes memory err =
            _hostOutflow(borrower, VaultOutflowTypes.OutflowClass.DiamondTransient, id2, 0, OutflowReason.REPAYMENT);
        assertEq(err, _newlyHeld(id2), "waits while newly held");

        vm.warp(_opensAt(id2));
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).lock();
        err = _hostOutflow(borrower, VaultOutflowTypes.OutflowClass.DiamondTransient, id2, 0, OutflowReason.REPAYMENT);
        assertEq(err, abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrower), "lock refuses");
    }

    /// @dev A reserve draw's reason passes only with a lien released for it
    ///      in the same step (S5): without one it is judged like any other.
    function test_shape_reserveReasonWithoutLien_waits() public {
        uint256 id2 = _createSecondLoan();
        _addToVault(borrower, mockERC20, 10 ether);
        bytes memory err = _hostOutflow(
            borrower, VaultOutflowTypes.OutflowClass.DiamondTransient, id2, 0, OutflowReason.STANDING_INSTRUCTION
        );
        assertEq(err, _newlyHeld(id2), "no lien released: waits");
    }

    /// @dev A movement to the position holder is the owner's own side only
    ///      when the token it names IS the borrower token (S2): naming the
    ///      lender's token from the borrower's vault waits.
    function test_shape_positionHolderNamingTheLenderToken_waits() public {
        uint256 id2 = _createSecondLoan();
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(id2);
        _addToVault(borrower, mockERC20, 10 ether);
        bytes memory err = _hostOutflow(
            borrower, VaultOutflowTypes.OutflowClass.PositionHolder, id2, l.lenderTokenId, OutflowReason.REPAYMENT
        );
        assertEq(err, _newlyHeld(id2), "the lender's token: waits");
        err = _hostOutflow(
            borrower, VaultOutflowTypes.OutflowClass.PositionHolder, id2, l.borrowerTokenId, OutflowReason.REPAYMENT
        );
        assertFalse(_isNewlyHeld(err), "the borrower's own token: the owner's side");
    }

    /// @dev A loan route may not dodge the rule by naming no loan (S3): into
    ///      the Diamond with ref 0 only for the no-loan reasons, and never a
    ///      grant with ref 0.
    function test_shape_refZero_refusedOutsideTheNoLoanList() public {
        _addToVault(borrower, mockERC20, 10 ether);
        bytes memory err =
            _hostOutflow(borrower, VaultOutflowTypes.OutflowClass.DiamondTransient, 0, 0, OutflowReason.REPAYMENT);
        assertEq(
            err,
            abi.encodeWithSelector(
                IVaipakamErrors.OutflowLoanUnnamed.selector,
                uint8(VaultOutflowTypes.OutflowClass.DiamondTransient),
                OutflowReason.REPAYMENT
            ),
            "a repayment leg must name its loan"
        );
        err = _hostOutflow(borrower, VaultOutflowTypes.OutflowClass.DiamondTransient, 0, 0, OutflowReason.RECYCLE);
        assertEq(err.length, 0, "the recycle bucket concerns no loan");
        err = _hostGrant(borrower, mockNft721, 1, VaultOutflowTypes.GrantClass.Conduit, 0);
        assertEq(
            err,
            abi.encodeWithSelector(IVaipakamErrors.GrantLoanUnnamed.selector, uint8(VaultOutflowTypes.GrantClass.Conduit)),
            "a grant must name what it is for"
        );
    }

    /// @dev The listing of an NFT collateral by its prepay route opens a
    ///      conduit grant over the loan's collateral: a holder step by shape,
    ///      so it waits while newly held. A grant over another NFT (an
    ///      offer's pre-loan listing) names no loan.
    function test_shape_listingGrantOverTheCollateral_waits() public {
        uint256 id2 = _createSecondLoan();
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(id2);
        l.collateralAssetType = LibVaipakam.AssetType.ERC721;
        l.collateralAsset = mockNft721;
        l.collateralTokenId = 7;
        TestMutatorFacet(address(diamond)).setLoan(id2, l);

        bytes memory err = _hostGrant(borrower, mockNft721, 7, VaultOutflowTypes.GrantClass.Conduit, id2);
        assertEq(err, _newlyHeld(id2), "the loan's collateral: waits");
        err = _hostGrant(borrower, mockNft721, 8, VaultOutflowTypes.GrantClass.Conduit, id2);
        assertFalse(_isNewlyHeld(err), "another NFT: not this loan's");

        vm.warp(_opensAt(id2));
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).lock();
        err = _hostGrant(borrower, mockNft721, 7, VaultOutflowTypes.GrantClass.Conduit, id2);
        assertEq(err, abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrower), "lock refuses");
    }

    /// @dev An ERC-1155 collateral lot into its listing locker under the
    ///      loan's key is a holder step; under an offer's key it names no
    ///      loan.
    function test_shape_1155ListingLot_waitsUnderTheLoansKey() public {
        uint256 id2 = _createSecondLoan();
        _addToVault(borrower, mockERC20, 10 ether);
        bytes memory err = _hostOutflow(
            borrower,
            VaultOutflowTypes.OutflowClass.ListingEscrow,
            id2,
            uint256(LibListingEscrow.key(false, id2)),
            OutflowReason.LISTING_ESCROW
        );
        assertEq(err, _newlyHeld(id2), "the loan's lot: waits");
        err = _hostOutflow(
            borrower,
            VaultOutflowTypes.OutflowClass.ListingEscrow,
            id2,
            uint256(LibListingEscrow.key(true, id2)),
            OutflowReason.LISTING_ESCROW
        );
        assertFalse(_isNewlyHeld(err), "an offer's lot: no loan");
    }

    /// @dev A forced step never waits: a liquidation leg from the newly
    ///      held side's vault passes the guard.
    function test_shape_forcedStep_neverWaits() public {
        uint256 id2 = _createSecondLoan();
        _addToVault(borrower, mockERC20, 10 ether);
        bytes memory err =
            _hostOutflow(borrower, VaultOutflowTypes.OutflowClass.DiamondTransient, id2, 0, OutflowReason.LIQUIDATION);
        assertEq(err.length, 0, "forced: no wait");
    }

    // ─── The governed delay (S1) ──────────────────────────────────────

    /// @dev Without protected mode, the wait is the governed delay: 24 hours
    ///      by default, settable by the admin between 12 and 72 hours, read
    ///      through one getter the guard shares.
    function test_delay_governedWithinBounds_andRead() public {
        VaultOutflowFacet host = VaultOutflowFacet(address(diamond));
        assertEq(host.withdrawalDelayOf(borrower), 24 hours, "the default");
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.WithdrawalDelayOutOfRange.selector, 12 hours - 1));
        host.setWithdrawalDelay(12 hours - 1);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.WithdrawalDelayOutOfRange.selector, 72 hours + 1));
        host.setWithdrawalDelay(72 hours + 1);
        vm.prank(borrower);
        vm.expectRevert();
        host.setWithdrawalDelay(48 hours);

        host.setWithdrawalDelay(48 hours);
        assertEq(host.withdrawalDelayOf(borrower), 48 hours, "the governed value");
        uint256 id2 = _createSecondLoan();
        assertEq(_opensAt(id2), block.timestamp + 48 hours, "the guard waits the same value");
        LibTestProtection.enable(address(diamond), borrower, 3 days);
        assertEq(host.withdrawalDelayOf(borrower), 3 days, "the account's own delay when in force");
        assertEq(LibWithdrawalDelay.MIN_DELAY, 12 hours);
    }

    /// @dev Each change of the governed delay is announced with the new
    ///      value, and both bounds are accepted.
    function test_delay_setterAnnouncesTheValue_atBothBounds() public {
        VaultOutflowFacet host = VaultOutflowFacet(address(diamond));
        vm.expectEmit(true, true, true, true, address(diamond));
        emit VaultOutflowFacet.WithdrawalDelaySet(12 hours);
        host.setWithdrawalDelay(12 hours);
        assertEq(host.withdrawalDelayOf(borrower), 12 hours, "the lower bound");
        vm.expectEmit(true, true, true, true, address(diamond));
        emit VaultOutflowFacet.WithdrawalDelaySet(72 hours);
        host.setWithdrawalDelay(72 hours);
        assertEq(host.withdrawalDelayOf(borrower), 72 hours, "the upper bound");
    }

    function treasury_() internal view returns (address t) {
        (bool ok, bytes memory r) = address(diamond).staticcall(abi.encodeWithSignature("getTreasury()"));
        require(ok, "treasury");
        t = abi.decode(r, (address));
    }

    // ─── #4534 — a collateral reserve funded from the vault ───────────

    /// @dev A `Reserve` commitment of the borrower's, signed, for the
    ///      collateral reserve of the loan's borrowing (named by the loan).
    function _reserveProof(uint256 borrowingId, uint256 lid, uint256 amount)
        internal
        returns (LibVaultCommitmentTypes.VaultProof memory)
    {
        return LibTestOfferPost.signedReserve(
            address(diamond), borrower, borrowerPk, mockCollateralERC20, amount, borrowingId, lid, 1
        );
    }

    function _fundFromVault(uint256 amount) internal returns (uint256 b) {
        LibVaultCommitmentTypes.VaultProof memory proof = _reserveProof(0, loanId, amount);
        vm.prank(borrower);
        b = StandingInstructionFacet(address(diamond)).fundCollateralReserveFromVault(0, loanId, amount, proof);
    }

    function _collReserve(uint256 b) internal view returns (uint256) {
        return StandingInstructionPlanFacet(address(diamond)).getBorrowingReserve(b, borrower).collateralReserve;
    }

    /// @dev The owner's own balance joins the borrowing's collateral reserve
    ///      where it lies: no wallet movement, no vault movement, the own
    ///      balance falls by the amount, one event names the source.
    function test_reserveFromVault_reservesOwnBalanceInPlace() public {
        _addToVault(borrower, mockCollateralERC20, 500 ether);
        uint256 walletBefore = IERC20(mockCollateralERC20).balanceOf(borrower);
        uint256 vaultBefore = IERC20(mockCollateralERC20).balanceOf(_vault(borrower));

        LibVaultCommitmentTypes.VaultProof memory proof = _reserveProof(0, loanId, 300 ether);
        vm.expectEmit(false, true, false, true, address(diamond));
        emit StandingInstructionFacet.BorrowingReserveFundedFromVault(
            0, borrower, 1, mockCollateralERC20, 300 ether, 300 ether
        );
        vm.prank(borrower);
        uint256 b = StandingInstructionFacet(address(diamond)).fundCollateralReserveFromVault(0, loanId, 300 ether, proof);

        assertEq(_collReserve(b), 300 ether, "reserved");
        assertEq(_own(borrower, mockCollateralERC20), 200 ether, "own balance fell by the amount");
        assertEq(IERC20(mockCollateralERC20).balanceOf(borrower), walletBefore, "no wallet movement");
        assertEq(IERC20(mockCollateralERC20).balanceOf(_vault(borrower)), vaultBefore, "stayed in the vault");
    }

    /// @dev Withdrawing the reserve returns it to the owner's own balance, so
    ///      it can be reserved again (the move between borrowings is these
    ///      two steps): nothing is lost or created on the round trip.
    function test_reserveFromVault_roundTripKeepsTheOwnBalance() public {
        _addToVault(borrower, mockCollateralERC20, 500 ether);
        uint256 b = _fundFromVault(500 ether);
        assertEq(_own(borrower, mockCollateralERC20), 0, "all reserved");

        vm.prank(borrower);
        StandingInstructionFacet(address(diamond)).withdrawBorrowingReserve(borrower, b, 1, 500 ether);
        assertEq(_collReserve(b), 0, "reserve released");
        assertEq(_own(borrower, mockCollateralERC20), 500 ether, "own balance back");

        _fundFromVault(200 ether);
        assertEq(_collReserve(b), 200 ether, "reserved again");
        assertEq(_own(borrower, mockCollateralERC20), 300 ether, "own balance 300");
    }

    /// @dev Only the owner's own balance pays: the loan's collateral and an
    ///      amount above the own balance are refused, and nothing is reserved.
    function test_reserveFromVault_aboveOwnBalanceRefused() public {
        _addToVault(borrower, mockCollateralERC20, 100 ether);
        LibVaultCommitmentTypes.VaultProof memory proof = _reserveProof(0, loanId, 100 ether + 1);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibOwnSpend.VaultOwnBalanceShort.selector, borrower, mockCollateralERC20, 100 ether, 100 ether + 1
            )
        );
        StandingInstructionFacet(address(diamond)).fundCollateralReserveFromVault(0, loanId, 100 ether + 1, proof);
        assertEq(_own(borrower, mockCollateralERC20), 100 ether, "own balance unchanged");
    }

    /// @dev A locked account reserves nothing from its vault; funding from
    ///      the wallet stays open (VLT-422, VLT-423).
    function test_reserveFromVault_lockedRefused_walletStaysOpen() public {
        _addToVault(borrower, mockCollateralERC20, 100 ether);
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).lock();
        LibVaultCommitmentTypes.VaultProof memory proof = _reserveProof(0, loanId, 100 ether);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrower));
        StandingInstructionFacet(address(diamond)).fundCollateralReserveFromVault(0, loanId, 100 ether, proof);

        ERC20Mock(mockCollateralERC20).mint(borrower, 100 ether);
        vm.startPrank(borrower);
        IERC20(mockCollateralERC20).approve(address(diamond), 100 ether);
        uint256 b = LibTestOfferPost.fundBorrowingReserve(address(diamond), 0, loanId, 1, 100 ether);
        vm.stopPrank();
        assertEq(_collReserve(b), 100 ether, "funded from the wallet");
        assertEq(_own(borrower, mockCollateralERC20), 100 ether, "the own balance untouched");
    }

    /// @dev A protected account reserves only from its Ready balance.
    function test_reserveFromVault_protected_onlyFromReady() public {
        _addToVault(borrower, mockCollateralERC20, 500 ether); // Protected, not Ready
        LibTestProtection.enable(address(diamond), borrower, 3 days);
        vm.startPrank(borrower);
        IERC20(mockCollateralERC20).approve(address(diamond), 300 ether);
        ReadyBalanceFacet(address(diamond)).depositToReady(mockCollateralERC20, 300 ether);
        vm.stopPrank();

        LibVaultCommitmentTypes.VaultProof memory proof = _reserveProof(0, loanId, 301 ether);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibReadyBalance.ReadyBalanceShort.selector, borrower, mockCollateralERC20, 300 ether, 301 ether
            )
        );
        StandingInstructionFacet(address(diamond)).fundCollateralReserveFromVault(0, loanId, 301 ether, proof);

        uint256 b = _fundFromVault(300 ether);
        assertEq(_collReserve(b), 300 ether, "the Ready amount reserved");
        assertEq(ReadyBalanceFacet(address(diamond)).readySpendable(borrower, mockCollateralERC20), 0, "Ready spent");
    }

    /// @dev VLT-321 on a protected account, Ready nil: the Protected
    ///      balance never reaches the reserve at once, so nothing is
    ///      reserved and the Protected balance is untouched.
    /// @custom:spec VLT-321
    function test_reserveFromVault_protected_readyNilRefused() public {
        _addToVault(borrower, mockCollateralERC20, 500 ether); // all Protected
        LibTestProtection.enable(address(diamond), borrower, 3 days);
        LibVaultCommitmentTypes.VaultProof memory proof = _reserveProof(0, loanId, 1 ether);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibReadyBalance.ReadyBalanceShort.selector, borrower, mockCollateralERC20, 0, 1 ether
            )
        );
        StandingInstructionFacet(address(diamond)).fundCollateralReserveFromVault(0, loanId, 1 ether, proof);
        assertEq(_own(borrower, mockCollateralERC20), 500 ether, "Protected balance untouched");
    }

    /// @dev VLT-321, Ready covers part: the step does not top the rest up
    ///      from the Protected balance; it is refused whole, and the part
    ///      Ready covers can then be reserved alone.
    /// @custom:spec VLT-321
    function test_reserveFromVault_protected_readyCoversPart() public {
        _addToVault(borrower, mockCollateralERC20, 500 ether);
        LibTestProtection.enable(address(diamond), borrower, 3 days);
        vm.startPrank(borrower);
        IERC20(mockCollateralERC20).approve(address(diamond), 60 ether);
        ReadyBalanceFacet(address(diamond)).depositToReady(mockCollateralERC20, 60 ether);
        vm.stopPrank();

        LibVaultCommitmentTypes.VaultProof memory proof = _reserveProof(0, loanId, 100 ether);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibReadyBalance.ReadyBalanceShort.selector, borrower, mockCollateralERC20, 60 ether, 100 ether
            )
        );
        StandingInstructionFacet(address(diamond)).fundCollateralReserveFromVault(0, loanId, 100 ether, proof);
        assertEq(ReadyBalanceFacet(address(diamond)).readySpendable(borrower, mockCollateralERC20), 60 ether, "Ready kept");

        uint256 b = _fundFromVault(60 ether);
        assertEq(_collReserve(b), 60 ether, "the covered part reserved");
        assertEq(_own(borrower, mockCollateralERC20), 500 ether, "Protected balance untouched");
    }

    /// @dev VLT-321 / VLT-325, a move into Ready: it counts only once the
    ///      account's delay has passed. The instant before, the moved amount
    ///      is not Ready and the step is refused; at the instant it counts,
    ///      it is reserved.
    /// @custom:spec VLT-321
    function test_reserveFromVault_protected_moveCountsOnlyAfterTheDelay() public {
        _addToVault(borrower, mockCollateralERC20, 500 ether);
        LibTestProtection.enable(address(diamond), borrower, 3 days);
        vm.prank(borrower);
        ReadyBalanceFacet(address(diamond)).requestReadyTopUp(mockCollateralERC20, 200 ether);
        uint64 liveAt = ReadyBalanceFacet(address(diamond)).getReadyBalance(borrower, mockCollateralERC20).pendingAt;

        vm.warp(liveAt - 1);
        LibVaultCommitmentTypes.VaultProof memory proof = _reserveProof(0, loanId, 200 ether);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibReadyBalance.ReadyBalanceShort.selector, borrower, mockCollateralERC20, 0, 200 ether
            )
        );
        StandingInstructionFacet(address(diamond)).fundCollateralReserveFromVault(0, loanId, 200 ether, proof);

        vm.warp(liveAt);
        uint256 b = _fundFromVault(200 ether);
        assertEq(_collReserve(b), 200 ether, "reserved once the move counts");
        assertEq(_own(borrower, mockCollateralERC20), 300 ether, "the moved amount left the own balance");
    }

    /// @dev A Permit2 proof pulls from the wallet, so it is refused by name.
    function test_reserveFromVault_permitProofRefused() public {
        _addToVault(borrower, mockCollateralERC20, 100 ether);
        LibVaultCommitmentTypes.VaultProof memory proof;
        proof.proof = LibVaultCommitmentTypes.PROOF_PERMIT;
        vm.prank(borrower);
        vm.expectRevert(StandingInstructionFacet.ReserveFromVaultTakesNoPermit.selector);
        StandingInstructionFacet(address(diamond)).fundCollateralReserveFromVault(0, loanId, 100 ether, proof);
    }

    /// @dev A loan of the borrowing whose collateral lies in another vault
    ///      (the borrower side moved, not consolidated) refuses vault
    ///      funding by name: the reserve would sit in a vault the loan's
    ///      lien is not in. The wallet route stays open to the holder.
    /// @custom:spec VLT-166
    function test_reserveFromVault_collateralInAnotherVaultRefused() public {
        (address newHolder, uint256 newHolderPk) = makeAddrAndKey("newHolder");
        LibTestPositionNFT.move(address(diamond), _loan().borrowerTokenId, newHolder);
        _addToVault(newHolder, mockCollateralERC20, 100 ether);

        LibVaultCommitmentTypes.VaultProof memory proof = LibTestOfferPost.signedReserve(
            address(diamond), newHolder, newHolderPk, mockCollateralERC20, 100 ether, 0, loanId, 1
        );
        vm.prank(newHolder);
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.CollateralNotInCallersVault.selector, loanId, borrower)
        );
        StandingInstructionFacet(address(diamond)).fundCollateralReserveFromVault(0, loanId, 100 ether, proof);
        assertEq(_own(newHolder, mockCollateralERC20), 100 ether, "own balance untouched");

        // The wallet route is unaffected.
        ERC20Mock(mockCollateralERC20).mint(newHolder, 100 ether);
        vm.prank(newHolder);
        IERC20(mockCollateralERC20).approve(address(diamond), 100 ether);
        proof = LibTestOfferPost.signedReserve(
            address(diamond), newHolder, newHolderPk, mockCollateralERC20, 100 ether, 0, loanId, 1
        );
        vm.prank(newHolder);
        uint256 b = StandingInstructionFacet(address(diamond)).fundBorrowingReserve(0, loanId, 1, 100 ether, proof);
        assertEq(
            StandingInstructionPlanFacet(address(diamond)).getBorrowingReserve(b, newHolder).collateralReserve,
            100 ether,
            "wallet funding reserved"
        );
    }

    /// @dev Only the borrowing's owner funds it; a stranger's own balance
    ///      never joins another's borrowing.
    function test_reserveFromVault_notOwnerRefused() public {
        _addToVault(borrower, mockCollateralERC20, 100 ether);
        uint256 b = _fundFromVault(100 ether);
        _addToVault(lender, mockCollateralERC20, 100 ether);
        LibVaultCommitmentTypes.VaultProof memory proof;
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LibBorrowing.BorrowingNotOwner.selector, b, lender));
        StandingInstructionFacet(address(diamond)).fundCollateralReserveFromVault(b, 0, 100 ether, proof);
    }
}
