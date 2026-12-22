// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {BasketSaleTestHost} from "./BasketSaleTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../src/libraries/LibLoanCollateral.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {PrecloseFacet} from "../src/facets/PrecloseFacet.sol";
import {VaultRepayFacet} from "../src/facets/VaultRepayFacet.sol";
import {VaultAssetRepayFacet} from "../src/facets/VaultAssetRepayFacet.sol";
import {BorrowingFacet} from "../src/facets/BorrowingFacet.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {EncumbranceMutateFacet} from "../src/facets/EncumbranceMutateFacet.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {BasketInKindFacet} from "../src/facets/BasketInKindFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {IBasketHealth} from "../src/interfaces/IBasketHealth.sol";
import {IBasketSaleEvents} from "../src/interfaces/IBasketSaleEvents.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSwapAdapter} from "./mocks/MockSwapAdapter.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title BasketRepayTest
/// @notice #4537 — repaying a basket loan in the lending asset, against the
///         real basket lien: in full (wallet, own vault, payment reserve on
///         the due date), in part (wallet, own vault) and by preclose. A
///         repayment that ends the loan returns every leg in kind to the
///         borrower position holder's vault, free to use; a part repayment
///         leaves every leg as it was.
contract BasketRepayTest is SetupTest {
    uint256 internal constant LOAN = 1;
    uint256 internal constant PLEDGED_A = 5000 ether;
    uint256 internal constant PLEDGED_B = 5000 ether;
    uint8 internal constant PAYMENT = 0;

    MockSwapAdapter internal adapter;
    address internal tokA;
    address internal tokB;

    function setUp() public {
        setupHelper();
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        adapter = new MockSwapAdapter("basket");
        ERC20Mock(mockERC20).mint(address(adapter), 1_000_000 ether);
        AdminFacet(address(diamond)).addSwapAdapter(address(adapter));
        adapter.setTokenPrice(mockERC20, 1_000 * 1e8);

        tokA = mockCollateralERC20;
        tokB = address(new ERC20Mock("BasketLegB", "BLB", 18));
        _prices(400 * 1e8);

        _createLoan();
        _cutHost();
        ERC20Mock(tokB).mint(borrower, PLEDGED_B);
        vm.startPrank(borrower);
        IERC20(tokB).approve(address(diamond), PLEDGED_B);
        VaultDepositoryFacet(address(diamond)).depositToVault(uint8(LibVaipakam.AssetType.ERC20), tokB, 0, PLEDGED_B);
        vm.stopPrank();

        LibVaipakam.BasketLeg[] memory legs = new LibVaipakam.BasketLeg[](2);
        legs[0] = LibVaipakam.BasketLeg(tokA, PLEDGED_A, 0, 0, 0);
        legs[1] = LibVaipakam.BasketLeg(tokB, PLEDGED_B, 0, 0, 0);
        BasketSaleTestHost(address(diamond)).convertToBasket(LOAN, legs);
        BasketSaleTestHost(address(diamond)).openBasketLien(LOAN);
    }

    /// @dev Fresh prices: the lending asset, leg A at `priceA`, leg B at 100.
    function _prices(uint256 priceA) internal {
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        _price(tokA, priceA);
        _price(tokB, 100 * 1e8);
    }

    function _price(address token, uint256 price8) internal {
        mockOraclePrice(token, price8, 8);
        adapter.setTokenPrice(token, price8);
    }

    function _cutHost() internal {
        BasketSaleTestHost host = new BasketSaleTestHost();
        bytes4[] memory sel = new bytes4[](2);
        sel[0] = BasketSaleTestHost.convertToBasket.selector;
        sel[1] = BasketSaleTestHost.openBasketLien.selector;
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(host), action: IDiamondCut.FacetCutAction.Add, functionSelectors: sel
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
    }

    function _createLoan() internal {
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond),
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: 1000 ether,
                interestRateBps: 500,
                collateralAsset: mockCollateralERC20,
                collateralAmount: PLEDGED_A,
                durationDays: 90,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: true,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: 1000 ether,
                interestRateBpsMax: 500,
                collateralAmountMax: PLEDGED_A,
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

    /// @dev Mark `token`'s feed retired: no price status, strict read reverts.
    function _retireFeed(address token) internal {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, token),
            abi.encode(OracleFacet.PriceStatus.Unavailable, uint256(0), uint8(0))
        );
        vm.mockCallRevert(
            address(diamond), abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, token), "feed retired"
        );
    }

    function _later(uint256 by) internal {
        vm.warp(vm.getBlockTimestamp() + by);
        _prices(400 * 1e8);
    }

    function _loan() internal view returns (LibVaipakam.Loan memory) {
        return LoanFacet(address(diamond)).getLoanDetails(LOAN);
    }

    function _legs() internal view returns (LibVaipakam.BasketLeg[] memory legs) {
        (, legs) = BasketFacet(address(diamond)).getLoanCollateral(LOAN);
    }

    function _vaultOf(address who) internal view returns (address) {
        return VaultFactoryFacet(address(diamond)).getUserVaultAddress(who);
    }

    /// @dev `who`'s own recorded, withdrawable balance of `asset`.
    function _own(address who, address asset) internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(who, asset, 0);
    }

    function _due() internal view returns (uint256) {
        return RepayFacet(address(diamond)).calculateRepaymentAmount(LOAN);
    }

    function _walletMoney(address who, uint256 amount) internal {
        ERC20Mock(mockERC20).mint(who, amount);
        vm.prank(who);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
    }

    function _vaultMoney(address who, uint256 amount) internal {
        _walletMoney(who, amount);
        vm.prank(who);
        VaultDepositoryFacet(address(diamond)).depositToVault(
            uint8(LibVaipakam.AssetType.ERC20), mockERC20, 0, amount
        );
    }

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
        emit IBasketSaleEvents.BasketLegReturned(LOAN, tokA, PLEDGED_A, to);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit IBasketSaleEvents.BasketLegReturned(LOAN, tokB, PLEDGED_B, to);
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

    /// @notice Paid from the payment reserve on the due date.
    function test_full_fromPaymentReserve_onTheDueDate() public {
        vm.prank(borrower);
        uint256 b = BorrowingFacet(address(diamond)).openBorrowing(LOAN);
        uint256 fund = 1100 ether;
        _walletMoney(borrower, fund);
        vm.startPrank(borrower);
        LibTestOfferPost.fundBorrowingReserve(address(diamond), b, 0, PAYMENT, fund);
        StandingInstructionFacet(address(diamond)).setStandingInstructions(
            b, 0, StandingInstructionFacet.InstructionInput(0, 0, false, true, 0)
        );
        vm.stopPrank();
        _later(90 days);
        uint256 a0 = _own(borrower, tokA);
        uint256 b0 = _own(borrower, tokB);
        vm.prank(makeAddr("basket-repay-runner"));
        StandingInstructionFacet(address(diamond)).runPayments(b);
        _assertClosedAndReturned(borrower, a0, b0);
    }

    /// @notice Anyone may repay; the legs go to the borrower position's
    ///         holder, never to the payer.
    function test_full_byAnotherPayer_legsGoToThePositionHolder() public {
        address helper = makeAddr("basket-repay-helper");
        address holder = makeAddr("basket-repay-holder");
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

    /// @notice The build reports the three steps this part carries: full
    ///         repayment, part repayment, preclose.
    function test_routesCarried_reportsRepaymentAndPreclose() public view {
        assertEq(BasketFacet(address(diamond)).basketRoutesCarried(), (1 << 0) | (1 << 1) | (1 << 4));
    }
}
