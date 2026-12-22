// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/// @title VaultCreationInAPauseTest
/// @notice VLT-202 with PLT-041: in a pause a vault is created only for the
///         payer of a step the pause keeps open. A borrower-side holder with
///         no vault of their own repays in a pause; and a flagged one.
contract VaultCreationInAPauseTest is SetupTest {
    uint256 internal loanId;
    address internal holder = makeAddr("newBorrowerHolder");

    function setUp() public {
        setupHelper();
        mockOraclePrice(mockERC20, 1e8, 8);
        mockOraclePrice(mockCollateralERC20, 1e8, 8);
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: 1000 ether,
                interestRateBps: 1200,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 5000 ether,
                durationDays: 90,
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
        loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);

        // The borrower side moves to a wallet that has never had a vault.
        uint256 tokenId = LoanFacet(address(diamond)).getLoanDetails(loanId).borrowerTokenId;
        LibTestPositionNFT.waitOutCooldown(address(diamond), tokenId);
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).transferFrom(borrower, holder, tokenId);
        assertEq(VaultFactoryFacet(address(diamond)).getUserVaultAddress(holder), address(0), "fixture: no vault yet");

        vm.warp(vm.getBlockTimestamp() + 10 days);
        ERC20Mock(mockERC20).mint(holder, 2000 ether);
        vm.prank(holder);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
    }

    function _status() internal view returns (LibVaipakam.LoanStatus) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId).status;
    }

    /// @notice A borrower's first repayment in a pause goes through; the vault
    ///         it creates is the payer's own.
    /// @custom:spec VLT-202 extra
    function test_vlt202_aBorrowersFirstRepaymentInAPause() public {
        AdminFacet(address(diamond)).pause();
        vm.prank(holder);
        RepayFacet(address(diamond)).repayLoan(loanId);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Repaid), "repaid in the pause");
        address v = VaultFactoryFacet(address(diamond)).getUserVaultAddress(holder);
        // The repayment's payout to the borrower position creates the
        // payer's own vault: the payer is the step's caller.
        assertTrue(v != address(0) && v.code.length > 0, "the payer's own vault, recorded under the payer");
    }

    /// @notice A flagged borrower-side holder with no vault repays: the
    ///         repayment goes through (PLT-041 holds for a flagged caller's
    ///         repayment) and no vault is created for the flagged wallet.
    /// @custom:spec VLT-202 extra
    function test_vlt202_aFlaggedPayersRepaymentCreatesNoVault() public {
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(holder, true);
        vm.prank(holder);
        RepayFacet(address(diamond)).repayLoan(loanId);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Repaid), "repaid");
        assertEq(VaultFactoryFacet(address(diamond)).getUserVaultAddress(holder), address(0), "no vault for a flagged wallet");
    }

    /// @dev Moves the lender side to `to`, a wallet with no vault.
    function _lenderSideTo(address to) internal {
        uint256 tokenId = LoanFacet(address(diamond)).getLoanDetails(loanId).lenderTokenId;
        LibTestPositionNFT.waitOutCooldown(address(diamond), tokenId);
        vm.prank(lender);
        LibTestPositionNFT.core(address(diamond)).transferFrom(lender, to, tokenId);
        assertEq(VaultFactoryFacet(address(diamond)).getUserVaultAddress(to), address(0), "fixture: no vault yet");
    }

    /// @notice Interim condition on #4267 (design ruling 2026-12-06): the
    ///         creation refusals never make a payment revert. A repayment to
    ///         a lender-side holder with no vault still completes, and the
    ///         payout creates the payee's vault as before. Untagged: this pins
    ///         the interim behaviour, not VLT-202 or VLT-034. #4302 replaces it
    ///         with the held payout, and this test with its own.
    function test_interim4302_aRepaymentToAVaultlessHolderStillCompletes() public {
        address payee = makeAddr("vaultlessLenderHolder");
        _lenderSideTo(payee);
        vm.prank(holder);
        RepayFacet(address(diamond)).repayLoan(loanId);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Repaid), "repaid");
        assertTrue(VaultFactoryFacet(address(diamond)).getUserVaultAddress(payee) != address(0), "the payee's vault, as before");
    }

    /// @notice The same in a pause: the payee is not the step's caller, and
    ///         the repayment still completes. Untagged, interim until #4302.
    function test_interim4302_aRepaymentToAVaultlessHolderCompletesInAPause() public {
        address payee = makeAddr("vaultlessLenderHolderInAPause");
        _lenderSideTo(payee);
        AdminFacet(address(diamond)).pause();
        vm.prank(holder);
        RepayFacet(address(diamond)).repayLoan(loanId);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Repaid), "repaid in the pause");
    }
}
