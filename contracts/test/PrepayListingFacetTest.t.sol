// test/PrepayListingFacetTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {LibPositionNFT} from "../src/libraries/LibPositionNFT.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibAccessControl} from "../src/libraries/LibAccessControl.sol";
import {PrepayListingFacet} from "../src/facets/PrepayListingFacet.sol";
import {IVaipakamPrepayContext} from "../src/seaport/IVaipakamPrepayContext.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibTestListingExecutor} from "./helpers/LibTestListingExecutor.sol";

/// @notice Integration tests for the diamond-side `PrepayListingFacet`
///         (T-086 step 5). Exercises:
///           - `setCollateralListingExecutor` / `getCollateralListingExecutor`
///             admin surface.
///           - `executorFinalizePrepaySale` privileged-caller gate
///             (msg.sender == storedExecutor) + happy-path split and
///             state mutation (#2876).
///
///         The view path (`getPrepayContext`) is exercised end-to-end
///         in the executor's unit tests via a mock diamond; here we
///         confirm the real diamond's implementation also returns
///         sensible values when the loan record is scaffolded.
contract PrepayListingFacetTest is SetupTest {
    address internal mockExecutor;
    address internal mockExecutor2;
    address internal someOtherUser;
    address internal _scLender;
    address internal _scBorrower;

    uint256 internal constant TEST_LOAN_ID = 9_876;

    function setUp() public {
        setupHelper();
        mockExecutor = makeAddr("collateralListingExecutorMock");
        mockExecutor2 = makeAddr("collateralListingExecutorMock2");
        someOtherUser = makeAddr("someOtherUser");
        _scLender = makeAddr("plf_lender");
        _scBorrower = makeAddr("plf_borrower");
    }

    // ─── Admin setter / getter ──────────────────────────────────────────

    function test_setCollateralListingExecutor_revertsForNonAdmin() public {
        LibTestListingExecutor.bindTo(mockExecutor, address(diamond));
        vm.prank(someOtherUser);
        vm.expectRevert(); // LibAccessControl.AccessControlUnauthorizedAccount
        PrepayListingFacet(address(diamond)).setCollateralListingExecutor(mockExecutor);
    }

    function test_setCollateralListingExecutor_happyPath() public {
        // SetupTest grants ADMIN_ROLE to `owner` via the initialize
        // call; that's the address we prank.
        LibTestListingExecutor.bindTo(mockExecutor, address(diamond));
        vm.prank(owner);
        PrepayListingFacet(address(diamond)).setCollateralListingExecutor(mockExecutor);
        assertEq(
            PrepayListingFacet(address(diamond)).getCollateralListingExecutor(),
            mockExecutor,
            "executor address round-trips through storage"
        );
    }

    function test_setCollateralListingExecutor_rotation() public {
        LibTestListingExecutor.bindTo(mockExecutor, address(diamond));
        vm.prank(owner);
        PrepayListingFacet(address(diamond)).setCollateralListingExecutor(mockExecutor);

        LibTestListingExecutor.bindTo(mockExecutor2, address(diamond));
        vm.prank(owner);
        PrepayListingFacet(address(diamond)).setCollateralListingExecutor(mockExecutor2);

        assertEq(
            PrepayListingFacet(address(diamond)).getCollateralListingExecutor(),
            mockExecutor2,
            "rotation overwrites the previous executor"
        );
    }

    function test_setCollateralListingExecutor_revertsForZero() public {
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(PrepayListingFacet.CollateralListingExecutorInvalid.selector, address(0))
        );
        PrepayListingFacet(address(diamond)).setCollateralListingExecutor(address(0));
    }

    function test_setCollateralListingExecutor_revertsForCodelessAddress() public {
        address eoa = makeAddr("plainWallet");
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(PrepayListingFacet.CollateralListingExecutorInvalid.selector, eoa)
        );
        PrepayListingFacet(address(diamond)).setCollateralListingExecutor(eoa);
    }

    function test_setCollateralListingExecutor_revertsWhenBoundElsewhere() public {
        address other = makeAddr("otherDiamondExecutor");
        LibTestListingExecutor.bindTo(other, makeAddr("someOtherDiamond"));
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(PrepayListingFacet.CollateralListingExecutorInvalid.selector, other)
        );
        PrepayListingFacet(address(diamond)).setCollateralListingExecutor(other);
    }

    function test_setCollateralListingExecutor_revertsWithoutBindingGetter() public {
        address stub = makeAddr("noGetter");
        vm.etch(stub, hex"00");
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(PrepayListingFacet.CollateralListingExecutorInvalid.selector, stub)
        );
        PrepayListingFacet(address(diamond)).setCollateralListingExecutor(stub);
    }

    // ─── executorFinalizePrepaySale ─────────────────────────────────────

    function test_executorFinalizePrepaySale_revertsExecutorNotSet() public {
        // No executor configured (default address(0)).
        vm.prank(mockExecutor);
        vm.expectRevert(PrepayListingFacet.ExecutorNotSet.selector);
        PrepayListingFacet(address(diamond)).executorFinalizePrepaySale(TEST_LOAN_ID, 0);
    }

    function test_executorFinalizePrepaySale_revertsNotExecutor() public {
        LibTestListingExecutor.bindTo(mockExecutor, address(diamond));
        vm.prank(owner);
        PrepayListingFacet(address(diamond)).setCollateralListingExecutor(mockExecutor);

        vm.prank(someOtherUser);
        vm.expectRevert(
            abi.encodeWithSelector(
                PrepayListingFacet.NotExecutor.selector,
                someOtherUser,
                mockExecutor
            )
        );
        PrepayListingFacet(address(diamond)).executorFinalizePrepaySale(TEST_LOAN_ID, 0);
    }

    function test_executorFinalizePrepaySale_revertsIfLoanNotActive() public {
        LibTestListingExecutor.bindTo(mockExecutor, address(diamond));
        vm.prank(owner);
        PrepayListingFacet(address(diamond)).setCollateralListingExecutor(mockExecutor);

        // Scaffold a loan in Settled status — finalize should refuse.
        _scaffoldLoan(TEST_LOAN_ID, LibVaipakam.LoanStatus.Settled);

        vm.prank(mockExecutor);
        vm.expectRevert(
            abi.encodeWithSelector(
                PrepayListingFacet.PrepayLoanNotActive.selector,
                TEST_LOAN_ID,
                LibVaipakam.LoanStatus.Settled
            )
        );
        PrepayListingFacet(address(diamond)).executorFinalizePrepaySale(TEST_LOAN_ID, 0);
    }

    function test_executorFinalizePrepaySale_happyPath() public {
        LibTestListingExecutor.bindTo(mockExecutor, address(diamond));
        vm.prank(owner);
        PrepayListingFacet(address(diamond)).setCollateralListingExecutor(mockExecutor);

        // Scaffold an Active loan with the minimal fields the
        // finalization callback touches.
        _scaffoldLoan(TEST_LOAN_ID, LibVaipakam.LoanStatus.Active);
        // A real loan's two sides opened it from their vaults.
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(_scLender);
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(_scBorrower);

        // #2876 — the buyer's proceeds leg paid the Diamond: the floor (what
        // a repayment now owes the lender and the treasury) plus 3 ether.
        IVaipakamPrepayContext.PrepayContext memory pctx =
            IVaipakamPrepayContext(address(diamond)).getPrepayContext(TEST_LOAN_ID, block.timestamp);
        uint256 proceeds = pctx.lenderLeg + pctx.treasuryLeg + 3 ether;
        ERC20Mock(mockERC20).mint(address(diamond), proceeds);

        vm.prank(mockExecutor);
        PrepayListingFacet(address(diamond)).executorFinalizePrepaySale(TEST_LOAN_ID, proceeds);

        // The sale closes the loan as a repayment: the lender's due waits in
        // the stored lender's vault for the claim, and the borrower holder's
        // wallet takes everything above the floor.
        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(_scLender);
        assertEq(IERC20(mockERC20).balanceOf(lenderVault), pctx.lenderLeg, "lender's due in the lender vault");
        assertEq(IERC20(mockERC20).balanceOf(_scLender), 0, "nothing paid to the lender wallet at the sale");
        (, uint256 owed, bool claimed) = ClaimViewFacet(address(diamond)).getClaimableAmount(TEST_LOAN_ID, true);
        assertEq(owed, pctx.lenderLeg, "the lender's claim names its due");
        assertFalse(claimed, "the lender has not claimed yet");
        // #3629 — the remainder is held for the borrower position's claim in
        // the borrower's vault, never paid to a wallet at the sale.
        assertEq(IERC20(mockERC20).balanceOf(_scBorrower), 0, "nothing paid to the borrower wallet at the sale");
        assertEq(
            IERC20(mockERC20).balanceOf(VaultFactoryFacet(address(diamond)).getUserVaultAddress(_scBorrower)),
            3 ether,
            "the remainder waits in the borrower vault"
        );

        LibVaipakam.Loan memory readBack = _readLoan(TEST_LOAN_ID);
        assertEq(
            uint256(readBack.status),
            uint256(LibVaipakam.LoanStatus.Repaid),
            "loan transitioned to Repaid"
        );
    }

    /// @notice The sold collateral leaves the borrower's vault through the
    ///         marketplace conduit, so the settlement records its outflow:
    ///         the tracked holding drops by the sold quantity.
    function test_executorFinalizePrepaySale_debitsTheSoldCollateral() public {
        LibTestListingExecutor.bindTo(mockExecutor, address(diamond));
        vm.prank(owner);
        PrepayListingFacet(address(diamond)).setCollateralListingExecutor(mockExecutor);
        address nftAsset = makeAddr("collateralNft");
        LibVaipakam.Loan memory loan = _baseLoan(TEST_LOAN_ID, LibVaipakam.LoanStatus.Active);
        loan.collateralAssetType = LibVaipakam.AssetType.ERC1155;
        loan.collateralAsset = nftAsset;
        loan.collateralTokenId = 5;
        loan.collateralQuantity = 4;
        _installLoan(loan);
        // #4143 — the balance record lives in the borrower's vault, so the
        // hand-built loan needs that vault before its holding is written.
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(_scBorrower);
        TestMutatorFacet(address(diamond)).setTrackedHoldingRaw(_scBorrower, nftAsset, 5, 6);
        TestMutatorFacet(address(diamond)).setLoanCollateralLienRaw(
            TEST_LOAN_ID, _scBorrower, nftAsset, 5, 4, LibVaipakam.AssetType.ERC1155
        );

        IVaipakamPrepayContext.PrepayContext memory pctx =
            IVaipakamPrepayContext(address(diamond)).getPrepayContext(TEST_LOAN_ID, block.timestamp);
        uint256 proceeds = pctx.lenderLeg + pctx.treasuryLeg;
        ERC20Mock(mockERC20).mint(address(diamond), proceeds);
        vm.prank(mockExecutor);
        PrepayListingFacet(address(diamond)).executorFinalizePrepaySale(TEST_LOAN_ID, proceeds);

        assertEq(
            VaultFactoryFacet(address(diamond)).getTrackedHolding(_scBorrower, nftAsset, 5),
            2,
            "only the sold quantity left the tracked holding"
        );
    }

    // ─── Internal helpers ───────────────────────────────────────────────

    function _scaffoldLoan(uint256 id, LibVaipakam.LoanStatus status) internal {
        _installLoan(_baseLoan(id, status));
    }

    function _baseLoan(uint256 id, LibVaipakam.LoanStatus status)
        internal
        view
        returns (LibVaipakam.Loan memory loan)
    {
        loan.id = id;
        loan.lender = _scLender;
        loan.borrower = _scBorrower;
        loan.status = status;
        loan.principal = 100e18;
        loan.principalAsset = mockERC20;
        loan.lenderTokenId = 91_001;
        loan.borrowerTokenId = 91_002;
        loan.interestRateBps = 1_200;
        loan.startTime = uint64(block.timestamp);
        loan.durationDays = 30;
    }

    /// @dev #2876 — the settlement resolves the live position holders, so the
    ///      two position NFTs exist. LibVPFIDiscount on a loan with no LIF
    ///      state is a no-op. #3205 — posting a loan-keyed listing opens the
    ///      borrower position's route; its sale completes only through that
    ///      route, unmoved.
    function _installLoan(LibVaipakam.Loan memory loan) internal {
        TestMutatorFacet(address(diamond)).setLoan(loan.id, loan);
        TestMutatorFacet(address(diamond)).mintNFTRaw(_scLender, loan.lenderTokenId);
        TestMutatorFacet(address(diamond)).mintNFTRaw(_scBorrower, loan.borrowerTokenId);
        TestMutatorFacet(address(diamond)).lockNFTRaw(loan.borrowerTokenId, LibPositionNFT.RouteReason.PrepayCollateralListing);
    }

    function _readLoan(uint256 id) internal view returns (LibVaipakam.Loan memory loan) {
        // Use the LoanFacet getter exposed by SetupTest's cut.
        // Imports inherited via SetupTest.
        bytes memory data = abi.encodeWithSignature("getLoanDetails(uint256)", id);
        (bool ok, bytes memory ret) = address(diamond).staticcall(data);
        require(ok, "getLoanDetails failed");
        loan = abi.decode(ret, (LibVaipakam.Loan));
    }
}
