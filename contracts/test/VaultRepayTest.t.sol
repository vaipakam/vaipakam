// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {OutflowLimitViewFacet} from "../src/facets/OutflowLimitViewFacet.sol";
import {IOutflowLimitConfig} from "../src/interfaces/IOutflowLimitConfig.sol";
import {LibTestOutflowLimit} from "./helpers/LibTestOutflowLimit.sol";
import {OutflowLimitFacet} from "../src/facets/OutflowLimitFacet.sol";
import {LibVaultLienTypes} from "../src/vault/LibVaultLienTypes.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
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
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {SettlementLegFacet} from "../src/facets/SettlementLegFacet.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {ConsolidationFacet} from "../src/facets/ConsolidationFacet.sol";
import {ITreasuryFeeHost} from "../src/interfaces/ITreasuryFeeHost.sol";
import {Vm} from "forge-std/Vm.sol";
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
import {LibTestStorageSlots} from "./helpers/LibTestStorageSlots.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {ReadyBalanceFacet} from "../src/facets/ReadyBalanceFacet.sol";
import {LibReadyBalance} from "../src/libraries/LibReadyBalance.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {RepayPeriodicFacet} from "../src/facets/RepayPeriodicFacet.sol";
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

    /// @dev How often the recorded logs name loan `id` on its `kind` share: at the split, and at a treasury movement out of a
    ///      vault. A log that names another loan fails here.
    function _feeNamesLoan(uint256 id, ITreasuryFeeHost.FeeKind kind) internal returns (uint256 splits, uint256 moves) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length == 0) continue;
            if (logs[i].topics[0] == ITreasuryFeeHost.TreasuryFeeSplit.selector) {
                assertEq(uint256(logs[i].topics[1]), id, "the split names the loan");
                assertEq(uint256(logs[i].topics[3]), uint256(kind), "the split names the fee");
                ++splits;
            } else if (logs[i].topics[0] == VaultOutflowFacet.VaultOutflow.selector) {
                (,,,, VaultOutflowTypes.OutflowClass class_, uint8 reason, uint256 ref) = abi.decode(
                    logs[i].data, (uint256, uint256, uint256, address, VaultOutflowTypes.OutflowClass, uint8, uint256)
                );
                if (class_ != VaultOutflowTypes.OutflowClass.Treasury) continue;
                assertEq(ref, id, "the movement names the loan");
                assertEq(reason, OutflowReason.FEE, "the movement names its reason");
                ++moves;
            }
        }
    }

    /// @notice A repayment from the payer's vault leaves it as one payment;
    ///         the treasury's share of it names the loan where it is split.
    function test_fullFromVault_treasuryShareNamesTheLoan() public {
        vm.warp(block.timestamp + 30 days);
        _addToVault(borrower, mockERC20, _due());
        vm.recordLogs();
        vm.prank(borrower);
        VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);
        (uint256 splits, uint256 moves) = _feeNamesLoan(loanId, ITreasuryFeeHost.FeeKind.Interest);
        assertEq(splits, 1, "one split");
        assertEq(moves, 0, "the share left the vault with the payment");
    }

    /// @notice The same share paid from a wallet names its loan at the split.
    function test_fullFromWallet_treasuryShareNamesTheLoan() public {
        vm.warp(block.timestamp + 30 days);
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.recordLogs();
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        (uint256 splits, uint256 moves) = _feeNamesLoan(loanId, ITreasuryFeeHost.FeeKind.Interest);
        assertEq(splits, 1, "one split");
        assertEq(moves, 0, "no vault paid it");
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

    // ─── A listed borrower ────────────────────────────────────────────

    /// @dev Puts `who` on the platform's list.
    function _list(address who) internal returns (MockSanctionsList m) {
        m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(who, true);
    }

    /// @dev The vault of a listed `who` answers no ordinary step: the
    ///      exemption a payment opened is closed again.
    function _assertVaultClosed(address who) internal {
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, who));
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(who);
    }

    /// @dev A listed borrower repays in full from the vault: both legs are
    ///      delivered, not set aside, what is left stays in the vault, and
    ///      neither it nor the released collateral can leave.
    function test_listedBorrower_fullFromVault() public {
        vm.warp(block.timestamp + 30 days);
        uint256 due = _due();
        uint256 own0 = _own(borrower, mockERC20);
        _addToVault(borrower, mockERC20, due);
        address lenderVault = _vault(lender);
        uint256 lender0 = IERC20(mockERC20).balanceOf(lenderVault);
        uint256 treasury0 = IERC20(mockERC20).balanceOf(treasury_());
        uint256 wallet0 = IERC20(mockERC20).balanceOf(borrower);
        uint256 collateral0 = IERC20(mockCollateralERC20).balanceOf(_vault(borrower));
        _list(borrower);

        vm.prank(borrower);
        VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);

        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Repaid), "repaid");
        assertEq(
            IERC20(mockERC20).balanceOf(lenderVault) - lender0 + IERC20(mockERC20).balanceOf(treasury_()) - treasury0,
            due,
            "all of it reached the lender side and the treasury"
        );
        assertEq(SettlementLegFacet(address(diamond)).getParkedLenderLeg(loanId).amount, 0, "nothing set aside");
        assertEq(_own(borrower, mockERC20), own0, "the rest stays the borrower's, in the vault");
        assertEq(IERC20(mockERC20).balanceOf(borrower), wallet0, "nothing reached the wallet");
        assertEq(IERC20(mockCollateralERC20).balanceOf(_vault(borrower)), collateral0, "collateral stays in the vault");

        _assertVaultClosed(borrower);
        vm.startPrank(borrower);
        vm.expectPartialRevert(LibVaipakam.SanctionedAddress.selector);
        VaultDepositoryFacet(address(diamond)).withdrawFromVault(
            borrower, uint8(LibVaipakam.AssetType.ERC20), mockERC20, 0, 1 ether, borrower, 1 ether
        );
        vm.expectPartialRevert(LibVaipakam.SanctionedAddress.selector);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
        vm.stopPrank();
    }

    /// @dev A listed borrower repays a part from the vault; the loan falls as
    ///      from a wallet and the collateral stays where it is.
    function test_listedBorrower_partialFromVault() public {
        vm.warp(block.timestamp + 20 days);
        uint256 own0 = _own(borrower, mockERC20);
        uint256 collateral0 = _loan().collateralAmount;
        uint256 treasury0 = IERC20(mockERC20).balanceOf(treasury_());
        uint256 lender0 = IERC20(mockERC20).balanceOf(_vault(lender));
        _list(borrower);

        vm.prank(borrower);
        VaultRepayFacet(address(diamond)).repayPartialFromVault(loanId, 200 ether);

        assertEq(_loan().principal, 800 ether, "part applied");
        assertEq(_loan().collateralAmount, collateral0, "collateral unchanged");
        assertEq(
            IERC20(mockERC20).balanceOf(_vault(lender)) - lender0 + IERC20(mockERC20).balanceOf(treasury_()) - treasury0,
            own0 - _own(borrower, mockERC20),
            "all that left the vault reached the lender side and the treasury"
        );
        _assertVaultClosed(borrower);
    }

    /// @dev Only the borrower's own step pays from the vault: nobody else can
    ///      spend a listed borrower's balance, and a listed stranger pays
    ///      nothing from theirs.
    function test_listedBorrower_othersCannotPayFromAVault() public {
        address friend = makeAddr("friend");
        _addToVault(friend, mockERC20, _due());
        _addToVault(borrower, mockERC20, _due());
        MockSanctionsList m = _list(borrower);
        uint256 own0 = _own(borrower, mockERC20);

        for (uint256 i; i < 2; ++i) {
            vm.startPrank(friend);
            vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
            VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);
            vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
            VaultRepayFacet(address(diamond)).repayPartialFromVault(loanId, 200 ether);
            vm.stopPrank();
            m.setFlagged(friend, true);
        }
        assertEq(_own(borrower, mockERC20), own0, "the borrower's balance is untouched");
    }

    /// @dev A list that cannot be read never stops a repayment from the
    ///      vault, in part or in full.
    function test_unreadableList_repaysFromVault() public {
        _addToVault(borrower, mockERC20, _due());
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setRevertOnRead(true);

        vm.startPrank(borrower);
        VaultRepayFacet(address(diamond)).repayPartialFromVault(loanId, 200 ether);
        assertEq(_loan().principal, 800 ether, "part applied");
        VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);
        vm.stopPrank();
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Repaid), "repaid");
        assertEq(SettlementLegFacet(address(diamond)).getParkedLenderLeg(loanId).amount, 0, "nothing set aside");
    }

    /// @dev Being listed shortens no wait and opens no lock.
    function test_listedBorrower_waitAndLockStand() public {
        _addToVault(borrower, mockERC20, _due());
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).lock();
        _list(borrower);
        vm.startPrank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrower));
        VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrower));
        VaultRepayFacet(address(diamond)).repayPartialFromVault(loanId, 200 ether);
        vm.stopPrank();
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

    /// @dev Every price read of `asset`, and the health factor, refuse.
    function _refusePrices(address asset) internal {
        address guard = LibTestPriceGuard.guardOf(address(diamond));
        bytes4[7] memory reads = [
            IPriceGuard.getAssetPrice.selector,
            IPriceGuard.getAssetPriceStatus.selector,
            IPriceGuard.tryGetAssetPrice.selector,
            IPriceGuard.getAssetPriceCloseOut.selector,
            IPriceGuard.getAssetPriceAt.selector,
            IPriceGuard.getAssetPriceStatusAt.selector,
            IPriceGuard.tryGetAssetPriceAt.selector
        ];
        for (uint256 i; i < reads.length; ++i) {
            vm.mockCallRevert(guard, abi.encodeWithSelector(reads[i], asset), "price refused");
        }
        vm.mockCallRevert(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector), "hf refused"
        );
    }

    /// @dev One part repayment from each source; both must be accepted.
    function _repayPartsFromBothSources() internal {
        uint256 collateral = _loan().collateralAmount;
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayPartial(loanId, 200 ether);
        VaultRepayFacet(address(diamond)).repayPartialFromVault(loanId, 300 ether);
        vm.stopPrank();
        assertEq(_loan().principal, 500 ether, "both parts applied");
        assertEq(_loan().collateralAmount, collateral, "collateral unchanged");
    }

    function test_partRepayment_readsNoPrice_lendingAsset() public {
        _refusePrices(mockERC20);
        _repayPartsFromBothSources();
    }

    function test_partRepayment_readsNoPrice_collateralAsset() public {
        _refusePrices(mockCollateralERC20);
        _repayPartsFromBothSources();
    }

    /// @dev Over any amount and either source: what the preview accepts, the
    ///      step takes, the debt falls by exactly that part and the collateral
    ///      stays where it is; what the preview refuses, the step refuses.
    /// @custom:spec PRC-340 extra
    function testFuzz_partRepayment_debtFalls_collateralStays(uint256 part, uint32 waited, bool fromVault) public {
        part = bound(part, 0, 1_100 ether);
        vm.warp(block.timestamp + bound(waited, 0, 80 days));
        _refusePrices(mockERC20);
        _refusePrices(mockCollateralERC20);
        _addToVault(borrower, mockERC20, 200 ether);
        // The added balance waits like any other; the wait is not under test.
        vm.warp(block.timestamp + 1 days);

        bytes memory refusal = RepayPeriodicFacet(address(diamond)).previewPartialRepay(loanId, part, address(this)).refusal;
        LibVaipakam.Loan memory before = _loan();
        uint256 dueBefore = _due();
        uint256 heldBefore = IERC20(mockCollateralERC20).balanceOf(_vault(borrower));

        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        if (refusal.length != 0) vm.expectRevert(refusal);
        if (fromVault) VaultRepayFacet(address(diamond)).repayPartialFromVault(loanId, part);
        else RepayFacet(address(diamond)).repayPartial(loanId, part);
        vm.stopPrank();

        uint256 applied = refusal.length == 0 ? part : 0;
        assertEq(_loan().principal, before.principal - applied, "the debt falls by the part");
        if (applied != 0) assertLt(_due(), dueBefore, "less is due");
        assertEq(_loan().collateralAmount, before.collateralAmount, "collateral unchanged");
        assertEq(IERC20(mockCollateralERC20).balanceOf(_vault(borrower)), heldBefore, "collateral stays in the vault");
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

    /// @dev PLT-041: the vault route needs no price either, missing or
    ///      not vouched for; the figures are logged as not read.
    function test_addCollateralFromVault_openWithoutAPrice() public {
        _addToVault(borrower, mockCollateralERC20, 500 ether);
        bytes4[2] memory errs = [OracleFacet.NoPriceFeed.selector, OracleFacet.OraclePriceDivergence.selector];
        for (uint256 i; i < errs.length; ++i) {
            uint256 before = _loan().collateralAmount;
            bytes memory err = abi.encodeWithSelector(errs[i]);
            vm.mockCallRevert(address(diamond), abi.encodeWithSelector(OracleFacet.getAssetPrice.selector), err);
            vm.mockCallRevert(address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector), err);
            vm.expectEmit(true, true, false, true, address(diamond));
            emit AddCollateralFacet.CollateralAdded(loanId, borrower, 100 ether, before + 100 ether, 0, 0, false);
            vm.prank(borrower);
            AddCollateralFacet(address(diamond)).addCollateralFromVault(loanId, 100 ether);
            assertEq(_loan().collateralAmount, before + 100 ether);
        }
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
        vm.recordLogs();
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(rental);
        // The treasury's part of the rent leaves the renter's vault by itself.
        (uint256 splits, uint256 moves) = _feeNamesLoan(rental, ITreasuryFeeHost.FeeKind.Interest);
        // A rental's share is the treasury's whole: no part feeds the reserve.
        assertEq(splits, 0, "not split with the reserve");
        assertEq(moves, 1, "one movement out of the vault");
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
        vm.recordLogs();
        vm.prank(borrower);
        PrecloseFacet(address(diamond)).precloseDirect(rental);
        // The treasury's part of the rent leaves the renter's vault by itself.
        (uint256 splits, uint256 moves) = _feeNamesLoan(rental, ITreasuryFeeHost.FeeKind.Interest);
        // A rental's share is the treasury's whole: no part feeds the reserve.
        assertEq(splits, 0, "not split with the reserve");
        assertEq(moves, 1, "one movement out of the vault");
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

    function _hostGrant(address user, address asset, uint256 tokenId, uint8 lienClass, uint256 ref)
        internal
        returns (bytes memory err)
    {
        VaultOutflowTypes.Grant memory g = VaultOutflowTypes.Grant({
            kind: VaultOutflowTypes.AssetKind.ERC721,
            asset: asset,
            tokenId: tokenId,
            amount: 1,
            spender: makeAddr("conduit"),
            class_: VaultOutflowTypes.GrantClass.Conduit,
            lienClass: lienClass,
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
        err = _hostGrant(borrower, mockNft721, 1, LibVaultLienTypes.COLLATERAL, 0);
        assertEq(
            err,
            abi.encodeWithSelector(IVaipakamErrors.GrantLoanUnnamed.selector, uint8(VaultOutflowTypes.GrantClass.Conduit)),
            "a grant must name what it is for"
        );
    }

    /// @dev The listing of an NFT collateral by its prepay route opens a
    ///      conduit grant over the loan's collateral: a holder step by shape,
    ///      so it waits while newly held. A grant over an offer's own
    ///      stake (its pre-loan listing) names no loan, whatever its number.
    function test_shape_listingGrantOverTheCollateral_waits() public {
        uint256 id2 = _createSecondLoan();
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(id2);
        l.collateralAssetType = LibVaipakam.AssetType.ERC721;
        l.collateralAsset = mockNft721;
        l.collateralTokenId = 7;
        TestMutatorFacet(address(diamond)).setLoan(id2, l);

        bytes memory err = _hostGrant(borrower, mockNft721, 7, LibVaultLienTypes.COLLATERAL, id2);
        assertEq(err, _newlyHeld(id2), "the loan's collateral: waits");
        err = _hostGrant(borrower, mockNft721, 7, LibVaultLienTypes.OFFER_PRINCIPAL, id2);
        assertFalse(_isNewlyHeld(err), "an offer of the same number: not this loan's");

        vm.warp(_opensAt(id2));
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).lock();
        err = _hostGrant(borrower, mockNft721, 7, LibVaultLienTypes.COLLATERAL, id2);
        assertEq(err, abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrower), "lock refuses");
    }

    /// @dev A listing grant names its offer. A basket loan may carry the same
    ///      number, and it never holds an NFT, so the grant is not its step.
    function test_shape_listingGrantUnderABasketLoansNumber_isNotItsStep() public {
        uint256 id2 = _createSecondLoan();
        vm.store(address(diamond), LibTestStorageSlots.loanBasketLegsLength(id2), bytes32(uint256(2)));
        bytes memory err = _hostGrant(borrower, mockNft721, 7, LibVaultLienTypes.OFFER_PRINCIPAL, id2);
        // The holder rule let it pass; the policy then asks for the offer's lien.
        assertEq(bytes4(err), VaultOutflowFacet.LienDoesNotCover.selector, "reached the lien check");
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

    /// @dev Without protected mode, the wait is the delay in the withdrawal
    ///      settings contract: the one figure the guard, the getter and the
    ///      settings view all give, held between 12 and 72 hours.
    function test_delay_isTheSettingsContractsFigure_everywhere() public {
        OutflowLimitFacet host = OutflowLimitFacet(address(diamond));
        assertEq(host.withdrawalDelayOf(borrower), 24 hours, "the usual figure");

        LibTestOutflowLimit.setDelay(address(diamond), 48 hours);
        assertEq(host.withdrawalDelayOf(borrower), 48 hours, "the figure as it stands");
        (, IOutflowLimitConfig.Limits memory l) = OutflowLimitViewFacet(address(diamond)).outflowLimits();
        assertEq(l.delay, 48 hours, "the settings view gives the same");
        uint256 id2 = _createSecondLoan();
        assertEq(_opensAt(id2), vm.getBlockTimestamp() + 48 hours, "the guard waits the same");

        LibTestOutflowLimit.setDelay(address(diamond), 1 hours);
        assertEq(host.withdrawalDelayOf(borrower), 12 hours, "never under 12 hours");
        LibTestOutflowLimit.setDelay(address(diamond), 400 hours);
        assertEq(host.withdrawalDelayOf(borrower), 72 hours, "never over 72 hours");

        LibTestOutflowLimit.setDelay(address(diamond), 48 hours);
        LibTestProtection.enable(address(diamond), borrower, 3 days);
        assertEq(host.withdrawalDelayOf(borrower), 3 days, "the account's own delay when in force");
    }

    /// @dev With no settings contract named the wait is 24 hours; with one
    ///      that does not answer it is the longest, never none.
    function test_delay_settingsMissingOrSilent() public {
        OutflowLimitFacet host = OutflowLimitFacet(address(diamond));
        LibTestOutflowLimit.point(address(diamond), address(0));
        assertEq(host.withdrawalDelayOf(borrower), 24 hours, "none named");
        LibTestOutflowLimit.point(address(diamond), address(mockERC20));
        assertEq(host.withdrawalDelayOf(borrower), 72 hours, "one that does not answer");
        uint256 id2 = _createSecondLoan();
        assertEq(_opensAt(id2), vm.getBlockTimestamp() + 72 hours, "the guard waits the longest");
    }

    /// @dev The Diamond keeps no second copy of the delay to set.
    function test_delay_hasNoSetterOnTheDiamond() public {
        (bool ok, bytes memory err) =
            address(diamond).call(abi.encodeWithSignature("setWithdrawalDelay(uint256)", uint256(48 hours)));
        assertFalse(ok);
        assertEq(bytes4(err), bytes4(keccak256("FunctionDoesNotExist()")));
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
