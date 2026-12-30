// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {PositionNFT} from "../src/PositionNFT.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {OfferPriceGuardFacet} from "../src/facets/OfferPriceGuardFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title  RetiredAccountAuthorityTest
 * @notice #3526 — after a protected-account replacement retires a wallet:
 *         - the old wallet cannot unlock its position NFTs, cannot move them
 *           (directly or through an operator it approved before), and the
 *           Diamond's transfer check refuses any move out of the account
 *           except to the replacement wallet;
 *         - anyone can move the retired account's tokens to the replacement
 *           wallet, which the NFT contract confirms from the account's own
 *           vault, even while the holder lock is on;
 *         - every position action follows the manager rule: the replacement
 *           wallet may act, the retired wallet may not, and a repayment and a
 *           claim credit the replacement side;
 *         - the self-dealing exclusion compares managers.
 */
contract RetiredAccountAuthorityTest is SetupTest {
    uint256 internal constant PRINCIPAL = 1000 ether;
    uint256 internal constant COLLATERAL = 2000 ether;
    uint32 internal constant DELAY = 2 days;

    event PositionRecovered(address indexed from, address indexed to, uint256 indexed tokenId, address by);

    function setUp() public {
        setupHelper();
    }

    function _core() internal view returns (PositionNFT) {
        return LibTestPositionNFT.core(address(diamond));
    }

    function _offer(address creator) internal returns (uint256 offerId) {
        vm.prank(creator);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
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
                allowsPartialRepay: false,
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
                lifecycleFlex: 0,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );
    }

    function _openLoan() internal returns (uint256 loanId) {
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
        loanId = _signAndAcceptOffer(borrower, borrowerPk, _offer(lender));
    }

    function _loan(uint256 loanId) internal view returns (LibVaipakam.Loan memory) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId);
    }

    /// @dev `holder` hands its account to `nominee` after the delay.
    function _retire(address holder, address nominee) internal {
        LibTestProtection.enable(address(diamond), holder, DELAY);
        LibTestProtection.propose(address(diamond), holder, holder, nominee);
        vm.warp(block.timestamp + DELAY);
        LibTestProtection.completeReplacement(address(diamond), holder);
    }

    function _recover(uint256 tokenId) internal {
        address holder = _core().ownerOf(tokenId);
        LibTestProtection.openPositionMove(address(diamond), holder);
        uint256[] memory ids = new uint256[](1);
        ids[0] = tokenId;
        LibTestPositionNFT.waitOutCooldown(address(diamond), tokenId);
        vm.prank(makeAddr("anyone"));
        _core().recover(ids);
    }

    /// @dev An NFT rental of `mockNft721` #1 at 10 per day for 30 days,
    ///      prepaid in `mockERC20` from the borrower's vault.
    function _openRental() internal returns (uint256 loanId) {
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
        loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);
    }

    function _prepayVaultBal() internal returns (uint256) {
        return ERC20(mockERC20).balanceOf(VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower));
    }

    /// After a replacement retires a rental's borrower, its controller may
    /// return the rental, and the rent leaves the STORED borrower's vault,
    /// where the prepay lives (a rental is never consolidated onto the
    /// replacement), never the controller's own vault. A return is servicing
    /// (#4211): it pays only the rent owed, so the lock on the retired
    /// account does not refuse it.
    function test_controllerRepaysARentalFromTheStoredBorrowersPrepay() public {
        uint256 loanId = _openRental();
        address nominee = makeAddr("borrowerReplacement");
        _retire(borrower, nominee);
        uint256 before = _prepayVaultBal();
        vm.warp(_loan(loanId).startTime + 5 days + 1);
        vm.prank(nominee);
        RepayFacet(address(diamond)).repayLoan(loanId);
        assertEq(before - _prepayVaultBal(), 60, "6 used days from the prepay");
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Repaid));
    }

    /// Rent paid AHEAD is a step at the holder's own choice (VLT-157), and a
    /// replaced account's new wallet gives the holder's authority (VLT-455):
    /// it settles the day from the renter's own prepaid amount, never from its
    /// own vault. The replaced wallet can't, nor can the new one while the
    /// account is locked.
    function test_controllerPaysARentalDayFromTheStoredBorrowersPrepay() public {
        uint256 loanId = _openRental();
        address nominee = makeAddr("borrowerReplacement");
        _retire(borrower, nominee);
        uint256 before = _prepayVaultBal();
        LibTestProtection.lock(address(diamond), borrower, nominee);
        vm.prank(nominee);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrower));
        RepayFacet(address(diamond)).repayPartial(loanId, 1);
        // A new wallet waits the delay out before it may ask to unlock.
        vm.warp(vm.getBlockTimestamp() + DELAY);
        LibTestProtection.unlock(address(diamond), borrower, DELAY);
        vm.prank(borrower);
        vm.expectRevert();
        RepayFacet(address(diamond)).repayPartial(loanId, 1);
        assertEq(_prepayVaultBal(), before, "nothing left the prepay");

        uint256 rentLeft = _loan(loanId).prepayAmount;
        vm.prank(nominee);
        RepayFacet(address(diamond)).repayPartial(loanId, 1);
        assertEq(before - _prepayVaultBal(), 10, "one day's rent, the treasury's part included");
        assertEq(rentLeft - _loan(loanId).prepayAmount, 10, "one day fewer to pay for");
        assertEq(_loan(loanId).durationDays, 30, "the agreed term stands");
    }

    /// The core finds each holder's vault where the factory creates it.
    function test_coreFindsTheVaultTheFactoryCreates() public {
        address vault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        assertEq(_core().vaultOf(lender), vault, "predicted vault");
        (bool retired, address replacement) = _core().retiredRecordOf(lender);
        assertFalse(retired, "a vault with no replacement is not retired");
        assertEq(replacement, address(0));
    }

    /// The retired wallet can neither unlock nor move its positions, by any
    /// route, and the Diamond refuses a move out of the account to anyone but
    /// the replacement wallet.
    function test_retiredWalletCannotUnlockOrMovePositions() public {
        uint256 loanId = _openLoan();
        uint256 tokenId = _loan(loanId).borrowerTokenId;
        address operator = makeAddr("operatorApprovedBefore");
        address attacker = makeAddr("attacker");
        // A token approval given before retirement (#3721: per token only).
        vm.prank(borrower);
        _core().approve(operator, tokenId);

        address nominee = makeAddr("borrowerReplacement");
        _retire(borrower, nominee);
        (bool retired, address replacement) = _core().retiredRecordOf(borrower);
        assertTrue(retired, "core reads the retirement from the vault");
        assertEq(replacement, nominee, "and the replacement wallet");

        // No unlock: the request is refused, so nothing matures for a keeper.
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(PositionNFT.HolderRetired.selector, borrower));
        _core().requestUnlock();
        vm.warp(block.timestamp + 30 days);
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(PositionNFT.HolderVaultDecides.selector, borrower));
        _core().executeUnlock(borrower);

        // No move by the wallet or by its earlier operator.
        LibTestPositionNFT.waitOutCooldown(address(diamond), tokenId);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(PositionNFT.HolderHeldByVault.selector, borrower));
        _core().transferFrom(borrower, attacker, tokenId);
        vm.prank(operator);
        vm.expectRevert();
        _core().transferFrom(borrower, attacker, tokenId);

        // The Diamond's own check refuses the move out, whatever the core does.
        vm.prank(address(_core()));
        vm.expectRevert(
            abi.encodeWithSelector(VaipakamNFTFacet.TransferFromRetiredAccount.selector, borrower, attacker)
        );
        VaipakamNFTFacet(address(diamond)).checkPositionTransfer(operator, borrower, attacker, tokenId);

        assertEq(_core().ownerOf(tokenId), borrower, "still with the account");
    }

    /// Anyone moves a retired account's token to the replacement wallet, while
    /// the holder lock is on; a token of a holder that is not retired cannot
    /// be moved this way.
    function test_anyoneRecoversARetiredTokenToTheReplacement() public {
        uint256 loanId = _openLoan();
        LibVaipakam.Loan memory l = _loan(loanId);
        address nominee = makeAddr("borrowerReplacement");
        _retire(borrower, nominee);
        (bool held,, bool byVault,) = _core().holdOf(borrower);
        assertTrue(held && byVault, "the replacement holds the old wallet's tokens");

        uint256[] memory ids = new uint256[](1);
        ids[0] = l.borrowerTokenId;
        LibTestProtection.openPositionMove(address(diamond), borrower);
        LibTestPositionNFT.waitOutCooldown(address(diamond), l.borrowerTokenId);
        address anyone = makeAddr("anyone");
        vm.expectEmit(true, true, true, true, address(_core()));
        emit PositionRecovered(borrower, nominee, l.borrowerTokenId, anyone);
        vm.prank(anyone);
        _core().recover(ids);
        assertEq(_core().ownerOf(l.borrowerTokenId), nominee, "with the replacement wallet");

        ids[0] = l.lenderTokenId;
        vm.expectRevert(abi.encodeWithSelector(PositionNFT.HolderNotRetired.selector, lender));
        _core().recover(ids);
    }

    /// Without any recovery, the replacement wallet acts for the account and
    /// the retired wallet does not; the payout stays with the account.
    function test_controllerClaimsForARetiredLender_oldWalletCannot() public {
        uint256 loanId = _openLoan();
        address nominee = makeAddr("lenderReplacement");
        _retire(lender, nominee);

        vm.warp(block.timestamp + 10 days);
        vm.startPrank(borrower);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();

        uint256 walletBefore = ERC20(mockERC20).balanceOf(lender);
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        vm.prank(nominee);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertEq(ERC20(mockERC20).balanceOf(lender), walletBefore, "nothing to the retired wallet");
    }

    /// After recovery the replacement wallet is the holder: the repayment and
    /// the claim credit it, and nothing reaches the retired wallet.
    function test_afterRecoveryRepaymentAndClaimCreditTheReplacement() public {
        uint256 loanId = _openLoan();
        uint256 lenderTokenId = _loan(loanId).lenderTokenId;
        address nominee = makeAddr("lenderReplacement");
        _retire(lender, nominee);
        _recover(lenderTokenId);

        uint256 lenderWallet = ERC20(mockERC20).balanceOf(lender);
        uint256 lenderHeld = VaultDepositoryFacet(address(diamond)).getDepositoryHolding(lender, mockERC20, 0);
        vm.warp(block.timestamp + 10 days);
        vm.startPrank(borrower);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        vm.prank(nominee);
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        uint256 nomineeGot = ERC20(mockERC20).balanceOf(nominee)
            + VaultDepositoryFacet(address(diamond)).getDepositoryHolding(nominee, mockERC20, 0);
        assertGe(nomineeGot, PRINCIPAL, "principal and interest reached the replacement side");
        assertEq(ERC20(mockERC20).balanceOf(lender), lenderWallet, "nothing to the retired wallet");
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(lender, mockERC20, 0),
            lenderHeld,
            "nothing to the retired account"
        );
    }

    /// The replacement wallet of a retired lender may not repay that loan.
    function test_controllerOfTheLenderCannotRepay() public {
        uint256 loanId = _openLoan();
        address nominee = makeAddr("lenderReplacement");
        _retire(lender, nominee);
        deal(mockERC20, nominee, 2 * PRINCIPAL);
        vm.startPrank(nominee);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.expectRevert(IVaipakamErrors.LenderCannotRepayOwnLoan.selector);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
    }

    /// The per-loan keeper toggle follows the manager rule.
    function test_loanKeeperToggleIsTheManagers() public {
        uint256 loanId = _openLoan();
        address nominee = makeAddr("borrowerReplacement");
        address keeper = makeAddr("keeper");
        _retire(borrower, nominee);
        vm.prank(borrower);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        ProfileFacet(address(diamond)).setLoanKeeperEnabled(loanId, keeper, true);
        vm.prank(nominee);
        ProfileFacet(address(diamond)).setLoanKeeperEnabled(loanId, keeper, true);
    }

    /// A retired creator's offer can never be accepted, so its creator
    /// settings are refused to the old wallet and to the replacement alike.
    function test_retiredCreatorSettingsRefused() public {
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        vm.prank(lender);
        ERC20(mockERC20).approve(lenderVault, type(uint256).max);
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOraclePrice(mockERC20, 1e8, 8);
        mockOracleLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOraclePrice(mockCollateralERC20, 1e8, 8);
        uint256 offerId = _offer(lender);
        address nominee = makeAddr("lenderReplacement");
        _retire(lender, nominee);
        address keeper = makeAddr("keeper");
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.NotOfferHolder.selector);
        ProfileFacet(address(diamond)).setOfferKeeperEnabled(offerId, keeper, true);
        vm.prank(nominee);
        vm.expectRevert(IVaipakamErrors.NotOfferHolder.selector);
        ProfileFacet(address(diamond)).setOfferKeeperEnabled(offerId, keeper, true);
        // The maker's price-move guard follows the same rule.
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.NotOfferHolder.selector);
        OfferPriceGuardFacet(address(diamond)).setOfferPriceGuard(offerId, 500);
        vm.prank(nominee);
        vm.expectRevert(IVaipakamErrors.NotOfferHolder.selector);
        OfferPriceGuardFacet(address(diamond)).setOfferPriceGuard(offerId, 500);
    }
}
