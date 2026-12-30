// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimPartsFacet} from "../src/facets/ClaimPartsFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {SettlementLegFacet} from "../src/facets/SettlementLegFacet.sol";
import {TreasuryParkFacet} from "../src/facets/TreasuryParkFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LibLegAttempt} from "../src/libraries/LibLegAttempt.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ITreasuryFeeHost} from "../src/interfaces/ITreasuryFeeHost.sol";
import {ClaimPart, ClaimPartView, IClaimPartsHost} from "../src/interfaces/IClaimPartsHost.sol";
import {RefuseTreasury} from "./helpers/RefuseTreasury.sol";
import {LibFeeFloor} from "../src/libraries/LibFeeFloor.sol";
import {LibTestGuard} from "./helpers/LibTestGuard.sol";
import {LibTestPayout} from "./helpers/LibTestPayout.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {WeirdERC20Mock} from "./mocks/WeirdERC20Mock.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/**
 * @title  ClaimPartsTest
 * @notice One rule for money owed to a loan's side: a payout a token refuses
 *         stops nothing else, stays on record under a lien in a vault that can
 *         hold it, and that side's holder collects it. Each cell uses a token
 *         that refuses one vault: the borrower side's money waits in the
 *         lender's vault, and a claim pays the parts it can and keeps the rest.
 */
contract ClaimPartsTest is SetupTest {
    uint256 internal constant LOAN = 1;
    uint256 internal constant LENDER_TOKEN_ID = 7777;
    uint256 internal constant BORROWER_TOKEN_ID = 8888;
    uint256 internal constant PRINCIPAL = 500 ether;
    uint256 internal constant COLLATERAL = 1_000 ether;
    uint256 internal constant EXTRA = 40 ether;

    address internal col;
    address internal lVault;
    address internal bVault;
    WeirdERC20Mock internal w; // the lending asset
    WeirdERC20Mock internal c; // the collateral

    function setUp() public {
        setupHelper();
        col = mockCollateralERC20;
        TestMutatorFacet m = TestMutatorFacet(address(diamond));
        // The real mint, so each token carries its side: closing the lender's
        // token must not release what is owed to the borrower's.
        vm.startPrank(address(diamond));
        VaipakamNFTFacet(address(diamond)).mintNFT(
            lender, LENDER_TOKEN_ID, 0, LOAN, true, LibVaipakam.LoanPositionStatus.LoanInitiated
        );
        VaipakamNFTFacet(address(diamond)).mintNFT(
            borrower, BORROWER_TOKEN_ID, 0, LOAN, false, LibVaipakam.LoanPositionStatus.LoanInitiated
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
        l.startTime = uint64(block.timestamp);
        l.durationDays = 30;
        l.lenderTokenId = LENDER_TOKEN_ID;
        l.borrowerTokenId = BORROWER_TOKEN_ID;
        l.liquidationLtvBpsAtInit = 8_500;
        l.allowsPartialRepay = true;
        l.principalLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        l.collateralLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        m.scaffoldActiveLoan(LOAN, l);

        bVault = _vault(borrower);
        lVault = _vault(lender);
        ERC20Mock(col).mint(bVault, COLLATERAL);
        m.setProtocolTrackedVaultBalanceRaw(borrower, col, COLLATERAL);
        m.setLoanCollateralLienRaw(LOAN, borrower, col, 0, COLLATERAL, LibVaipakam.AssetType.ERC20);
        mockOracleLiquidity(col, LibVaipakam.LiquidityStatus.Liquid);
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);

        vm.etch(mockERC20, address(new WeirdERC20Mock("Weird", "WRD", 18)).code);
        vm.etch(col, address(new WeirdERC20Mock("Weird", "WRD", 18)).code);
        w = WeirdERC20Mock(mockERC20);
        c = WeirdERC20Mock(col);
    }

    // -- Helpers ------------------------------------------------------------

    function _vault(address user) internal returns (address) {
        return VaultFactoryFacet(address(diamond)).getOrCreateUserVault(user);
    }

    function _bal(address who) internal view returns (uint256) {
        return IERC20(mockERC20).balanceOf(who);
    }

    function _claim() internal view returns (ClaimFacet) {
        return ClaimFacet(address(diamond));
    }

    function _parts(bool lenderSide) internal view returns (ClaimPartView[] memory) {
        return ClaimPartsFacet(address(diamond)).getClaimParts(LOAN, lenderSide);
    }

    function _status() internal view returns (LibVaipakam.LoanStatus) {
        return LoanFacet(address(diamond)).getLoanDetails(LOAN).status;
    }

    /// @dev What a sale leaves over, held for the borrower side as a settling
    ///      step holds it.
    function _hold(uint256 amount, bool exact) internal returns (uint256) {
        ERC20Mock(mockERC20).mint(address(diamond), amount);
        vm.prank(address(diamond));
        return IClaimPartsHost(address(diamond)).holdBorrowerShare(LOAN, mockERC20, amount, exact);
    }

    /// @dev Held money while the token refuses the borrower's vault.
    function _heldElsewhere() internal {
        w.setFrozen(bVault, true);
        _hold(EXTRA, true);
        w.setFrozen(bVault, false);
    }

    function _repay() internal {
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(LOAN);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Repaid));
    }

    function _claimAsBorrower(address who) internal {
        vm.prank(who);
        _claim().claimAsBorrower(LOAN);
    }

    function _claimAsLender(address who) internal {
        vm.prank(who);
        _claim().claimAsLender(LOAN);
    }

    /// @dev `token` in the hands of a new holder, past every wait.
    function _moveTo(string memory name, uint256 token) internal returns (address who, address v) {
        who = makeAddr(name);
        LibTestPositionNFT.move(address(diamond), token, who);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        v = _vault(who);
    }

    // -- Holding the borrower side's money ----------------------------------

    /// @notice A token that refuses the borrower's vault: the money waits in
    ///         the lender's, stated, recorded and out of the lender's reach.
    function test_Hold_WaitsInTheLendersVault() public {
        w.setFrozen(bVault, true);
        ERC20Mock(mockERC20).mint(address(diamond), EXTRA);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit ClaimPartsFacet.BorrowerShareHeldElsewhere(
            LOAN, lender, bVault, mockERC20, EXTRA, WeirdERC20Mock.AddressFrozen.selector
        );
        vm.prank(address(diamond));
        IClaimPartsHost(address(diamond)).holdBorrowerShare(LOAN, mockERC20, EXTRA, true);

        assertEq(_bal(lVault), EXTRA, "in the lender's vault");
        assertEq(_bal(bVault), 0);
        ClaimPartView[] memory p = _parts(false);
        assertEq(p.length, 1, "one part held on the open loan");
        assertEq(uint8(p[0].part), uint8(ClaimPart.BorrowerShare));
        assertEq(p[0].vaultOwner, lender, "the record names whose vault holds it");
        assertEq(p[0].amount, EXTRA);
        assertEq(MetricsFacet(address(diamond)).getFreeBalance(lender, mockERC20, 0, EXTRA), 0, "under a lien");
        (address asset, uint256 amount, bool claimed) =
            ClaimViewFacet(address(diamond)).getBorrowerSurplusClaim(LOAN);
        assertEq(asset, mockERC20);
        assertEq(amount, EXTRA, "the borrower's read counts it");
        assertFalse(claimed);

        assertEq(LibTestPayout.withdrawAllFree(address(diamond), lender), 0, "nothing free for the vault's owner");
        assertEq(_bal(lVault), EXTRA);
    }

    /// @notice A second share joins the first one's record, and one in the
    ///         borrower's vault stands beside it; one claim pays both.
    function test_Hold_AddsUp_AndOneClaimPaysBoth() public {
        w.setFrozen(bVault, true);
        _hold(EXTRA, true);
        _hold(2 ether, false);
        w.setFrozen(bVault, false);
        _hold(5 ether, true);
        assertEq(_parts(false).length, 2, "one record per vault");

        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ClaimPartsFacet.BorrowerShareReleased(LOAN, lender, borrower, mockERC20, EXTRA + 2 ether);
        vm.prank(borrower);
        _claim().claimHeldForBorrower(LOAN);
        assertEq(_bal(bVault), EXTRA + 7 ether, "all of it");
        assertEq(_bal(lVault), 0);
        assertEq(_parts(false).length, 0, "nothing left");
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active), "the loan runs on");
    }

    /// @notice Both vaults refused: the step refuses, naming both.
    function test_Hold_BothRefuse() public {
        w.setFrozen(bVault, true);
        w.setFrozen(lVault, true);
        ERC20Mock(mockERC20).mint(address(diamond), EXTRA);
        vm.prank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(
                ClaimPartsFacet.BorrowerShareRefused.selector, LOAN, mockERC20, bVault, lVault
            )
        );
        IClaimPartsHost(address(diamond)).holdBorrowerShare(LOAN, mockERC20, EXTRA, true);
    }

    /// @notice Too little gas for the attempt is never read as a refusal.
    function test_Hold_TooLittleGas_IsNoRefusal() public {
        ERC20Mock(mockERC20).mint(address(diamond), EXTRA);
        vm.prank(address(diamond));
        vm.expectPartialRevert(LibLegAttempt.SettlementAttemptOutOfGas.selector);
        IClaimPartsHost(address(diamond)).holdBorrowerShare{gas: 1_200_000}(LOAN, mockERC20, EXTRA, true);
    }

    function test_Entries_SelfOnly() public {
        IClaimPartsHost h = IClaimPartsHost(address(diamond));
        ClaimPartsFacet f = ClaimPartsFacet(address(diamond));
        bytes4 err = IVaipakamErrors.UnauthorizedCrossFacetCall.selector;
        vm.expectRevert(err);
        h.holdBorrowerShare(LOAN, mockERC20, 1, true);
        vm.expectRevert(err);
        f.moveBorrowerShare(borrower, LOAN, mockERC20, 1);
        vm.expectRevert(err);
        h.payHeldBorrowerShares(LOAN, false);
        vm.expectRevert(err);
        h.payClaimParts(LOAN, true, lender);
        vm.expectRevert(err);
        _claim().closeLenderSideIfDone(LOAN);
        ClaimPartView memory p;
        vm.expectRevert(err);
        f.payClaimPart(LOAN, p);
    }

    // -- The treasury's share -----------------------------------------------

    uint256 internal constant SHARE = 3 ether;

    /// @dev A treasury share a step on the loan takes from `payer` (`source`
    ///      0: their wallet; 2: money the Diamond holds).
    function _treasuryShare(uint8 source, address payer) internal returns (uint256 accrued, bool parked) {
        if (source == 2) ERC20Mock(mockERC20).mint(address(diamond), SHARE);
        ITreasuryFeeHost.FeeBasis memory basis = LibFeeFloor.other();
        // Stands in for the settlement that takes the share.
        LibTestGuard.hold(address(diamond));
        vm.prank(address(diamond));
        (accrued, parked) =
            TreasuryParkFacet(address(diamond)).treasuryShareOrPark(source, payer, LOAN, mockERC20, SHARE, basis);
        LibTestGuard.release(address(diamond));
    }

    /// @dev What the recorded logs state as parked in `owner`'s vault.
    function _statedParked(address owner) internal returns (uint256 total) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (
                logs[i].emitter == address(diamond)
                    && logs[i].topics[0] == TreasuryParkFacet.TreasuryShareParked.selector
                    && logs[i].topics[1] == bytes32(uint256(uint160(owner)))
            ) {
                assertEq(uint256(logs[i].topics[3]), LOAN, "the parking names the loan");
                (ITreasuryFeeHost.FeeKind kind, uint256 amount) =
                    abi.decode(logs[i].data, (ITreasuryFeeHost.FeeKind, uint256));
                assertTrue(kind == ITreasuryFeeHost.FeeKind.Other, "the parking names the fee");
                total += amount;
            }
        }
    }

    function _parkedIn(address owner) internal view returns (uint256) {
        return RefuseTreasury.parked(address(diamond), owner, mockERC20);
    }

    /// @notice Refused by the treasury, the share waits in the vault it came
    ///         from; refused there too, in the lender's; and it leaves for the
    ///         treasury from whichever vault holds it.
    function test_TreasuryShare_WaitsInTheFirstVaultThatTakesIt() public {
        RefuseTreasury.refuse(address(diamond));
        (, bool parked) = _treasuryShare(2, borrower);
        assertTrue(parked);
        assertEq(_parkedIn(borrower), SHARE, "the borrower's vault first");
        assertEq(_bal(bVault), SHARE);

        w.setFrozen(bVault, true);
        vm.recordLogs();
        (, parked) = _treasuryShare(2, borrower);
        assertEq(_statedParked(lender), SHARE, "the event names the vault that holds it");
        assertTrue(parked);
        assertEq(_parkedIn(lender), SHARE, "then the lender's");
        assertEq(_bal(lVault), SHARE);
        assertEq(_parkedIn(borrower), SHARE, "the first one is untouched");
        assertEq(_bal(address(diamond)), 0, "nothing stays on the Diamond");

        vm.clearMockedCalls();
        TreasuryParkFacet(address(diamond)).releaseParkedTreasury(lender, mockERC20);
        assertEq(_bal(lVault), 0, "it left the lender's vault");
        assertEq(_parkedIn(lender), 0);
    }

    /// @notice The same for a share a payer's wallet funds.
    function test_TreasuryShare_FromAWallet_WaitsInTheLendersVault() public {
        RefuseTreasury.refuse(address(diamond));
        w.setFrozen(bVault, true);
        uint256 before_ = _bal(borrower);
        (, bool parked) = _treasuryShare(0, borrower);
        assertTrue(parked);
        assertEq(before_ - _bal(borrower), SHARE, "the payer paid it once");
        assertEq(_bal(lVault), SHARE, "it waits whole");
        assertEq(_parkedIn(lender), SHARE);
    }

    /// @notice A share that comes from a vault names its loan when it waits.
    function test_TreasuryShare_FromAVault_ParkingNamesTheLoan() public {
        // The share is money the vault holds free.
        ERC20Mock(mockERC20).mint(bVault, SHARE);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(borrower, mockERC20, SHARE);
        RefuseTreasury.refuse(address(diamond));
        vm.recordLogs();
        (, bool parked) = _treasuryShare(1, borrower);
        assertTrue(parked);
        assertEq(_statedParked(borrower), SHARE, "named once, whole");
    }

    /// @notice Both vaults refused: the step refuses, naming both.
    function test_TreasuryShare_BothRefuse() public {
        RefuseTreasury.refuse(address(diamond));
        w.setFrozen(bVault, true);
        w.setFrozen(lVault, true);
        ERC20Mock(mockERC20).mint(address(diamond), SHARE);
        ITreasuryFeeHost.FeeBasis memory basis = LibFeeFloor.other();
        vm.prank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(TreasuryParkFacet.TreasuryShareRefused.selector, mockERC20, bVault, lVault)
        );
        TreasuryParkFacet(address(diamond)).treasuryShareOrPark(2, borrower, LOAN, mockERC20, SHARE, basis);
    }

    /// @notice The attempt behind it is the Diamond's own.
    function test_TreasuryShare_MoveIsSelfOnly() public {
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        TreasuryParkFacet(address(diamond)).moveTreasuryShare(2, borrower, lender, mockERC20, 1);
    }

    // -- While it waits -----------------------------------------------------

    /// @notice The lender side changing hands, or its first holder being
    ///         flagged, never keeps the borrower side from what waits there.
    function test_Waiting_LenderSideMoves_BorrowerStillPaid() public {
        _heldElsewhere();
        _moveTo("newLender", LENDER_TOKEN_ID);
        _repay();
        MockSanctionsList list = new MockSanctionsList();
        list.setFlagged(lender, true);
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));

        _claimAsBorrower(borrower);
        assertEq(_bal(bVault), EXTRA, "paid from the first lender's vault");
        assertEq(IERC20(col).balanceOf(bVault), COLLATERAL);
    }

    /// @notice The borrower's position in new hands: its holder collects.
    function test_Waiting_BorrowerSideMoves_NewHolderCollects() public {
        _heldElsewhere();
        (address who, address v) = _moveTo("newBorrower", BORROWER_TOKEN_ID);
        vm.prank(who);
        _claim().claimHeldForBorrower(LOAN);
        assertEq(_bal(v), EXTRA, "the holder's vault");
        assertEq(_bal(bVault), 0);
    }

    /// @notice A handover pays it to the exiting holder whole, or refuses.
    function test_Handover_WholeOrRefused() public {
        _heldElsewhere();
        w.setFrozen(bVault, true);
        LibTestGuard.hold(address(diamond));
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(ClaimPartsFacet.ClaimPartsRefused.selector, LOAN, mockERC20));
        IClaimPartsHost(address(diamond)).payHeldBorrowerShares(LOAN, true);
        w.setFrozen(bVault, false);
        vm.prank(address(diamond));
        assertEq(IClaimPartsHost(address(diamond)).payHeldBorrowerShares(LOAN, true), EXTRA);
        LibTestGuard.release(address(diamond));
        assertEq(_bal(bVault), EXTRA);
    }

    // -- Claims, part by part -----------------------------------------------

    /// @notice The borrower's collateral refused, its held money paid: the
    ///         token stays and the loan stays open until the collateral is out.
    function test_BorrowerClaim_CollateralRefused_RestPaid() public {
        _heldElsewhere();
        _repay();
        (address who, address v) = _moveTo("newBorrower", BORROWER_TOKEN_ID);
        _claimAsLender(lender);
        c.setFrozen(v, true);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit ClaimPartsFacet.ClaimPartKept(LOAN, false, ClaimPart.BorrowerRow, col, COLLATERAL);
        _claimAsBorrower(who);
        assertEq(_bal(v), EXTRA, "the held money is paid");
        assertEq(_parts(false).length, 1, "the collateral is still owed");
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Repaid), "not settled");
        assertEq(MetricsFacet(address(diamond)).getFreeBalance(borrower, col, 0, COLLATERAL), 0, "still under its lien");

        vm.prank(who);
        vm.expectRevert(abi.encodeWithSelector(ClaimPartsFacet.ClaimPartsRefused.selector, LOAN, col));
        _claim().claimAsBorrower(LOAN);

        c.setFrozen(v, false);
        _claimAsBorrower(who);
        assertEq(IERC20(col).balanceOf(v), COLLATERAL);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Settled), "settled once");
        vm.prank(who);
        vm.expectRevert();
        _claim().claimAsBorrower(LOAN);
    }

    /// @notice The other way round: the collateral paid, the held money kept.
    function test_BorrowerClaim_HeldRefused_CollateralPaid() public {
        _heldElsewhere();
        _hold(3 ether, true);
        _repay();
        (address who, address v) = _moveTo("newBorrower", BORROWER_TOKEN_ID);
        _claimAsLender(lender);
        w.setFrozen(v, true);
        _claimAsBorrower(who);
        assertEq(IERC20(col).balanceOf(v), COLLATERAL);
        assertEq(_parts(false).length, 2, "both held parts kept");
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Repaid));
        w.setFrozen(v, false);
        _claimAsBorrower(who);
        assertEq(_bal(v), EXTRA + 3 ether);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Settled));
    }

    /// @notice The lender's final claim and what the open loan held for it
    ///         each stand alone.
    function test_LenderClaim_EachPartAlone() public {
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(LOAN, 100 ether);
        _repay();
        _claimAsBorrower(borrower);
        ClaimPartView[] memory p = _parts(true);
        assertEq(p.length, 2, "the final claim and the held part");
        // The final claim in the collateral, as a close-out in kind leaves it.
        ERC20Mock(col).mint(lVault, PRINCIPAL);
        TestMutatorFacet(address(diamond)).setTrackedHoldingRaw(lender, col, 0, PRINCIPAL);
        TestMutatorFacet(address(diamond)).setLenderClaimAssetRaw(LOAN, col);

        (address who, address v) = _moveTo("newLender", LENDER_TOKEN_ID);
        c.setFrozen(v, true);
        _claimAsLender(who);
        assertEq(_bal(v), 100 ether, "the held part is paid");
        assertEq(_parts(true).length, 1);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Repaid));
        c.setFrozen(v, false);
        _claimAsLender(who);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Settled));
        assertEq(IERC20(col).balanceOf(v), PRINCIPAL - 100 ether);
    }

    /// @notice A final payment that still waits with its payer never keeps the
    ///         holder from what reached the vault.
    /// @dev What `who` may take out of its own vault, in the lending asset.
    function _free(address who) internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(who, mockERC20, 0);
    }

    /// @dev Past grace, the loan's collateral is worth less than its debt,
    ///      so the default hands it over instead of selling it.
    function _defaultInKind() internal {
        vm.warp(vm.getBlockTimestamp() + 120 days);
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector, LOAN), abi.encode(uint256(12_000))
        );
        DefaultedFacet(address(diamond)).triggerDefault(LOAN, 0, new LibSwap.AdapterCall[](0));
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted));
    }

    /// @notice A default whose collateral token refuses to move: the lender
    ///         side's first holder still gets the money held from an earlier
    ///         part payment. The collateral stays on record, the token stays,
    ///         and the rest is paid once when the token moves again.
    function test_LenderClaim_AfterADefault_CollateralRefused_HeldPaid() public {
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(LOAN, 100 ether);
        c.setFrozen(lVault, true);
        _defaultInKind();
        assertEq(SettlementLegFacet(address(diamond)).getParkedLenderLeg(LOAN).amount, COLLATERAL, "waits on record");
        assertEq(_parts(true).length, 2, "the collateral and the held money");

        uint256 there = _bal(lVault);
        uint256 own = _free(lender);
        _claimAsLender(lender);
        ClaimPartView[] memory p = _parts(true);
        assertEq(p.length, 1, "only the collateral is still owed");
        assertEq(p[0].asset, col);
        assertEq(p[0].amount, COLLATERAL);
        assertEq(_bal(lVault), there, "held in the holder's own vault already");
        assertEq(_free(lender) - own, 100 ether, "and now the holder's to use");
        assertEq(LibTestPositionNFT.core(address(diamond)).ownerOf(LENDER_TOKEN_ID), lender, "the token stays");
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted));

        c.setFrozen(lVault, false);
        _claimAsLender(lender);
        assertEq(IERC20(col).balanceOf(lVault), COLLATERAL, "paid once");
        assertEq(IERC20(col).balanceOf(bVault), 0);
        assertEq(_parts(true).length, 0);
        vm.prank(lender);
        vm.expectRevert();
        _claim().claimAsLender(LOAN);
    }

    function test_LenderClaim_ParkedLegWaits_HeldPaid() public {
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(LOAN, 100 ether);
        w.setFrozen(lVault, true);
        _repay();
        assertEq(SettlementLegFacet(address(diamond)).getParkedLenderLeg(LOAN).amount, PRINCIPAL - 100 ether);
        // The leg cannot reach the vault. The held part is there already, so
        // the claim makes it the holder's own and moves nothing.
        _claimAsLender(lender);
        assertEq(_parts(true).length, 1, "only the leg is still owed");
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Repaid));
        // Run again now, it finds no part it can pay.
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(ClaimPartsFacet.ClaimPartsRefused.selector, LOAN, mockERC20));
        _claim().claimAsLender(LOAN);
        w.setFrozen(lVault, false);
        _claimAsLender(lender);
        assertEq(_bal(lVault), PRINCIPAL, "both reached the holder");
        assertEq(_parts(true).length, 0);
    }

    /// @notice A flagged holder is refused before any part is tried.
    function test_Claim_FlaggedHolder_IsNoRefusal() public {
        _heldElsewhere();
        _repay();
        MockSanctionsList list = new MockSanctionsList();
        list.setFlagged(borrower, true);
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, borrower));
        _claim().claimAsBorrower(LOAN);
        assertEq(_parts(false).length, 2, "nothing changed");
    }

    /// @notice A claim with too little gas refuses; it never keeps a part.
    function test_Claim_TooLittleGas_IsNoRefusal() public {
        _heldElsewhere();
        _repay();
        vm.prank(borrower);
        vm.expectRevert();
        _claim().claimAsBorrower{gas: 1_600_000}(LOAN);
        assertEq(_parts(false).length, 2, "nothing changed");
    }

    /// @notice The treasury's share of a flagged account leaves its vault for
    ///         the treasury at once and nothing is parked; the opening made
    ///         for that one move is closed again, and one a caller already
    ///         held stays as it was.
    function test_TreasuryShare_FromAFlaggedAccountsVault_Arrives() public {
        ERC20Mock(mockERC20).mint(bVault, 3 * SHARE);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(borrower, mockERC20, 3 * SHARE);
        MockSanctionsList list = new MockSanctionsList();
        list.setFlagged(borrower, true);
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));

        _expectDirectShareRefused();
        (uint256 accrued, bool parked) = _treasuryShare(1, borrower);
        assertFalse(parked, "not parked");
        assertEq(accrued, SHARE, "it reached the treasury");
        assertEq(_parkedIn(borrower), 0);
        assertEq(_bal(bVault), 2 * SHARE, "one share left the vault");
        _expectDirectShareRefused();

        // A caller that opened the same move around more than this leg.
        TestMutatorFacet(address(diamond)).setMoveOutExemption(borrower);
        _treasuryShare(1, borrower);
        assertEq(TestMutatorFacet(address(diamond)).moveOutExemption(), borrower, "left as the caller had it");
    }

    /// @dev Any other move out of the flagged account's vault is refused.
    function _expectDirectShareRefused() private {
        ITreasuryFeeHost.FeeBasis memory basis = LibFeeFloor.other();
        LibTestGuard.hold(address(diamond));
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, borrower));
        ITreasuryFeeHost(address(diamond)).collectFeeFromVault(borrower, mockERC20, SHARE, LOAN, basis);
        LibTestGuard.release(address(diamond));
    }
}
