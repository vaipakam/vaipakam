// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimPartsFacet} from "../src/facets/ClaimPartsFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {LenderRecoveryFacet} from "../src/facets/LenderRecoveryFacet.sol";
import {LenderSideFacet} from "../src/facets/LenderSideFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {PositionWorthFacet} from "../src/facets/PositionWorthFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {SellerClaimFacet} from "../src/facets/SellerClaimFacet.sol";
import {SettlementLegFacet} from "../src/facets/SettlementLegFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LibLenderSide} from "../src/libraries/LibLenderSide.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {WeirdERC20Mock} from "./mocks/WeirdERC20Mock.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @dev States a test cannot reach through one short route: a past seller's
///      open claim, and an end that brought exactly the stated amount.
contract ClaimOrderHarnessFacet {
    /// @dev An open seller claim on `loanId`, as a sale records one.
    function orderSellerClaim(uint256 loanId, address seller, uint256 grossOwed) external {
        LibVaipakam.storageSlot().sellerInterestClaims[loanId].push(
            LibVaipakam.SellerInterestClaim({seller: seller, grossOwed: grossOwed})
        );
    }

    /// @dev The loan ended and its lender side is owed `amount` in the lending
    ///      asset, booked and reserved by the claim's one writer (nothing is
    ///      booked while the row waits elsewhere: `amount` 0).
    function orderEnd(uint256 loanId, uint256 amount) external {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        LibVaipakam.ClaimInfo storage row = s.lenderClaims[loanId];
        row.asset = loan.principalAsset;
        row.assetType = LibVaipakam.AssetType.ERC20;
        if (amount != 0) LibLenderSide.setFinalAmount(s, loanId, amount);
        loan.status = LibVaipakam.LoanStatus.Repaid;
    }
}

/**
 * @title  ClaimOrderTest
 * @notice What a loan's lender side recovered is shared in one order: the
 *         holder's principal, past sellers' unpaid interest oldest first, the
 *         holder. A part a token refuses to move waits; everything else is
 *         shared at once, and what arrives later is shared by the same order
 *         against what each side is still owed. Every total here is what all
 *         the parts arriving together would have given.
 *
 *         The loan: the holder is owed 100 in principal, a past seller 10 in
 *         interest, and a payment of 25 (20 principal and 5 interest) waits
 *         in the borrower's vault. No fee, so the figures are exact.
 */
contract ClaimOrderTest is SetupTest {
    uint256 internal constant LOAN = 1;
    uint256 internal constant LENDER_TOKEN_ID = 7777;
    uint256 internal constant BORROWER_TOKEN_ID = 8888;
    uint256 internal constant OPEN_PRINCIPAL = 80 ether;
    uint256 internal constant COLLATERAL = 1_000 ether;

    address internal col;
    address internal lVault;
    address internal bVault;
    address internal seller;
    address internal second;
    WeirdERC20Mock internal w; // the lending asset
    WeirdERC20Mock internal c; // the collateral

    function setUp() public {
        setupHelper();
        col = mockCollateralERC20;
        seller = makeAddr("pastSeller");
        second = makeAddr("laterSeller");
        TestMutatorFacet m = TestMutatorFacet(address(diamond));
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
        l.principal = OPEN_PRINCIPAL;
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
        _vault(seller);
        _vault(second);
        ERC20Mock(col).mint(bVault, COLLATERAL);
        m.setProtocolTrackedVaultBalanceRaw(borrower, col, COLLATERAL);
        m.setLoanCollateralLienRaw(LOAN, borrower, col, 0, COLLATERAL, LibVaipakam.AssetType.ERC20);
        mockOracleLiquidity(col, LibVaipakam.LiquidityStatus.Liquid);
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);

        vm.etch(mockERC20, address(new WeirdERC20Mock("Weird", "WRD", 18)).code);
        vm.etch(col, address(new WeirdERC20Mock("Weird", "WRD", 18)).code);
        w = WeirdERC20Mock(mockERC20);
        c = WeirdERC20Mock(col);

        ClaimOrderHarnessFacet h = new ClaimOrderHarnessFacet();
        bytes4[] memory sel = new bytes4[](2);
        sel[0] = h.orderSellerClaim.selector;
        sel[1] = h.orderEnd.selector;
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(h), action: IDiamondCut.FacetCutAction.Add, functionSelectors: sel
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
    }

    // -- Helpers ------------------------------------------------------------

    function _vault(address user) internal returns (address) {
        return VaultFactoryFacet(address(diamond)).getOrCreateUserVault(user);
    }

    function _legs() internal view returns (SettlementLegFacet) {
        return SettlementLegFacet(address(diamond));
    }

    function _sellers() internal view returns (SellerClaimFacet) {
        return SellerClaimFacet(address(diamond));
    }

    function _status() internal view returns (LibVaipakam.LoanStatus) {
        return LoanFacet(address(diamond)).getLoanDetails(LOAN).status;
    }

    function _t(uint256 amount, uint256 principal) internal view returns (LibVaipakam.LegTerms memory) {
        return LibVaipakam.LegTerms(
            LOAN, LENDER_TOKEN_ID, LibVaipakam.LegPurpose.Repayment, mockERC20, amount, principal
        );
    }

    /// @dev A payment on the open loan the token keeps out of the lender's
    ///      vault: it waits in `payer`'s, which the token then stops too.
    function _waits(address payer, uint256 principal, uint256 interest) internal {
        ERC20Mock(mockERC20).mint(address(diamond), principal + interest);
        address v = _vault(payer);
        w.setFrozen(lVault, true);
        vm.prank(address(diamond));
        _legs().holdLenderResidentOrPark(_t(principal + interest, principal), payer, interest, interest);
        w.setFrozen(lVault, false);
        w.setFrozen(v, true);
        (LibVaipakam.ParkedLeg memory leg,) = _legs().getParkedHeldLeg(LOAN, payer);
        assertEq(leg.amount, principal + interest, "fixture: it waits");
    }

    function _owedSeller(address who, uint256 amount) internal {
        ClaimOrderHarnessFacet(address(diamond)).orderSellerClaim(LOAN, who, amount);
    }

    /// @dev The loan ends with `amount` in the lender's vault for its claim.
    function _ends(uint256 amount) internal {
        ERC20Mock(mockERC20).mint(lVault, amount);
        uint256 tracked = VaultFactoryFacet(address(diamond)).getTrackedHolding(lender, mockERC20, 0);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(lender, mockERC20, tracked + amount);
        ClaimOrderHarnessFacet(address(diamond)).orderEnd(LOAN, amount);
    }

    function _claim() internal {
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN);
    }

    /// @dev The token lets `payer`'s vault go, and anyone releases what waits.
    function _arrives(address payer) internal {
        w.setFrozen(_vault(payer), false);
        vm.prank(makeAddr("anyone"));
        _legs().releaseParkedHeldLeg(LOAN, payer);
    }

    /// @dev What the holder can use in their own vault.
    function _holder() internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(lender, mockERC20, 0);
    }

    /// @dev What is set aside for past seller `who` in `asset`.
    function _aside(address who, address asset) internal view returns (uint256 held) {
        (held,) = _sellers().getSellerInterestHeld(LOAN, who, asset);
    }

    function _open() internal view returns (uint256 principalOwed, LibVaipakam.SellerInterestClaim[] memory claims) {
        (, principalOwed,, claims,,) = _sellers().getInterestLedger(LOAN);
    }

    /// @dev One row of the table: the end brings `end`, the holder claims, and
    ///      the waiting payment comes later.
    function _row(uint256 end, uint256 holderNow, uint256 sellerNow, uint256 holderLater, uint256 sellerLater)
        internal
    {
        _waits(borrower, 20 ether, 5 ether);
        _owedSeller(seller, 10 ether);
        _ends(end);
        assertEq(
            LenderRecoveryFacet(address(diamond)).getSellersShareOfLenderClaim(LOAN), sellerNow, "shown before it"
        );

        vm.expectEmit(true, true, false, true, address(diamond));
        emit LenderRecoveryFacet.FinalRecoveryDivided(
            LOAN, mockERC20, end, end < 100 ether ? end : 100 ether, sellerNow, end - _min(end, 100 ether) - sellerNow
        );
        _claim();
        assertEq(_holder(), holderNow, "the holder, now");
        assertEq(_aside(seller, mockERC20), sellerNow, "the seller, now");
        (uint256 owed, LibVaipakam.SellerInterestClaim[] memory claims) = _open();
        assertEq(owed, 100 ether - _min(end, 100 ether), "the principal still owed to the holder");
        assertEq(claims.length, sellerNow == 10 ether ? 0 : 1, "the claim stays open for what is unpaid");
        if (claims.length != 0) assertEq(claims[0].grossOwed, 10 ether - sellerNow, "at what is unpaid");
        assertEq(LenderRecoveryFacet(address(diamond)).getSellersShareOfLenderClaim(LOAN), 0, "divided once");
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Repaid), "something still waits");

        _arrives(borrower);
        assertEq(_aside(seller, mockERC20), sellerLater, "the seller, in the end");
        (, claims) = _open();
        assertEq(claims.length, 0, "nothing more can come, so the claim is closed");
        _claim();
        assertEq(_holder(), holderLater, "the holder, in the end");
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Settled));
        assertEq(holderLater + sellerLater, end + 25 ether, "every unit went to one of them");
        assertEq(IERC20(mockERC20).balanceOf(bVault), 0, "and none stayed behind");
    }

    function _min(uint256 a, uint256 b) private pure returns (uint256) {
        return a < b ? a : b;
    }

    // -- The table ----------------------------------------------------------

    /// @notice Less than the holder's principal: all of it is the holder's,
    ///         and the later payment's interest is the seller's.
    function test_Table_EndBelowThePrincipal() public {
        _row(70 ether, 70 ether, 0, 90 ether, 5 ether);
    }

    /// @notice The later payment covers the principal's rest, and what is left
    ///         of it completes the seller's claim.
    function test_Table_LatePaymentCompletesBoth() public {
        _row(90 ether, 90 ether, 0, 105 ether, 10 ether);
    }

    /// @notice Everyone is paid at the end already: the later payment is the
    ///         holder's.
    function test_Table_EndCoversAll() public {
        _row(112 ether, 102 ether, 10 ether, 127 ether, 10 ether);
    }

    // -- More than one seller, more than one step ---------------------------

    /// @notice The older claim comes first in both steps.
    function test_TwoSellers_OldestFirstInEachStep() public {
        _waits(borrower, 20 ether, 5 ether);
        _owedSeller(seller, 6 ether);
        _owedSeller(second, 8 ether);
        _ends(104 ether);
        _claim();
        assertEq(_holder(), 100 ether);
        assertEq(_aside(seller, mockERC20), 4 ether, "the older one takes all there is");
        assertEq(_aside(second, mockERC20), 0);

        _arrives(borrower);
        assertEq(_aside(seller, mockERC20), 6 ether, "completed first");
        assertEq(_aside(second, mockERC20), 8 ether, "then the later one");
        _claim();
        assertEq(_holder(), 115 ether);
    }

    /// @notice A seller is paid step by step until their claim is met; a part
    ///         that comes after that is the holder's.
    function test_Seller_PaidInSteps() public {
        address other = makeAddr("otherPayer");
        _waits(borrower, 10 ether, 1 ether);
        _waits(other, 10 ether, 2 ether);
        _owedSeller(seller, 10 ether);
        _ends(103 ether);
        _claim();
        assertEq(_aside(seller, mockERC20), 3 ether);

        _arrives(borrower);
        (uint256 owed, LibVaipakam.SellerInterestClaim[] memory claims) = _open();
        assertEq(owed, 0);
        assertEq(claims.length, 0, "the second step completes it: 1 of interest, then 6 of the rest");
        assertEq(_aside(seller, mockERC20), 10 ether);

        _arrives(other);
        assertEq(_aside(seller, mockERC20), 10 ether, "never more than it was owed");
        _claim();
        assertEq(_holder(), 116 ether);
        vm.prank(seller);
        _sellers().claimAsSeller(LOAN);
        assertEq(VaultDepositoryFacet(address(diamond)).getDepositoryHolding(seller, mockERC20, 0), 10 ether);
    }

    /// @notice Interest alone, three times: each payment lowers the claim, and
    ///         what no part can pay is stated when the last one came.
    function test_Seller_ShortAfterEveryStep_ClosesStated() public {
        address other = makeAddr("otherPayer");
        _waits(borrower, 10 ether, 1 ether);
        _waits(other, 10 ether, 2 ether);
        _owedSeller(seller, 10 ether);
        _ends(50 ether);
        _claim();
        assertEq(_holder(), 50 ether);

        _arrives(borrower);
        (uint256 owed, LibVaipakam.SellerInterestClaim[] memory claims) = _open();
        assertEq(owed, 40 ether);
        assertEq(claims[0].grossOwed, 9 ether);

        w.setFrozen(_vault(other), false);
        SettlementLegFacet legs = _legs();
        vm.expectEmit(true, true, false, true, address(diamond));
        emit LenderRecoveryFacet.SellerInterestClaimClosed(LOAN, seller, 7 ether, 7 ether, mockERC20, 0, 0, false);
        legs.releaseParkedHeldLeg(LOAN, other);
        (, claims) = _open();
        assertEq(claims.length, 0);
        assertEq(_aside(seller, mockERC20), 3 ether);
        _claim();
        assertEq(_holder(), 70 ether, "50 at the end, 20 of principal later");
    }

    // -- Who claims first, and how often ------------------------------------

    /// @notice The seller's own claim runs the same division, and the holder's
    ///         claim after it divides nothing again.
    function test_Order_SellerClaimsFirst_SameAmounts() public {
        _waits(borrower, 20 ether, 5 ether);
        _owedSeller(seller, 10 ether);
        _ends(107 ether);
        vm.prank(seller);
        _sellers().claimAsSeller(LOAN);
        assertEq(VaultDepositoryFacet(address(diamond)).getDepositoryHolding(seller, mockERC20, 0), 7 ether);
        (, LibVaipakam.SellerInterestClaim[] memory claims) = _open();
        assertEq(claims[0].grossOwed, 3 ether);

        vm.prank(seller);
        vm.expectRevert(abi.encodeWithSelector(SellerClaimFacet.NothingToClaimAsSeller.selector, LOAN, seller));
        _sellers().claimAsSeller(LOAN);

        _claim();
        assertEq(_holder(), 100 ether, "the holder's part of the first division, whole");
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(ClaimPartsFacet.ClaimPartsRefused.selector, LOAN, mockERC20));
        ClaimFacet(address(diamond)).claimAsLender(LOAN);

        _arrives(borrower);
        _claim();
        vm.prank(seller);
        _sellers().claimAsSeller(LOAN);
        assertEq(VaultDepositoryFacet(address(diamond)).getDepositoryHolding(seller, mockERC20, 0), 10 ether);
        assertEq(_holder(), 122 ether);
    }

    /// @notice The final payment itself waits, and a payment made earlier
    ///         arrives before it: the same totals as the other way round.
    function test_Order_FinalPaymentArrivesLast() public {
        _waits(borrower, 20 ether, 5 ether);
        _owedSeller(seller, 10 ether);
        address payer = makeAddr("payer");
        _finalWaits(payer, 90 ether);

        _arrives(borrower);
        assertEq(_aside(seller, mockERC20), 5 ether, "its interest");
        (uint256 owed, LibVaipakam.SellerInterestClaim[] memory claims) = _open();
        assertEq(owed, 80 ether);
        assertEq(claims.length, 1, "the claim waits for the final payment");
        PositionWorthFacet.PositionWorth memory p =
            PositionWorthFacet(address(diamond)).positionWorth(LENDER_TOKEN_ID);
        assertFalse(p.claimKnown, "the holder's part of it is not known before it is shared");

        // What is there is paid now, the rest is named.
        _claim();
        assertEq(_holder(), 20 ether);
        assertEq(_legs().getParkedLenderLeg(LOAN).amount, 90 ether, "still waiting");
        (, claims) = _open();
        assertEq(claims.length, 1, "nothing of it was shared");

        w.setFrozen(_vault(payer), false);
        _claim();
        assertEq(_holder(), 105 ether);
        assertEq(_aside(seller, mockERC20), 10 ether);
        (, claims) = _open();
        assertEq(claims.length, 0);
    }

    /// @dev The loan ends, and the token keeps its final payment in `payer`'s
    ///      vault, stopped there.
    function _finalWaits(address payer, uint256 amount) internal {
        address v = _vault(payer);
        ERC20Mock(mockERC20).mint(payer, amount);
        vm.prank(payer);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        w.setFrozen(lVault, true);
        vm.prank(address(diamond));
        assertTrue(_legs().payLenderPayoffOrPark(_t(amount, OPEN_PRINCIPAL), payer, false, 0, 0), "fixture: it waits");
        w.setFrozen(lVault, false);
        w.setFrozen(v, true);
        // The row names the whole payment while it waits, as every end writes it.
        ClaimOrderHarnessFacet(address(diamond)).orderEnd(LOAN, amount);
    }

    // -- A loan that ends in kind -------------------------------------------

    /// @notice Money held in the holder's vault is paid while the pledged token
    ///         refuses, with a past seller on the loan; the collateral is
    ///         shared at its recorded rate when it comes.
    function test_InKind_HeldMoneyPaid_CollateralSharedWhenItComes() public {
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(LOAN, 30 ether);
        _owedSeller(seller, 10 ether);
        c.setFrozen(lVault, true);
        vm.warp(vm.getBlockTimestamp() + 120 days);
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector, LOAN), abi.encode(uint256(12_000))
        );
        DefaultedFacet(address(diamond)).triggerDefault(LOAN, 0, new LibSwap.AdapterCall[](0));
        assertEq(_legs().getParkedLenderLeg(LOAN).amount, COLLATERAL, "the collateral waits");
        (bool recorded, uint256 num, uint256 den) = LenderSideFacet(address(diamond)).getInKindRate(LOAN, col);
        assertTrue(recorded, "its rate is fixed at the loan's end, not when it moves");

        _claim();
        assertEq(_holder(), 30 ether, "the held money is the holder's now");
        (, LibVaipakam.SellerInterestClaim[] memory claims) = _open();
        assertEq(claims.length, 1, "the seller waits for the collateral");

        c.setFrozen(lVault, false);
        _claim();
        uint256 toSeller = _aside(seller, col);
        assertEq(toSeller, (10 ether * num) / den, "the seller, at the recorded rate");
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(lender, col, 0),
            COLLATERAL - toSeller,
            "the rest is the holder's"
        );
        (, claims) = _open();
        assertEq(claims.length, 0);
    }

    // -- While the loan is open ---------------------------------------------

    /// @notice Principal that waits stays owed to the holder, and its release
    ///         brings the figure to the loan's own principal again.
    function test_Open_WaitingPrincipalStaysOwed() public {
        (uint256 owed,) = _open();
        assertEq(owed, 80 ether);
        w.setFrozen(lVault, true);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(LOAN, 30 ether);
        w.setFrozen(lVault, false);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(LOAN).principal, 50 ether, "the borrower's debt fell");
        (owed,) = _open();
        assertEq(owed, 80 ether, "the holder has not got it yet");

        _legs().releaseParkedHeldLeg(LOAN, borrower);
        (owed,) = _open();
        assertEq(owed, 50 ether, "now they have");
        (, uint256 held,,) = ClaimViewFacet(address(diamond)).getHeldForLender(LOAN);
        assertEq(held, 30 ether);
    }

    // -- Flagged parties, gas -----------------------------------------------

    /// @notice A flagged seller stops nothing: the later payment is shared,
    ///         their part stays set aside and only their own claim is refused.
    function test_Flagged_SellerInTheLaterStep() public {
        _waits(borrower, 20 ether, 5 ether);
        _owedSeller(seller, 10 ether);
        _ends(90 ether);
        _claim();
        _flag(seller);
        _arrives(borrower);
        _claim();
        assertEq(_holder(), 105 ether, "the holder is paid as usual");
        (uint256 held, uint256 waiting) = _sellers().getSellerInterestHeld(LOAN, seller, mockERC20);
        assertEq(held + waiting, 10 ether, "the seller's part is kept for them");
        vm.prank(seller);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, seller));
        _sellers().claimAsSeller(LOAN);
    }

    /// @notice A flagged holder's later payment is brought by anyone and held;
    ///         the seller is paid out of it all the same.
    function test_Flagged_HolderInTheLaterStep() public {
        _waits(borrower, 20 ether, 5 ether);
        _owedSeller(seller, 10 ether);
        _ends(90 ether);
        _claim();
        _flag(lender);
        _arrives(borrower);
        assertEq(_aside(seller, mockERC20), 10 ether);
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, lender));
        ClaimFacet(address(diamond)).claimAsLender(LOAN);
        assertEq(IERC20(mockERC20).balanceOf(lVault), 105 ether, "the holder's part stays in their vault");
    }

    function _flag(address who) internal {
        MockSanctionsList list = new MockSanctionsList();
        list.setFlagged(who, true);
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
    }

    /// @notice A seller's claim sent with too little gas fails whole: it never
    ///         shares the rest as if the token had refused the final payment.
    function test_Gas_TooLittleNeverSkipsAPart() public {
        _owedSeller(seller, 10 ether);
        address payer = makeAddr("payer");
        _finalWaits(payer, 105 ether);
        w.setFrozen(_vault(payer), false);
        uint256 done;
        for (uint256 gasSent = 200_000; gasSent <= 4_000_000; gasSent += 200_000) {
            uint256 snap = vm.snapshotState();
            vm.prank(seller);
            (bool ok,) = address(diamond).call{gas: gasSent}(abi.encodeCall(SellerClaimFacet.claimAsSeller, (LOAN)));
            if (ok) {
                ++done;
                assertEq(_legs().getParkedLenderLeg(LOAN).payer, address(0), "the final payment was brought");
                assertEq(
                    VaultDepositoryFacet(address(diamond)).getDepositoryHolding(seller, mockERC20, 0),
                    10 ether,
                    "in full: 25 is left beyond the principal"
                );
            }
            vm.revertToState(snap);
        }
        assertGt(done, 0, "enough gas does it");
        assertLt(done, 20, "too little was tried");
    }
}
