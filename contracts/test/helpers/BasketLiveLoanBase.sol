// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestOfferPost} from "./TestOfferPoster.sol";
import {SetupTest} from "../SetupTest.t.sol";
import {BasketSaleTestHost} from "../BasketSaleTest.t.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LoanFacet} from "../../src/facets/LoanFacet.sol";
import {CollateralLienFacet} from "../../src/facets/CollateralLienFacet.sol";
import {RepayFacet} from "../../src/facets/RepayFacet.sol";
import {BasketFacet} from "../../src/facets/BasketFacet.sol";
import {OracleFacet} from "../../src/facets/OracleFacet.sol";
import {NumeraireConfigFacet} from "../../src/facets/NumeraireConfigFacet.sol";
import {ConfigFacet} from "../../src/facets/ConfigFacet.sol";
import {AdminFacet} from "../../src/facets/AdminFacet.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";
import {VaultDepositoryFacet} from "../../src/facets/VaultDepositoryFacet.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";
import {MockSwapAdapter} from "../mocks/MockSwapAdapter.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title BasketLiveLoanBase
/// @notice An open basket loan with two legs against the real basket lien,
///         for the suites that walk a step of an open basket (#4537).
abstract contract BasketLiveLoanBase is SetupTest {
    uint256 internal constant LOAN = 1;
    uint256 internal constant PLEDGED_A = 5000 ether;
    uint256 internal constant PLEDGED_B = 5000 ether;
    uint16 internal constant OPENING_CAP = 6_000;

    MockSwapAdapter internal adapter;
    address internal tokA;
    address internal tokB;

    function setUp() public virtual {
        setupHelper();
        // The loan has monthly interest periods.
        NumeraireConfigFacet(address(diamond)).setPeriodicInterestEnabled(true);
        ConfigFacet(address(diamond)).setMaxOfferDurationDays(2 * 365);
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
        legs[0] = LibVaipakam.BasketLeg(tokA, PLEDGED_A, OPENING_CAP, 0, 0);
        legs[1] = LibVaipakam.BasketLeg(tokB, PLEDGED_B, OPENING_CAP, 0, 0);
        BasketSaleTestHost(address(diamond)).convertToBasket(LOAN, legs);
        BasketSaleTestHost(address(diamond)).openBasketLien(LOAN);
        // The real opening states the loan to the vault's new row.
        vm.prank(address(diamond));
        CollateralLienFacet(address(diamond)).stateCollateralTerms(LOAN);
    }

    /// @dev Fresh prices: the lending asset, leg A at `priceA`, leg B at 100.
    function _prices(uint256 priceA) internal {
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        _price(tokA, priceA);
        _price(tokB, 100 * 1e8);
    }

    function _price(address token, uint256 price8) internal {
        mockOraclePrice(token, price8, 8);
        mockOracleLiquidity(token, LibVaipakam.LiquidityStatus.Liquid);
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
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.Monthly,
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
}
