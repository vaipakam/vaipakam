// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimPartsFacet} from "../src/facets/ClaimPartsFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {SettlementLegFacet} from "../src/facets/SettlementLegFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibSanctionedLock} from "../src/libraries/LibSanctionedLock.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {FeeOnTransferERC20Mock} from "./mocks/FeeOnTransferERC20Mock.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {Vm} from "forge-std/Vm.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {WeirdERC20Mock} from "./mocks/WeirdERC20Mock.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/**
 * @title  ParkEveryLenderLegTest
 * @notice #3396 — every lender leg leaves through SettlementLegFacet: a leg
 *         the token refuses (here, a frozen lender vault) parks in the payer's
 *         vault and the step completes. One cell per entry, each with the
 *         refusing token; the open-loan cells also check that a second park by
 *         the same payer adds to its record, that a different payer gets its
 *         own, that each record is released by its own call, and that the
 *         lender side's terminal claim keeps one for later.
 */
contract ParkEveryLenderLegTest is SetupTest {
    uint256 internal constant LOAN = 1;
    uint256 internal constant LENDER_TOKEN_ID = 7777;
    uint256 internal constant BORROWER_TOKEN_ID = 8888;
    uint256 internal constant PRINCIPAL = 500 ether;
    uint256 internal constant COLLATERAL = 1_000 ether;

    address internal col;
    address internal lVault;
    address internal bVault;
    WeirdERC20Mock internal w;

    function setUp() public {
        setupHelper();
        col = mockCollateralERC20;
    }

    // -- Helpers ------------------------------------------------------------

    function _vault(address user) internal returns (address) {
        return VaultFactoryFacet(address(diamond)).getOrCreateUserVault(user);
    }

    function _bal(address who) internal view returns (uint256) {
        return IERC20(mockERC20).balanceOf(who);
    }

    function _tracked(address user) internal view returns (uint256) {
        return VaultFactoryFacet(address(diamond)).getTrackedHolding(user, mockERC20, 0);
    }

    function _held() internal view returns (uint256 amount) {
        (, amount,,) = ClaimViewFacet(address(diamond)).getHeldForLender(LOAN);
    }

    function _heldLeg(address payer) internal view returns (LibVaipakam.ParkedLeg memory leg, uint256 open) {
        return SettlementLegFacet(address(diamond)).getParkedHeldLeg(LOAN, payer);
    }

    /// @dev An Active zero-rate liquid 30-day ERC-20 loan with real position
    ///      NFTs (as `WeirdErc20MatrixTest` builds it), then the lending asset
    ///      turned into a token that refuses the lender's vault.
    function _scaffold(bool rental) internal {
        TestMutatorFacet(address(diamond)).mintNFTRaw(lender, LENDER_TOKEN_ID);
        TestMutatorFacet(address(diamond)).mintNFTRaw(borrower, BORROWER_TOKEN_ID);
        vm.startPrank(address(diamond));
        VaipakamNFTFacet(address(diamond)).updateNFTStatus(
            LENDER_TOKEN_ID, LOAN, LibVaipakam.LoanPositionStatus.LoanInitiated
        );
        VaipakamNFTFacet(address(diamond)).updateNFTStatus(
            BORROWER_TOKEN_ID, LOAN, LibVaipakam.LoanPositionStatus.LoanInitiated
        );
        vm.stopPrank();

        LibVaipakam.Loan memory l;
        l.id = LOAN;
        l.status = LibVaipakam.LoanStatus.Active;
        l.lender = lender;
        l.borrower = borrower;
        l.principalAsset = mockERC20;
        l.principal = PRINCIPAL;
        l.collateralAsset = col;
        l.collateralAmount = COLLATERAL;
        l.collateralAssetType = LibVaipakam.AssetType.ERC20;
        l.assetType = LibVaipakam.AssetType.ERC20;
        l.interestRateBps = 0;
        l.startTime = uint64(block.timestamp);
        l.durationDays = 30;
        l.lenderTokenId = LENDER_TOKEN_ID;
        l.borrowerTokenId = BORROWER_TOKEN_ID;
        l.liquidationLtvBpsAtInit = 8_500;
        l.allowsPartialRepay = true;
        l.principalLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        l.collateralLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        if (rental) l.prepayAsset = mockERC20;
        TestMutatorFacet(address(diamond)).scaffoldActiveLoan(LOAN, l);

        bVault = _vault(borrower);
        lVault = _vault(lender);
        ERC20Mock(col).mint(bVault, COLLATERAL);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(borrower, col, COLLATERAL);
        TestMutatorFacet(address(diamond)).setLoanCollateralLienRaw(
            LOAN, borrower, col, 0, COLLATERAL, LibVaipakam.AssetType.ERC20
        );
        mockOracleLiquidity(col, LibVaipakam.LiquidityStatus.Liquid);
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);

        vm.etch(mockERC20, address(new WeirdERC20Mock("Weird", "WRD", 18)).code);
        w = WeirdERC20Mock(mockERC20);
        w.setFrozen(lVault, true);
    }

    /// @dev #3268 — a repayment leg's terms on the scaffolded loan.
    function _t(uint256 amount, uint256 principal) internal view returns (LibVaipakam.LegTerms memory) {
        return LibVaipakam.LegTerms(
            LOAN, LENDER_TOKEN_ID, LibVaipakam.LegPurpose.Repayment, mockERC20, amount, principal
        );
    }

    /// @dev Puts `amount` of the lending asset in `user`'s vault, tracked.
    function _fundVault(address user, uint256 amount) internal {
        address v = _vault(user);
        ERC20Mock(mockERC20).mint(v, amount);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(user, mockERC20, _tracked(user) + amount);
    }

    /// @dev Marks the Diamond's guard as held, as it is inside the accept or
    ///      match a refinance completes in (a vault move needs it).
    function _enterGuard() internal {
        bytes32 pos = keccak256(abi.encode(uint256(keccak256("vaipakam.storage.ReentrancyGuard")) - 1))
            & ~bytes32(uint256(0xff));
        vm.store(address(diamond), pos, bytes32(uint256(2)));
    }

    // -- Partial repayment: a held record, accumulated, released ----------

    /// @notice The route itself: a partial repayment the token refuses parks
    ///         in the payer's vault, the loan stays Active with its principal
    ///         reduced, a second one adds to the same record, and the release
    ///         moves the sum into the held store once the token allows it.
    function test_PartialRepay_ParksHeld_AccumulatesThenReleases() public {
        _scaffold(false);
        vm.startPrank(borrower);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit SettlementLegFacet.HeldLegParked(LOAN, borrower, mockERC20, 100 ether, 100 ether);
        RepayFacet(address(diamond)).repayPartial(LOAN, 100 ether);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit SettlementLegFacet.HeldLegParked(LOAN, borrower, mockERC20, 50 ether, 150 ether);
        RepayFacet(address(diamond)).repayPartial(LOAN, 50 ether);
        vm.stopPrank();

        assertEq(uint8(LoanFacet(address(diamond)).getLoanDetails(LOAN).status), uint8(LibVaipakam.LoanStatus.Active));
        assertEq(LoanFacet(address(diamond)).getLoanDetails(LOAN).principal, PRINCIPAL - 150 ether, "principal reduced");
        (LibVaipakam.ParkedLeg memory leg, uint256 open) = _heldLeg(borrower);
        assertEq(leg.payer, borrower, "parked for the borrower as payer");
        assertEq(leg.amount, 150 ether, "the second park adds to the first");
        assertEq(uint8(leg.purpose), uint8(LibVaipakam.LegPurpose.Repayment), "a repayment");
        assertEq(leg.principalPart, 150 ether, "both parks were principal, and it adds up");
        assertEq(open, 1, "one record");
        assertEq(_bal(bVault), 150 ether, "it waits in the borrower's vault");
        assertEq(_bal(lVault), 0, "nothing reached the frozen vault");
        assertEq(_held(), 0, "nothing held yet");

        vm.expectRevert();
        SettlementLegFacet(address(diamond)).releaseParkedHeldLeg(LOAN, borrower);

        w.setFrozen(lVault, false);
        vm.prank(makeAddr("anyone"));
        vm.expectEmit(true, true, false, true, address(diamond));
        emit SettlementLegFacet.HeldLegReleased(LOAN, borrower, 150 ether);
        uint256 arrived = SettlementLegFacet(address(diamond)).releaseParkedHeldLeg(LOAN, borrower);
        assertEq(arrived, 150 ether, "the whole record arrived");
        (leg, open) = _heldLeg(borrower);
        assertEq(leg.amount, 0, "record cleared");
        assertEq(open, 0, "no record open");
        assertEq(_held(), 150 ether, "it joined the held store");
        assertEq(_bal(lVault), 150 ether, "and sits in the lender's vault");

        vm.expectRevert(abi.encodeWithSelector(SettlementLegFacet.NoParkedHeldLeg.selector, LOAN, borrower));
        SettlementLegFacet(address(diamond)).releaseParkedHeldLeg(LOAN, borrower);
    }

    /// @notice A different payer never reverts: it gets its own record, and
    ///         each is released by its own call.
    function test_FromPayer_DifferentPayer_OwnRecord() public {
        _scaffold(false);
        address other = makeAddr("otherPayer");
        _vault(other); // a payment never creates the vault it waits in
        ERC20Mock(mockERC20).mint(other, 40 ether);
        vm.prank(other);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);

        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(LOAN, 100 ether);
        vm.prank(address(diamond));
        bool parked = SettlementLegFacet(address(diamond)).holdLenderFromPayerOrPark(_t(40 ether, 0), other, 0, 0);
        assertTrue(parked, "parked");

        (LibVaipakam.ParkedLeg memory a, uint256 open) = _heldLeg(borrower);
        (LibVaipakam.ParkedLeg memory b,) = _heldLeg(other);
        assertEq(a.amount, 100 ether, "the borrower's record");
        assertEq(b.amount, 40 ether, "the other payer's record");
        assertEq(open, 2, "two records");
        assertEq(_bal(_vault(other)), 40 ether, "it waits in the other payer's vault");

        w.setFrozen(lVault, false);
        SettlementLegFacet(address(diamond)).releaseParkedHeldLeg(LOAN, other);
        (, open) = _heldLeg(borrower);
        assertEq(open, 1, "the borrower's record is still open");
        assertEq(_held(), 40 ether, "only the released record is held");
    }

    /// @notice An open-loan record still parked is kept for a later claim: the
    ///         terminal claim pays what reached the lender's vault, and the
    ///         position stays until the record is released and claimed too.
    function test_Claim_KeepsHeldRecordsForLater() public {
        _scaffold(false);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(LOAN, 100 ether);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(LOAN);
        assertEq(uint8(LoanFacet(address(diamond)).getLoanDetails(LOAN).status), uint8(LibVaipakam.LoanStatus.Repaid));
        assertEq(SettlementLegFacet(address(diamond)).getParkedLenderLeg(LOAN).amount, PRINCIPAL - 100 ether);

        // While the token refuses the lender's vault, nothing can be paid.
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(ClaimPartsFacet.ClaimPartsRefused.selector, LOAN, mockERC20));
        ClaimFacet(address(diamond)).claimAsLender(LOAN);

        w.setFrozen(lVault, false);
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN);
        assertEq(_tracked(lender), PRINCIPAL - 100 ether, "the final payment is paid");
        assertEq(uint8(LoanFacet(address(diamond)).getLoanDetails(LOAN).status), uint8(LibVaipakam.LoanStatus.Repaid));

        SettlementLegFacet(address(diamond)).releaseParkedHeldLeg(LOAN, borrower);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN);
        assertEq(_bal(bVault), 0, "both legs left the borrower's vault");
        assertEq(_tracked(lender), PRINCIPAL, "the lender's vault holds the whole repayment");
        assertEq(uint8(LoanFacet(address(diamond)).getLoanDetails(LOAN).status), uint8(LibVaipakam.LoanStatus.Settled));
    }

    // -- The other entries, one refusing-token cell each -------------------

    /// @notice Proceeds on the Diamond (periodic forced sale, partial
    ///         liquidation, partial swap-to-repay) park in the stored
    ///         borrower's vault as a held record.
    function test_Resident_ParksInBorrowerVault() public {
        _scaffold(false);
        ERC20Mock(mockERC20).mint(address(diamond), 30 ether);
        vm.prank(address(diamond));
        uint256 delivered = SettlementLegFacet(address(diamond)).holdLenderResidentOrPark(_t(30 ether, 30 ether), borrower, 0, 0);
        assertEq(delivered, 30 ether, "all of it accounted for");
        (LibVaipakam.ParkedLeg memory leg,) = _heldLeg(borrower);
        assertEq(leg.amount, 30 ether, "held record for the borrower's vault");
        assertEq(_bal(bVault), 30 ether, "waits in the borrower's vault");
        assertEq(_bal(address(diamond)), 0, "nothing left on the Diamond");
    }

    /// @notice A rental share from the borrower's vault stays there as a held
    ///         record.
    function test_FromVault_StaysInPayerVault() public {
        _scaffold(true);
        _fundVault(borrower, 20 ether);
        vm.prank(address(diamond));
        bool parked = SettlementLegFacet(address(diamond)).holdLenderFromVaultOrPark(_t(20 ether, 0), borrower, uint8(22));
        assertTrue(parked, "parked");
        (LibVaipakam.ParkedLeg memory leg,) = _heldLeg(borrower);
        assertEq(leg.amount, 20 ether, "held record");
        assertEq(_bal(bVault), 20 ether, "stays in the borrower's vault");
    }

    /// @notice PK-1 — an in-vault leg is parked only when the vault's FREE
    ///         balance covers it. Here the vault holds the leg but another
    ///         loan's lien holds most of it, so the failure is not the token's
    ///         refusal: it surfaces and nothing is parked or liened.
    function test_FromVault_LienedBalance_NotParked() public {
        _scaffold(true);
        _fundVault(borrower, 20 ether);
        TestMutatorFacet(address(diamond)).setLoanCollateralLienRaw(
            LOAN + 1, borrower, mockERC20, 0, 15 ether, LibVaipakam.AssetType.ERC20
        );
        vm.prank(address(diamond));
        vm.expectRevert();
        SettlementLegFacet(address(diamond)).holdLenderFromVaultOrPark(_t(20 ether, 0), borrower, uint8(22));
        (, uint256 open) = _heldLeg(borrower);
        assertEq(open, 0, "nothing parked");
    }

    /// @notice PK-1 — the one writer of a parked leg's lien refuses a lien
    ///         that would take the vault's liened figure above its holding.
    function test_ParkedLien_NeverAboveHolding() public {
        _scaffold(true);
        _fundVault(borrower, 20 ether);
        TestMutatorFacet(address(diamond)).setLoanCollateralLienRaw(
            LOAN + 1, borrower, mockERC20, 0, 15 ether, LibVaipakam.AssetType.ERC20
        );
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParkedLegOverLiened.selector, borrower, mockERC20, 6 ether, 15 ether, 20 ether
            )
        );
        TestMutatorFacet(address(diamond)).encumberParkedLegRaw(borrower, mockERC20, 6 ether);
        TestMutatorFacet(address(diamond)).encumberParkedLegRaw(borrower, mockERC20, 5 ether);
    }

    /// @notice A direct preclose's payoff from the wallet parks as the
    ///         loan's terminal record.
    function test_PayoffFromWallet_ParksFinal() public {
        _scaffold(false);
        vm.prank(address(diamond));
        bool parked = SettlementLegFacet(address(diamond)).payLenderPayoffOrPark(
            _t(60 ether, 50 ether), borrower, false, 0, 0
        );
        assertTrue(parked, "parked");
        LibVaipakam.ParkedLeg memory leg = SettlementLegFacet(address(diamond)).getParkedLenderLeg(LOAN);
        assertEq(leg.amount, 60 ether, "terminal record");
        assertEq(_bal(bVault), 60 ether, "waits in the borrower's vault");
    }

    /// @notice A rental early close's lender share stays in the renter's vault.
    function test_RentalPreclose_ParksLenderShare() public {
        _scaffold(true);
        _fundVault(borrower, 25 ether);
        vm.prank(address(diamond));
        bool parked = SettlementLegFacet(address(diamond)).payRentalLegs(_t(25 ether, 0), borrower, 0);
        assertTrue(parked, "parked");
        assertEq(SettlementLegFacet(address(diamond)).getParkedLenderLeg(LOAN).amount, 25 ether, "terminal record");
        assertEq(_bal(bVault), 25 ether, "stays in the renter's vault");
    }

    /// @notice A close-out's sale proceeds park in the borrower's vault,
    ///         marked to be reserved in full once released.
    function test_FreezeProceeds_ParksReserved() public {
        _scaffold(false);
        ERC20Mock(mockERC20).mint(address(diamond), PRINCIPAL);
        vm.prank(address(diamond));
        bool parked = SettlementLegFacet(address(diamond)).freezeLenderProceedsOrPark(_t(PRINCIPAL, PRINCIPAL));
        assertTrue(parked, "parked");
        LibVaipakam.ParkedLeg memory leg = SettlementLegFacet(address(diamond)).getParkedLenderLeg(LOAN);
        assertEq(leg.amount, PRINCIPAL, "terminal record");
        assertEq(_bal(bVault), PRINCIPAL, "waits in the borrower's vault");
    }

    /// @notice A refinance payoff the old lender's vault refuses: the new
    ///         lender's net principal and the top-up both go into the
    ///         borrower's vault, and the payoff stays there for the old loan.
    function test_RefinancePayoff_ParksInBorrowerVault() public {
        _scaffold(false);
        address newLender = makeAddr("newLender");
        _fundVault(newLender, 400 ether);
        ERC20Mock(mockERC20).mint(address(diamond), 100 ether);
        _enterGuard();
        vm.prank(address(diamond));
        bool parked = SettlementLegFacet(address(diamond)).refinancePayoffOrPark(
            _t(500 ether, PRINCIPAL), newLender, 400 ether
        );
        assertTrue(parked, "parked");
        LibVaipakam.ParkedLeg memory leg = SettlementLegFacet(address(diamond)).getParkedLenderLeg(LOAN);
        assertEq(leg.payer, borrower, "for the borrower as payer");
        assertEq(leg.amount, 500 ether, "the whole payoff");
        assertEq(_bal(bVault), 500 ether, "in the borrower's vault");
        assertEq(_bal(_vault(newLender)), 0, "the opening payment left the new lender's vault");
        assertEq(_bal(lVault), 0, "nothing reached the frozen vault");
    }

    /// @notice The refinance reverts when the borrower's vault refuses too.
    function test_RefinancePayoff_RevertsWhenBorrowerVaultRefuses() public {
        _scaffold(false);
        address newLender = makeAddr("newLender");
        _fundVault(newLender, 400 ether);
        w.setFrozen(bVault, true);
        _enterGuard();
        vm.prank(address(diamond));
        vm.expectRevert();
        SettlementLegFacet(address(diamond)).refinancePayoffOrPark(_t(400 ether, 400 ether), newLender, 400 ether);
    }

    /// @notice Every entry is self-only.
    function test_Entries_SelfOnly() public {
        _scaffold(false);
        vm.expectRevert();
        SettlementLegFacet(address(diamond)).holdLenderResidentOrPark(_t(1, 0), borrower, 0, 0);
        vm.expectRevert();
        SettlementLegFacet(address(diamond)).payLenderPayoffOrPark(_t(1, 0), borrower, false, 0, 0);
        vm.expectRevert();
        SettlementLegFacet(address(diamond)).refinancePayoffOrPark(_t(1, 0), lender, 1);
    }
    // -- #3268: every leg carries its terms --------------------------------

    /// @notice A parked terminal record carries the leg's purpose and its
    ///         principal part, and the leg states both in its event.
    function test_Terms_ParkRecordCarriesPurposeAndPrincipal() public {
        _scaffold(false);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit SettlementLegFacet.LenderLegPaid(
            LOAN, LENDER_TOKEN_ID, borrower, LibVaipakam.LegPurpose.Repayment, mockERC20, 60 ether, 50 ether, true
        );
        vm.prank(address(diamond));
        SettlementLegFacet(address(diamond)).payLenderPayoffOrPark(_t(60 ether, 50 ether), borrower, false, 0, 0);
        LibVaipakam.ParkedLeg memory leg = SettlementLegFacet(address(diamond)).getParkedLenderLeg(LOAN);
        assertEq(uint8(leg.purpose), uint8(LibVaipakam.LegPurpose.Repayment), "the record's purpose");
        assertEq(leg.principalPart, 50 ether, "the record's principal part");
    }

    /// @notice A forced sale's lender share parks with its terms too.
    function test_Terms_DepositShareParkCarriesTerms() public {
        _scaffold(false);
        ERC20Mock(mockERC20).mint(address(diamond), 70 ether);
        vm.prank(address(diamond));
        (uint256 credited, bool parked) =
            SettlementLegFacet(address(diamond)).depositLenderShareOrPark(_t(70 ether, 70 ether), borrower);
        assertTrue(parked, "parked");
        assertEq(credited, 70 ether, "all of it reached the borrower's vault");
        LibVaipakam.ParkedLeg memory leg = SettlementLegFacet(address(diamond)).getParkedLenderLeg(LOAN);
        assertEq(leg.amount, 70 ether, "terminal record");
        assertEq(leg.principalPart, 70 ether, "the principal part");
        assertEq(_bal(bVault), 70 ether, "waits in the borrower's vault");
    }

    /// @notice Terms that name another token, no purpose, or more principal
    ///         than the leg carries are refused.
    function test_Terms_Refused() public {
        _scaffold(false);
        LibVaipakam.LegTerms memory t = _t(10 ether, 0);
        t.positionTokenId = BORROWER_TOKEN_ID;
        vm.prank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(
                SettlementLegFacet.LegTermsRefused.selector, LOAN, BORROWER_TOKEN_ID, LENDER_TOKEN_ID, 10 ether, 0
            )
        );
        SettlementLegFacet(address(diamond)).payLenderPayoffOrPark(t, borrower, false, 0, 0);

        t = _t(10 ether, 0);
        t.purpose = LibVaipakam.LegPurpose.None;
        vm.prank(address(diamond));
        vm.expectRevert();
        SettlementLegFacet(address(diamond)).payLenderPayoffOrPark(t, borrower, false, 0, 0);

        vm.prank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(
                SettlementLegFacet.LegTermsRefused.selector, LOAN, LENDER_TOKEN_ID, LENDER_TOKEN_ID, 10 ether, 11 ether
            )
        );
        SettlementLegFacet(address(diamond)).payLenderPayoffOrPark(_t(10 ether, 11 ether), borrower, false, 0, 0);
    }

    /// @notice A held record refuses a second park with another purpose.
    function test_Terms_HeldRecordKeepsOnePurpose() public {
        _scaffold(false);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(LOAN, 100 ether);
        ERC20Mock(mockERC20).mint(address(diamond), 5 ether);
        LibVaipakam.LegTerms memory t = _t(5 ether, 0);
        t.purpose = LibVaipakam.LegPurpose.Purchase;
        vm.prank(address(diamond));
        vm.expectRevert();
        SettlementLegFacet(address(diamond)).holdLenderResidentOrPark(t, borrower, 0, 0);
    }

    /// @notice An internal match's principal leg goes vault to vault through
    ///         the seam and states its terms; a token that refuses it reverts
    ///         the match (no park: the match is optional).
    function test_MatchedLeg_DeliversOrReverts() public {
        _scaffold(false);
        _fundVault(borrower, 40 ether);
        _enterGuard(); // a match runs inside the Diamond's guard
        // The paying loan: its borrower's collateral is the receiving loan's
        // lending asset.
        LibVaipakam.Loan memory paying;
        paying.id = 2;
        paying.borrower = borrower;
        paying.collateralAsset = mockERC20;
        TestMutatorFacet(address(diamond)).setLoan(2, paying);
        vm.prank(address(diamond));
        vm.expectRevert();
        SettlementLegFacet(address(diamond)).payMatchedLeg(_t(40 ether, 40 ether), borrower, 2);
        assertEq(SettlementLegFacet(address(diamond)).getParkedLenderLeg(LOAN).amount, 0, "nothing parked");

        w.setFrozen(lVault, false);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit SettlementLegFacet.LenderLegPaid(
            LOAN, LENDER_TOKEN_ID, borrower, LibVaipakam.LegPurpose.Repayment, mockERC20, 40 ether, 40 ether, false
        );
        vm.prank(address(diamond));
        SettlementLegFacet(address(diamond)).payMatchedLeg(_t(40 ether, 40 ether), borrower, 2);
        assertEq(_bal(lVault), 40 ether, "in the lender's vault");
        assertEq(_bal(bVault), 0, "out of the paying vault");

        vm.expectRevert();
        SettlementLegFacet(address(diamond)).payMatchedLeg(_t(1, 1), borrower, 2);
    }
    /// @notice An in-place extension's interest goes through the seam to the
    ///         stored lender's vault, held for the position, with no principal; a token that
    ///         refuses it reverts the (optional) extension, nothing parks.
    function test_ExtensionInterest_DeliversOrReverts() public {
        _scaffold(false);
        ERC20Mock(mockERC20).mint(address(diamond), 12 ether);
        vm.prank(address(diamond));
        vm.expectRevert();
        SettlementLegFacet(address(diamond)).payExtensionInterest(_t(12 ether, 0), borrower, 12 ether);
        assertEq(SettlementLegFacet(address(diamond)).getParkedLenderLeg(LOAN).amount, 0, "nothing parked");

        w.setFrozen(lVault, false);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit SettlementLegFacet.LenderLegPaid(
            LOAN, LENDER_TOKEN_ID, borrower, LibVaipakam.LegPurpose.Repayment, mockERC20, 12 ether, 0, false
        );
        vm.prank(address(diamond));
        SettlementLegFacet(address(diamond)).payExtensionInterest(_t(12 ether, 0), borrower, 12 ether);
        assertEq(_bal(lVault), 12 ether, "held in the lender's vault");
        assertEq(_bal(address(diamond)), 0, "nothing left on the Diamond");

        vm.expectRevert();
        SettlementLegFacet(address(diamond)).payExtensionInterest(_t(1, 0), borrower, 1);
    }

    // -- The lock event names what rests in the flagged lender's vault -----

    /// @dev The sanctions list, with the lender on it.
    function _flagLender() internal {
        MockSanctionsList list = new MockSanctionsList();
        list.setFlagged(lender, true);
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
    }

    /// @dev Every {SanctionedProceedsLocked} since the last record: how many,
    ///      and the last one's amount.
    function _locks() internal returns (uint256 count, uint256 amount) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != LibSanctionedLock.SanctionedProceedsLocked.selector) continue;
            ++count;
            (, amount) = abi.decode(logs[i].data, (address, uint256));
        }
    }

    /// @notice A share the token refuses waits in the payer's vault, so
    ///         nothing is locked in the lender's and no lock is stated. Once
    ///         the token delivers, it is, with the amount.
    function test_LockEvent_OnlyForWhatReachedTheVault() public {
        _scaffold(false);
        _flagLender();
        vm.recordLogs();
        vm.startPrank(address(diamond));
        assertTrue(
            SettlementLegFacet(address(diamond)).payLenderPayoffOrPark(_t(60 ether, 50 ether), borrower, false, 0, 0)
        );
        vm.stopPrank();
        (uint256 count,) = _locks();
        assertEq(count, 0, "parked: no lock");

        w.setFrozen(lVault, false);
        vm.startPrank(address(diamond));
        assertFalse(
            SettlementLegFacet(address(diamond)).holdLenderFromPayerOrPark(_t(10 ether, 10 ether), borrower, 0, 0)
        );
        vm.stopPrank();
        uint256 amount;
        (count, amount) = _locks();
        assertEq(count, 1, "delivered: one lock");
        assertEq(amount, 10 ether);
    }

    /// @notice Collateral handed over in kind in a token that charges
    ///         for its transfer is stated with what arrived.
    function test_LockEvent_StatesWhatArrived() public {
        _scaffold(false);
        _flagLender();
        vm.etch(col, address(new FeeOnTransferERC20Mock("Fee", "FEE", 18)).code);
        FeeOnTransferERC20Mock(col).setFeeBps(100);
        vm.recordLogs();
        _enterGuard();
        vm.prank(address(diamond));
        (bool parked, uint256 arrived) = SettlementLegFacet(address(diamond)).moveInKindCollateralOrPark(LOAN);
        assertFalse(parked);
        assertEq(arrived, COLLATERAL * 99 / 100);
        (uint256 count, uint256 amount) = _locks();
        assertEq(count, 1);
        assertEq(amount, arrived, "the arrived amount");
    }
}
